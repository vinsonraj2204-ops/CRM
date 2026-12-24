import { config } from "../config.js";
import { pool } from "../db/pool.js";
import { HttpError } from "../errors.js";
import { emitNotificationEvent } from "./notificationSocket.js";
import { sendEmail } from "./emailDeliveryService.js";
import { havenLogoEmailBlock } from "./emailTemplate.js";

export function callbackTime(requirements) {
  const callbacks = [
    requirements?.callback_enquiry,
    requirements?.callback_workflow,
  ].filter((callback) => callback && typeof callback === "object" && !Array.isArray(callback));
  const preferred = callbacks
    .map((callback) => callback.preferred_callback || {})
    .find((value) => value.date || value.time || value.at) || {};
  const date = preferred.date
    || callbacks.map((callback) => callback.preferred_callback_date).find(Boolean)
    || requirements?.preferred_callback_date
    || "";
  const time = preferred.time
    || callbacks.map((callback) => callback.preferred_callback_time).find(Boolean)
    || requirements?.preferred_callback_time
    || "";
  const timezone = preferred.timezone
    || callbacks.map((callback) => callback.timezone).find(Boolean)
    || requirements?.preferred_callback_timezone
    || "Asia/Kolkata";
  const at = preferred.at
    || callbacks.map((callback) => callback.preferred_callback_at).find(Boolean)
    || requirements?.preferred_callback_at
    || null;
  return date && time ? { date, time, timezone, at } : null;
}

export function formatCallbackTimeLabel(when) {
  const timeZone = "Asia/Kolkata";
  if (when?.at) {
    const instant = new Date(when.at);
    if (!Number.isNaN(instant.getTime())) {
      const date = new Intl.DateTimeFormat("en-IN", {
        timeZone,
        day: "numeric",
        month: "long",
        year: "numeric",
      }).format(instant);
      const time = new Intl.DateTimeFormat("en-IN", {
        timeZone,
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
      }).format(instant);
      return `${date}, ${time.toUpperCase()} IST`;
    }
  }

  const isoDate = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(when?.date || ""));
  const date = isoDate
    ? new Intl.DateTimeFormat("en-IN", {
        timeZone: "UTC",
        day: "numeric",
        month: "long",
        year: "numeric",
      }).format(new Date(Date.UTC(Number(isoDate[1]), Number(isoDate[2]) - 1, Number(isoDate[3]))))
    : String(when?.date || "");
  const rawTime = String(when?.time || "").trim();
  const clockTime = /^(\d{1,2}):(\d{2})$/.exec(rawTime);
  let time = rawTime;
  if (clockTime) {
    const hours = Number(clockTime[1]);
    const minutes = clockTime[2];
    if (hours >= 0 && hours <= 23) {
      time = `${hours % 12 || 12}:${minutes} ${hours >= 12 ? "PM" : "AM"}`;
    }
  }
  return `${date}, ${time} IST`;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;",
  })[character]);
}

function preferenceSummary(requirements) {
  const labels = [
    ["customer_intent", "Intent"],
    ["transaction_type", "Transaction"],
    ["location", "Location"],
    ["property_type", "Property type"],
    ["bhk", "Bedrooms"],
    ["budget", "Budget"],
    ["additional_requirements", "Additional preferences"],
  ];
  return labels
    .map(([key, label]) => requirements?.[key] == null || requirements[key] === ""
      ? null
      : `${label}: ${Array.isArray(requirements[key])
        ? requirements[key].join(", ")
        : requirements[key]}`)
    .filter(Boolean);
}

export async function queueCallbackAssignmentEmails(notificationId, { database = pool } = {}) {
  if (!config.crmWebUrl || !config.havenEmailFrom) {
    console.error("HAVEN callback assignment emails are not queued because their delivery settings are incomplete.", {
      notificationId: String(notificationId),
      errorCode: !config.crmWebUrl ? "CRM_WEB_URL_NOT_CONFIGURED" : "HAVEN_EMAIL_FROM_NOT_CONFIGURED",
    });
    return 0;
  }
  const result = await database.query(
    `SELECT n.id, n.lead_id, n.assigned_to, n.conversation_id, n.callback_request_id,
            l.customer_name, l.email AS customer_email, l.phone AS customer_phone,
            l.requirements, employee.display_name AS employee_name,
            employee.email AS employee_email
     FROM notifications n
     JOIN leads l ON l.id = n.lead_id
     JOIN users employee ON employee.id = n.assigned_to
     WHERE n.id = $1 AND n.kind = 'callback_request' AND n.assigned_to IS NOT NULL`,
    [notificationId],
  );
  const assignment = result.rows[0];
  if (!assignment) return 0;
  const when = callbackTime(assignment.requirements);
  if (!when) {
    console.error("HAVEN callback assignment emails were not queued because the requested callback time is missing.", {
      notificationId: String(notificationId),
      errorCode: "CALLBACK_TIME_MISSING",
    });
    return 0;
  }

  const whenText = formatCallbackTimeLabel(when);
  const logo = havenLogoEmailBlock();
  const preferences = preferenceSummary(assignment.requirements);
  const conversationUrl = new URL(config.crmWebUrl);
  conversationUrl.searchParams.set("conversation_id", assignment.conversation_id);
  const details = [
    `CRM lead: ${assignment.lead_id}`,
    `Customer: ${assignment.customer_name || "Customer"}`,
    `Phone: ${assignment.customer_phone || "Not provided"}`,
    `Email: ${assignment.customer_email}`,
    `Requested callback time (customer preference): ${whenText}`,
    "Assignment status: assigned; callback time is not yet confirmed.",
    `CRM conversation: ${conversationUrl.toString()}`,
    `HAVEN conversation reference: ${assignment.conversation_id}`,
    "",
    "Property preferences:",
    ...(preferences.length ? preferences : ["No property preferences provided."]),
  ].join("\n");
  const employeeEmail = {
    from: config.havenEmailFrom,
    to: assignment.employee_email,
    subject: `HAVEN callback request assigned: ${assignment.customer_name || "Customer"}`,
    text: `A HAVEN phone callback request has been assigned to you.\n\n${details}`,
    html: `${logo}<p>A HAVEN phone callback request has been assigned to you.</p>`
      + `<pre>${escapeHtml(details)}</pre>`
      + `<p><a href="${escapeHtml(conversationUrl.toString())}">Open the CRM conversation</a></p>`,
  };
  const customerEmail = {
    from: config.havenEmailFrom,
    to: assignment.customer_email,
    subject: "HAVEN Real Estate callback request update",
    text: [
      `Hello ${assignment.customer_name || "there"},`,
      "",
      "We have received your callback request.",
      `${assignment.employee_name} has been assigned to assist you.`,
      "Our property team will follow up with you about your requested callback time.",
      `Your requested callback time is ${whenText}. This is your preference and has not yet been confirmed by the colleague.`,
      ...(assignment.employee_email ? [`Contact: ${assignment.employee_email}`] : []),
    ].join("\n"),
    html: `${logo}<p>Hello ${escapeHtml(assignment.customer_name || "there")},</p>`
      + "<p>We have received your callback request.</p>"
      + `<p><strong>${escapeHtml(assignment.employee_name)}</strong> has been assigned to assist you.</p>`
      + "<p>Our property team will follow up with you about your requested callback time.</p>"
      + `<p>Your requested callback time is ${escapeHtml(whenText)}. This is your preference and has not yet been confirmed by the colleague.</p>`
      + (assignment.employee_email
        ? `<p>Contact: ${escapeHtml(assignment.employee_email)}</p>`
        : ""),
  };

  let queued = 0;
  const deliveries = [];
  if (assignment.employee_email) {
    deliveries.push(["employee", assignment.employee_email, employeeEmail]);
  } else {
    console.error("HAVEN callback employee email was not queued because the assigned employee has no email address.", {
      notificationId: String(notificationId),
      errorCode: "ASSIGNED_EMPLOYEE_EMAIL_MISSING",
    });
  }
  if (assignment.customer_email) {
    deliveries.push(["customer", assignment.customer_email, customerEmail]);
  } else {
    console.error("HAVEN callback customer email was not queued because the lead has no email address.", {
      notificationId: String(notificationId),
      errorCode: "CALLBACK_CUSTOMER_EMAIL_MISSING",
    });
  }
  for (const [recipientType, recipientEmail, payload] of deliveries) {
    const inserted = await database.query(
      `INSERT INTO callback_assignment_email_deliveries (
         notification_id, assigned_to, recipient_type, recipient_email,
         payload, idempotency_key
       ) VALUES ($1, $2, $3, $4, $5::jsonb, $6)
       ON CONFLICT (notification_id, assigned_to, recipient_type) DO NOTHING
       RETURNING id`,
      [
        assignment.id,
        assignment.assigned_to,
        recipientType,
        recipientEmail,
        JSON.stringify(payload),
        `haven-callback:${assignment.callback_request_id}:${assignment.assigned_to}:${recipientType}`,
      ],
    );
    queued += inserted.rowCount;
  }
  return queued;
}

export async function retryCallbackEmail(
  notificationId,
  { actor, database = pool, recipientType = "customer" } = {},
) {
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    if (!actor || !["admin", "employee"].includes(actor.role)) {
      throw new HttpError(403, "An authorized CRM employee is required.", "FORBIDDEN");
    }
    if (!["employee", "customer", "customer_confirmation"].includes(recipientType)) {
      throw new HttpError(400, "The callback email recipient type is invalid.", "CALLBACK_EMAIL_RECIPIENT_INVALID");
    }
    const notification = await client.query(
      `SELECT assigned_to, callback_confirmed_at
       FROM notifications
       WHERE id = $1 AND kind = 'callback_request'
       FOR UPDATE`,
      [notificationId],
    );
    if (!notification.rowCount) {
      throw new HttpError(404, "Callback request not found.", "CALLBACK_REQUEST_NOT_FOUND");
    }
    const assignedTo = notification.rows[0].assigned_to;
    if (!assignedTo) {
      throw new HttpError(409, "Assign an employee before retrying the callback email.", "CALLBACK_NOT_ASSIGNED");
    }
    if (actor.role !== "admin" && actor.id !== assignedTo) {
      throw new HttpError(403, "Only the assigned employee or a manager can retry this email.", "CALLBACK_EMAIL_RETRY_FORBIDDEN");
    }
    if (recipientType === "customer_confirmation" && !notification.rows[0].callback_confirmed_at) {
      throw new HttpError(409, "Confirm the callback time before retrying its confirmation email.", "CALLBACK_NOT_CONFIRMED");
    }
    const retry = await client.query(
      `UPDATE callback_assignment_email_deliveries
       SET status = 'pending', next_attempt_at = NOW(), lease_expires_at = NULL,
           last_error = NULL, updated_at = NOW()
       WHERE notification_id = $1 AND assigned_to = $2
         AND recipient_type = $3 AND status = 'failed'
       RETURNING id`,
      [notificationId, assignedTo, recipientType],
    );
    if (!retry.rowCount) {
      const errorCode = recipientType === "customer"
        ? "CALLBACK_CUSTOMER_EMAIL_NOT_FAILED"
        : `CALLBACK_${recipientType.toUpperCase()}_EMAIL_NOT_FAILED`;
      throw new HttpError(
        409,
        `There is no failed ${recipientType.replaceAll("_", " ")} callback email to retry.`,
        errorCode,
      );
    }
    await client.query("COMMIT");
    emitNotificationEvent("notification:updated", {
      notificationId: String(notificationId),
    });
    return { id: String(notificationId), status: "pending", recipient_type: recipientType };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function retryCallbackCustomerEmail(notificationId, options = {}) {
  const result = await retryCallbackEmail(notificationId, { ...options, recipientType: "customer" });
  return { id: result.id, status: result.status };
}

export async function queueCallbackConfirmationEmail(notificationId, { database = pool } = {}) {
  if (!config.crmWebUrl || !config.havenEmailFrom) {
    console.error("HAVEN callback confirmation email is not queued because delivery settings are incomplete.", {
      notificationId: String(notificationId),
      errorCode: !config.crmWebUrl ? "CRM_WEB_URL_NOT_CONFIGURED" : "HAVEN_EMAIL_FROM_NOT_CONFIGURED",
    });
    return 0;
  }
  const result = await database.query(
    `SELECT n.id, n.assigned_to, n.conversation_id, n.callback_request_id,
            n.callback_confirmed_at, l.customer_name, l.email AS customer_email,
            l.requirements, employee.display_name AS employee_name,
            employee.email AS employee_email
     FROM notifications n
     JOIN leads l ON l.id = n.lead_id
     JOIN users employee ON employee.id = n.assigned_to
     WHERE n.id = $1 AND n.kind = 'callback_request'
       AND n.assigned_to IS NOT NULL AND n.callback_confirmed_at IS NOT NULL`,
    [notificationId],
  );
  const confirmation = result.rows[0];
  if (!confirmation?.customer_email) return 0;
  const when = callbackTime(confirmation.requirements);
  if (!when) return 0;

  const whenText = formatCallbackTimeLabel(when);
  const logo = havenLogoEmailBlock();
  const payload = {
    from: config.havenEmailFrom,
    to: confirmation.customer_email,
    subject: "HAVEN Real Estate callback time confirmed",
    text: [
      `Hello ${confirmation.customer_name || "there"},`,
      "",
      `Your call on ${whenText} is confirmed with ${confirmation.employee_name}.`,
      `Contact: ${confirmation.employee_email}`,
    ].join("\n"),
    html: `${logo}<p>Hello ${escapeHtml(confirmation.customer_name || "there")},</p>`
      + `<p>Your call on ${escapeHtml(whenText)} is confirmed with <strong>${escapeHtml(confirmation.employee_name)}</strong>.</p>`
      + `<p>Contact: ${escapeHtml(confirmation.employee_email)}</p>`,
  };
  const inserted = await database.query(
    `INSERT INTO callback_assignment_email_deliveries (
       notification_id, assigned_to, recipient_type, recipient_email,
       payload, idempotency_key
     ) VALUES ($1, $2, 'customer_confirmation', $3, $4::jsonb, $5)
     ON CONFLICT (notification_id, assigned_to, recipient_type) DO NOTHING
     RETURNING id`,
    [
      confirmation.id,
      confirmation.assigned_to,
      confirmation.customer_email,
      JSON.stringify(payload),
      `haven-callback:${confirmation.callback_request_id}:${confirmation.assigned_to}:customer_confirmation`,
    ],
  );
  return inserted.rowCount;
}

export async function dispatchPendingCallbackAssignmentEmails({
  database = pool,
  deliver = sendEmail,
  limit = 20,
} = {}) {
  const client = await database.connect();
  let rows;
  try {
    await client.query("BEGIN");
    const claimed = await client.query(
      `SELECT id, recipient_email, payload, idempotency_key, attempts
       FROM callback_assignment_email_deliveries
       WHERE (
         status IN ('pending', 'failed') AND next_attempt_at <= NOW()
       ) OR (
         status = 'sending' AND lease_expires_at < NOW()
       )
       ORDER BY next_attempt_at, id
       LIMIT $1
       FOR UPDATE SKIP LOCKED`,
      [Math.min(100, Math.max(1, Number(limit) || 20))],
    );
    rows = claimed.rows;
    for (const row of rows) {
      await client.query(
        `UPDATE callback_assignment_email_deliveries
         SET status = 'sending', attempts = attempts + 1,
             lease_expires_at = NOW() + INTERVAL '2 minutes',
             updated_at = NOW()
         WHERE id = $1`,
        [row.id],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  for (const row of rows) {
    try {
      await deliver({
        ...row.payload,
        to: row.recipient_email,
        idempotencyKey: row.idempotency_key,
      });
      await database.query(
        `UPDATE callback_assignment_email_deliveries
         SET status = 'submitted', submitted_at = NOW(), lease_expires_at = NULL,
             last_error = NULL, updated_at = NOW()
         WHERE id = $1 AND status = 'sending'`,
        [row.id],
      );
    } catch (error) {
      const attempts = Number(row.attempts) + 1;
      const delayMinutes = Math.min(360, 2 ** Math.min(attempts, 8));
      const code = typeof error?.code === "string" ? error.code.slice(0, 80) : "EMAIL_DELIVERY_FAILED";
      await database.query(
        `UPDATE callback_assignment_email_deliveries
         SET status = 'failed',
             next_attempt_at = NOW() + ($2 * INTERVAL '1 minute'),
             lease_expires_at = NULL, last_error = $3, updated_at = NOW()
         WHERE id = $1 AND status = 'sending'`,
        [row.id, delayMinutes, code],
      );
      console.error("HAVEN callback assignment email submission failed.", {
        deliveryId: String(row.id),
        errorCode: code,
      });
    }
  }
  return rows.length;
}
