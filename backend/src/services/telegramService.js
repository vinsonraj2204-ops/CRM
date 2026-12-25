import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { config } from "../config.js";
import { HttpError } from "../errors.js";
import { pool } from "../db/pool.js";

const API_BASE = "https://api.telegram.org";
export const telegramBotCommands = [
  { command: "start", description: "Open HAVEN Property Assistant" },
  { command: "booking", description: "Check a booking by its Booking ID" },
  { command: "link", description: "Link your CRM employee account" },
  { command: "unlink", description: "Unlink your CRM employee account" },
  { command: "employee", description: "Show employee command help" },
  { command: "myconversations", description: "View your assigned conversations" },
  { command: "takeover", description: "Take over a conversation" },
  { command: "returnai", description: "Return a conversation to HAVEN AI" },
  { command: "mytasks", description: "View your CRM tasks" },
  { command: "leads", description: "View leads authorized for your role" },
  { command: "followups", description: "View your open follow-ups" },
  { command: "visits", description: "View site visits authorized for your role" },
  { command: "myprofile", description: "View your linked CRM employee profile" },
];

export function maskTelegramChatId(chatId) {
  const value = String(chatId ?? "");
  if (!value) return null;
  return value.length > 4
    ? `${"*".repeat(value.length - 4)}${value.slice(-4)}`
    : "*".repeat(value.length);
}

async function setTelegramCommands(token) {
  const result = await telegramRequest(token, "setMyCommands", { commands: telegramBotCommands });
  if (result !== true) {
    throw new HttpError(502, "Telegram did not confirm the bot command list.", "TELEGRAM_COMMAND_REGISTRATION_FAILED");
  }
}

export function encryptTelegramSecret(value, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [
    "v1",
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}

export function decryptTelegramSecret(value, key) {
  const [version, encodedIv, encodedTag, encodedCiphertext, extra] = String(value).split(".");
  if (version !== "v1" || !encodedIv || !encodedTag || !encodedCiphertext || extra) {
    throw new HttpError(503, "Telegram credentials cannot be decrypted. Check the CRM encryption key.", "TELEGRAM_CREDENTIALS_UNAVAILABLE");
  }
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(encodedIv, "base64url"));
    decipher.setAuthTag(Buffer.from(encodedTag, "base64url"));
    return Buffer.concat([
      decipher.update(Buffer.from(encodedCiphertext, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new HttpError(503, "Telegram credentials cannot be decrypted. Check the CRM encryption key.", "TELEGRAM_CREDENTIALS_UNAVAILABLE");
  }
}

function encryptionKey() {
  const encoded = config.telegramCredentialEncryptionKey;
  const key = /^[\da-f]{64}$/i.test(encoded) ? Buffer.from(encoded, "hex") : Buffer.alloc(0);
  if (key.length !== 32) {
    throw new HttpError(503, "Configure a 32-byte hexadecimal Telegram credential encryption key on the backend.", "TELEGRAM_ENCRYPTION_KEY_NOT_CONFIGURED");
  }
  return key;
}

function encryptionKeyIsConfigured() {
  return /^[\da-f]{64}$/i.test(config.telegramCredentialEncryptionKey);
}

function validatedWebhookUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new HttpError(503, "Configure a public Telegram webhook URL on the backend.", "TELEGRAM_WEBHOOK_URL_NOT_CONFIGURED");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new HttpError(503, "The Telegram webhook URL must be a public HTTPS URL without credentials or query parameters.", "TELEGRAM_WEBHOOK_URL_INVALID");
  }
  return url.toString().replace(/\/+$/, "");
}

function webhookUrl() {
  return validatedWebhookUrl(config.telegramWebhookUrl);
}

function webhookUrlIsConfigured() {
  try {
    webhookUrl();
    return true;
  } catch {
    return false;
  }
}

async function telegramRequest(token, method, parameters = {}) {
  const maskedChatId = parameters.chat_id === undefined
    ? null
    : maskTelegramChatId(parameters.chat_id);
  const isMessageSend = ["sendMessage", "sendPhoto", "sendDocument"].includes(method);
  if (isMessageSend) {
    console.info("[TELEGRAM] Outgoing API request attempted.", {
      method,
      chatId: maskedChatId,
    });
  }
  let response;
  try {
    response = await fetch(`${API_BASE}/bot${token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(parameters),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    if (isMessageSend) {
      console.error("[TELEGRAM] Outgoing API request failed before response.", {
        method,
        chatId: maskedChatId,
        errorCode: error?.name || "TELEGRAM_API_UNAVAILABLE",
      });
    }
    throw new HttpError(502, `Telegram ${method} request failed. Check the server's outbound connection.`, "TELEGRAM_API_UNAVAILABLE");
  }

  let result;
  try {
    result = await response.json();
  } catch {
    if (isMessageSend) {
      console.error("[TELEGRAM] Outgoing API response was invalid.", {
        method,
        chatId: maskedChatId,
        httpStatus: response.status,
        errorCode: "TELEGRAM_API_INVALID_RESPONSE",
      });
    }
    throw new HttpError(502, `Telegram ${method} returned an invalid response.`, "TELEGRAM_API_INVALID_RESPONSE");
  }
  if (isMessageSend) {
    console.info("[TELEGRAM] Outgoing API response received.", {
      method,
      chatId: maskedChatId,
      httpStatus: response.status,
      telegramOk: result?.ok === true,
    });
  }
  if (!response.ok || result?.ok !== true) {
    if (method === "getMe" && [401, 404].includes(response.status)) {
      throw new HttpError(422, "Telegram rejected this bot token.", "TELEGRAM_TOKEN_INVALID");
    }
    const description = typeof result?.description === "string"
      ? result.description.replace(/[\r\n]/g, " ").slice(0, 160)
      : "Unknown Telegram API error";
    if (isMessageSend) {
      console.error("[TELEGRAM] Outgoing API delivery rejected.", {
        method,
        chatId: maskedChatId,
        httpStatus: response.status,
        errorCode: `TELEGRAM_${method.toUpperCase()}_FAILED`,
        reason: description,
      });
    }
    throw new HttpError(
      502,
      `Telegram ${method} failed with HTTP ${response.status}: ${description}.`,
      `TELEGRAM_${method.toUpperCase()}_FAILED`,
    );
  }
  return result.result;
}

function publicStatus(record = null, source = "disconnected") {
  const environmentManaged = source === "environment";
  const validWebhookUrl = webhookUrlIsConfigured();
  const encryptionReady = encryptionKeyIsConfigured();
  return {
    configured: Boolean(record || environmentManaged),
    status: record?.status || (environmentManaged ? "environment" : "disconnected"),
    source: record ? "crm" : source,
    bot_id: record?.bot_id || null,
    bot_username: record?.bot_username || null,
    bot_name: record?.bot_name || null,
    masked_token: record?.token_masked || (environmentManaged ? `••••••••${config.telegramBotToken.slice(-4)}` : null),
    webhook_ready: Boolean(validWebhookUrl && (
      environmentManaged ? config.telegramWebhookSecret : record && encryptionReady
    )),
    can_connect: Boolean(validWebhookUrl && encryptionReady),
    last_verified_at: record?.last_verified_at || null,
    last_incoming_message_at: null,
    last_error_code: record?.last_error_code || null,
  };
}

export async function getTelegramConfiguration() {
  const [result, incoming] = await Promise.all([
    pool.query(
      `SELECT status, bot_id, bot_username, bot_name, token_masked, last_verified_at, last_error_code
       FROM telegram_bot_configuration WHERE id = 1`,
    ),
    pool.query(
      `SELECT MAX(cm.occurred_at) AS last_incoming_message_at
       FROM chat_messages cm
       JOIN conversations c ON c.id = cm.conversation_id
       WHERE c.channel = 'telegram' AND cm.role = 'customer'`,
    ),
  ]);
  const status = result.rowCount
    ? publicStatus(result.rows[0])
    : publicStatus(null, config.telegramBotToken ? "environment" : "disconnected");
  return {
    ...status,
    last_incoming_message_at: incoming.rows[0]?.last_incoming_message_at || null,
  };
}

export async function getTelegramBotUsername() {
  const result = await pool.query(
    "SELECT bot_username FROM telegram_bot_configuration WHERE id = 1",
  );
  return result.rows[0]?.bot_username || null;
}

async function storedCredentials({ allowUnconnected = false } = {}) {
  const result = await pool.query(
    `SELECT token_encrypted, webhook_secret_encrypted, status
     FROM telegram_bot_configuration WHERE id = 1`,
  );
  if (result.rowCount) {
    const record = result.rows[0];
    if (!allowUnconnected && record.status !== "connected") {
      throw new HttpError(503, "The Telegram bot is not connected.", "TELEGRAM_NOT_CONNECTED");
    }
    const key = encryptionKey();
    return {
      token: decryptTelegramSecret(record.token_encrypted, key),
      webhookSecret: decryptTelegramSecret(record.webhook_secret_encrypted, key),
      source: "crm",
    };
  }
  if (!config.telegramBotToken) return null;
  return {
    token: config.telegramBotToken,
    webhookSecret: config.telegramWebhookSecret,
    source: "environment",
  };
}

export async function getTelegramBotToken() {
  let credentials;
  try {
    credentials = await storedCredentials();
  } catch (error) {
    console.error("[TELEGRAM] Outgoing bot credentials unavailable.", {
      errorCode: error?.code || error?.name || "TELEGRAM_CREDENTIALS_UNAVAILABLE",
    });
    throw error;
  }
  if (!credentials?.token) {
    console.error("[TELEGRAM] Outgoing bot credentials are not configured.", {
      errorCode: "TELEGRAM_NOT_CONFIGURED",
    });
    throw new HttpError(503, "Telegram delivery is not configured.", "TELEGRAM_NOT_CONFIGURED");
  }
  console.info("[TELEGRAM] Outgoing bot credentials resolved.", {
    source: credentials.source,
  });
  return credentials.token;
}

export async function getTelegramWebhookSecret() {
  const credentials = await storedCredentials({ allowUnconnected: true });
  return credentials?.webhookSecret || "";
}

export async function connectTelegramBot(token, updatedBy) {
  if (!config.telegramWebhookUrl) {
    throw new HttpError(503, "Configure the public Telegram webhook URL on the backend before connecting a bot.", "TELEGRAM_WEBHOOK_URL_NOT_CONFIGURED");
  }
  const callbackUrl = webhookUrl();
  const key = encryptionKey();
  const bot = await telegramRequest(token, "getMe");
  if (!bot || typeof bot.id !== "number" || typeof bot.first_name !== "string") {
    throw new HttpError(502, "Telegram returned incomplete bot information.", "TELEGRAM_BOT_DETAILS_INVALID");
  }

  const secret = randomBytes(32).toString("base64url");
  await pool.query(
    `INSERT INTO telegram_bot_configuration (
       id, token_encrypted, webhook_secret_encrypted, token_masked,
       bot_id, bot_username, bot_name, status, last_error_code, updated_by, updated_at
     ) VALUES (
       1, $1, $2, $3, $4, $5, $6, 'connecting', NULL, $7, NOW()
     )
     ON CONFLICT (id) DO UPDATE SET
       token_encrypted = EXCLUDED.token_encrypted,
       webhook_secret_encrypted = EXCLUDED.webhook_secret_encrypted,
       token_masked = EXCLUDED.token_masked,
       bot_id = EXCLUDED.bot_id,
       bot_username = EXCLUDED.bot_username,
       bot_name = EXCLUDED.bot_name,
       status = 'connecting',
       last_error_code = NULL,
       updated_by = EXCLUDED.updated_by,
       updated_at = NOW()`,
    [
      encryptTelegramSecret(token, key),
      encryptTelegramSecret(secret, key),
      `••••••••${token.slice(-4)}`,
      String(bot.id),
      typeof bot.username === "string" ? bot.username : null,
      bot.first_name.slice(0, 160),
      updatedBy,
    ],
  );

  try {
    await telegramRequest(token, "setWebhook", {
      url: callbackUrl,
      secret_token: secret,
      allowed_updates: ["message", "callback_query"],
    });
    const webhook = await telegramRequest(token, "getWebhookInfo");
    if (webhook?.url !== callbackUrl) {
      throw new HttpError(502, "Telegram did not confirm the configured webhook URL.", "TELEGRAM_WEBHOOK_VERIFICATION_FAILED");
    }
    await setTelegramCommands(token);
    if (typeof webhook.last_error_message === "string" && webhook.last_error_message) {
      const description = webhook.last_error_message.replace(/[\r\n]/g, " ").slice(0, 160);
      throw new HttpError(502, `Telegram cannot deliver webhook updates: ${description}.`, "TELEGRAM_WEBHOOK_DELIVERY_FAILED");
    }
    await pool.query(
      `UPDATE telegram_bot_configuration
       SET status = 'connected', last_verified_at = NOW(), last_error_code = NULL, updated_at = NOW()
       WHERE id = 1`,
    );
    return getTelegramConfiguration();
  } catch (error) {
    const code = error instanceof HttpError ? error.code : "TELEGRAM_CONNECTION_FAILED";
    await pool.query(
      `UPDATE telegram_bot_configuration
       SET status = 'error', last_error_code = $1, updated_at = NOW()
       WHERE id = 1`,
      [code],
    );
    throw error instanceof HttpError
      ? error
      : new HttpError(502, "Telegram bot connection failed.", "TELEGRAM_CONNECTION_FAILED");
  }
}

export async function testTelegramBot() {
  const credentials = await storedCredentials({ allowUnconnected: true });
  if (!credentials?.token) {
    throw new HttpError(409, "Connect a Telegram bot before testing the connection.", "TELEGRAM_NOT_CONFIGURED");
  }
  let bot;
  try {
    bot = await telegramRequest(credentials.token, "getMe");
  } catch (error) {
    if (credentials.source === "crm") {
      await pool.query(
        `UPDATE telegram_bot_configuration
         SET status = 'error', last_error_code = $1, updated_at = NOW()
         WHERE id = 1`,
        [error instanceof HttpError ? error.code : "TELEGRAM_CONNECTION_FAILED"],
      );
    }
    throw error;
  }
  if (!bot || typeof bot.id !== "number" || typeof bot.first_name !== "string") {
    throw new HttpError(502, "Telegram returned incomplete bot information.", "TELEGRAM_BOT_DETAILS_INVALID");
  }
  let lastVerifiedAt = new Date().toISOString();
  if (credentials.source === "crm") {
    const updated = await pool.query(
      `UPDATE telegram_bot_configuration
       SET bot_id = $1, bot_username = $2, bot_name = $3,
           last_verified_at = NOW(), last_error_code = NULL,
           status = 'connected',
           updated_at = NOW()
       WHERE id = 1
       RETURNING last_verified_at`,
      [
        String(bot.id),
        typeof bot.username === "string" ? bot.username : null,
        bot.first_name.slice(0, 160),
      ],
    );
    if (updated.rows[0]?.last_verified_at) {
      lastVerifiedAt = new Date(updated.rows[0].last_verified_at).toISOString();
    }
  }
  return {
    status: "connected",
    bot_id: String(bot.id),
    bot_username: typeof bot.username === "string" ? bot.username : null,
    bot_name: typeof bot.first_name === "string" ? bot.first_name : null,
    last_verified_at: lastVerifiedAt,
  };
}

function validateWebhookInfo(webhook, expectedUrl) {
  if (webhook?.url !== expectedUrl) {
    throw new HttpError(
      409,
      "Telegram does not have the configured CRM webhook URL registered.",
      "TELEGRAM_WEBHOOK_VERIFICATION_FAILED",
    );
  }
  const lastError = typeof webhook.last_error_message === "string"
    ? webhook.last_error_message.replace(/[\r\n]/g, " ").slice(0, 160)
    : "";
  if (lastError) {
    throw new HttpError(
      409,
      `Telegram reports a webhook delivery error: ${lastError}.`,
      "TELEGRAM_WEBHOOK_DELIVERY_FAILED",
    );
  }
  return {
    registered: true,
    url: expectedUrl,
    pending_update_count: Number.isSafeInteger(webhook.pending_update_count)
      ? webhook.pending_update_count
      : 0,
    last_error: null,
  };
}

async function setWebhookStatus(credentials, error = null) {
  if (credentials.source !== "crm") return;
  await pool.query(
    `UPDATE telegram_bot_configuration
     SET status = CASE WHEN $1 THEN 'connected' ELSE status END,
         last_error_code = $2,
         updated_at = NOW()
     WHERE id = 1
       AND (($1 AND status <> 'connected') OR last_error_code IS DISTINCT FROM $2)`,
    [
      !error,
      error instanceof HttpError ? error.code : error ? "TELEGRAM_WEBHOOK_FAILED" : null,
    ],
  );
}

export async function registerTelegramWebhook() {
  const credentials = await storedCredentials({ allowUnconnected: true });
  if (!credentials?.token) {
    throw new HttpError(409, "Connect a Telegram bot before registering its webhook.", "TELEGRAM_NOT_CONFIGURED");
  }
  const callbackUrl = webhookUrl();
  if (!credentials.webhookSecret) {
    throw new HttpError(503, "Configure the Telegram webhook secret before registration.", "TELEGRAM_WEBHOOK_SECRET_NOT_CONFIGURED");
  }
  try {
    await telegramRequest(credentials.token, "setWebhook", {
      url: callbackUrl,
      secret_token: credentials.webhookSecret,
      allowed_updates: ["message", "callback_query"],
    });
    await setTelegramCommands(credentials.token);
    const webhook = await telegramRequest(credentials.token, "getWebhookInfo");
    const result = validateWebhookInfo(webhook, callbackUrl);
    await setWebhookStatus(credentials);
    return result;
  } catch (error) {
    await setWebhookStatus(credentials, error);
    throw error;
  }
}

export async function ensureTelegramWebhook(callbackUrl) {
  const expectedUrl = validatedWebhookUrl(callbackUrl);
  const credentials = await storedCredentials({ allowUnconnected: true });
  if (!credentials?.token) {
    throw new HttpError(409, "Connect a Telegram bot before registering its webhook.", "TELEGRAM_NOT_CONFIGURED");
  }
  try {
    let webhook = await telegramRequest(credentials.token, "getWebhookInfo");
    let changed = false;
    if (webhook?.url !== expectedUrl) {
      if (!credentials.webhookSecret) {
        throw new HttpError(503, "Configure the Telegram webhook secret before registration.", "TELEGRAM_WEBHOOK_SECRET_NOT_CONFIGURED");
      }
      await telegramRequest(credentials.token, "setWebhook", {
        url: expectedUrl,
        secret_token: credentials.webhookSecret,
        allowed_updates: ["message", "callback_query"],
        drop_pending_updates: false,
      });
      webhook = await telegramRequest(credentials.token, "getWebhookInfo");
      if (webhook?.url !== expectedUrl) {
        throw new HttpError(502, "Telegram did not confirm the configured webhook URL.", "TELEGRAM_WEBHOOK_VERIFICATION_FAILED");
      }
      changed = true;
    }

    await setTelegramCommands(credentials.token);
    const lastError = typeof webhook.last_error_message === "string"
      ? webhook.last_error_message.replace(/[\r\n]/g, " ").slice(0, 160)
      : null;
    if (lastError) {
      await setWebhookStatus(
        credentials,
        new HttpError(502, "Telegram reports a webhook delivery error.", "TELEGRAM_WEBHOOK_DELIVERY_FAILED"),
      );
    } else {
      await setWebhookStatus(credentials);
    }
    return {
      registered: true,
      changed,
      url: expectedUrl,
      pending_update_count: Number.isSafeInteger(webhook.pending_update_count)
        ? webhook.pending_update_count
        : 0,
      last_error: lastError,
    };
  } catch (error) {
    await setWebhookStatus(credentials, error);
    throw error;
  }
}

export async function verifyTelegramWebhook() {
  const credentials = await storedCredentials({ allowUnconnected: true });
  if (!credentials?.token) {
    throw new HttpError(409, "Connect a Telegram bot before verifying its webhook.", "TELEGRAM_NOT_CONFIGURED");
  }
  const callbackUrl = webhookUrl();
  try {
    const webhook = await telegramRequest(credentials.token, "getWebhookInfo");
    const result = validateWebhookInfo(webhook, callbackUrl);
    await setWebhookStatus(credentials);
    return result;
  } catch (error) {
    await setWebhookStatus(credentials, error);
    throw error;
  }
}

export async function disconnectTelegramBot() {
  const result = await pool.query(
    "SELECT token_encrypted FROM telegram_bot_configuration WHERE id = 1",
  );
  if (!result.rowCount) {
    if (config.telegramBotToken) {
      throw new HttpError(409, "This bot is configured by the backend environment and cannot be disconnected from CRM settings.", "TELEGRAM_ENVIRONMENT_MANAGED");
    }
    return publicStatus();
  }
  const token = decryptTelegramSecret(result.rows[0].token_encrypted, encryptionKey());
  await telegramRequest(token, "deleteWebhook", { drop_pending_updates: false });
  await pool.query("DELETE FROM telegram_bot_configuration WHERE id = 1");
  return publicStatus(null, config.telegramBotToken ? "environment" : "disconnected");
}

export async function telegramApiRequest(token, method, parameters = {}) {
  return telegramRequest(token, method, parameters);
}

export async function sendTelegramMedia(token, chatId, file, { fileName, mimeType, caption }) {
  const isImage = mimeType === "image/jpeg" && file.length <= 10 * 1024 * 1024;
  const method = isImage ? "sendPhoto" : "sendDocument";
  const field = isImage ? "photo" : "document";
  const body = new FormData();
  body.set("chat_id", chatId);
  body.set(field, new Blob([file], { type: mimeType }), fileName);
  if (caption) body.set("caption", caption.slice(0, 1024));
  let response;
  try {
    response = await fetch(`${API_BASE}/bot${token}/${method}`, {
      method: "POST",
      body,
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new HttpError(502, "Telegram could not be reached to upload this attachment.", "TELEGRAM_MEDIA_UNAVAILABLE");
  }
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new HttpError(502, "Telegram returned an invalid attachment response.", "TELEGRAM_MEDIA_RESPONSE_INVALID");
  }
  if (!response.ok || payload?.ok !== true) {
    throw new HttpError(502, "Telegram could not deliver this attachment.", "TELEGRAM_MEDIA_DELIVERY_FAILED");
  }
  const media = isImage
    ? payload.result?.photo?.at(-1)
    : payload.result?.document;
  return {
    file_id: typeof media?.file_id === "string" ? media.file_id : null,
    type: field,
  };
}
