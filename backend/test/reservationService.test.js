import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";
process.env.CRM_INTEGRATION_TOKEN ||= "unit-test-integration-secret-that-is-at-least-thirty-two-characters";

const { createReservation, listReservations, updateReservation } = await import("../src/services/reservationService.js");

const reservationId = "c07b7fda-6652-4c4a-9c7d-41c07912e7b0";
const leadId = "76c4c6a9-9b15-4f2e-bec0-3bd85af7727e";
const propertyId = "1f2c6c79-8df9-4c79-a9a8-19b0f390f0d7";
const actorId = "809f345d-7dc7-4e16-84d2-8e27dbecf2a0";

const reservationRow = {
  id: reservationId,
  lead_id: leadId,
  property_id: propertyId,
  deal_id: null,
  customer_name: "Customer Name",
  customer_phone: "+91 98765 43210",
  customer_email: null,
  reservation_date: "2026-08-20",
  amount: "250000.00",
  payment_status: "Pending",
  expires_on: "2026-08-27",
  assigned_to: null,
  status: "Pending",
  lead_status: "Qualified",
  property_name: "CRM apartment",
  property_city: "Chennai",
  deal_amount: null,
  assigned_to_name: null,
  history: [],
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
    wasReleased: () => released,
    async connect() {
      return client;
    },
  };
}

test("reservation creation locks an available CRM property, snapshots its lead, and marks availability reserved", async () => {
  const database = fakeDatabase((statement) => {
    if (statement.includes("UPDATE property_reservations") && statement.includes("RETURNING id, property_id")) {
      return { rowCount: 0, rows: [] };
    }
    if (statement.includes("SELECT id, availability, name FROM properties")) {
      return { rowCount: 1, rows: [{ id: propertyId, availability: "Available", name: "CRM apartment" }] };
    }
    if (statement.includes("SELECT id, customer_name, phone")) {
      return { rowCount: 1, rows: [{
        id: leadId,
        customer_name: "Customer Name",
        phone: "+91 98765 43210",
        email: null,
        status: "Qualified",
      }] };
    }
    if (statement.includes("SELECT COALESCE($1::date")) {
      return { rowCount: 1, rows: [{ reservation_date: "2026-08-20", expires_on: "2026-08-27" }] };
    }
    if (statement.includes("INSERT INTO property_reservations")) {
      return { rowCount: 1, rows: [{ id: reservationId }] };
    }
    if (statement.includes("WHERE r.id = $1")) {
      return { rowCount: 1, rows: [reservationRow] };
    }
    return { rowCount: 1, rows: [] };
  });

  const result = await createReservation({
    lead_id: leadId,
    property_id: propertyId,
    amount: 250000,
    status: "Pending",
  }, actorId, { database });

  assert.equal(result.customer_name, "Customer Name");
  assert.equal(result.amount, 250000);
  assert.ok(database.statements.some(({ statement }) => statement.includes("is_demo = FALSE FOR UPDATE")));
  assert.ok(database.statements.some(({ statement }) => statement.includes("SET availability = 'Reserved'")));
  assert.ok(database.statements.some(({ statement }) => statement.includes("INSERT INTO property_reservation_history")));
  assert.ok(database.statements.some(({ statement }) => statement === "COMMIT"));
  assert.equal(database.wasReleased(), true);
});

test("reservation creation rejects a property that is not available", async () => {
  const database = fakeDatabase((statement) => {
    if (statement.includes("UPDATE property_reservations") && statement.includes("RETURNING id, property_id")) {
      return { rowCount: 0, rows: [] };
    }
    if (statement.includes("SELECT id, availability, name FROM properties")) {
      return { rowCount: 1, rows: [{ id: propertyId, availability: "Reserved", name: "CRM apartment" }] };
    }
    return { rowCount: 0, rows: [] };
  });

  await assert.rejects(
    createReservation({ lead_id: leadId, property_id: propertyId, amount: 250000 }, actorId, { database }),
    (error) => error.code === "PROPERTY_UNAVAILABLE" && error.status === 409,
  );
  assert.equal(database.statements.some(({ statement }) => statement.includes("INSERT INTO property_reservations")), false);
  assert.ok(database.statements.some(({ statement }) => statement === "ROLLBACK"));
  assert.equal(database.wasReleased(), true);
});

test("reservation listing returns each existing booking for a lead without collapsing multiple records", async () => {
  const secondReservationId = "e17b6c0b-df04-44db-bffd-b85c01ae74ab";
  const rows = [
    { ...reservationRow, status: "Confirmed" },
    {
      ...reservationRow,
      id: secondReservationId,
      property_id: "58b6a36e-a0b1-42b2-94cc-26f941647994",
      property_name: "Second CRM apartment",
      reservation_date: "2026-09-20",
      status: "Pending",
    },
  ];
  const database = fakeDatabase((statement) => {
    if (statement.includes("SELECT p.id FROM properties")) return { rowCount: 0, rows: [] };
    if (statement.includes("UPDATE property_reservations") && statement.includes("RETURNING id, property_id")) {
      return { rowCount: 0, rows: [] };
    }
    if (statement.includes("COUNT(*)::int AS total")) {
      return { rowCount: 1, rows: [{ total: 2, active_count: 2, confirmed_count: 1, confirmed_amount: "250000" }] };
    }
    if (statement.includes("FROM property_reservations r") && statement.includes("ORDER BY r.reservation_date")) {
      return { rowCount: rows.length, rows };
    }
    return { rowCount: 0, rows: [] };
  });

  const result = await listReservations({ page: 1, limit: 10 }, { database });

  assert.deepEqual(result.reservations.map((reservation) => reservation.id), [reservationId, secondReservationId]);
  assert.ok(result.reservations.every((reservation) => reservation.lead_id === leadId));
  assert.equal(result.total, 2);
});

test("active reservation filtering and later pages are applied in the database query", async () => {
  const database = fakeDatabase((statement) => {
    if (statement.includes("SELECT p.id FROM properties")) return { rowCount: 0, rows: [] };
    if (statement.includes("UPDATE property_reservations") && statement.includes("RETURNING id, property_id")) {
      return { rowCount: 0, rows: [] };
    }
    if (statement.includes("COUNT(*)::int AS total")) {
      return { rowCount: 1, rows: [{ total: 3, active_count: 3, confirmed_count: 1, confirmed_amount: "250000" }] };
    }
    if (statement.includes("FROM property_reservations r") && statement.includes("ORDER BY r.reservation_date")) {
      return { rowCount: 1, rows: [reservationRow] };
    }
    return { rowCount: 0, rows: [] };
  });

  const result = await listReservations({ status: "Active", page: 2, limit: 1 }, { database });
  const listing = database.statements.find(({ statement }) => (
    statement.includes("FROM property_reservations r") && statement.includes("ORDER BY r.reservation_date")
  ));

  assert.ok(listing.statement.includes("r.status = ANY("));
  assert.deepEqual(listing.values, [["Pending", "Reserved", "Payment Pending", "Confirmed"], 1, 1]);
  assert.equal(result.page, 2);
  assert.equal(result.total, 3);
});

test("cancelling a reservation writes history and releases the property", async () => {
  const database = fakeDatabase((statement) => {
    if (statement.includes("UPDATE property_reservations") && statement.includes("RETURNING id, property_id")) {
      return { rowCount: 0, rows: [] };
    }
    if (statement.includes("SELECT property_id FROM property_reservations")) {
      return { rowCount: 1, rows: [{ property_id: propertyId }] };
    }
    if (statement.includes("FROM property_reservations WHERE id = $1 FOR UPDATE")) {
      return { rowCount: 1, rows: [{
        ...reservationRow,
        reservation_date: "2026-08-20",
        expires_on: "2026-08-27",
      }] };
    }
    if (statement.includes("WHERE r.id = $1")) {
      return { rowCount: 1, rows: [{ ...reservationRow, status: "Cancelled" }] };
    }
    return { rowCount: 1, rows: [] };
  });

  const result = await updateReservation(reservationId, { status: "Cancelled" }, actorId, { database });
  assert.equal(result.status, "Cancelled");
  assert.ok(database.statements.some(({ statement }) => statement.includes("VALUES ($1, 'status_changed'")));
  assert.ok(database.statements.some(({ statement }) => statement.includes("SET availability = 'Available'")));
  assert.equal(database.wasReleased(), true);
});

test("only a reservation transition to confirmed queues a Telegram notification", async () => {
  const database = fakeDatabase((statement) => {
    if (statement.includes("UPDATE property_reservations") && statement.includes("RETURNING id, property_id")) {
      return { rowCount: 0, rows: [] };
    }
    if (statement.includes("SELECT property_id FROM property_reservations")) {
      return { rowCount: 1, rows: [{ property_id: propertyId }] };
    }
    if (statement.includes("FROM property_reservations WHERE id = $1 FOR UPDATE")) {
      return { rowCount: 1, rows: [{
        ...reservationRow,
        reservation_date: "2026-08-20",
        expires_on: "2026-08-27",
        status: "Pending",
      }] };
    }
    if (statement.includes("WHERE r.id = $1")) {
      return { rowCount: 1, rows: [{ ...reservationRow, status: "Confirmed" }] };
    }
    return { rowCount: 1, rows: [] };
  });
  const deliveries = [];

  const result = await updateReservation(
    reservationId,
    { status: "Confirmed" },
    actorId,
    {
      database,
      dispatchBookingConfirmation: async (id) => deliveries.push(id),
    },
  );

  assert.equal(result.status, "Confirmed");
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0], reservationId);
  assert.ok(database.statements.some(({ statement }) => statement.includes("INSERT INTO telegram_booking_notifications")));
  assert.ok(database.statements.some(({ statement }) => statement === "COMMIT"));
});
