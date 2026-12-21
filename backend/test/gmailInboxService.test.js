import test from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, randomBytes } from "node:crypto";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";

const {
  completeGmailAuthorization,
  createGmailAuthorization,
  getGmailInboxStatus,
  parseGmailMessage,
  syncGmailInbox,
} = await import("../src/services/gmailInboxService.js");
const { stableConversationId } = await import("../src/services/conversationIdentity.js");

const encryptionKey = Buffer.alloc(32, 7);
const gmailConfig = {
  clientId: "test-client-id",
  clientSecret: "test-client-secret",
  redirectUri: "http://localhost:4000/api/integrations/gmail/oauth/callback",
  encryptionKey: encryptionKey.toString("hex"),
  oauthConfigured: true,
  missingSettings: [],
};
const gmailScope = "https://www.googleapis.com/auth/gmail.readonly";

function encryptedToken(token) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey, iv);
  const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ciphertext.toString("base64url")].join(".");
}

function readyDatabase({
  historyId = null,
  syncMode = null,
  pageToken = null,
  targetHistoryId = null,
  pendingMessageIds = [],
  status = "connected",
} = {}) {
  const updates = [];
  const states = [];
  const database = {
    updates,
    states,
    async query(statement, values = []) {
      if (statement.includes("information_schema.columns")) {
        return { rowCount: 1, rows: [{ total: 2 }] };
      }
      if (statement.includes("to_regclass('public.gmail_inbox_configuration')")) {
        return { rowCount: 1, rows: [{ configuration: "gmail_inbox_configuration", oauth_states: "gmail_oauth_states" }] };
      }
      if (statement.includes("to_regclass('public.schema_migrations')")) {
        return { rowCount: 1, rows: [{ relation: "schema_migrations" }] };
      }
      if (statement.includes("FROM public.schema_migrations")) {
        return {
          rowCount: 2,
          rows: [
            { version: "032_email_and_task_workflows" },
            { version: "033_gmail_inbox_oauth" },
          ],
        };
      }
      if (statement.includes("FROM gmail_inbox_configuration")) {
        return {
          rowCount: 1,
          rows: [{
            mailbox_email: "agent@example.test",
            refresh_token_encrypted: encryptedToken("test-refresh-token"),
            history_id: historyId,
            sync_mode: syncMode,
            sync_page_token: pageToken,
            sync_target_history_id: targetHistoryId,
            pending_message_ids: pendingMessageIds,
            status,
            last_synced_at: null,
            last_error_code: null,
            granted_scopes: [gmailScope],
          }],
        };
      }
      if (statement.includes("UPDATE gmail_inbox_configuration")) {
        updates.push({ statement, values });
        return { rowCount: 1, rows: [] };
      }
      if (statement.includes("DELETE FROM gmail_oauth_states")) return { rowCount: 1, rows: [] };
      if (statement.includes("INSERT INTO gmail_oauth_states")) {
        states.push({ statement, values });
        return { rowCount: 1, rows: [] };
      }
      if (statement.includes("UPDATE gmail_oauth_states")) {
        states.push({ statement, values });
        return { rowCount: 1, rows: [{ created_by: "admin-id", frontend_origin: "http://localhost:5173" }] };
      }
      if (statement.includes("INSERT INTO gmail_inbox_configuration")) {
        updates.push({ statement, values });
        return { rowCount: 1, rows: [] };
      }
      throw new Error(`Unexpected database query: ${statement}`);
    },
  };
  return database;
}

function profileResponse(historyId = "905") {
  return new Response(JSON.stringify({
    emailAddress: "agent@example.test",
    historyId,
  }), { status: 200 });
}

function incomingGmailMessage(id = "gmail-message-2") {
  return {
    id,
    threadId: "gmail-thread-2",
    internalDate: "1797609600000",
    labelIds: ["INBOX", "UNREAD"],
    payload: {
      mimeType: "text/plain",
      headers: [
        { name: "From", value: "Customer One <customer@example.test>" },
        { name: "To", value: "Haven <agent@example.test>" },
        { name: "Subject", value: "Viewing request" },
      ],
      body: { data: Buffer.from("Can I view the property this week?").toString("base64url") },
      parts: [{
        filename: "floor-plan.pdf",
        mimeType: "application/pdf",
        body: { attachmentId: "attachment-1", size: 15 },
      }],
    },
  };
}

test("Gmail MIME parser extracts incoming identity, body, unread state, and attachment metadata", () => {
  const parsed = parseGmailMessage(incomingGmailMessage("gmail-message-1"));

  assert.equal(parsed.id, "gmail-message-1");
  assert.equal(parsed.threadId, "gmail-thread-2");
  assert.equal(parsed.fromEmail, "customer@example.test");
  assert.equal(parsed.fromName, "Customer One");
  assert.equal(parsed.toEmail, "agent@example.test");
  assert.equal(parsed.subject, "Viewing request");
  assert.equal(parsed.text, "Can I view the property this week?");
  assert.equal(parsed.unread, true);
  assert.equal(parsed.attachments[0].gmail_attachment_id, "attachment-1");
});

test("Gmail OAuth start creates short-lived state and requests only read-only mailbox access", async () => {
  const database = readyDatabase();
  const result = await createGmailAuthorization({
    userId: "admin-id",
    origin: "http://localhost:5173",
    database,
    gmailConfig,
  });
  const authorizationUrl = new URL(result.authorization_url);

  assert.equal(authorizationUrl.origin, "https://accounts.google.com");
  assert.equal(authorizationUrl.searchParams.get("client_id"), gmailConfig.clientId);
  assert.equal(authorizationUrl.searchParams.get("redirect_uri"), gmailConfig.redirectUri);
  assert.equal(authorizationUrl.searchParams.get("access_type"), "offline");
  assert.equal(authorizationUrl.searchParams.get("scope"), `openid email ${gmailScope}`);
  assert.equal(authorizationUrl.searchParams.get("prompt"), "consent");
  assert.equal(database.states.length, 1);
  assert.equal(database.states[0].values[1], "admin-id");
  assert.equal(database.states[0].values[2], "http://localhost:5173");
  assert.notEqual(database.states[0].values[0], authorizationUrl.searchParams.get("state"));
});

test("Gmail OAuth callback verifies granted scope and stores only an encrypted refresh token", async () => {
  const database = readyDatabase();
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url: String(url), options });
    if (String(url) === "https://oauth2.googleapis.com/token") {
      return new Response(JSON.stringify({
        access_token: "mock-access-token",
        refresh_token: "sensitive-refresh-token",
        scope: `openid email ${gmailScope}`,
      }), { status: 200 });
    }
    return profileResponse("900");
  };

  const result = await completeGmailAuthorization({
    code: "authorization-code",
    state: "random-oauth-state-with-sufficient-length",
    database,
    fetchImpl,
    gmailConfig,
  });

  assert.equal(result.mailbox, "agent@example.test");
  assert.equal(result.frontend_origin, "http://localhost:5173");
  assert.equal(database.states.length, 1);
  const save = database.updates.find(({ statement }) => statement.includes("INSERT INTO gmail_inbox_configuration"));
  assert.ok(save);
  assert.notEqual(save.values[1], "sensitive-refresh-token");
  assert.match(save.values[1], /^v1\./);
  assert.equal(save.values[3], "admin-id");
  assert.equal(requests.filter(({ url }) => url === "https://oauth2.googleapis.com/token").length, 1);
});

test("Gmail OAuth callback rejects replayed or expired authorization state", async () => {
  const database = readyDatabase();
  database.query = async (statement) => {
    if (statement.includes("UPDATE gmail_oauth_states")) return { rowCount: 0, rows: [] };
    throw new Error(`Unexpected database query: ${statement}`);
  };
  await assert.rejects(
    completeGmailAuthorization({
      code: "authorization-code",
      state: "random-oauth-state-with-sufficient-length",
      database,
      gmailConfig,
      fetchImpl: async () => assert.fail("Invalid state must not contact Google."),
    }),
    (error) => error.code === "GMAIL_OAUTH_STATE_INVALID",
  );
});

test("Gmail OAuth refuses connection when Google did not grant gmail.readonly", async () => {
  const database = readyDatabase();
  await assert.rejects(
    completeGmailAuthorization({
      code: "authorization-code",
      state: "random-oauth-state-with-sufficient-length",
      database,
      gmailConfig,
      fetchImpl: async (url) => new Response(JSON.stringify({
        access_token: "mock-access-token",
        refresh_token: "sensitive-refresh-token",
        scope: "openid email",
      }), { status: 200 }),
    }),
    (error) => error.code === "GMAIL_READ_SCOPE_MISSING",
  );
  assert.equal(database.updates.some(({ statement }) => statement.includes("INSERT INTO gmail_inbox_configuration")), false);
});

test("Gmail status stays disconnected when its encryption configuration is unavailable", async () => {
  const status = await getGmailInboxStatus({
    database: readyDatabase(),
    gmailConfig: { ...gmailConfig, oauthConfigured: false, missingSettings: ["GMAIL_CLIENT_SECRET"] },
  });
  assert.equal(status.connection_status, "disconnected");
  assert.equal(status.connected, false);
  assert.equal(status.sync_available, false);
});

test("Gmail sync imports real incoming messages into the sender's existing email conversation without sending replies", async () => {
  const database = readyDatabase();
  const persisted = [];
  const updates = [];
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url: String(url), method: options.method || "GET", headers: options.headers || {} });
    if (String(url) === "https://oauth2.googleapis.com/token") {
      return new Response(JSON.stringify({ access_token: "mock-access-token" }), { status: 200 });
    }
    if (String(url).endsWith("/profile")) return profileResponse();
    if (String(url).includes("/messages?")) {
      return new Response(JSON.stringify({ messages: [{ id: "gmail-message-2" }] }), { status: 200 });
    }
    return new Response(JSON.stringify(incomingGmailMessage()), { status: 200 });
  };

  const result = await syncGmailInbox({
    database,
    fetchImpl,
    gmailConfig,
    claimUpdate: async (channel, id) => {
      updates.push({ event: "claim", channel, id });
      return true;
    },
    finishUpdate: async (channel, id, error) => {
      updates.push({ event: error ? "failed" : "processed", channel, id });
    },
    syncConversationImpl: async (conversationId, payload) => {
      persisted.push({ conversationId, payload });
    },
  });

  assert.equal(result.imported, 1);
  assert.equal(result.duplicates, 0);
  assert.equal(result.mailbox, "agent@example.test");
  assert.equal(persisted[0].conversationId, stableConversationId("email", "customer@example.test"));
  assert.equal(persisted[0].payload.channel, "email");
  assert.equal(persisted[0].payload.messages[0].content, "Can I view the property this week?");
  assert.equal(persisted[0].payload.messages[0].metadata.email.source, "gmail_api");
  assert.equal(persisted[0].payload.messages[0].metadata.email.recipient, "agent@example.test");
  assert.equal(persisted[0].payload.messages[0].metadata.email.gmail_thread_id, "gmail-thread-2");
  assert.equal(persisted[0].payload.messages[0].metadata.attachments[0].gmail_attachment_id, "attachment-1");
  assert.deepEqual(updates.map(({ event }) => event), ["claim", "processed"]);
  assert.equal(requests.filter(({ method }) => method === "POST").length, 1);
  assert.ok(requests.filter(({ url }) => url.includes("gmail.googleapis.com")).every(({ method }) => method === "GET"));
  assert.equal(database.updates.filter(({ statement }) => statement.includes("UPDATE gmail_inbox_configuration")).length, 1);
});

test("Gmail history sync imports only newly added messages and advances its cursor", async () => {
  const database = readyDatabase({ historyId: "900", syncMode: "history" });
  const persisted = [];
  const fetchImpl = async (url) => {
    if (String(url) === "https://oauth2.googleapis.com/token") {
      return new Response(JSON.stringify({ access_token: "mock-access-token" }), { status: 200 });
    }
    if (String(url).endsWith("/profile")) return profileResponse("905");
    if (String(url).includes("/history?")) {
      return new Response(JSON.stringify({
        historyId: "905",
        history: [{ messagesAdded: [{ message: { id: "new-message", labelIds: ["INBOX"] } }] }],
      }), { status: 200 });
    }
    return new Response(JSON.stringify(incomingGmailMessage("new-message")), { status: 200 });
  };

  const result = await syncGmailInbox({
    database,
    fetchImpl,
    gmailConfig,
    claimUpdate: async () => true,
    finishUpdate: async () => {},
    syncConversationImpl: async (conversationId, payload) => persisted.push({ conversationId, payload }),
  });

  assert.equal(result.imported, 1);
  assert.equal(persisted.length, 1);
  assert.deepEqual(database.updates.at(-1).values.slice(0, 2), [true, "905"]);
});

test("Gmail sync recovers from expired history with a full inbox resynchronization", async () => {
  const database = readyDatabase({ historyId: "expired-history" });
  let listedInbox = false;
  const result = await syncGmailInbox({
    database,
    gmailConfig,
    fetchImpl: async (url) => {
      if (String(url) === "https://oauth2.googleapis.com/token") {
        return new Response(JSON.stringify({ access_token: "mock-access-token" }), { status: 200 });
      }
      if (String(url).endsWith("/profile")) return profileResponse("950");
      if (String(url).includes("/history?")) return new Response(JSON.stringify({ error: "history expired" }), { status: 404 });
      if (String(url).includes("/messages?")) {
        listedInbox = true;
        return new Response(JSON.stringify({ messages: [] }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    },
    claimUpdate: async () => false,
    finishUpdate: async () => {},
    syncConversationImpl: async () => assert.fail("The inbox is empty."),
  });

  assert.equal(listedInbox, true);
  assert.equal(result.history_expired_recovered, true);
  assert.equal(result.imported, 0);
});

test("Gmail sync does not contact Google before the required migrations are present", async () => {
  let providerRequests = 0;
  const database = {
    async query(statement) {
      if (statement.includes("information_schema.columns")) return { rowCount: 1, rows: [{ total: 0 }] };
      if (statement.includes("to_regclass('public.gmail_inbox_configuration')")) return { rowCount: 1, rows: [{ configuration: null, oauth_states: null }] };
      if (statement.includes("to_regclass('public.schema_migrations')")) return { rowCount: 1, rows: [{ relation: "schema_migrations" }] };
      if (statement.includes("FROM public.schema_migrations")) return { rowCount: 0, rows: [] };
      throw new Error(`Unexpected database query: ${statement}`);
    },
  };
  await assert.rejects(
    syncGmailInbox({
      database,
      gmailConfig,
      fetchImpl: async () => {
        providerRequests += 1;
        throw new Error("Google must not be contacted.");
      },
    }),
    (error) => error.code === "GMAIL_INBOX_NOT_CONNECTED",
  );
  assert.equal(providerRequests, 0);
});
