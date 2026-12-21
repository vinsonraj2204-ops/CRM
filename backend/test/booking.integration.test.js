import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import request from "supertest";
import bcrypt from "bcryptjs";

test("Agent conversation sync, booking, deduplication, and team chat use CRM records", {
  skip: process.env.RUN_CRM_DB_TESTS !== "1",
}, async () => {
  const { pool } = await import("../src/db/pool.js");
  const { app } = await import("../src/app.js");
  const { createProperty } = await import("../src/services/propertyService.js");
  const { randomUUID: makeId } = await import("node:crypto");
  const userId = makeId();

  try {
    await pool.query("TRUNCATE chat_messages, conversations, site_visits, leads, properties, users CASCADE");
    const passwordHash = await bcrypt.hash("local-integration-test-password", 4);
    await pool.query(
      `INSERT INTO users (id, email, password_hash, display_name, role)
       VALUES ($1,'integration-test@example.com',$2,'Integration Test','admin')`,
      [userId, passwordHash],
    );
    const login = await request(app)
      .post("/api/auth/login")
      .send({ email: "integration-test@example.com", password: "local-integration-test-password" });
    assert.equal(login.status, 200);
    const crmToken = login.body.data.token;
    const crmProperties = await request(app)
      .get("/api/properties")
      .set("Authorization", `Bearer ${crmToken}`);
    assert.equal(crmProperties.status, 200);
    assert.equal(crmProperties.body.data.total, 0);
    const property = await createProperty({
      name: "Integration Test Apartment",
      property_type: "Apartment",
      transaction_type: "sale",
      location: "Porur",
      city: "Chennai",
      full_address: "Porur, Chennai",
      price: 5000000,
      bhk: 2,
      bedrooms: 2,
      bathrooms: 2,
      square_feet: 1000,
      description: "Test-only property",
      amenities: ["Lift"],
      images: [],
      furnishing: "Unfurnished",
      availability: "Available",
    }, userId);

    const integrationToken = process.env.CRM_INTEGRATION_TOKEN;
    const authorization = `Bearer ${integrationToken}`;
    const inventory = await request(app)
      .get("/api/integrations/real-estate/properties")
      .set("Authorization", authorization);
    assert.equal(inventory.status, 200);
    assert.equal(inventory.body.data.properties[0].property_id, property.id);
    assert.equal(inventory.body.data.total, 1);
    const filteredInventory = await request(app)
      .get("/api/integrations/real-estate/properties?city=Chennai&bhk=2&amenities=Lift")
      .set("Authorization", authorization);
    assert.equal(filteredInventory.status, 200);
    assert.equal(filteredInventory.body.data.properties[0].property_id, property.id);
    const unavailableProperty = await createProperty({
      name: "Integration Test Reserved Apartment",
      property_type: "Apartment",
      transaction_type: "sale",
      location: "Porur",
      city: "Chennai",
      full_address: "Porur, Chennai",
      price: 6000000,
      bhk: 2,
      bedrooms: 2,
      bathrooms: 2,
      square_feet: 1000,
      description: "Test-only reserved property",
      amenities: ["Lift"],
      images: [],
      furnishing: "Unfurnished",
      availability: "Reserved",
    }, userId);
    const allInventory = await request(app)
      .get("/api/integrations/real-estate/properties/all")
      .set("Authorization", authorization);
    assert.equal(allInventory.status, 200);
    assert.equal(allInventory.body.data.total, 2);
    assert.deepEqual(
      new Set(allInventory.body.data.properties.map((item) => item.property_id)),
      new Set([property.id, unavailableProperty.id]),
    );
    const conversationId = `agent-test-${makeId()}`;
    const sync = await request(app)
      .put(`/api/integrations/real-estate/conversations/${conversationId}`)
      .set("Authorization", authorization)
      .send({
        schema_version: 1,
        channel: "web",
        customer: { name: "Test Customer", phone: "+91 98765 43210", email: "customer@example.com" },
        enquiry: { category: "site_visit", summary: "Wants to visit the apartment.", requirements: { city: "Chennai" } },
        messages: [{
          id: `agent:${makeId()}`,
          role: "customer",
          content: "I would like to visit.",
          channel: "web",
          occurred_at: new Date().toISOString(),
        }],
      });
    assert.equal(sync.status, 200);
    const leadId = sync.body.data.lead_id;

    const bookingPayload = {
      property_id: property.id,
      customer_name: "Test Customer",
      customer_email: "customer@example.com",
      phone: "+91 98765 43210",
      customer_requirements: "Morning preferred.",
      starts_at: "2030-01-02T10:00:00Z",
      timezone: "Asia/Kolkata",
    };
    const firstBooking = await request(app)
      .post(`/api/integrations/real-estate/conversations/${conversationId}/site-visit-bookings`)
      .set("Authorization", authorization)
      .send(bookingPayload);
    assert.equal(firstBooking.status, 201);
    assert.equal(firstBooking.body.data.lead_id, leadId);
    assert.equal(firstBooking.body.data.property_id, property.id);
    assert.equal(firstBooking.body.data.source, "AI Agent");
    assert.match(firstBooking.body.data.bookingAccessToken, /^[A-Za-z0-9_-]{43}$/);
    const bookingId = firstBooking.body.data.id;
    const reference = firstBooking.body.data.reference;
    const bookingToken = firstBooking.body.data.bookingAccessToken;

    const duplicateBooking = await request(app)
      .post(`/api/integrations/real-estate/conversations/${conversationId}/site-visit-bookings`)
      .set("Authorization", authorization)
      .send(bookingPayload);
    assert.equal(duplicateBooking.status, 200);
    assert.equal(duplicateBooking.body.data.id, bookingId);
    assert.equal(duplicateBooking.body.data.bookingAccessToken, null);
    const overlappingBooking = await request(app)
      .post(`/api/integrations/real-estate/conversations/${conversationId}/site-visit-bookings`)
      .set("Authorization", authorization)
      .send({ ...bookingPayload, starts_at: "2030-01-02T10:30:00Z" });
    assert.equal(overlappingBooking.status, 409);
    assert.equal(overlappingBooking.body.error.code, "SITE_VISIT_TIME_UNAVAILABLE");

    const records = await pool.query(
      `SELECT (SELECT COUNT(*) FROM leads)::int AS leads,
              (SELECT COUNT(*) FROM site_visits)::int AS visits,
              (SELECT property_id FROM leads WHERE id = $1) AS linked_property`,
      [leadId],
    );
    assert.equal(records.rows[0].leads, 1);
    assert.equal(records.rows[0].visits, 1);
    assert.equal(records.rows[0].linked_property, property.id);
    const savedToken = await pool.query("SELECT customer_chat_token_hash FROM site_visits WHERE id = $1", [bookingId]);
    assert.equal(savedToken.rows[0].customer_chat_token_hash, createHash("sha256").update(bookingToken).digest("hex"));

    const handoff = await request(app)
      .post(`/api/public/site-visit-bookings/status/${reference}/request-human-chat`)
      .set("X-Booking-Token", bookingToken);
    assert.equal(handoff.status, 200);
    const employeeReply = await request(app)
      .post(`/api/integrations/real-estate/site-visit-bookings/${bookingId}/messages`)
      .set("Authorization", authorization)
      .send({ content: "Our team will contact you shortly." });
    assert.equal(employeeReply.status, 201);
    const employeeHistory = await request(app)
      .get(`/api/integrations/real-estate/conversations/${conversationId}/messages`)
      .set("Authorization", authorization);
    assert.equal(employeeHistory.status, 200);
    assert.equal(employeeHistory.body.data.messages[0].role, "employee");
    assert.equal(employeeHistory.body.data.messages[0].content, "Our team will contact you shortly.");
    const customerMessages = await request(app)
      .get("/api/customer-chat/messages?limit=10")
      .set("Authorization", `Bearer ${bookingToken}`);
    assert.equal(customerMessages.status, 200);
    assert.equal(customerMessages.body.data.data[0].role, "employee");
    assert.equal(customerMessages.body.data.data[0].content, "Our team will contact you shortly.");
    const employeeFollowUp = await request(app)
      .post(`/api/integrations/real-estate/site-visit-bookings/${bookingId}/messages`)
      .set("Authorization", authorization)
      .send({ content: "Please let us know if your preferred time changes." });
    assert.equal(employeeFollowUp.status, 201);

    const crmBookingData = {
      customer_name: "Test Customer",
      phone: "+91 98765 43210",
      email: "customer@example.com",
      property_id: property.id,
      starts_at: "2030-01-03T10:00:00Z",
      timezone: "Asia/Kolkata",
      source: "CRM",
      idempotency_key: "crm-idempotency-test-key",
    };
    const crmVisit = await request(app)
      .post("/api/site-visits")
      .set("Authorization", `Bearer ${crmToken}`)
      .send(crmBookingData);
    assert.equal(crmVisit.status, 201);
    const reusedKey = await request(app)
      .post("/api/site-visits")
      .set("Authorization", `Bearer ${crmToken}`)
      .send({ ...crmBookingData, starts_at: "2030-01-04T10:00:00Z" });
    assert.equal(reusedKey.status, 409);
    assert.equal(reusedKey.body.error.code, "IDEMPOTENCY_KEY_REUSED");

    const channelConversationId = `telegram-test-${makeId()}`;
    const channelPayload = {
      schema_version: 1,
      channel: "telegram",
      customer: { name: "Telegram Test Customer" },
      identity: { channel: "telegram", external_id: `telegram-chat-${makeId()}` },
      enquiry: { category: "general", summary: "Looking for an apartment.", requirements: {} },
      messages: [{
        id: `telegram:${makeId()}`,
        role: "customer",
        sender_name: "Telegram Test Customer",
        content: "Looking for an apartment.",
        channel: "telegram",
        occurred_at: new Date().toISOString(),
      }],
    };
    const channelSync = await request(app)
      .put(`/api/integrations/real-estate/conversations/${channelConversationId}`)
      .set("Authorization", authorization)
      .send(channelPayload);
    assert.equal(channelSync.status, 200);
    const channelDuplicate = await request(app)
      .put(`/api/integrations/real-estate/conversations/${channelConversationId}`)
      .set("Authorization", authorization)
      .send(channelPayload);
    assert.equal(channelDuplicate.status, 200);
    const channelRecords = await pool.query(
      `SELECT l.phone, c.channel,
              (SELECT COUNT(*)::int FROM chat_messages WHERE conversation_id = c.id) AS messages,
              (SELECT COUNT(*)::int FROM lead_identities WHERE lead_id = l.id) AS identities
       FROM conversations c JOIN leads l ON l.id = c.lead_id
       WHERE c.id = $1`,
      [channelConversationId],
    );
    assert.equal(channelRecords.rows[0].phone, null);
    assert.equal(channelRecords.rows[0].channel, "telegram");
    assert.equal(channelRecords.rows[0].messages, 1);
    assert.equal(channelRecords.rows[0].identities, 1);
  } finally {
    await pool.query("TRUNCATE chat_messages, conversations, site_visits, leads, properties, users CASCADE");
    await pool.end();
  }
});
