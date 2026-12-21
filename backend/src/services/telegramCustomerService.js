import { randomUUID } from "node:crypto";
import { pool } from "../db/pool.js";

export async function getTelegramCustomerContext(chatId, { database = pool, leadId = null } = {}) {
  if (!leadId) return null;
  const result = await database.query(
    `SELECT l.id AS lead_id, l.customer_name,
            l.status, l.updated_at, p.name AS interested_property,
            c.assigned_to, u.display_name AS assigned_employee
     FROM leads l
     LEFT JOIN properties p ON p.id = l.property_id
     LEFT JOIN conversations c ON c.id = (
       SELECT c2.id FROM conversations c2
       WHERE c2.lead_id = l.id AND c2.channel = 'telegram'
       ORDER BY c2.updated_at DESC LIMIT 1
     )
     LEFT JOIN users u ON u.id = c.assigned_to
     WHERE l.id = $1
     LIMIT 1`,
    [leadId],
  );
  return result.rows[0] || null;
}

export async function executeTelegramCustomerCommand(
  command,
  chatId,
  argumentsText = "",
  { database = pool, leadId = null } = {},
) {
  const normalized = String(command || "").toLowerCase();
  if (normalized === "/unlink") {
    const identity = await database.query(
      "SELECT lead_id FROM lead_identities WHERE channel = 'telegram' AND external_id = $1 LIMIT 1",
      [chatId],
    );
    if (!identity.rowCount) {
      return { status: "not_linked", message: "This Telegram account is not linked to a CRM customer." };
    }
    if (String(argumentsText).trim().toLowerCase() !== "confirm") {
      return {
        status: "confirmation_required",
        message: "Send /unlink confirm to disconnect your linked account. Your CRM records and conversation history will be preserved.",
      };
    }
    await database.query(
      `UPDATE lead_identities
       SET metadata = metadata || '{"verified":false,"customer_verification_expires_at":null}'::jsonb,
           updated_at = NOW()
       WHERE channel = 'telegram' AND external_id = $1 AND lead_id = $2`,
      [chatId, identity.rows[0].lead_id],
    );
    return {
      status: "authorized",
      message: "Your Telegram account has been disconnected from the CRM customer profile. Your historical CRM records remain unchanged.",
    };
  }
  if (!leadId) {
    return {
      status: "verification_required",
      message: "For privacy, verify your CRM customer name and registered mobile number first.",
    };
  }
  const context = await getTelegramCustomerContext(chatId, { database, leadId });

  if (!context) {
    return {
      status: "not_found",
      message: "The verified CRM record could not be found. Please send /human for help.",
    };
  }

  if (normalized === "/myprofile") {
    const [visits, bookings] = await Promise.all([
      database.query(
        "SELECT COUNT(*)::int AS count FROM site_visits WHERE lead_id = $1",
        [context.lead_id],
      ),
      database.query(
        "SELECT COUNT(*)::int AS count FROM property_reservations WHERE lead_id = $1",
        [context.lead_id],
      ),
    ]);
    return {
      status: "authorized",
      message: [
        "Your ShinecoreX CRM profile",
        `Name: ${context.customer_name}`,
        `Interested property: ${context.interested_property || "Not specified"}`,
        `Site visits: ${visits.rows[0].count}`,
        `Bookings: ${bookings.rows[0].count}`,
      ].join("\n"),
    };
  }

  if (normalized === "/leads") {
    const lead = await database.query(
      `SELECT l.id, l.status, l.updated_at, p.name AS property_name
       FROM leads l LEFT JOIN properties p ON p.id = l.property_id
       WHERE l.id = $1`,
      [context.lead_id],
    );
    const row = lead.rows[0];
    return {
      status: "authorized",
      message: [
        "Your permitted CRM lead information:",
        `Interested property: ${row.property_name || "Not specified"}`,
        `Lead status: ${row.status}`,
      ].join("\n"),
    };
  }

  if (normalized === "/followup") {
    const existing = await database.query(
      `SELECT id FROM tasks
       WHERE lead_id = $1
         AND title = 'Telegram customer follow-up request'
         AND status <> 'Completed'
       ORDER BY created_at DESC LIMIT 1`,
      [context.lead_id],
    );
    if (!existing.rowCount) await database.query(
      `INSERT INTO tasks (
         id, title, description, assigned_to, priority, status, lead_id, created_by
       ) VALUES ($1, $2, $3, $4, 'Medium', 'To do', $5, NULL)
       ON CONFLICT DO NOTHING`,
      [
        randomUUID(),
        "Telegram customer follow-up request",
        "Customer requested a follow-up from the sales team through Telegram.",
        context.assigned_to || null,
        context.lead_id,
      ],
    );
    return {
      status: "authorized",
      message: "Your follow-up request has been sent to the ShinecoreX sales team.",
    };
  }

  return { status: "unsupported", message: "That customer command is unavailable." };
}
