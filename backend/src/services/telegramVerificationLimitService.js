import { pool } from "../db/pool.js";

const MAX_ATTEMPTS = 3;
const COOLDOWN_MS = 10 * 60 * 1000;

export async function getTelegramVerificationLimit(chatId, purpose, {
  database = pool,
} = {}) {
  const result = await database.query(
    `SELECT attempts, locked_until
     FROM telegram_verification_limits
     WHERE chat_id = $1 AND purpose = $2`,
    [String(chatId), purpose],
  );
  const row = result.rows[0];
  return {
    attempts: Number(row?.attempts || 0),
    lockedUntil: row?.locked_until ? new Date(row.locked_until) : null,
  };
}

export async function recordTelegramVerificationFailure(chatId, purpose, {
  database = pool,
  now = new Date(),
  previousAttempts = 0,
} = {}) {
  const result = await database.query(
    `INSERT INTO telegram_verification_limits (chat_id, purpose, attempts, locked_until, updated_at)
     VALUES (
       $1, $2, GREATEST(1, $6::int + 1),
       CASE
         WHEN GREATEST(1, $6::int + 1) >= $4
         THEN $3::timestamptz + ($5::bigint * INTERVAL '1 millisecond')
         ELSE NULL
       END,
       $3
     )
     ON CONFLICT (chat_id, purpose) DO UPDATE
     SET attempts = CASE
           WHEN telegram_verification_limits.locked_until IS NOT NULL
             AND telegram_verification_limits.locked_until <= $3
           THEN 1
           ELSE telegram_verification_limits.attempts + 1
         END,
         locked_until = CASE
           WHEN telegram_verification_limits.locked_until > $3
           THEN telegram_verification_limits.locked_until
           WHEN CASE
             WHEN telegram_verification_limits.locked_until IS NOT NULL
               AND telegram_verification_limits.locked_until <= $3
             THEN 1
             ELSE telegram_verification_limits.attempts + 1
           END >= $4
           THEN $3::timestamptz + ($5::bigint * INTERVAL '1 millisecond')
           ELSE NULL
         END,
         updated_at = $3
     RETURNING attempts, locked_until`,
    [String(chatId), purpose, now.toISOString(), MAX_ATTEMPTS, COOLDOWN_MS, previousAttempts],
  );
  return {
    attempts: Number(result.rows[0]?.attempts || MAX_ATTEMPTS),
    lockedUntil: result.rows[0]?.locked_until
      ? new Date(result.rows[0].locked_until)
      : null,
  };
}

export async function clearTelegramVerificationLimit(chatId, purpose, {
  database = pool,
} = {}) {
  await database.query(
    "DELETE FROM telegram_verification_limits WHERE chat_id = $1 AND purpose = $2",
    [String(chatId), purpose],
  );
}
