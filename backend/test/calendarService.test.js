import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";
process.env.CRM_INTEGRATION_TOKEN ||= "unit-test-integration-secret-that-is-at-least-thirty-two-characters";

const { createCalendarEvent, listCalendarEvents, updateCalendarEvent } = await import("../src/services/calendarService.js");

const eventRow = {
  id: "c07b7fda-6652-4c4a-9c7d-41c07912e7b0",
  title: "Property follow-up",
  description: "",
  event_type: "Follow-up",
  starts_at: "2026-08-20T04:30:00.000Z",
  ends_at: "2026-08-20T05:30:00.000Z",
  timezone: "Asia/Kolkata",
  assigned_to: null,
  assigned_to_name: null,
  lead_id: null,
  lead_name: null,
  property_id: null,
  property_name: null,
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

test("calendar query combines custom events and non-cancelled site visits by date range", async () => {
  const client = {
    async query(statement) {
      if (statement.includes("FROM calendar_events")) return { rows: [eventRow] };
      if (statement.includes("FROM property_reservations")) return { rows: [] };
      return { rows: [{
        id: "booking-1",
        starts_at: "2026-08-20T03:30:00.000Z",
        timezone: "Asia/Kolkata",
        status: "Confirmed",
        notes: "Bring floor plan",
        lead_id: "76c4c6a9-9b15-4f2e-bec0-3bd85af7727e",
        property_id: "1f2c6c79-8df9-4c79-a9a8-19b0f390f0d7",
        customer_name: "Customer Name",
        property_name: "CRM apartment",
      }] };
    },
  };

  const events = await listCalendarEvents({
    from: "2026-08-01T00:00:00Z",
    to: "2026-09-01T00:00:00Z",
  }, { client });

  assert.equal(events.length, 2);
  assert.equal(events[0].source_type, "site_visit");
  assert.equal(events[0].status, "Confirmed");
  assert.equal(events[1].source_type, "calendar_event");
  assert.match(events[0].title, /Customer Name/);
});

test("calendar includes active reservations as Asia/Kolkata date events", async () => {
  const client = {
    async query(statement) {
      if (statement.includes("FROM property_reservations")) {
        return { rows: [{
          id: "reservation-1",
          lead_id: "lead-1",
          property_id: "property-1",
          reservation_date: "2026-08-20",
          status: "Confirmed",
          assigned_to: null,
          customer_name: "Customer Name",
          property_name: "CRM apartment",
          assigned_to_name: null,
        }] };
      }
      return { rows: [] };
    },
  };
  const events = await listCalendarEvents({
    from: "2026-08-01T00:00:00+05:30",
    to: "2026-09-01T00:00:00+05:30",
  }, { client });

  assert.equal(events.length, 1);
  assert.equal(events[0].source_type, "reservation");
  assert.equal(events[0].event_type, "Reservation");
  assert.equal(events[0].status, "Confirmed");
  assert.equal(events[0].starts_at, "2026-08-19T18:30:00.000Z");
});

test("calendar event creation validates references and persists transactionally", async () => {
  const database = fakeDatabase((statement) => {
    if (statement.includes("SELECT id FROM users")) return { rowCount: 1, rows: [{ id: eventRow.assigned_to }] };
    if (statement.includes("SELECT id FROM leads")) return { rowCount: 1, rows: [{ id: eventRow.lead_id }] };
    if (statement.includes("SELECT id FROM properties")) return { rowCount: 1, rows: [{ id: eventRow.property_id }] };
    if (statement.includes("INSERT INTO calendar_events")) return { rowCount: 1, rows: [{ id: eventRow.id }] };
    if (statement.includes("FROM calendar_events")) return { rowCount: 1, rows: [eventRow] };
    return { rowCount: 1, rows: [] };
  });
  const result = await createCalendarEvent({
    title: "Property follow-up",
    description: "",
    event_type: "Follow-up",
    starts_at: eventRow.starts_at,
    ends_at: eventRow.ends_at,
    timezone: "Asia/Kolkata",
  }, "809f345d-7dc7-4e16-84d2-8e27dbecf2a0", { database });

  assert.equal(result.source_type, "calendar_event");
  assert.equal(result.timezone, "Asia/Kolkata");
  assert.ok(database.statements.some(({ statement }) => statement === "COMMIT"));
  assert.equal(database.wasReleased(), true);
});

test("moving an event cannot leave its end before its start", async () => {
  const database = fakeDatabase((statement) => {
    if (statement.includes("SELECT id, starts_at, ends_at")) {
      return { rowCount: 1, rows: [{ id: eventRow.id, starts_at: eventRow.starts_at, ends_at: eventRow.ends_at }] };
    }
    return { rowCount: 1, rows: [] };
  });
  await assert.rejects(
    updateCalendarEvent(eventRow.id, { starts_at: "2026-08-20T06:00:00.000Z" }, { database }),
    (error) => error.code === "INVALID_EVENT_TIME" && error.status === 400,
  );
  assert.equal(database.statements.some(({ statement }) => statement.startsWith("UPDATE calendar_events")), false);
  assert.ok(database.statements.some(({ statement }) => statement === "ROLLBACK"));
  assert.equal(database.wasReleased(), true);
});
