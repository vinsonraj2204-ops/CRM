import { config } from "../config.js";
import { HttpError } from "../errors.js";
import { pool } from "../db/pool.js";
import { sendEmail } from "./emailDeliveryService.js";
import { havenCustomerEmailHtml, havenLogoEmailBlock } from "./emailTemplate.js";
import {
  getTelegramBotToken,
  maskTelegramChatId,
  telegramApiRequest,
} from "./telegramService.js";
import { stableConversationId } from "./conversationIdentity.js";

export async function sendChannelMessage(
  conversationId,
  messageId,
  content,
  {
    replyMarkup,
    propertyImages,
    recipientEmail,
    emailSubject,
    prefixReply = true,
    smtp = config.smtp,
    createTransport,
  } = {},
) {
  const message = await pool.query(
    `SELECT delivery_status,
            (SELECT channel FROM conversations WHERE id = $2) AS channel
     FROM chat_messages WHERE id = $1 AND conversation_id = $2`,
    [messageId, conversationId],
  );
  if (!message.rowCount) throw new HttpError(404, "Message not found.", "MESSAGE_NOT_FOUND");
  if (message.rows[0].delivery_status === "sent") return;
  const isEmail = message.rows[0].channel === "email";
  const conversationSelect = isEmail
    ? `SELECT c.channel, c.subject, c.email_address, l.id AS lead_id, l.email,
         NULL::text AS external_id
       FROM conversations c LEFT JOIN leads l ON l.id = c.lead_id`
    : `SELECT c.channel, c.subject, l.id AS lead_id, l.email,
         (SELECT i.external_id FROM lead_identities i
          WHERE i.lead_id = l.id AND i.channel = c.channel LIMIT 1) AS external_id
       FROM conversations c LEFT JOIN leads l ON l.id = c.lead_id`;
  const result = await pool.query(
    `${conversationSelect}
     WHERE c.id = $1`,
    [conversationId],
  );
  if (!result.rowCount) throw new HttpError(404, "Conversation not found.", "CONVERSATION_NOT_FOUND");
  const conversation = result.rows[0];
  if (conversation.channel === "telegram") {
    const identities = await pool.query(
      `SELECT external_id FROM lead_identities
       WHERE lead_id = $1 AND channel = 'telegram'`,
      [conversation.lead_id],
    );
    conversation.external_id = identities.rows.find(
      (identity) => stableConversationId("telegram", identity.external_id) === conversationId,
    )?.external_id || null;
  }
  if (conversation.channel === "live_chat") {
    await pool.query("UPDATE chat_messages SET delivery_status = 'sent' WHERE id = $1", [messageId]);
    return;
  }

  if (conversation.channel === "email") {
    if (!smtp && !config.mailWebhook) {
      throw new HttpError(503, "Email delivery is not configured.", "EMAIL_NOT_CONFIGURED");
    }
    const recipient = recipientEmail || conversation.email || conversation.email_address;
    if (!recipient) throw new HttpError(409, "This lead has no email address.", "EMAIL_ADDRESS_MISSING");
    const claim = await pool.query(
      `UPDATE chat_messages
       SET delivery_status = 'sending'
       WHERE id = $1 AND conversation_id = $2
         AND delivery_status IN ('queued', 'failed')
       RETURNING id`,
      [messageId, conversationId],
    );
    if (!claim.rowCount) {
      const current = await pool.query(
        "SELECT delivery_status FROM chat_messages WHERE id = $1 AND conversation_id = $2",
        [messageId, conversationId],
      );
      if (current.rows[0]?.delivery_status === "sent") return;
      if (current.rows[0]?.delivery_status === "sending") {
        throw new HttpError(409, "Email delivery is already in progress.", "EMAIL_DELIVERY_IN_PROGRESS");
      }
      throw new HttpError(409, "This email is not available for delivery.", "EMAIL_NOT_SENDABLE");
    }
    const subject = String(emailSubject || conversation.subject || "Property enquiry")
      .replace(/[\r\n]+/g, " ")
      .trim()
      .slice(0, 200) || "Property enquiry";
    try {
      await sendEmail({
        to: recipient,
        subject: !prefixReply || subject.toLowerCase().startsWith("re:") ? subject : `Re: ${subject}`,
        text: content,
        html: havenCustomerEmailHtml(content),
        idempotencyKey: `crm-message-${messageId}`,
      }, { smtp, createTransport });
    } catch {
      throw new HttpError(502, "Email delivery failed. Check the CRM SMTP configuration.", "CHANNEL_DELIVERY_FAILED");
    }
  } else if (conversation.channel === "telegram") {
    if (!conversation.external_id) {
      console.error("[TELEGRAM] Customer reply has no original chat identity.", {
        conversationId,
        messageId,
        errorCode: "TELEGRAM_CHAT_MISSING",
      });
      throw new HttpError(409, "This Telegram conversation has no chat identity.", "TELEGRAM_CHAT_MISSING");
    }
    console.info("[TELEGRAM] Customer reply send attempted.", {
      conversationId,
      messageId,
      chatId: maskTelegramChatId(conversation.external_id),
    });
    let sentMessage;
    try {
      sentMessage = await telegramApiRequest(
        await getTelegramBotToken(),
        "sendMessage",
        {
          chat_id: conversation.external_id,
          text: content,
          ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
        },
      );
    } catch (error) {
      console.error("[TELEGRAM] Customer reply delivery failed.", {
        conversationId,
        messageId,
        chatId: maskTelegramChatId(conversation.external_id),
        errorCode: error?.code || error?.name || "TELEGRAM_DELIVERY_FAILED",
        httpStatus: error?.status || null,
      });
      throw error;
    }
    console.info("[TELEGRAM] Message delivery succeeded.", {
      messageId,
      chatId: maskTelegramChatId(conversation.external_id),
      telegramMessageId: sentMessage?.message_id || null,
    });
    if (Array.isArray(propertyImages)) {
      const token = await getTelegramBotToken();
      for (const image of propertyImages.slice(0, 5)) {
        if (
          typeof image?.url !== "string"
          || !/^https:\/\/[^\s]+$/i.test(image.url)
        ) continue;
        try {
          const sentPhoto = await telegramApiRequest(token, "sendPhoto", {
            chat_id: conversation.external_id,
            photo: image.url,
            ...(typeof image.caption === "string"
              ? { caption: image.caption.slice(0, 1024) }
              : {}),
          });
          console.info("[TELEGRAM] Property photo delivery succeeded.", {
            messageId,
            telegramMessageId: sentPhoto?.message_id || null,
          });
        } catch (error) {
          console.error("[TELEGRAM] Property photo delivery failed.", {
            messageId,
            errorCode: error?.code || error?.name || "TELEGRAM_PHOTO_DELIVERY_FAILED",
            httpStatus: error?.status || null,
          });
        }
      }
    }
  } else {
    throw new HttpError(409, "This conversation channel cannot receive messages.", "UNSUPPORTED_CHANNEL");
  }

  await pool.query("UPDATE chat_messages SET delivery_status = 'sent' WHERE id = $1", [messageId]);
}

export async function submitSiteVisitConfirmationEmail(
  visit,
  {
    database = pool,
    smtp = config.smtp,
    createTransport,
  } = {},
) {
  const email = visit.lead?.email;
  if (!email) {
    console.error("Site-visit confirmation email was not submitted because the booking has no customer email address.", {
      siteVisitId: visit.id,
      errorCode: "CUSTOMER_EMAIL_MISSING",
    });
    return { status: "Failed", submittedAt: null };
  }
  if (!smtp && !config.mailWebhook) {
    console.error("Site-visit confirmation email was not submitted because CRM SMTP is not configured.", {
      siteVisitId: visit.id,
      errorCode: "SMTP_NOT_CONFIGURED",
    });
    await database.query(
      "UPDATE site_visits SET email_status = 'Not configured' WHERE id = $1 AND email_status = 'Not submitted'",
      [visit.id],
    );
    return { status: "Not configured", submittedAt: null };
  }

  const claim = await database.query(
    `UPDATE site_visits SET email_status = 'Submitting'
     WHERE id = $1 AND email_status IN ('Not submitted', 'Failed', 'Not configured')
     RETURNING id`,
    [visit.id],
  );
  if (!claim.rowCount) {
    const saved = await database.query(
      "SELECT email_status, email_submitted_at FROM site_visits WHERE id = $1",
      [visit.id],
    );
    return {
      status: saved.rows[0]?.email_status || "Not submitted",
      submittedAt: saved.rows[0]?.email_submitted_at || null,
    };
  }

  const property = visit.property || {};
  const snapshot = visit.property_snapshot || {};
  const startsAt = new Date(visit.starts_at);
  const timezone = visit.timezone || "Asia/Kolkata";
  const visitTime = new Intl.DateTimeFormat("en-IN", {
    timeZone: timezone,
    dateStyle: "long",
    timeStyle: "short",
  }).format(startsAt);
  const propertyName = property.name || snapshot.property_name || "Your selected property";
  const propertyLocation = property.location || snapshot.location || "Not provided";
  const propertyId = visit.source_property_id || property.id || snapshot.original_source_property_id || snapshot.property_id || "Not provided";
  const customerName = visit.lead.customer_name || "there";
  const phone = visit.lead.phone || "Not provided";
  const meetingLocation = visit.customer_location || "At the property location";
  const reference = visit.reference || "Site visit";
  const isConfirmed = visit.status === "Confirmed";
  const emailHeading = isConfirmed ? "Your site visit is confirmed" : "Your site visit request is received";
  const emailIntroduction = isConfirmed
    ? "Your property visit has been confirmed. We look forward to seeing you."
    : "We have received your site visit request. Our property team will confirm the appointment.";
  const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;",
  })[character]);
  const details = [
    ["Property", propertyName],
    ["Property ID", propertyId],
    ["Location", propertyLocation],
    ["Preferred visit", `${visitTime} (${timezone})`],
    ["Meeting location", meetingLocation],
    ["Booking reference", reference],
    ["Request status", visit.status || "Pending Confirmation"],
  ];
  const detailRows = details.map(([label, value]) => (
    `<tr><th align="left" style="padding:12px 14px;border-bottom:1px solid #e8edf2;color:#667085;font-weight:500">${escapeHtml(label)}</th>`
    + `<td align="right" style="padding:12px 14px;border-bottom:1px solid #e8edf2;color:#172b4d;font-weight:600">${escapeHtml(value)}</td></tr>`
  )).join("");
  const subject = isConfirmed
    ? `HAVEN Real Estate - Site visit confirmed: ${propertyName}`
    : `HAVEN Real Estate - Site visit request received: ${propertyName}`;
  const text = [
    `Hello ${customerName},`,
    "",
    emailIntroduction,
    `Customer: ${customerName}`,
    `Email: ${email}`,
    `Phone: ${phone}`,
    ...details.map(([label, value]) => `${label}: ${value}`),
    "",
    isConfirmed
      ? "Your confirmed visit details are below."
      : "The ShinecoreX property team will contact you shortly.",
  ].join("\n");
  const html = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
  <body style="margin:0;background:#f3f6f8;font-family:Arial,Helvetica,sans-serif;color:#172b4d">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f3f6f8;padding:28px 12px">
      <tr><td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:620px;background:#fff;border-radius:12px;overflow:hidden">
          <tr><td style="padding:24px 32px;background:#fff;border-bottom:1px solid #e8edf2">
            ${havenLogoEmailBlock()}
          </td></tr>
          <tr><td style="padding:30px 32px 12px">
            <h1 style="margin:0 0 12px;font-size:23px;line-height:1.3">${escapeHtml(emailHeading)}</h1>
            <p style="margin:0;color:#526174;line-height:1.6">Hello ${escapeHtml(customerName)}, ${escapeHtml(emailIntroduction)}</p>
          </td></tr>
          <tr><td style="padding:18px 20px 24px">
            <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #e8edf2;border-radius:8px;border-collapse:separate">
              ${detailRows}
            </table>
          </td></tr>
          <tr><td style="padding:0 32px 28px;color:#667085;font-size:13px;line-height:1.6">
            <p style="margin:0 0 6px"><strong>Contact details</strong></p>
            <p style="margin:0">${escapeHtml(customerName)} · ${escapeHtml(email)} · ${escapeHtml(phone)}</p>
            <p style="margin:18px 0 0">Thank you for choosing HAVEN. Keep your reference <strong>${escapeHtml(reference)}</strong> for follow-up.</p>
          </td></tr>
        </table>
        <p style="margin:16px 0 0;color:#7a8795;font-size:11px">This is an automated booking message from HAVEN Real Estate.</p>
      </td></tr>
    </table>
  </body>
</html>`;
  try {
    await sendEmail({
      from: smtp?.bookingFrom || smtp?.from,
      to: email,
      subject,
      text,
      html,
      idempotencyKey: `site-visit-confirmation-${visit.id}`,
    }, { smtp, createTransport });
  } catch (error) {
    console.error("Site-visit confirmation email submission failed.", {
      siteVisitId: visit.id,
      errorCode: error?.code || error?.name || "SMTP_DELIVERY_FAILED",
      httpStatus: error?.status || null,
    });
    await database.query(
      "UPDATE site_visits SET email_status = 'Failed' WHERE id = $1 AND email_status = 'Submitting'",
      [visit.id],
    );
    return { status: "Failed", submittedAt: null };
  }

  const submittedAt = new Date().toISOString();
  try {
    await database.query(
      `UPDATE site_visits SET email_status = 'Submitted', email_submitted_at = NOW()
       WHERE id = $1 AND email_status = 'Submitting'`,
      [visit.id],
    );
  } catch (error) {
    console.error("Site-visit email was accepted but its CRM status could not be updated.", {
      siteVisitId: visit.id,
      errorCode: error?.code || error?.name || "EMAIL_STATUS_UPDATE_FAILED",
    });
  }
  return { status: "Submitted", submittedAt };
}

export async function claimWebhookUpdate(channel, externalUpdateId) {
  const result = await pool.query(
    `INSERT INTO channel_webhook_updates (channel, external_update_id)
     VALUES ($1,$2)
     ON CONFLICT (channel, external_update_id) DO UPDATE
       SET status = 'processing', attempts = channel_webhook_updates.attempts + 1,
           last_error = NULL, updated_at = NOW()
       WHERE channel_webhook_updates.status = 'failed'
          OR (channel_webhook_updates.status = 'processing'
              AND channel_webhook_updates.updated_at < NOW() - INTERVAL '5 minutes')
     RETURNING external_update_id`,
    [channel, externalUpdateId],
  );
  return result.rowCount > 0;
}

export async function getWebhookUpdateStatus(channel, externalUpdateId) {
  const result = await pool.query(
    `SELECT status FROM channel_webhook_updates
     WHERE channel = $1 AND external_update_id = $2`,
    [channel, externalUpdateId],
  );
  return result.rows[0]?.status || null;
}

export async function finishWebhookUpdate(channel, externalUpdateId, error = null) {
  await pool.query(
    `UPDATE channel_webhook_updates
     SET status = $3, last_error = $4,
         processed_at = CASE WHEN $3 = 'processed' THEN NOW() ELSE processed_at END,
         updated_at = NOW()
     WHERE channel = $1 AND external_update_id = $2`,
    [
      channel,
      externalUpdateId,
      error ? "failed" : "processed",
      error ? String(error.code || error.name || "provider_error").slice(0, 100) : null,
    ],
  );
}
