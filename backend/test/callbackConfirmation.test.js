import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";
process.env.CRM_INTEGRATION_TOKEN ||= "unit-test-crm-integration-token-at-least-thirty-two";
process.env.CRM_WEB_URL ||= "https://crm.example.test";
process.env.HAVEN_EMAIL_FROM ||= "HAVEN Real Estate <haven@example.test>";
process.env.HAVEN_LOGO_URL ||= "https://haven.example.test/assets/haven-logo.png";

const { confirmCallbackTime } = await import("../src/services/communicationService.js");

function confirmationDatabase({ assignedTo = "employee-1" } = {}) {
  const messages = new Map();
  const deliveries = new Set();
  const queryCalls = [];
  let confirmedAt = null;
  const client = {
    async query(statement, values = []) {
      queryCalls.push({ statement, values });
      if (statement.includes("SELECT n.id, n.assigned_to, n.conversation_id, n.callback_request_id,")
          && statement.includes("l.customer_name, l.requirements")) {
        return { rowCount: 1, rows: [{
          id: "notification-1",
          assigned_to: assignedTo,
          conversation_id: "conversation-1",
          callback_request_id: "callback-1",
          callback_confirmed_at: confirmedAt,
          customer_name: "Bachan",
          requirements: {
            callback_enquiry: {
              preferred_callback: {
                date: "2026-12-26",
                time: "11:00",
                timezone: "Asia/Kolkata",
              },
            },
          },
        }] };
      }
      if (statement.includes("SELECT n.id, n.assigned_to, n.conversation_id, n.callback_request_id,")
          && statement.includes("l.email AS customer_email")) {
        return { rowCount: 1, rows: [{
          id: "notification-1",
          assigned_to: assignedTo,
          conversation_id: "conversation-1",
          callback_request_id: "callback-1",
          callback_confirmed_at: confirmedAt,
          customer_name: "Bachan",
          customer_email: "bachan@example.test",
          employee_name: "Sam",
          employee_email: "sam@example.test",
          requirements: {
            callback_enquiry: {
              preferred_callback: {
                date: "2026-12-26",
                time: "11:00",
                timezone: "Asia/Kolkata",
              },
            },
          },
        }] };
      }
      if (statement.includes("SELECT id, display_name FROM users")) {
        return { rowCount: 1, rows: [{ id: assignedTo, display_name: "Sam" }] };
      }
      if (statement.startsWith("UPDATE notifications")) {
        confirmedAt ||= "2026-12-24T05:30:00.000Z";
        return { rowCount: 1, rows: [] };
      }
      if (statement.startsWith("INSERT INTO chat_messages")) {
        if (messages.has(values[1])) return { rowCount: 0, rows: [] };
        messages.set(values[1], values);
        return { rowCount: 1, rows: [] };
      }
      if (statement.includes("INSERT INTO callback_assignment_email_deliveries")) {
        const key = values[4];
        if (deliveries.has(key)) return { rowCount: 0, rows: [] };
        deliveries.add(key);
        return { rowCount: 1, rows: [{ id: "delivery-1" }] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  return {
    messages,
    deliveries,
    queryCalls,
    async connect() { return client; },
  };
}

test("assigned employee confirmation updates the same chat and queues one confirmation email", async () => {
  const database = confirmationDatabase();
  const actor = { id: "employee-1", role: "employee" };

  const result = await confirmCallbackTime("notification-1", { actor, database });

  assert.equal(result.conversation_id, "conversation-1");
  assert.equal(result.requested_callback_date, "2026-12-26");
  const messages = [...database.messages.values()];
  assert.equal(messages.length, 1);
  assert.equal(messages[0][0], "conversation-1");
  assert.equal(messages[0][4], "Your call on 26 December 2026, 11:00 AM IST is confirmed with Sam.");
  const emailInsert = database.queryCalls.find(({ statement }) => (
    statement.includes("INSERT INTO callback_assignment_email_deliveries")
  ));
  assert.ok(emailInsert);
  assert.match(emailInsert.statement, /'customer_confirmation'/);
  const customerEmail = JSON.parse(emailInsert.values[3]);
  assert.match(customerEmail.text, /Your call on 26 December 2026, 11:00 AM IST is confirmed with Sam\./);
  assert.match(customerEmail.html, /src="https:\/\/haven\.example\.test\/assets\/haven-logo\.png"/);
  assert.doesNotMatch(customerEmail.text, /crm\.example\.test|conversation_id=/);
  assert.doesNotMatch(customerEmail.html, /crm\.example\.test|conversation_id=/);

  await confirmCallbackTime("notification-1", { actor, database });
  assert.equal(database.messages.size, 1);
  assert.equal(database.deliveries.size, 1);
});

test("callback time cannot be confirmed before assignment", async () => {
  const database = confirmationDatabase({ assignedTo: null });
  await assert.rejects(
    confirmCallbackTime("notification-1", {
      actor: { id: "employee-1", role: "employee" },
      database,
    }),
    (error) => error.code === "CALLBACK_NOT_ASSIGNED",
  );
  assert.ok(database.queryCalls.some(({ statement }) => statement === "ROLLBACK"));
});
