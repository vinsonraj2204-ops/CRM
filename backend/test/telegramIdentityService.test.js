import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";
process.env.CRM_INTEGRATION_TOKEN ||= "unit-test-integration-secret-that-is-at-least-thirty-two-characters";

const {
  linkTelegramIdentityToLead,
  normalizeTelegramMobileE164,
  normalizeTelegramPhone,
  redeemTelegramCustomerLink,
  verifyTelegramCustomerPhone,
} = await import("../src/services/telegramIdentityService.js");

const leadId = "76c4c6a9-9b15-4f2e-bec0-3bd85af7727e";
const token = "test-one-time-customer-token";

function fakeDatabase(tokenRecord) {
  const statements = [];
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("SELECT token_hash, lead_id")) {
        return tokenRecord ? { rowCount: 1, rows: [tokenRecord] } : { rowCount: 0, rows: [] };
      }
      if (statement.includes("SELECT l.id, l.customer_name")) {
        return { rowCount: 1, rows: [{ id: leadId, customer_name: "Ravi Kumar", phone: "+919876543210", email: null }] };
      }
      if (statement.includes("SELECT lead_id, metadata FROM lead_identities")) {
        return { rowCount: 0, rows: [] };
      }
      if (statement.includes("SELECT external_id FROM lead_identities")) {
        return { rowCount: 0, rows: [] };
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

test("Telegram phone normalization strips country prefix and leading zero formats", () => {
  assert.equal(normalizeTelegramPhone("+91 98765 43210"), "9876543210");
  assert.equal(normalizeTelegramMobileE164("  +91 98765-43210  "), "+919876543210");
  assert.equal(normalizeTelegramMobileE164("98765 43210"), "+919876543210");
  assert.equal(normalizeTelegramPhone("09876543210"), "9876543210");
  assert.equal(normalizeTelegramPhone("0091-98765-43210"), "9876543210");
  assert.equal(normalizeTelegramMobileE164("Customer 98765 43210"), null);
  assert.equal(normalizeTelegramMobileE164("1234"), null);
});

test("typed existing CRM phone is identified but remains unverified until contact is shared", async () => {
  const statements = [];
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("SELECT l.id AS lead_id")) {
        return {
          rowCount: 1,
          rows: [{
            lead_id: leadId,
            customer_id: "customer-one",
            customer_name: "Synthetic Existing Customer",
            resolved_email: "existing@example.test",
          }],
        };
      }
      if (statement.includes("FROM customers c")) {
        return {
          rowCount: 1,
          rows: [{
            id: "customer-one",
            full_name: "Synthetic Existing Customer",
            email: "existing@example.test",
          }],
        };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };

  const result = await verifyTelegramCustomerPhone({
    chatId: "123456789",
    conversationId: "telegram-conversation",
    phone: "+91 90804-64718",
    customerName: "Synthetic Existing Customer",
    customerEmail: "existing@example.test",
    linkedVia: "phone_number",
    database: { async connect() { return client; } },
  });

  assert.deepEqual(result, { status: "linked", lead_id: leadId, verified: false });
  assert.equal(
    statements.find(({ statement }) => statement.includes("SELECT l.id AS lead_id")).values[0],
    "9080464718",
  );
  assert.equal(statements.some(({ statement }) => statement.includes("INSERT INTO leads")), false);
  assert.equal(statements.some(({ statement }) => statement.includes("INSERT INTO lead_identities")), false);
});

test("typed phone creates one new CRM lead when no phone match exists", async () => {
  const statements = [];
  let savedLead;
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("SELECT l.id AS lead_id")) return { rowCount: 0, rows: [] };
      if (statement.includes("FROM customers c")) return { rowCount: 0, rows: [] };
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const result = await verifyTelegramCustomerPhone({
    chatId: "123456789",
    conversationId: "telegram-conversation",
    phone: "9080464718",
    customerName: "Synthetic New Customer",
    customerEmail: "new@example.test",
    linkedVia: "phone_number",
    database: { async connect() { return client; } },
    saveLead: async (data) => {
      savedLead = data;
      return {
        id: leadId,
        customer_name: data.customer_name,
        phone: data.phone,
        email: data.email,
      };
    },
  });
  assert.deepEqual(result, {
    status: "created",
    lead_id: leadId,
    customer_name: "Synthetic New Customer",
    phone: "+919080464718",
    verified: false,
  });
  assert.equal(savedLead.phone, "+919080464718");
  assert.equal(savedLead.email, "new@example.test");
  assert.equal(statements.filter(({ statement }) => statement.includes("INSERT INTO leads")).length, 0);
});

test("typed phone matching an existing customer without a lead stays unverified", async () => {
  const statements = [];
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("SELECT l.id AS lead_id")) return { rowCount: 0, rows: [] };
      if (statement.includes("FROM customers c")) {
        return {
          rowCount: 1,
          rows: [{ id: "customer-one", full_name: "Existing Customer", email: null }],
        };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const result = await verifyTelegramCustomerPhone({
    chatId: "123456789",
    conversationId: "telegram-conversation",
    phone: "9080464718",
    customerName: "Existing Customer",
    linkedVia: "phone_number",
    database: { async connect() { return client; } },
    saveLead: async () => {
      throw new Error("An existing CRM customer must not be linked before contact verification.");
    },
  });
  assert.deepEqual(result, { status: "existing_unverified" });
  assert.equal(statements.some(({ statement }) => statement.includes("INSERT INTO leads")), false);
});

test("verified Telegram booking reuses an existing unlinked lead for the CRM customer", async () => {
  const existingLeadId = "63c4c6a9-9b15-4f2e-bec0-3bd85af7727e";
  const statements = [];
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("SELECT l.id AS lead_id")) return { rowCount: 0, rows: [] };
      if (statement.includes("FROM customers c")) {
        return {
          rowCount: 1,
          rows: [{ id: "customer-one", full_name: "Synthetic Existing Customer", email: "existing@example.test" }],
        };
      }
      if (statement.includes("SELECT id AS lead_id, customer_id")) {
        return {
          rowCount: 1,
          rows: [{
            lead_id: existingLeadId,
            customer_id: null,
            customer_name: "Synthetic Existing Customer",
            phone: null,
            email: null,
          }],
        };
      }
      if (statement.includes("SELECT lead_id, metadata FROM lead_identities")) return { rowCount: 0, rows: [] };
      if (statement.includes("SELECT external_id FROM lead_identities")) return { rowCount: 0, rows: [] };
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const result = await verifyTelegramCustomerPhone({
    chatId: "123456789",
    conversationId: "telegram-conversation",
    phone: "9080464718",
    customerName: "Synthetic Existing Customer",
    linkedVia: "telegram_contact",
    database: { async connect() { return client; } },
    saveLead: async () => {
      throw new Error("Booking must reuse the existing CRM lead.");
    },
  });
  assert.equal(result.status, "linked");
  assert.equal(result.lead_id, existingLeadId);
  assert.equal(statements.some(({ statement }) => statement.includes("INSERT INTO leads (")), false);
  assert.ok(statements.some(({ statement, values }) => (
    statement.includes("UPDATE leads SET customer_id") && values[0] === existingLeadId
  )));
});

test("duplicate phone leads are disambiguated by the entered customer name and email", async () => {
  const client = {
    async query(statement) {
      if (statement.includes("SELECT l.id AS lead_id")) {
        return {
          rowCount: 2,
          rows: [
            {
              lead_id: "lead-one",
              customer_id: "customer-one",
              customer_name: "Synthetic Existing Customer",
              resolved_email: "existing@example.test",
            },
            {
              lead_id: "lead-two",
              customer_id: "customer-two",
              customer_name: "Other Customer",
              resolved_email: "other@example.test",
            },
          ],
        };
      }
      if (statement.includes("FROM customers c")) {
        return {
          rowCount: 1,
          rows: [{
            id: "customer-one",
            full_name: "Synthetic Existing Customer",
            email: "existing@example.test",
          }],
        };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };

  const result = await verifyTelegramCustomerPhone({
    chatId: "123456789",
    conversationId: "telegram-conversation",
    phone: "9080464718",
    customerName: "Synthetic Existing Customer",
    customerEmail: "existing@example.test",
    linkedVia: "phone_number",
    database: { async connect() { return client; } },
  });

  assert.deepEqual(result, { status: "linked", lead_id: "lead-one", verified: false });
});

test("customer deep links attach the chat once and record the CRM activity", async () => {
  const database = fakeDatabase({
    token_hash: "token-hash",
    lead_id: leadId,
    expires_at: "2099-01-01T00:00:00.000Z",
    used_at: null,
    telegram_chat_id: null,
    revoked_at: null,
  });
  const result = await redeemTelegramCustomerLink({
    token,
    chatId: "123456789",
    conversationId: "telegram-conversation",
    identityMetadata: { username: "ravi" },
    database,
    now: new Date("2026-01-01T00:00:00.000Z"),
  });
  assert.deepEqual(result, { status: "linked", lead_id: leadId, already_linked: false });
  assert.ok(database.statements.some(({ statement }) => statement.includes("UPDATE telegram_customer_link_tokens")));
  const activity = database.statements.find(({ statement }) => statement.includes("INSERT INTO crm_activity"));
  assert.equal(activity.values[3], "Linked via Telegram");
});

test("expired customer deep links are rejected without linking a chat", async () => {
  const database = fakeDatabase({
    token_hash: "token-hash",
    lead_id: leadId,
    expires_at: "2025-12-31T23:59:59.000Z",
    used_at: null,
    telegram_chat_id: null,
    revoked_at: null,
  });
  const result = await redeemTelegramCustomerLink({
    token,
    chatId: "123456789",
    conversationId: "telegram-conversation",
    database,
    now: new Date("2026-01-01T00:00:00.000Z"),
  });
  assert.deepEqual(result, { status: "invalid" });
  assert.equal(database.statements.some(({ statement }) => statement.includes("INSERT INTO lead_identities")), false);
});

test("phone verification preserves an unverified Telegram lead with booking history when linking", async () => {
  const statements = [];
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("SELECT l.id, l.customer_name, l.phone, l.email")) {
        return { rowCount: 1, rows: [{ id: leadId, customer_name: "Ravi Kumar", phone: "+919876543210" }] };
      }
      if (statement.includes("SELECT lead_id, metadata FROM lead_identities")) {
        return { rowCount: 1, rows: [{ lead_id: "shadow-lead", metadata: { verified: false } }] };
      }
      if (statement.includes("SELECT external_id FROM lead_identities")) {
        return { rowCount: 0, rows: [] };
      }
      if (statement.includes("SELECT l.id, l.customer_id, l.phone")) {
        return { rowCount: 1, rows: [{
          id: "shadow-lead",
          customer_id: null,
          phone: null,
          phone_normalized: null,
          email: null,
          email_normalized: null,
          source: "Telegram",
          identity_count: 1,
          has_reservations: false,
          has_deals: false,
          has_site_visits: true,
          has_tasks: false,
          has_calendar_events: false,
        }] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const database = { async connect() { return client; } };

  const result = await linkTelegramIdentityToLead({
    chatId: "123456789",
    conversationId: "telegram-conversation",
    leadId,
    database,
    now: new Date("2026-01-01T00:00:00.000Z"),
  });

  assert.equal(result.status, "linked");
  assert.equal(statements.some(({ statement }) => statement.includes("DELETE FROM leads")), false);
  const conversationUpdate = statements.find(({ statement }) => statement.includes("UPDATE conversations"));
  assert.deepEqual(conversationUpdate.values, ["telegram-conversation", leadId, "shadow-lead"]);
  const notificationUpdate = statements.find(({ statement }) => statement.includes("UPDATE notifications"));
  assert.match(notificationUpdate.statement, /conversation_id = \$3/);
});

test("booking lookup phone and Booking ID verification can switch an existing verified Telegram mapping", async () => {
  const statements = [];
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("SELECT l.id, l.customer_name, l.phone, l.email")) {
        return { rowCount: 1, rows: [{ id: leadId, customer_name: "Synthetic Customer", phone: null, email: null }] };
      }
      if (statement.includes("SELECT lead_id, metadata FROM lead_identities")) {
        return { rowCount: 1, rows: [{ lead_id: "old-lead", metadata: { verified: true } }] };
      }
      if (statement.includes("SELECT external_id FROM lead_identities")) {
        return { rowCount: 1, rows: [{ external_id: "another-verified-chat" }] };
      }
      if (statement.includes("SELECT l.id, l.customer_id, l.phone")) {
        return { rowCount: 1, rows: [{
          id: "old-lead",
          customer_id: "old-customer",
          phone: "redacted",
          phone_normalized: "redacted",
          email: null,
          email_normalized: null,
          source: "CRM",
          identity_count: 1,
          has_reservations: true,
          has_deals: false,
          has_site_visits: false,
          has_tasks: false,
          has_calendar_events: false,
        }] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const database = { async connect() { return client; } };
  const result = await linkTelegramIdentityToLead({
    chatId: "test-chat",
    conversationId: "test-conversation",
    leadId,
    linkedVia: "telegram_booking_lookup_phone_and_reference",
    allowVerifiedCustomerSwitch: true,
    database,
    now: new Date("2026-01-01T00:00:00.000Z"),
  });

  assert.equal(result.status, "linked");
  assert.ok(statements.some(({ statement }) => statement.includes("UPDATE lead_identities")));
  assert.equal(statements.some(({ statement }) => statement.includes("DELETE FROM leads")), false);
});

test("identity conflicts identify the verified-chat relink path", async () => {
  const client = {
    async query(statement) {
      if (statement.includes("SELECT l.id, l.customer_name, l.phone, l.email")) {
        return { rowCount: 1, rows: [{ id: leadId, customer_name: "Synthetic Customer", phone: null, email: null }] };
      }
      if (statement.includes("SELECT lead_id, metadata FROM lead_identities")) {
        return { rowCount: 1, rows: [{ lead_id: "old-lead", metadata: { verified: true } }] };
      }
      if (statement.includes("SELECT external_id FROM lead_identities")) {
        return { rowCount: 0, rows: [] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const database = { async connect() { return client; } };

  await assert.rejects(
    linkTelegramIdentityToLead({
      chatId: "test-chat",
      conversationId: "test-conversation",
      leadId,
      database,
      now: new Date("2026-01-01T00:00:00.000Z"),
    }),
    (error) => {
      assert.equal(error.code, "TELEGRAM_IDENTITY_CONFLICT");
      assert.equal(error.message, "This Telegram chat is already linked to a different verified CRM customer.");
      return true;
    },
  );
});

test("phone verification reports ambiguous CRM matches without linking the Telegram identity", async () => {
  const statements = [];
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("SELECT l.id AS lead_id")) {
        return {
          rowCount: 2,
          rows: [
            { lead_id: "lead-one", customer_id: null, customer_name: "Ravi Kumar" },
            { lead_id: "lead-two", customer_id: null, customer_name: "Ravi Kumar" },
          ],
        };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const database = { async connect() { return client; } };

  const result = await verifyTelegramCustomerPhone({
    chatId: "123456789",
    conversationId: "telegram-conversation",
    phone: "+919876543210",
    database,
  });

  assert.deepEqual(result, { status: "ambiguous" });
  assert.equal(statements.some(({ statement }) => statement.includes("INSERT INTO lead_identities")), false);
  assert.equal(statements.at(-1).statement, "COMMIT");
});

test("phone lookup treats a linked and an unlinked lead with the same number as ambiguous", async () => {
  const statements = [];
  const client = {
    async query(statement) {
      statements.push(statement);
      if (statement.includes("SELECT l.id AS lead_id")) {
        return {
          rowCount: 2,
          rows: [
            { lead_id: "lead-one", customer_id: "customer-one", customer_name: "Ravi Kumar" },
            { lead_id: "lead-two", customer_id: null, customer_name: "Ravi Kumar" },
          ],
        };
      }
      return { rowCount: 0, rows: [] };
    },
    release() {},
  };
  const database = { async connect() { return client; } };

  const result = await verifyTelegramCustomerPhone({
    chatId: "123456789",
    conversationId: "telegram-conversation",
    phone: "94441-71990",
    customerName: "Ravi Kumar",
    linkedVia: "phone_number",
    database,
  });

  assert.deepEqual(result, { status: "ambiguous" });
  assert.match(statements[1], /l\.phone_normalized/);
  assert.match(statements[1], /c\.phone_normalized/);
  assert.equal(statements.some((statement) => statement.includes("INSERT INTO lead_identities")), false);
});

test("duplicate customer phone matches stop without creating a lead", async () => {
  const statements = [];
  const client = {
    async query(statement) {
      statements.push(statement);
      if (statement.includes("SELECT l.id AS lead_id")) return { rowCount: 0, rows: [] };
      if (statement.includes("FROM customers c")) {
        return {
          rowCount: 2,
          rows: [
            { id: "customer-one", full_name: "Ravi Kumar" },
            { id: "customer-two", full_name: "Ravi Kumar" },
          ],
        };
      }
      return { rowCount: 0, rows: [] };
    },
    release() {},
  };
  const database = { async connect() { return client; } };

  const result = await verifyTelegramCustomerPhone({
    chatId: "123456789",
    conversationId: "telegram-conversation",
    phone: "+91 94441 71990",
    customerName: "Ravi Kumar",
    linkedVia: "phone_number",
    database,
  });

  assert.deepEqual(result, { status: "ambiguous" });
  assert.equal(statements.some((statement) => statement.includes("INSERT INTO leads")), false);
  assert.equal(statements.some((statement) => statement.includes("INSERT INTO lead_identities")), false);
});
