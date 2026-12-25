import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";
process.env.CRM_INTEGRATION_TOKEN ||= "unit-test-crm-integration-token-at-least-thirty-two";
process.env.CRM_WEB_URL ||= "https://crm.example.test";
process.env.HAVEN_EMAIL_FROM ||= "HAVEN Real Estate <haven@example.test>";

const {
  acknowledgeNotification,
  dispatchPendingTelegramHandoffUpdates,
  markNotificationRead,
  markNotificationViewed,
  updateConversationControl,
} = await import("../src/services/communicationService.js");
const {
  getConversationControl,
  requestConversationHandoff,
  syncConversation,
} = await import("../src/services/conversationService.js");
const { shouldProcessTelegramWithAi } = await import("../src/controllers/communicationController.js");
const {
  hasOnlineEmployees,
  setNotificationSocketServer,
} = await import("../src/services/notificationSocket.js");

function handoffDatabase({ existingNotification = false, acknowledgedNotification = false } = {}) {
  const statements = [];
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("SELECT c.id, c.control_mode")) {
        return {
          rowCount: 1,
          rows: [{
            id: "conversation-1",
            control_mode: "human",
            lead_id: "lead-1",
            channel: "telegram",
            control_version: 4,
            waiting_for_employee: true,
            assigned_to: null,
            assigned_to_name: null,
            customer_name: "Customer",
            phone: null,
            property_name: "Porur Home",
            last_message: "Please have a person call me.",
          }],
        };
      }
      if (statement.includes("SELECT id FROM notifications")) {
        if (acknowledgedNotification) {
          return statement.includes("acknowledged_at IS NULL")
            ? { rowCount: 0, rows: [] }
            : { rowCount: 1, rows: [{ id: "notification-acknowledged" }] };
        }
        return existingNotification
          ? { rowCount: 1, rows: [{ id: "notification-existing" }] }
          : { rowCount: 0, rows: [] };
      }
      if (statement.startsWith("INSERT INTO notifications")) {
        return { rowCount: 1, rows: [{ id: "notification-1" }] };
      }
      if (statement.includes("SELECT response_deadline_at")) {
        return { rowCount: 1, rows: [{ response_deadline_at: "2026-12-19T10:00:00.000Z" }] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  return {
    statements,
    async connect() { return client; },
  };
}

test("online employee presence is derived from authenticated CRM sockets", async () => {
  setNotificationSocketServer({
    async fetchSockets() {
      return [
        { data: { user: { role: "customer" } } },
        { data: { user: { role: "employee" } } },
      ];
    },
  });
  try {
    assert.equal(await hasOnlineEmployees(), true);
    setNotificationSocketServer({
      async fetchSockets() {
        return [{ data: { user: { role: "customer" } } }];
      },
    });
    assert.equal(await hasOnlineEmployees(), false);
  } finally {
    setNotificationSocketServer(null);
  }
});

test("returning a Telegram conversation to AI clears assignment and acknowledges handoff notifications", async () => {
  const statements = [];
  const events = [];
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("SELECT c.id, c.channel, c.control_mode")) {
        return {
          rowCount: 1,
          rows: [{
            id: "conversation-1",
            channel: "telegram",
            control_mode: "human",
            control_version: 4,
            waiting_for_employee: false,
            assigned_to: "employee-1",
            assigned_to_name: "Employee",
          }],
        };
      }
      if (statement.startsWith("INSERT INTO chat_messages")) {
        return {
          rowCount: 1,
          rows: [{
            id: "control-message-1",
            content: "The ShinecoreX AI assistant is available again. Send a message whenever you need help.",
          }],
        };
      }
      if (statement.startsWith("INSERT INTO conversation_control_events")) {
        return { rowCount: 1, rows: [{ id: "event-1", created_at: "2026-12-19T10:00:00.000Z" }] };
      }
      if (statement.startsWith("UPDATE notifications")) {
        return { rowCount: 1, rows: [{ id: "handoff-1" }] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const database = { async connect() { return client; } };
  setNotificationSocketServer({
    to(room) {
      return {
        emit(event, payload) {
          events.push({ room, event, payload });
        },
      };
    },
  });

  try {
    const result = await updateConversationControl(
      "conversation-1",
      "ai",
      { id: "employee-1", role: "employee", display_name: "Employee" },
      undefined,
      { database },
    );
    assert.equal(result.assigned_to, null);
    assert.equal(result.waiting_for_employee, false);
    assert.equal(result.notification_message.content, "The ShinecoreX AI assistant is available again. Send a message whenever you need help.");
  } finally {
    setNotificationSocketServer(null);
  }

  const conversationUpdate = statements.find(({ statement }) => statement.startsWith("UPDATE conversations"));
  assert.equal(conversationUpdate.values[1], "ai");
  assert.equal(conversationUpdate.values[3], false);
  assert.equal(conversationUpdate.values[4], null);
  assert.ok(statements.some(({ statement }) => statement.startsWith("UPDATE leads")));
  assert.deepEqual(events, [{
    room: "crm-notification-employees",
    event: "notification:acknowledged",
    payload: { notificationIds: ["handoff-1"] },
  }]);
});

test("returning to AI persists through a refreshed conversation read", async () => {
  const state = {
    mode: "human",
    version: 4,
    waiting_for_employee: false,
    assigned_to: "employee-1",
  };
  const client = {
    async query(statement, values = []) {
      if (statement.includes("SELECT c.id, c.channel, c.control_mode")) {
        return {
          rowCount: 1,
          rows: [{
            id: "conversation-1",
            channel: "telegram",
            control_mode: state.mode,
            control_version: state.version,
            waiting_for_employee: state.waiting_for_employee,
            assigned_to: state.assigned_to,
            assigned_to_name: "Employee",
            lead_id: "lead-1",
          }],
        };
      }
      if (statement.startsWith("UPDATE conversations")) {
        [state.mode, state.version, state.waiting_for_employee, state.assigned_to] = [
          values[1], values[2], values[3], values[4],
        ];
      }
      if (statement.startsWith("INSERT INTO chat_messages")) {
        return { rowCount: 1, rows: [{ id: "control-message-1", content: "AI is available." }] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const database = {
    async connect() { return client; },
    async query() {
      return {
        rowCount: 1,
        rows: [{
          mode: state.mode,
          version: state.version,
          waiting_for_employee: state.waiting_for_employee,
        }],
      };
    },
  };

  await updateConversationControl(
    "conversation-1",
    "ai",
    { id: "employee-1", role: "employee", display_name: "Employee" },
    null,
    { database },
  );
  const refreshed = await getConversationControl("conversation-1", { database });

  assert.deepEqual(refreshed, {
    mode: "ai",
    version: 5,
    waiting_for_employee: false,
  });
  assert.equal(shouldProcessTelegramWithAi(refreshed), true);
});

test("failed Return to AI update rolls back and reports the database error", async () => {
  const statements = [];
  const client = {
    async query(statement) {
      statements.push(statement);
      if (statement.includes("SELECT c.id, c.channel, c.control_mode")) {
        return {
          rowCount: 1,
          rows: [{
            id: "conversation-1",
            channel: "telegram",
            control_mode: "human",
            control_version: 4,
            waiting_for_employee: false,
            assigned_to: "employee-1",
            assigned_to_name: "Employee",
          }],
        };
      }
      if (statement.startsWith("UPDATE conversations")) throw new Error("database write failed");
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const database = { async connect() { return client; } };

  await assert.rejects(
    updateConversationControl(
      "conversation-1",
      "ai",
      { id: "employee-1", role: "employee", display_name: "Employee" },
      null,
      { database },
    ),
    /database write failed/,
  );
  assert.ok(statements.includes("ROLLBACK"));
});

test("admin takeover preserves the selected employee and updates the linked lead", async () => {
  const statements = [];
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("SELECT c.id, c.channel, c.control_mode")) {
        return {
          rowCount: 1,
          rows: [{
            id: "conversation-1",
            channel: "live_chat",
            control_mode: "ai",
            control_version: 4,
            waiting_for_employee: true,
            assigned_to: "employee-1",
            assigned_to_name: "Maya Chen",
            lead_id: "lead-1",
          }],
        };
      }
      if (statement.includes("SELECT id, display_name FROM users")) {
        return { rowCount: 1, rows: [{ id: "employee-1", display_name: "Maya Chen" }] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const database = { async connect() { return client; } };

  const result = await updateConversationControl(
    "conversation-1",
    "human",
    { id: "admin-1", role: "admin", display_name: "CRM Administrator" },
    "employee-1",
    { database },
  );

  assert.equal(result.assigned_to, "employee-1");
  const conversationUpdate = statements.find(({ statement }) => (
    statement.startsWith("UPDATE conversations")
  ));
  assert.equal(conversationUpdate.values[4], "employee-1");
  const leadAssignment = statements.find(({ statement }) => (
    statement.startsWith("UPDATE leads") && statement.includes("SET assigned_to = $2")
  ));
  assert.deepEqual(leadAssignment.values, ["lead-1", "employee-1"]);
});

test("Telegram handoff creates a fresh notification after its previous request was acknowledged", async () => {
  const database = handoffDatabase({ acknowledgedNotification: true });
  const events = [];
  setNotificationSocketServer({
    to(room) {
      return {
        emit(event, payload) {
          events.push({ room, event, payload });
          assert.ok(database.statements.some(({ statement }) => statement === "COMMIT"));
        },
      };
    },
  });

  try {
    await requestConversationHandoff("conversation-1", null, { database });
  } finally {
    setNotificationSocketServer(null);
  }

  const insert = database.statements.find(({ statement }) => statement.startsWith("INSERT INTO notifications"));
  assert.deepEqual(insert.values, [
    "telegram",
    "lead-1",
    "conversation-1",
    "Please have a person call me.",
  ]);
  const existingLookup = database.statements.find(({ statement }) => statement.includes("SELECT id FROM notifications"));
  assert.match(existingLookup.statement, /acknowledged_at IS NULL/);
  assert.match(existingLookup.statement, /response_status IS DISTINCT FROM 'Resolved'/);
  assert.deepEqual(events, [{
    room: "crm-notification-employees",
    event: "notification:created",
    payload: {
      notificationId: "notification-1",
      channel: "telegram",
      kind: "customer_assistance",
    },
  }]);
});

test("marking a notification read records viewed state without acknowledging it", async () => {
  const events = [];
  setNotificationSocketServer({
    to(room) {
      return {
        emit(event, payload) {
          events.push({ room, event, payload });
        },
      };
    },
  });

  try {
    const result = await markNotificationRead("notification-1", {
      database: {
        async query(statement, values) {
          assert.match(statement, /SET read_at = COALESCE\(read_at, NOW\(\)\), viewed_at = COALESCE\(viewed_at, NOW\(\)\)/);
          assert.deepEqual(values, ["notification-1"]);
          return { rowCount: 1, rows: [{ id: "notification-1" }] };
        },
      },
    });
    assert.deepEqual(result, { updated: 1 });
  } finally {
    setNotificationSocketServer(null);
  }

  assert.deepEqual(events, [{
    room: "crm-notification-employees",
    event: "notification:viewed",
    payload: { notificationIds: ["notification-1"] },
  }]);
});

test("explicit acknowledgement persists handled state and broadcasts across sessions", async () => {
  const events = [];
  setNotificationSocketServer({
    to(room) {
      return {
        emit(event, payload) {
          events.push({ room, event, payload });
        },
      };
    },
  });

  try {
    const result = await acknowledgeNotification("notification-1", {
      database: {
        async query(statement, values) {
          assert.match(statement, /acknowledged_at = COALESCE\(acknowledged_at, NOW\(\)\)/);
          assert.deepEqual(values, ["notification-1"]);
          return { rowCount: 1, rows: [{ id: "notification-1" }] };
        },
      },
    });
    assert.deepEqual(result, { updated: 1 });
  } finally {
    setNotificationSocketServer(null);
  }

  assert.deepEqual(events, [{
    room: "crm-notification-employees",
    event: "notification:acknowledged",
    payload: { notificationIds: ["notification-1"] },
  }]);
});

test("opening notification details records viewed_at without setting read or acknowledgement", async () => {
  let statementSeen = "";
  const result = await markNotificationViewed("notification-1", {
    database: {
      async query(statement, values) {
        statementSeen = statement;
        assert.deepEqual(values, ["notification-1"]);
        return { rowCount: 1, rows: [{ id: "notification-1" }] };
      },
    },
  });
  assert.match(statementSeen, /SET viewed_at = COALESCE\(viewed_at, NOW\(\)\)/);
  assert.doesNotMatch(statementSeen, /read_at|acknowledged_at/);
  assert.deepEqual(result, { updated: 1 });
});

test("Telegram handoff status worker sends a meaningful update after one minute", async () => {
  const now = new Date("2026-12-19T10:01:00.000Z");
  const statements = [];
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("SELECT id, conversation_id") && statement.includes("FOR UPDATE SKIP LOCKED")) {
        return { rowCount: 1, rows: [{ id: "notification-1", conversation_id: "conversation-1" }] };
      }
      if (statement.startsWith("INSERT INTO chat_messages")) {
        return { rowCount: 1, rows: [{ id: "status-message-1" }] };
      }
      if (statement.startsWith("UPDATE chat_messages SET delivery_status = 'sending'")) {
        return { rowCount: 1, rows: [{ id: "status-message-1" }] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const database = {
    async query(statement) {
      statements.push({ statement });
      if (statement.includes("SELECT n.id::text, n.conversation_id")) {
        return {
          rowCount: 1,
          rows: [{
            id: "notification-1",
            conversation_id: "conversation-1",
            response_deadline_at: "2026-12-19T10:02:00.000Z",
            created_at: "2026-12-19T10:00:00.000Z",
          }],
        };
      }
      if (statement.startsWith("SELECT id FROM notifications")) return { rowCount: 1, rows: [{ id: "notification-1" }] };
      return { rowCount: 1, rows: [] };
    },
    async connect() { return client; },
  };
  const sent = [];
  const result = await dispatchPendingTelegramHandoffUpdates({
    database,
    now,
    async sendMessage(...args) { sent.push(args); },
  });

  assert.deepEqual(result, { delivered: 1 });
  assert.deepEqual(sent, [["conversation-1", "status-message-1", "We're still connecting you with a property team member. Your request remains in the queue, and we'll update you when someone joins."]]);
  assert.ok(statements.some(({ statement }) => statement === "COMMIT"));
  const claimStaleMessage = statements.find(({ statement }) => statement.startsWith("UPDATE chat_messages SET delivery_status = 'sending'"));
  assert.match(claimStaleMessage.statement, /occurred_at <= \$2::timestamptz - INTERVAL '30 seconds'/);
});

test("Telegram handoff status worker marks expiry without claiming an employee was assigned", async () => {
  const now = new Date("2026-12-19T10:02:01.000Z");
  const statements = [];
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("SELECT id, conversation_id") && statement.includes("FOR UPDATE SKIP LOCKED")) {
        return { rowCount: 1, rows: [{ id: "notification-1", conversation_id: "conversation-1" }] };
      }
      if (statement.startsWith("INSERT INTO chat_messages")) {
        return { rowCount: 1, rows: [{ id: "expired-message-1" }] };
      }
      if (statement.startsWith("UPDATE chat_messages SET delivery_status = 'sending'")) {
        return { rowCount: 1, rows: [{ id: "expired-message-1" }] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const database = {
    async query(statement) {
      statements.push({ statement });
      if (statement.includes("SELECT n.id::text, n.conversation_id")) {
        return {
          rowCount: 1,
          rows: [{
            id: "notification-1",
            conversation_id: "conversation-1",
            response_deadline_at: "2026-12-19T10:02:00.000Z",
            created_at: "2026-12-19T10:00:00.000Z",
          }],
        };
      }
      if (statement.startsWith("SELECT id FROM notifications")) return { rowCount: 1, rows: [{ id: "notification-1" }] };
      return { rowCount: 1, rows: [] };
    },
    async connect() { return client; },
  };
  const sent = [];
  await dispatchPendingTelegramHandoffUpdates({
    database,
    now,
    async sendMessage(...args) { sent.push(args); },
  });

  assert.ok(statements.some(({ statement }) => statement.startsWith("UPDATE notifications SET response_status = 'Overdue'")));
  assert.match(sent[0][2], /no team member has joined yet/);
  assert.doesNotMatch(sent[0][2], /assigned/i);
});

test("an existing active handoff is not duplicated or rebroadcast", async () => {
  const database = handoffDatabase({ existingNotification: true });
  const events = [];
  setNotificationSocketServer({
    to(room) {
      return {
        emit(event, payload) {
          events.push({ room, event, payload });
        },
      };
    },
  });

  try {
    await requestConversationHandoff("conversation-1", null, { database });
  } finally {
    setNotificationSocketServer(null);
  }

  assert.equal(database.statements.some(({ statement }) => statement.startsWith("INSERT INTO notifications")), false);
  assert.deepEqual(events, []);
});

test("AI-controlled Telegram turns do not emit individual customer-message notifications", async () => {
  const statements = [];
  const client = {
    async query(statement) {
      statements.push(statement);
      if (statement.includes("SELECT c.id, c.lead_id, l.customer_name")) return { rowCount: 0, rows: [] };
      if (statement.includes("SELECT id FROM customers")) return { rowCount: 0, rows: [] };
      if (statement.includes("SELECT id FROM leads WHERE EXISTS")) return { rowCount: 0, rows: [] };
      if (statement.includes("INSERT INTO leads")) {
        return { rowCount: 1, rows: [{
          id: "lead-message",
          customer_name: "Customer",
          phone: null,
          email: null,
          property_id: null,
          source: "Telegram",
          status: "New",
          budget: null,
          requirements: {},
          notes: "",
        }] };
      }
      if (statement.includes("INSERT INTO conversations")) {
        return { rowCount: 1, rows: [{ mode: "ai", version: 1, waiting_for_employee: false }] };
      }
      if (statement.includes("INSERT INTO chat_messages")) return { rowCount: 1, rows: [{ id: "message-1" }] };
      if (statement.includes("INSERT INTO notifications")) {
        return { rowCount: 1, rows: [{ id: statement.includes("customer_message") ? "message-notification" : "new-conversation-notification" }] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const database = { async connect() { return client; } };
  const events = [];
  setNotificationSocketServer({
    to(room) {
      return {
        emit(event, payload) {
          events.push({ room, event, payload });
          assert.ok(statements.includes("COMMIT"));
        },
      };
    },
  });

  try {
    await syncConversation("telegram-conversation", {
      channel: "telegram",
      identity: { channel: "telegram", external_id: "telegram-chat-1", metadata: { username: "customer" } },
      customer: { name: "Customer", phone: null, email: null },
      enquiry: { summary: "Hello", requirements: {} },
      messages: [
        {
          id: "external-message-1",
          role: "customer",
          sender_name: "Customer",
          content: "I need help with a property.",
          occurred_at: "2026-01-01T10:00:00.000Z",
        },
        {
          id: "external-message-2",
          role: "customer",
          sender_name: "Customer",
          content: "/human",
          occurred_at: "2026-01-01T10:00:01.000Z",
        },
      ],
    }, { database });
  } finally {
    setNotificationSocketServer(null);
  }

  assert.equal(events.length, 1);
  assert.equal(statements.filter((statement) => statement.startsWith("INSERT INTO notifications") && statement.includes("customer_message")).length, 0);
  assert.equal(events[0].event, "notification:created");
  assert.deepEqual(events[0].payload, {
    notificationIds: ["new-conversation-notification"],
    channel: "telegram",
    kind: "new_conversation",
  });
});

test("live-chat bot replies do not create individual customer-message notifications", async () => {
  const statements = [];
  const client = {
    async query(statement) {
      statements.push(statement);
      if (statement.includes("SELECT c.id, c.lead_id, l.customer_name")) return { rowCount: 0, rows: [] };
      if (statement.includes("SELECT id FROM customers")) return { rowCount: 0, rows: [] };
      if (statement.includes("SELECT id FROM leads WHERE EXISTS")) return { rowCount: 0, rows: [] };
      if (statement.startsWith("INSERT INTO leads")) {
        return { rowCount: 1, rows: [{
          id: "lead-live-chat",
          customer_name: "Customer",
          phone: null,
          email: null,
          property_id: null,
          source: "AI Agent",
          status: "New",
          budget: null,
          requirements: {},
          notes: "",
        }] };
      }
      if (statement.includes("INSERT INTO conversations")) {
        return { rowCount: 1, rows: [{ mode: "ai", version: 1, waiting_for_employee: false }] };
      }
      if (statement.startsWith("INSERT INTO chat_messages")) return { rowCount: 1, rows: [{ id: "message-1" }] };
      if (statement.startsWith("INSERT INTO notifications")) {
        return { rowCount: 1, rows: [{ id: "new-conversation-notification" }] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const database = { async connect() { return client; } };
  const events = [];
  setNotificationSocketServer({
    to(room) {
      return {
        emit(event, payload) {
          events.push({ room, event, payload });
        },
      };
    },
  });

  try {
    await syncConversation("live-chat-bot-conversation", {
      channel: "web",
      identity: { channel: "live_chat", external_id: "live-chat-bot-conversation" },
      customer: { name: "Customer", phone: null, email: null },
      enquiry: { summary: "Property enquiry", requirements: { universal_chat: { state: "COLLECT_NAME" } } },
      messages: [
        {
          id: "bot-flow-customer-message-1",
          role: "customer",
          sender_name: "Customer",
          content: "Hi",
          occurred_at: "2026-12-24T06:25:00.000Z",
        },
        {
          id: "bot-flow-customer-message-2",
          role: "customer",
          sender_name: "Customer",
          content: "Sachein",
          occurred_at: "2026-12-24T06:26:00.000Z",
        },
      ],
    }, { database });
  } finally {
    setNotificationSocketServer(null);
  }

  assert.equal(statements.filter((statement) => (
    statement.startsWith("INSERT INTO notifications") && statement.includes("customer_message")
  )).length, 0);
  assert.ok(events.length > 0);
  assert.ok(events.every(({ payload }) => (
    !payload.notificationIds.includes("message-notification")
  )));
});

test("retries create one CRM callback notification and suppress duplicate customer-message alerts", async () => {
  const statements = [];
  const insertedMessages = new Set();
  const callbackNotifications = new Map();
  let syncCount = 0;
  const client = {
    async query(statement, values = []) {
      statements.push(statement);
      if (statement.includes("SELECT c.id, c.lead_id, l.customer_name")) {
        syncCount += 1;
        return syncCount === 1
          ? { rowCount: 0, rows: [] }
          : { rowCount: 1, rows: [{ id: "haven-callback-conversation", lead_id: "lead-callback", customer_name: "Maya" }] };
      }
      if (statement.includes("SELECT COUNT(*)::int AS total")) return { rowCount: 1, rows: [{ total: 1 }] };
      if (statement.includes("SELECT id FROM customers")) return { rowCount: 0, rows: [] };
      if (statement.includes("SELECT id FROM leads WHERE EXISTS")) return { rowCount: 1, rows: [{ id: "lead-callback" }] };
      if (statement.startsWith("UPDATE leads SET")) {
        return { rowCount: 1, rows: [{
          id: "lead-callback",
          customer_name: "Maya",
          phone: "+919876543210",
          email: "maya@example.test",
          property_id: null,
          source: "AI Agent",
          status: "New",
          budget: null,
          requirements: {},
          notes: "",
        }] };
      }
      if (statement.includes("INSERT INTO conversations")) {
        return { rowCount: 1, rows: [{ mode: "ai", version: 1, waiting_for_employee: false }] };
      }
      if (statement.startsWith("INSERT INTO notifications") && statement.includes("callback_request")) {
        const requestId = values[4];
        if (callbackNotifications.has(requestId)) return { rowCount: 0, rows: [] };
        const notificationId = `callback-notification-${callbackNotifications.size + 1}`;
        callbackNotifications.set(requestId, notificationId);
        return { rowCount: 1, rows: [{ id: notificationId }] };
      }
      if (statement.includes("SELECT id::text FROM notifications WHERE callback_request_id")) {
        return { rowCount: 1, rows: [{ id: callbackNotifications.get(values[0]) }] };
      }
      if (statement.startsWith("INSERT INTO notifications")) {
        return { rowCount: 1, rows: [{ id: "new-conversation-notification" }] };
      }
      if (statement.startsWith("INSERT INTO chat_messages")) {
        const externalId = values[1];
        if (insertedMessages.has(externalId)) return { rowCount: 0, rows: [] };
        insertedMessages.add(externalId);
        return { rowCount: 1, rows: [{ id: "message-1" }] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const database = { async connect() { return client; } };
  const events = [];
  setNotificationSocketServer({
    to(room) {
      return {
        emit(event, payload) {
          events.push({ room, event, payload });
          assert.ok(statements.includes("COMMIT"));
        },
      };
    },
  });
  const payload = {
    channel: "web",
    identity: { channel: "live_chat", external_id: "haven-callback-conversation" },
    customer: { name: "Maya", phone: "+919876543210", email: "maya@example.test" },
    enquiry: {
      summary: "Phone callback requested",
      requirements: {
        callback_requested: true,
        callback_status: "SUBMITTING",
        callback_workflow: {
          request_id: "callback-request-1",
          status: "SUBMITTING",
        },
        callback_enquiry: { request_id: "callback-request-1", status: "PENDING_ASSIGNMENT" },
      },
    },
    messages: [{
      id: "callback-message-1",
      role: "customer",
      sender_name: "Maya",
      content: "I'm interested in a phone call",
      occurred_at: "2026-01-01T10:00:00.000Z",
    }],
  };

  try {
    const draftPayload = {
      ...payload,
      enquiry: {
        ...payload.enquiry,
        requirements: {
          callback_requested: false,
          callback_status: "COLLECTING",
          callback_workflow: {
            request_id: "callback-request-1",
            status: "COLLECTING",
          },
          callback_enquiry: {
            request_id: "callback-request-1",
            status: "COLLECTING",
          },
        },
      },
      messages: [{
        ...payload.messages[0],
        id: "callback-draft-message",
        content: "Phone call",
      }],
    };
    await syncConversation("haven-callback-conversation", draftPayload, { database });
    assert.equal(statements.filter((statement) => (
      statement.startsWith("INSERT INTO notifications") && statement.includes("callback_request")
    )).length, 0);
    assert.equal(events.some(({ payload: eventPayload }) => (
      eventPayload.kind === "callback_request"
    )), false);

    await syncConversation("haven-callback-conversation", payload, { database });
    await syncConversation("haven-callback-conversation", payload, { database });
    assert.equal(callbackNotifications.size, 1);
    assert.equal(events.filter(({ payload: eventPayload }) => (
      eventPayload.kind === "callback_request"
    )).length, 1);
    await syncConversation("haven-callback-conversation", {
      ...payload,
      enquiry: {
        ...payload.enquiry,
        requirements: {
          ...payload.enquiry.requirements,
          callback_enquiry: {
            ...payload.enquiry.requirements.callback_enquiry,
            status: "PENDING_ASSIGNMENT",
          },
        },
      },
    }, { database });
    await syncConversation("haven-callback-conversation", {
      ...payload,
      enquiry: {
        ...payload.enquiry,
        requirements: {
          ...payload.enquiry.requirements,
          callback_enquiry: {
            ...payload.enquiry.requirements.callback_enquiry,
            request_id: "callback-request-2",
          },
        },
      },
      messages: [{
        ...payload.messages[0],
        id: "callback-message-2",
      }],
    }, { database });

    const telegramPayload = {
      ...payload,
      channel: "telegram",
      identity: { channel: "telegram", external_id: "haven-telegram-chat" },
      enquiry: {
        ...payload.enquiry,
        requirements: {
          ...payload.enquiry.requirements,
          callback_workflow: {
            request_id: "telegram-callback-request-1",
            status: "SUBMITTING",
          },
          callback_enquiry: {
            request_id: "telegram-callback-request-1",
            status: "PENDING_ASSIGNMENT",
          },
        },
      },
      messages: [{
        ...payload.messages[0],
        id: "telegram-callback-message-1",
      }],
    };
    const telegramDraft = {
      ...telegramPayload,
      enquiry: {
        ...telegramPayload.enquiry,
        requirements: {
          callback_requested: false,
          callback_status: "SUBMITTING",
          callback_workflow: {
            request_id: "telegram-callback-request-1",
            status: "COLLECTING",
          },
          callback_enquiry: {
            request_id: "telegram-callback-request-1",
            status: "COLLECTING",
          },
        },
      },
      messages: [{
        ...telegramPayload.messages[0],
        id: "telegram-callback-draft",
      }],
    };
    const callbackCountBeforeTelegram = statements.filter((statement) => (
      statement.startsWith("INSERT INTO notifications") && statement.includes("callback_request")
    )).length;
    await syncConversation("haven-telegram-conversation", telegramDraft, { database });
    assert.equal(statements.filter((statement) => (
      statement.startsWith("INSERT INTO notifications") && statement.includes("callback_request")
    )).length, callbackCountBeforeTelegram);
    await syncConversation("haven-telegram-conversation", telegramPayload, { database });
    await syncConversation("haven-telegram-conversation", telegramPayload, { database });
  } finally {
    setNotificationSocketServer(null);
  }

  assert.equal(statements.filter((statement) => (
    statement.startsWith("INSERT INTO notifications") && statement.includes("callback_request")
  )).length, 6);
  assert.equal(callbackNotifications.size, 3);
  const callbackEvents = events.filter(({ payload: eventPayload }) => (
    eventPayload.kind === "callback_request"
  ));
  assert.equal(callbackEvents.length, 3);
  assert.deepEqual(
    callbackEvents.map(({ payload: eventPayload }) => eventPayload.notificationIds[0]),
    ["callback-notification-1", "callback-notification-2", "callback-notification-3"],
  );
  assert.equal(statements.some((statement) => statement.includes("callback_assignment_email_deliveries")), false);
  assert.equal(statements.some((statement) => statement.includes("customer_message")), false);
});

test("a callback marked requested without a stable request reference is rejected", async () => {
  await assert.rejects(
    syncConversation("haven-callback-conversation", {
      channel: "web",
      identity: { channel: "live_chat", external_id: "haven-callback-conversation" },
      customer: { name: "Customer" },
      enquiry: {
        summary: "Phone callback requested",
        requirements: {
          callback_requested: true,
          callback_status: "SUBMITTING",
          callback_workflow: { status: "SUBMITTING" },
          callback_enquiry: { status: "SUBMITTING" },
        },
      },
      messages: [],
    }, { database: { async connect() { throw new Error("Database should not be reached."); } } }),
    (error) => error.code === "CALLBACK_REFERENCE_MISSING" && error.status === 422,
  );
});

test("a callback with conflicting phone and email is saved and flagged without changing either customer", async () => {
  const statements = [];
  const callbackBodies = [];
  const insertedLeadValues = [];
  const events = [];
  const client = {
    async query(statement, values = []) {
      statements.push(statement);
      if (statement.includes("SELECT c.id, c.lead_id, l.customer_name")) {
        return { rowCount: 0, rows: [] };
      }
      if (statement.includes("FROM customers") && statement.includes("RIGHT(")) {
        return { rowCount: 2, rows: [
          { id: "phone-customer", phone_match: true, email_match: false },
          { id: "email-customer", phone_match: false, email_match: true },
        ] };
      }
      if (statement.includes("WHERE callback_request_id = $1") && statement.includes("FOR UPDATE")) {
        return { rowCount: 0, rows: [] };
      }
      if (statement.startsWith("INSERT INTO leads")) {
        insertedLeadValues.push(values);
        return { rowCount: 1, rows: [{
          id: "callback-lead",
          customer_name: "Customer",
          phone: values[2],
          email: values[4],
          property_id: null,
          source: "AI Agent",
          status: "New",
          budget: null,
          requirements: JSON.parse(values[10]),
          notes: "",
        }] };
      }
      if (statement.includes("INSERT INTO conversations")) {
        return { rowCount: 1, rows: [{ mode: "ai", version: 1, waiting_for_employee: false }] };
      }
      if (statement.startsWith("INSERT INTO notifications") && statement.includes("callback_request")) {
        callbackBodies.push(values[1]);
        return { rowCount: 1, rows: [{ id: "callback-notification" }] };
      }
      if (statement.startsWith("INSERT INTO notifications")) {
        return { rowCount: 1, rows: [{ id: "new-conversation-notification" }] };
      }
      if (statement.startsWith("INSERT INTO chat_messages")) {
        return { rowCount: 1, rows: [{ id: "message-1" }] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const database = { async connect() { return client; } };
  setNotificationSocketServer({
    to(room) {
      return {
        emit(event, payload) { events.push({ room, event, payload }); },
      };
    },
  });

  try {
    const result = await syncConversation("callback-conflict-conversation", {
      channel: "web",
      identity: { channel: "live_chat", external_id: "callback-conflict-conversation" },
      customer: { name: "Customer", phone: "+919876543210", email: "customer@example.test" },
      enquiry: {
        summary: "Phone callback requested",
        requirements: {
          callback_requested: true,
          callback_status: "SUBMITTING",
          callback_workflow: { request_id: "callback-conflict-1", status: "SUBMITTING" },
        },
      },
      messages: [{
        id: "callback-conflict-message",
        role: "customer",
        sender_name: "Customer",
        content: "Phone call",
        occurred_at: "2026-01-01T10:00:00.000Z",
      }],
    }, { database });

    assert.equal(result.lead_id, "callback-lead");
  } finally {
    setNotificationSocketServer(null);
  }

  const storedRequirements = JSON.parse(insertedLeadValues[0][10]);
  assert.equal(storedRequirements.customer_identity_conflict.required, true);
  assert.equal(storedRequirements.customer_identity_conflict.status, "review_required");
  assert.equal(callbackBodies.length, 1);
  assert.match(callbackBodies[0], /admin review/);
  assert.equal(statements.some((statement) => statement.startsWith("UPDATE customers SET")), false);
  assert.equal(statements.some((statement) => statement.includes("INSERT INTO notifications") && statement.includes("'new_lead'")), false);
  assert.equal(events.filter(({ payload }) => payload.kind === "callback_request").length, 1);
});
