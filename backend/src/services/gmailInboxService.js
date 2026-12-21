import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { config } from "../config.js";
import { HttpError } from "../errors.js";
import { pool } from "../db/pool.js";
import { syncConversation } from "./conversationService.js";
import { stableConversationId } from "./conversationIdentity.js";
import { claimWebhookUpdate, finishWebhookUpdate } from "./channelService.js";

const GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me";
const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
const GMAIL_SYNC_BATCH_SIZE = 100;
const GMAIL_MAX_PAGES_PER_SYNC = 10;
const GMAIL_MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const OAUTH_STATE_TTL_MINUTES = 10;

function encryptionKey(gmailConfig) {
  if (!/^[\da-f]{64}$/i.test(gmailConfig.encryptionKey || "")) {
    throw new HttpError(503, "Configure GMAIL_CREDENTIAL_ENCRYPTION_KEY as 64 hexadecimal characters.", "GMAIL_ENCRYPTION_KEY_NOT_CONFIGURED");
  }
  return Buffer.from(gmailConfig.encryptionKey, "hex");
}

function encryptRefreshToken(value, gmailConfig) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(gmailConfig), iv);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ciphertext.toString("base64url")].join(".");
}

function decryptRefreshToken(value, gmailConfig) {
  const [version, encodedIv, encodedTag, encodedCiphertext, extra] = String(value).split(".");
  if (version !== "v1" || !encodedIv || !encodedTag || !encodedCiphertext || extra) {
    throw new HttpError(503, "Gmail authorization cannot be decrypted. Check the CRM credential encryption key.", "GMAIL_CREDENTIALS_UNAVAILABLE");
  }
  try {
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey(gmailConfig), Buffer.from(encodedIv, "base64url"));
    decipher.setAuthTag(Buffer.from(encodedTag, "base64url"));
    return Buffer.concat([
      decipher.update(Buffer.from(encodedCiphertext, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new HttpError(503, "Gmail authorization cannot be decrypted. Check the CRM credential encryption key.", "GMAIL_CREDENTIALS_UNAVAILABLE");
  }
}

function decodeMimeHeader(value) {
  return String(value || "").replace(/=\?([^?]+)\?([bq])\?([^?]+)\?=/gi, (_match, charset, encoding, data) => {
    try {
      let bytes;
      if (encoding.toLowerCase() === "b") {
        bytes = Buffer.from(data, "base64");
      } else {
        const decoded = data.replace(/_/g, " ").replace(/=([0-9a-f]{2})/gi, (_part, hex) => (
          String.fromCharCode(parseInt(hex, 16))
        ));
        bytes = Buffer.from(decoded, "binary");
      }
      return new TextDecoder(charset).decode(bytes);
    } catch {
      return data;
    }
  });
}

function getHeader(headers, name) {
  return headers?.find((header) => header.name?.toLowerCase() === name)?.value || "";
}

function decodeBodyData(data) {
  return Buffer.from(String(data || ""), "base64url").toString("utf8");
}

function getBody(payload, mimeType) {
  if (!payload) return "";
  if (payload.mimeType === mimeType && payload.body?.data) {
    return decodeBodyData(payload.body.data);
  }
  for (const part of payload.parts || []) {
    const body = getBody(part, mimeType);
    if (body) return body;
  }
  return "";
}

function plainTextFromHtml(html) {
  return String(html)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function getEmailAddress(header) {
  const decoded = decodeMimeHeader(header).trim();
  const match = decoded.match(/<([^<>]+)>/);
  const email = (match?.[1] || decoded).trim().replace(/^<|>$/g, "").toLowerCase();
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email) ? email : "";
}

function collectAttachments(payload, messageId, attachments = []) {
  if (!payload) return attachments;
  if (payload.filename && payload.body?.attachmentId) {
    attachments.push({
      type: "gmail",
      gmail_message_id: messageId,
      gmail_attachment_id: String(payload.body.attachmentId),
      file_name: String(payload.filename).replace(/[\r\n"\\/]/g, "_").slice(0, 180),
      mime_type: String(payload.mimeType || "application/octet-stream").slice(0, 120),
      file_size: Number.isSafeInteger(payload.body.size) ? payload.body.size : null,
    });
  }
  for (const part of payload.parts || []) collectAttachments(part, messageId, attachments);
  return attachments.slice(0, 10);
}

export function parseGmailMessage(message) {
  const headers = message.payload?.headers || [];
  const fromHeader = decodeMimeHeader(getHeader(headers, "from")).trim();
  const fromEmail = getEmailAddress(fromHeader);
  if (!fromEmail) {
    throw new HttpError(422, "A Gmail message has an invalid sender address.", "GMAIL_MESSAGE_SENDER_INVALID");
  }
  const nameMatch = fromHeader.match(/^(.*?)\s*<[^<>]+>$/);
  const fromName = nameMatch
    ? decodeMimeHeader(nameMatch[1].trim().replace(/^["']|["']$/g, "")).trim() || null
    : null;
  const internalDate = Number(message.internalDate);
  const headerDate = Date.parse(getHeader(headers, "date"));
  const occurredAt = Number.isFinite(internalDate) && internalDate > 0
    ? new Date(internalDate).toISOString()
    : Number.isFinite(headerDate) ? new Date(headerDate).toISOString() : new Date().toISOString();
  const plainText = getBody(message.payload, "text/plain");
  const htmlText = plainTextFromHtml(getBody(message.payload, "text/html"));
  const text = (plainText || htmlText || String(message.snippet || "")).trim().slice(0, 50_000);
  return {
    id: String(message.id || ""),
    threadId: String(message.threadId || message.id || ""),
    fromEmail,
    fromName,
    toEmail: getEmailAddress(getHeader(headers, "to")) || null,
    subject: decodeMimeHeader(getHeader(headers, "subject")).trim().slice(0, 500),
    text,
    occurredAt,
    unread: Array.isArray(message.labelIds) && message.labelIds.includes("UNREAD"),
    attachments: collectAttachments(message.payload, String(message.id || "")),
  };
}

async function requestJson(fetchImpl, url, options = {}) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let response;
    try {
      response = await fetchImpl(url, {
        ...options,
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      lastError = new HttpError(502, "Gmail could not be reached. Check the CRM server network connection.", "GMAIL_API_UNAVAILABLE");
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 200 * (attempt + 1)));
      continue;
    }

    let body;
    try {
      body = await response.json();
    } catch {
      throw new HttpError(502, "Gmail returned an invalid response.", "GMAIL_API_RESPONSE_INVALID");
    }
    if (response.ok) return body;
    if (response.status === 401 || response.status === 403) {
      const error = new HttpError(503, "Gmail authorization failed. Reconnect the mailbox with the Gmail read-only scope.", "GMAIL_AUTHORIZATION_FAILED");
      error.providerStatus = response.status;
      throw error;
    }
    const error = new HttpError(502, "Gmail inbox synchronization failed. Check the Gmail API configuration and try again.", "GMAIL_API_REQUEST_FAILED");
    error.providerStatus = response.status;
    lastError = error;
    if (response.status === 404 || (response.status < 500 && response.status !== 429)) throw error;
    if (attempt < 2) {
      const retryAfter = Number(response.headers.get("retry-after"));
      const delay = Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(retryAfter * 1000, 2000)
        : 200 * (attempt + 1);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  throw lastError || new HttpError(502, "Gmail inbox synchronization failed.", "GMAIL_API_REQUEST_FAILED");
}

async function tokenRequest(fetchImpl, body) {
  return requestJson(fetchImpl, "https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams(body),
  });
}

async function gmailApiRequest(fetchImpl, accessToken, url) {
  return requestJson(fetchImpl, url, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
  });
}

async function gmailSchemaStatus(database) {
  const [tables, columns, registry] = await Promise.all([
    database.query(
      "SELECT to_regclass('public.gmail_inbox_configuration') AS configuration, to_regclass('public.gmail_oauth_states') AS oauth_states",
    ),
    database.query(
      `SELECT COUNT(DISTINCT column_name)::int AS total
       FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'conversations'
         AND column_name = ANY($1::text[])`,
      [["customer_id", "email_address"]],
    ),
    database.query("SELECT to_regclass('public.schema_migrations') AS relation"),
  ]);
  const registryExists = Boolean(registry.rows[0]?.relation);
  let migrations = [];
  if (registryExists) {
    const result = await database.query(
      "SELECT version FROM public.schema_migrations WHERE version = ANY($1::text[])",
      [["032_email_and_task_workflows", "033_gmail_inbox_oauth"]],
    );
    migrations = result.rows.map((row) => row.version);
  }
  const applied = new Set(migrations);
  const schemaReady = Boolean(tables.rows[0]?.configuration)
    && Boolean(tables.rows[0]?.oauth_states)
    && Number(columns.rows[0]?.total || 0) === 2
    && applied.has("032_email_and_task_workflows")
    && applied.has("033_gmail_inbox_oauth");
  return {
    schemaReady,
    migration032Applied: applied.has("032_email_and_task_workflows"),
    migration033Applied: applied.has("033_gmail_inbox_oauth"),
  };
}

export async function getGmailInboxStatus({ database = pool, gmailConfig = config.gmailInbox } = {}) {
  const schema = await gmailSchemaStatus(database);
  if (!schema.schemaReady) {
    return {
      connection_status: "disconnected",
      connected: false,
      oauth_configured: gmailConfig.oauthConfigured,
      mailbox: null,
      missing_settings: gmailConfig.missingSettings,
      schema_ready: false,
      migration_032_applied: schema.migration032Applied,
      migration_033_applied: schema.migration033Applied,
      sync_available: false,
      last_synced_at: null,
      last_error_code: null,
      mode: "read-only",
    };
  }
  const result = await database.query(
    `SELECT mailbox_email, status, last_synced_at, last_error_code, granted_scopes
     FROM gmail_inbox_configuration WHERE id = 1`,
  );
  const record = result.rows[0] || null;
  const hasReadScope = Boolean(record?.granted_scopes?.includes(GMAIL_SCOPE));
  const oauthConfigured = Boolean(gmailConfig.oauthConfigured);
  const connected = Boolean(record && hasReadScope && oauthConfigured);
  return {
    connection_status: connected ? record.status === "error" ? "error" : "connected" : "disconnected",
    connected,
    oauth_configured: oauthConfigured,
    mailbox: connected ? record.mailbox_email : null,
    missing_settings: gmailConfig.missingSettings,
    schema_ready: true,
    migration_032_applied: schema.migration032Applied,
    migration_033_applied: schema.migration033Applied,
    sync_available: connected,
    last_synced_at: connected ? record.last_synced_at : null,
    last_error_code: connected ? record.last_error_code : null,
    mode: "read-only",
  };
}

export async function createGmailAuthorization({ userId, origin, database = pool, gmailConfig = config.gmailInbox } = {}) {
  if (!gmailConfig.oauthConfigured) {
    throw new HttpError(503, `Configure these backend settings before connecting Gmail: ${gmailConfig.missingSettings.join(", ")}.`, "GMAIL_OAUTH_NOT_CONFIGURED");
  }
  const schema = await gmailSchemaStatus(database);
  if (!schema.schemaReady) {
    throw new HttpError(503, "Gmail connection requires CRM migration 033_gmail_inbox_oauth; no migration has been run.", "DATABASE_SCHEMA_NOT_READY");
  }
  const state = randomBytes(32).toString("base64url");
  await database.query("DELETE FROM gmail_oauth_states WHERE expires_at < NOW() OR consumed_at IS NOT NULL");
  await database.query(
    `INSERT INTO gmail_oauth_states (state_hash, created_by, frontend_origin, expires_at)
     VALUES ($1,$2,$3,NOW() + ($4::int * INTERVAL '1 minute'))`,
    [
      createHash("sha256").update(state).digest("hex"),
      userId,
      origin,
      OAUTH_STATE_TTL_MINUTES,
    ],
  );
  const authorizationUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authorizationUrl.search = new URLSearchParams({
    client_id: gmailConfig.clientId,
    redirect_uri: gmailConfig.redirectUri,
    response_type: "code",
    scope: `openid email ${GMAIL_SCOPE}`,
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  }).toString();
  return { authorization_url: authorizationUrl.toString() };
}

export async function completeGmailAuthorization({
  code,
  state,
  oauthError,
  database = pool,
  fetchImpl = globalThis.fetch,
  gmailConfig = config.gmailInbox,
} = {}) {
  if (!gmailConfig.oauthConfigured) {
    throw new HttpError(503, "Gmail OAuth is not configured on the CRM backend.", "GMAIL_OAUTH_NOT_CONFIGURED");
  }
  const stateHash = createHash("sha256").update(state).digest("hex");
  const consumed = await database.query(
    `UPDATE gmail_oauth_states
     SET consumed_at = NOW()
     WHERE state_hash = $1 AND consumed_at IS NULL AND expires_at > NOW()
     RETURNING created_by, frontend_origin`,
    [stateHash],
  );
  if (!consumed.rowCount) {
    throw new HttpError(400, "The Gmail authorization request expired or was already used. Start Connect Gmail again.", "GMAIL_OAUTH_STATE_INVALID");
  }
  const frontendOrigin = consumed.rows[0].frontend_origin;
  try {
    if (oauthError) {
      throw new HttpError(400, "Gmail authorization was cancelled or denied.", "GMAIL_OAUTH_DENIED");
    }
    if (!code) throw new HttpError(400, "Google did not return an authorization code.", "GMAIL_OAUTH_CODE_MISSING");

    const token = await tokenRequest(fetchImpl, {
      code,
      client_id: gmailConfig.clientId,
      client_secret: gmailConfig.clientSecret,
      redirect_uri: gmailConfig.redirectUri,
      grant_type: "authorization_code",
    });
    const scopes = String(token.scope || "").split(/\s+/).filter(Boolean);
    if (!scopes.includes(GMAIL_SCOPE)) {
      throw new HttpError(403, "Gmail authorization did not grant the required read-only permission. Reconnect and approve Gmail read-only access.", "GMAIL_READ_SCOPE_MISSING");
    }
    let refreshToken = token.refresh_token;
    if (!refreshToken) {
      const prior = await database.query(
        "SELECT refresh_token_encrypted FROM gmail_inbox_configuration WHERE id = 1",
      );
      if (prior.rowCount) refreshToken = decryptRefreshToken(prior.rows[0].refresh_token_encrypted, gmailConfig);
    }
    if (!refreshToken) {
      throw new HttpError(400, "Google did not issue a refresh token. Reconnect and approve offline Gmail access.", "GMAIL_REFRESH_TOKEN_MISSING");
    }
    if (typeof token.access_token !== "string" || !token.access_token) {
      throw new HttpError(502, "Google authorization did not return an access token.", "GMAIL_ACCESS_TOKEN_MISSING");
    }
    const profile = await gmailApiRequest(fetchImpl, token.access_token, `${GMAIL_API}/profile`);
    const mailboxEmail = String(profile.emailAddress || "").trim().toLowerCase();
    if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(mailboxEmail) || !profile.historyId) {
      throw new HttpError(502, "Gmail returned an invalid mailbox profile.", "GMAIL_PROFILE_INVALID");
    }
    await database.query(
      `INSERT INTO gmail_inbox_configuration (
         id, mailbox_email, refresh_token_encrypted, granted_scopes, history_id,
         status, last_error_code, last_verified_at, updated_by
       ) VALUES (1,$1,$2,$3,NULL,'connected',NULL,NOW(),$4)
       ON CONFLICT (id) DO UPDATE SET
         mailbox_email = EXCLUDED.mailbox_email,
         refresh_token_encrypted = EXCLUDED.refresh_token_encrypted,
         granted_scopes = EXCLUDED.granted_scopes,
         history_id = EXCLUDED.history_id,
         status = 'connected',
         last_error_code = NULL,
         last_verified_at = NOW(),
         updated_by = EXCLUDED.updated_by,
         updated_at = NOW()`,
      [
        mailboxEmail,
        encryptRefreshToken(refreshToken, gmailConfig),
        scopes,
        consumed.rows[0].created_by,
      ],
    );
    return { frontend_origin: frontendOrigin, mailbox: mailboxEmail };
  } catch (error) {
    error.frontendOrigin = frontendOrigin;
    throw error;
  }
}

export async function disconnectGmailInbox({ database = pool } = {}) {
  const schema = await gmailSchemaStatus(database);
  if (!schema.schemaReady) {
    throw new HttpError(503, "Gmail disconnect is unavailable until migration 033 is applied.", "DATABASE_SCHEMA_NOT_READY");
  }
  await database.query("DELETE FROM gmail_inbox_configuration WHERE id = 1");
  return { disconnected: true };
}

async function connectedCredential(database, gmailConfig) {
  const result = await database.query(
    `SELECT mailbox_email, refresh_token_encrypted, history_id, sync_mode,
            sync_page_token, sync_page_loaded, sync_target_history_id, pending_message_ids
     FROM gmail_inbox_configuration
     WHERE id = 1 AND status IN ('connected', 'error')`,
  );
  if (!result.rowCount) throw new HttpError(503, "Connect a Gmail inbox before syncing messages.", "GMAIL_INBOX_NOT_CONNECTED");
  return {
    ...result.rows[0],
    refreshToken: decryptRefreshToken(result.rows[0].refresh_token_encrypted, gmailConfig),
  };
}

async function getAccessToken(gmailConfig, refreshToken, fetchImpl) {
  const body = await tokenRequest(fetchImpl, {
    client_id: gmailConfig.clientId,
    client_secret: gmailConfig.clientSecret,
    refresh_token: refreshToken,
    grant_type: "refresh_token",
  });
  if (typeof body.access_token !== "string" || !body.access_token) {
    throw new HttpError(503, "Gmail authorization did not return an access token. Reconnect the mailbox.", "GMAIL_AUTHORIZATION_FAILED");
  }
  return body.access_token;
}

function buildInboundPayload(parsed) {
  const conversationId = stableConversationId("email", parsed.fromEmail);
  const messageExternalId = `gmail:${createHash("sha256").update(parsed.id).digest("hex")}`;
  const subject = parsed.subject || "Email message";
  return {
    conversationId,
    payload: {
      schema_version: 1,
      channel: "email",
      customer: { name: parsed.fromName || null, phone: null, email: parsed.fromEmail },
      identity: { channel: "email", external_id: parsed.fromEmail },
      enquiry: { category: "general", summary: parsed.text.slice(0, 2000), subject, requirements: {} },
      messages: [{
        id: messageExternalId,
        role: "customer",
        sender_name: parsed.fromName || parsed.fromEmail,
        content: parsed.text,
        metadata: {
          email: {
            source: "gmail_api",
            from_email: parsed.fromEmail,
            from_name: parsed.fromName,
            recipient: parsed.toEmail,
            subject,
            gmail_message_id: parsed.id,
            gmail_thread_id: parsed.threadId,
            unread: parsed.unread,
          },
          ...(parsed.attachments.length ? { attachments: parsed.attachments } : {}),
        },
        channel: "email",
        occurred_at: parsed.occurredAt,
      }],
    },
  };
}

async function importMessage({
  messageId,
  accessToken,
  credential,
  gmailConfig,
  fetchImpl,
  claimUpdate,
  finishUpdate,
  syncConversationImpl,
}) {
  if (!messageId) return { imported: 0, duplicates: 0, ignored: 1 };
  const updateId = `gmail:${messageId}`;
  if (!await claimUpdate("email", updateId)) return { imported: 0, duplicates: 1, ignored: 0 };
  try {
    const messageUrl = new URL(`${GMAIL_API}/messages/${encodeURIComponent(messageId)}`);
    messageUrl.searchParams.set("format", "full");
    const rawMessage = await gmailApiRequest(fetchImpl, accessToken, messageUrl);
    const parsed = parseGmailMessage(rawMessage);
    if (parsed.fromEmail === credential.mailbox_email.toLowerCase() || !parsed.text) {
      await finishUpdate("email", updateId);
      return { imported: 0, duplicates: 0, ignored: 1 };
    }
    const inbound = buildInboundPayload(parsed);
    await syncConversationImpl(inbound.conversationId, inbound.payload);
    await finishUpdate("email", updateId);
    return { imported: 1, duplicates: 0, ignored: 0 };
  } catch (error) {
    await finishUpdate("email", updateId, error);
    throw error;
  }
}

async function getHistoryPage({ fetchImpl, accessToken, historyId, pageToken }) {
  const messageIds = [];
  const url = new URL(`${GMAIL_API}/history`);
  url.searchParams.set("startHistoryId", historyId);
  url.searchParams.set("historyTypes", "messageAdded");
  url.searchParams.set("maxResults", "500");
  if (pageToken) url.searchParams.set("pageToken", pageToken);
  const result = await gmailApiRequest(fetchImpl, accessToken, url);
  for (const entry of result.history || []) {
    for (const added of entry.messagesAdded || []) {
      const message = added.message;
      if (message?.id && (!Array.isArray(message.labelIds) || message.labelIds.includes("INBOX"))) {
        messageIds.push(String(message.id));
      }
    }
  }
  return {
    messageIds: [...new Set(messageIds)],
    nextPageToken: result.nextPageToken || null,
    targetHistoryId: String(result.historyId || historyId),
  };
}

async function getInboxPage({ fetchImpl, accessToken, pageToken }) {
  const url = new URL(`${GMAIL_API}/messages`);
  url.searchParams.set("q", "in:inbox");
  url.searchParams.set("maxResults", "100");
  if (pageToken) url.searchParams.set("pageToken", pageToken);
  const page = await gmailApiRequest(fetchImpl, accessToken, url);
  return {
    messageIds: (page.messages || []).map((message) => String(message.id || "")).filter(Boolean),
    nextPageToken: page.nextPageToken || null,
  };
}

export async function syncGmailInbox({
  database = pool,
  fetchImpl = globalThis.fetch,
  gmailConfig = config.gmailInbox,
  claimUpdate = claimWebhookUpdate,
  finishUpdate = finishWebhookUpdate,
  syncConversationImpl = syncConversation,
  maxNewMessages = GMAIL_SYNC_BATCH_SIZE,
} = {}) {
  const status = await getGmailInboxStatus({ database, gmailConfig });
  if (!status.sync_available) {
    throw new HttpError(503, "Gmail inbox is not ready. Check OAuth connection and database migration status.", "GMAIL_INBOX_NOT_CONNECTED");
  }
  const credential = await connectedCredential(database, gmailConfig);
  try {
    const accessToken = await getAccessToken(gmailConfig, credential.refreshToken, fetchImpl);
    const profile = await gmailApiRequest(fetchImpl, accessToken, `${GMAIL_API}/profile`);
    const currentHistoryId = String(profile.historyId || credential.history_id || "");
    let mode = credential.sync_mode || (credential.history_id ? "history" : "full");
    let pageToken = credential.sync_page_token || null;
    let pageLoaded = Boolean(credential.sync_page_loaded);
    let targetHistoryId = credential.sync_target_history_id || "";
    let pendingMessageIds = Array.isArray(credential.pending_message_ids)
      ? credential.pending_message_ids.map(String)
      : [];
    let expiredHistory = false;
    if (!targetHistoryId) targetHistoryId = currentHistoryId;

    let imported = 0;
    let duplicates = 0;
    let ignored = 0;
    let pages = 0;
    while (pages < GMAIL_MAX_PAGES_PER_SYNC && imported < maxNewMessages) {
      if (!pendingMessageIds.length) {
        if (pageLoaded && !pageToken) break;
        let page;
        try {
          page = mode === "history"
            ? await getHistoryPage({
              fetchImpl,
              accessToken,
              historyId: credential.history_id,
              pageToken,
            })
            : await getInboxPage({ fetchImpl, accessToken, pageToken });
        } catch (error) {
          if (mode !== "history" || error.providerStatus !== 404) throw error;
          expiredHistory = true;
          mode = "full";
          pageToken = null;
          pageLoaded = false;
          targetHistoryId = currentHistoryId;
          pendingMessageIds = [];
          continue;
        }
        pages += 1;
        pendingMessageIds = page.messageIds;
        pageToken = page.nextPageToken;
        if (page.targetHistoryId) targetHistoryId = page.targetHistoryId;
        pageLoaded = true;
        if (!pendingMessageIds.length && !pageToken) break;
      }
      while (pendingMessageIds.length && imported < maxNewMessages) {
        const messageId = pendingMessageIds.shift();
        const result = await importMessage({
          messageId,
          accessToken,
          credential,
          gmailConfig,
          fetchImpl,
          claimUpdate,
          finishUpdate,
          syncConversationImpl,
        });
        imported += result.imported;
        duplicates += result.duplicates;
        ignored += result.ignored;
      }
      if (pendingMessageIds.length || imported >= maxNewMessages) break;
      if (pageLoaded && !pageToken) break;
    }
    const hasMore = pendingMessageIds.length > 0 || Boolean(pageToken) || !pageLoaded;
    const complete = !hasMore;
    await database.query(
      `UPDATE gmail_inbox_configuration
       SET history_id = CASE WHEN $1 THEN $2 ELSE history_id END,
           sync_mode = CASE WHEN $1 THEN NULL ELSE $3 END,
           sync_page_token = CASE WHEN $1 THEN NULL ELSE $4 END,
           sync_page_loaded = CASE WHEN $1 THEN FALSE ELSE $5 END,
           sync_target_history_id = CASE WHEN $1 THEN NULL ELSE $6 END,
           pending_message_ids = CASE WHEN $1 THEN '[]'::jsonb ELSE $7::jsonb END,
           status = 'connected',
           last_synced_at = NOW(),
           last_error_code = NULL,
           updated_at = NOW()
       WHERE id = 1`,
      [
         complete,
         targetHistoryId || currentHistoryId || credential.history_id,
         mode,
         pageToken,
         pageLoaded,
         targetHistoryId || currentHistoryId,
         JSON.stringify(pendingMessageIds),
      ],
    );
    return {
      imported,
      duplicates,
      ignored,
      has_more: hasMore,
      history_expired_recovered: expiredHistory,
      mailbox: credential.mailbox_email,
    };
  } catch (error) {
    await database.query(
      `UPDATE gmail_inbox_configuration
       SET status = 'error', last_error_code = $1, updated_at = NOW()
       WHERE id = 1`,
      [String(error.code || error.name || "GMAIL_SYNC_FAILED").slice(0, 100)],
    );
    throw error;
  }
}

export async function getGmailAttachment({ conversationId, messageId, index, database = pool, fetchImpl = globalThis.fetch, gmailConfig = config.gmailInbox } = {}) {
  if (!Number.isSafeInteger(index) || index < 0 || index > 9) {
    throw new HttpError(400, "A valid email attachment identifier is required.", "INVALID_ATTACHMENT_ID");
  }
  const result = await database.query(
    `SELECT message.metadata
     FROM chat_messages message
     JOIN conversations conversation ON conversation.id = message.conversation_id
     WHERE conversation.id = $1 AND message.id = $2 AND conversation.channel = 'email'`,
    [conversationId, messageId],
  );
  if (!result.rowCount) throw new HttpError(404, "Email attachment not found.", "GMAIL_ATTACHMENT_NOT_FOUND");
  const attachment = result.rows[0].metadata?.attachments?.[index];
  if (attachment?.type !== "gmail" || !attachment.gmail_message_id || !attachment.gmail_attachment_id) {
    throw new HttpError(404, "Email attachment not found.", "GMAIL_ATTACHMENT_NOT_FOUND");
  }
  const credential = await connectedCredential(database, gmailConfig);
  const accessToken = await getAccessToken(gmailConfig, credential.refreshToken, fetchImpl);
  const url = `${GMAIL_API}/messages/${encodeURIComponent(attachment.gmail_message_id)}/attachments/${encodeURIComponent(attachment.gmail_attachment_id)}`;
  const data = await gmailApiRequest(fetchImpl, accessToken, url);
  const bytes = Buffer.from(String(data.data || ""), "base64url");
  if (bytes.length > GMAIL_MAX_ATTACHMENT_BYTES) {
    throw new HttpError(413, "Email attachment exceeds the supported download size.", "GMAIL_ATTACHMENT_TOO_LARGE");
  }
  return {
    bytes,
    fileName: String(attachment.file_name || "email-attachment").replace(/[\r\n"\\/]/g, "_").slice(0, 180),
    mimeType: String(attachment.mime_type || "application/octet-stream").slice(0, 120),
  };
}

export async function retryGmailInboxSync({ database = pool, gmailConfig = config.gmailInbox } = {}) {
  const status = await getGmailInboxStatus({ database, gmailConfig });
  if (!status.sync_available) return null;
  return syncGmailInbox({ database, gmailConfig });
}
