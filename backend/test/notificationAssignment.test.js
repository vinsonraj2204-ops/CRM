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

function fakeDatabase(
  ownerId,
  responseStatus = "Pending",
  controlMode = "human",
  kind = "customer_assistance",
  {
    leadAssignmentExists = true,
    notificationLeadId = "lead-1",
    visitLeadId = "lead-1",
    openCallback = null,
    conversationAssignedTo = ownerId,
    visitAssignedTo = ownerId,
  } = {},
) {
  const statements = [];
  const insertedMessages = new Map();
  const emailDeliveryKeys = new Set();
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
            lead_id: notificationLeadId || visitLeadId,
            visit_assigned_to: visitAssignedTo,
          }],
        };
      }
      if (statement.includes("SELECT c.channel, c.lead_id, c.control_mode")) {
        return {
          rowCount: 1,
          rows: [{
            channel: "telegram",
            lead_id: "lead-1",
            control_mode: controlMode,
            control_version: 3,
            waiting_for_employee: false,
            assigned_to: conversationAssignedTo,
            assigned_to_name: "Current Employee",
          }],
        };
      }
      if (statement.includes("SELECT callback.id::text, callback.lead_id")) {
        return openCallback
          ? { rowCount: 1, rows: [openCallback] }
          : { rowCount: 0, rows: [] };
      }
      if (statement.includes("SELECT id, display_name, email FROM users")) {
        return { rowCount: 1, rows: [{ id: nextEmployeeId, display_name: "Maya Chen", email: "maya@example.com" }] };
      }
      if (statement.startsWith("UPDATE leads") && statement.includes("SET assigned_to = $2")) {
        return { rowCount: leadAssignmentExists ? 1 : 0, rows: [] };
      }
      if (statement.includes("SELECT n.id, n.lead_id, n.assigned_to, n.conversation_id, n.callback_request_id")) {
        return { rowCount: 1, rows: [{
          id: values[0],
          assigned_to: nextEmployeeId,
          conversation_id: conversationId,
          callback_request_id: "callback-request-1",
          customer_name: "Customer One",
          customer_email: "customer@example.com",
          customer_phone: "+919876543210",
          requirements: {
            location: "Porur",
            callback_enquiry: {
              preferred_callback: {
                date: "2026-12-24",
                time: "3:00 PM",
                timezone: "Asia/Kolkata",
              },
            },
          },
          employee_name: "Maya Chen",
          employee_email: "maya@example.com",
        }] };
      }
      if (statement.startsWith("INSERT INTO callback_assignment_email_deliveries")) {
        const key = values[5];
        if (emailDeliveryKeys.has(key)) return { rowCount: 0, rows: [] };
        emailDeliveryKeys.add(key);
        return { rowCount: 1, rows: [{ id: String(emailDeliveryKeys.size) }] };
      }
      if (statement.startsWith("INSERT INTO chat_messages")) {
        if (insertedMessages.has(values[1])) return { rowCount: 0, rows: [] };
        const isCallbackAssignment = statement.includes("'assistant', NULL, 'HAVEN Real Estate'");
        const message = {
          id: "109",
          content: isCallbackAssignment ? values[2] : values[5],
          ...(isCallbackAssignment ? { delivery_status: values[4] ? "queued" : "sent" } : {}),
        };
        insertedMessages.set(values[1], message);
        return { rowCount: 1, rows: [message] };
      }
      if (statement.includes("SELECT id::text, content, delivery_status")) {
        const message = insertedMessages.get(values[0]);
        return message
          ? { rowCount: 1, rows: [message] }
          : { rowCount: 0, rows: [] };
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

test("callback assignment queues one HAVEN notice in the existing customer conversation", async () => {
  const database = fakeDatabase(null, "Pending", "ai", "callback_request");

  const options = {
    actor: { id: currentEmployeeId, display_name: "CRM Administrator", role: "admin" },
    actorId: currentEmployeeId,
    database,
  };
  const result = await assignNotification(notificationId, nextEmployeeId, options);
  const retryResult = await assignNotification(notificationId, nextEmployeeId, options);

  const insertedMessages = database.statements.filter(({ statement }) => (
    statement.startsWith("INSERT INTO chat_messages")
  ));
  assert.equal(result.conversation_id, conversationId);
  assert.equal(insertedMessages.length, 2);
  assert.equal(insertedMessages[0].values[0], conversationId);
  assert.match(insertedMessages[0].statement, /'assistant', NULL, 'HAVEN Real Estate'/);
  assert.match(insertedMessages[0].values[2], /callback request has been assigned to Maya Chen/);
  assert.doesNotMatch(insertedMessages[0].values[2], /CRM Administrator/);
  assert.match(insertedMessages[0].values[2], /Our colleague will follow up with you about your requested callback time/);
  assert.match(insertedMessages[0].values[2], /requested callback time is 24 December 2026, 3:00 PM IST/);
  assert.match(insertedMessages[0].values[2], /has not yet been confirmed/);
  assert.equal(insertedMessages[0].values[1], `crm:haven-callback:${notificationId}:${nextEmployeeId}`);
  assert.equal(insertedMessages[0].values[1], insertedMessages[1].values[1]);
  assert.equal(insertedMessages[0].values[4], true);
  assert.match(insertedMessages[0].statement, /CASE WHEN \$5 THEN 'queued' ELSE 'sent' END/);
  assert.equal(result.notification_messages.length, 1);
  assert.equal(result.notification_messages[0].id, "109");
  assert.equal(result.notification_messages[0].content, insertedMessages[0].values[2]);
  assert.equal(retryResult.notification_messages[0].id, result.notification_messages[0].id);
  assert.ok(database.statements.some(({ statement, values }) => (
    statement.includes("control_mode = CASE WHEN $4 THEN 'human' ELSE control_mode END")
    && values[3] === false
  )));
  const leadAssignments = database.statements.filter(({ statement }) => (
    statement.startsWith("UPDATE leads") && statement.includes("SET assigned_to = $2")
  ));
  assert.deepEqual(leadAssignments.map(({ values }) => values), [
    ["lead-1", nextEmployeeId],
    ["lead-1", nextEmployeeId],
  ]);
  assert.ok(leadAssignments.every(({ statement }) => statement.includes("assigned_at = CASE")));
  const emailQueueInserts = database.statements.filter(({ statement }) => (
    statement.startsWith("INSERT INTO callback_assignment_email_deliveries")
  ));
  assert.equal(emailQueueInserts.length, 4);
  assert.ok(emailQueueInserts.every(({ statement }) => statement.includes("ON CONFLICT")));
  const customerAssignmentEmail = emailQueueInserts
    .map(({ values }) => ({ recipientType: values[2], payload: JSON.parse(values[4]) }))
    .find(({ recipientType }) => recipientType === "customer");
  assert.match(customerAssignmentEmail.payload.text, /Maya Chen has been assigned/);
  assert.doesNotMatch(customerAssignmentEmail.payload.text, /CRM Administrator/);
});

test("site visit assignment updates the linked lead owner", async () => {
  const database = fakeDatabase(null, "Pending", "human", "site_visit", {
    notificationLeadId: null,
    visitLeadId: "lead-1",
  });

  await assignNotification(notificationId, nextEmployeeId, {
    actor: { id: nextEmployeeId, display_name: "Maya Chen", role: "employee" },
    actorId: nextEmployeeId,
    database,
  });

  const leadAssignment = database.statements.find(({ statement }) => (
    statement.startsWith("UPDATE leads") && statement.includes("SET assigned_to = $2")
  ));
  assert.ok(leadAssignment);
  assert.deepEqual(leadAssignment.values, ["lead-1", nextEmployeeId]);
  assert.match(leadAssignment.statement, /assigned_at = CASE/);
  assert.ok(database.statements.some(({ statement }) => statement.includes("UPDATE site_visits")));
  const notificationLookup = database.statements.find(({ statement }) => (
    statement.includes("SELECT n.id, n.kind")
  ));
  assert.match(notificationLookup.statement, /COALESCE\(n\.lead_id, v\.lead_id\) AS lead_id/);
});

test("assigning a new-message notification also assigns and emails its open callback once", async () => {
  const callbackNotificationId = "callback-notification-77";
  const database = fakeDatabase(null, "Pending", "ai", "customer_message", {
    openCallback: {
      id: callbackNotificationId,
      lead_id: "lead-1",
      assigned_to: null,
      conversation_id: conversationId,
      callback_request_id: "callback-request-77",
      callback_confirmed_at: null,
      response_status: "Pending",
      requirements: {
        location: "Porur",
        callback_enquiry: {
          preferred_callback: {
            date: "2026-12-26",
            time: "11:00",
            timezone: "Asia/Kolkata",
          },
        },
      },
    },
  });
  const options = {
    actor: { id: currentEmployeeId, display_name: "CRM Administrator", role: "admin" },
    actorId: currentEmployeeId,
    database,
  };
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
    await assignNotification(notificationId, nextEmployeeId, options);
    await assignNotification(notificationId, nextEmployeeId, options);
  } finally {
    setNotificationSocketServer(null);
  }

  const callbackAssignment = database.statements.filter(({ statement, values }) => (
    statement.startsWith("UPDATE notifications")
    && statement.includes("SET assigned_to = $2")
    && values[0] === callbackNotificationId
  ));
  assert.equal(callbackAssignment.length, 2);
  const leadAssignments = database.statements.filter(({ statement }) => (
    statement.startsWith("UPDATE leads") && statement.includes("SET assigned_to = $2")
  ));
  assert.deepEqual(leadAssignments.map(({ values }) => values), [
    ["lead-1", nextEmployeeId],
    ["lead-1", nextEmployeeId],
  ]);
  const emailQueues = database.statements.filter(({ statement, values }) => (
    statement.includes("SELECT n.id, n.lead_id, n.assigned_to, n.conversation_id, n.callback_request_id")
    && values[0] === callbackNotificationId
  ));
  assert.equal(emailQueues.length, 2);
  const deliveryInserts = database.statements.filter(({ statement }) => (
    statement.startsWith("INSERT INTO callback_assignment_email_deliveries")
  ));
  assert.equal(deliveryInserts.length, 4);
  assert.ok(deliveryInserts.every(({ values }) => values[0] === callbackNotificationId));
  assert.equal(new Set(deliveryInserts.map(({ values }) => values[5])).size, 2);
  const callbackMessages = database.statements.filter(({ statement, values }) => (
    statement.startsWith("INSERT INTO chat_messages")
    && values[1] === `crm:haven-callback:${callbackNotificationId}:${nextEmployeeId}`
  ));
  assert.equal(callbackMessages.length, 2);
  assert.ok(events.some(({ event, payload }) => (
    event === "notification:updated"
    && payload.notificationId === callbackNotificationId
  )));
});

test("an open callback can be assigned independently of the conversation owner", async () => {
  const callbackNotificationId = "callback-notification-88";
  const database = fakeDatabase(null, "Pending", "human", "customer_message", {
    visitAssignedTo: null,
    conversationAssignedTo: currentEmployeeId,
    openCallback: {
      id: callbackNotificationId,
      lead_id: "lead-1",
      assigned_to: null,
      conversation_id: conversationId,
      callback_request_id: "callback-request-88",
      callback_confirmed_at: null,
      response_status: "Pending",
      requirements: {
        callback_enquiry: {
          preferred_callback: {
            date: "2026-12-27",
            time: "1:30 PM",
            timezone: "Asia/Kolkata",
          },
        },
      },
    },
  });

  await assignNotification(notificationId, nextEmployeeId, {
    actor: { id: currentEmployeeId, display_name: "CRM Administrator", role: "admin" },
    actorId: currentEmployeeId,
    database,
  });

  const leadAssignment = database.statements.find(({ statement }) => (
    statement.startsWith("UPDATE leads") && statement.includes("SET assigned_to = $2")
  ));
  assert.deepEqual(leadAssignment.values, ["lead-1", nextEmployeeId]);
  const callbackAssignment = database.statements.find(({ statement, values }) => (
    statement.startsWith("UPDATE notifications")
    && statement.includes("SET assigned_to = $2")
    && values[0] === callbackNotificationId
  ));
  assert.ok(callbackAssignment);
  const callbackMessage = database.statements.find(({ statement, values }) => (
    statement.startsWith("INSERT INTO chat_messages")
    && values[1] === `crm:haven-callback:${callbackNotificationId}:${nextEmployeeId}`
  ));
  assert.ok(callbackMessage);
  assert.match(callbackMessage.values[2], /assigned to Maya Chen/);
});

test("callback notification assignment rolls back if its exact linked lead is missing", async () => {
  const database = fakeDatabase(null, "Pending", "ai", "callback_request", {
    leadAssignmentExists: false,
  });

  await assert.rejects(
    assignNotification(notificationId, nextEmployeeId, {
      actor: { id: nextEmployeeId, display_name: "Maya Chen", role: "employee" },
      actorId: nextEmployeeId,
      database,
    }),
    (error) => error.code === "CALLBACK_LEAD_ASSIGNMENT_FAILED",
  );

  assert.ok(database.statements.some(({ statement }) => (
    statement.startsWith("UPDATE leads") && statement.includes("SET assigned_to = $2")
  )));
  assert.equal(database.statements.some(({ statement }) => statement.startsWith("INSERT INTO chat_messages")), false);
  assert.equal(database.statements.at(-1).statement, "ROLLBACK");
});

test("callback notification assignment rejects a mismatched conversation-to-lead link", async () => {
  const database = fakeDatabase(null, "Pending", "ai", "callback_request");
  const conversationLookup = database.statements;
  const originalConnect = database.connect;
  database.connect = async () => {
    const client = await originalConnect();
    const originalQuery = client.query;
    client.query = async (statement, values = []) => {
      const result = await originalQuery(statement, values);
      if (statement.includes("SELECT c.channel, c.lead_id")) {
        return { rowCount: 1, rows: [{ ...result.rows[0], lead_id: "different-lead" }] };
      }
      return result;
    };
    return client;
  };

  await assert.rejects(
    assignNotification(notificationId, nextEmployeeId, {
      actor: { id: nextEmployeeId, display_name: "Maya Chen", role: "employee" },
      actorId: nextEmployeeId,
      database,
    }),
    (error) => error.code === "CALLBACK_LEAD_LINK_MISMATCH",
  );

  assert.equal(conversationLookup.some(({ statement }) => (
    statement.startsWith("UPDATE leads") && statement.includes("SET assigned_to = $2")
  )), false);
  assert.equal(conversationLookup.at(-1).statement, "ROLLBACK");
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
      content: "Your HAVEN conversation is now assigned to Maya Chen.",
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
