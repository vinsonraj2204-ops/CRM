import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";

const {
  addConversationReply,
  getCommunicationMessages,
  getEmailMessageForRetry,
  listCommunicationConversations,
  listEmailHistory,
  listNotifications,
} = await import("../src/services/communicationService.js");
const { pool } = await import("../src/db/pool.js");

const conversationId = "telegram-conversation";
const assignedEmployeeId = "809f345d-7dc7-4e16-84d2-8e27dbecf2a0";
const previousEmployeeId = "ef6539ad-22c4-4fd0-b662-e8bb1f83e64f";

test("callback requests are returned first with contact, location, and requested time fields", async () => {
  const queries = [];
  const originalQuery = pool.query;
  pool.query = async (statement) => {
    queries.push(statement);
    if (statement.includes("AS unread_count")) {
      return { rows: [{ unread_count: 0 }] };
    }
    if (statement.includes("AS pending_count")) {
      return { rows: [{ pending_count: 0 }] };
    }
    return { rows: [] };
  };
  try {
    await listNotifications();
  } finally {
    pool.query = originalQuery;
  }

  const listingQuery = queries.find((statement) => statement.includes("FROM notifications n"));
  assert.match(listingQuery, /ORDER BY CASE WHEN n\.kind = 'callback_request' THEN 0 ELSE 1 END/);
  assert.match(listingQuery, /AS callback_location/);
  assert.match(listingQuery, /AS requested_callback_at/);
  assert.match(listingQuery, /l\.customer_name, l\.phone, l\.email/);
});

function fakeDatabase({ assignedTo, actor }) {
  const statements = [];
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("FROM conversations WHERE id = $1 FOR UPDATE")) {
        return {
          rowCount: 1,
          rows: [{
            id: conversationId,
            channel: "telegram",
            control_mode: "human",
            waiting_for_employee: false,
            assigned_to: assignedTo,
          }],
        };
      }
      if (statement.includes("FROM users") && statement.includes("FOR SHARE")) {
        return { rowCount: actor ? 1 : 0, rows: actor ? [actor] : [] };
      }
      if (statement.startsWith("INSERT INTO chat_messages")) {
        return {
          rowCount: 1,
          rows: [{
            id: "901",
            role: "employee",
            sender_id: values[2],
            sender_name: values[3],
            content: values[4],
            delivery_status: "queued",
            occurred_at: "2026-12-18T00:00:00.000Z",
          }],
        };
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

test("non-email conversation listings do not depend on email-only conversation columns", async () => {
  const originalQuery = pool.query;
  const statements = [];
  pool.query = async (statement) => {
    statements.push(statement);
    return { rowCount: 0, rows: [] };
  };
  try {
    await listCommunicationConversations({ channel: "live_chat" });
    await listCommunicationConversations({ channel: "telegram" });
    const conversationQueries = statements.filter((statement) => statement.includes("FROM conversations c"));
    assert.equal(conversationQueries.length, 2);
    for (const statement of conversationQueries) {
      assert.equal(statement.includes("c.customer_id"), false);
      assert.equal(statement.includes("c.email_address"), false);
      assert.match(statement, /c\.channel = \$1/);
    }
  } finally {
    pool.query = originalQuery;
  }
});

test("non-email message histories do not depend on email-only conversation columns", async () => {
  const originalConnect = pool.connect;
  for (const channel of ["live_chat", "telegram"]) {
    const statements = [];
    pool.connect = async () => ({
      async query(statement) {
        statements.push(statement);
        if (statement.includes("FROM conversations c LEFT JOIN leads l")) {
          return {
            rowCount: 1,
            rows: [{
              id: `${channel}-conversation`,
              channel,
              lead_id: "lead-id",
              control_mode: "ai",
              waiting_for_employee: false,
              assigned_to: null,
            }],
          };
        }
        return { rowCount: 0, rows: [] };
      },
      release() {},
    });
    try {
      await getCommunicationMessages(`${channel}-conversation`);
      const conversationQuery = statements.find((statement) => statement.includes("FROM conversations c LEFT JOIN leads l"));
      assert.ok(conversationQuery);
      assert.equal(conversationQuery.includes("c.customer_id"), false);
      assert.equal(conversationQuery.includes("c.email_address"), false);
    } finally {
      pool.connect = originalConnect;
    }
  }
});

test("employee message history prefers the authenticated sender profile over a stale saved name", async () => {
  const originalConnect = pool.connect;
  pool.connect = async () => ({
    async query(statement) {
      if (statement.includes("FROM conversations c LEFT JOIN leads l")) {
        return {
          rowCount: 1,
          rows: [{
            id: conversationId,
            channel: "live_chat",
            lead_id: "lead-id",
            control_mode: "human",
            waiting_for_employee: false,
            assigned_to: assignedEmployeeId,
          }],
        };
      }
      if (statement.includes("SELECT message.id::text, message.role")) {
        return {
          rowCount: 1,
          rows: [{
            id: "902",
            role: "employee",
            sender_id: assignedEmployeeId,
            sender_name: "Vinson Raj",
            sender_display_name: "Daniel Chen",
            sender_profile_image_url: null,
            content: "Hello",
            delivery_status: "sent",
            occurred_at: "2026-12-18T00:00:00.000Z",
            read_at: null,
            metadata: {},
          }],
        };
      }
      if (statement.includes("FROM conversation_control_events")) return { rowCount: 0, rows: [] };
      return { rowCount: 1, rows: [] };
    },
    release() {},
  });

  try {
    const result = await getCommunicationMessages(conversationId);
    assert.equal(result.messages[0].sender_id, assignedEmployeeId);
    assert.equal(result.messages[0].sender_name, "Daniel Chen");
    assert.equal("sender_display_name" in result.messages[0], false);
  } finally {
    pool.connect = originalConnect;
  }
});

test("assigned employee replies are stored with database-resolved sender identity", async () => {
  const database = fakeDatabase({
    assignedTo: assignedEmployeeId,
    actor: {
      id: assignedEmployeeId,
      display_name: "Daniel Chen",
      role: "employee",
      profile_image_url: "https://crm.example.test/daniel.png",
    },
  });
  const originalConnect = pool.connect;
  pool.connect = database.connect;

  try {
    const result = await addConversationReply(
      conversationId,
      { id: assignedEmployeeId, display_name: "incorrect login name", role: "employee" },
      "Hello",
    );

    assert.equal(result.message.sender_id, assignedEmployeeId);
    assert.equal(result.message.sender_name, "Daniel Chen");
    assert.equal(result.message.sender_profile_image_url, "https://crm.example.test/daniel.png");
    const insert = database.statements.find(({ statement }) => statement.startsWith("INSERT INTO chat_messages"));
    assert.match(insert.statement, /sender_id/);
    assert.equal(insert.values[2], assignedEmployeeId);
    assert.equal(insert.values[3], "Daniel Chen");
  } finally {
    pool.connect = originalConnect;
  }
});

test("admins can reply to human-owned conversations without replacing their assignee", async () => {
  const database = fakeDatabase({
    assignedTo: previousEmployeeId,
    actor: {
      id: assignedEmployeeId,
      display_name: "CRM Administrator",
      role: "admin",
      profile_image_url: null,
    },
  });
  const originalConnect = pool.connect;
  pool.connect = database.connect;

  try {
    const result = await addConversationReply(
      conversationId,
      { id: assignedEmployeeId, display_name: "stale name", role: "admin" },
      "Admin reply",
    );

    assert.equal(result.message.sender_id, assignedEmployeeId);
    assert.equal(result.message.sender_name, "CRM Administrator");
    assert.equal(result.conversation.assigned_to, previousEmployeeId);
    assert.equal(
      database.statements.some(({ statement }) => statement.startsWith("UPDATE conversations")),
      false,
    );
  } finally {
    pool.connect = originalConnect;
  }
});

test("an employee not assigned to a conversation is still denied", async () => {
  const database = fakeDatabase({
    assignedTo: previousEmployeeId,
    actor: {
      id: assignedEmployeeId,
      display_name: "Daniel Chen",
      role: "employee",
      profile_image_url: null,
    },
  });
  const originalConnect = pool.connect;
  pool.connect = database.connect;

  try {
    await assert.rejects(
      addConversationReply(
        conversationId,
        { id: assignedEmployeeId, display_name: "Daniel Chen", role: "employee" },
        "Not authorized",
      ),
      (error) => error.code === "CONVERSATION_ALREADY_ASSIGNED",
    );
    assert.equal(
      database.statements.some(({ statement }) => statement.startsWith("INSERT INTO chat_messages")),
      false,
    );
  } finally {
    pool.connect = originalConnect;
  }
});

test("email history filters include email-only customer associations and accurate direction", async () => {
  let captured;
  const result = await listEmailHistory({
    q: "Customer Two",
    direction: "received",
    status: "received",
    page: 2,
    limit: 30,
  }, {
    database: {
      async query(statement, values) {
        captured = { statement, values };
        return {
          rows: [{
            id: "902",
            direction: "received",
            role: "customer",
            customer_id: "customer-2",
            customer_name: "Customer Two",
            content: "Question about the property",
            total_count: 31,
          }],
        };
      },
    },
  });

  assert.equal(result.total, 31);
  assert.equal(result.emails[0].customer_id, "customer-2");
  assert.match(captured.statement, /LEFT JOIN customers customer ON customer\.id = conversation\.customer_id/);
  assert.match(captured.statement, /message\.role = 'customer'/);
  assert.deepEqual(captured.values, ["%Customer Two%", 30, 30]);
});

test("email retry access is limited to the original sender or an administrator", async () => {
  const database = {
    async query() {
      return {
        rowCount: 1,
        rows: [{
          id: "902",
          conversation_id: "email-conversation",
          role: "employee",
          sender_id: "employee-1",
          content: "Follow-up",
          delivery_status: "failed",
          metadata: { email: { recipient: "customer@example.com", subject: "Follow-up" } },
          channel: "email",
        }],
      };
    },
  };

  const retry = await getEmailMessageForRetry("902", { id: "employee-1", role: "employee" }, { database });
  assert.equal(retry.recipient, "customer@example.com");
  assert.equal(retry.subject, "Follow-up");
  await assert.rejects(
    getEmailMessageForRetry("902", { id: "employee-2", role: "employee" }, { database }),
    (error) => error.code === "FORBIDDEN",
  );
  const adminRetry = await getEmailMessageForRetry("902", { id: "admin-1", role: "admin" }, { database });
  assert.equal(adminRetry.messageId, "902");
});
