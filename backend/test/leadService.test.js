import test from "node:test";
import assert from "node:assert/strict";
import {
  syncLeadContactForBooking,
  updateLead,
  upsertLead,
} from "../src/services/leadService.js";

const leadId = "76c4c6a9-9b15-4f2e-bec0-3bd85af7727e";
const customerId = "53c4c6a9-9b15-4f2e-bec0-3bd85af7727e";

test("AI booking contact updates the Customer linked to the existing Lead", async () => {
  const statements = [];
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("SELECT id, customer_id FROM leads WHERE id = $1 FOR UPDATE")) {
        return { rowCount: 1, rows: [{ id: leadId, customer_id: customerId }] };
      }
      if (statement.includes("FROM customers") && statement.includes("RIGHT(")) {
        return { rowCount: 1, rows: [{ id: customerId, phone_match: true, email_match: true }] };
      }
      if (statement.startsWith("UPDATE customers SET")) {
        return { rowCount: 1, rows: [{ id: customerId }] };
      }
      if (statement.startsWith("UPDATE leads SET")) {
        return { rowCount: 1, rows: [{ id: leadId, customer_name: "Rajesh Kumar" }] };
      }
      throw new Error(`Unexpected query: ${statement}`);
    },
  };

  const result = await syncLeadContactForBooking(leadId, {
    customer_name: "  Rajesh Kumar  ",
    phone: "+91 98765-41990",
    email: "RAJESH@example.test",
  }, { client });

  assert.equal(result.customer_name, "Rajesh Kumar");
  const customerUpdate = statements.find(({ statement }) => statement.startsWith("UPDATE customers SET"));
  assert.equal(customerUpdate.values[0], customerId);
  assert.equal(customerUpdate.values[2], "+91 98765-41990");
  assert.equal(customerUpdate.values[3], "919876541990");
  const leadUpdate = statements.find(({ statement }) => statement.startsWith("UPDATE leads SET"));
  assert.equal(leadUpdate.values[1], customerId);
  assert.equal(leadUpdate.values[4], "919876541990");
  assert.equal(statements.some(({ statement }) => statement.includes("INSERT INTO customers")), false);
});

test("AI booking links an unlinked Lead to one existing Customer across +91 formatting", async () => {
  const statements = [];
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("SELECT id, customer_id FROM leads WHERE id = $1 FOR UPDATE")) {
        return { rowCount: 1, rows: [{ id: leadId, customer_id: null }] };
      }
      if (statement.includes("FROM customers") && statement.includes("RIGHT(")) {
        return { rowCount: 1, rows: [{ id: customerId, phone_match: true, email_match: false }] };
      }
      if (statement.startsWith("UPDATE customers SET")) {
        return { rowCount: 1, rows: [{ id: customerId }] };
      }
      if (statement.startsWith("UPDATE leads SET")) {
        return { rowCount: 1, rows: [{ id: leadId, customer_name: "Rajesh Kumar" }] };
      }
      throw new Error(`Unexpected query: ${statement}`);
    },
  };

  await syncLeadContactForBooking(leadId, {
    customer_name: "Rajesh Kumar",
    phone: "9876541990",
  }, { client });

  const matchQuery = statements.find(({ statement }) => statement.includes("RIGHT("));
  assert.deepEqual(matchQuery.values, ["9876541990", null, "9876541990"]);
  const leadUpdate = statements.find(({ statement }) => statement.startsWith("UPDATE leads SET"));
  assert.equal(leadUpdate.values[1], customerId);
  assert.equal(statements.some(({ statement }) => statement.includes("INSERT INTO customers")), false);
});

test("AI booking refuses contact details that ambiguously match multiple CRM Customers", async () => {
  const client = {
    async query(statement) {
      if (statement.includes("SELECT id, customer_id FROM leads WHERE id = $1 FOR UPDATE")) {
        return { rowCount: 1, rows: [{ id: leadId, customer_id: null }] };
      }
      if (statement.includes("FROM customers") && statement.includes("RIGHT(")) {
        return { rowCount: 2, rows: [
          { id: customerId, phone_match: true, email_match: false },
          { id: "another-customer", phone_match: true, email_match: false },
        ] };
      }
      throw new Error(`Unexpected query: ${statement}`);
    },
  };

  await assert.rejects(
    syncLeadContactForBooking(leadId, {
      customer_name: "Rajesh Kumar",
      phone: "+91 98765 41990",
    }, { client }),
    { code: "CUSTOMER_IDENTITY_AMBIGUOUS" },
  );
});

test("AI booking reuses one existing customer when phone matches and email is new", async () => {
  const statements = [];
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("SELECT id, customer_id FROM leads WHERE id = $1 FOR UPDATE")) {
        return { rowCount: 1, rows: [{ id: leadId, customer_id: null }] };
      }
      if (statement.includes("FROM customers") && statement.includes("RIGHT(")) {
        return { rowCount: 1, rows: [{ id: customerId, phone_match: true, email_match: false }] };
      }
      if (statement.startsWith("UPDATE customers SET")) {
        return { rowCount: 1, rows: [{ id: customerId }] };
      }
      if (statement.startsWith("UPDATE leads SET")) {
        return { rowCount: 1, rows: [{ id: leadId, customer_name: "Rajesh Kumar" }] };
      }
      throw new Error(`Unexpected query: ${statement}`);
    },
  };

  await syncLeadContactForBooking(leadId, {
    customer_name: "Rajesh Kumar",
    phone: "9876541990",
    email: "NEW@example.test",
  }, { client });

  const customerUpdate = statements.find(({ statement }) => statement.startsWith("UPDATE customers SET"));
  assert.equal(customerUpdate.values[0], customerId);
  assert.equal(customerUpdate.values[5], "new@example.test");
  assert.equal(statements.some(({ statement }) => statement.includes("INSERT INTO customers")), false);
});

test("AI booking reuses one existing customer when email matches and phone is new", async () => {
  const statements = [];
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("SELECT id, customer_id FROM leads WHERE id = $1 FOR UPDATE")) {
        return { rowCount: 1, rows: [{ id: leadId, customer_id: null }] };
      }
      if (statement.includes("FROM customers") && statement.includes("RIGHT(")) {
        return { rowCount: 1, rows: [{ id: customerId, phone_match: false, email_match: true }] };
      }
      if (statement.startsWith("UPDATE customers SET")) {
        return { rowCount: 1, rows: [{ id: customerId }] };
      }
      if (statement.startsWith("UPDATE leads SET")) {
        return { rowCount: 1, rows: [{ id: leadId, customer_name: "Rajesh Kumar" }] };
      }
      throw new Error(`Unexpected query: ${statement}`);
    },
  };

  await syncLeadContactForBooking(leadId, {
    customer_name: "Rajesh Kumar",
    phone: "9876541990",
    email: "RAJESH@example.test",
  }, { client });

  const customerUpdate = statements.find(({ statement }) => statement.startsWith("UPDATE customers SET"));
  const identityQuery = statements.find(({ statement }) => statement.includes("FROM customers") && statement.includes("RIGHT("));
  assert.equal(customerUpdate.values[0], customerId);
  assert.equal(customerUpdate.values[3], "9876541990");
  assert.match(identityQuery.statement, /LOWER\(BTRIM\(COALESCE\(NULLIF\(email_normalized/);
  assert.equal(statements.some(({ statement }) => statement.includes("INSERT INTO customers")), false);
});

test("AI booking rejects a phone and email that belong to different customers", async () => {
  const statements = [];
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("SELECT id, customer_id FROM leads WHERE id = $1 FOR UPDATE")) {
        return { rowCount: 1, rows: [{ id: leadId, customer_id: null }] };
      }
      if (statement.includes("FROM customers") && statement.includes("RIGHT(")) {
        return { rowCount: 2, rows: [
          { id: customerId, phone_match: true, email_match: false },
          { id: "another-customer", phone_match: false, email_match: true },
        ] };
      }
      throw new Error(`Unexpected query: ${statement}`);
    },
  };

  await assert.rejects(
    syncLeadContactForBooking(leadId, {
      customer_name: "Rajesh Kumar",
      phone: "9876541990",
      email: "other@example.test",
    }, { client }),
    (error) => error.code === "CUSTOMER_IDENTITY_CONFLICT"
      && error.message.includes("no customer records were merged or overwritten"),
  );
  assert.equal(statements.some(({ statement }) => statement.startsWith("UPDATE customers SET")), false);
  assert.equal(statements.some(({ statement }) => statement.startsWith("UPDATE leads SET")), false);
});

test("AI booking reports when both contact details match a customer other than the chat's linked customer", async () => {
  const statements = [];
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("SELECT id, customer_id FROM leads WHERE id = $1 FOR UPDATE")) {
        return { rowCount: 1, rows: [{ id: leadId, customer_id: customerId }] };
      }
      if (statement.includes("FROM customers") && statement.includes("RIGHT(")) {
        return { rowCount: 1, rows: [{
          id: "another-customer",
          phone_match: true,
          email_match: true,
        }] };
      }
      throw new Error(`Unexpected query: ${statement}`);
    },
  };

  await assert.rejects(
    syncLeadContactForBooking(leadId, {
      customer_name: "Asha Kumar",
      phone: "9876541990",
      email: "asha@example.test",
    }, { client }),
    (error) => error.code === "BOOKING_CUSTOMER_LINK_CONFLICT",
  );
  assert.equal(statements.some(({ statement }) => statement.startsWith("UPDATE customers SET")), false);
  assert.equal(statements.some(({ statement }) => statement.startsWith("UPDATE leads SET")), false);
});

test("AI booking creates a customer when neither normalized contact matches", async () => {
  const statements = [];
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("SELECT id, customer_id FROM leads WHERE id = $1 FOR UPDATE")) {
        return { rowCount: 1, rows: [{ id: leadId, customer_id: null }] };
      }
      if (statement.includes("FROM customers") && statement.includes("RIGHT(")) {
        return { rowCount: 0, rows: [] };
      }
      if (statement.startsWith("SELECT id FROM customers WHERE")) {
        return { rowCount: 0, rows: [] };
      }
      if (statement.includes("INSERT INTO customers")) {
        return { rowCount: 1, rows: [{ id: customerId }] };
      }
      if (statement.startsWith("UPDATE customers SET")) {
        return { rowCount: 1, rows: [{ id: customerId }] };
      }
      if (statement.startsWith("UPDATE leads SET")) {
        return { rowCount: 1, rows: [{ id: leadId, customer_name: "Rajesh Kumar" }] };
      }
      throw new Error(`Unexpected query: ${statement}`);
    },
  };

  await syncLeadContactForBooking(leadId, {
    customer_name: "Rajesh Kumar",
    phone: "+91 98765-41990",
    email: "RAJESH@example.test",
  }, { client });

  const insert = statements.find(({ statement }) => statement.includes("INSERT INTO customers"));
  assert.equal(insert.values[3], "919876541990");
  assert.equal(insert.values[5], "rajesh@example.test");
  const leadUpdate = statements.find(({ statement }) => statement.startsWith("UPDATE leads SET"));
  assert.equal(leadUpdate.values[1], customerId);
});

test("captured requirement and budget qualify a new lead without regressing later stages", async () => {
  const statements = [];
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.startsWith("SELECT id FROM leads")) {
        return { rowCount: 1, rows: [{ id: leadId }] };
      }
      if (statement.startsWith("UPDATE leads")) {
        return { rowCount: 1, rows: [{
          id: leadId,
          customer_name: "Priya Rao",
          phone: "+91 98765 43210",
          email: null,
          property_id: null,
          source: "AI Agent",
          status: "Qualified",
          budget: "4500000",
          requirements: { bhk: 2 },
          notes: "",
          created_at: "2026-01-01T00:00:00.000Z",
          updated_at: "2026-01-02T00:00:00.000Z",
        }] };
      }
      return { rowCount: 0, rows: [] };
    },
  };

  const result = await upsertLead({
    customer_name: "Priya Rao",
    phone: "+91 98765 43210",
    source: "AI Agent",
    status: "New",
    budget: 4500000,
    requirements: { bhk: 2 },
  }, client);

  assert.equal(result.status, "Qualified");
  const leadUpdate = statements.find(({ statement }) => statement.startsWith("UPDATE leads"));
  assert.ok(leadUpdate);
  assert.equal(leadUpdate.values[12], true);
  assert.match(leadUpdate.statement, /status IN \('New', 'Contacted'\)/);
});

test("Telegram identity updates an existing lead source to Telegram", async () => {
  const statements = [];
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.startsWith("SELECT id FROM leads")) {
        return { rowCount: 1, rows: [{ id: leadId }] };
      }
      if (statement.startsWith("UPDATE leads")) {
        return { rowCount: 1, rows: [{ id: leadId, source: "Telegram" }] };
      }
      return { rowCount: 0, rows: [] };
    },
  };

  const result = await upsertLead({
    customer_name: "Telegram User",
    source: "Telegram",
    identity: { channel: "telegram", external_id: "chat-123" },
  }, client);

  assert.equal(result.source, "Telegram");
  const update = statements.find(({ statement }) => statement.startsWith("UPDATE leads"));
  assert.equal(update.values[7], "Telegram");
  assert.match(update.statement, /'AI Agent', 'Telegram'/);
});

test("verified Telegram identity links preserve the existing lead acquisition source", async () => {
  const statements = [];
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.startsWith("SELECT id FROM leads")) return { rowCount: 1, rows: [{ id: leadId }] };
      if (statement.startsWith("UPDATE leads")) return { rowCount: 1, rows: [{ id: leadId, source: "Live Chat" }] };
      return { rowCount: 0, rows: [] };
    },
  };
  await upsertLead({
    customer_name: "Priya Rao",
    source: "Telegram",
    identity: { channel: "telegram", external_id: "chat-123" },
  }, client, { preserveSource: true });
  const update = statements.find(({ statement }) => statement.startsWith("UPDATE leads"));
  assert.equal(update.values[14], true);
  assert.match(update.statement, /WHEN \$15::boolean THEN source/);
});

test("lead updates normalize contact details and return the persisted record", async () => {
  const statements = [];
  const client = {
    async query(statement, values) {
      statements.push({ statement, values });
      if (statement.startsWith("UPDATE leads")) return { rowCount: 1, rows: [{ id: leadId }] };
      return {
        rows: [{
          id: leadId,
          customer_name: "Priya Rao",
          phone: "+91 98765 43210",
          email: "priya@example.com",
          property_id: null,
          property_name: null,
          source: "CRM",
          status: "Qualified",
          budget: "4500000.00",
          requirements: {},
          notes: "Prefers a weekend visit.",
          created_at: "2026-01-01T00:00:00.000Z",
          updated_at: "2026-01-02T00:00:00.000Z",
        }],
      };
    },
  };

  const result = await updateLead(leadId, {
    customer_name: "Priya Rao",
    phone: "+91 98765 43210",
    email: "Priya@example.com",
    status: "Qualified",
    budget: 4500000,
    notes: "Prefers a weekend visit.",
  }, { client });

  assert.equal(result.customer_name, "Priya Rao");
  assert.equal(result.budget, 4500000);
  assert.match(statements[0].statement, /phone_normalized = \$\d+/);
  assert.equal(statements[0].values.includes("919876543210"), true);
  assert.equal(statements[0].values.includes("priya@example.com"), true);
});

test("lead updates return null when the lead does not exist", async () => {
  const client = { async query() { return { rowCount: 0, rows: [] }; } };
  assert.equal(await updateLead(leadId, { status: "Qualified" }, { client }), null);
});

test("lead updates reject duplicate contact details with a conflict error", async () => {
  const client = {
    async query() {
      const error = new Error("unique violation");
      error.code = "23505";
      throw error;
    },
  };
  await assert.rejects(
    updateLead(leadId, { phone: "+91 98765 43210" }, { client }),
    (error) => error.code === "LEAD_CONTACT_CONFLICT" && error.status === 409,
  );
});

test("conversation sync reuses a customer when Indian phone formatting and legacy email casing differ", async () => {
  const statements = [];
  let insertedCustomer = false;
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.startsWith("SELECT id FROM customers WHERE")) {
        const supportsNormalizedContacts = statement.includes("RIGHT(")
          && statement.includes("LOWER(BTRIM(COALESCE(NULLIF(email_normalized");
        return supportsNormalizedContacts
          ? { rowCount: 1, rows: [{ id: customerId }] }
          : { rowCount: 0, rows: [] };
      }
      if (statement.includes("INSERT INTO customers")) {
        insertedCustomer = true;
        return { rowCount: 1, rows: [{ id: "duplicate-customer" }] };
      }
      if (statement.startsWith("UPDATE customers SET")) {
        return { rowCount: 1, rows: [{ id: customerId }] };
      }
      if (statement.startsWith("SELECT id FROM leads WHERE")) {
        return { rowCount: 1, rows: [{ id: leadId }] };
      }
      if (statement.startsWith("UPDATE leads SET")) {
        return { rowCount: 1, rows: [{ id: leadId, customer_name: "Asha Kumar" }] };
      }
      if (statement.startsWith("INSERT INTO lead_identities")) {
        return { rowCount: 1, rows: [] };
      }
      throw new Error(`Unexpected query: ${statement}`);
    },
  };

  await upsertLead({
    customer_name: "Asha Kumar",
    phone: "+91 98765-41990",
    email: "  ASHA@Example.Test ",
    identity: { channel: "live_chat", external_id: "conversation-123" },
  }, client);

  const customerLookup = statements.find(({ statement }) =>
    statement.startsWith("SELECT id FROM customers WHERE"));
  assert.ok(customerLookup.statement.includes("RIGHT("));
  assert.ok(customerLookup.statement.includes("LOWER(BTRIM(COALESCE(NULLIF(email_normalized"));
  assert.deepEqual(customerLookup.values, [
    "919876541990",
    "9876541990",
    "asha@example.test",
  ]);
  assert.equal(insertedCustomer, false);
  const customerUpdate = statements.find(({ statement }) => statement.startsWith("UPDATE customers SET"));
  assert.equal(customerUpdate.values[0], customerId);
  assert.equal(customerUpdate.values[5], "asha@example.test");
});

test("conversation sync refuses to merge phone and email matches from different customers", async () => {
  const statements = [];
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.startsWith("SELECT id FROM customers WHERE")) {
        return {
          rowCount: 2,
          rows: [{ id: customerId }, { id: "another-customer" }],
        };
      }
      throw new Error(`Unexpected query: ${statement}`);
    },
  };

  await assert.rejects(
    upsertLead({
      customer_name: "Asha Kumar",
      phone: "9876541990",
      email: "other@example.test",
      identity: { channel: "live_chat", external_id: "conversation-123" },
    }, client),
    (error) => error.code === "CUSTOMER_IDENTITY_CONFLICT",
  );
  assert.equal(statements.length, 1);
  assert.equal(statements.some(({ statement }) => statement.startsWith("UPDATE customers")), false);
  assert.equal(statements.some(({ statement }) => statement.includes("INSERT INTO customers")), false);
});
