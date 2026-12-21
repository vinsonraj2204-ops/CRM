import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";

const { listSiteVisits } = await import("../src/services/siteVisitService.js");

test("site visit listing searches references and applies assignment/date/source filters", async () => {
  const queries = [];
  const database = {
    async query(statement, values) {
      queries.push({ statement, values });
      if (statement.includes("COUNT(*)::int AS total")) {
        return { rows: [{ total: 14, upcoming_count: 3 }] };
      }
      return { rowCount: 1, rows: [{ id: "visit-1", property_type: "Apartment", property_price: "9000000" }] };
    },
  };

  const result = await listSiteVisits({
    q: "SV-ABC",
    status: "Pending Confirmation",
    assigned_to: "employee-1",
    from: "2026-07-01",
    to: "2026-07-31",
    source: "Telegram",
    page: 2,
    limit: 10,
    database,
  });

  assert.equal(result.total, 14);
  assert.equal(result.summary.upcoming_count, 3);
  assert.equal(result.site_visits[0].property_type, "Apartment");
  assert.ok(queries.every(({ statement }) => statement.includes("SV-")));
  assert.ok(queries.every(({ statement }) => statement.includes("assigned_to =")));
  assert.ok(queries.every(({ statement }) => statement.includes("Asia/Kolkata")));
  assert.ok(queries.every(({ statement }) => statement.includes("v.source =")));
  assert.match(queries[1].statement, /ORDER BY v\.created_at DESC, v\.starts_at DESC, v\.id/);
  assert.deepEqual(queries[0].values, [
    "%SV-ABC%",
    "Pending Confirmation",
    "employee-1",
    "2026-07-01",
    "2026-07-31",
    "Telegram",
  ]);
  assert.deepEqual(queries[1].values.slice(-2), [10, 10]);
  assert.ok(queries[0].statement.includes("status NOT IN ('Cancelled', 'Completed')"));
});

test("default site visit listing includes every source and sorts by creation time", async () => {
  const queries = [];
  const database = {
    async query(statement) {
      queries.push(statement);
      return { rowCount: 0, rows: [{ total: 0, upcoming_count: 0 }] };
    },
  };

  await listSiteVisits({ database });

  assert.match(queries[1], /v\.source/);
  assert.match(queries[1], /ORDER BY v\.created_at DESC, v\.starts_at DESC/);
  assert.doesNotMatch(queries[1], /WHERE v\.source =|WHERE v\.status =/);
});
