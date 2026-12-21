import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";
process.env.CRM_INTEGRATION_TOKEN ||= "unit-test-integration-secret-that-is-at-least-thirty-two-characters";

const { archiveDeal, createDeal, listDeals, updateDeal } = await import("../src/services/dealService.js");

const dealRow = {
  id: "c07b7fda-6652-4c4a-9c7d-41c07912e7b0",
  lead_id: "76c4c6a9-9b15-4f2e-bec0-3bd85af7727e",
  property_id: "1f2c6c79-8df9-4c79-a9a8-19b0f390f0d7",
  amount: "12500000.00",
  stage: "Negotiation",
  expected_close_date: "2026-07-30",
  notes: "",
  lead_name: "Customer Name",
  lead_phone: "+91 98765 43210",
  lead_status: "Negotiation",
  property_name: "Test apartment",
  property_city: "Chennai",
  created_by_name: "CRM Admin",
};

function fakeDatabase(handler) {
  const statements = [];
  let released = false;
  const client = {
    statements,
    async query(statement, values = []) {
      statements.push({ statement, values });
      return handler(statement, values);
    },
    release() {
      released = true;
    },
  };
  return {
    statements,
    client,
    wasReleased: () => released,
    async connect() {
      return client;
    },
  };
}

test("deal listing returns persisted values and aggregate summary in numbers", async () => {
  const client = {
    statements: [],
    async query(statement) {
      this.statements.push(statement);
      if (statement.includes("COUNT(*) FILTER")) {
        return { rows: [{
          total: 1,
          negotiation_count: 1,
          booked_count: 0,
          closed_won_count: 0,
          lost_count: 0,
          pipeline_value: "12500000.00",
          closed_won_value: "0",
          average_amount: "12500000.00",
        }] };
      }
      return { rows: [dealRow] };
    },
  };
  const result = await listDeals({ q: "Customer", page: 1, limit: 10 }, { client });

  assert.equal(result.deals[0].amount, 12500000);
  assert.equal(result.total, 1);
  assert.equal(result.summary.pipeline_value, 12500000);
  assert.match(client.statements[0], /COALESCE\(l\.customer_name, d\.customer_name/);
  assert.match(client.statements[0], /d\.archived_at IS NULL/);
});

test("deal search filters include IDs, assignees and close-date range and sort safely", async () => {
  const client = {
    statements: [],
    async query(statement, values = []) {
      this.statements.push({ statement, values });
      if (statement.includes("COUNT(*) FILTER")) return { rows: [{ total: 1 }] };
      return { rows: [dealRow] };
    },
  };
  await listDeals({
    q: dealRow.id.slice(0, 8),
    stage: "Negotiation",
    assigned_to: "809f345d-7dc7-4e16-84d2-8e27dbecf2a0",
    expected_from: "2026-07-01",
    expected_to: "2026-07-31",
    sort_by: "amount",
    sort_order: "asc",
    page: 2,
    limit: 10,
  }, { client });

  assert.match(client.statements[0].statement, /d\.id::text ILIKE/);
  assert.match(client.statements[0].statement, /d\.assigned_to =/);
  assert.match(client.statements[0].statement, /d\.expected_close_date >=/);
  assert.match(client.statements[0].statement, /d\.expected_close_date <=/);
  assert.match(client.statements[1].statement, /ORDER BY d\.amount ASC/);
  assert.deepEqual(client.statements[1].values.slice(-2), [10, 10]);
});

test("creating a deal persists it and advances its lead stage atomically", async () => {
  const database = fakeDatabase((statement) => {
    if (statement.includes("SELECT id, status FROM leads")) {
      return { rowCount: 1, rows: [{ id: dealRow.lead_id, status: "Qualified" }] };
    }
    if (statement.includes("INSERT INTO deals")) {
      return { rowCount: 1, rows: [{ id: dealRow.id, lead_id: dealRow.lead_id, stage: "Negotiation" }] };
    }
    if (statement.includes("FROM deals d")) return { rowCount: 1, rows: [dealRow] };
    return { rowCount: 1, rows: [] };
  });

  const result = await createDeal({
    lead_id: dealRow.lead_id,
    property_id: dealRow.property_id,
    amount: 12500000,
    stage: "Negotiation",
    notes: "",
  }, "809f345d-7dc7-4e16-84d2-8e27dbecf2a0", { database });

  assert.equal(result.id, dealRow.id);
  assert.equal(result.amount, 12500000);
  assert.ok(database.statements.some(({ statement }) => statement === "BEGIN"));
  assert.ok(database.statements.some(({ statement }) => statement.includes("is_demo = FALSE")));
  assert.ok(database.statements.some(({ statement }) => statement.includes("UPDATE leads SET status = $2")));
  assert.ok(database.statements.some(({ statement }) => statement === "COMMIT"));
  assert.equal(database.wasReleased(), true);
});

test("creating a deal rejects closed leads before inserting a record", async () => {
  const database = fakeDatabase((statement) => {
    if (statement.includes("SELECT id, status FROM leads")) {
      return { rowCount: 1, rows: [{ id: dealRow.lead_id, status: "Lost" }] };
    }
    return { rowCount: 0, rows: [] };
  });

  await assert.rejects(
    createDeal({
      lead_id: dealRow.lead_id,
      property_id: dealRow.property_id,
      amount: 12500000,
      stage: "Negotiation",
      notes: "",
    }, "809f345d-7dc7-4e16-84d2-8e27dbecf2a0", { database }),
    (error) => error.code === "LEAD_ALREADY_CLOSED" && error.status === 409,
  );
  assert.equal(database.statements.some(({ statement }) => statement.includes("INSERT INTO deals")), false);
  assert.ok(database.statements.some(({ statement }) => statement === "ROLLBACK"));
  assert.equal(database.wasReleased(), true);
});

test("manual deals persist snapshots without creating leads or properties", async () => {
  const manualRow = {
    ...dealRow,
    lead_id: null,
    property_id: null,
    stage: "New",
    lead_name: "New customer",
    lead_phone: "+91 98765 43210",
    lead_email: "customer@example.com",
    property_name: "New property",
    property_location: "Porur",
    property_city: "Chennai",
    property_price: "9000000.00",
  };
  const database = fakeDatabase((statement) => {
    if (statement.includes("INSERT INTO deals")) return { rowCount: 1, rows: [{ id: dealRow.id, lead_id: null, stage: "New" }] };
    if (statement.includes("FROM deals d")) return { rowCount: 1, rows: [manualRow] };
    return { rowCount: 1, rows: [] };
  });

  const result = await createDeal({
    customer_name: "New customer",
    customer_phone: "+91 98765 43210",
    customer_email: "customer@example.com",
    property_name: "New property",
    property_location: "Porur",
    property_city: "Chennai",
    property_price: 9000000,
    amount: 8750000,
    stage: "New",
    notes: "Standalone opportunity",
  }, "809f345d-7dc7-4e16-84d2-8e27dbecf2a0", { database });

  const insert = database.statements.find(({ statement }) => statement.includes("INSERT INTO deals"));
  assert.equal(result.title, "New customer · New property");
  assert.equal(result.lead_id, null);
  assert.equal(result.property_id, null);
  assert.equal(insert.values[1], null);
  assert.equal(insert.values[2], null);
  assert.equal(database.statements.some(({ statement }) => statement.includes("INSERT INTO leads") || statement.includes("INSERT INTO properties")), false);
  assert.equal(database.wasReleased(), true);
});

test("updating a deal stage also synchronizes its lead stage", async () => {
  const database = fakeDatabase((statement) => {
    if (statement.includes("SELECT lead_id, property_id FROM deals")) {
      return { rowCount: 1, rows: [{ lead_id: dealRow.lead_id, property_id: dealRow.property_id }] };
    }
    if (statement.includes("FROM deals d")) return { rowCount: 1, rows: [{ ...dealRow, stage: "Booked", lead_status: "Booked" }] };
    return { rowCount: 1, rows: [] };
  });

  const result = await updateDeal(dealRow.id, { stage: "Booked" }, { database });
  assert.equal(result.stage, "Booked");
  assert.ok(database.statements.some(({ statement, values }) =>
    statement.includes("UPDATE leads SET status = $2") && values[1] === "Booked"));
  assert.equal(database.wasReleased(), true);
});

test("archiving a deal is a soft delete and preserves linked records", async () => {
  const database = fakeDatabase((statement) => {
    if (statement.includes("FROM deals d")) return { rowCount: 1, rows: [dealRow] };
    return { rowCount: 1, rows: [] };
  });
  await archiveDeal(dealRow.id, "809f345d-7dc7-4e16-84d2-8e27dbecf2a0", { database });

  assert.ok(database.statements.some(({ statement }) => statement.includes("SET archived_at = NOW()")));
  assert.equal(database.statements.some(({ statement }) => statement.startsWith("DELETE FROM deals")), false);
  assert.equal(database.statements.some(({ statement }) => statement.includes("DELETE FROM leads") || statement.includes("DELETE FROM properties")), false);
  assert.ok(database.statements.some(({ statement }) => statement === "COMMIT"));
});
