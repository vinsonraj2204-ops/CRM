import { createHash, randomBytes } from "node:crypto";
import { pool } from "../db/pool.js";
import { HttpError } from "../errors.js";
import { updateConversationControl } from "./communicationService.js";

const linkCodePattern = /^[A-Za-z0-9_-]{32,64}$/;

function hashCode(code) {
  return createHash("sha256").update(code).digest("hex");
}

async function writeAccessLog(
  database,
  { userId = null, telegramUserId = null, chatId = null, eventType, command = null, outcome, resultCount = null },
) {
  await database.query(
    `INSERT INTO telegram_employee_access_logs (
       user_id, telegram_user_id, chat_id, event_type, command, outcome, result_count
     ) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [userId, telegramUserId, chatId, eventType, command, outcome, resultCount],
  );
}

export async function getTelegramEmployeeLinkStatus(userId, { database = pool } = {}) {
  const result = await database.query(
    `SELECT e.linked_at
     FROM users u
     LEFT JOIN telegram_employee_links e
       ON e.user_id = u.id AND e.unlinked_at IS NULL
     WHERE u.id = $1 AND u.is_active = TRUE AND u.role IN ('admin', 'employee')`,
    [userId],
  );
  if (!result.rowCount) throw new HttpError(403, "An active CRM employee account is required.", "FORBIDDEN");
  return {
    linked: Boolean(result.rows[0].linked_at),
    linked_at: result.rows[0].linked_at || null,
  };
}

export async function createTelegramEmployeeLinkCode(
  userId,
  { database = pool, createCode = () => randomBytes(32).toString("base64url") } = {},
) {
  const client = await database.connect();
  const code = createCode();
  if (!linkCodePattern.test(code)) {
    client.release();
    throw new Error("Telegram employee link code generator returned an invalid code.");
  }
  try {
    await client.query("BEGIN");
    const user = await client.query(
      "SELECT id FROM users WHERE id = $1 AND is_active = TRUE AND role IN ('admin', 'employee') FOR UPDATE",
      [userId],
    );
    if (!user.rowCount) throw new HttpError(403, "An active CRM employee account is required.", "FORBIDDEN");
    const linked = await client.query(
      "SELECT id FROM telegram_employee_links WHERE user_id = $1 AND unlinked_at IS NULL FOR UPDATE",
      [userId],
    );
    if (linked.rowCount) {
      throw new HttpError(409, "Unlink the existing Telegram account before creating a new link code.", "TELEGRAM_ACCOUNT_ALREADY_LINKED");
    }
    await client.query(
      `UPDATE telegram_employee_link_tokens
       SET revoked_at = NOW()
       WHERE user_id = $1 AND used_at IS NULL AND revoked_at IS NULL`,
      [userId],
    );
    const token = await client.query(
      `INSERT INTO telegram_employee_link_tokens (token_hash, user_id, expires_at)
       VALUES ($1,$2,NOW() + INTERVAL '10 minutes')
       RETURNING expires_at`,
      [hashCode(code), userId],
    );
    await writeAccessLog(client, {
      userId,
      eventType: "link_code_created",
      outcome: "success",
    });
    await client.query("COMMIT");
    return {
      verification_code: code,
      expires_at: token.rows[0].expires_at,
      expires_in_minutes: 10,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function unlinkTelegramEmployeeAccount(userId, { database = pool } = {}) {
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const linked = await client.query(
      `SELECT telegram_user_id, chat_id
       FROM telegram_employee_links
       WHERE user_id = $1 AND unlinked_at IS NULL
       FOR UPDATE`,
      [userId],
    );
    if (linked.rowCount) {
      await client.query(
        "UPDATE telegram_employee_links SET unlinked_at = NOW() WHERE user_id = $1 AND unlinked_at IS NULL",
        [userId],
      );
      await writeAccessLog(client, {
        userId,
        telegramUserId: linked.rows[0].telegram_user_id,
        chatId: linked.rows[0].chat_id,
        eventType: "account_unlinked",
        outcome: "success",
      });
    } else {
      await writeAccessLog(client, {
        userId,
        eventType: "account_unlinked",
        outcome: "not_linked",
      });
    }
    await client.query(
      `UPDATE telegram_employee_link_tokens
       SET revoked_at = NOW()
       WHERE user_id = $1 AND used_at IS NULL AND revoked_at IS NULL`,
      [userId],
    );
    await client.query("COMMIT");
    return { linked: false };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function completeTelegramEmployeeLink(
  code,
  { telegramUserId, chatId, chatType, database = pool, now = new Date() },
) {
  if (
    typeof code !== "string"
    || !linkCodePattern.test(code)
    || typeof telegramUserId !== "string"
    || !/^\d{1,20}$/.test(telegramUserId)
    || typeof chatId !== "string"
    || chatId !== telegramUserId
    || chatType !== "private"
  ) {
    await writeAccessLog(database, {
      telegramUserId,
      chatId,
      eventType: "account_link_denied",
      outcome: "invalid_request",
    });
    return { status: "invalid" };
  }

  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const token = await client.query(
      `SELECT token_hash, user_id, expires_at, used_at, telegram_user_id, chat_id, revoked_at
       FROM telegram_employee_link_tokens
       WHERE token_hash = $1
       FOR UPDATE`,
      [hashCode(code)],
    );
    const candidate = token.rows[0];
    if (!candidate || candidate.revoked_at || new Date(candidate.expires_at) <= now) {
      await writeAccessLog(client, {
        telegramUserId,
        chatId,
        eventType: "account_link_denied",
        outcome: "invalid_or_expired_code",
      });
      await client.query("COMMIT");
      return { status: "invalid" };
    }

    const user = await client.query(
      "SELECT id FROM users WHERE id = $1 AND is_active = TRUE AND role IN ('admin', 'employee')",
      [candidate.user_id],
    );
    if (!user.rowCount) {
      await writeAccessLog(client, {
        userId: candidate.user_id,
        telegramUserId,
        chatId,
        eventType: "account_link_denied",
        outcome: "inactive_crm_user",
      });
      await client.query("COMMIT");
      return { status: "invalid" };
    }

    const existing = await client.query(
      `SELECT user_id, telegram_user_id, chat_id
       FROM telegram_employee_links
       WHERE unlinked_at IS NULL
         AND (user_id = $1 OR telegram_user_id = $2 OR chat_id = $3)
       FOR UPDATE`,
      [candidate.user_id, telegramUserId, chatId],
    );
    const matchingLink = existing.rows.find((row) => (
      row.user_id === candidate.user_id
      && row.telegram_user_id === telegramUserId
      && row.chat_id === chatId
    ));
    if (candidate.used_at) {
      if (
        candidate.telegram_user_id === telegramUserId
        && candidate.chat_id === chatId
        && matchingLink
      ) {
        await client.query("COMMIT");
        return { status: "linked", already_linked: true };
      }
      await writeAccessLog(client, {
        userId: candidate.user_id,
        telegramUserId,
        chatId,
        eventType: "account_link_denied",
        outcome: "code_already_used",
      });
      await client.query("COMMIT");
      return { status: "conflict" };
    }
    if (existing.rowCount) {
      await writeAccessLog(client, {
        userId: candidate.user_id,
        telegramUserId,
        chatId,
        eventType: "account_link_denied",
        outcome: matchingLink ? "already_linked" : "identity_conflict",
      });
      if (matchingLink) {
        await client.query(
          `UPDATE telegram_employee_link_tokens
           SET used_at = COALESCE(used_at, NOW()), telegram_user_id = $2, chat_id = $3
           WHERE token_hash = $1`,
          [candidate.token_hash, telegramUserId, chatId],
        );
        await client.query("COMMIT");
        return { status: "linked", already_linked: true };
      }
      await client.query("COMMIT");
      return { status: "conflict" };
    }

    await client.query(
      `INSERT INTO telegram_employee_links (user_id, telegram_user_id, chat_id)
       VALUES ($1,$2,$3)`,
      [candidate.user_id, telegramUserId, chatId],
    );
    await client.query(
      `UPDATE telegram_employee_link_tokens
       SET used_at = NOW(), telegram_user_id = $2, chat_id = $3
       WHERE token_hash = $1`,
      [candidate.token_hash, telegramUserId, chatId],
    );
    await writeAccessLog(client, {
      userId: candidate.user_id,
      telegramUserId,
      chatId,
      eventType: "account_linked",
      outcome: "success",
    });
    await client.query("COMMIT");
    return { status: "linked", already_linked: false };
  } catch (error) {
    await client.query("ROLLBACK");
    if (error?.code === "23505") return { status: "conflict" };
    throw error;
  } finally {
    client.release();
  }
}

export async function getLinkedTelegramEmployee(chatId, telegramUserId, { database = pool } = {}) {
  const result = await database.query(
    `SELECT u.id, u.display_name, u.email, u.role
     FROM telegram_employee_links e
     JOIN users u ON u.id = e.user_id
     WHERE e.chat_id = $1 AND e.telegram_user_id = $2
       AND e.unlinked_at IS NULL AND u.is_active = TRUE
       AND u.role IN ('admin', 'employee')`,
    [chatId, telegramUserId],
  );
  return result.rows[0] || null;
}

export async function unlinkTelegramEmployeeFromChat(
  chatId,
  telegramUserId,
  { chatType, database = pool } = {},
) {
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const linked = chatType === "private" && chatId === telegramUserId
      ? await client.query(
          `SELECT e.id, e.user_id
           FROM telegram_employee_links e
           JOIN users u ON u.id = e.user_id
           WHERE e.chat_id = $1 AND e.telegram_user_id = $2
             AND e.unlinked_at IS NULL AND u.is_active = TRUE
           FOR UPDATE OF e`,
          [chatId, telegramUserId],
        )
      : { rowCount: 0, rows: [] };
    if (!linked.rowCount) {
      await writeAccessLog(client, {
        telegramUserId,
        chatId,
        eventType: "account_unlink_denied",
        outcome: "not_linked_or_not_private",
      });
      await client.query("COMMIT");
      return { status: "not_linked" };
    }
    await client.query(
      "UPDATE telegram_employee_links SET unlinked_at = NOW() WHERE id = $1",
      [linked.rows[0].id],
    );
    await client.query(
      `UPDATE telegram_employee_link_tokens
       SET revoked_at = NOW()
       WHERE user_id = $1 AND used_at IS NULL AND revoked_at IS NULL`,
      [linked.rows[0].user_id],
    );
    await writeAccessLog(client, {
      userId: linked.rows[0].user_id,
      telegramUserId,
      chatId,
      eventType: "account_unlinked",
      outcome: "success",
    });
    await client.query("COMMIT");
    return { status: "unlinked" };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function executeTelegramEmployeeCommand(
  command,
  { chatId, telegramUserId, chatType, argumentsText = "", database = pool } = {},
) {
  const normalizedCommand = String(command || "").toLowerCase();
  if (![
    "/employee",
    "/myconversations",
    "/takeover",
    "/returnai",
    "/mytasks",
    "/leads",
    "/followups",
    "/myprofile",
    "/visits",
  ].includes(normalizedCommand)) {
    return { status: "unsupported" };
  }
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const identity = chatType === "private" && chatId === telegramUserId
      ? await client.query(
          `SELECT u.id, u.display_name, u.email, u.role
           FROM telegram_employee_links e
           JOIN users u ON u.id = e.user_id
           WHERE e.chat_id = $1 AND e.telegram_user_id = $2
             AND e.unlinked_at IS NULL AND u.is_active = TRUE
             AND u.role IN ('admin', 'employee')
           FOR UPDATE OF e, u`,
          [chatId, telegramUserId],
        )
      : { rowCount: 0, rows: [] };
    if (!identity.rowCount) {
      await writeAccessLog(client, {
        telegramUserId,
        chatId,
        eventType: "employee_command_denied",
        command: normalizedCommand,
        outcome: "not_linked_or_not_private",
      });
      await client.query("COMMIT");
      return {
        status: "not_linked",
        message: "This CRM command requires a securely linked employee account. Generate a link code from your signed-in CRM profile, then send /link followed by the code in this private chat.",
      };
    }

    const employee = identity.rows[0];
    let message;
    let resultCount = 1;
    let controlNotification = null;
    if (normalizedCommand === "/employee") {
      message = [
        "Authorized ShinecoreX employee commands:",
        "/employee — show this command guide",
        "/myconversations — show conversations assigned to you",
        "/takeover <conversation-id> — take over a conversation",
        "/returnai <conversation-id> — return a conversation to AI",
        "/mytasks — show your assigned follow-up tasks",
        "/leads — view leads permitted for your role",
        "/visits — view visits permitted for your role",
        "/myprofile — view your CRM profile",
        "/unlink — disconnect this Telegram employee account",
      ].join("\n");
    } else if (normalizedCommand === "/myconversations") {
      const values = [];
      const scope = employee.role === "admin"
        ? ""
        : (values.push(employee.id), "AND c.assigned_to = $1");
      const conversations = await client.query(
        `SELECT c.id, c.channel, c.control_mode, c.waiting_for_employee,
                c.updated_at, l.customer_name
         FROM conversations c
         JOIN leads l ON l.id = c.lead_id
         WHERE c.control_mode = 'human' ${scope}
         ORDER BY c.updated_at DESC
         LIMIT 10`,
        values,
      );
      resultCount = conversations.rowCount;
      message = conversations.rowCount
        ? [
            "Your assigned CRM conversations:",
            ...conversations.rows.map((row, index) => (
              `${index + 1}. ${row.id} · ${row.customer_name || "Customer"}`
              + ` · ${row.channel} · ${row.control_mode}`
              + (row.waiting_for_employee ? " · waiting" : "")
            )),
          ].join("\n")
        : "There are no conversations assigned to your account.";
    } else if (normalizedCommand === "/takeover" || normalizedCommand === "/returnai") {
      const conversationId = String(argumentsText).trim();
      if (!conversationId) {
        message = `Usage: ${normalizedCommand} <conversation-id>`;
        resultCount = 0;
      } else {
        try {
          const mode = normalizedCommand === "/takeover" ? "human" : "ai";
          const result = await updateConversationControl(
            conversationId,
            mode,
            employee,
            normalizedCommand === "/takeover" ? employee.id : undefined,
          );
          controlNotification = result.notification_message || null;
          message = normalizedCommand === "/takeover"
            ? `Conversation ${conversationId} is now in human mode and assigned to ${employee.display_name}.`
            : `Conversation ${conversationId} was returned to AI mode.`;
          resultCount = 1;
        } catch (error) {
          if (error instanceof HttpError) {
            message = error.message;
            resultCount = 0;
          } else {
            throw error;
          }
        }
      }
    } else if (normalizedCommand === "/mytasks") {
      const values = [];
      const scope = employee.role === "admin"
        ? ""
        : (values.push(employee.id), "AND t.assigned_to = $1");
      const tasks = await client.query(
        `SELECT t.title, t.due_date, t.status, l.customer_name AS lead_name,
                p.name AS property_name
         FROM tasks t
         LEFT JOIN leads l ON l.id = t.lead_id
         LEFT JOIN properties p ON p.id = t.property_id
         WHERE t.status <> 'Completed' ${scope}
         ORDER BY t.due_date NULLS LAST, t.created_at
         LIMIT 10`,
        values,
      );
      resultCount = tasks.rowCount;
      message = tasks.rowCount
        ? [
            "Your CRM follow-up tasks:",
            ...tasks.rows.map((task, index) => (
              `${index + 1}. ${task.title}`
              + (task.due_date ? ` · Due ${String(task.due_date).slice(0, 10)}` : "")
              + (task.lead_name ? ` · ${task.lead_name}` : "")
              + ` · ${task.status}`
            )),
          ].join("\n")
        : "There are no assigned CRM follow-up tasks.";
    } else if (normalizedCommand === "/myprofile") {
      message = [
        "Your ShinecoreX CRM profile",
        `Name: ${employee.display_name}`,
        `Email: ${employee.email}`,
        `Role: ${employee.role}`,
      ].join("\n");
    } else if (normalizedCommand === "/leads") {
      const values = [];
      const scope = employee.role === "admin"
        ? ""
        : (values.push(employee.id), `WHERE l.assigned_to = $${values.length}`);
      const leads = await client.query(
        `SELECT l.id, l.customer_name, l.status, p.name AS property_name, p.city
         FROM leads l
         LEFT JOIN properties p ON p.id = l.property_id
         ${scope}
         ORDER BY l.updated_at DESC, l.id
         LIMIT 10`,
        values,
      );
      resultCount = leads.rowCount;
      message = leads.rowCount
        ? [
            `CRM leads available to you (${employee.role === "admin" ? "all authorized leads" : "assigned to you"}):`,
            ...leads.rows.map((lead, index) => (
              `${index + 1}. ${lead.customer_name} · ${lead.status}`
              + (lead.property_name ? ` · ${lead.property_name}${lead.city ? `, ${lead.city}` : ""}` : "")
            )),
            "",
            leads.rows.length === 10 ? "Showing the 10 most recently updated leads." : "",
          ].filter(Boolean).join("\n")
        : "There are no CRM leads available to your account.";
    } else if (normalizedCommand === "/followups") {
      const values = [];
      const scope = employee.role === "admin"
        ? ""
        : (values.push(employee.id), `AND t.assigned_to = $${values.length}`);
      const followups = await client.query(
        `SELECT t.title, t.due_date, t.status, l.customer_name AS lead_name, p.name AS property_name
         FROM tasks t
         LEFT JOIN leads l ON l.id = t.lead_id
         LEFT JOIN properties p ON p.id = t.property_id
         WHERE t.status <> 'Completed' ${scope}
         ORDER BY t.due_date NULLS LAST, t.created_at
         LIMIT 10`,
        values,
      );
      resultCount = followups.rowCount;
      message = followups.rowCount
        ? [
            `Pending and upcoming CRM follow-ups (${employee.role === "admin" ? "all authorized tasks" : "assigned to you"}):`,
            ...followups.rows.map((task, index) => (
              `${index + 1}. ${task.title}`
              + (task.due_date ? ` · Due ${String(task.due_date).slice(0, 10)}` : " · No due date")
              + (task.lead_name ? ` · ${task.lead_name}` : task.property_name ? ` · ${task.property_name}` : "")
              + ` · ${task.status}`
            )),
            "",
            followups.rows.length === 10 ? "Showing the 10 earliest open follow-ups." : "",
          ].filter(Boolean).join("\n")
        : "There are no pending or upcoming CRM follow-ups available to your account.";
    } else {
      const values = [];
      const scope = employee.role === "admin"
        ? ""
        : (values.push(employee.id), `AND v.assigned_to = $${values.length}`);
      const visits = await client.query(
        `SELECT v.id, v.starts_at, v.status, l.customer_name, p.name AS property_name
         FROM site_visits v
         JOIN leads l ON l.id = v.lead_id
         LEFT JOIN properties p ON p.id = v.property_id
         WHERE TRUE ${scope}
         ORDER BY v.starts_at DESC
         LIMIT 10`,
        values,
      );
      resultCount = visits.rowCount;
      message = visits.rowCount
        ? [
            `CRM site visits available to you (${employee.role === "admin" ? "all authorized visits" : "assigned to you"}):`,
            ...visits.rows.map((visit, index) => (
              `${index + 1}. ${visit.customer_name} · ${visit.property_name || "Property"}`
              + ` · ${String(visit.starts_at).slice(0, 16)} · ${visit.status}`
            )),
            "",
            visits.rows.length === 10 ? "Showing the 10 most recently scheduled open site visits." : "",
          ].filter(Boolean).join("\n")
        : "There are no CRM site visits available to your account.";
    }
    await writeAccessLog(client, {
      userId: employee.id,
      telegramUserId,
      chatId,
      eventType: "employee_command",
      command: normalizedCommand,
      outcome: "success",
      resultCount,
    });
    await client.query("COMMIT");
    return {
      status: "authorized",
      message,
      result_count: resultCount,
      ...(controlNotification ? { notification_message: controlNotification } : {}),
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function recordTelegramEmployeeReply(
  { chatId, telegramUserId, command, outcome, database = pool },
) {
  await writeAccessLog(database, {
    telegramUserId,
    chatId,
    eventType: "employee_reply_delivery",
    command,
    outcome,
  });
}
