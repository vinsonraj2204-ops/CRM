import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";
process.env.CRM_INTEGRATION_TOKEN ||= "unit-test-integration-secret-that-is-at-least-thirty-two-characters";

const {
  checkAvailability,
  createSiteVisit,
  findExistingSiteVisitForCustomer,
  requestSiteVisitAssistance,
  updateSiteVisit,
} = await import("../src/services/siteVisitService.js");
const { setNotificationSocketServer } = await import("../src/services/notificationSocket.js");

const visitId = "c07b7fda-6652-4c4a-9c7d-41c07912e7b0";
const leadId = "76c4c6a9-9b15-4f2e-bec0-3bd85af7727e";
const oldAssignee = "809f345d-7dc7-4e16-84d2-8e27dbecf2a0";
const newAssignee = "ef6539ad-22c4-4fd0-b662-e8bb1f83e64f";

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

test("existing booking lookup uses the exact customer and property and only active statuses", async () => {
  const statements = [];
  const existingBooking = { id: "existing-visit", status: "Rescheduled" };
  const result = await findExistingSiteVisitForCustomer(
    "customer-id",
    "CRM",
    "property-id",
    {
      database: {
        async query(statement, values) {
          statements.push({ statement, values });
          return { rowCount: 1, rows: [existingBooking] };
        },
      },
    },
  );

  assert.equal(result, existingBooking);
  assert.deepEqual(statements[0].values, ["customer-id", "CRM", "property-id"]);
  assert.match(statements[0].statement, /l\.customer_id = \$1/);
  assert.match(statements[0].statement, /v\.property_source = \$2/);
  assert.match(statements[0].statement, /v\.source_property_id = \$3/);
  assert.match(statements[0].statement, /'pending assignment'.*'rescheduled'/s);
  assert.doesNotMatch(statements[0].statement, /'cancelled'.*'completed'/s);
});

test("verified customer booking validation returns the existing visit without creating another", async () => {
  const statements = [];
  const customerId = "customer-id";
  const existingVisit = {
    id: "existing-visit",
    lead_id: "other-lead",
    property_id: null,
    property_source: "LOCAL_AI",
    source_property_id: "CHN-001",
    property_snapshot: {
      property_id: "CHN-001",
      property_name: "Porur Garden Villa",
      location: "Porur, Chennai",
      price: 12500000,
      property_type: "Villa",
      property_source: "LOCAL_AI",
      original_source_property_id: "CHN-001",
    },
    availability_status: "Not Yet Verified",
    starts_at: "2030-08-20T04:30:00.000Z",
    timezone: "Asia/Kolkata",
    source: "AI Agent",
    status: "Confirmed",
    customer_name: "Verified Customer",
    phone: "+919876543210",
    email: "customer@example.test",
    property_name: "Porur Garden Villa",
    reference: "SV-EXISTING",
  };
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("FROM leads WHERE id = $1 FOR UPDATE")) {
        return { rowCount: 1, rows: [{
          id: leadId,
          customer_id: customerId,
          customer_name: "Verified Customer",
          phone: "+919876543210",
          email: "customer@example.test",
          status: "Qualified",
        }] };
      }
      if (statement === "SELECT customer_id FROM leads WHERE id = $1") {
        return { rowCount: 1, rows: [{ customer_id: customerId }] };
      }
      if (statement.includes("FROM site_visits") && statement.includes("ORDER BY created_at LIMIT 1")) {
        return { rowCount: 0, rows: [] };
      }
      if (statement.includes("FROM site_visits v") && statement.includes("l.customer_id = $1")) {
        return { rowCount: 1, rows: [existingVisit] };
      }
      throw new Error(`Unexpected query: ${statement}`);
    },
  };

  const result = await createSiteVisit({
    lead_id: leadId,
    property_id: null,
    property_source: "LOCAL_AI",
    original_source_property_id: "CHN-001",
    property_snapshot: existingVisit.property_snapshot,
    customer_name: "Verified Customer",
    phone: "+919876543210",
    email: "customer@example.test",
    starts_at: "2030-08-21T04:30:00.000Z",
    timezone: "Asia/Kolkata",
    source: "Telegram",
    conversation_id: "verified-telegram-conversation",
  }, {
    client,
    allowCustomerWideLookup: true,
  });

  assert.equal(result.already_booked, true);
  assert.equal(result.duplicate, true);
  assert.equal(result.id, existingVisit.id);
  assert.equal(result.existing_booking.reference, "SV-EXISTING");
  assert.equal(
    statements.some(({ statement }) => statement.includes("INSERT INTO site_visits")),
    false,
  );
});

test("AI Agent booking for an existing customer creates another local-property visit without duplicating the customer", async () => {
  const statements = [];
  const customerId = "53c4c6a9-9b15-4f2e-bec0-3bd85af7727e";
  const localPropertyId = "CHN-001";
  const propertySnapshot = {
    property_id: localPropertyId,
    property_name: "Porur Garden Villa",
    location: "Porur, Chennai",
    price: 12500000,
    property_type: "Villa",
    property_source: "LOCAL_AI",
    original_source_property_id: localPropertyId,
  };
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("FROM leads WHERE id = $1 FOR UPDATE")) {
        return { rowCount: 1, rows: [{ id: leadId, customer_id: customerId, status: "Qualified" }] };
      }
      if (statement.includes("FROM customers") && statement.includes("FOR UPDATE")) {
        return { rowCount: 1, rows: [{ id: customerId, phone_match: true, email_match: false }] };
      }
      if (statement.includes("INSERT INTO customers")) {
        return { rowCount: 1, rows: [{ id: customerId }] };
      }
      if (statement.startsWith("UPDATE customers SET")) {
        return { rowCount: 1, rows: [{ id: customerId }] };
      }
      if (statement.includes("UPDATE leads SET") && statement.includes("customer_id = COALESCE")) {
        return { rowCount: 1, rows: [{
          id: leadId,
          customer_name: "Customer Name",
          phone: "+91 98765 43210",
          email: null,
          customer_id: customerId,
        }] };
      }
      if (statement === "SELECT customer_id FROM leads WHERE id = $1") {
        return { rowCount: 1, rows: [{ customer_id: customerId }] };
      }
      if (statement.includes("FROM site_visits") && statement.includes("ORDER BY created_at LIMIT 1")) {
        return { rowCount: 0, rows: [] };
      }
      if (statement.includes("SELECT id FROM site_visits WHERE idempotency_key")) {
        return { rowCount: 0, rows: [] };
      }
      if (statement.includes("AS booked")) return { rowCount: 1, rows: [{ booked: false }] };
      if (statement.includes("INSERT INTO site_visits")) {
        return { rowCount: 1, rows: [{
          id: visitId,
          lead_id: leadId,
          property_id: null,
          property_source: "LOCAL_AI",
          source_property_id: localPropertyId,
          property_snapshot: propertySnapshot,
          availability_status: "Not Yet Verified",
          starts_at: "2026-08-20T04:30:00.000Z",
          status: "Pending confirmation",
          customer_location: "Porur property location",
        }] };
      }
      return { rowCount: 1, rows: [] };
    },
  };

  const result = await createSiteVisit({
    lead_id: leadId,
    property_id: null,
    property_source: "LOCAL_AI",
    original_source_property_id: localPropertyId,
    property_snapshot: propertySnapshot,
    customer_name: "Customer Name",
    phone: "+91 98765 43210",
    source: "AI Agent",
    starts_at: "2026-08-20T04:30:00.000Z",
    timezone: "Asia/Kolkata",
    customer_location: "Porur property location",
  }, { client, syncLeadContact: true });

  const insert = statements.find(({ statement }) => statement.includes("INSERT INTO site_visits"));
  const customerInsert = statements.find(({ statement }) => statement.includes("INSERT INTO customers"));
  const leadContactUpdate = statements.find(({ statement }) => (
    statement.includes("UPDATE leads SET") && statement.includes("customer_id = COALESCE")
  ));
  assert.equal(result.property_id, null);
  assert.equal(result.property.property_id, localPropertyId);
  assert.equal(result.status, "Pending confirmation");
  assert.equal(insert.values[2], null);
  assert.equal(insert.values[3], "LOCAL_AI");
  assert.equal(insert.values[4], localPropertyId);
  assert.deepEqual(JSON.parse(insert.values[5]), propertySnapshot);
  assert.equal(insert.values[6], "Not Yet Verified");
  assert.equal(insert.values[9], "Porur property location");
  assert.equal(result.availability_status, "Not Yet Verified");
  assert.equal(customerInsert, undefined);
  assert.equal(leadContactUpdate.values[1], customerId);
  assert.equal(leadContactUpdate.values[4], "919876543210");
  assert.equal(result.lead.customer_name, "Customer Name");
  assert.equal(statements.some(({ statement }) => statement.includes("INSERT INTO notifications")), true);
});

test("booking notifications emit only after the booking transaction commits", async () => {
  const statements = [];
  const client = {
    async query(statement) {
      statements.push(statement);
      if (statement.includes("FROM leads WHERE id = $1 FOR UPDATE")) {
        return { rowCount: 1, rows: [{ id: leadId, customer_name: "Customer", phone: "555", status: "Qualified" }] };
      }
      if (statement.includes("FROM site_visits") && statement.includes("ORDER BY created_at LIMIT 1")) {
        return { rowCount: 0, rows: [] };
      }
      if (statement.includes("SELECT id FROM site_visits WHERE idempotency_key")) return { rowCount: 0, rows: [] };
      if (statement.includes("AS booked")) return { rowCount: 1, rows: [{ booked: false }] };
      if (statement.includes("INSERT INTO site_visits")) {
        return { rowCount: 1, rows: [{
          id: visitId,
          lead_id: leadId,
          property_id: null,
          property_source: "LOCAL_AI",
          source_property_id: "CHN-001",
          property_snapshot: { property_name: "Porur Home" },
          starts_at: "2030-08-20T04:30:00.000Z",
          status: "Pending Assignment",
          source: "Telegram",
        }] };
      }
      if (statement.includes("INSERT INTO notifications")) {
        return { rowCount: 1, rows: [{ id: "booking-notification", channel: "telegram" }] };
      }
      if (statement.includes("UPDATE leads SET status = 'Site Visit'")) {
        return { rowCount: 1, rows: [{ customer_id: null }] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const database = { async connect() { return client; } };
  const events = [];
  setNotificationSocketServer({
    to(room) {
      return {
        emit(event, payload) {
          events.push({ room, event, payload });
          assert.ok(statements.includes("COMMIT"));
        },
      };
    },
  });

  try {
    await createSiteVisit({
      lead_id: leadId,
      property_id: null,
      property_source: "LOCAL_AI",
      original_source_property_id: "CHN-001",
      property_snapshot: {
        property_id: "CHN-001",
        property_name: "Porur Home",
        location: "Porur, Chennai",
        property_type: "Villa",
        property_source: "LOCAL_AI",
        original_source_property_id: "CHN-001",
      },
      customer_name: "Customer",
      phone: "555",
      starts_at: "2030-08-20T04:30:00.000Z",
      timezone: "Asia/Kolkata",
      source: "Telegram",
      telegram_chat_id: "123456789",
      conversation_id: "telegram-conversation",
    }, { database, suppressTelegramNotification: true });
  } finally {
    setNotificationSocketServer(null);
  }

  assert.deepEqual(events, [{
    room: "crm-notification-employees",
    event: "notification:created",
    payload: {
      notificationId: "booking-notification",
      channel: "telegram",
      kind: "site_visit",
    },
  }]);
});

test("CRM property visits are not restricted by availability status", async () => {
  const statements = [];
  const crmPropertyId = "1f2c6c79-8df9-4c79-a9a8-19b0f390f0d7";
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("SELECT id FROM properties WHERE id = $1 FOR UPDATE")) {
        return { rowCount: 1, rows: [{ id: crmPropertyId }] };
      }
      if (statement.includes("FROM properties") && statement.includes("archived_at IS NULL")) {
        return { rowCount: 1, rows: [{
          id: crmPropertyId,
          name: "CRM apartment",
          property_type: "Apartment",
          location: "Porur",
          city: "Chennai",
          price: 12500000,
          availability: "Sold",
          images: [],
        }] };
      }
      if (statement.includes("FROM leads WHERE id = $1 FOR UPDATE")) {
        return { rowCount: 1, rows: [{ id: leadId, status: "Qualified" }] };
      }
      if (statement.includes("FROM site_visits") && statement.includes("ORDER BY created_at LIMIT 1")) {
        return { rowCount: 0, rows: [] };
      }
      if (statement.includes("SELECT id FROM site_visits WHERE idempotency_key")) {
        return { rowCount: 0, rows: [] };
      }
      if (statement.includes("AS booked")) return { rowCount: 1, rows: [{ booked: false }] };
      if (statement.includes("INSERT INTO site_visits")) {
        return { rowCount: 1, rows: [{
          id: visitId,
          lead_id: leadId,
          property_id: crmPropertyId,
          property_source: "CRM",
          source_property_id: crmPropertyId,
          property_snapshot: {},
          starts_at: "2026-08-20T04:30:00.000Z",
          status: "Pending confirmation",
        }] };
      }
      return { rowCount: 1, rows: [] };
    },
  };

  const result = await createSiteVisit({
    lead_id: leadId,
    property_id: crmPropertyId,
    property_source: "CRM",
    original_source_property_id: crmPropertyId,
    customer_name: "Customer Name",
    phone: "+91 98765 43210",
    starts_at: "2026-08-20T04:30:00.000Z",
    timezone: "Asia/Kolkata",
  }, { client });

  assert.equal(result.property.availability, "Sold");
  assert.equal(result.property_id, crmPropertyId);
  const propertyLookup = statements.find(({ statement }) => statement.includes("FROM properties") && statement.includes("archived_at IS NULL"));
  assert.doesNotMatch(propertyLookup.statement, /availability\s*=\s*'Available'/i);
});

test("Telegram site visits remain pending assignment until a CRM employee is manually selected", async () => {
  const crmPropertyId = "1f2c6c79-8df9-4c79-a9a8-19b0f390f0d7";
  const database = fakeDatabase((statement, values) => {
    if (statement.includes("SELECT id FROM properties WHERE id = $1 FOR UPDATE")) {
      return { rowCount: 1, rows: [{ id: crmPropertyId }] };
    }
    if (statement.includes("FROM properties") && statement.includes("archived_at IS NULL")) {
      return { rowCount: 1, rows: [{
        id: crmPropertyId,
        name: "Porur Heights",
        property_type: "Apartment",
        location: "Porur",
        city: "Chennai",
        full_address: "Porur, Chennai",
        price: 7500000,
        availability: "Available",
        images: [],
      }] };
    }
    if (statement.includes("FROM leads WHERE id = $1 FOR UPDATE")) {
      return { rowCount: 1, rows: [{ id: leadId, customer_name: "Customer Name", phone: "+919876543210", status: "Qualified" }] };
    }
    if (statement.includes("ORDER BY created_at LIMIT 1")) return { rowCount: 0, rows: [] };
    if (statement.includes("SELECT id FROM site_visits WHERE idempotency_key")) return { rowCount: 0, rows: [] };
    if (statement.includes("AS booked")) return { rowCount: 1, rows: [{ booked: false }] };
    if (statement.includes("INSERT INTO site_visits")) {
      return { rowCount: 1, rows: [{
        id: visitId,
        lead_id: leadId,
        property_id: crmPropertyId,
        property_source: "CRM",
        source_property_id: crmPropertyId,
        property_snapshot: { property_name: "Porur Heights" },
        starts_at: "2026-08-20T04:30:00.000Z",
        status: values[11],
        assigned_to: values[16],
      }] };
    }
    return { rowCount: 1, rows: [] };
  });

  test("availability conflict includes only real free alternatives from the requested Kolkata date", async () => {
    const statements = [];
    const database = {
      async query(statement, values) {
        statements.push({ statement, values });
        if (statement.includes("AS booked")) return { rowCount: 1, rows: [{ booked: true }] };
        return { rowCount: 1, rows: [
          { starts_at: "2030-08-20T04:30:00.000Z" },
          { starts_at: "2030-08-20T05:30:00.000Z" },
        ] };
      },
    };

    const result = await checkAvailability(
      "CHN-001",
      "2030-08-20T03:30:00.000Z",
      "LOCAL_AI",
      { database },
    );

    assert.equal(result.available, false);
    assert.deepEqual(result.alternatives, [
      "2030-08-20T04:30:00.000Z",
      "2030-08-20T05:30:00.000Z",
    ]);
    assert.match(statements[1].statement, /status NOT IN \('Cancelled', 'Completed', 'Rescheduled'\)/);
    assert.deepEqual(statements[1].values, ["LOCAL_AI", "CHN-001", "2030-08-20T03:30:00.000Z"]);
  });
  const visit = await createSiteVisit({
    lead_id: leadId,
    property_id: crmPropertyId,
    property_source: "CRM",
    original_source_property_id: crmPropertyId,
    customer_name: "Customer Name",
    phone: "+919876543210",
    starts_at: "2026-08-20T04:30:00.000Z",
    timezone: "Asia/Kolkata",
    source: "Telegram",
    telegram_chat_id: "123456789",
    conversation_id: "telegram-conversation",
    idempotency_key: "telegram-visit-pending-assignment",
  }, {
    client: await database.connect(),
    suppressTelegramNotification: true,
  });

  assert.equal(visit.status, "Pending Assignment");
  assert.equal(visit.assigned_to, null);
  const insert = database.statements.find(({ statement }) => statement.includes("INSERT INTO site_visits"));
  assert.equal(insert.values[11], "Pending Assignment");
  assert.equal(insert.values[16], null);
  assert.equal(insert.values[17], "123456789");
  assert.equal(database.statements.some(({ statement }) => statement.includes("INSERT INTO telegram_site_visit_notifications")), false);
});

test("a concurrent duplicate site visit resolves to the already persisted booking", async () => {
  const statements = [];
  let identityLookups = 0;
  const existingVisit = {
    id: visitId,
    lead_id: leadId,
    property_id: null,
    property_source: "LOCAL_AI",
    source_property_id: "CHN-001",
    property_snapshot: { property_name: "Porur Garden Villa" },
    starts_at: "2026-08-20T04:30:00.000Z",
    status: "Pending confirmation",
  };
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("FROM leads WHERE id = $1 FOR UPDATE")) {
        return { rowCount: 1, rows: [{ id: leadId, status: "Site Visit" }] };
      }
      if (statement.includes("ORDER BY created_at LIMIT 1")) {
        identityLookups += 1;
        return identityLookups === 1
          ? { rowCount: 0, rows: [] }
          : { rowCount: 1, rows: [existingVisit] };
      }
      if (statement.includes("SELECT id FROM site_visits WHERE idempotency_key")) {
        return { rowCount: 0, rows: [] };
      }
      if (statement.includes("AS booked")) return { rowCount: 1, rows: [{ booked: false }] };
      if (statement.includes("INSERT INTO site_visits")) return { rowCount: 0, rows: [] };
      return { rowCount: 1, rows: [] };
    },
  };

  const result = await createSiteVisit({
    lead_id: leadId,
    property_id: null,
    property_source: "LOCAL_AI",
    original_source_property_id: "CHN-001",
    property_snapshot: {
      property_id: "CHN-001",
      property_name: "Porur Garden Villa",
      location: "Porur, Chennai",
      price: 12500000,
      property_type: "Villa",
      property_source: "LOCAL_AI",
      original_source_property_id: "CHN-001",
    },
    customer_name: "Customer Name",
    phone: "+91 98765 43210",
    starts_at: "2026-08-20T04:30:00.000Z",
    timezone: "Asia/Kolkata",
  }, { client });

  assert.equal(result.id, visitId);
  assert.equal(result.duplicate, true);
  assert.equal(statements.some(({ statement }) => statement.includes("INSERT INTO site_visit_history")), false);
  assert.equal(statements.some(({ statement }) => statement.includes("INSERT INTO notifications")), false);
});

test("availability checks use source identifiers and report conflicts without reserving properties", async () => {
  const statements = [];
  const database = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("FROM properties")) return { rowCount: 1, rows: [{ id: values[0] }] };
      if (statement.includes("AS booked")) return { rowCount: 1, rows: [{ booked: true }] };
      return { rowCount: 0, rows: [] };
    },
  };

  const result = await checkAvailability(
    "CHN-001",
    "2026-12-20T05:30:00.000Z",
    "LOCAL_AI",
    { database },
  );

  assert.deepEqual(result, { available: false, alternatives: [] });
  assert.equal(statements.length, 2);
  assert.deepEqual(statements[0].values, ["LOCAL_AI", "CHN-001", "2026-12-20T05:30:00.000Z"]);
});

test("CRM availability validates the CRM ID and checks the requested start time", async () => {
  const statements = [];
  const database = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("FROM properties")) return { rowCount: 1, rows: [{ id: values[0] }] };
      return { rowCount: 1, rows: [{ booked: false }] };
    },
  };
  const result = await checkAvailability(
    "1f2c6c79-8df9-4c79-a9a8-19b0f390f0d7",
    "2026-12-20T05:30:00.000Z",
    "CRM",
    { database },
  );

  assert.deepEqual(result, { available: true, alternatives: [] });
  assert.equal(statements.length, 2);
  assert.equal(statements[0].values[0], "1f2c6c79-8df9-4c79-a9a8-19b0f390f0d7");
  assert.deepEqual(statements[1].values, ["CRM", "1f2c6c79-8df9-4c79-a9a8-19b0f390f0d7", "2026-12-20T05:30:00.000Z"]);
});

test("site visit can be reassigned and completed with persisted history without changing property availability", async () => {
  const database = fakeDatabase((statement) => {
    if (statement.includes("FROM site_visits WHERE id = $1 FOR UPDATE")) {
      return { rowCount: 1, rows: [{
        id: visitId,
        lead_id: leadId,
        property_id: null,
        property_snapshot: { property_name: "Property", location: "Porur", city: "Chennai", price: 12500000 },
        status: "Confirmed",
        starts_at: "2026-08-20T04:30:00.000Z",
        assigned_to: oldAssignee,
      }] };
    }
    if (statement.includes("SELECT id, display_name, email FROM users")) {
      return { rowCount: 1, rows: [{ id: newAssignee, display_name: "New Assignee", email: "assignee@example.test" }] };
    }
    if (statement.includes("SELECT l.customer_name, l.phone, v.starts_at")) {
      return { rowCount: 1, rows: [{
        customer_name: "Customer Name",
        phone: "+919876543210",
        starts_at: "2026-08-20T04:30:00.000Z",
        timezone: "Asia/Kolkata",
        customer_location: "Porur",
        property_name: "Property",
        property_location: "Porur",
        property_city: "Chennai",
        assigned_name: "New Assignee",
        assigned_email: "assignee@example.test",
      }] };
    }
    if (statement.includes("SELECT id, status, customer_name FROM leads")) {
      return { rowCount: 1, rows: [{ id: leadId, status: "Site Visit", customer_name: "Customer Name" }] };
    }
    if (statement.includes("UPDATE site_visits")) {
      return { rowCount: 1, rows: [{
        id: visitId,
        lead_id: leadId,
        property_id: "1f2c6c79-8df9-4c79-a9a8-19b0f390f0d7",
        status: "Completed",
        assigned_to: newAssignee,
      }] };
    }
    return { rowCount: 1, rows: [] };
  });

  const result = await updateSiteVisit(visitId, {
    status: "Completed",
    assigned_to: newAssignee,
  }, { actorId: oldAssignee, database });

  assert.equal(result.status, "Completed");
  assert.equal(result.assigned_to, newAssignee);
  const historyWrites = database.statements.filter(({ statement }) => statement.includes("INSERT INTO site_visit_history"));
  assert.equal(historyWrites.length, 2);
  assert.equal(historyWrites[0].values[1], "status_changed");
  assert.equal(historyWrites[1].values[1], "reassigned");
  assert.equal(historyWrites[1].values[2], JSON.stringify({
    previous: oldAssignee,
    next: newAssignee,
    next_name: "New Assignee",
  }));
  assert.equal(database.statements.some(({ statement }) => /UPDATE properties/i.test(statement)), false);
  assert.ok(database.statements.some(({ statement }) => statement === "COMMIT"));
  assert.equal(database.wasReleased(), true);
});

test("a CRM confirmation queues a customer Telegram status update", async () => {
  const database = fakeDatabase((statement) => {
    if (statement.includes("FROM site_visits WHERE id = $1 FOR UPDATE")) {
      return { rowCount: 1, rows: [{
        id: visitId,
        lead_id: leadId,
        status: "Pending Assignment",
        starts_at: "2026-08-20T04:30:00.000Z",
        assigned_to: null,
        source: "Telegram",
      }] };
    }
    if (statement.includes("INSERT INTO site_visit_history")) {
      return { rowCount: 1, rows: [{ id: "history-confirmed" }] };
    }
    if (statement.includes("UPDATE site_visits")) {
      return { rowCount: 1, rows: [{
        id: visitId,
        lead_id: leadId,
        status: "Confirmed",
        starts_at: "2026-08-20T04:30:00.000Z",
        assigned_to: null,
        source: "Telegram",
      }] };
    }
    if (statement.includes("SELECT l.customer_name, l.phone, v.starts_at")) {
      return { rowCount: 1, rows: [{
        customer_name: "Customer Name",
        phone: "+919876543210",
        starts_at: "2026-08-20T04:30:00.000Z",
        timezone: "Asia/Kolkata",
        customer_location: "Porur",
        property_name: "Property",
        property_location: "Porur",
        property_city: "Chennai",
      }] };
    }
    if (statement.includes("SELECT id, status, customer_name FROM leads")) {
      return { rowCount: 1, rows: [{ id: leadId, status: "Site Visit", customer_name: "Customer Name" }] };
    }
    if (statement.includes("SELECT id, status, customer_name FROM leads")) {
      return { rowCount: 1, rows: [{ id: leadId, status: "Site Visit", customer_name: "Customer Name" }] };
    }
    return { rowCount: 1, rows: [] };
  });

  await updateSiteVisit(visitId, { status: "Confirmed" }, { database });

  const notification = database.statements.find(({ statement }) => (
    statement.includes("INSERT INTO telegram_site_visit_notifications")
  ));
  assert.ok(notification);
  assert.deepEqual(notification.values, [
    visitId,
    "confirmed",
    "history:history-confirmed:confirmed",
  ]);
});

test("a CRM completion queues a customer Telegram status update", async () => {
  const database = fakeDatabase((statement) => {
    if (statement.includes("FROM site_visits WHERE id = $1 FOR UPDATE")) {
      return { rowCount: 1, rows: [{
        id: visitId,
        lead_id: leadId,
        property_id: null,
        property_snapshot: { property_name: "Porur Villa", location: "Porur", city: "Chennai", price: 12500000 },
        status: "Confirmed",
        starts_at: "2026-08-20T04:30:00.000Z",
        assigned_to: oldAssignee,
        source: "Telegram",
      }] };
    }
    if (statement.includes("INSERT INTO site_visit_history")) {
      return { rowCount: 1, rows: [{ id: "history-completed" }] };
    }
    if (statement.includes("UPDATE site_visits")) {
      return { rowCount: 1, rows: [{
        id: visitId,
        lead_id: leadId,
        status: "Completed",
        starts_at: "2026-08-20T04:30:00.000Z",
        assigned_to: null,
        source: "Telegram",
      }] };
    }
    if (statement.includes("SELECT l.customer_name, l.phone, v.starts_at")) {
      return { rowCount: 1, rows: [{
        customer_name: "Customer Name",
        phone: "+919876543210",
        starts_at: "2026-08-20T04:30:00.000Z",
        timezone: "Asia/Kolkata",
        customer_location: "Porur",
        property_name: "Property",
        property_location: "Porur",
        property_city: "Chennai",
      }] };
    }
    if (statement.includes("SELECT id, status, customer_name FROM leads")) {
      return { rowCount: 1, rows: [{ id: leadId, status: "Site Visit", customer_name: "Customer Name" }] };
    }
    return { rowCount: 1, rows: [] };
  });

  await updateSiteVisit(visitId, { status: "Completed" }, { database });

  const notification = database.statements.find(({ statement }) => (
    statement.includes("INSERT INTO telegram_site_visit_notifications")
  ));
  assert.ok(notification);
  assert.deepEqual(notification.values, [
    visitId,
    "completed",
    "history:history-completed:completed",
  ]);
});

test("completing a site visit creates one assigned deal and follow-up task in the transaction", async () => {
  let visitStatus = "Confirmed";
  let dealCount = 0;
  let taskCount = 0;
  const database = fakeDatabase((statement, values = []) => {
    if (statement.includes("FROM site_visits WHERE id = $1 FOR UPDATE")) {
      return { rowCount: 1, rows: [{
        id: visitId,
        lead_id: leadId,
        property_id: null,
        property_snapshot: {
          property_name: "Porur Villa",
          location: "Porur",
          city: "Chennai",
          price: 12500000,
        },
        status: visitStatus,
        starts_at: "2026-08-20T04:30:00.000Z",
        timezone: "Asia/Kolkata",
        assigned_to: oldAssignee,
        source: "CRM",
      }] };
    }
    if (statement.startsWith("UPDATE site_visits SET")) {
      visitStatus = values[0];
      return { rowCount: 1, rows: [{
        id: visitId,
        lead_id: leadId,
        property_id: null,
        status: visitStatus,
        assigned_to: oldAssignee,
        source: "CRM",
      }] };
    }
    if (statement.includes("SELECT id, status, customer_name FROM leads")) {
      return { rowCount: 1, rows: [{ id: leadId, status: "Site Visit", customer_name: "Customer Name" }] };
    }
    if (statement.includes("FROM deals")) return { rowCount: 0, rows: [] };
    if (statement.startsWith("INSERT INTO deals")) {
      dealCount += 1;
      return { rowCount: 1, rows: [{ id: "created-deal" }] };
    }
    if (statement.startsWith("INSERT INTO tasks")) {
      taskCount += 1;
      return { rowCount: 1, rows: [{ id: "follow-up-task" }] };
    }
    if (statement.includes("SELECT l.customer_name, l.phone, v.starts_at")) {
      return { rowCount: 1, rows: [{
        customer_name: "Customer Name",
        phone: "+919876543210",
        starts_at: "2026-08-20T04:30:00.000Z",
        timezone: "Asia/Kolkata",
        customer_location: "Porur",
        property_name: "Porur Villa",
        property_location: "Porur",
        property_city: "Chennai",
      }] };
    }
    return { rowCount: 1, rows: [] };
  });

  await updateSiteVisit(visitId, { status: "Completed" }, { actorId: oldAssignee, database });
  await updateSiteVisit(visitId, { status: "Completed" }, { actorId: oldAssignee, database });

  const dealInsert = database.statements.find(({ statement }) => statement.startsWith("INSERT INTO deals"));
  const taskInsert = database.statements.find(({ statement }) => statement.startsWith("INSERT INTO tasks"));
  assert.equal(dealCount, 1);
  assert.equal(taskCount, 1);
  assert.equal(dealInsert.values[1], leadId);
  assert.equal(dealInsert.values[3], 12500000);
  assert.equal(dealInsert.values[6], oldAssignee);
  assert.equal(dealInsert.values[7], visitId);
  assert.match(taskInsert.statement, /AT TIME ZONE 'Asia\/Kolkata'\)::date \+ 1/);
  assert.equal(taskInsert.values[3], oldAssignee);
  assert.equal(taskInsert.values[5], leadId);
  assert.equal(taskInsert.values[7], visitId);
  assert.equal(database.statements.filter(({ statement }) => statement === "BEGIN").length, 2);
  assert.equal(database.statements.filter(({ statement }) => statement === "COMMIT").length, 2);
});

test("completing a visit advances an existing open deal and requires an assigned employee", async () => {
  let dealUpdate;
  const database = fakeDatabase((statement, values = []) => {
    if (statement.includes("FROM site_visits WHERE id = $1 FOR UPDATE")) {
      return { rowCount: 1, rows: [{
        id: visitId,
        lead_id: leadId,
        property_id: "1f2c6c79-8df9-4c79-a9a8-19b0f390f0d7",
        property_snapshot: { property_name: "Porur Villa" },
        status: "Confirmed",
        starts_at: "2026-08-20T04:30:00.000Z",
        assigned_to: oldAssignee,
        source: "CRM",
      }] };
    }
    if (statement.includes("FROM properties WHERE id = $1")) {
      return { rowCount: 1, rows: [{
        id: "1f2c6c79-8df9-4c79-a9a8-19b0f390f0d7",
        name: "Porur Villa",
        location: "Porur",
        city: "Chennai",
        price: 12500000,
      }] };
    }
    if (statement.includes("FROM leads WHERE id = $1 FOR UPDATE")) {
      return { rowCount: 1, rows: [{ id: leadId, status: "Site Visit", customer_name: "Customer Name" }] };
    }
    if (statement.includes("FROM deals")) {
      return { rowCount: 1, rows: [{ id: "existing-deal", stage: "Site Visit" }] };
    }
    if (statement.includes("UPDATE deals")) {
      dealUpdate = { statement, values };
      return { rowCount: 1, rows: [] };
    }
    if (statement.includes("SELECT l.customer_name, l.phone, v.starts_at")) {
      return { rowCount: 1, rows: [{
        customer_name: "Customer Name",
        phone: "+919876543210",
        starts_at: "2026-08-20T04:30:00.000Z",
        timezone: "Asia/Kolkata",
        customer_location: "Porur",
        property_name: "Porur Villa",
        property_location: "Porur",
        property_city: "Chennai",
      }] };
    }
    return { rowCount: 1, rows: [] };
  });

  await updateSiteVisit(visitId, { status: "Completed" }, { actorId: oldAssignee, database });
  assert.ok(dealUpdate);
  assert.equal(dealUpdate.values[1], "Negotiation");
  assert.equal(dealUpdate.values[2], oldAssignee);
  assert.equal(dealUpdate.values[3], visitId);
  assert.equal(database.statements.some(({ statement }) => statement.startsWith("INSERT INTO deals")), false);

  const unassignedDatabase = fakeDatabase((statement) => {
    if (statement.includes("FROM site_visits WHERE id = $1 FOR UPDATE")) {
      return { rowCount: 1, rows: [{
        id: visitId,
        lead_id: leadId,
        status: "Confirmed",
        assigned_to: null,
      }] };
    }
    return { rowCount: 1, rows: [] };
  });
  await assert.rejects(
    updateSiteVisit(visitId, { status: "Completed" }, { database: unassignedDatabase }),
    (error) => error.code === "SITE_VISIT_ASSIGNEE_REQUIRED" && error.status === 409,
  );
  assert.equal(unassignedDatabase.statements.some(({ statement }) => statement.startsWith("UPDATE site_visits")), false);
  assert.equal(unassignedDatabase.statements.at(-1).statement, "ROLLBACK");
});

test("Telegram cancellation through the conversation API leaves customer confirmation to the bot reply", async () => {
  const database = fakeDatabase((statement) => {
    if (statement.includes("FROM site_visits WHERE id = $1 FOR UPDATE")) {
      return { rowCount: 1, rows: [{
        id: visitId,
        lead_id: leadId,
        status: "Assigned",
        starts_at: "2026-08-20T04:30:00.000Z",
        assigned_to: newAssignee,
        source: "Telegram",
      }] };
    }
    if (statement.includes("UPDATE site_visits")) {
      return { rowCount: 1, rows: [{
        id: visitId,
        lead_id: leadId,
        status: "Cancelled",
        starts_at: "2026-08-20T04:30:00.000Z",
        assigned_to: newAssignee,
        source: "Telegram",
      }] };
    }
    if (statement.includes("SELECT l.customer_name, l.phone, v.starts_at")) {
      return { rowCount: 1, rows: [{
        customer_name: "Customer Name",
        phone: "+919876543210",
        starts_at: "2026-08-20T04:30:00.000Z",
        timezone: "Asia/Kolkata",
        customer_location: "Porur",
        property_name: "Property",
        property_location: "Porur",
        property_city: "Chennai",
      }] };
    }
    return { rowCount: 1, rows: [{ id: "history-id" }] };
  });

  await updateSiteVisit(visitId, { status: "Cancelled" }, {
    database,
    suppressTelegramNotification: true,
  });

  assert.equal(
    database.statements.some(({ statement }) => statement.includes("INSERT INTO telegram_site_visit_notifications")),
    false,
  );
  assert.equal(
    database.statements.some(({ statement }) => statement.includes("INSERT INTO notifications")),
    true,
  );
});

test("customer assistance creates one persisted CRM notification with a two-minute deadline", async () => {
  const bookingToken = "B".repeat(43);
  const tokenHash = createHash("sha256").update(bookingToken).digest("hex");
  const notification = {
    id: "notification-1",
    additional_question: "Could someone explain the loan options?",
    response_deadline_at: "2030-12-20T04:32:00.000Z",
    response_status: "Pending",
    first_response_at: null,
    sla_met: null,
    assigned_to: null,
    created_at: "2030-12-20T04:30:00.000Z",
  };
  const database = fakeDatabase((statement, values) => {
    if (statement.includes("WHERE 'SCX-' || UPPER")) {
      return {
        rowCount: 1,
        rows: [{
          id: visitId,
          lead_id: leadId,
          property_source: "LOCAL_AI",
          source_property_id: "CHN-001",
          property_snapshot: { property_name: "Porur Garden Villa" },
          starts_at: "2030-12-20T04:30:00.000Z",
          timezone: "Asia/Kolkata",
          conversation_id: "haven-conversation",
          customer_chat_token_hash: tokenHash,
          chat_requested_at: null,
          customer_name: "Asha Kumar",
          phone: "+919876543210",
          email: "asha@example.com",
          property_name: "Porur Garden Villa",
          location: "Porur",
          city: "Chennai",
        }],
      };
    }
    if (statement.includes("INSERT INTO notifications")) return { rowCount: 1, rows: [notification] };
    return { rowCount: 1, rows: [] };
  });

  const result = await requestSiteVisitAssistance(
    "SCX-C07B7FDA66524C4A9C7D",
    bookingToken,
    "Could someone explain the loan options?",
    { database },
  );

  assert.equal(result.id, "notification-1");
  assert.equal(result.response_status, "Pending");
  assert.equal(result.conversation_id, "haven-conversation");
  assert.match(database.statements.find(({ statement }) => statement.includes("INSERT INTO notifications")).statement, /NOW\(\) \+ INTERVAL '2 minutes'/);
  assert.ok(database.statements.some(({ statement }) => statement.includes("INSERT INTO chat_messages")));
  assert.equal(database.statements.some(({ statement }) => statement.includes("ON CONFLICT (site_visit_id)")), true);
  assert.equal(database.statements.at(-1).statement, "COMMIT");
  assert.equal(database.wasReleased(), true);
});

test("repeat customer assistance requests return the existing notification", async () => {
  const bookingToken = "B".repeat(43);
  const tokenHash = createHash("sha256").update(bookingToken).digest("hex");
  const existing = {
    id: "notification-1",
    additional_question: "Could someone explain the loan options?",
    response_deadline_at: "2030-12-20T04:32:00.000Z",
    response_status: "Pending",
    first_response_at: null,
    sla_met: null,
    assigned_to: null,
    created_at: "2030-12-20T04:30:00.000Z",
  };
  const database = fakeDatabase((statement) => {
    if (statement.includes("WHERE 'SCX-' || UPPER")) {
      return {
        rowCount: 1,
        rows: [{
          id: visitId,
          lead_id: leadId,
          conversation_id: "haven-conversation",
          customer_chat_token_hash: tokenHash,
          chat_requested_at: "2030-12-20T04:30:00.000Z",
        }],
      };
    }
    if (statement.includes("FROM notifications") && statement.includes("kind = 'customer_assistance'")) {
      return { rowCount: 1, rows: [existing] };
    }
    return { rowCount: 1, rows: [] };
  });

  const result = await requestSiteVisitAssistance(
    "SCX-C07B7FDA66524C4A9C7D",
    bookingToken,
    "Could someone explain the loan options?",
    { database },
  );

  assert.equal(result.id, "notification-1");
  assert.equal(result.duplicate, true);
  assert.equal(database.statements.some(({ statement }) => statement.includes("INSERT INTO notifications")), false);
  assert.equal(database.statements.at(-1).statement, "COMMIT");
});

test("a previously acknowledged booking request does not suppress a new assistance notification", async () => {
  const bookingToken = "B".repeat(43);
  const tokenHash = createHash("sha256").update(bookingToken).digest("hex");
  const events = [];
  const notification = {
    id: "notification-2",
    additional_question: "Could someone explain the loan options?",
    response_deadline_at: "2030-12-20T04:32:00.000Z",
    response_status: "Pending",
    first_response_at: null,
    sla_met: null,
    assigned_to: null,
    created_at: "2030-12-20T04:30:00.000Z",
  };
  const database = fakeDatabase((statement) => {
    if (statement.includes("WHERE 'SCX-' || UPPER")) {
      return {
        rowCount: 1,
        rows: [{
          id: visitId,
          lead_id: leadId,
          conversation_id: "haven-conversation",
          customer_chat_token_hash: tokenHash,
          chat_requested_at: "2030-12-20T04:00:00.000Z",
        }],
      };
    }
    if (statement.includes("FROM notifications") && statement.includes("kind = 'customer_assistance'")) {
      assert.match(statement, /acknowledged_at IS NULL/);
      assert.match(statement, /response_status IS DISTINCT FROM 'Resolved'/);
      return { rowCount: 0, rows: [] };
    }
    if (statement.includes("INSERT INTO notifications")) return { rowCount: 1, rows: [notification] };
    return { rowCount: 1, rows: [] };
  });
  setNotificationSocketServer({
    to(room) {
      return {
        emit(event, payload) {
          events.push({ room, event, payload });
          assert.ok(database.statements.some(({ statement }) => statement === "COMMIT"));
        },
      };
    },
  });

  try {
    const result = await requestSiteVisitAssistance(
      "SCX-C07B7FDA66524C4A9C7D",
      bookingToken,
      "Could someone explain the loan options?",
      { database },
    );
    assert.equal(result.id, "notification-2");
    assert.equal(result.duplicate, false);
  } finally {
    setNotificationSocketServer(null);
  }

  assert.equal(database.statements.some(({ statement }) => statement.includes("INSERT INTO notifications")), true);
  assert.deepEqual(events, [{
    room: "crm-notification-employees",
    event: "notification:created",
    payload: {
      notificationId: "notification-2",
      channel: "live_chat",
      kind: "customer_assistance",
    },
  }]);
});

test("invalid booking tokens cannot create an employee assistance request", async () => {
  const database = fakeDatabase((statement) => {
    if (statement.includes("WHERE 'SCX-' || UPPER")) {
      return {
        rowCount: 1,
        rows: [{
          id: visitId,
          lead_id: leadId,
          conversation_id: "haven-conversation",
          customer_chat_token_hash: createHash("sha256").update("C".repeat(43)).digest("hex"),
          chat_requested_at: null,
        }],
      };
    }
    return { rowCount: 1, rows: [] };
  });

  await assert.rejects(
    requestSiteVisitAssistance(
      "SCX-C07B7FDA66524C4A9C7D",
      "B".repeat(43),
      "Please have an employee call me.",
      { database },
    ),
    (error) => error.code === "UNAUTHENTICATED",
  );
  assert.equal(database.statements.some(({ statement }) => statement.includes("INSERT INTO notifications")), false);
  assert.equal(database.statements.at(-1).statement, "ROLLBACK");
});

test("terminal site visits reject future status changes", async () => {
  const database = fakeDatabase((statement) => {
    if (statement.includes("FROM site_visits WHERE id = $1 FOR UPDATE")) {
      return { rowCount: 1, rows: [{
        id: visitId,
        lead_id: leadId,
        status: "Completed",
        starts_at: "2026-08-20T04:30:00.000Z",
        assigned_to: null,
      }] };
    }
    return { rowCount: 1, rows: [] };
  });

  await assert.rejects(
    updateSiteVisit(visitId, { status: "Confirmed" }, { database }),
    (error) => error.code === "INVALID_SITE_VISIT_TRANSITION" && error.status === 409,
  );
  assert.equal(database.statements.some(({ statement }) => statement.startsWith("UPDATE site_visits")), false);
  assert.ok(database.statements.some(({ statement }) => statement === "ROLLBACK"));
  assert.equal(database.wasReleased(), true);
});

test("site visit customer edits update the linked lead and are saved to history", async () => {
  const database = fakeDatabase((statement) => {
    if (statement.includes("FROM site_visits WHERE id = $1 FOR UPDATE")) {
      return { rowCount: 1, rows: [{
        id: visitId,
        lead_id: leadId,
        status: "Confirmed",
        starts_at: "2026-08-20T04:30:00.000Z",
        timezone: "Asia/Kolkata",
        notes: "",
        assigned_to: null,
      }] };
    }
    if (statement.includes("SELECT customer_name, phone, email FROM leads")) {
      return { rowCount: 1, rows: [{
        customer_name: "Customer Name",
        phone: "+91 98765 43210",
        email: null,
      }] };
    }
    if (statement.startsWith("UPDATE leads SET")) return { rowCount: 1, rows: [{ id: leadId }] };
    if (statement.includes("SELECT l.id, l.customer_name")) {
      return { rowCount: 1, rows: [{
        id: leadId,
        customer_name: "Updated Customer",
        phone: "+91 98765 43211",
        email: null,
        budget: null,
      }] };
    }
    if (statement.includes("FROM site_visits WHERE id = $1")) {
      return { rowCount: 1, rows: [{
        id: visitId,
        lead_id: leadId,
        property_id: "1f2c6c79-8df9-4c79-a9a8-19b0f390f0d7",
        status: "Confirmed",
      }] };
    }
    return { rowCount: 1, rows: [] };
  });

  await updateSiteVisit(visitId, {
    customer_name: "Updated Customer",
    phone: "+91 98765 43211",
    email: "",
  }, { actorId: oldAssignee, database });

  assert.ok(database.statements.some(({ statement, values }) =>
    statement.startsWith("UPDATE leads SET") && values.includes("Updated Customer")));
  assert.ok(database.statements.some(({ statement, values }) =>
    statement.includes("INSERT INTO site_visit_history")
      && statement.includes("VALUES ($1,'updated'")
      && String(values[1]).includes("Updated Customer")));
  assert.ok(database.statements.some(({ statement }) => statement === "COMMIT"));
});

test("integration bookings update the lead and queue customer and team Telegram notifications", async () => {
  const statements = [];
  const customerId = "e9bf49d3-cf18-4f34-9a6f-4b13b4975b42";
  const identity = { channel: "live_chat", external_id: "website-conversation" };
  const propertySnapshot = {
    property_id: "CHN-001",
    property_name: "Porur Garden Villa",
    location: "Porur, Chennai",
    price: 12500000,
    property_type: "Villa",
    property_source: "LOCAL_AI",
    original_source_property_id: "CHN-001",
  };
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("SELECT id FROM customers WHERE")) {
        return { rowCount: 1, rows: [{ id: customerId }] };
      }
      if (statement.startsWith("UPDATE customers SET")) {
        return { rowCount: 1, rows: [{ id: customerId, full_name: "Entered Customer Name" }] };
      }
      if (statement.includes("SELECT id FROM leads WHERE") && statement.includes("lead_identities")) {
        return { rowCount: 1, rows: [{ id: leadId }] };
      }
      if (statement.includes("UPDATE leads SET") && statement.includes("customer_name = CASE")) {
        return { rowCount: 1, rows: [{
          id: leadId,
          customer_name: "Entered Customer Name",
          phone: "+919876543210",
          email: "customer@example.test",
          property_id: null,
          source: "AI Agent",
          status: "Site Visit",
          budget: null,
          requirements: {},
          notes: "",
        }] };
      }
      if (statement.includes("FROM site_visits") && statement.includes("ORDER BY created_at LIMIT 1")) {
        return { rowCount: 0, rows: [] };
      }
      if (statement.includes("SELECT id FROM site_visits WHERE idempotency_key")) {
        return { rowCount: 0, rows: [] };
      }
      if (statement.includes("AS booked")) return { rowCount: 1, rows: [{ booked: false }] };
      if (statement.includes("INSERT INTO site_visits")) {
        return { rowCount: 1, rows: [{
          id: visitId,
          lead_id: leadId,
          property_id: null,
          property_source: "LOCAL_AI",
          source_property_id: "CHN-001",
          property_snapshot: propertySnapshot,
          availability_status: "Not Yet Verified",
          starts_at: "2030-08-20T04:30:00.000Z",
          timezone: "Asia/Kolkata",
          source: "AI Agent",
          status: "Pending Confirmation",
          notes: "",
          conversation_id: "website-conversation",
        }] };
      }
      if (statement.includes("UPDATE leads SET status = 'Site Visit'")) {
        return { rowCount: 1, rows: [{ customer_id: customerId }] };
      }
      if (statement.includes("INSERT INTO notifications")) {
        return { rowCount: 1, rows: [{ id: "booking-notification", channel: "live_chat" }] };
      }
      return { rowCount: 1, rows: [] };
    },
  };

  const result = await createSiteVisit({
    lead_id: leadId,
    identity,
    property_source: "LOCAL_AI",
    original_source_property_id: "CHN-001",
    property_snapshot: propertySnapshot,
    customer_name: "Entered Customer Name",
    phone: "+91 98765 43210",
    email: "customer@example.test",
    starts_at: "2030-08-20T04:30:00.000Z",
    timezone: "Asia/Kolkata",
    source: "AI Agent",
    conversation_id: "website-conversation",
  }, { client });

  const identityLookup = statements.find(({ statement }) =>
    statement.includes("SELECT id FROM leads WHERE") && statement.includes("lead_identities"));
  const leadUpdate = statements.find(({ statement }) =>
    statement.includes("UPDATE leads SET") && statement.includes("customer_name = CASE"));
  const visitInsert = statements.find(({ statement }) => statement.includes("INSERT INTO site_visits"));
  assert.deepEqual(identityLookup.values, [identity.channel, identity.external_id]);
  assert.ok(leadUpdate.values.includes("Entered Customer Name"));
  assert.equal(visitInsert.values[1], leadId);
  assert.equal(result.source, "AI Agent");
  const teamNotification = statements.find(({ statement }) =>
    statement.includes("INSERT INTO telegram_team_site_visit_notifications"));
  assert.ok(teamNotification);
  assert.deepEqual(teamNotification.values, [
    visitId,
    `website-ai-booking:${visitId}`,
  ]);
  const customerNotification = statements.find(({ statement }) =>
    statement.includes("INSERT INTO telegram_site_visit_notifications"));
  assert.ok(customerNotification);
  assert.deepEqual(customerNotification.values, [
    visitId,
    "request_received",
    `created:${visitId}`,
  ]);
});
