import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";
process.env.CRM_INTEGRATION_TOKEN ||= "unit-test-crm-integration-token-at-least-thirty-two";
process.env.CRM_WEB_URL ||= "https://crm.example.test";
process.env.HAVEN_EMAIL_FROM ||= "HAVEN Real Estate <haven@example.test>";
process.env.HAVEN_LOGO_URL ||= "https://haven.example.test/assets/haven-logo.png";

const {
  dispatchPendingCallbackAssignmentEmails,
  formatCallbackTimeLabel,
  queueCallbackAssignmentEmails,
  retryCallbackEmail,
  retryCallbackCustomerEmail,
} = await import("../src/services/callbackAssignmentService.js");

test("callback time labels convert the requested instant to Asia/Kolkata", () => {
  assert.equal(
    formatCallbackTimeLabel({
      date: "2026-12-26",
      time: "11:00",
      timezone: "Asia/Kolkata",
      at: "2026-12-26T05:30:00.000Z",
    }),
    "26 December 2026, 11:00 AM IST",
  );
  assert.equal(
    formatCallbackTimeLabel({ date: "2026-12-26", time: "19:00" }),
    "26 December 2026, 7:00 PM IST",
  );
});

test("assignment email requests are idempotent and identify the callback time as requested", async () => {
  const inserted = new Set();
  const inserts = [];
  const database = {
    async query(statement, values = []) {
      if (statement.includes("FROM notifications n")) {
        return {
          rowCount: 1,
          rows: [{
            id: "42",
            lead_id: "lead-1",
            assigned_to: "employee-1",
            conversation_id: "conversation-1",
            callback_request_id: "callback-1",
            customer_name: "Maya",
            customer_email: "maya@example.test",
            customer_phone: "+919876543210",
            employee_name: "Sam Employee",
            employee_email: "sam@example.test",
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
          }],
        };
      }
      if (statement.includes("INSERT INTO callback_assignment_email_deliveries")) {
        inserts.push(values);
        const key = values[5];
        if (inserted.has(key)) return { rowCount: 0, rows: [] };
        inserted.add(key);
        return { rowCount: 1, rows: [{ id: String(inserted.size) }] };
      }
      throw new Error(`Unexpected query: ${statement}`);
    },
  };

  assert.equal(await queueCallbackAssignmentEmails("42", { database }), 2);
  assert.equal(await queueCallbackAssignmentEmails("42", { database }), 0);
  assert.equal(inserts.length, 4);
  assert.ok(inserts.some(([, , type, , payload]) => (
    type === "customer" && JSON.parse(payload).text.includes("not yet been confirmed")
    && JSON.parse(payload).text.includes("We have received your callback request")
    && JSON.parse(payload).text.includes("Our property team will follow up")
  )));
  assert.ok(inserts.some(([, , type, , payload]) => (
    type === "employee"
    && JSON.parse(payload).text.includes("Customer: Maya")
    && JSON.parse(payload).text.includes("CRM lead: lead-1")
    && JSON.parse(payload).text.includes("Location: Porur")
    && JSON.parse(payload).text.includes("conversation_id=conversation-1")
  )));
  const customerPayload = inserts.find(([, , type]) => type === "customer")[4];
  assert.match(JSON.parse(customerPayload).text, /Sam Employee has been assigned/);
  assert.match(JSON.parse(customerPayload).html, /src="https:\/\/haven\.example\.test\/assets\/haven-logo\.png"/);
  assert.doesNotMatch(JSON.parse(customerPayload).text, /crm\.example\.test|conversation_id=/);
  assert.doesNotMatch(JSON.parse(customerPayload).html, /crm\.example\.test|conversation_id=/);
  assert.equal(inserts[0][5], inserts[2][5]);
});

test("a missing employee email does not block the customer's callback update", async () => {
  const inserts = [];
  const database = {
    async query(statement, values = []) {
      if (statement.includes("FROM notifications n")) {
        return { rowCount: 1, rows: [{
          id: "42",
          lead_id: "lead-1",
          assigned_to: "employee-1",
          conversation_id: "conversation-1",
          callback_request_id: "callback-1",
          customer_name: "Maya",
          customer_email: "maya@example.test",
          customer_phone: "+919876543210",
          employee_name: "Sam Employee",
          employee_email: null,
          requirements: {
            callback_enquiry: {
              preferred_callback: {
                date: "2026-12-26",
                time: "11:00 AM",
                timezone: "Asia/Kolkata",
              },
            },
          },
        }] };
      }
      if (statement.includes("INSERT INTO callback_assignment_email_deliveries")) {
        inserts.push(values);
        return { rowCount: 1, rows: [{ id: "delivery-1" }] };
      }
      throw new Error(`Unexpected query: ${statement}`);
    },
  };
  const originalConsoleError = console.error;
  console.error = () => {};
  try {
    assert.equal(await queueCallbackAssignmentEmails("42", { database }), 1);
  } finally {
    console.error = originalConsoleError;
  }
  assert.equal(inserts.length, 1);
  assert.equal(inserts[0][2], "customer");
  assert.doesNotMatch(JSON.parse(inserts[0][4]).text, /undefined/);
});

test("failed callback email submissions are retried with the stable idempotency key", async () => {
  const updates = [];
  let attempts = 0;
  const row = {
    id: "91",
    recipient_email: "maya@example.test",
    payload: { subject: "HAVEN update", text: "Requested callback time" },
    idempotency_key: "haven-callback:callback-1:employee-1:customer",
    attempts: 0,
  };
  const database = {
    async connect() {
      return {
        async query(statement) {
          if (statement.includes("SELECT id, recipient_email")) {
            return { rowCount: 1, rows: [{ ...row, attempts }] };
          }
          return { rowCount: 1, rows: [] };
        },
        release() {},
      };
    },
    async query(statement, values) {
      if (statement.includes("SET status = 'failed'")) attempts += 1;
      updates.push({ statement, values });
      return { rowCount: 1, rows: [] };
    },
  };
  const keys = [];
  await dispatchPendingCallbackAssignmentEmails({
    database,
    deliver: async (message) => {
      keys.push(message.idempotencyKey);
      if (keys.length === 1) throw Object.assign(new Error("temporary"), { code: "SMTP_TEMPORARY" });
      return { accepted: [message.to] };
    },
  });
  await dispatchPendingCallbackAssignmentEmails({
    database,
    deliver: async (message) => {
      keys.push(message.idempotencyKey);
      return { accepted: [message.to] };
    },
  });

  assert.deepEqual(keys, [row.idempotency_key, row.idempotency_key]);
  assert.ok(updates.some(({ statement }) => statement.includes("SET status = 'failed'")));
  assert.ok(updates.some(({ statement }) => statement.includes("SET status = 'submitted'")));
});

test("an authorized employee can retry only a failed customer callback email", async () => {
  const statements = [];
  let failedDelivery = true;
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("SELECT assigned_to")) {
        return { rowCount: 1, rows: [{ assigned_to: "employee-1" }] };
      }
      if (statement.includes("UPDATE callback_assignment_email_deliveries")) {
        if (!failedDelivery) return { rowCount: 0, rows: [] };
        failedDelivery = false;
        return { rowCount: 1, rows: [{ id: "delivery-1" }] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const database = { async connect() { return client; } };
  const actor = { id: "employee-1", role: "employee" };

  assert.deepEqual(
    await retryCallbackCustomerEmail("42", { actor, database }),
    { id: "42", status: "pending" },
  );
  await assert.rejects(
    retryCallbackCustomerEmail("42", { actor, database }),
    (error) => error.code === "CALLBACK_CUSTOMER_EMAIL_NOT_FAILED",
  );
  assert.equal(
    statements.filter(({ statement }) => statement.includes("UPDATE callback_assignment_email_deliveries")).length,
    2,
  );
  assert.ok(statements.every(({ statement }) => (
    !statement.includes("INSERT INTO leads")
    && !statement.includes("INSERT INTO callback_assignment_email_deliveries")
  )));
});

test("a non-assigned employee cannot retry a callback customer email", async () => {
  const client = {
    async query(statement) {
      if (statement.includes("SELECT assigned_to")) {
        return { rowCount: 1, rows: [{ assigned_to: "employee-1" }] };
      }
      if (["BEGIN", "COMMIT", "ROLLBACK"].includes(statement)) {
        return { rowCount: 1, rows: [] };
      }
      throw new Error(`Unexpected query: ${statement}`);
    },
    release() {},
  };

  await assert.rejects(
    retryCallbackCustomerEmail("42", {
      actor: { id: "employee-2", role: "employee" },
      database: { async connect() { return client; } },
    }),
    (error) => error.code === "CALLBACK_EMAIL_RETRY_FORBIDDEN",
  );
});

test("the assigned employee can retry a failed confirmation email after confirming the time", async () => {
  const statements = [];
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("SELECT assigned_to")) {
        return { rowCount: 1, rows: [{
          assigned_to: "employee-1",
          callback_confirmed_at: "2026-12-24T05:30:00.000Z",
        }] };
      }
      if (statement.includes("UPDATE callback_assignment_email_deliveries")) {
        return { rowCount: 1, rows: [{ id: "delivery-confirmation" }] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };

  assert.deepEqual(
    await retryCallbackEmail("42", {
      actor: { id: "employee-1", role: "employee" },
      database: { async connect() { return client; } },
      recipientType: "customer_confirmation",
    }),
    { id: "42", status: "pending", recipient_type: "customer_confirmation" },
  );
  assert.deepEqual(
    statements.find(({ statement }) => statement.includes("UPDATE callback_assignment_email_deliveries")).values,
    ["42", "employee-1", "customer_confirmation"],
  );
});
