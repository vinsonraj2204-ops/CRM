import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";
process.env.CRM_INTEGRATION_TOKEN ||= "unit-test-integration-secret-that-is-at-least-thirty-two-characters";
process.env.TELEGRAM_BOT_TOKEN = "123456789:unit-test-bot-token";
process.env.TELEGRAM_WEBHOOK_URL = "https://crm.unit.test/api/webhooks/telegram";
process.env.TELEGRAM_WEBHOOK_SECRET = "unit-test-webhook-secret-with-sufficient-length";

const {
  decryptTelegramSecret,
  encryptTelegramSecret,
  ensureTelegramWebhook,
  getTelegramConfiguration,
  maskTelegramChatId,
  registerTelegramWebhook,
  sendTelegramMedia,
  telegramBotCommands,
  telegramApiRequest,
  testTelegramBot,
  verifyTelegramWebhook,
} = await import("../src/services/telegramService.js");
const { pool } = await import("../src/db/pool.js");
const { stableConversationId } = await import("../src/services/conversationIdentity.js");

test("Telegram conversation IDs remain deterministic and channel-specific", () => {
  const first = stableConversationId("telegram", "12345");
  assert.match(first, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  assert.equal(stableConversationId("telegram", "12345"), first);
  assert.notEqual(stableConversationId("telegram", "12346"), first);
  assert.notEqual(stableConversationId("email", "12345"), first);
});

test("Telegram chat identifiers are masked for diagnostics", () => {
  assert.equal(maskTelegramChatId("123456789"), "*****6789");
  assert.equal(maskTelegramChatId("42"), "**");
  assert.equal(maskTelegramChatId(null), null);
});

test("Telegram secrets encrypt, decrypt, and reject tampering", () => {
  const key = Buffer.alloc(32, 7);
  const encrypted = encryptTelegramSecret("unit-test-secret", key);
  assert.equal(decryptTelegramSecret(encrypted, key), "unit-test-secret");

  const [version, iv, tag, ciphertext] = encrypted.split(".");
  const replacementTag = tag[0] === "A" ? `B${tag.slice(1)}` : `A${tag.slice(1)}`;
  assert.throws(
    () => decryptTelegramSecret([version, iv, replacementTag, ciphertext].join("."), key),
    (error) => error.code === "TELEGRAM_CREDENTIALS_UNAVAILABLE",
  );
});

test("Telegram media upload uses the correct multipart field without a live API call", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url: String(url), options });
    return new Response(JSON.stringify({
      ok: true,
      result: { photo: [{ file_id: "unit-photo-id" }] },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const result = await sendTelegramMedia(
      "unit-test-token",
      "12345",
      Buffer.from("image-data"),
      { fileName: "photo.jpg", mimeType: "image/jpeg", caption: "Test caption" },
    );
    assert.equal(result.file_id, "unit-photo-id");
    assert.equal(new URL(requests[0].url).pathname.endsWith("/sendPhoto"), true);
    assert.ok(requests[0].options.body instanceof FormData);
    assert.equal(requests[0].options.body.get("chat_id"), "12345");
    assert.equal(requests[0].options.body.get("caption"), "Test caption");
    assert.equal(requests[0].options.body.get("photo").name, "photo.jpg");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Telegram invalid-token responses show the provider status without exposing the token", async () => {
  const originalFetch = globalThis.fetch;
  const token = "123456789:unit-test-invalid-token";
  globalThis.fetch = async () => new Response(JSON.stringify({
    ok: false,
    description: "Not Found",
  }), { status: 404, headers: { "Content-Type": "application/json" } });
  try {
    await assert.rejects(
      telegramApiRequest(token, "getMe"),
      (error) => error.status === 422
        && error.code === "TELEGRAM_TOKEN_INVALID"
        && !error.message.includes(token),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Telegram connection test verifies getMe without conflating webhook status", async () => {
  const originalFetch = globalThis.fetch;
  const originalQuery = pool.query;
  const calls = [];
  pool.query = async () => ({ rowCount: 0, rows: [] });
  globalThis.fetch = async (url) => {
    const method = new URL(String(url)).pathname.split("/").at(-1);
    calls.push(method);
    return new Response(JSON.stringify({
      ok: true,
      result: { id: 42, first_name: "Unit Bot", username: "unit_bot" },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const result = await testTelegramBot();
    assert.equal(result.status, "connected");
    assert.equal(result.bot_id, "42");
    assert.equal(result.bot_username, "unit_bot");
    assert.equal(result.bot_name, "Unit Bot");
    assert.doesNotThrow(() => new Date(result.last_verified_at).toISOString());
    assert.deepEqual(calls, ["getMe"]);
  } finally {
    globalThis.fetch = originalFetch;
    pool.query = originalQuery;
  }
});

test("Telegram configuration reports the latest persisted incoming customer message", async () => {
  const originalQuery = pool.query;
  const lastIncomingAt = new Date("2026-12-17T10:00:00.000Z");
  pool.query = async (statement) => statement.includes("MAX(cm.occurred_at)")
    ? { rowCount: 1, rows: [{ last_incoming_message_at: lastIncomingAt }] }
    : { rowCount: 0, rows: [] };
  try {
    const result = await getTelegramConfiguration();
    assert.equal(result.last_incoming_message_at, lastIncomingAt);
  } finally {
    pool.query = originalQuery;
  }
});

test("Telegram webhook registration sets the configured endpoint and verifies Telegram's response", async () => {
  const originalFetch = globalThis.fetch;
  const originalQuery = pool.query;
  const requests = [];
  pool.query = async () => ({ rowCount: 0, rows: [] });
  globalThis.fetch = async (url, options) => {
    const method = new URL(String(url)).pathname.split("/").at(-1);
    const body = JSON.parse(options.body);
    requests.push({ method, body });
    const result = ["setWebhook", "setMyCommands"].includes(method)
      ? true
      : { url: "https://crm.unit.test/api/webhooks/telegram", pending_update_count: 2 };
    return new Response(JSON.stringify({ ok: true, result }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  try {
    const result = await registerTelegramWebhook();
    assert.equal(result.registered, true);
    assert.equal(result.pending_update_count, 2);
    assert.deepEqual(requests.map(({ method }) => method), ["setWebhook", "setMyCommands", "getWebhookInfo"]);
    assert.equal(requests[0].body.url, "https://crm.unit.test/api/webhooks/telegram");
    assert.deepEqual(requests[0].body.allowed_updates, ["message", "callback_query"]);
    assert.notEqual(requests[0].body.secret_token, undefined);
    assert.deepEqual(requests[1].body.commands, telegramBotCommands);
    assert.deepEqual(telegramBotCommands.map(({ command }) => command), [
      "start",
      "booking",
      "link",
      "unlink",
      "employee",
      "myconversations",
      "takeover",
      "returnai",
      "mytasks",
      "leads",
      "followups",
      "visits",
      "myprofile",
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    pool.query = originalQuery;
  }
});

test("Telegram webhook recovery changes the URL without dropping pending updates", async () => {
  const originalFetch = globalThis.fetch;
  const originalQuery = pool.query;
  const requests = [];
  let registeredUrl = "https://old.ngrok-free.dev/api/webhooks/telegram";
  pool.query = async () => ({ rowCount: 0, rows: [] });
  globalThis.fetch = async (url, options) => {
    const method = new URL(String(url)).pathname.split("/").at(-1);
    const body = JSON.parse(options.body);
    requests.push({ method, body });
    if (method === "setWebhook") registeredUrl = body.url;
    return new Response(JSON.stringify({
      ok: true,
      result: method === "getWebhookInfo"
        ? { url: registeredUrl, pending_update_count: 5 }
        : true,
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const result = await ensureTelegramWebhook("https://new.ngrok-free.dev/api/webhooks/telegram");
    assert.deepEqual(result, {
      registered: true,
      changed: true,
      url: "https://new.ngrok-free.dev/api/webhooks/telegram",
      pending_update_count: 5,
      last_error: null,
    });
    assert.deepEqual(requests.map(({ method }) => method), [
      "getWebhookInfo",
      "setWebhook",
      "getWebhookInfo",
      "setMyCommands",
    ]);
    assert.deepEqual(requests[3].body.commands, telegramBotCommands);
    assert.equal(requests[1].body.drop_pending_updates, false);
  } finally {
    globalThis.fetch = originalFetch;
    pool.query = originalQuery;
  }
});

test("Telegram webhook recovery verifies an unchanged URL without re-registering", async () => {
  const originalFetch = globalThis.fetch;
  const originalQuery = pool.query;
  const requests = [];
  pool.query = async () => ({ rowCount: 0, rows: [] });
  globalThis.fetch = async (url) => {
    const method = new URL(String(url)).pathname.split("/").at(-1);
    requests.push(method);
    return new Response(JSON.stringify({
      ok: true,
      result: method === "setMyCommands"
        ? true
        : {
            url: "https://crm.unit.test/api/webhooks/telegram",
            pending_update_count: 3,
          },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const result = await ensureTelegramWebhook("https://crm.unit.test/api/webhooks/telegram");
    assert.equal(result.changed, false);
    assert.equal(result.pending_update_count, 3);
    assert.deepEqual(requests, ["getWebhookInfo", "setMyCommands"]);
  } finally {
    globalThis.fetch = originalFetch;
    pool.query = originalQuery;
  }
});

test("Telegram webhook verification rejects a URL mismatch", async () => {
  const originalFetch = globalThis.fetch;
  const originalQuery = pool.query;
  pool.query = async () => ({ rowCount: 0, rows: [] });
  globalThis.fetch = async () => new Response(JSON.stringify({
    ok: true,
    result: { url: "https://wrong.unit.test/webhook", pending_update_count: 0 },
  }), { status: 200, headers: { "Content-Type": "application/json" } });
  try {
    await assert.rejects(
      verifyTelegramWebhook(),
      (error) => error.status === 409 && error.code === "TELEGRAM_WEBHOOK_VERIFICATION_FAILED",
    );
  } finally {
    globalThis.fetch = originalFetch;
    pool.query = originalQuery;
  }
});
