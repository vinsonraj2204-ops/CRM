import { createHash, randomBytes } from "node:crypto";
import { pool } from "../db/pool.js";
import { HttpError } from "../errors.js";
import { stableConversationId } from "./conversationIdentity.js";
import { getTelegramBotToken, telegramApiRequest } from "./telegramService.js";

const accountLinkLifetimeMinutes = 20;

function hashToken(token) {
  return createHash("sha256").update(token).digest("hex");
}

export async function createTelegramAccountLink(
  reservationId,
  createdBy,
  botUsername,
  { database = pool, createToken = () => randomBytes(32).toString("base64url") } = {},
) {
  if (!/^[A-Za-z0-9_]{5,32}$/.test(botUsername || "")) {
    throw new HttpError(503, "The connected Telegram bot has no valid username for account linking.", "TELEGRAM_BOT_USERNAME_UNAVAILABLE");
  }
  const token = createToken();
  const tokenHash = hashToken(token);
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const reservation = await client.query(
      `SELECT id, lead_id, status
       FROM property_reservations
       WHERE id = $1
       FOR UPDATE`,
      [reservationId],
    );
    if (!reservation.rowCount) throw new HttpError(404, "Reservation not found.", "RESERVATION_NOT_FOUND");
    if (["Cancelled", "Expired"].includes(reservation.rows[0].status)) {
      throw new HttpError(409, "A cancelled or expired reservation cannot be linked to Telegram.", "RESERVATION_NOT_ACTIVE");
    }
    await client.query(
      `UPDATE telegram_account_link_tokens
       SET revoked_at = NOW()
       WHERE reservation_id = $1 AND used_at IS NULL AND revoked_at IS NULL`,
      [reservationId],
    );
    const inserted = await client.query(
      `INSERT INTO telegram_account_link_tokens (
         token_hash, reservation_id, lead_id, created_by, expires_at
       ) VALUES ($1, $2, $3, $4, NOW() + ($5::int * INTERVAL '1 minute'))
       RETURNING expires_at`,
      [tokenHash, reservationId, reservation.rows[0].lead_id, createdBy, accountLinkLifetimeMinutes],
    );
    await client.query("COMMIT");
    return {
      link: `https://t.me/${botUsername}?start=${token}`,
      expires_at: inserted.rows[0].expires_at,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function createTelegramSiteVisitAccountLink(
  siteVisitId,
  createdBy,
  botUsername,
  { database = pool, createToken = () => randomBytes(32).toString("base64url") } = {},
) {
  if (!/^[A-Za-z0-9_]{5,32}$/.test(botUsername || "")) {
    throw new HttpError(503, "The connected Telegram bot has no valid username for account linking.", "TELEGRAM_BOT_USERNAME_UNAVAILABLE");
  }
  const token = createToken();
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const visit = await client.query(
      `SELECT id, lead_id, status
       FROM site_visits
       WHERE id = $1
       FOR UPDATE`,
      [siteVisitId],
    );
    if (!visit.rowCount) throw new HttpError(404, "Site visit not found.", "SITE_VISIT_NOT_FOUND");
    if (["Cancelled", "Completed"].includes(visit.rows[0].status)) {
      throw new HttpError(409, "A cancelled or completed site visit cannot be linked to Telegram.", "SITE_VISIT_NOT_ACTIVE");
    }
    await client.query(
      `UPDATE telegram_account_link_tokens
       SET revoked_at = NOW()
       WHERE site_visit_id = $1 AND used_at IS NULL AND revoked_at IS NULL`,
      [siteVisitId],
    );
    const inserted = await client.query(
      `INSERT INTO telegram_account_link_tokens (
         token_hash, site_visit_id, lead_id, created_by, expires_at
       ) VALUES ($1, $2, $3, $4, NOW() + ($5::int * INTERVAL '1 minute'))
       RETURNING expires_at`,
      [hashToken(token), siteVisitId, visit.rows[0].lead_id, createdBy, accountLinkLifetimeMinutes],
    );
    await client.query("COMMIT");
    return {
      link: `https://t.me/${botUsername}?start=${token}`,
      expires_at: inserted.rows[0].expires_at,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function createTelegramCustomerAccountLink(
  leadId,
  createdBy,
  botUsername,
  { database = pool, createToken = () => randomBytes(32).toString("base64url") } = {},
) {
  if (!/^[A-Za-z0-9_]{5,32}$/.test(botUsername || "")) {
    throw new HttpError(503, "The connected Telegram bot has no valid username for account linking.", "TELEGRAM_BOT_USERNAME_UNAVAILABLE");
  }
  const token = createToken();
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const lead = await client.query(
      "SELECT id FROM leads WHERE id = $1 FOR UPDATE",
      [leadId],
    );
    if (!lead.rowCount) throw new HttpError(404, "Lead not found.", "LEAD_NOT_FOUND");
    await client.query(
      `UPDATE telegram_customer_link_tokens
       SET revoked_at = NOW()
       WHERE lead_id = $1 AND used_at IS NULL AND revoked_at IS NULL`,
      [leadId],
    );
    const inserted = await client.query(
      `INSERT INTO telegram_customer_link_tokens (
         token_hash, lead_id, created_by, expires_at
       ) VALUES ($1, $2, $3, NOW() + INTERVAL '24 hours')
       RETURNING expires_at`,
      [hashToken(token), leadId, createdBy],
    );
    await client.query("COMMIT");
    return {
      link: `https://t.me/${botUsername}?start=${token}`,
      expires_at: inserted.rows[0].expires_at,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function linkTelegramAccount(
  token,
  chatId,
  identityMetadata,
  { database = pool, now = new Date() } = {},
) {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(token)) {
    return { status: "invalid" };
  }
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const tokenResult = await client.query(
      `SELECT token_hash, reservation_id, site_visit_id, lead_id, expires_at, used_at,
              telegram_chat_id, revoked_at, expires_at > $2::timestamptz AS is_valid
       FROM telegram_account_link_tokens
       WHERE token_hash = $1
       FOR UPDATE`,
      [hashToken(token), now.toISOString()],
    );
    const link = tokenResult.rows[0];
    if (!link || link.revoked_at || !link.is_valid) {
      await client.query("ROLLBACK");
      return { status: "invalid" };
    }
    if (link.used_at) {
      if (link.telegram_chat_id === chatId) {
        const linkedIdentity = await client.query(
          `SELECT lead_id, metadata FROM lead_identities
           WHERE channel = 'telegram' AND external_id = $1
           FOR UPDATE`,
          [chatId],
        );
        if (
          linkedIdentity.rowCount
          && linkedIdentity.rows[0].lead_id === link.lead_id
          && linkedIdentity.rows[0].metadata?.verified === true
        ) {
          await client.query("COMMIT");
          return {
            status: "linked",
            lead_id: link.lead_id,
            linked_via: link.site_visit_id ? "site_visit_invite" : "reservation_invite",
            already_linked: true,
          };
        }
        await client.query("ROLLBACK");
        return { status: "conflict" };
      }
      await client.query("ROLLBACK");
      return { status: "invalid" };
    }

    const target = link.site_visit_id
      ? await client.query(
          `SELECT status FROM site_visits
           WHERE id = $1 AND lead_id = $2
           FOR UPDATE`,
          [link.site_visit_id, link.lead_id],
        )
      : await client.query(
          `SELECT status FROM property_reservations
           WHERE id = $1 AND lead_id = $2
           FOR UPDATE`,
          [link.reservation_id, link.lead_id],
        );
    const terminalStatuses = link.site_visit_id ? ["Cancelled", "Completed"] : ["Cancelled", "Expired"];
    if (!target.rowCount || terminalStatuses.includes(target.rows[0].status)) {
      await client.query("ROLLBACK");
      return { status: "invalid" };
    }

    const existingChatIdentity = await client.query(
      `SELECT lead_id, metadata FROM lead_identities
       WHERE channel = 'telegram' AND external_id = $1
       FOR UPDATE`,
      [chatId],
    );
    if (existingChatIdentity.rowCount && existingChatIdentity.rows[0].lead_id !== link.lead_id) {
      if (existingChatIdentity.rows[0].metadata?.verified === true) {
        await client.query("ROLLBACK");
        return { status: "conflict" };
      }
      const currentLeadId = existingChatIdentity.rows[0].lead_id;
      const currentLead = await client.query(
        `SELECT l.id, l.customer_id, l.phone, l.email, l.source,
                (SELECT COUNT(*)::int FROM lead_identities i WHERE i.lead_id = l.id) AS identity_count,
                EXISTS (SELECT 1 FROM property_reservations r WHERE r.lead_id = l.id) AS has_reservations,
                EXISTS (SELECT 1 FROM deals d WHERE d.lead_id = l.id) AS has_deals,
                EXISTS (SELECT 1 FROM site_visits v WHERE v.lead_id = l.id) AS has_site_visits,
                EXISTS (SELECT 1 FROM tasks t WHERE t.lead_id = l.id) AS has_tasks,
                EXISTS (SELECT 1 FROM calendar_events e WHERE e.lead_id = l.id) AS has_calendar_events
         FROM leads l
         WHERE l.id = $1
         FOR UPDATE OF l`,
        [currentLeadId],
      );
      const standaloneTelegramLead = currentLead.rows[0];
      if (
        !standaloneTelegramLead
        || standaloneTelegramLead.customer_id
        || standaloneTelegramLead.phone
        || standaloneTelegramLead.email
        || standaloneTelegramLead.source !== "AI Agent"
        || Number(standaloneTelegramLead.identity_count) !== 1
        || standaloneTelegramLead.has_reservations
        || standaloneTelegramLead.has_deals
        || standaloneTelegramLead.has_site_visits
        || standaloneTelegramLead.has_tasks
        || standaloneTelegramLead.has_calendar_events
      ) {
        await client.query("ROLLBACK");
        return { status: "conflict" };
      }
      const oldConversationId = stableConversationId("telegram", chatId);
      await client.query(
        "UPDATE conversations SET lead_id = $2, updated_at = NOW() WHERE id = $1 AND lead_id = $3",
        [oldConversationId, link.lead_id, currentLeadId],
      );
      await client.query(
        "UPDATE notifications SET lead_id = $2 WHERE conversation_id = $1 AND lead_id = $3",
        [oldConversationId, link.lead_id, currentLeadId],
      );
      await client.query(
        `UPDATE leads
         SET status = 'Lost',
             notes = concat_ws(E'\\n', NULLIF(notes, ''), $2),
             updated_at = NOW()
         WHERE id = $1`,
        [
          currentLeadId,
          `Telegram contact was linked to CRM lead ${link.lead_id}; original lead record retained.`,
        ],
      );
      await client.query(
        `UPDATE lead_identities
         SET lead_id = $3, metadata = metadata || $4::jsonb, updated_at = NOW()
         WHERE channel = 'telegram' AND external_id = $1 AND lead_id = $2`,
        [chatId, currentLeadId, link.lead_id, JSON.stringify({
          ...identityMetadata,
          verified: true,
          verified_at: now.toISOString(),
          linked_via: link.site_visit_id ? "site_visit_invite" : "reservation_invite",
          ...(link.site_visit_id
            ? { site_visit_id: link.site_visit_id }
            : { reservation_id: link.reservation_id }),
        })],
      );
    }
    const existingVerifiedIdentity = await client.query(
      `SELECT external_id FROM lead_identities
       WHERE channel = 'telegram' AND lead_id = $1
         AND metadata->>'verified' = 'true' AND external_id <> $2
       FOR UPDATE`,
      [link.lead_id, chatId],
    );
    if (existingVerifiedIdentity.rowCount) {
      await client.query("ROLLBACK");
      return { status: "conflict" };
    }

    const metadata = {
      ...identityMetadata,
      verified: true,
      verified_at: now.toISOString(),
      linked_via: link.site_visit_id ? "site_visit_invite" : "reservation_invite",
      ...(link.site_visit_id
        ? { site_visit_id: link.site_visit_id }
        : { reservation_id: link.reservation_id }),
    };
    const identity = await client.query(
      `INSERT INTO lead_identities (channel, external_id, lead_id, metadata)
       VALUES ('telegram', $1, $2, $3::jsonb)
       ON CONFLICT (channel, external_id) DO UPDATE
         SET metadata = lead_identities.metadata || EXCLUDED.metadata,
             updated_at = NOW()
         WHERE lead_identities.lead_id = EXCLUDED.lead_id
       RETURNING lead_id`,
      [chatId, link.lead_id, JSON.stringify(metadata)],
    );
    if (!identity.rowCount) {
      await client.query("ROLLBACK");
      return { status: "conflict" };
    }
    await client.query(
      `UPDATE telegram_account_link_tokens
       SET used_at = NOW(), telegram_chat_id = $2
       WHERE token_hash = $1`,
      [link.token_hash, chatId],
    );
    await client.query("COMMIT");
    return {
      status: "linked",
      lead_id: link.lead_id,
      linked_via: link.site_visit_id ? "site_visit_invite" : "reservation_invite",
      already_linked: false,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    if (error.code === "23505") return { status: "conflict" };
    throw error;
  } finally {
    client.release();
  }
}

export function formatTelegramBookingConfirmation() {
  return "Your ShinecoreX CRM record has an update. Send /mybookings and verify your CRM name and registered mobile number to view details.";
}

export async function dispatchTelegramBookingConfirmation(
  reservationId,
  {
    database = pool,
    getBotToken = getTelegramBotToken,
    sendTelegram = telegramApiRequest,
  } = {},
) {
  const client = await database.connect();
  let delivery;
  try {
    await client.query("BEGIN");
    const notificationResult = await client.query(
      `SELECT n.status, n.is_historical,
              r.id::text AS reservation_id, r.lead_id, r.status AS reservation_status,
              r.customer_name, r.customer_phone, r.reservation_date::text AS reservation_date,
              p.id::text AS property_id, COALESCE(p.property_code, p.id::text) AS property_reference,
              p.name AS property_name, p.property_type, p.full_address AS property_address,
              p.location AS property_location, p.city AS property_city, p.price AS property_price,
              assigned.display_name AS assigned_to_name, assigned.email AS assigned_to_email,
              confirmed.created_at AS confirmed_at
       FROM telegram_booking_notifications n
       JOIN property_reservations r ON r.id = n.reservation_id
       JOIN properties p ON p.id = r.property_id
       LEFT JOIN users assigned ON assigned.id = r.assigned_to
       LEFT JOIN LATERAL (
         SELECT h.created_at
         FROM property_reservation_history h
         WHERE h.reservation_id = r.id
           AND h.event_type = 'status_changed'
           AND h.details->>'next' = 'Confirmed'
         ORDER BY h.created_at DESC
         LIMIT 1
       ) confirmed ON TRUE
       WHERE n.reservation_id = $1
       FOR UPDATE OF n, r`,
      [reservationId],
    );
    if (!notificationResult.rowCount) {
      await client.query("COMMIT");
      return { status: "missing" };
    }
    const notification = notificationResult.rows[0];
    if (["sent", "sending", "failed", "cancelled"].includes(notification.status)) {
      await client.query("COMMIT");
      return { status: notification.status };
    }
    if (notification.reservation_status !== "Confirmed") {
      await client.query(
        `UPDATE telegram_booking_notifications
         SET status = 'cancelled', error_code = NULL, updated_at = NOW()
         WHERE reservation_id = $1`,
        [reservationId],
      );
      await client.query("COMMIT");
      return { status: "cancelled" };
    }

    const identity = await client.query(
      `SELECT external_id FROM lead_identities
       WHERE lead_id = $1 AND channel = 'telegram'
         AND metadata->>'verified' = 'true'
       ORDER BY created_at LIMIT 1`,
      [notification.lead_id],
    );
    if (!identity.rowCount) {
      await client.query(
        `UPDATE telegram_booking_notifications
         SET status = 'not_linked', error_code = NULL, updated_at = NOW()
         WHERE reservation_id = $1`,
        [reservationId],
      );
      await client.query("COMMIT");
      return { status: "not_linked" };
    }

    const chatId = identity.rows[0].external_id;
    const conversationId = stableConversationId("telegram", chatId);
    await client.query(
      `INSERT INTO conversations (id, lead_id, channel, subject)
       VALUES ($1, $2, 'telegram', $3)
       ON CONFLICT (id) DO UPDATE SET lead_id = EXCLUDED.lead_id, updated_at = NOW()`,
      [conversationId, notification.lead_id, `Booking confirmation · ${notification.property_name}`],
    );
    const content = formatTelegramBookingConfirmation(notification);
    const externalMessageId = `telegram:booking-confirmation:${reservationId}`;
    const inserted = await client.query(
      `INSERT INTO chat_messages (
         conversation_id, external_id, role, sender_name, content, occurred_at,
         delivery_status, metadata
       ) VALUES ($1, $2, 'assistant', 'ShinecoreX Properties', $3, NOW(), 'queued', $4::jsonb)
       ON CONFLICT (external_id) DO NOTHING
       RETURNING id`,
      [conversationId, externalMessageId, content, JSON.stringify({ reservation_id: reservationId })],
    );
    let messageId = inserted.rows[0]?.id;
    if (!messageId) {
      const saved = await client.query(
        `SELECT id, delivery_status FROM chat_messages WHERE external_id = $1`,
        [externalMessageId],
      );
      if (saved.rows[0]?.delivery_status === "sent") {
        await client.query(
          `UPDATE telegram_booking_notifications
           SET status = 'sent', updated_at = NOW(), sent_at = COALESCE(sent_at, NOW())
           WHERE reservation_id = $1`,
          [reservationId],
        );
        await client.query("COMMIT");
        return { status: "sent" };
      }
      messageId = saved.rows[0]?.id;
    }
    if (!messageId) throw new Error("Telegram booking confirmation message was not persisted.");
    await client.query(
      `UPDATE telegram_booking_notifications
       SET status = 'sending', telegram_chat_id = $2, error_code = NULL,
           attempts = attempts + 1, updated_at = NOW()
       WHERE reservation_id = $1`,
      [reservationId, chatId],
    );
    await client.query("UPDATE conversations SET updated_at = NOW() WHERE id = $1", [conversationId]);
    delivery = { chatId, content, messageId };
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  let telegramMessage;
  try {
    const token = await getBotToken();
    const bot = await sendTelegram(token, "getMe");
    if (bot?.is_bot !== true) {
      throw new HttpError(502, "Telegram did not verify the configured bot credentials.", "TELEGRAM_CREDENTIAL_VERIFICATION_FAILED");
    }
    telegramMessage = await sendTelegram(token, "sendMessage", {
      chat_id: delivery.chatId,
      text: delivery.content,
    });
    if (!Number.isSafeInteger(telegramMessage?.message_id)) {
      throw new HttpError(502, "Telegram did not return a booking message identifier.", "TELEGRAM_RESPONSE_INVALID");
    }
  } catch (error) {
    const code = typeof error?.code === "string" && /^[A-Z0-9_]{1,100}$/.test(error.code)
      ? error.code
      : "TELEGRAM_DELIVERY_FAILED";
    await database.query(
      `UPDATE telegram_booking_notifications
       SET status = 'failed', error_code = $2, updated_at = NOW()
       WHERE reservation_id = $1 AND status = 'sending'`,
      [reservationId, code],
    );
    await database.query(
      "UPDATE chat_messages SET delivery_status = 'failed' WHERE id = $1",
      [delivery.messageId],
    );
    console.error("Telegram booking confirmation delivery failed.", { errorCode: code });
    return { status: "failed", error_code: code };
  }

  const sentClient = await database.connect();
  try {
    await sentClient.query("BEGIN");
    await sentClient.query(
      `UPDATE telegram_booking_notifications
       SET status = 'sent', telegram_message_id = $2, error_code = NULL,
           sent_at = NOW(), updated_at = NOW()
       WHERE reservation_id = $1 AND status = 'sending'`,
      [reservationId, String(telegramMessage.message_id)],
    );
    await sentClient.query(
      `UPDATE chat_messages
       SET delivery_status = 'sent',
           metadata = metadata || jsonb_build_object('telegram_message_id', $2::text)
       WHERE id = $1`,
      [delivery.messageId, String(telegramMessage.message_id)],
    );
    await sentClient.query("COMMIT");
    return { status: "sent" };
  } catch (error) {
    await sentClient.query("ROLLBACK");
    console.error("Telegram booking confirmation was accepted but delivery status could not be saved.", {
      errorCode: error.code || "DATABASE_ERROR",
    });
    throw new HttpError(
      503,
      "Telegram accepted the booking confirmation, but the CRM could not save its delivery status.",
      "TELEGRAM_DELIVERY_STATUS_UNAVAILABLE",
    );
  } finally {
    sentClient.release();
  }
}

export async function dispatchPendingTelegramBookingNotifications(leadId, { database = pool } = {}) {
  const result = await database.query(
    `SELECT n.reservation_id
     FROM telegram_booking_notifications n
     JOIN property_reservations r ON r.id = n.reservation_id
     WHERE n.lead_id = $1 AND n.status = 'not_linked' AND r.status = 'Confirmed'
     ORDER BY n.created_at, n.reservation_id`,
    [leadId],
  );
  const outcomes = [];
  for (const row of result.rows) {
    outcomes.push(await dispatchTelegramBookingConfirmation(row.reservation_id, { database }));
  }
  return outcomes;
}

export async function queueTelegramSiteVisitNotification(
  siteVisitId,
  eventType,
  eventKey,
  { database = pool } = {},
) {
  await database.query(
    `INSERT INTO telegram_site_visit_notifications (site_visit_id, event_type, event_key)
     VALUES ($1, $2, $3)
     ON CONFLICT (event_key) DO NOTHING`,
    [siteVisitId, eventType, eventKey],
  );
}

export function formatTelegramSiteVisitNotification(visit) {
  const startsAt = new Date(visit.starts_at);
  let timeZone = visit.timezone || "Asia/Kolkata";
  if (!Number.isNaN(startsAt.getTime())) {
    try {
      new Intl.DateTimeFormat("en-IN", { timeZone }).format(startsAt);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      timeZone = "Asia/Kolkata";
    }
  }
  const visitDate = Number.isNaN(startsAt.getTime())
    ? "Not provided by CRM"
    : new Intl.DateTimeFormat("en-IN", { timeZone, dateStyle: "long" }).format(startsAt);
  const visitTime = Number.isNaN(startsAt.getTime())
    ? "Not provided by CRM"
    : new Intl.DateTimeFormat("en-IN", { timeZone, timeStyle: "short" }).format(startsAt);
  const status = visit.visit_status || "Not provided by CRM";
  const bookingId = visit.reference || `SV-${String(visit.site_visit_id || "").replaceAll("-", "").slice(0, 12).toUpperCase()}`;
  const propertyLocation = [
    visit.property_address,
    visit.property_location,
    visit.property_city,
  ].filter(Boolean).join(", ") || "Not provided by CRM";
  const message = status === "Confirmed" && visit.event_type === "confirmed"
    ? "Great news! Your booking has been confirmed!"
    : status === "Completed"
      ? "Your site visit has been completed."
      : status === "Cancelled"
        ? "Your booking has been cancelled."
        : "Your booking information has been updated.";
  const lines = [
    message,
    "",
    `Customer Name: ${visit.customer_name || "Not provided by CRM"}`,
    `Booking ID: ${bookingId || "Not provided by CRM"}`,
    `Property: ${visit.property_name || "Not provided by CRM"}`,
    `Property ID: ${visit.source_property_id || visit.property_code || "Not provided by CRM"}`,
    `Property Location: ${propertyLocation}`,
    `Site Visit Date: ${visitDate}`,
    `Site Visit Time: ${visitTime}`,
    `Booking Status: ${status}`,
  ];
  if (visit.assigned_to_name) {
    lines.push(
      "",
      "Your assigned relationship manager:",
      `Name: ${visit.assigned_to_name}`,
      `Designation: ${visit.assigned_to_designation || "Not recorded by CRM"}`,
    );
    if (visit.assigned_to_contact_authorized === true && visit.assigned_to_email) {
      lines.push(`Contact (email): ${visit.assigned_to_email}`);
    }
  } else if (visit.assigned_to) {
    lines.push("", "Assigned relationship manager: Name not recorded by CRM.");
  } else {
    lines.push("", "Your employee has not been assigned yet.");
  }
  if (status === "Confirmed") {
    lines.push("", "Our team will assist you with your next steps. Thank you for choosing ShinecoreX!");
  }
  return lines.join("\n");
}

export async function queueTelegramTeamSiteVisitNotification(
  siteVisitId,
  { database = pool } = {},
) {
  await database.query(
    `INSERT INTO telegram_team_site_visit_notifications (site_visit_id, event_key)
     VALUES ($1, $2)
     ON CONFLICT (event_key) DO NOTHING`,
    [siteVisitId, `website-ai-booking:${siteVisitId}`],
  );
}

export function formatTelegramTeamSiteVisitNotification(visit) {
  const startsAt = new Date(visit.starts_at);
  const timeZone = visit.timezone || "Asia/Kolkata";
  const visitDate = new Intl.DateTimeFormat("en-IN", {
    timeZone,
    dateStyle: "long",
  }).format(startsAt);
  const visitTime = new Intl.DateTimeFormat("en-IN", {
    timeZone,
    timeStyle: "short",
  }).format(startsAt);
  const bookingId = visit.booking_id
    || `SCX-${String(visit.site_visit_id).replaceAll("-", "").slice(0, 20).toUpperCase()}`;
  return [
    "SHINECOREX — WEBSITE AI AGENT PROPERTY BOOKING",
    "",
    `Customer: ${visit.customer_name || "Not provided"}`,
    `Property: ${visit.property_name || "Property"}`,
    `Property ID: ${visit.source_property_id || visit.property_id || "Not listed"}`,
    `Booking ID: ${bookingId}`,
    `Site Visit Date: ${visitDate}`,
    `Site Visit Time: ${visitTime} (${timeZone})`,
    `Booking Status: ${visit.status || "Pending Confirmation"}`,
    "Booking Source: Website AI Agent",
  ].join("\n");
}

function telegramDeliveryErrorCode(error) {
  return typeof error?.code === "string" && /^[A-Z0-9_]{1,100}$/.test(error.code)
    ? error.code
    : "TELEGRAM_DELIVERY_FAILED";
}

export async function dispatchTelegramTeamSiteVisitNotification(
  notificationId,
  {
    database = pool,
    getBotToken = getTelegramBotToken,
    sendTelegram = telegramApiRequest,
  } = {},
) {
  const client = await database.connect();
  let visit;
  let deliveries = [];
  let noRecipients = false;
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `SELECT n.id, n.status, n.error_code, n.updated_at, n.next_attempt_at,
              v.id AS site_visit_id, v.property_id, v.source_property_id,
             v.starts_at, v.timezone, v.status AS booking_status, v.source,
              l.customer_name,
              COALESCE(p.name, v.property_snapshot->>'property_name') AS property_name,
              ('SCX-' || UPPER(SUBSTRING(REPLACE(v.id::text, '-', ''), 1, 20))) AS booking_id
       FROM telegram_team_site_visit_notifications n
       JOIN site_visits v ON v.id = n.site_visit_id
       JOIN leads l ON l.id = v.lead_id
       LEFT JOIN properties p ON p.id = v.property_id
       WHERE n.id = $1
       FOR UPDATE OF n`,
      [notificationId],
    );
    if (!result.rowCount) {
      await client.query("COMMIT");
      return { status: "missing" };
    }
    visit = { ...result.rows[0], status: result.rows[0].booking_status };
    if (result.rows[0].status === "sent") {
      await client.query("COMMIT");
      return { status: "sent" };
    }
    if (
      result.rows[0].status === "sending"
      && Date.now() - new Date(result.rows[0].updated_at).getTime() < 5 * 60 * 1000
    ) {
      await client.query("COMMIT");
      return { status: "sending" };
    }
    if (
      result.rows[0].status === "failed"
      && new Date(result.rows[0].next_attempt_at).getTime() > Date.now()
    ) {
      await client.query("COMMIT");
      return { status: "failed", error_code: result.rows[0].error_code };
    }

    await client.query(
      `UPDATE telegram_team_site_visit_notifications
       SET status = 'sending', attempts = attempts + 1, error_code = NULL, updated_at = NOW()
       WHERE id = $1`,
      [notificationId],
    );
    const recipients = await client.query(
      `SELECT e.user_id, e.chat_id
       FROM telegram_employee_links e
       JOIN users u ON u.id = e.user_id
       WHERE e.unlinked_at IS NULL
         AND u.is_active = TRUE
         AND u.role IN ('admin', 'employee')
       ORDER BY e.user_id`,
    );
    if (!recipients.rowCount) {
      await client.query(
        `UPDATE telegram_team_site_visit_notifications
         SET status = 'failed', error_code = 'TELEGRAM_RECIPIENT_NOT_CONFIGURED',
             next_attempt_at = NOW() + INTERVAL '5 minutes', updated_at = NOW()
         WHERE id = $1`,
        [notificationId],
      );
      noRecipients = true;
    } else {
      await client.query(
        `UPDATE telegram_team_site_visit_notification_deliveries d
         SET status = 'cancelled', error_code = NULL, updated_at = NOW()
         WHERE d.notification_id = $1
           AND d.status IN ('pending', 'failed')
           AND NOT EXISTS (
             SELECT 1
             FROM telegram_employee_links e
             JOIN users u ON u.id = e.user_id
             WHERE e.user_id = d.user_id
               AND e.unlinked_at IS NULL
               AND u.is_active = TRUE
               AND u.role IN ('admin', 'employee')
           )`,
        [notificationId],
      );
      for (const recipient of recipients.rows) {
        await client.query(
          `INSERT INTO telegram_team_site_visit_notification_deliveries (notification_id, user_id)
           VALUES ($1, $2)
           ON CONFLICT (notification_id, user_id) DO NOTHING`,
          [notificationId, recipient.user_id],
        );
        const saved = await client.query(
          `SELECT id, status, updated_at
           FROM telegram_team_site_visit_notification_deliveries
           WHERE notification_id = $1 AND user_id = $2
           FOR UPDATE`,
          [notificationId, recipient.user_id],
        );
        const delivery = saved.rows[0];
        if (
          delivery.status === "sent"
          || (delivery.status === "sending"
            && Date.now() - new Date(delivery.updated_at).getTime() < 5 * 60 * 1000)
          || (delivery.status === "failed"
            && Date.now() - new Date(delivery.updated_at).getTime() < 5 * 60 * 1000)
        ) continue;
        await client.query(
          `UPDATE telegram_team_site_visit_notification_deliveries
           SET status = 'sending', attempts = attempts + 1, error_code = NULL, updated_at = NOW()
           WHERE id = $1`,
          [delivery.id],
        );
        deliveries.push({
          id: delivery.id,
          userId: recipient.user_id,
          chatId: recipient.chat_id,
        });
      }
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  if (noRecipients) {
    console.warn("Website AI Agent Telegram booking notification has no authorized recipient.", {
      errorCode: "TELEGRAM_RECIPIENT_NOT_CONFIGURED",
    });
    return { status: "failed", error_code: "TELEGRAM_RECIPIENT_NOT_CONFIGURED" };
  }

  const content = formatTelegramTeamSiteVisitNotification(visit);
  for (const delivery of deliveries) {
    try {
      const telegramMessage = await sendTelegram(
        await getBotToken(),
        "sendMessage",
        { chat_id: delivery.chatId, text: content },
      );
      if (!Number.isSafeInteger(telegramMessage?.message_id)) {
        throw new HttpError(
          502,
          "Telegram did not return a booking-notification message identifier.",
          "TELEGRAM_RESPONSE_INVALID",
        );
      }
      await database.query(
        `UPDATE telegram_team_site_visit_notification_deliveries
         SET status = 'sent', telegram_message_id = $2, error_code = NULL,
             sent_at = NOW(), updated_at = NOW()
         WHERE id = $1 AND status = 'sending'`,
        [delivery.id, String(telegramMessage.message_id)],
      );
    } catch (error) {
      const code = telegramDeliveryErrorCode(error);
      await database.query(
        `UPDATE telegram_team_site_visit_notification_deliveries
         SET status = 'failed', error_code = $2, updated_at = NOW()
         WHERE id = $1 AND status = 'sending'`,
        [delivery.id, code],
      );
      console.error("Website AI Agent Telegram booking notification delivery failed.", { errorCode: code });
    }
  }

  const deliverySummary = await database.query(
    `SELECT COUNT(*) FILTER (WHERE status = 'sent')::int AS sent_count,
            COUNT(*) FILTER (WHERE status IN ('pending', 'sending', 'failed'))::int AS pending_count,
            COUNT(*) FILTER (WHERE status <> 'cancelled')::int AS active_count
     FROM telegram_team_site_visit_notification_deliveries
     WHERE notification_id = $1`,
    [notificationId],
  );
  const summary = deliverySummary.rows[0];
  if (summary.active_count > 0 && summary.pending_count === 0) {
    await database.query(
      `UPDATE telegram_team_site_visit_notifications
       SET status = 'sent', error_code = NULL, sent_at = COALESCE(sent_at, NOW()),
           updated_at = NOW()
       WHERE id = $1`,
      [notificationId],
    );
    return { status: "sent" };
  }

  const errorCode = summary.active_count === 0
    ? "TELEGRAM_RECIPIENT_NOT_CONFIGURED"
    : "TELEGRAM_DELIVERY_FAILED";
  await database.query(
    `UPDATE telegram_team_site_visit_notifications
     SET status = 'failed', error_code = $2,
         next_attempt_at = NOW() + INTERVAL '5 minutes', updated_at = NOW()
     WHERE id = $1`,
    [notificationId, errorCode],
  );
  return { status: "failed", error_code: errorCode };
}

export async function dispatchPendingTelegramTeamSiteVisitNotifications(
  siteVisitId,
  { database = pool } = {},
) {
  const result = await database.query(
    `SELECT id
     FROM telegram_team_site_visit_notifications
     WHERE site_visit_id = $1
       AND (status = 'pending'
            OR (status = 'failed' AND next_attempt_at <= NOW())
            OR (status = 'sending' AND updated_at <= NOW() - INTERVAL '5 minutes'))
     ORDER BY id`,
    [siteVisitId],
  );
  const outcomes = [];
  for (const row of result.rows) {
    outcomes.push(await dispatchTelegramTeamSiteVisitNotification(row.id, { database }));
  }
  return outcomes;
}

export async function dispatchAllPendingTelegramTeamSiteVisitNotifications({ database = pool } = {}) {
  const result = await database.query(
    `SELECT id
     FROM telegram_team_site_visit_notifications
     WHERE status = 'pending'
        OR (status = 'failed' AND next_attempt_at <= NOW())
        OR (status = 'sending' AND updated_at <= NOW() - INTERVAL '5 minutes')
     ORDER BY created_at, id
     LIMIT 50`,
  );
  const outcomes = [];
  for (const row of result.rows) {
    outcomes.push(await dispatchTelegramTeamSiteVisitNotification(row.id, { database }));
  }
  return outcomes;
}

export async function dispatchTelegramSiteVisitNotification(
  notificationId,
  {
    database = pool,
    getBotToken = getTelegramBotToken,
    sendTelegram = telegramApiRequest,
  } = {},
) {
  const client = await database.connect();
  let delivery;
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `SELECT n.id, n.event_type, n.status, n.attempts, n.updated_at,
              v.id AS site_visit_id, v.lead_id, v.property_id, v.source_property_id,
              v.telegram_chat_id, v.assigned_to,
              v.property_snapshot, v.starts_at, v.timezone, v.customer_location, v.status AS visit_status,
              v.source, v.conversation_id, v.created_at,
              l.customer_name, l.phone,
              p.property_code,
              COALESCE(p.name, v.property_snapshot->>'property_name') AS property_name,
              COALESCE(p.property_type, v.property_snapshot->>'property_type') AS property_type,
              COALESCE(p.location, v.property_snapshot->>'location', '') AS property_location,
              COALESCE(p.city, '') AS property_city,
              COALESCE(p.full_address, v.property_snapshot->>'full_address', '') AS property_address,
              COALESCE(p.price, NULLIF(v.property_snapshot->>'price', '')::numeric) AS property_price,
              assigned.display_name AS assigned_to_name, assigned.email AS assigned_to_email,
              c.channel AS conversation_channel
       FROM telegram_site_visit_notifications n
       JOIN site_visits v ON v.id = n.site_visit_id
       JOIN leads l ON l.id = v.lead_id
       LEFT JOIN properties p ON p.id = v.property_id
       LEFT JOIN users assigned ON assigned.id = v.assigned_to
       LEFT JOIN conversations c ON c.id = v.conversation_id
       WHERE n.id = $1
       FOR UPDATE OF n, v`,
      [notificationId],
    );
    if (!result.rowCount) {
      await client.query("COMMIT");
      return { status: "missing" };
    }
    const visit = result.rows[0];
    if (["sent", "cancelled"].includes(visit.status)) {
      await client.query("COMMIT");
      return { status: visit.status };
    }
    if (visit.status === "sending") {
      if (Date.now() - new Date(visit.updated_at).getTime() < 5 * 60 * 1000) {
        await client.query("COMMIT");
        return { status: "sending" };
      }
      await client.query(
        "UPDATE telegram_site_visit_notifications SET status = 'pending', updated_at = NOW() WHERE id = $1",
        [notificationId],
      );
    }
    if (visit.event_type === "request_received" && visit.visit_status === "Cancelled") {
      await client.query(
        "UPDATE telegram_site_visit_notifications SET status = 'cancelled', updated_at = NOW() WHERE id = $1",
        [notificationId],
      );
      await client.query("COMMIT");
      return { status: "cancelled" };
    }

    const identitiesResult = await client.query(
      `SELECT external_id, metadata FROM lead_identities
       WHERE lead_id = $1 AND channel = 'telegram'
       ORDER BY created_at`,
      [visit.lead_id],
    );
    const identity = identitiesResult.rows.find((row) => (
      visit.telegram_chat_id
      && String(row.external_id) === String(visit.telegram_chat_id)
    )) || identitiesResult.rows.find((row) => (
      visit.source === "Telegram"
      && visit.conversation_channel === "telegram"
      && stableConversationId("telegram", row.external_id) === visit.conversation_id
    )) || identitiesResult.rows.find((row) => row.metadata?.verified === true);
    if (!identity) {
      await client.query(
        `UPDATE telegram_site_visit_notifications
         SET status = 'not_linked', error_code = NULL, updated_at = NOW()
         WHERE id = $1`,
        [notificationId],
      );
      await client.query("COMMIT");
      return { status: "not_linked" };
    }

    const chatId = identity.external_id;
    const conversationId = stableConversationId("telegram", chatId);
    await client.query(
      `INSERT INTO conversations (id, lead_id, channel, subject)
       VALUES ($1, $2, 'telegram', $3)
       ON CONFLICT (id) DO NOTHING`,
      [conversationId, visit.lead_id, `Site visit · ${visit.property_name || "Property"}`],
    );
    const linkedConversation = await client.query(
      "SELECT lead_id FROM conversations WHERE id = $1",
      [conversationId],
    );
    if (linkedConversation.rows[0]?.lead_id !== visit.lead_id) {
      throw new HttpError(409, "The Telegram identity is linked to a different CRM customer.", "TELEGRAM_IDENTITY_CONFLICT");
    }
    const content = formatTelegramSiteVisitNotification(visit);
    const externalMessageId = `telegram:site-visit:${notificationId}`;
    const inserted = await client.query(
      `INSERT INTO chat_messages (
         conversation_id, external_id, role, sender_name, content, occurred_at,
         delivery_status, metadata
       ) VALUES ($1, $2, 'assistant', 'ShinecoreX Properties', $3, NOW(), 'queued', $4::jsonb)
       ON CONFLICT (external_id) DO NOTHING
       RETURNING id`,
      [
        conversationId,
        externalMessageId,
        content,
        JSON.stringify({ site_visit_id: visit.site_visit_id, event_type: visit.event_type }),
      ],
    );
    let messageId = inserted.rows[0]?.id;
    if (!messageId) {
      const saved = await client.query(
        "SELECT id, delivery_status FROM chat_messages WHERE external_id = $1",
        [externalMessageId],
      );
      if (saved.rows[0]?.delivery_status === "sent") {
        await client.query(
          `UPDATE telegram_site_visit_notifications
           SET status = 'sent', telegram_chat_id = $2, sent_at = COALESCE(sent_at, NOW()), updated_at = NOW()
           WHERE id = $1`,
          [notificationId, chatId],
        );
        await client.query("COMMIT");
        return { status: "sent" };
      }
      messageId = saved.rows[0]?.id;
    }
    if (!messageId) throw new Error("Telegram site-visit message was not persisted.");
    await client.query(
      `UPDATE telegram_site_visit_notifications
       SET status = 'sending', telegram_chat_id = $2, attempts = attempts + 1,
           error_code = NULL, updated_at = NOW()
       WHERE id = $1`,
      [notificationId, chatId],
    );
    delivery = { chatId, content, messageId };
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  let telegramMessage;
  try {
    telegramMessage = await sendTelegram(
      await getBotToken(),
      "sendMessage",
      { chat_id: delivery.chatId, text: delivery.content },
    );
    if (!Number.isSafeInteger(telegramMessage?.message_id)) {
      throw new HttpError(502, "Telegram did not return a site-visit message identifier.", "TELEGRAM_RESPONSE_INVALID");
    }
  } catch (error) {
    const code = typeof error?.code === "string" && /^[A-Z0-9_]{1,100}$/.test(error.code)
      ? error.code
      : "TELEGRAM_DELIVERY_FAILED";
    await database.query(
      `UPDATE telegram_site_visit_notifications
       SET status = 'failed', error_code = $2, updated_at = NOW()
       WHERE id = $1 AND status = 'sending'`,
      [notificationId, code],
    );
    await database.query("UPDATE chat_messages SET delivery_status = 'failed' WHERE id = $1", [delivery.messageId]);
    console.error("Telegram site-visit notification delivery failed.", { errorCode: code });
    return { status: "failed", error_code: code };
  }

  await database.query(
    `UPDATE telegram_site_visit_notifications
     SET status = 'sent', telegram_message_id = $2, error_code = NULL,
         sent_at = NOW(), updated_at = NOW()
     WHERE id = $1 AND status = 'sending'`,
    [notificationId, String(telegramMessage.message_id)],
  );
  await database.query(
    `UPDATE chat_messages
     SET delivery_status = 'sent',
         metadata = metadata || jsonb_build_object('telegram_message_id', $2::text)
     WHERE id = $1`,
    [delivery.messageId, String(telegramMessage.message_id)],
  );
  return { status: "sent" };
}

export async function dispatchPendingTelegramSiteVisitNotifications(
  leadId,
  { database = pool, includeNotLinked = true } = {},
) {
  const result = await database.query(
    `SELECT n.id
     FROM telegram_site_visit_notifications n
     JOIN site_visits v ON v.id = n.site_visit_id
     WHERE v.lead_id = $1
       AND (n.status = 'pending'
            OR ($2::boolean AND n.status = 'not_linked')
            OR (n.status = 'failed' AND n.updated_at <= NOW() - INTERVAL '5 minutes'))
     ORDER BY n.created_at, n.id`,
    [leadId, includeNotLinked],
  );
  const outcomes = [];
  for (const row of result.rows) {
    outcomes.push(await dispatchTelegramSiteVisitNotification(row.id, { database }));
  }
  return outcomes;
}

export async function dispatchAllPendingTelegramSiteVisitNotifications({ database = pool } = {}) {
  const result = await database.query(
    `SELECT DISTINCT v.lead_id
     FROM telegram_site_visit_notifications n
     JOIN site_visits v ON v.id = n.site_visit_id
     WHERE n.status = 'pending'
        OR (n.status = 'failed' AND n.updated_at <= NOW() - INTERVAL '5 minutes')
     ORDER BY v.lead_id
     LIMIT 50`,
  );
  const outcomes = [];
  for (const row of result.rows) {
    outcomes.push(...await dispatchPendingTelegramSiteVisitNotifications(
      row.lead_id,
      { database, includeNotLinked: false },
    ));
  }
  return outcomes;
}

export async function dispatchTelegramSiteVisitNotificationByChat(chatId, { database = pool } = {}) {
  const result = await database.query(
    `SELECT n.id
     FROM telegram_site_visit_notifications n
     JOIN site_visits v ON v.id = n.site_visit_id
     JOIN lead_identities i ON i.lead_id = v.lead_id AND i.channel = 'telegram'
     WHERE i.external_id = $1
       AND (n.status IN ('pending', 'not_linked')
            OR (n.status = 'failed' AND n.updated_at <= NOW() - INTERVAL '5 minutes'))
     ORDER BY n.created_at, n.id`,
    [chatId],
  );
  const outcomes = [];
  for (const row of result.rows) {
    outcomes.push(await dispatchTelegramSiteVisitNotification(row.id, { database }));
  }
  return outcomes;
}
