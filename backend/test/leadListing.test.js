import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";

const { listCustomers, listLeads } = await import("../src/services/leadService.js");

test("lead listings include customer-linked visits, reservations, and booked deals", async () => {
  const statements = [];
  const database = {
    async query(statement) {
      statements.push(statement);
      if (statement.includes("COUNT(*)::int AS total FROM leads l")) return { rows: [{ total: 1 }] };
      return {
        rowCount: 1,
        rows: [{
          id: "lead-1",
          customer_id: "customer-1",
          customer_name: "Customer One",
          property_name: "House One",
          property_location: "Porur",
          property_city: "Chennai",
          property_type: "Villa",
          property_price: "12000000",
          assigned_to: "employee-1",
          assigned_at: "2026-12-24T06:00:00.000Z",
          assignment_status: "assigned",
          assigned_to_name: "Employee B",
          site_visit_reference: "SV-123",
          site_visit_status: "Confirmed",
          property_reservation_reference: "PR-456",
          property_reservation_status: "Reserved",
          booked_deal_id: "deal-789",
          booked_deal_status: "Booked",
          booked_deal_property_name: "House One",
          budget: null,
        }],
      };
    },
  };

  const result = await listLeads({ limit: 1, database });

  assert.equal(result.leads[0].assigned_to_name, "Employee B");
  assert.equal(result.leads[0].assigned_to, "employee-1");
  assert.equal(result.leads[0].assignment_status, "assigned");
  assert.equal(result.leads[0].assigned_at, "2026-12-24T06:00:00.000Z");
  assert.equal(result.leads[0].property_price, 12000000);
  assert.equal(result.leads[0].property_reservation_status, "Reserved");
  assert.equal(result.leads[0].booked_deal_id, "deal-789");
  assert.equal(result.leads[0].booked_deal_status, "Booked");
  const listing = statements.find((statement) => statement.includes("AS site_visit_reference"));
  assert.ok(listing?.includes("UNION ALL"));
  assert.ok(listing?.includes("property_reservations"));
  assert.ok(listing?.includes("booked_deal"));
  assert.ok(listing?.includes("LOWER(BTRIM(d.stage)) IN ('booked', 'won', 'closed won')"));
  assert.ok(listing?.includes("visit_lead.customer_id = l.customer_id"));
  assert.ok(listing?.includes("reservation_lead.customer_id = l.customer_id"));
  assert.ok(listing?.includes("deal_lead.customer_id = l.customer_id"));
  assert.ok(listing?.includes("d.archived_at IS NULL"));
  assert.ok(listing?.includes("COALESCE(l.assigned_to, lead_owner.user_id)"));
  assert.ok(listing?.includes("THEN 'unassigned' ELSE 'assigned' END AS assignment_status"));
  assert.ok(listing?.includes("ORDER BY l.updated_at DESC, l.created_at DESC"));
});

test("customer listing resolves an existing linked lead without inventing a customer record", async () => {
  const statements = [];
  const database = {
    async query(statement) {
      statements.push(statement);
      if (statement.includes("COUNT(*)::int AS total FROM customers c")) return { rows: [{ total: 1 }] };
      return { rowCount: 1, rows: [{
        id: "customer-1",
        full_name: "Customer One",
        primary_lead_id: "lead-1",
        primary_lead_email: "customer@example.com",
        lead_count: 2,
        budget: null,
      }] };
    },
  };

  const result = await listCustomers({ database });

  assert.equal(result.customers[0].primary_lead_id, "lead-1");
  assert.equal(result.customers[0].primary_lead_email, "customer@example.com");
  assert.equal(result.customers[0].lead_count, 2);
  assert.ok(statements.some((statement) => statement.includes("linked.customer_id = c.id")));
});
