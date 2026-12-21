import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { config } from "../config.js";
import { HttpError } from "../errors.js";
import { pool } from "../db/pool.js";
import { stableConversationId } from "./conversationIdentity.js";

const ENROLLMENT_TTL_MINUTES = 10;
const SESSION_TTL_MINUTES = 20;
const TEST_START_PREFIX = "sx_test_";

function hashToken(token) {
  return createHash("sha256").update(token).digest("hex");
}

export function hashTelegramTestChatId(chatId) {
  return createHmac("sha256", config.jwtSecret)
    .update(`telegram-test-chat:${chatId}`)
    .digest("hex");
}

export function isTelegramTestStartToken(token) {
  return typeof token === "string"
    && token.startsWith(TEST_START_PREFIX)
    && /^[A-Za-z0-9_-]{1,64}$/.test(token);
}

export async function createTelegramTestSession({ createdBy, botUsername, database = pool }) {
  const normalizedUsername = String(botUsername || "").replace(/^@/, "");
  if (!/^[A-Za-z0-9_]{5,32}$/.test(normalizedUsername)) {
    throw new HttpError(400, "Provide the Telegram bot username.", "TELEGRAM_TEST_BOT_USERNAME_REQUIRED");
  }
  const token = `${TEST_START_PREFIX}${randomBytes(32).toString("base64url")}`;
  const id = randomUUID();
  const result = await database.query(
    `INSERT INTO telegram_test_sessions (
       id, enrollment_token_hash, bot_username, status, enrollment_expires_at, created_by
     ) VALUES ($1, $2, $3, 'pending', NOW() + ($4 * INTERVAL '1 minute'), $5)
     RETURNING id, enrollment_expires_at`,
    [id, hashToken(token), normalizedUsername, ENROLLMENT_TTL_MINUTES, createdBy],
  );
  return {
    id: result.rows[0].id,
    status: "pending",
    enrollment_expires_at: result.rows[0].enrollment_expires_at,
    enrollment_link: `https://t.me/${normalizedUsername}?start=${token}`,
  };
}

export async function getTelegramTestSession(id, { database = pool } = {}) {
  await database.query(
    `UPDATE telegram_test_sessions
     SET status = 'expired', enrollment_token_hash = NULL, updated_at = NOW()
     WHERE id = $1 AND (
       (status = 'pending' AND enrollment_expires_at <= NOW())
       OR (status = 'active' AND expires_at <= NOW())
     )`,
    [id],
  );
  const session = await database.query(
    `SELECT id, bot_username, status, enrollment_expires_at, expires_at,
            last_activity_at, created_at, updated_at
     FROM telegram_test_sessions WHERE id = $1`,
    [id],
  );
  if (!session.rowCount) return null;
  const updates = await database.query(
    `SELECT id, external_update_id, incoming_text, response_text, status, error_code, created_at
     FROM telegram_test_updates
     WHERE session_id = $1
     ORDER BY created_at, id`,
    [id],
  );
  return { ...session.rows[0], updates: updates.rows };
}

export async function closeTelegramTestSession(id, { database = pool } = {}) {
  const result = await database.query(
    `UPDATE telegram_test_sessions
     SET status = 'closed', enrollment_token_hash = NULL, updated_at = NOW()
     WHERE id = $1 AND status IN ('pending', 'active')
     RETURNING id, status`,
    [id],
  );
  return result.rows[0] || null;
}

export async function findTelegramTestSessionByChat(chatId, { database = pool } = {}) {
  const chatIdHash = hashTelegramTestChatId(chatId);
  const result = await database.query(
    `SELECT id, status,
            (status = 'active' AND expires_at <= NOW()) AS expired
     FROM telegram_test_sessions
     WHERE chat_id_hash = $1
     ORDER BY created_at DESC
     LIMIT 1`,
    [chatIdHash],
  );
  if (!result.rowCount) return null;
  if (result.rows[0].expired) {
    await database.query(
      `UPDATE telegram_test_sessions SET status = 'expired', updated_at = NOW()
       WHERE id = $1 AND status = 'active'`,
      [result.rows[0].id],
    );
    return { id: result.rows[0].id, status: "expired" };
  }
  return { id: result.rows[0].id, status: result.rows[0].status };
}

export async function enrollTelegramTestSession(
  token,
  { chatId, chatType, telegramUserId },
  { database = pool } = {},
) {
  if (chatType !== "private" || !chatId || chatId !== telegramUserId) {
    return { status: "private_chat_required" };
  }
  const client = await database.connect();
  const chatIdHash = hashTelegramTestChatId(chatId);
  const conversationId = stableConversationId("telegram", chatId);
  try {
    await client.query("BEGIN");
    const tokenResult = await client.query(
      `SELECT id, status, enrollment_expires_at
       FROM telegram_test_sessions
       WHERE enrollment_token_hash = $1
       FOR UPDATE`,
      [hashToken(token)],
    );
    if (
      !tokenResult.rowCount
      || tokenResult.rows[0].status !== "pending"
      || new Date(tokenResult.rows[0].enrollment_expires_at) <= new Date()
    ) {
      await client.query("ROLLBACK");
      return { status: "invalid_or_expired_token" };
    }

    const existingCustomerData = await client.query(
      `SELECT
         EXISTS (SELECT 1 FROM conversations WHERE id = $1) AS has_conversation,
         EXISTS (
           SELECT 1 FROM lead_identities
           WHERE channel = 'telegram' AND external_id = $2
         ) AS has_customer_identity`,
      [conversationId, chatId],
    );
    if (existingCustomerData.rows[0].has_conversation || existingCustomerData.rows[0].has_customer_identity) {
      await client.query("ROLLBACK");
      return { status: "chat_already_used" };
    }

    const activeSession = await client.query(
      `SELECT id FROM telegram_test_sessions
       WHERE chat_id_hash = $1 AND status = 'active' AND expires_at > NOW()
       LIMIT 1`,
      [chatIdHash],
    );
    if (activeSession.rowCount) {
      await client.query("ROLLBACK");
      return { status: "test_session_already_active" };
    }

    const sessionId = tokenResult.rows[0].id;
    await client.query(
      `UPDATE telegram_test_sessions
       SET enrollment_token_hash = NULL, chat_id_hash = $2, status = 'active',
           expires_at = NOW() + ($3 * INTERVAL '1 minute'),
           last_activity_at = NOW(), updated_at = NOW()
       WHERE id = $1`,
      [sessionId, chatIdHash, SESSION_TTL_MINUTES],
    );
    await client.query("COMMIT");
    return { status: "enrolled", session_id: sessionId };
  } catch (error) {
    await client.query("ROLLBACK");
    if (error?.code === "23505" && error?.constraint === "telegram_test_sessions_one_active_chat_uq") {
      return { status: "test_session_already_active" };
    }
    throw error;
  } finally {
    client.release();
  }
}

async function callIsolatedAgent(payload) {
  if (!config.aiAgentBaseUrl) {
    throw new HttpError(503, "The AI agent URL is not configured.", "AI_AGENT_NOT_CONFIGURED");
  }
  let url;
  try {
    url = new URL(config.aiAgentBaseUrl);
  } catch {
    throw new HttpError(500, "The configured AI agent URL is invalid.", "AI_AGENT_URL_INVALID");
  }
  if (
    (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname))
    || url.username
    || url.password
    || url.search
    || url.hash
  ) {
    throw new HttpError(500, "The configured AI agent URL is not allowed.", "AI_AGENT_URL_INVALID");
  }
  let response;
  try {
    response = await fetch(`${config.aiAgentBaseUrl}/api/integrations/channels/telegram/test`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.integrationToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
      redirect: "error",
      signal: AbortSignal.timeout(60_000),
    });
  } catch (error) {
    throw new HttpError(502, "The isolated AI agent could not be reached.", "AI_AGENT_TEST_UNAVAILABLE");
  }
  let result;
  try {
    result = await response.json();
  } catch {
    throw new HttpError(502, "The isolated AI agent returned an invalid response.", "AI_AGENT_TEST_INVALID_RESPONSE");
  }
  if (!response.ok || typeof result?.message !== "string" || !result.message.trim()) {
    const agentCode = result?.detail?.code;
    const errorCode = typeof agentCode === "string" && /^[A-Z0-9_]{1,80}$/.test(agentCode)
      ? agentCode
      : "AI_AGENT_TEST_FAILED";
    throw new HttpError(502, "The isolated AI agent could not process this test message.", errorCode);
  }
  return result.message;
}

function testAgentErrorCode(error) {
  return typeof error?.code === "string" && /^[A-Z0-9_]{1,80}$/.test(error.code)
    ? error.code
    : "AI_AGENT_TEST_FAILED";
}

export async function processTelegramTestMessage(
  sessionId,
  externalUpdateId,
  content,
  { database = pool, runAgent = callIsolatedAgent } = {},
) {
  const client = await database.connect();
  let update;
  let history;
  try {
    await client.query("BEGIN");
    const session = await client.query(
      `SELECT status, expires_at
       FROM telegram_test_sessions WHERE id = $1
       FOR UPDATE`,
      [sessionId],
    );
    if (!session.rowCount || session.rows[0].status !== "active") {
      await client.query("ROLLBACK");
      return { status: "session_inactive" };
    }
    if (new Date(session.rows[0].expires_at) <= new Date()) {
      await client.query(
        `UPDATE telegram_test_sessions SET status = 'expired', updated_at = NOW()
         WHERE id = $1`,
        [sessionId],
      );
      await client.query("COMMIT");
      return { status: "expired" };
    }

    await client.query(
      `UPDATE telegram_test_updates
       SET status = 'failed', error_code = 'AI_AGENT_TEST_TIMEOUT', updated_at = NOW()
       WHERE session_id = $1 AND status = 'processing'
         AND created_at < NOW() - INTERVAL '2 minutes'`,
      [sessionId],
    );
    const duplicate = await client.query(
      `SELECT status, response_text, error_code
       FROM telegram_test_updates
       WHERE session_id = $1 AND external_update_id = $2`,
      [sessionId, externalUpdateId],
    );
    if (duplicate.rowCount) {
      await client.query("COMMIT");
      return {
        status: "duplicate",
        processing_status: duplicate.rows[0].status,
        response: duplicate.rows[0].response_text,
        error_code: duplicate.rows[0].error_code,
      };
    }

    const inProgress = await client.query(
      `SELECT 1 FROM telegram_test_updates
       WHERE session_id = $1 AND status = 'processing'
       LIMIT 1`,
      [sessionId],
    );
    if (inProgress.rowCount) {
      const queued = await client.query(
        `INSERT INTO telegram_test_updates (
           session_id, external_update_id, incoming_text, status, error_code
         ) VALUES ($1, $2, $3, 'failed', 'TEST_SESSION_BUSY')
         ON CONFLICT (session_id, external_update_id) DO NOTHING
         RETURNING id`,
        [sessionId, externalUpdateId, content.slice(0, 4000)],
      );
      await client.query("COMMIT");
      return { status: queued.rowCount ? "failed" : "duplicate", error_code: "TEST_SESSION_BUSY" };
    }

    const inserted = await client.query(
      `INSERT INTO telegram_test_updates (
         session_id, external_update_id, incoming_text, status
       ) VALUES ($1, $2, $3, 'processing')
       ON CONFLICT (session_id, external_update_id) DO NOTHING
       RETURNING id`,
      [sessionId, externalUpdateId, content.slice(0, 4000)],
    );
    if (!inserted.rowCount) {
      await client.query("COMMIT");
      return { status: "duplicate" };
    }
    update = inserted.rows[0];
    await client.query(
      `UPDATE telegram_test_sessions
       SET last_activity_at = NOW(), updated_at = NOW()
       WHERE id = $1`,
      [sessionId],
    );
    const prior = await client.query(
      `SELECT incoming_text, response_text
       FROM telegram_test_updates
       WHERE session_id = $1 AND status = 'completed'
       ORDER BY created_at, id`,
      [sessionId],
    );
    history = prior.rows.flatMap((row) => [
      { role: "customer", content: row.incoming_text },
      { role: "assistant", content: row.response_text },
    ]);
    history.push({ role: "customer", content: content.slice(0, 4000) });
    history = history.slice(-40);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  try {
    const responseText = await runAgent({ session_id: sessionId, messages: history });
    await database.query(
      `UPDATE telegram_test_updates
       SET response_text = $2, status = 'completed', error_code = NULL, updated_at = NOW()
       WHERE id = $1 AND status = 'processing'`,
      [update.id, responseText.slice(0, 4000)],
    );
    return { status: "completed", response: responseText.slice(0, 4000) };
  } catch (error) {
    const errorCode = testAgentErrorCode(error);
    console.error("[TELEGRAM_TEST] Isolated AI processing failed.", {
      sessionId,
      externalUpdateId,
      errorCode,
      httpStatus: error?.status || null,
    });
    await database.query(
      `UPDATE telegram_test_updates
       SET status = 'failed', error_code = $2, updated_at = NOW()
       WHERE id = $1 AND status = 'processing'`,
      [update.id, errorCode],
    );
    return { status: "failed", error_code: errorCode };
  }
}
