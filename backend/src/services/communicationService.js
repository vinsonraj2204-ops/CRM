import { randomUUID } from "node:crypto";
import { pool } from "../db/pool.js";
import { HttpError } from "../errors.js";
import { recordActivity } from "./activityService.js";
import { stableConversationId } from "./conversationIdentity.js";
import { emitNotificationEvent } from "./notificationSocket.js";
import {
  callbackTime,
  formatCallbackTimeLabel,
  queueCallbackAssignmentEmails,
  queueCallbackConfirmationEmail,
} from "./callbackAssignmentService.js";
import { sendChannelMessage } from "./channelService.js";

function attachTelegramIdentity(conversations, identities) {
  const identityByConversationId = new Map(
    identities.map((identity) => [
      stableConversationId("telegram", identity.external_id),
      identity,
    ]),
  );
  return conversations.map((conversation) => {
    const identity = conversation.channel === "telegram"
      ? identityByConversationId.get(conversation.id)
      : null;
    return {
      ...conversation,
      telegram_chat_id: identity?.external_id || null,
      channel_username: identity?.metadata?.username || null,
    };
  });
}

export async function listCommunicationConversations({ channel = "", q = "", status = "", assigned_to = "" } = {}) {
  const values = [];
  const conditions = [];
  const includeCustomerContacts = !channel || channel === "email";
  if (channel) {
    values.push(channel);
    conditions.push(`c.channel = $${values.length}`);
  }
  if (q) {
    values.push(`%${q}%`);
    conditions.push(includeCustomerContacts
      ? `(COALESCE(l.customer_name, customer.full_name, c.email_address, '') ILIKE $${values.length}
        OR COALESCE(l.email, customer.email, c.email_address, '') ILIKE $${values.length}
        OR l.phone ILIKE $${values.length} OR c.subject ILIKE $${values.length})`
      : `(COALESCE(l.customer_name, '') ILIKE $${values.length}
        OR COALESCE(l.email, '') ILIKE $${values.length}
        OR l.phone ILIKE $${values.length} OR c.subject ILIKE $${values.length})`);
  }
  if (assigned_to) {
    values.push(assigned_to);
    conditions.push(`c.assigned_to = $${values.length}`);
  }
  if (status === "pending") conditions.push("c.control_mode = 'human' AND c.waiting_for_employee = TRUE");
  if (status === "open") conditions.push("NOT (c.control_mode = 'human' AND c.waiting_for_employee = TRUE)");
  if (status === "closed") conditions.push("FALSE");
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const contactSelect = includeCustomerContacts
    ? `c.customer_id,
       COALESCE(l.customer_name, customer.full_name, c.email_address) AS customer_name,
       COALESCE(l.email, customer.email, c.email_address) AS email, c.email_address,`
    : `NULL::uuid AS customer_id, l.customer_name, l.email, NULL::text AS email_address,`;
  const result = await pool.query(
    `SELECT c.id, c.channel, c.subject, c.control_mode, c.control_version,
            c.waiting_for_employee, c.assigned_to, c.created_at, c.updated_at,
            l.id AS lead_id, ${contactSelect} l.phone, l.status AS lead_status,
            l.requirements::text AS requirements, p.name AS property_name,
            CASE WHEN c.control_mode = 'human' AND c.waiting_for_employee THEN 'pending' ELSE 'open' END AS status,
            u.display_name AS assigned_to_name,
            latest.content AS last_message, latest.role AS last_message_role,
            latest.occurred_at AS last_message_at,
            c.updated_at AS last_activity,
            COALESCE(unread.total, 0)::int AS unread_count
     FROM conversations c
     LEFT JOIN leads l ON l.id = c.lead_id
     ${includeCustomerContacts ? "LEFT JOIN customers customer ON customer.id = c.customer_id" : ""}
     LEFT JOIN properties p ON p.id = l.property_id
     LEFT JOIN users u ON u.id = c.assigned_to
     LEFT JOIN LATERAL (
       SELECT content, role, occurred_at
       FROM chat_messages WHERE conversation_id = c.id
       ORDER BY id DESC LIMIT 1
     ) latest ON TRUE
     LEFT JOIN (
       SELECT conversation_id, COUNT(*) AS total
       FROM chat_messages WHERE role = 'customer' AND read_at IS NULL
       GROUP BY conversation_id
     ) unread ON unread.conversation_id = c.id
     ${where}
     ORDER BY c.updated_at DESC, c.id
     LIMIT 200`,
    values,
  );
  const telegramLeadIds = [...new Set(
    result.rows.filter((conversation) => conversation.channel === "telegram").map((conversation) => conversation.lead_id),
  )];
  if (!telegramLeadIds.length) return attachTelegramIdentity(result.rows, []);
  const identities = await pool.query(
    `SELECT lead_id, external_id, metadata
     FROM lead_identities
     WHERE channel = 'telegram' AND lead_id = ANY($1::uuid[])`,
    [telegramLeadIds],
  );
  return attachTelegramIdentity(result.rows, identities.rows);
}

export async function listEmailHistory(
  { q = "", direction = "", status = "", page = 1, limit = 50 } = {},
  { database = pool } = {},
) {
  const conditions = ["conversation.channel = 'email'"];
  const values = [];
  const add = (condition, value) => {
    values.push(value);
    conditions.push(condition.replace("?", `$${values.length}`));
  };
  if (q) {
    values.push(`%${q}%`);
    const placeholder = `$${values.length}`;
    conditions.push(`(
      COALESCE(lead.customer_name, customer.full_name, conversation.email_address, '') ILIKE ${placeholder}
      OR COALESCE(lead.email, customer.email, conversation.email_address, '') ILIKE ${placeholder}
      OR COALESCE(message.metadata #>> '{email,subject}', conversation.subject, '') ILIKE ${placeholder}
      OR message.content ILIKE ${placeholder}
      OR COALESCE(message.sender_name, sender.display_name, '') ILIKE ${placeholder}
      OR COALESCE(assigned.display_name, '') ILIKE ${placeholder}
    )`);
  }
  if (direction === "sent") conditions.push("message.role = 'employee'");
  if (direction === "received") conditions.push("message.role = 'customer'");
  if (status === "received") conditions.push("message.role = 'customer'");
  else if (status) {
    conditions.push("message.role = 'employee'");
    add("message.delivery_status = ?", status);
  }

  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 50));
  const pageValues = [...values, safeLimit, (safePage - 1) * safeLimit];
  const result = await database.query(
    `SELECT message.id::text AS id, message.conversation_id,
            CASE WHEN message.role = 'employee' THEN 'sent' ELSE 'received' END AS direction,
            message.role, message.sender_id,
            COALESCE(message.sender_name, sender.display_name, lead.customer_name) AS sender_name,
            CASE WHEN message.role = 'employee'
              THEN COALESCE(message.metadata #>> '{email,recipient}', conversation.email_address, lead.email)
              ELSE COALESCE(lead.email, customer.email, conversation.email_address, message.metadata #>> '{email,from_email}')
            END AS correspondent_email,
            CASE WHEN message.role = 'employee'
              THEN COALESCE(message.metadata #>> '{email,recipient}', conversation.email_address, lead.email)
              ELSE message.metadata #>> '{email,recipient}'
            END AS recipient_email,
            CASE WHEN message.role = 'employee'
              THEN COALESCE(message.metadata #>> '{email,recipient}', conversation.email_address, lead.email)
              ELSE COALESCE(message.sender_name, lead.customer_name, customer.full_name, conversation.email_address)
            END AS correspondent_name,
            COALESCE(message.metadata #>> '{email,subject}', conversation.subject, '') AS subject,
            message.content, LEFT(message.content, 280) AS preview,
            (message.role = 'customer' AND message.read_at IS NULL
              AND message.metadata #>> '{email,unread}' = 'true') AS is_unread,
            message.metadata->'attachments' AS attachments,
            lead.id AS lead_id, conversation.customer_id,
            COALESCE(lead.customer_name, customer.full_name) AS customer_name,
            CASE WHEN message.role = 'employee'
              THEN COALESCE(message.sender_name, sender.display_name)
              ELSE assigned.display_name
            END AS employee_name,
            CASE WHEN message.role = 'customer' THEN 'received' ELSE message.delivery_status END AS status,
            message.delivery_status, message.occurred_at,
            COUNT(*) OVER()::int AS total_count
     FROM chat_messages message
     JOIN conversations conversation ON conversation.id = message.conversation_id
     LEFT JOIN leads lead ON lead.id = conversation.lead_id
     LEFT JOIN customers customer ON customer.id = conversation.customer_id
     LEFT JOIN users sender ON sender.id = message.sender_id
     LEFT JOIN users assigned ON assigned.id = conversation.assigned_to
     WHERE ${conditions.join(" AND ")}
     ORDER BY message.occurred_at DESC, message.id DESC
     LIMIT $${pageValues.length - 1} OFFSET $${pageValues.length}`,
    pageValues,
  );
  const total = result.rows.length ? Number(result.rows[0].total_count) : 0;
  return {
    emails: result.rows.map(({ total_count, ...email }) => email),
    total,
    page: safePage,
    limit: safeLimit,
  };
}

export async function markEmailMessageRead(conversationId, messageId, { database = pool } = {}) {
  const result = await database.query(
    `UPDATE chat_messages message
     SET read_at = COALESCE(message.read_at, NOW())
     FROM conversations conversation
     WHERE message.id = $2 AND message.conversation_id = $1
       AND conversation.id = message.conversation_id
       AND conversation.channel = 'email' AND message.role = 'customer'
     RETURNING message.id::text AS id`,
    [conversationId, messageId],
  );
  if (!result.rowCount) throw new HttpError(404, "Incoming email message not found.", "EMAIL_MESSAGE_NOT_FOUND");
  return { id: result.rows[0].id, is_unread: false };
}

export async function getCommunicationMessages(conversationId, afterId = null, limit = 100) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const conversation = await client.query(
      `SELECT c.id, c.channel, c.control_mode, c.waiting_for_employee, c.assigned_to,
              l.id AS lead_id, l.customer_name, l.email, l.phone,
              l.requirements::text AS requirements,
              p.name AS property_name, u.display_name AS assigned_to_name,
              CASE WHEN c.control_mode = 'human' AND c.waiting_for_employee THEN 'pending' ELSE 'open' END AS status
       FROM conversations c LEFT JOIN leads l ON l.id = c.lead_id
       LEFT JOIN properties p ON p.id = l.property_id
       LEFT JOIN users u ON u.id = c.assigned_to
       WHERE c.id = $1 FOR UPDATE OF c`,
      [conversationId],
    );
    if (!conversation.rowCount) throw new HttpError(404, "Conversation not found.", "CONVERSATION_NOT_FOUND");
    let conversationData = conversation.rows[0];
    if (conversationData.channel === "email") {
      const contact = await client.query(
        `SELECT c.customer_id, c.email_address,
                COALESCE(l.customer_name, customer.full_name, c.email_address) AS customer_name,
                COALESCE(l.email, customer.email, c.email_address) AS email
         FROM conversations c
         LEFT JOIN leads l ON l.id = c.lead_id
         LEFT JOIN customers customer ON customer.id = c.customer_id
         WHERE c.id = $1`,
        [conversationId],
      );
      Object.assign(conversationData, contact.rows[0]);
    } else {
      conversationData.customer_id = null;
      conversationData.email_address = null;
    }
    if (conversationData.channel === "telegram") {
      const identities = await client.query(
        `SELECT external_id, metadata FROM lead_identities
         WHERE lead_id = $1 AND channel = 'telegram'`,
        [conversationData.lead_id],
      );
      conversationData = attachTelegramIdentity([conversationData], identities.rows)[0];
    } else {
      conversationData = attachTelegramIdentity([conversationData], [])[0];
    }
    await client.query(
      "UPDATE chat_messages SET read_at = NOW() WHERE conversation_id = $1 AND role = 'customer' AND read_at IS NULL",
      [conversationId],
    );
    const result = await client.query(
      `SELECT message.id::text, message.role, message.sender_id,
              message.sender_name, sender.display_name AS sender_display_name,
              sender.profile_image_url AS sender_profile_image_url,
              message.content, message.delivery_status, message.occurred_at,
              message.read_at, message.metadata
       FROM chat_messages message
       LEFT JOIN users sender ON sender.id = message.sender_id
       WHERE message.conversation_id = $1
         AND ($2::bigint IS NULL OR message.id > $2::bigint)
       ORDER BY message.id LIMIT $3`,
      [conversationId, afterId, Math.min(100, Math.max(1, Number(limit) || 100))],
    );
    const controlEvents = await client.query(
      `SELECT id::text, event_type, actor_name, previous_mode, new_mode,
              previous_assigned_to, previous_assignee_name, assigned_to, assignee_name, created_at
       FROM conversation_control_events
       WHERE conversation_id = $1
       ORDER BY created_at, id`,
      [conversationId],
    );
    await client.query("COMMIT");
    return {
      conversation: conversationData,
      messages: result.rows.map(({ sender_display_name, ...message }) => ({
        ...message,
        sender_name: message.role === "employee"
          ? sender_display_name || message.sender_name
          : message.sender_name || sender_display_name,
      })),
      control_events: controlEvents.rows,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function insertConversationControlEvent(client, event) {
  let message = null;
  if (event.notice && event.channel === "telegram") {
    const result = await client.query(
      `INSERT INTO chat_messages (
         conversation_id, external_id, role, sender_id, sender_name, content, delivery_status, metadata
       ) VALUES ($1,$2,$3,$4,$5,$6,'queued',$7::jsonb)
       RETURNING id::text, content`,
      [
        event.conversationId,
        `crm:control:${event.conversationId}:${event.controlVersion}:${event.eventType}`,
        event.notice.role,
        event.notice.role === "employee" ? event.actorId : null,
        event.notice.senderName,
        event.notice.content,
        JSON.stringify({ control_event: event.eventType, control_version: event.controlVersion }),
      ],
    );
    message = result.rows[0];
  }
  const saved = await client.query(
    `INSERT INTO conversation_control_events (
       conversation_id, control_version, event_type, actor_id, actor_name,
       previous_mode, new_mode, previous_assigned_to, previous_assignee_name,
       assigned_to, assignee_name, message_id
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     RETURNING id::text, created_at`,
    [
      event.conversationId,
      event.controlVersion,
      event.eventType,
      event.actorId,
      event.actorName,
      event.previousMode,
      event.newMode,
      event.previousAssignedTo,
      event.previousAssigneeName,
      event.assignedTo,
      event.assigneeName,
      message?.id || null,
    ],
  );
  await recordActivity({
    activity_key: `conversation:${event.conversationId}:control:${event.controlVersion}:${event.eventType}:${event.assignedTo || "unassigned"}`,
    employee_id: event.actorId,
    employee_name: event.actorName,
    action: {
      customer_requested_handoff: "Customer requested human assistance",
      employee_takeover: "Employee took over conversation",
      returned_to_ai: "Employee returned conversation to AI",
      reassigned: "Conversation assignment changed",
    }[event.eventType],
    module: "communication",
    record_id: event.conversationId,
    previous_status: event.previousMode,
    new_status: event.newMode,
  }, { database: client });
  return {
    event: saved.rows[0],
    message: message ? { ...message, event_type: event.eventType } : null,
  };
}

async function pendingControlNotice(client, conversationId, controlVersion, eventType) {
  const eventTypes = Array.isArray(eventType) ? eventType : [eventType];
  const result = await client.query(
    `SELECT m.id::text, m.content, e.event_type
     FROM conversation_control_events e
     JOIN chat_messages m ON m.id = e.message_id
     WHERE e.conversation_id = $1 AND e.control_version = $2
       AND e.event_type = ANY($3::text[]) AND m.delivery_status IN ('queued', 'failed')
     ORDER BY e.id DESC LIMIT 1`,
    [conversationId, controlVersion, eventTypes],
  );
  return result.rows[0] || null;
}

export async function updateConversationControl(
  conversationId,
  mode,
  user,
  assignedTo,
  { database = pool, acknowledge = true } = {},
) {
  if (!user || !["admin", "employee"].includes(user.role)) {
    throw new HttpError(403, "An authorized CRM employee is required.", "FORBIDDEN");
  }
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const conversationResult = await client.query(
      `SELECT c.id, c.channel, c.control_mode, c.control_version,
              c.waiting_for_employee, c.assigned_to, c.lead_id,
              assigned.display_name AS assigned_to_name
       FROM conversations c
       LEFT JOIN users assigned ON assigned.id = c.assigned_to
       WHERE c.id = $1 FOR UPDATE OF c`,
      [conversationId],
    );
    if (!conversationResult.rowCount) throw new HttpError(404, "Conversation not found.", "CONVERSATION_NOT_FOUND");
    const current = conversationResult.rows[0];
    if (mode === "ai" && current.control_mode === "human"
        && current.assigned_to && current.assigned_to !== user.id && user.role !== "admin") {
      throw new HttpError(403, "Only the assigned employee or an administrator can return this conversation to AI.", "CONVERSATION_CONTROL_FORBIDDEN");
    }

    const targetAssigneeId = mode === "ai"
      ? null
      : assignedTo !== undefined
        ? assignedTo
        : current.assigned_to || user.id;
    let targetAssigneeName = targetAssigneeId === current.assigned_to
      ? current.assigned_to_name
      : null;
    if (targetAssigneeId) {
      const assignee = await client.query(
        "SELECT id, display_name FROM users WHERE id = $1 AND is_active = TRUE AND role IN ('admin','employee')",
        [targetAssigneeId],
      );
      if (!assignee.rowCount) throw new HttpError(400, "Select an active CRM employee.", "INVALID_ASSIGNEE");
      targetAssigneeName = assignee.rows[0].display_name;
    }
    const assignmentChanged = current.assigned_to !== targetAssigneeId;
    if (mode === "human" && assignmentChanged && current.assigned_to && user.role !== "admin") {
      throw new HttpError(409, "Only an administrator can reassign a conversation that already has an owner.", "CONVERSATION_ALREADY_ASSIGNED");
    }
    if (assignmentChanged && targetAssigneeId && targetAssigneeId !== user.id && user.role !== "admin") {
      throw new HttpError(403, "Only an administrator can assign a conversation to another employee.", "CONVERSATION_ASSIGNMENT_FORBIDDEN");
    }
    if (mode === "human" && current.assigned_to && current.assigned_to !== user.id && user.role !== "admin") {
      throw new HttpError(409, "This conversation is assigned to another employee. Ask an administrator to reassign it.", "CONVERSATION_ALREADY_ASSIGNED");
    }

    const waitingForEmployee = mode === "human" && (!targetAssigneeId || !acknowledge);
    const stateChanged = current.control_mode !== mode
      || assignmentChanged
      || current.waiting_for_employee !== waitingForEmployee;
    const controlVersion = current.control_version + (stateChanged ? 1 : 0);
    await client.query(
      `UPDATE conversations
       SET control_mode = $2, control_version = $3,
           waiting_for_employee = $4, assigned_to = $5, updated_at = NOW()
       WHERE id = $1`,
      [conversationId, mode, controlVersion, waitingForEmployee, targetAssigneeId],
    );
    let updatedNotifications = [];
    if (mode === "human" && targetAssigneeId) {
      const update = acknowledge
        ? `UPDATE notifications
           SET assigned_to = COALESCE($2, assigned_to),
               first_response_at = COALESCE(first_response_at, NOW()),
               sla_met = COALESCE(response_deadline_at >= NOW(), FALSE),
               response_status = 'Responded',
               read_at = COALESCE(read_at, NOW()),
               acknowledged_at = COALESCE(acknowledged_at, NOW())
           WHERE conversation_id = $1 AND kind = 'customer_assistance'
             AND (first_response_at IS NULL OR response_status <> 'Responded')
           RETURNING id::text`
        : `UPDATE notifications
           SET assigned_to = COALESCE($2, assigned_to),
               response_status = CASE WHEN response_status = 'Pending' THEN 'Assigned' ELSE response_status END
           WHERE conversation_id = $1 AND kind = 'customer_assistance'
             AND acknowledged_at IS NULL
           RETURNING id::text`;
      const updated = await client.query(update, [conversationId, targetAssigneeId]);
      updatedNotifications = updated.rows.map((row) => row.id);
    } else if (mode === "ai") {
      const updated = await client.query(
        `UPDATE notifications
         SET acknowledged_at = COALESCE(acknowledged_at, NOW()),
             read_at = COALESCE(read_at, NOW()),
             response_status = 'Resolved'
         WHERE conversation_id = $1 AND kind = 'customer_assistance'
           AND acknowledged_at IS NULL
         RETURNING id::text`,
        [conversationId],
      );
      updatedNotifications = updated.rows.map((row) => row.id);
      if (current.channel === "telegram") {
        await client.query(
          `UPDATE leads
           SET requirements = jsonb_set(
             COALESCE(requirements, '{}'::jsonb),
             '{telegram_search_state}',
             (CASE
               WHEN jsonb_typeof(requirements->'telegram_search_state') = 'object'
               THEN requirements->'telegram_search_state'
               ELSE '{}'::jsonb
             END) || '{"pendingAction":null,"pendingActionRetries":0,"bookingDraft":null,"selectedPropertyId":null,"selectedVisitId":null}'::jsonb,
             TRUE
           )
           WHERE id = (
             SELECT lead_id FROM conversations WHERE id = $1
           )`,
          [conversationId],
        );
      }
    }
    if (mode === "human" && targetAssigneeId && current.lead_id) {
      const leadAssignment = await client.query(
        `UPDATE leads
         SET assigned_to = $2,
             assigned_at = CASE
               WHEN assigned_to IS DISTINCT FROM $2 THEN NOW()
               ELSE COALESCE(assigned_at, NOW())
             END,
             updated_at = NOW()
         WHERE id = $1
         RETURNING id`,
        [current.lead_id, targetAssigneeId],
      );
      if (!leadAssignment.rowCount) {
        throw new HttpError(409, "The conversation's linked CRM lead could not be assigned.", "CONVERSATION_LEAD_ASSIGNMENT_FAILED");
      }
    }

    const returnedToAi = current.control_mode === "human" && mode === "ai";
    const becameEmployeeOwned = mode === "human" && targetAssigneeId
      && (current.control_mode !== "human" || current.waiting_for_employee || !current.assigned_to);
    const eventType = returnedToAi
      ? "returned_to_ai"
      : acknowledge && (becameEmployeeOwned || (mode === "human" && assignmentChanged && targetAssigneeId === user.id))
        ? "employee_takeover"
        : assignmentChanged && (acknowledge || current.assigned_to)
          ? "reassigned"
          : null;
    let notice = null;
    if (eventType && stateChanged) {
      const controlNotice = eventType === "employee_takeover" && current.channel === "telegram"
        ? {
          role: "employee",
          senderName: user.display_name,
          content: `A ShinecoreX team member, ${user.display_name}, has joined this conversation and will help you here.`,
        }
        : eventType === "returned_to_ai" && current.channel === "telegram"
          ? {
            role: "assistant",
            senderName: "ShinecoreX AI Assistant",
            content: "The ShinecoreX AI assistant is available again. Send a message whenever you need help.",
          }
          : eventType === "reassigned" && current.channel === "telegram"
            ? {
              role: "assistant",
              senderName: "ShinecoreX Properties",
              content: `Your ShinecoreX conversation is now assigned to ${targetAssigneeName}.`,
            }
          : null;
      const event = await insertConversationControlEvent(client, {
        conversationId,
        controlVersion,
        eventType,
        actorId: user.id,
        actorName: user.display_name,
        previousMode: current.control_mode,
        newMode: mode,
        previousAssignedTo: current.assigned_to,
        previousAssigneeName: current.assigned_to_name,
        assignedTo: targetAssigneeId,
        assigneeName: targetAssigneeName,
        channel: current.channel,
        notice: controlNotice,
      });
      notice = event.message;
    } else if (acknowledge && !stateChanged && ["human", "ai"].includes(mode)) {
      const retryEvent = mode === "human"
        ? ["employee_takeover", "reassigned"]
        : "returned_to_ai";
      notice = await pendingControlNotice(client, conversationId, controlVersion, retryEvent);
    }

    await client.query("COMMIT");
    if (updatedNotifications.length) {
      emitNotificationEvent(acknowledge ? "notification:acknowledged" : "notification:updated", {
        notificationIds: updatedNotifications,
      });
    }
    return {
      id: current.id,
      mode,
      version: controlVersion,
      waiting_for_employee: waitingForEmployee,
      assigned_to: targetAssigneeId,
      notification_message: notice,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function assignConversation(conversationId, employeeId, user) {
  const current = await pool.query(
    "SELECT control_mode FROM conversations WHERE id = $1",
    [conversationId],
  );
  if (!current.rowCount) throw new HttpError(404, "Conversation not found.", "CONVERSATION_NOT_FOUND");
  return updateConversationControl(
    conversationId,
    current.rows[0].control_mode,
    user,
    employeeId,
    { acknowledge: false },
  );
}

export async function listEmployees(role = "") {
  const result = await pool.query(
    `SELECT id, display_name, email, role, profile_image_url FROM users
     WHERE is_active = TRUE AND ($1 = '' OR role = $1)
     ORDER BY display_name, id`,
    [role],
  );
  return result.rows;
}

export async function listNotifications({ unread = false, pending = false, limit = 50 } = {}) {
  await pool.query(
    `UPDATE notifications
     SET response_status = 'Overdue'
     WHERE kind IN ('customer_assistance', 'callback_request')
       AND response_status IN ('Pending', 'Assigned')
       AND first_response_at IS NULL
       AND acknowledged_at IS NULL
       AND response_deadline_at <= NOW()`,
  );
  const conditions = [];
  if (unread) conditions.push("n.read_at IS NULL");
  if (pending) conditions.push("n.acknowledged_at IS NULL AND n.response_status IS DISTINCT FROM 'Resolved' AND (n.site_visit_id IS NULL OR v.status NOT IN ('Completed', 'Cancelled'))");
  const result = await pool.query(
    `SELECT n.id::text, n.kind, n.channel, n.title, n.body, n.lead_id, n.conversation_id,
            n.site_visit_id, n.reservation_id, n.callback_request_id,
            n.created_at, n.read_at, n.viewed_at,
            n.acknowledged_at, n.callback_confirmed_at,
            n.additional_question, n.response_deadline_at, n.response_status,
            n.first_response_at, n.sla_met,
            COALESCE(l.requirements #>> '{customer_identity_conflict,reason}', '') <> ''
              AS customer_identity_conflict,
            (SELECT delivery.status FROM callback_assignment_email_deliveries delivery
             WHERE delivery.notification_id = n.id AND delivery.recipient_type = 'employee'
             ORDER BY delivery.id DESC LIMIT 1) AS employee_email_status,
            (SELECT delivery.status FROM callback_assignment_email_deliveries delivery
             WHERE delivery.notification_id = n.id AND delivery.recipient_type = 'customer'
             ORDER BY delivery.id DESC LIMIT 1) AS customer_email_status,
            (SELECT delivery.status FROM callback_assignment_email_deliveries delivery
             WHERE delivery.notification_id = n.id AND delivery.recipient_type = 'customer_confirmation'
             ORDER BY delivery.id DESC LIMIT 1) AS customer_confirmation_email_status,
            COALESCE(
              l.requirements #>> '{callback_enquiry,preferred_callback,date}',
              l.requirements #>> '{callback_workflow,preferred_callback,date}',
              l.requirements->>'preferred_callback_date'
            ) AS requested_callback_date,
            COALESCE(
              l.requirements #>> '{callback_enquiry,preferred_callback,time}',
              l.requirements #>> '{callback_workflow,preferred_callback,time}',
              l.requirements->>'preferred_callback_time'
            ) AS requested_callback_time,
            COALESCE(
              l.requirements #>> '{callback_enquiry,preferred_callback,timezone}',
              l.requirements #>> '{callback_workflow,preferred_callback,timezone}',
              l.requirements->>'preferred_callback_timezone',
              'Asia/Kolkata'
            ) AS requested_callback_timezone,
            COALESCE(
              l.requirements #>> '{callback_enquiry,preferred_callback,at}',
              l.requirements #>> '{callback_workflow,preferred_callback,at}',
              l.requirements->>'preferred_callback_at'
            ) AS requested_callback_at,
            COALESCE(
              l.requirements #>> '{callback_enquiry,location}',
              l.requirements #>> '{callback_workflow,location}',
              l.requirements #>> '{callback_enquiry,requirements,location}',
              l.requirements->>'location',
              ''
            ) AS callback_location,
            CASE WHEN n.kind = 'callback_request' THEN n.assigned_to
              ELSE COALESCE(n.assigned_to, v.assigned_to, c.assigned_to)
            END AS assigned_to,
            CASE WHEN n.kind = 'callback_request' THEN assigned.display_name
              ELSE COALESCE(assigned.display_name, conversation_assigned.display_name)
            END AS assigned_to_name,
            CASE
              WHEN n.response_status = 'Resolved' OR v.status IN ('Completed', 'Cancelled') THEN 'RESOLVED'
              WHEN n.acknowledged_at IS NOT NULL THEN 'ACKNOWLEDGED'
              WHEN (
                CASE WHEN n.kind = 'callback_request' THEN n.assigned_to
                  ELSE COALESCE(n.assigned_to, v.assigned_to, c.assigned_to)
                END
              ) IS NOT NULL THEN 'ASSIGNED'
              WHEN n.viewed_at IS NOT NULL THEN 'VIEWED'
              WHEN n.created_at >= NOW() - INTERVAL '15 seconds' THEN 'NEW'
              ELSE 'PENDING'
            END AS notification_state,
            l.customer_name, l.phone, l.email,
            v.starts_at, v.timezone, v.source AS visit_source,
            COALESCE(p.name, lead_property.name, v.property_snapshot->>'property_name') AS property_name,
            COALESCE(p.location, lead_property.location, v.property_snapshot->>'location', '') AS property_location,
            COALESCE(p.city, lead_property.city, '') AS property_city,
            COALESCE(p.images->>0, lead_property.images->>0, v.property_snapshot->>'image_url') AS property_image
     FROM notifications n
     LEFT JOIN site_visits v ON v.id = n.site_visit_id
     LEFT JOIN conversations c ON c.id = n.conversation_id
     LEFT JOIN leads l ON l.id = COALESCE(n.lead_id, v.lead_id)
     LEFT JOIN properties p ON p.id = v.property_id
     LEFT JOIN properties lead_property ON lead_property.id = l.property_id
     LEFT JOIN users assigned ON assigned.id = CASE
       WHEN n.kind = 'callback_request' THEN n.assigned_to
       ELSE COALESCE(n.assigned_to, v.assigned_to)
     END
     LEFT JOIN users conversation_assigned ON conversation_assigned.id = c.assigned_to
     ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
     ORDER BY CASE WHEN n.kind = 'callback_request' THEN 0 ELSE 1 END,
              n.created_at DESC, n.id DESC
     LIMIT $1`,
    [Math.min(100, Math.max(1, Number(limit) || 50))],
  );
  const count = await pool.query("SELECT COUNT(*)::int AS unread_count FROM notifications WHERE read_at IS NULL");
  const pendingCount = await pool.query(
    `SELECT COUNT(*)::int AS pending_count
     FROM notifications n
     LEFT JOIN site_visits v ON v.id = n.site_visit_id
     WHERE n.acknowledged_at IS NULL
       AND n.response_status IS DISTINCT FROM 'Resolved'
       AND (n.site_visit_id IS NULL OR v.status NOT IN ('Completed', 'Cancelled'))`,
  );
  return {
    notifications: result.rows,
    unread_count: count.rows[0].unread_count,
    pending_count: pendingCount.rows[0].pending_count,
  };
}

export async function assignNotification(
  notificationId,
  assignedTo,
  { actor, actorId = actor?.id, reassign = false, takeover = false, database = pool } = {},
) {
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    if (!actor || !["admin", "employee"].includes(actor.role)) {
      throw new HttpError(403, "An authorized CRM employee is required.", "FORBIDDEN");
    }
    const notificationResult = await client.query(
      `SELECT n.id, n.kind, COALESCE(n.lead_id, v.lead_id) AS lead_id,
              n.assigned_to, n.site_visit_id, n.conversation_id, n.response_status,
              n.callback_request_id,
              v.assigned_to AS visit_assigned_to,
              l.customer_name, l.email AS customer_email, l.phone AS customer_phone,
              l.requirements, p.name AS property_name
       FROM notifications n
       LEFT JOIN site_visits v ON v.id = n.site_visit_id
       LEFT JOIN leads l ON l.id = COALESCE(n.lead_id, v.lead_id)
       LEFT JOIN properties p ON p.id = COALESCE(v.property_id, l.property_id)
       WHERE n.id = $1 AND n.kind IN ('site_visit', 'customer_assistance', 'customer_message', 'callback_request')
       FOR UPDATE OF n`,
      [notificationId],
    );
    if (!notificationResult.rowCount) throw new HttpError(404, "CRM notification not found.", "NOTIFICATION_NOT_FOUND");
    const current = notificationResult.rows[0];
    if (!current.conversation_id) {
      throw new HttpError(409, "This notification is not linked to an active conversation.", "INVALID_CONVERSATION_NOTIFICATION");
    }

    const conversationResult = await client.query(
      `SELECT c.channel, c.lead_id, c.control_mode, c.control_version, c.waiting_for_employee,
              c.assigned_to, assigned.display_name AS assigned_to_name
       FROM conversations c
       LEFT JOIN users assigned ON assigned.id = c.assigned_to
       WHERE c.id = $1 FOR UPDATE OF c`,
      [current.conversation_id],
    );
    if (!conversationResult.rowCount) {
      throw new HttpError(404, "Conversation not found.", "CONVERSATION_NOT_FOUND");
    }
    const conversation = conversationResult.rows[0];
    const openCallbackResult = await client.query(
      `SELECT callback.id::text, callback.lead_id, callback.assigned_to,
              callback.conversation_id, callback.callback_request_id,
              callback.callback_confirmed_at, callback.response_status,
              lead.requirements
       FROM notifications callback
       JOIN leads lead ON lead.id = callback.lead_id
       WHERE callback.conversation_id = $1
         AND callback.kind = 'callback_request'
         AND callback.callback_request_id IS NOT NULL
         AND callback.callback_confirmed_at IS NULL
       ORDER BY callback.id DESC
       LIMIT 1
       FOR UPDATE OF callback`,
      [current.conversation_id],
    );
    const callbackToProcess = openCallbackResult.rows[0]
      || (current.kind === "callback_request" && current.callback_request_id
        ? current
        : null);
    if (callbackToProcess?.lead_id && conversation.lead_id
        && callbackToProcess.lead_id !== conversation.lead_id) {
      throw new HttpError(409, "The callback notification and conversation do not link to the same CRM lead.", "CALLBACK_LEAD_LINK_MISMATCH");
    }
    if (current.kind !== "callback_request"
        && current.lead_id && conversation.lead_id && current.lead_id !== conversation.lead_id) {
      throw new HttpError(409, "The notification and conversation do not link to the same CRM lead.", "REQUEST_LEAD_LINK_MISMATCH");
    }
    if (current.kind === "callback_request") {
      if (!current.callback_request_id) {
        throw new HttpError(409, "This callback request has no stable callback reference.", "CALLBACK_REFERENCE_MISSING");
      }
      if (!current.lead_id || current.lead_id !== conversation.lead_id) {
        throw new HttpError(409, "The callback notification and conversation do not link to the same CRM lead.", "CALLBACK_LEAD_LINK_MISMATCH");
      }
    }
    const linkedLeadId = callbackToProcess?.lead_id || current.lead_id || conversation.lead_id;
    if (current.kind === "site_visit" && !linkedLeadId) {
      throw new HttpError(409, "The site visit has no linked CRM lead to assign.", "SITE_VISIT_LEAD_LINK_MISSING");
    }
    if (actor.role !== "admin" && assignedTo !== actor.id) {
      throw new HttpError(403, "Only an administrator can assign a request to another employee.", "CONVERSATION_ASSIGNMENT_FORBIDDEN");
    }
    if (actor.role !== "admin" && conversation.assigned_to && conversation.assigned_to !== actor.id) {
      throw new HttpError(409, "This conversation is assigned to another employee. Ask an administrator to reassign it.", "CONVERSATION_ALREADY_ASSIGNED");
    }
    if (reassign && actor.role !== "admin") {
      throw new HttpError(403, "Only an administrator can reassign a request.", "CONVERSATION_ASSIGNMENT_FORBIDDEN");
    }

    const employeeResult = await client.query(
      "SELECT id, display_name, email FROM users WHERE id = $1 AND is_active = TRUE AND role IN ('admin','employee')",
      [assignedTo],
    );
    if (!employeeResult.rowCount) throw new HttpError(400, "Select an active CRM employee.", "INVALID_ASSIGNEE");

    const currentOwner = current.assigned_to
      || current.visit_assigned_to
      || (callbackToProcess ? callbackToProcess.assigned_to : conversation.assigned_to);
    if (currentOwner && currentOwner !== assignedTo && !reassign) {
      throw new HttpError(409, "This request is already assigned. Confirm reassignment to change its owner.", "NOTIFICATION_ALREADY_ASSIGNED");
    }

    await client.query(
      `UPDATE notifications
       SET assigned_to = $2,
           first_response_at = CASE WHEN $3 THEN COALESCE(first_response_at, NOW()) ELSE first_response_at END,
           sla_met = CASE WHEN $3 THEN COALESCE(response_deadline_at >= NOW(), FALSE) ELSE sla_met END,
           response_status = CASE WHEN $3 THEN 'Responded' ELSE
             CASE WHEN kind = 'callback_request' AND response_status <> 'Resolved' THEN 'Assigned'
               WHEN response_status = 'Pending' THEN 'Assigned' ELSE response_status END
           END,
           read_at = CASE WHEN $3 THEN COALESCE(read_at, NOW()) ELSE read_at END,
           acknowledged_at = CASE WHEN $3 THEN COALESCE(acknowledged_at, NOW()) ELSE acknowledged_at END
       WHERE id = $1`,
      [notificationId, assignedTo, takeover],
    );
    await client.query(
      `UPDATE site_visits
       SET assigned_to = $2,
           status = CASE WHEN status = 'Pending Confirmation' THEN 'Assigned' ELSE status END,
           updated_at = NOW()
       WHERE id = $1`,
      [current.site_visit_id, assignedTo],
    );
    const callbackOnlyAssignment = current.kind === "callback_request" && !takeover;
    await client.query(
      `UPDATE conversations SET assigned_to = $2,
         control_mode = CASE WHEN $4 THEN 'human' ELSE control_mode END,
         control_version = control_version + CASE
           WHEN $4 AND (control_mode <> 'human' OR waiting_for_employee OR assigned_to IS DISTINCT FROM $2) THEN 1
           ELSE 0 END,
         waiting_for_employee = CASE WHEN $4 THEN $3 ELSE waiting_for_employee END,
         updated_at = NOW()
       WHERE id = $1`,
      [current.conversation_id, assignedTo, !takeover, !callbackOnlyAssignment],
    );
    if (callbackToProcess && callbackToProcess.id !== current.id) {
      await client.query(
        `UPDATE notifications
         SET assigned_to = $2,
             response_status = CASE WHEN response_status = 'Pending' THEN 'Assigned' ELSE response_status END
         WHERE id = $1`,
        [callbackToProcess.id, assignedTo],
      );
    }
    const stateChanged = !callbackOnlyAssignment && (conversation.control_mode !== "human"
      || conversation.waiting_for_employee !== !takeover
      || conversation.assigned_to !== assignedTo);
    const controlVersion = Number(conversation.control_version) + Number(stateChanged);
    let eventType = null;
    if (!callbackOnlyAssignment) {
      if (takeover) {
        eventType = conversation.control_mode !== "human" || conversation.waiting_for_employee
          ? "employee_takeover"
          : conversation.assigned_to && conversation.assigned_to !== assignedTo
            ? "reassigned"
            : null;
      } else if (conversation.assigned_to && conversation.assigned_to !== assignedTo) {
        eventType = "reassigned";
      }
    }
    let controlNotice = null;
    if (eventType && stateChanged) {
      const notice = eventType === "employee_takeover" && conversation.channel === "telegram"
        ? {
          role: "employee",
          senderName: actor.display_name,
          content: `A HAVEN team member, ${actor.display_name}, has joined this conversation and will help you here.`,
        }
        : eventType === "reassigned" && conversation.channel === "telegram"
          ? {
            role: "assistant",
            senderName: "HAVEN Real Estate",
            content: `Your HAVEN conversation is now assigned to ${employeeResult.rows[0].display_name}.`,
          }
        : null;
      const event = await insertConversationControlEvent(client, {
        conversationId: current.conversation_id,
        controlVersion,
        eventType,
        actorId,
        actorName: actor.display_name,
        previousMode: conversation.control_mode,
        newMode: "human",
        previousAssignedTo: conversation.assigned_to,
        previousAssigneeName: conversation.assigned_to_name,
        assignedTo,
        assigneeName: employeeResult.rows[0].display_name,
        channel: conversation.channel,
        notice,
      });
      controlNotice = event.message;
    } else if (!stateChanged && !callbackOnlyAssignment) {
      controlNotice = await pendingControlNotice(
        client,
        current.conversation_id,
        controlVersion,
        ["employee_takeover", "reassigned"],
      );
    }
    if (current.site_visit_id && current.visit_assigned_to !== assignedTo) {
      await client.query(
        `INSERT INTO site_visit_history (site_visit_id, event_type, details, changed_by)
         VALUES ($1, 'reassigned', $2::jsonb, $3)`,
        [
          current.site_visit_id,
          JSON.stringify({
            previous: current.visit_assigned_to,
            next: assignedTo,
            next_name: employeeResult.rows[0].display_name,
          }),
          actorId || null,
        ],
      );
    }
    if (linkedLeadId) {
      const leadAssignment = await client.query(
        `UPDATE leads
         SET assigned_to = $2,
             assigned_at = CASE
               WHEN assigned_to IS DISTINCT FROM $2 THEN NOW()
               ELSE COALESCE(assigned_at, NOW())
             END,
             updated_at = NOW()
         WHERE id = $1
         RETURNING id`,
        [linkedLeadId, assignedTo],
      );
      if (!leadAssignment.rowCount) {
        const code = current.kind === "callback_request"
          ? "CALLBACK_LEAD_ASSIGNMENT_FAILED"
          : "REQUEST_LEAD_ASSIGNMENT_FAILED";
        const message = current.kind === "callback_request"
          ? "The callback's linked CRM lead could not be assigned."
          : "The request's linked CRM lead could not be assigned.";
        throw new HttpError(409, message, code);
      }
    }
    const callbackNotificationMessages = [];
    if (callbackToProcess) {
      const requirements = callbackToProcess.requirements || current.requirements || {};
      const callbackDetails = callbackTime(requirements);
      const callbackDate = callbackDetails?.date;
      const requestedCallbackTime = callbackDetails?.time;
      const timezone = callbackDetails?.timezone || "Asia/Kolkata";
      const timeText = callbackDate && requestedCallbackTime
        ? `The requested callback time is ${formatCallbackTimeLabel(callbackDetails)}. This is your preference and has not yet been confirmed.`
        : "Please coordinate a convenient callback time with your assigned colleague.";
      const messageId = `crm:haven-callback:${callbackToProcess.id}:${assignedTo}`;
      const callbackMessageResult = await client.query(
        `INSERT INTO chat_messages (
           conversation_id, external_id, role, sender_id, sender_name, content, delivery_status, metadata
           ) VALUES ($1, $2, 'assistant', NULL, 'HAVEN Real Estate', $3,
                     CASE WHEN $5 THEN 'queued' ELSE 'sent' END, $4::jsonb)
         ON CONFLICT (external_id) DO NOTHING`,
        [
          current.conversation_id,
          messageId,
          `Your callback request has been assigned to ${employeeResult.rows[0].display_name}. Our colleague will follow up with you about your requested callback time. ${timeText}`,
          JSON.stringify({
            callback_request_id: callbackToProcess.callback_request_id,
            requested_callback: callbackDate && requestedCallbackTime
              ? { date: callbackDate, time: requestedCallbackTime, timezone }
              : null,
            assignment_status: "assigned",
          }),
          conversation.channel === "telegram",
        ],
      );
      let callbackMessage = callbackMessageResult.rows[0];
      if (!callbackMessageResult.rowCount) {
        const existingMessage = await client.query(
          `SELECT id::text, content, delivery_status
           FROM chat_messages WHERE external_id = $1`,
          [messageId],
        );
        callbackMessage = existingMessage.rows[0];
      }
      if (conversation.channel === "telegram" && callbackMessage?.id) {
        callbackNotificationMessages.push({
          id: String(callbackMessage.id),
          content: callbackMessage.content,
          event_type: "callback_assignment",
        });
      }
      await client.query(
        "UPDATE conversations SET updated_at = NOW() WHERE id = $1",
        [current.conversation_id],
      );
      await queueCallbackAssignmentEmails(callbackToProcess.id, { database: client });
    }
    await recordActivity({
      activity_key: `notification:${notificationId}:assigned:${assignedTo}`,
      employee_id: assignedTo,
      employee_name: employeeResult.rows[0].display_name,
      action: "Team chat request assigned",
      module: "communication",
      record_id: String(notificationId),
      customer_name: current.customer_name,
      property_name: current.property_name,
      previous_status: current.response_status,
      new_status: "Assigned",
    }, { database: client });
    await client.query("COMMIT");
    const notificationEvent = takeover ? "notification:acknowledged" : "notification:updated";
    emitNotificationEvent(notificationEvent, {
      notificationId: String(notificationId),
    });
    if (callbackToProcess && callbackToProcess.id !== current.id) {
      emitNotificationEvent("notification:updated", {
        notificationId: String(callbackToProcess.id),
      });
    }
    return {
      id: String(notificationId),
      conversation_id: current.conversation_id,
      assigned_to: assignedTo,
      assigned_to_name: employeeResult.rows[0].display_name,
      response_status: takeover ? "Responded" : current.response_status === "Pending" ? "Assigned" : current.response_status,
      notification_message: controlNotice,
      ...(callbackNotificationMessages.length
        ? { notification_messages: callbackNotificationMessages }
        : {}),
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function confirmCallbackTime(
  notificationId,
  { actor, database = pool } = {},
) {
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    if (!actor || !["admin", "employee"].includes(actor.role)) {
      throw new HttpError(403, "An authorized CRM employee is required.", "FORBIDDEN");
    }
    const result = await client.query(
      `SELECT n.id, n.assigned_to, n.conversation_id, n.callback_request_id,
              n.callback_confirmed_at, l.customer_name, l.requirements
       FROM notifications n
       JOIN leads l ON l.id = n.lead_id
       WHERE n.id = $1 AND n.kind = 'callback_request'
       FOR UPDATE OF n`,
      [notificationId],
    );
    if (!result.rowCount) {
      throw new HttpError(404, "Callback request not found.", "CALLBACK_REQUEST_NOT_FOUND");
    }
    const callback = result.rows[0];
    if (!callback.assigned_to || !callback.callback_request_id) {
      throw new HttpError(409, "Assign an employee before confirming the callback time.", "CALLBACK_NOT_ASSIGNED");
    }
    if (actor.role !== "admin" && callback.assigned_to !== actor.id) {
      throw new HttpError(403, "Only the assigned employee or a manager can confirm this callback.", "CALLBACK_CONFIRMATION_FORBIDDEN");
    }

    const requirements = callback.requirements || {};
    const callbackDetails = callbackTime(requirements);
    const date = callbackDetails?.date;
    const time = callbackDetails?.time;
    const timezone = callbackDetails?.timezone || "Asia/Kolkata";
    if (!date || !time) {
      throw new HttpError(409, "A requested callback date and time are required.", "CALLBACK_TIME_MISSING");
    }
    const callbackTimeLabel = formatCallbackTimeLabel(callbackDetails);
    const employeeResult = await client.query(
      "SELECT id, display_name FROM users WHERE id = $1 AND is_active = TRUE",
      [callback.assigned_to],
    );
    if (!employeeResult.rowCount) {
      throw new HttpError(409, "The assigned employee is no longer active.", "CALLBACK_EMPLOYEE_UNAVAILABLE");
    }
    const confirmedAt = callback.callback_confirmed_at || new Date().toISOString();
    await client.query(
      `UPDATE notifications
       SET callback_confirmed_at = COALESCE(callback_confirmed_at, NOW())
       WHERE id = $1`,
      [notificationId],
    );
    const messageId = `crm:haven-callback-confirmed:${callback.callback_request_id}`;
    await client.query(
      `INSERT INTO chat_messages (
         conversation_id, external_id, role, sender_id, sender_name, content, delivery_status, metadata
       ) VALUES ($1, $2, 'employee', $3, $4, $5, 'sent', $6::jsonb)
       ON CONFLICT (external_id) DO NOTHING`,
      [
        callback.conversation_id,
        messageId,
        callback.assigned_to,
        employeeResult.rows[0].display_name,
        `Your call on ${callbackTimeLabel} is confirmed with ${employeeResult.rows[0].display_name}.`,
        JSON.stringify({
          callback_request_id: callback.callback_request_id,
          confirmed_callback: { date, time, timezone },
          callback_status: "confirmed",
        }),
      ],
    );
    await client.query(
      "UPDATE conversations SET updated_at = NOW() WHERE id = $1",
      [callback.conversation_id],
    );
    await queueCallbackConfirmationEmail(notificationId, { database: client });
    await client.query("COMMIT");
    emitNotificationEvent("notification:updated", { notificationId: String(notificationId) });
    return {
      id: String(notificationId),
      conversation_id: callback.conversation_id,
      callback_confirmed_at: confirmedAt,
      requested_callback_date: date,
      requested_callback_time: time,
      requested_callback_timezone: timezone,
      assigned_to: callback.assigned_to,
      assigned_to_name: employeeResult.rows[0].display_name,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function markNotificationRead(notificationId = null, { database = pool } = {}) {
  const result = notificationId
    ? await database.query(
        `UPDATE notifications
         SET read_at = COALESCE(read_at, NOW()), viewed_at = COALESCE(viewed_at, NOW())
         WHERE id = $1 RETURNING id::text`,
        [notificationId],
      )
    : await database.query(
        `UPDATE notifications
         SET read_at = NOW(), viewed_at = COALESCE(viewed_at, NOW())
         WHERE read_at IS NULL RETURNING id::text`,
      );
  if (result.rows.length) {
    emitNotificationEvent("notification:viewed", {
      notificationIds: result.rows.map((row) => row.id),
    });
  }
  return { updated: result.rowCount };
}

export async function markNotificationViewed(notificationId, { database = pool } = {}) {
  const result = await database.query(
    "UPDATE notifications SET viewed_at = COALESCE(viewed_at, NOW()) WHERE id = $1 RETURNING id::text",
    [notificationId],
  );
  if (result.rows.length) {
    emitNotificationEvent("notification:viewed", {
      notificationIds: result.rows.map((row) => row.id),
    });
  }
  return { updated: result.rowCount };
}

export async function acknowledgeNotification(notificationId, { database = pool } = {}) {
  const result = await database.query(
    `UPDATE notifications
     SET acknowledged_at = COALESCE(acknowledged_at, NOW()),
         read_at = COALESCE(read_at, NOW())
     WHERE id = $1
     RETURNING id::text`,
    [notificationId],
  );
  if (result.rows.length) {
    emitNotificationEvent("notification:acknowledged", {
      notificationIds: result.rows.map((row) => row.id),
    });
  }
  return { updated: result.rowCount };
}

export async function dispatchPendingTelegramHandoffUpdates({
  database = pool,
  sendMessage = sendChannelMessage,
  now = new Date(),
} = {}) {
  const pending = await database.query(
    `SELECT n.id::text, n.conversation_id, n.response_deadline_at,
            n.created_at, n.acknowledged_at
     FROM notifications n
     WHERE n.kind = 'customer_assistance'
       AND n.channel = 'telegram'
       AND n.acknowledged_at IS NULL
       AND n.response_status IS DISTINCT FROM 'Resolved'
       AND n.response_deadline_at IS NOT NULL
       AND n.created_at <= $1
       AND (
         (n.response_deadline_at <= $1 AND NOT EXISTS (
           SELECT 1 FROM chat_messages message
           WHERE message.external_id = 'crm:handoff:' || n.id::text || ':expired'
             AND message.delivery_status = 'sent'
         ))
         OR
         (n.created_at + INTERVAL '1 minute' <= $1
          AND n.response_deadline_at > $1
          AND NOT EXISTS (
            SELECT 1 FROM chat_messages message
            WHERE message.external_id = 'crm:handoff:' || n.id::text || ':progress'
              AND message.delivery_status = 'sent'
          ))
       )
     ORDER BY n.created_at
     LIMIT 50`,
    [now],
  );
  let delivered = 0;
  for (const notification of pending.rows) {
    const expired = new Date(notification.response_deadline_at).getTime() <= now.getTime();
    const milestone = expired ? "expired" : "progress";
    const externalId = `crm:handoff:${notification.id}:${milestone}`;
    const content = expired
      ? "We're sorry, our estimated two-minute wait has passed and no team member has joined yet. Your request is still in our queue; please keep this chat open and we'll respond as soon as possible."
      : "We're still connecting you with a property team member. Your request remains in the queue, and we'll update you when someone joins.";
    const client = await database.connect();
    let messageId = null;
    try {
      await client.query("BEGIN");
      const current = await client.query(
        `SELECT id, conversation_id
         FROM notifications
         WHERE id = $1 AND acknowledged_at IS NULL
           AND response_status IS DISTINCT FROM 'Resolved'
         FOR UPDATE SKIP LOCKED`,
        [notification.id],
      );
      if (!current.rowCount) {
        await client.query("ROLLBACK");
        continue;
      }
      if (expired) {
        await client.query(
          `UPDATE notifications SET response_status = 'Overdue'
           WHERE id = $1 AND acknowledged_at IS NULL
             AND response_status IN ('Pending', 'Assigned')`,
          [notification.id],
        );
      }
      const inserted = await client.query(
        `INSERT INTO chat_messages (
           conversation_id, external_id, role, sender_name, content, occurred_at, delivery_status
         ) VALUES ($1,$2,'assistant','ShinecoreX Properties',$3,$4,'queued')
         ON CONFLICT (external_id) DO NOTHING
         RETURNING id::text`,
        [current.rows[0].conversation_id, externalId, content, now],
      );
      let candidateMessageId = inserted.rows[0]?.id || null;
      if (!candidateMessageId) {
        const existing = await client.query(
          `SELECT id::text, delivery_status, occurred_at FROM chat_messages
           WHERE external_id = $1 AND conversation_id = $2`,
          [externalId, current.rows[0].conversation_id],
        );
        if (existing.rows[0] && (
          ["queued", "failed"].includes(existing.rows[0].delivery_status)
          || (
            existing.rows[0].delivery_status === "sending"
            && new Date(existing.rows[0].occurred_at).getTime() <= now.getTime() - 30_000
          )
        )) {
          candidateMessageId = existing.rows[0].id;
        }
      }
      if (candidateMessageId) {
        const claimed = await client.query(
          `UPDATE chat_messages SET delivery_status = 'sending', occurred_at = $2
           WHERE id = $1
             AND (
               delivery_status IN ('queued', 'failed')
               OR (delivery_status = 'sending' AND occurred_at <= $2::timestamptz - INTERVAL '30 seconds')
             )
           RETURNING id::text`,
          [candidateMessageId, now],
        );
        messageId = claimed.rows[0]?.id || null;
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    if (!messageId) continue;
    try {
      const active = await database.query(
        "SELECT id FROM notifications WHERE id = $1 AND acknowledged_at IS NULL",
        [notification.id],
      );
      if (!active.rowCount) continue;
      await sendMessage(notification.conversation_id, messageId, content);
      delivered += 1;
    } catch (error) {
      await database.query(
        "UPDATE chat_messages SET delivery_status = 'failed' WHERE id = $1",
        [messageId],
      );
      console.error("Telegram handoff status update delivery failed.", {
        notificationId: notification.id,
        milestone,
        errorCode: error?.code || error?.name || "TELEGRAM_DELIVERY_FAILED",
      });
    }
  }
  return { delivered };
}

export async function addConversationReply(conversationId, user, content) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const conversation = await client.query(
      `SELECT id, channel, control_mode, waiting_for_employee, assigned_to
       FROM conversations WHERE id = $1 FOR UPDATE`,
      [conversationId],
    );
    if (!conversation.rowCount) throw new HttpError(404, "Conversation not found.", "CONVERSATION_NOT_FOUND");
    const current = conversation.rows[0];
    const actorResult = await client.query(
      `SELECT id, display_name, role, profile_image_url
       FROM users
       WHERE id = $1 AND is_active = TRUE AND role IN ('admin', 'employee')
       FOR SHARE`,
      [user.id],
    );
    if (!actorResult.rowCount) {
      throw new HttpError(403, "An authorized CRM employee is required.", "FORBIDDEN");
    }
    const actor = actorResult.rows[0];
    if (current.control_mode !== "human" || current.waiting_for_employee) {
      throw new HttpError(409, "Take over this conversation before replying.", "CONVERSATION_NOT_TAKEN_OVER");
    }
    if (actor.role !== "admin" && current.assigned_to !== actor.id) {
      throw new HttpError(409, "This conversation is assigned to another employee. Ask an administrator to reassign it.", "CONVERSATION_ALREADY_ASSIGNED");
    }
    const message = await client.query(
      `INSERT INTO chat_messages (
         conversation_id, external_id, role, sender_id, sender_name, content, delivery_status
       )
       VALUES ($1,$2,'employee',$3,$4,$5,'queued')
       RETURNING id::text, role, sender_id, sender_name, content, delivery_status, occurred_at`,
      [conversationId, `crm:${randomUUID()}`, actor.id, actor.display_name, content],
    );
    const acknowledged = await client.query(
      `UPDATE notifications
       SET first_response_at = COALESCE(first_response_at, NOW()),
           sla_met = COALESCE(response_deadline_at >= NOW(), FALSE),
           response_status = 'Responded',
           read_at = COALESCE(read_at, NOW()),
           acknowledged_at = COALESCE(acknowledged_at, NOW())
       WHERE conversation_id = $1 AND kind = 'customer_assistance'
         AND (first_response_at IS NULL OR response_status <> 'Responded')
       RETURNING id::text`,
      [conversationId],
    );
    await client.query("COMMIT");
    if (acknowledged.rows.length) {
      emitNotificationEvent("notification:acknowledged", {
        notificationIds: acknowledged.rows.map((row) => row.id),
      });
    }
    return {
      conversation: current,
      message: { ...message.rows[0], sender_profile_image_url: actor.profile_image_url },
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function createEmailComposition(
  { request_id, contact_type, contact_id, recipient_email, subject, content },
  user,
  { database = pool } = {},
) {
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const actorResult = await client.query(
      `SELECT id, display_name, role, profile_image_url
       FROM users
       WHERE id = $1 AND is_active = TRUE AND role IN ('admin', 'employee')
       FOR SHARE`,
      [user.id],
    );
    if (!actorResult.rowCount) {
      throw new HttpError(403, "An authorized CRM employee is required.", "FORBIDDEN");
    }

    const recipient = recipient_email.trim().toLowerCase();
    let contact;
    if (contact_type === "customer") {
      contact = await client.query(
        `SELECT customer.id AS customer_id, linked.id AS lead_id,
                COALESCE(linked.customer_name, customer.full_name) AS customer_name,
                COALESCE(NULLIF(LOWER(TRIM(customer.email)), ''),
                         NULLIF(LOWER(TRIM(linked.email)), '')) AS normalized_email
         FROM customers customer
         LEFT JOIN LATERAL (
           SELECT id, customer_name, email, updated_at
           FROM leads
           WHERE customer_id = customer.id
           ORDER BY updated_at DESC, id DESC
           LIMIT 1
         ) linked ON TRUE
         WHERE customer.id = $1`,
        [contact_id],
      );
    } else if (contact_type === "lead") {
      contact = await client.query(
        `SELECT id AS lead_id, customer_id, customer_name, LOWER(TRIM(email)) AS normalized_email
         FROM leads WHERE id = $1`,
        [contact_id],
      );
    } else {
      contact = await client.query(
        `SELECT id AS lead_id, customer_id, customer_name, LOWER(TRIM(email)) AS normalized_email
         FROM leads
         WHERE LOWER(TRIM(email)) = $1
         ORDER BY updated_at DESC, id DESC
         LIMIT 1`,
        [recipient],
      );
      if (!contact.rowCount) {
        contact = await client.query(
          `SELECT id AS customer_id, full_name AS customer_name,
                  LOWER(TRIM(email)) AS normalized_email
           FROM customers
           WHERE LOWER(TRIM(email)) = $1
           ORDER BY updated_at DESC, id
           LIMIT 1`,
          [recipient],
        );
      }
    }
    if (contact_type && (!contact.rowCount || !contact.rows[0].normalized_email)) {
      throw new HttpError(404, "Choose an existing CRM contact with a registered email address.", "EMAIL_CONTACT_NOT_FOUND");
    }
    if (contact_type && contact.rows[0].normalized_email !== recipient) {
      throw new HttpError(409, "The recipient address must match the selected CRM contact.", "EMAIL_CONTACT_ADDRESS_MISMATCH");
    }

    const actor = actorResult.rows[0];
    const contactRecord = contact.rows[0] || null;
    const leadId = contactRecord?.lead_id || null;
    const customerId = contactRecord?.customer_id || null;
    const conversationId = stableConversationId("email", recipient);
    const conversation = await client.query(
      `INSERT INTO conversations (id, lead_id, customer_id, channel, subject, email_address)
       VALUES ($1, $2, $3, 'email', $4, $5)
       ON CONFLICT (id) DO UPDATE
         SET lead_id = COALESCE(conversations.lead_id, EXCLUDED.lead_id),
           customer_id = COALESCE(conversations.customer_id, EXCLUDED.customer_id),
           subject = EXCLUDED.subject, email_address = EXCLUDED.email_address, updated_at = NOW()
       WHERE conversations.channel = 'email'
       AND (conversations.lead_id IS NULL OR EXCLUDED.lead_id IS NULL OR conversations.lead_id = EXCLUDED.lead_id)
       AND (conversations.customer_id IS NULL OR EXCLUDED.customer_id IS NULL OR conversations.customer_id = EXCLUDED.customer_id)
       RETURNING id, lead_id, customer_id, channel, subject, email_address`,
      [conversationId, leadId, customerId, subject, recipient],
    );
    if (!conversation.rowCount) {
      throw new HttpError(409, "This email address is associated with a different CRM contact.", "EMAIL_CONVERSATION_CONFLICT");
    }
    const externalId = `crm-email:${request_id || randomUUID()}`;
    let savedMessage = await client.query(
      `INSERT INTO chat_messages (
         conversation_id, external_id, role, sender_id, sender_name, content, delivery_status, metadata
       ) VALUES ($1, $2, 'employee', $3, $4, $5, 'queued', $6::jsonb)
       ON CONFLICT (external_id) DO NOTHING
       RETURNING id::text, role, sender_id, sender_name, content, delivery_status, occurred_at, metadata`,
      [
        conversationId,
        externalId,
        actor.id,
        actor.display_name,
        content,
        JSON.stringify({ email: { recipient, subject } }),
      ],
    );
    if (!savedMessage.rowCount) {
      savedMessage = await client.query(
        `SELECT id::text, conversation_id, role, sender_id, sender_name, content,
                delivery_status, occurred_at, metadata
         FROM chat_messages WHERE external_id = $1`,
        [externalId],
      );
      const existing = savedMessage.rows[0];
      if (
        !existing
        || existing.conversation_id !== conversationId
        || existing.sender_id !== actor.id
        || existing.content !== content
        || existing.metadata?.email?.recipient !== recipient
        || existing.metadata?.email?.subject !== subject
      ) {
        throw new HttpError(409, "This email request ID was already used for a different message.", "EMAIL_REQUEST_CONFLICT");
      }
    }
    await client.query(
      "UPDATE conversations SET updated_at = NOW() WHERE id = $1",
      [conversationId],
    );
    await client.query("COMMIT");
    return {
      conversation: conversation.rows[0],
      message: { ...savedMessage.rows[0], sender_profile_image_url: actor.profile_image_url },
      recipient,
      subject,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function getEmailMessageForRetry(messageId, user, { database = pool } = {}) {
  const result = await database.query(
    `SELECT message.id::text, message.conversation_id, message.role, message.sender_id,
            message.content, message.delivery_status, message.metadata,
            conversation.channel
     FROM chat_messages message
     JOIN conversations conversation ON conversation.id = message.conversation_id
     WHERE message.id = $1`,
    [messageId],
  );
  if (!result.rowCount || result.rows[0].channel !== "email" || result.rows[0].role !== "employee") {
    throw new HttpError(404, "Sent email not found.", "EMAIL_MESSAGE_NOT_FOUND");
  }
  const message = result.rows[0];
  if (user.role !== "admin" && message.sender_id !== user.id) {
    throw new HttpError(403, "Only the sender or an administrator can retry this email.", "FORBIDDEN");
  }
  if (message.delivery_status !== "failed") {
    throw new HttpError(409, "Only failed emails can be retried.", "EMAIL_NOT_FAILED");
  }
  return {
    conversationId: message.conversation_id,
    messageId: message.id,
    content: message.content,
    recipient: message.metadata?.email?.recipient,
    subject: message.metadata?.email?.subject,
  };
}

export async function setMessageDeliveryStatus(messageId, status) {
  await pool.query("UPDATE chat_messages SET delivery_status = $2 WHERE id = $1", [messageId, status]);
}

export async function addConversationAttachment(conversationId, user, attachment, caption = "") {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const conversation = await client.query(
      `SELECT c.id, c.channel, c.control_mode, c.waiting_for_employee, c.assigned_to, c.lead_id
       FROM conversations c WHERE c.id = $1 FOR UPDATE`,
      [conversationId],
    );
    if (!conversation.rowCount) throw new HttpError(404, "Conversation not found.", "CONVERSATION_NOT_FOUND");
    if (conversation.rows[0].channel !== "telegram") {
      throw new HttpError(409, "Attachments can only be sent to Telegram conversations.", "UNSUPPORTED_CHANNEL");
    }
    const actorResult = await client.query(
      `SELECT id, display_name, role, profile_image_url
       FROM users
       WHERE id = $1 AND is_active = TRUE AND role IN ('admin', 'employee')
       FOR SHARE`,
      [user.id],
    );
    if (!actorResult.rowCount) {
      throw new HttpError(403, "An authorized CRM employee is required.", "FORBIDDEN");
    }
    const actor = actorResult.rows[0];
    if (conversation.rows[0].control_mode !== "human" || conversation.rows[0].waiting_for_employee) {
      throw new HttpError(409, "Take over this conversation before sending an attachment.", "CONVERSATION_NOT_TAKEN_OVER");
    }
    if (actor.role !== "admin" && conversation.rows[0].assigned_to !== actor.id) {
      throw new HttpError(409, "This conversation is assigned to another employee. Ask an administrator to reassign it.", "CONVERSATION_ALREADY_ASSIGNED");
    }
    const identities = await client.query(
      "SELECT external_id FROM lead_identities WHERE lead_id = $1 AND channel = 'telegram'",
      [conversation.rows[0].lead_id],
    );
    const telegramChatId = identities.rows.find(
      (identity) => stableConversationId("telegram", identity.external_id) === conversationId,
    )?.external_id;
    if (!telegramChatId) {
      throw new HttpError(409, "This Telegram conversation has no chat identity.", "TELEGRAM_CHAT_MISSING");
    }
    const result = await client.query(
      `INSERT INTO chat_messages (
         conversation_id, external_id, role, sender_id, sender_name, content, delivery_status, metadata
       ) VALUES ($1,$2,'employee',$3,$4,$5,'queued',$6::jsonb)
       RETURNING id::text, role, sender_id, sender_name, content, delivery_status, occurred_at, metadata`,
      [
        conversationId,
        `crm:${randomUUID()}`,
        actor.id,
        actor.display_name,
        caption || attachment.file_name,
        JSON.stringify({ attachments: [{ ...attachment, file_id: null }] }),
      ],
    );
    await client.query(
      `UPDATE notifications
       SET first_response_at = COALESCE(first_response_at, NOW()),
           sla_met = COALESCE(response_deadline_at >= NOW(), FALSE),
           response_status = 'Responded'
       WHERE conversation_id = $1 AND kind = 'customer_assistance'
         AND first_response_at IS NULL`,
      [conversationId],
    );
    await client.query("COMMIT");
    return {
      conversation: { ...conversation.rows[0], external_id: telegramChatId },
      message: { ...result.rows[0], sender_profile_image_url: actor.profile_image_url },
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function finishTelegramAttachment(messageId, { fileId, deliveryStatus }) {
  await pool.query(
    `UPDATE chat_messages SET delivery_status = $2,
       metadata = jsonb_set(metadata, '{attachments,0,file_id}', COALESCE(to_jsonb($3::text), 'null'::jsonb), TRUE)
     WHERE id = $1`,
    [messageId, deliveryStatus, fileId],
  );
}
