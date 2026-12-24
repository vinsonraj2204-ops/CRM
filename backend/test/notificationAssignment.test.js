import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";
process.env.CRM_INTEGRATION_TOKEN ||= "unit-test-crm-integration-token-at-least-thirty-two";
process.env.CRM_WEB_URL ||= "https://crm.example.test";
process.env.HAVEN_EMAIL_FROM ||= "HAVEN Real Estate <haven@example.test>";

const { assignNotification } = await import("../src/services/communicationService.js");
const { setNotificationSocketServer } = await import("../src/services/notificationSocket.js");

const notificationId = "42";
const siteVisitId = "c07b7fda-6652-4c4a-9c7d-41c07912e7b0";
const conversationId = "haven-conversation";
const currentEmployeeId = "809f345d-7dc7-4e16-84d2-8e27dbecf2a0";
const nextEmployeeId = "ef6539ad-22c4-4fd0-b662-e8bb1f83e64f";

function fakeDatabase(ownerId, responseStatus = "Pending", controlMode = "human", kind = "customer_assistance") {
  const statements = [];
  const insertedMessageIds = new Set();
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("SELECT n.id, n.kind")) {
        return {
          rowCount: 1,
          rows: [{
            id: notificationId,
            kind,
            callback_request_id: kind === "callback_request" ? "callback-request-1" : null,
            requirements: kind === "callback_request" ? {
              callback_enquiry: {
                preferred_callback: {
                  date: "2026-12-24",
                  time: "3:00 PM",
                  timezone: "Asia/Kolkata",
                },
              },
            } : {},
            assigned_to: ownerId,
            site_visit_id: siteVisitId,
            conversation_id: conversationId,
            response_status: responseStatus,
            lead_id: "lead-1",
            visit_assigned_to: ownerId,
          }],
        };
      }
      if (statement.includes("SELECT c.channel, c.control_mode")) {
        return {
          rowCount: 1,
          rows: [{
            channel: "telegram",
            control_mode: controlMode,
            control_version: 3,
            waiting_for_employee: false,
            assigned_to: ownerId,
            assigned_to_name: "Current Employee",
          }],
        };
      }
      if (statement.includes("SELECT id, display_name, email FROM users")) {
        return { rowCount: 1, rows: [{ id: nextEmployeeId, display_name: "Maya Chen", email: "maya@example.com" }] };
      }
      if (statement.startsWith("INSERT INTO chat_messages")) {
        if (insertedMessageIds.has(values[1])) return { rowCount: 0, rows: [] };
        insertedMessageIds.add(values[1]);
        return { rowCount: 1, rows: [{ id: "109", content: values[5] }] };
      }
      if (statement.includes("INSERT INTO conversation_control_events")) {
        return { rowCount: 1, rows: [{ id: "3", created_at: "2026-12-17T00:00:00.000Z" }] };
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

test("notification assignment refuses to replace an employee without explicit reassignment", async () => {
  const database = fakeDatabase(currentEmployeeId);

  await assert.rejects(
    assignNotification(notificationId, nextEmployeeId, {
      actor: { id: nextEmployeeId, display_name: "Maya Chen", role: "employee" },
      actorId: nextEmployeeId,
      database,
    }),
    (error) => error.code === "CONVERSATION_ALREADY_ASSIGNED",
  );

  assert.equal(database.statements.some(({ statement }) => statement.startsWith("UPDATE notifications")), false);
  assert.equal(database.statements.at(-1).statement, "ROLLBACK");
});

test("callback assignment adds an employee message to the existing customer conversation", async () => {
  const database = fakeDatabase(null, "Pending", "ai", "callback_request");

  const options = {
    actor: { id: nextEmployeeId, display_name: "Maya Chen", role: "employee" },
    actorId: nextEmployeeId,
    database,
  };
  const result = await assignNotification(notificationId, nextEmployeeId, options);
  await assignNotification(notificationId, nextEmployeeId, options);

  const insertedMessages = database.statements.filter(({ statement }) => (
    statement.startsWith("INSERT INTO chat_messages")
  ));
  assert.equal(result.conversation_id, conversationId);
  assert.equal(insertedMessages.length, 2);
  assert.equal(insertedMessages[0].values[0], conversationId);
  assert.match(insertedMessages[0].values[4], /Maya Chen has been assigned to assist you/);
  assert.match(insertedMessages[0].values[4], /requested callback time is 2026-12-24 at 3:00 PM/);
  assert.match(insertedMessages[0].values[4], /has not yet been confirmed/);
  assert.equal(insertedMessages[0].values[1], `crm:haven-callback:${notificationId}:${nextEmployeeId}`);
  assert.equal(insertedMessages[0].values[1], insertedMessages[1].values[1]);
});

test("explicit notification reassignment updates the booking owner and preserves its conversation", async () => {
  const database = fakeDatabase(currentEmployeeId);

  const result = await assignNotification(notificationId, nextEmployeeId, {
  actor: { id: currentEmployeeId, display_name: "Administrator", role: "admin" },
  actorId: currentEmployeeId,
    reassign: true,
    database,
  });

  assert.deepEqual(result, {
    id: notificationId,
    conversation_id: conversationId,
    assigned_to: nextEmployeeId,
    assigned_to_name: "Maya Chen",
    response_status: "Assigned",
    notification_message: {
      id: "109",
      content: "Your ShinecoreX conversation is now assigned to Maya Chen.",
      event_type: "reassigned",
    },
  });
  assert.ok(database.statements.some(({ statement }) => statement.includes("UPDATE site_visits")));
  assert.ok(database.statements.some(({ statement }) => statement.includes("UPDATE conversations SET assigned_to")));
  assert.ok(database.statements.some(({ statement }) => statement.includes("INSERT INTO site_visit_history")));
  const notificationUpdate = database.statements.find(({ statement }) => statement.startsWith("UPDATE notifications"));
  assert.match(notificationUpdate.statement, /acknowledged_at = CASE WHEN \$3 THEN/);
  assert.equal(notificationUpdate.values[2], false);
  assert.equal(database.statements.at(-1).statement, "COMMIT");
});

test("notification takeover records human ownership and queues a customer notice", async () => {
  const database = fakeDatabase(null, "Pending", "ai");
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

  let result;
  try {
    result = await assignNotification(notificationId, nextEmployeeId, {
      actor: { id: nextEmployeeId, display_name: "Maya Chen", role: "employee" },
      actorId: nextEmployeeId,
      takeover: true,
      database,
    });
  } finally {
    setNotificationSocketServer(null);
  }

  assert.equal(result.notification_message.id, "109");
  assert.equal(result.notification_message.event_type, "employee_takeover");
  assert.match(result.notification_message.content, /Maya Chen/);
  assert.ok(database.statements.some(({ statement }) => statement.includes("INSERT INTO conversation_control_events")));
  assert.ok(database.statements.some(({ statement }) => statement.includes("UPDATE conversations SET assigned_to")));
  assert.deepEqual(events, [{
    room: "crm-notification-employees",
    event: "notification:acknowledged",
    payload: { notificationId },
  }]);
});
