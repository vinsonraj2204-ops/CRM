import { pool } from "../db/pool.js";

export async function getTelegramCustomerSessionStatus(chatId, { database = pool } = {}) {
  const result = await database.query(
    "SELECT status FROM telegram_customer_sessions WHERE chat_id = $1",
    [String(chatId)],
  );
  return result.rows[0]?.status === "stopped" ? "stopped" : "active";
}

export async function setTelegramCustomerSessionStatus(
  chatId,
  status,
  { database = pool } = {},
) {
  if (!["active", "stopped"].includes(status)) {
    throw new TypeError("Telegram customer session status must be active or stopped.");
  }
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO telegram_customer_sessions (chat_id, status, stopped_at)
       VALUES ($1, $2, CASE WHEN $2 = 'stopped' THEN NOW() ELSE NULL END)
       ON CONFLICT (chat_id) DO UPDATE
       SET status = EXCLUDED.status,
           stopped_at = EXCLUDED.stopped_at,
           updated_at = NOW()`,
      [String(chatId), status],
    );
    if (status === "stopped") {
      await client.query(
        `UPDATE leads AS l
         SET requirements = l.requirements - 'telegram_search_state',
             updated_at = NOW()
         FROM lead_identities AS identity
         WHERE identity.lead_id = l.id
           AND identity.channel = 'telegram'
           AND identity.external_id = $1
           AND NOT EXISTS (
             SELECT 1
             FROM lead_identities AS other_identity
             WHERE other_identity.lead_id = l.id
               AND other_identity.channel = 'telegram'
               AND other_identity.external_id <> $1
           )`,
        [String(chatId)],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
