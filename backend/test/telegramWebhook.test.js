import test from "node:test";
import assert from "node:assert/strict";
import request from "supertest";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";
process.env.CRM_INTEGRATION_TOKEN ||= "unit-test-integration-secret-that-is-at-least-thirty-two-characters";
process.env.TELEGRAM_BOT_TOKEN = "123456789:unit-test-bot-token";
process.env.TELEGRAM_WEBHOOK_SECRET = "unit-test-webhook-secret-with-sufficient-length";

const { app } = await import("../src/app.js");
const {
  buildTelegramFallbackRequirements,
  isTelegramEmployeeLinkCodeCommand,
  getTelegramCommandReply,
  migrateLegacyTelegramState,
  parseTelegramCommand,
  shouldProcessTelegramWithAi,
  shouldInterruptTelegramBookingLookup,
  shouldShowTelegramTypingIndicator,
  sendPersistedTelegramCommandReply,
} = await import("../src/controllers/communicationController.js");
const { pool } = await import("../src/db/pool.js");

const telegramUpdate = {
  update_id: 42001,
  message: {
    message_id: 17,
    chat: { id: 123456 },
    from: { first_name: "Customer" },
    text: "Is the property available?",
  },
};

test("Telegram exception fallback preserves the active conversation state", () => {
  const storedState = {
    pendingAction: "ask_phone",
    bookingDraft: { stage: "confirm_booking", propertyId: "property-id" },
  };
  assert.deepEqual(
    buildTelegramFallbackRequirements({ customer: { name: "Ravi" }, telegram_search_state: { pendingAction: "old" } }, storedState),
    { customer: { name: "Ravi" }, telegram_search_state: storedState },
  );
  assert.deepEqual(buildTelegramFallbackRequirements({}, null), {});
});

test("legacy Telegram state migration tolerates a missing booking draft and clears profile-derived names", () => {
  const noDraft = migrateLegacyTelegramState({ pendingAction: "verify_phone_last4" });
  assert.equal(noDraft.pendingAction, "ask_name");
  assert.equal(noDraft.customerVerificationVersion, 3);
  assert.equal(noDraft.customerName, null);

  const legacyProfileName = migrateLegacyTelegramState({
    telegramDisplayName: "Demo Profile",
    bookingDraft: { customerName: "Demo Profile" },
  });
  assert.equal(legacyProfileName.bookingDraft.customerName, null);
  assert.equal("telegramDisplayName" in legacyProfileName, false);

  const cachedSession = migrateLegacyTelegramState({
    customerVerificationVersion: 1,
    pendingAction: null,
    customerName: "Cached Customer",
    verifiedLeadId: "private-lead-id",
    verifiedUntil: new Date(Date.now() + 60_000).toISOString(),
    bookingLookup: { candidates: [{ customerName: "Cached Customer" }] },
  });
  assert.equal(cachedSession.verifiedLeadId, null);
  assert.equal(cachedSession.verifiedUntil, null);
  assert.equal(cachedSession.customerName, null);
  assert.equal(cachedSession.bookingLookup, null);
  assert.equal(cachedSession.customerVerificationVersion, 3);

  const suffixVerifiedSession = migrateLegacyTelegramState({
    customerVerificationVersion: 2,
    pendingAction: "booking_lookup_select_booking",
    verifiedLeadId: "private-lead-id",
    verifiedUntil: new Date(Date.now() + 60_000).toISOString(),
    bookingLookup: { selectedLeadId: "private-lead-id", bookingOptions: [{ propertyName: "Private property" }] },
  });
  assert.equal(suffixVerifiedSession.pendingAction, "ask_name");
  assert.equal(suffixVerifiedSession.bookingLookup, null);
  assert.equal(suffixVerifiedSession.verifiedLeadId, null);
  assert.equal(suffixVerifiedSession.verifiedUntil, null);
});

test("Telegram typing indicator is limited to AI-controlled conversations", () => {
  assert.equal(shouldShowTelegramTypingIndicator({
    control_mode: "ai",
    waiting_for_employee: false,
  }), true);
  assert.equal(shouldShowTelegramTypingIndicator({
    control_mode: "human",
    waiting_for_employee: false,
  }), false);
  assert.equal(shouldShowTelegramTypingIndicator({
    control_mode: "ai",
    waiting_for_employee: true,
  }), false);
});

test("Telegram AI processing is disabled for human-controlled and waiting conversations", () => {
  assert.equal(shouldProcessTelegramWithAi({ mode: "ai", waiting_for_employee: false }), true);
  assert.equal(shouldProcessTelegramWithAi({ mode: "human", waiting_for_employee: false }), false);
  assert.equal(shouldProcessTelegramWithAi({ mode: "ai", waiting_for_employee: true }), false);
});

test("natural greetings and property searches interrupt stale booking-name verification", () => {
  assert.equal(shouldInterruptTelegramBookingLookup("Hi", "booking_lookup_name"), true);
  assert.equal(
    shouldInterruptTelegramBookingLookup("Looking for a property in Porur", "booking_lookup_name"),
    true,
  );
  assert.equal(shouldInterruptTelegramBookingLookup("Josh Kumar", "booking_lookup_name"), false);
  assert.equal(shouldInterruptTelegramBookingLookup("Hi", "ask_name"), false);
});

test("persisted Telegram command replies remain deliverable after a handoff switches mode to human", async () => {
  let commandReplyPayload = null;
  const result = await sendPersistedTelegramCommandReply({
    inbound: {
      channel: "telegram",
      externalId: "private-chat",
      externalUpdateId: "handoff-update",
      messageId: "handoff-message",
      message: "/human",
      customer: { name: "Customer", phone: null, email: null },
    },
    text: "A team member has been notified and will reply here soon. Please wait.",
    processInboundImpl: async (payload) => {
      commandReplyPayload = payload;
      return payload.allowCommandInHumanMode
        ? { welcome_sent: true, message_id: "persisted-reply" }
        : { response_suppressed: true };
    },
  });

  assert.equal(commandReplyPayload.allowCommandInHumanMode, true);
  assert.equal(commandReplyPayload.telegramCommandReply, "A team member has been notified and will reply here soon. Please wait.");
  assert.deepEqual(result, { message_id: "persisted-reply" });
});

test("Telegram employee command aliases and link codes route to the employee handler", () => {
  assert.deepEqual(parseTelegramCommand("/booking"), {
    name: "/booking",
    arguments: "",
  });
  assert.deepEqual(parseTelegramCommand("/myconversation"), {
    name: "/myconversations",
    arguments: "",
  });
  assert.deepEqual(parseTelegramCommand("/mytask"), {
    name: "/mytasks",
    arguments: "",
  });
  assert.deepEqual(parseTelegramCommand("/properties@ShinecoreBot"), {
    name: "/properties",
    arguments: "",
  });
  assert.deepEqual(parseTelegramCommand("/MyVisits@ShinecoreBot tomorrow"), {
    name: "/myvisits",
    arguments: "tomorrow",
  });
  assert.deepEqual(parseTelegramCommand("/RESCHEDULE@ShinecoreBot SV-123"), {
    name: "/reschedule",
    arguments: "SV-123",
  });
  const linkCode = parseTelegramCommand("/link one-time-code");
  assert.equal(isTelegramEmployeeLinkCodeCommand(linkCode, null, true), true);
  assert.equal(isTelegramEmployeeLinkCodeCommand(linkCode, null, false), false);
  assert.equal(isTelegramEmployeeLinkCodeCommand(linkCode, { id: "employee-1" }, true), false);
  assert.equal(isTelegramEmployeeLinkCodeCommand(parseTelegramCommand("/link"), null, true), false);

  for (const command of [
    "/start", "/stop", "/help", "/menu", "/properties", "/property", "/book", "/booking", "/bookings", "/update", "/visit",
    "/recommend", "/human",
    "/myvisits", "/visits", "/reschedule", "/cancel", "/human", "/link", "/leads",
    "/followup", "/myprofile", "/unlink", "/myconversation", "/takeover", "/returnai",
    "/mytask",
  ]) {
    assert.ok(parseTelegramCommand(command), `${command} should be recognized`);
  }
  assert.equal(getTelegramCommandReply("/help"), null);
});

test("Telegram webhook rejects updates with an invalid secret", async () => {
  const originalQuery = pool.query;
  const queries = [];
  pool.query = async (statement) => {
    queries.push(statement);
    if (statement.includes("token_encrypted, webhook_secret_encrypted")) {
      return { rowCount: 0, rows: [] };
    }
    throw new Error("Webhook processing should stop before claiming an invalid update.");
  };

  try {
    const response = await request(app)
      .post("/api/webhooks/telegram")
      .set("x-telegram-bot-api-secret-token", "incorrect-test-secret")
      .send(telegramUpdate);

    assert.equal(response.status, 401);
    assert.equal(response.body.error.code, "WEBHOOK_UNAUTHORIZED");
    assert.equal(queries.some((statement) => statement.includes("channel_webhook_updates")), false);
  } finally {
    pool.query = originalQuery;
  }
});

test("Telegram webhook acknowledges duplicate updates without processing them again", async () => {
  const originalQuery = pool.query;
  let claims = 0;
  pool.query = async (statement) => {
    if (statement.includes("token_encrypted, webhook_secret_encrypted")) {
      return { rowCount: 0, rows: [] };
    }
    if (statement.includes("FROM telegram_test_sessions")) {
      return { rowCount: 0, rows: [] };
    }
    if (statement.includes("INSERT INTO channel_webhook_updates")) {
      claims += 1;
      return { rowCount: 0, rows: [] };
    }
    if (statement.includes("SELECT status FROM channel_webhook_updates")) {
      return { rowCount: 1, rows: [{ status: "processed" }] };
    }
    throw new Error("Duplicate webhook updates should not reach message processing.");
  };

  try {
    const response = await request(app)
      .post("/api/webhooks/telegram")
      .set("x-telegram-bot-api-secret-token", process.env.TELEGRAM_WEBHOOK_SECRET)
      .send(telegramUpdate);

    assert.equal(response.status, 200);
    assert.deepEqual(response.body.data, { duplicate: true });
    assert.equal(claims, 1);
  } finally {
    pool.query = originalQuery;
  }
});

test("Telegram /stop persists a per-chat stop and sends one confirmation", async () => {
  const originalQuery = pool.query;
  const originalConnect = pool.connect;
  const originalFetch = globalThis.fetch;
  const sentMessages = [];
  let stoppedStatus = null;
  let updateFinished;
  const updateFinishedPromise = new Promise((resolve) => {
    updateFinished = resolve;
  });
  pool.query = async (statement) => {
    if (statement.includes("token_encrypted, webhook_secret_encrypted")) return { rowCount: 0, rows: [] };
    if (statement.includes("FROM telegram_test_sessions")) return { rowCount: 0, rows: [] };
    if (statement.includes("INSERT INTO channel_webhook_updates")) return { rowCount: 1, rows: [] };
    if (statement.includes("SELECT status FROM telegram_customer_sessions")) return { rowCount: 0, rows: [] };
    if (statement.includes("FROM telegram_employee_links")) return { rowCount: 0, rows: [] };
    if (statement.includes("UPDATE channel_webhook_updates")) {
      updateFinished();
      return { rowCount: 1, rows: [] };
    }
    throw new Error("Unexpected /stop webhook query.");
  };
  pool.connect = async () => ({
    async query(statement, values = []) {
      if (statement.includes("INSERT INTO telegram_customer_sessions")) {
        stoppedStatus = values[1];
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  });
  globalThis.fetch = async (url, options) => {
    sentMessages.push({ url, body: JSON.parse(options.body) });
    return new Response(JSON.stringify({ ok: true, result: { message_id: 18 } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const response = await request(app)
      .post("/api/webhooks/telegram")
      .set("x-telegram-bot-api-secret-token", process.env.TELEGRAM_WEBHOOK_SECRET)
      .send({
        update_id: 42002,
        message: {
          message_id: 18,
          chat: { id: 123456, type: "private" },
          from: { id: 123456, first_name: "Customer" },
          text: "/stop",
        },
      });

    assert.equal(response.status, 200);
    await updateFinishedPromise;
    assert.equal(stoppedStatus, "stopped");
    assert.equal(sentMessages.length, 1);
    assert.equal(sentMessages[0].url.endsWith("/sendMessage"), true);
    assert.equal(
      sentMessages[0].body.text,
      "Your HAVEN Real Estate assistant session has been stopped. Send /start whenever you want to use it again.",
    );
  } finally {
    pool.query = originalQuery;
    pool.connect = originalConnect;
    globalThis.fetch = originalFetch;
  }
});

test("stopped Telegram sessions ignore ordinary messages without typing or a reply", async () => {
  const originalQuery = pool.query;
  const originalFetch = globalThis.fetch;
  let outboundCalls = 0;
  let updateFinished;
  const updateFinishedPromise = new Promise((resolve) => {
    updateFinished = resolve;
  });
  pool.query = async (statement) => {
    if (statement.includes("token_encrypted, webhook_secret_encrypted")) return { rowCount: 0, rows: [] };
    if (statement.includes("FROM telegram_test_sessions")) return { rowCount: 0, rows: [] };
    if (statement.includes("INSERT INTO channel_webhook_updates")) return { rowCount: 1, rows: [] };
    if (statement.includes("SELECT status FROM telegram_customer_sessions")) {
      return { rowCount: 1, rows: [{ status: "stopped" }] };
    }
    if (statement.includes("FROM telegram_employee_links")) return { rowCount: 0, rows: [] };
    if (statement.includes("UPDATE channel_webhook_updates")) {
      updateFinished();
      return { rowCount: 1, rows: [] };
    }
    throw new Error("Stopped sessions must not reach normal conversation handling.");
  };
  globalThis.fetch = async () => {
    outboundCalls += 1;
    return new Response(JSON.stringify({ ok: true, result: { message_id: 19 } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const response = await request(app)
      .post("/api/webhooks/telegram")
      .set("x-telegram-bot-api-secret-token", process.env.TELEGRAM_WEBHOOK_SECRET)
      .send({
        update_id: 42003,
        message: {
          message_id: 19,
          chat: { id: 123456, type: "private" },
          from: { id: 123456, first_name: "Customer" },
          text: "Please show me properties",
        },
      });

    assert.equal(response.status, 200);
    await updateFinishedPromise;
    assert.equal(outboundCalls, 0);
  } finally {
    pool.query = originalQuery;
    globalThis.fetch = originalFetch;
  }
});

test("Telegram webhook returns 200 while the claimed update is still processing", async () => {
  const originalQuery = pool.query;
  const originalConnect = pool.connect;
  const originalFetch = globalThis.fetch;
  let fallbackPayload = null;
  let releaseProcessing;
  let processingStarted;
  let processingFinished;
  let processingReleased = false;
  const processingStartedPromise = new Promise((resolve) => {
    processingStarted = resolve;
  });
  const processingFinishedPromise = new Promise((resolve) => {
    processingFinished = resolve;
  });
  const processingGate = new Promise((resolve, reject) => {
    releaseProcessing = { resolve, reject };
  });
  pool.query = async (statement) => {
    if (statement.includes("token_encrypted, webhook_secret_encrypted")) {
      return { rowCount: 0, rows: [] };
    }
    if (statement.includes("FROM telegram_test_sessions")) {
      return { rowCount: 0, rows: [] };
    }
    if (statement.includes("INSERT INTO channel_webhook_updates")) {
      return { rowCount: 1, rows: [{ external_update_id: "42001" }] };
    }
    if (statement.includes("SELECT control_mode, waiting_for_employee")) {
      processingStarted();
      return processingGate;
    }
    if (statement.includes("UPDATE channel_webhook_updates")) {
      processingFinished();
      return { rowCount: 1, rows: [] };
    }
    throw new Error("Background processing must stop at the isolated database boundary.");
  };
  pool.connect = async () => {
    throw new Error("Isolated webhook test database is unavailable.");
  };
  globalThis.fetch = async (_url, options) => {
    fallbackPayload = JSON.parse(options.body);
    return new Response(JSON.stringify({ ok: true, result: { message_id: 18 } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const response = await request(app)
      .post("/api/webhooks/telegram")
      .set("x-telegram-bot-api-secret-token", process.env.TELEGRAM_WEBHOOK_SECRET)
      .send({ ...telegramUpdate, message: { ...telegramUpdate.message, text: "Hi" } });

    assert.equal(response.status, 200);
    assert.deepEqual(response.body.data, { accepted: true });
    await processingStartedPromise;
    processingReleased = true;
    releaseProcessing.reject(new Error("Release isolated background processing."));
    await processingFinishedPromise;
    assert.equal(fallbackPayload.text, "Sorry, something went wrong while processing that step. Please try the same reply again. Send /cancel to stop.");
    assert.equal(fallbackPayload.chat_id, "123456");
  } finally {
    if (!processingReleased) releaseProcessing.reject(new Error("Release isolated background processing."));
    pool.query = originalQuery;
    pool.connect = originalConnect;
    globalThis.fetch = originalFetch;
  }
});

test("Telegram webhook asks Telegram to retry updates already being processed", async () => {
  const originalQuery = pool.query;
  pool.query = async (statement) => {
    if (statement.includes("token_encrypted, webhook_secret_encrypted")) {
      return { rowCount: 0, rows: [] };
    }
    if (statement.includes("FROM telegram_test_sessions")) {
      return { rowCount: 0, rows: [] };
    }
    if (statement.includes("INSERT INTO channel_webhook_updates")) {
      return { rowCount: 0, rows: [] };
    }
    if (statement.includes("SELECT status FROM channel_webhook_updates")) {
      return { rowCount: 1, rows: [{ status: "processing" }] };
    }
    throw new Error("An in-progress update should not reach message processing.");
  };

  try {
    const response = await request(app)
      .post("/api/webhooks/telegram")
      .set("x-telegram-bot-api-secret-token", process.env.TELEGRAM_WEBHOOK_SECRET)
      .send(telegramUpdate);

    assert.equal(response.status, 503);
    assert.equal(response.body.error.code, "WEBHOOK_UPDATE_IN_PROGRESS");
  } finally {
    pool.query = originalQuery;
  }
});

test("expired Telegram test chats fail closed without production routing or outbound calls", async () => {
  const originalQuery = pool.query;
  const originalFetch = globalThis.fetch;
  const queries = [];
  let outboundCalls = 0;
  pool.query = async (statement) => {
    queries.push(statement);
    if (statement.includes("token_encrypted, webhook_secret_encrypted")) {
      return { rowCount: 0, rows: [] };
    }
    if (statement.includes("FROM telegram_test_sessions")) {
      return { rowCount: 1, rows: [{ id: "c27387c8-9d99-4ed1-8c8d-b8c4654fa071", status: "expired", expired: false }] };
    }
    throw new Error("An expired test chat must not reach production processing.");
  };
  globalThis.fetch = async () => {
    outboundCalls += 1;
    throw new Error("The isolated expired-session branch must not make HTTP requests.");
  };

  try {
    const response = await request(app)
      .post("/api/webhooks/telegram")
      .set("x-telegram-bot-api-secret-token", process.env.TELEGRAM_WEBHOOK_SECRET)
      .send({
        ...telegramUpdate,
        message: {
          ...telegramUpdate.message,
          chat: { id: 123456, type: "private" },
          from: { id: 123456, first_name: "Test" },
        },
      });

    assert.equal(response.status, 200);
    assert.deepEqual(response.body.data, { test_mode: true, status: "expired" });
    assert.equal(outboundCalls, 0);
    assert.equal(
      queries.some((statement) => /(?:channel_webhook_updates|FROM conversations|INSERT INTO chat_messages)/i.test(statement)),
      false,
    );
  } finally {
    pool.query = originalQuery;
    globalThis.fetch = originalFetch;
  }
});

test("Telegram test-session management rejects non-admin credentials", async () => {
  const anonymous = await request(app)
    .post("/api/integrations/telegram/test-sessions")
    .send({ bot_username: "shinecorex_test_bot" });
  assert.equal(anonymous.status, 401);

  const integration = await request(app)
    .post("/api/integrations/telegram/test-sessions")
    .set("Authorization", `Bearer ${process.env.CRM_INTEGRATION_TOKEN}`)
    .send({ bot_username: "shinecorex_test_bot" });
  assert.equal(integration.status, 403);
  assert.equal(integration.body.error.code, "FORBIDDEN");
});
