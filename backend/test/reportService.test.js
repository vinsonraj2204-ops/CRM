import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";

const { getReportSummary } = await import("../src/services/reportService.js");

test("won deal reporting excludes archived records and groups values by update date", async () => {
  const statements = [];
  const database = {
    async query(statement) {
      statements.push(statement);
      if (statement.includes("AS demo_total")) {
        return { rows: [{ total: "50", demo_total: "50" }] };
      }
      return { rows: [{
        total: "0",
        converted: "0",
        new_customers: "0",
        closed_won: "0",
        revenue: "0",
        pending: "0",
        assigned: "0",
        confirmed: "0",
        completed: "0",
        cancelled: "0",
        id: "employee-1",
        display_name: "Employee",
        bookings: "0",
        reservations: "0",
        completed_tasks: "0",
        month: "2026-07",
        count: "0",
        status: "New",
        source: "web",
        stage: "New",
        property_type: "Flat",
        availability: "Available",
      }] };
    },
  };

  const result = await getReportSummary({ database });
  assert.equal(result.totals.properties, 50);
  assert.equal(result.totals.demo_properties, 50);

  const dealTotals = statements.find((statement) => statement.includes("AS closed_won"));
  const employeeRevenue = statements.find((statement) => statement.includes("AS revenue\n       FROM users"));
  const monthlyRevenue = statements.find((statement) => statement.includes("AS month") && statement.includes("FROM deals"));
  const dealStages = statements.find((statement) => statement.includes("SELECT stage, COUNT(*)::int AS count"));
  const propertyTotals = statements.find((statement) => statement.includes("AS demo_total"));
  assert.match(dealTotals, /FROM deals\s+WHERE archived_at IS NULL/);
  assert.match(dealTotals, /updated_at >= \$1 AND updated_at < \$2/);
  assert.match(employeeRevenue, /d\.archived_at IS NULL/);
  assert.match(employeeRevenue, /d\.updated_at >= \$1 AND d\.updated_at < \$2/);
  assert.match(monthlyRevenue, /updated_at AT TIME ZONE 'Asia\/Kolkata'/);
  assert.match(monthlyRevenue, /archived_at IS NULL/);
  assert.match(monthlyRevenue, /COALESCE\(assigned_to, created_by\) = \$3/);
  assert.match(dealStages, /archived_at IS NULL/);
  assert.match(propertyTotals, /COUNT\(\*\) FILTER \(WHERE is_demo IS TRUE\)::int AS demo_total/);
  assert.doesNotMatch(propertyTotals, /is_demo = FALSE/);
});
