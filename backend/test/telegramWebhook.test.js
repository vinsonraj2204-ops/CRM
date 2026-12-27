import test from "node:test";
import assert from "node:assert/strict";
import request from "supertest";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";
process.env.CRM_INTEGRATION_TOKEN ||= "unit-test-integration-secret-that-is-at-least-thirty-two-characters";
process.env.TELEGRAM_BOT_TOKEN = "123456789:unit-test-bot-token";
process.env.TELEGRAM_WEBHOOK_SECRET = "unit-test-webhook-secret-with-sufficient-length";
process.env.AI_AGENT_BASE_URL = "https://haven.unit.test";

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

test("Telegram webhook serves its menu and employee command list without calling HAVEN AI", async () => {
  const originalQuery = pool.query;
  const originalConnect = pool.connect;
  const originalFetch = globalThis.fetch;
  const database = {
    leadId: "telegram-webhook-test-lead",
    leadExists: false,
    requirements: {},
    conversationExists: false,
    identities: [],
    messages: new Map(),
    nextMessageId: 1,
    customerAssistanceNotifications: 0,
  };
  const sentMessages = [];
  const pendingReplies = [];
  const finishedUpdates = new Set();
  const updateFinishWaiters = new Map();
  const outboundUrls = [];
  const result = (rows = []) => ({ rows, rowCount: rows.length });
  const execute = async (statement, values = []) => {
    if (statement.includes("INSERT INTO leads (")) {
      database.leadExists = true;
      database.requirements = JSON.parse(values[10] || "{}");
      return result([{
        id: database.leadId,
        customer_name: values[1],
        phone: null,
        email: null,
        requirements: database.requirements,
      }]);
    }
    if (statement.includes("SELECT id FROM leads WHERE")) {
      return database.leadExists ? result([{ id: database.leadId }]) : result();
    }
    if (statement.includes("UPDATE leads SET")) {
      database.requirements = JSON.parse(values[10] || "{}");
      return result([{
        id: database.leadId,
        customer_name: values[1],
        phone: null,
        email: null,
        requirements: database.requirements,
      }]);
    }
    if (statement.includes("SELECT c.id, c.lead_id, l.customer_name")) {
      return database.conversationExists
        ? result([{ id: values[0], lead_id: database.leadId, customer_name: null }])
        : result();
    }
    if (statement.includes("SELECT c.id, c.control_mode, c.lead_id, c.channel")) {
      return result([{
        id: values[0],
        control_mode: "ai",
        lead_id: database.leadId,
        channel: "telegram",
        control_version: 1,
        waiting_for_employee: false,
        assigned_to: null,
        assigned_to_name: null,
        customer_name: "Customer",
        phone: null,
        property_name: null,
        last_message: "Human Assistant",
      }]);
    }
    if (statement.includes("UPDATE conversations") && statement.includes("SET control_mode = 'human'")) {
      return result([{ mode: "human", version: 2, waiting_for_employee: true }]);
    }
    if (statement.includes("INSERT INTO notifications") && statement.includes("'customer_assistance'")) {
      database.customerAssistanceNotifications += 1;
      return result([{ id: "customer-assistance-notification" }]);
    }
    if (statement.includes("SELECT response_deadline_at")) {
      return result([{ response_deadline_at: new Date().toISOString() }]);
    }
    if (statement.includes("SELECT value FROM (")) {
      return result([{ value: "Porur" }, { value: "Chennai" }]);
    }
    if (statement.includes("SELECT DISTINCT location")) return result([{ location: "Porur" }]);
    if (statement.includes("SELECT DISTINCT city")) return result([{ city: "Chennai" }]);
    if (statement.includes("SELECT COUNT(*)::int AS total")) return result([{ total: 1 }]);
    if (statement.includes("INSERT INTO conversations (")) {
      database.conversationExists = true;
      return result([{ mode: "ai", version: 1, waiting_for_employee: false }]);
    }
    if (statement.includes("INSERT INTO lead_identities")) {
      database.identities.push({ channel: values[0], external_id: values[1] });
      return result();
    }
    if (statement.includes("INSERT INTO chat_messages")) {
      const id = String(database.nextMessageId++);
      const content = values[4];
      database.messages.set(values[1], {
        id,
        content,
        delivery_status: values[2] === "assistant" ? "queued" : "sent",
      });
      return result([{ id }]);
    }
    if (statement.includes("SELECT id, content FROM chat_messages")) {
      const message = database.messages.get(values[1]);
      return message ? result([{ id: message.id, content: message.content }]) : result();
    }
    if (statement.includes("SELECT delivery_status,")) {
      const message = [...database.messages.values()].find((item) => item.id === String(values[0]));
      return message
        ? result([{ delivery_status: message.delivery_status, channel: "telegram" }])
        : result();
    }
    if (statement.includes("SELECT external_id FROM lead_identities")) {
      return result(database.identities.map(({ external_id }) => ({ external_id })));
    }
    if (statement.includes("SELECT c.channel, c.subject, l.id AS lead_id")) {
      return result([{
        channel: "telegram",
        subject: "Property enquiry",
        lead_id: database.leadId,
        email: null,
        external_id: "123456",
      }]);
    }
    if (statement.includes("UPDATE chat_messages SET delivery_status = 'sent'")) {
      const message = [...database.messages.values()].find((item) => item.id === values[0]);
      if (message) message.delivery_status = "sent";
      return result();
    }
    if (statement.includes("FROM lead_identities identity")) {
      return database.leadExists
        ? result([{ requirements: database.requirements }])
        : result();
    }
    if (statement.includes("INSERT INTO channel_webhook_updates")) {
      return result([{ external_update_id: values[1] }]);
    }
    if (statement.includes("SELECT status FROM channel_webhook_updates")) {
      return result([{ status: "processed" }]);
    }
    if (statement.includes("FROM telegram_test_sessions")) return result();
    if (statement.includes("FROM telegram_customer_sessions")) return result();
    if (statement.includes("FROM telegram_employee_links")) return result();
    if (statement.includes("UPDATE channel_webhook_updates")) {
      const updateId = String(values[1]);
      finishedUpdates.add(updateId);
      updateFinishWaiters.get(updateId)?.();
      return result();
    }
    return result();
  };
  pool.query = execute;
  pool.connect = async () => ({
    query: execute,
    release() {},
  });
  globalThis.fetch = async (url, options) => {
    outboundUrls.push(String(url));
    if (String(url).endsWith("/sendMessage")) {
      const body = JSON.parse(options.body);
      sentMessages.push(body);
      pendingReplies.shift()?.(body);
      return new Response(JSON.stringify({ ok: true, result: { message_id: sentMessages.length } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ ok: true, result: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const waitForUpdateFinished = (updateId) => new Promise((resolve) => {
    if (finishedUpdates.has(String(updateId))) {
      resolve();
      return;
    }
    updateFinishWaiters.set(String(updateId), resolve);
  });
  const withTimeout = (promise, label) => {
    let timeout;
    return Promise.race([
      promise,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), 3000);
      }),
    ]).finally(() => clearTimeout(timeout));
  };
  const postMessage = async (updateId, messageId, text) => {
    const reply = new Promise((resolve) => pendingReplies.push(resolve));
    const finished = waitForUpdateFinished(updateId);
    const response = await request(app)
      .post("/api/webhooks/telegram")
      .set("x-telegram-bot-api-secret-token", process.env.TELEGRAM_WEBHOOK_SECRET)
      .send({
        update_id: updateId,
        message: {
          message_id: messageId,
          chat: { id: 123456, type: "private" },
          from: { id: 123456, first_name: "Customer" },
          text,
        },
      });
    assert.equal(response.status, 200);
    const sent = await withTimeout(reply, `Telegram reply for ${text}`);
    await withTimeout(finished, `webhook processing for ${text}`);
    return sent;
  };
  const postMenuOption = async (updateId, messageId, option) => {
    const reply = new Promise((resolve) => pendingReplies.push(resolve));
    const finished = waitForUpdateFinished(updateId);
    const response = await request(app)
      .post("/api/webhooks/telegram")
      .set("x-telegram-bot-api-secret-token", process.env.TELEGRAM_WEBHOOK_SECRET)
      .send({
        update_id: updateId,
        callback_query: {
          id: `callback-${updateId}`,
          from: { id: 123456, first_name: "Customer" },
          message: {
            message_id: messageId,
            chat: { id: 123456, type: "private" },
          },
          data: `haven:menu:${option}`,
        },
      });
    assert.equal(response.status, 200);
    const sent = await withTimeout(reply, `Telegram menu reply for ${option}`);
    await withTimeout(finished, `menu processing for ${option}`);
    return sent;
  };

  try {
    const menuReply = await postMessage(42100, 100, "/start");
    const expectedButtons = [
      "1. My Booking Details",
      "2. New Property Booking",
      "3. Update Existing Booking",
      "4. Site Visit Information",
      "5. Search Property",
      "6. AI Property Recommendation",
      "7. Reschedule Site Visit",
      "8. Cancel Visit",
      "9. Human Assistant",
    ];
    assert.deepEqual(
      menuReply.reply_markup.inline_keyboard.flat().map(({ text }) => text),
      expectedButtons,
    );
    for (const [updateId, text] of [
      [42101, "Hi"],
      [42102, "What is happening?"],
      [42103, "I'm Arjun"],
    ]) {
      const reply = await postMessage(updateId, updateId, text);
      assert.equal(reply.text, menuReply.text);
      assert.deepEqual(reply.reply_markup.inline_keyboard.flat().map(({ text: buttonText }) => buttonText), expectedButtons);
    }

    const expectedOptionReplies = [
      /registered full name/i,
      /couldn't find an available property/i,
      /what would you like to update/i,
      /what name should i use/i,
      /tell me an area/i,
      /what area, budget, property type/i,
      /what name should i use/i,
      /what name should i use/i,
      /team member has been notified/i,
    ];
    for (let option = 1; option <= 9; option += 1) {
      const startId = 42110 + option * 2;
      await postMessage(startId, startId, "/start");
      const reply = await postMenuOption(startId + 1, startId + 1, option);
      assert.match(reply.text, expectedOptionReplies[option - 1], `menu option ${option}`);
    }
    assert.equal(database.customerAssistanceNotifications, 1);

    await postMenuOption(42140, 42140, 5);
    const searchResult = await postMessage(42141, 42141, "Porur");
    assert.match(searchResult.text, /No available CRM properties matched/i);
    assert.equal(database.requirements.telegram_search_state.searchPrompt, false);
    const personAfterSearch = await postMessage(42142, 42142, "Can you connect with your colleague");
    assert.match(personAfterSearch.text, /team member has been notified/i);

    for (const [updateId, message] of [
      [42143, "talk to someone"],
      [42144, "connect me to an agent"],
      [42145, "call your team"],
    ]) {
      const reply = await postMessage(updateId, updateId, message);
      assert.match(reply.text, /team member has been notified/i, message);
    }
    await postMessage(42146, 42146, "/start");
    const updatePrompt = await postMenuOption(42147, 42147, 3);
    assert.match(updatePrompt.text, /what would you like to update/i);
    const handoffDuringUpdate = await postMessage(42148, 42148, "talk to someone");
    assert.match(handoffDuringUpdate.text, /team member has been notified/i);
    assert.equal(database.customerAssistanceNotifications, 6);

    const expectedCommands = [
      ["/start", /choose an option below/i],
      ["/booking", /registered full name/i],
      ["/link", /generate a one-time telegram link code/i],
      ["/unlink", /no linked employee account/i],
      ["/employee", /requires a securely linked employee account/i],
      ["/myconversations", /requires a securely linked employee account/i],
      ["/takeover conversation-id", /requires a securely linked employee account/i],
      ["/returnai conversation-id", /requires a securely linked employee account/i],
      ["/mytasks", /requires a securely linked employee account/i],
      ["/leads", /requires a securely linked employee account/i],
      ["/followups", /requires a securely linked employee account/i],
      ["/visits", /requires a securely linked employee account/i],
      ["/myprofile", /requires a securely linked employee account/i],
    ];
    let commandUpdateId = 42200;
    for (const [command, expectedReply] of expectedCommands) {
      const reply = await postMessage(commandUpdateId, commandUpdateId, command);
      assert.match(reply.text, expectedReply, command);
      commandUpdateId += 1;
    }
    assert.equal(
      outboundUrls.some((url) => url.includes("/api/integrations/channels/telegram")),
      false,
    );
  } finally {
    pool.query = originalQuery;
    pool.connect = originalConnect;
    globalThis.fetch = originalFetch;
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
