import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";

const { getDashboardOverview } = await import("../src/services/reportService.js");

test("dashboard overview returns database-backed metrics, distinct pipeline stages and ordered bookings", async () => {
  const statements = [];
  const database = {
    async query(statement) {
      statements.push(statement);
      if (statement.includes("AS lead_count")) {
        return { rows: [{
          lead_count: "20",
          qualified_count: "4",
          property_count: "8",
          demo_property_count: "3",
          active_deal_count: "5",
          negotiation_count: "2",
          pipeline_value: "1200000",
          closed_won_value: "400000",
        }] };
      }
      if (statement.includes("WITH mapped_deals")) {
        return { rows: [
          { stage: "New opportunities", count: "6" },
          { stage: "Site visit", count: "3" },
          { stage: "Proposal", count: "2" },
          { stage: "Negotiation", count: "2" },
          { stage: "Property booked", count: "1" },
          { stage: "Won", count: "1" },
        ] };
      }
      if (statement.includes("COUNT(*)::int AS total FROM leads l")) {
        return { rows: [{ total: 1 }] };
      }
      if (statement.includes("AS site_visit_reference")) {
        return { rows: [{
          id: "lead-1",
          customer_name: "Customer One",
          budget: null,
          property_price: "750000",
          assigned_to_name: "Employee One",
        }] };
      }
      if (statement.includes("FROM site_visits v")) {
        return { rows: [{ id: "visit-1", starts_at: "2026-07-12T09:00:00.000Z" }] };
      }
      if (statement.includes("WITH months AS")) {
        return { rows: [{ month: "2026-07", revenue: "400000" }] };
      }
      throw new Error(`Unexpected dashboard query: ${statement}`);
    },
  };

  const result = await getDashboardOverview({ database });

  assert.equal(result.metrics.lead_count, 20);
  assert.equal(result.metrics.property_count, 8);
  assert.equal(result.metrics.demo_property_count, 3);
  assert.equal(result.metrics.pipeline_value, 1200000);
  assert.deepEqual(result.pipeline.map(({ stage, count }) => [stage, count]), [
    ["New opportunities", 6],
    ["Site visit", 3],
    ["Proposal", 2],
    ["Negotiation", 2],
    ["Property booked", 1],
    ["Won", 1],
  ]);
  assert.equal(result.recent_leads[0].assigned_to_name, "Employee One");
  assert.equal(result.upcoming_visits[0].id, "visit-1");
  assert.equal(result.monthly_revenue[0].revenue, 400000);
  const metricsQuery = statements.find((statement) => statement.includes("AS lead_count"));
  const pipelineQuery = statements.find((statement) => statement.includes("WITH mapped_deals"));
  const revenueQuery = statements.find((statement) => statement.includes("WITH months AS"));
  assert.ok(pipelineQuery?.includes("COUNT(*)::int AS count"));
  assert.doesNotMatch(pipelineQuery || "", /DISTINCT ON|FROM leads/);
  assert.match(metricsQuery, /FROM deals WHERE archived_at IS NULL/);
  assert.match(metricsQuery, /FROM properties WHERE archived_at IS NULL\) AS property_count/);
  assert.match(metricsQuery, /is_demo IS TRUE\) AS demo_property_count/);
  assert.match(pipelineQuery, /FROM deals\s+WHERE archived_at IS NULL/);
  assert.match(pipelineQuery, /LOWER\(BTRIM\(stage\)\)/);
  assert.ok(statements.find((statement) => statement.includes("SELECT v.id, v.lead_id"))
    ?.includes("LOWER(BTRIM(COALESCE(v.status, ''))) NOT IN ('cancelled', 'completed')"));
  assert.match(revenueQuery, /d\.archived_at IS NULL/);
  const upcomingQuery = statements.find((statement) => statement.includes("SELECT v.id, v.lead_id"));
  assert.ok(upcomingQuery?.includes("v.starts_at >= NOW()"));
  assert.ok(upcomingQuery?.includes("ORDER BY v.starts_at ASC"));
});
