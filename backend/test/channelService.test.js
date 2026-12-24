import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";
process.env.TELEGRAM_BOT_TOKEN = "123456789:unit-test-bot-token";

const { pool } = await import("../src/db/pool.js");
const { stableConversationId } = await import("../src/services/conversationIdentity.js");
const { claimWebhookUpdate, sendChannelMessage } = await import("../src/services/channelService.js");

test("Telegram replies resolve the mapped chat and send the real message body", async () => {
  const originalQuery = pool.query;
  const originalFetch = globalThis.fetch;
  const queries = [];
  const requests = [];
  const chatId = "123456";
  const conversationId = stableConversationId("telegram", chatId);
  pool.query = async (statement, values = []) => {
    queries.push({ statement, values });
    if (statement.includes("SELECT delivery_status")) {
      return { rowCount: 1, rows: [{ delivery_status: "queued", channel: "telegram" }] };
    }
    if (statement.includes("SELECT c.channel, c.subject")) {
      assert.equal(statement.includes("c.email_address"), false);
      return { rowCount: 1, rows: [{ channel: "telegram", lead_id: "lead-id" }] };
    }
    if (statement.includes("SELECT external_id FROM lead_identities")) {
      return { rowCount: 1, rows: [{ external_id: chatId }] };
    }
    if (statement.includes("token_encrypted, webhook_secret_encrypted")) {
      return { rowCount: 0, rows: [] };
    }
    return { rowCount: 1, rows: [] };
  };
  globalThis.fetch = async (url, options) => {
    requests.push({ url: String(url), body: JSON.parse(options.body) });
    return new Response(JSON.stringify({
      ok: true,
      result: { message_id: 77, chat: { id: Number(chatId) }, text: requests[0].body.text },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };

  try {
    await sendChannelMessage(conversationId, "901", "Your requested property is available.");

    const telegramRequest = requests.find(({ url }) => url.endsWith("/sendMessage"));
    assert.ok(telegramRequest);
    assert.equal(telegramRequest.body.chat_id, chatId);
    assert.equal(telegramRequest.body.text, "Your requested property is available.");
    assert.ok(queries.some(({ statement }) => statement.includes("delivery_status = 'sent'")));
  } finally {
    pool.query = originalQuery;
    globalThis.fetch = originalFetch;
  }
});

test("simultaneous customer replies use their own Telegram chat identities", async () => {
  const originalQuery = pool.query;
  const originalFetch = globalThis.fetch;
  const requests = [];
  const chatsByLead = { "lead-one": "111111", "lead-two": "222222" };
  const conversationsById = new Map(
    Object.entries(chatsByLead).map(([leadId, chatId]) => [
      stableConversationId("telegram", chatId),
      leadId,
    ]),
  );
  pool.query = async (statement, values = []) => {
    if (statement.includes("SELECT delivery_status")) {
      return { rowCount: 1, rows: [{ delivery_status: "queued", channel: "telegram" }] };
    }
    if (statement.includes("SELECT c.channel, c.subject")) {
      return {
        rowCount: 1,
        rows: [{ channel: "telegram", lead_id: conversationsById.get(values[0]) }],
      };
    }
    if (statement.includes("SELECT external_id FROM lead_identities")) {
      return { rowCount: 1, rows: [{ external_id: chatsByLead[values[0]] }] };
    }
    if (statement.includes("token_encrypted, webhook_secret_encrypted")) {
      return { rowCount: 0, rows: [] };
    }
    return { rowCount: 1, rows: [] };
  };
  globalThis.fetch = async (url, options) => {
    requests.push({ url: String(url), body: JSON.parse(options.body) });
    return new Response(JSON.stringify({
      ok: true,
      result: { message_id: requests.length },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };

  try {
    await Promise.all([
      sendChannelMessage(stableConversationId("telegram", "111111"), "901", "Reply one."),
      sendChannelMessage(stableConversationId("telegram", "222222"), "902", "Reply two."),
    ]);

    const sentMessages = requests
      .filter(({ url }) => url.endsWith("/sendMessage"))
      .map(({ body }) => [body.text, body.chat_id]);
    assert.deepEqual(sentMessages.sort(), [
      ["Reply one.", "111111"],
      ["Reply two.", "222222"],
    ]);
  } finally {
    pool.query = originalQuery;
    globalThis.fetch = originalFetch;
  }
});

test("Telegram webhook update claims distinguish first delivery from duplicates", async () => {
  const originalQuery = pool.query;
  const results = [{ rowCount: 1 }, { rowCount: 0 }];
  pool.query = async () => results.shift();
  try {
    assert.equal(await claimWebhookUpdate("telegram", "update-42"), true);
    assert.equal(await claimWebhookUpdate("telegram", "update-42"), false);
  } finally {
    pool.query = originalQuery;
  }
});

test("Telegram send errors are surfaced instead of reporting successful delivery", async () => {
  const originalQuery = pool.query;
  const originalFetch = globalThis.fetch;
  const chatId = "123456";
  const conversationId = stableConversationId("telegram", chatId);
  pool.query = async (statement) => {
    if (statement.includes("SELECT delivery_status")) {
      return { rowCount: 1, rows: [{ delivery_status: "queued", channel: "telegram" }] };
    }
    if (statement.includes("SELECT c.channel, c.subject")) {
      return { rowCount: 1, rows: [{ channel: "telegram", lead_id: "lead-id" }] };
    }
    if (statement.includes("SELECT external_id FROM lead_identities")) {
      return { rowCount: 1, rows: [{ external_id: chatId }] };
    }
    if (statement.includes("token_encrypted, webhook_secret_encrypted")) {
      return { rowCount: 0, rows: [] };
    }
    return { rowCount: 1, rows: [] };
  };
  globalThis.fetch = async () => new Response(JSON.stringify({
    ok: false,
    description: "chat not found",
  }), { status: 400, headers: { "Content-Type": "application/json" } });

  try {
    await assert.rejects(
      sendChannelMessage(conversationId, "901", "Message that cannot be delivered"),
      (error) => error.code === "TELEGRAM_SENDMESSAGE_FAILED"
        && error.message.includes("HTTP 400: chat not found"),
    );
  } finally {
    pool.query = originalQuery;
    globalThis.fetch = originalFetch;
  }
});
