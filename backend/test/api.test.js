import test from "node:test";
import assert from "node:assert/strict";
import request from "supertest";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";
process.env.CRM_INTEGRATION_TOKEN ||= "unit-test-integration-secret-that-is-at-least-thirty-two-characters";

const { app } = await import("../src/app.js");
const { pool } = await import("../src/db/pool.js");

test("CRM API requires authentication for CRM property access", async () => {
  const response = await request(app).get("/api/properties");
  assert.equal(response.status, 401);
  assert.equal(response.body.error.code, "UNAUTHENTICATED");
});

test("SMTP diagnostics require an authenticated administrator", async () => {
  const unauthenticated = await request(app).post("/api/admin/diagnostics/smtp");
  assert.equal(unauthenticated.status, 401);
  assert.equal(unauthenticated.body.error.code, "UNAUTHENTICATED");

  const integrationToken = await request(app)
    .post("/api/admin/diagnostics/smtp")
    .set("Authorization", `Bearer ${process.env.CRM_INTEGRATION_TOKEN}`);
  assert.equal(integrationToken.status, 403);
  assert.equal(integrationToken.body.error.code, "FORBIDDEN");
});

test("lead updates require an authenticated CRM user", async () => {
  const response = await request(app)
    .patch("/api/leads/76c4c6a9-9b15-4f2e-bec0-3bd85af7727e")
    .send({ status: "Qualified" });
  assert.equal(response.status, 401);
  assert.equal(response.body.error.code, "UNAUTHENTICATED");
});

test("deal APIs require an authenticated CRM user", async () => {
  const deals = await request(app).get("/api/deals");
  assert.equal(deals.status, 401);
  assert.equal(deals.body.error.code, "UNAUTHENTICATED");

  const create = await request(app).post("/api/deals").send({});
  assert.equal(create.status, 401);
  assert.equal(create.body.error.code, "UNAUTHENTICATED");

  const activity = await request(app).get("/api/deals/76c4c6a9-9b15-4f2e-bec0-3bd85af7727e/activity");
  assert.equal(activity.status, 401);
  assert.equal(activity.body.error.code, "UNAUTHENTICATED");

  const archive = await request(app).delete("/api/deals/76c4c6a9-9b15-4f2e-bec0-3bd85af7727e");
  assert.equal(archive.status, 401);
  assert.equal(archive.body.error.code, "UNAUTHENTICATED");
});

test("property reservation APIs require an authenticated CRM user", async () => {
  const reservations = await request(app).get("/api/reservations");
  assert.equal(reservations.status, 401);
  assert.equal(reservations.body.error.code, "UNAUTHENTICATED");

  const create = await request(app).post("/api/reservations").send({});
  assert.equal(create.status, 401);
  assert.equal(create.body.error.code, "UNAUTHENTICATED");

  const telegramLink = await request(app)
    .post("/api/reservations/76c4c6a9-9b15-4f2e-bec0-3bd85af7727e/telegram-link");
  assert.equal(telegramLink.status, 401);
  assert.equal(telegramLink.body.error.code, "UNAUTHENTICATED");
});

test("task APIs require an authenticated CRM user", async () => {
  const tasks = await request(app).get("/api/tasks");
  assert.equal(tasks.status, 401);
  assert.equal(tasks.body.error.code, "UNAUTHENTICATED");

  const create = await request(app).post("/api/tasks").send({});
  assert.equal(create.status, 401);
  assert.equal(create.body.error.code, "UNAUTHENTICATED");

  const taskSummary = await request(app).get("/api/tasks/employee-summary");
  assert.equal(taskSummary.status, 401);
  assert.equal(taskSummary.body.error.code, "UNAUTHENTICATED");

  const taskNotes = await request(app).get("/api/tasks/76c4c6a9-9b15-4f2e-bec0-3bd85af7727e/notes");
  assert.equal(taskNotes.status, 401);
  assert.equal(taskNotes.body.error.code, "UNAUTHENTICATED");

  const createTaskNote = await request(app)
    .post("/api/tasks/76c4c6a9-9b15-4f2e-bec0-3bd85af7727e/notes")
    .send({ content: "Update" });
  assert.equal(createTaskNote.status, 401);
  assert.equal(createTaskNote.body.error.code, "UNAUTHENTICATED");
});

test("calendar event APIs require an authenticated CRM user", async () => {
  const events = await request(app).get("/api/calendar/events?from=2026-08-01T00:00:00Z&to=2026-09-01T00:00:00Z");
  assert.equal(events.status, 401);
  assert.equal(events.body.error.code, "UNAUTHENTICATED");

  const create = await request(app).post("/api/calendar/events").send({});
  assert.equal(create.status, 401);
  assert.equal(create.body.error.code, "UNAUTHENTICATED");
});

test("CRM integration inventory requires the server-side integration token", async () => {
  const response = await request(app).get("/api/integrations/real-estate/properties");
  assert.equal(response.status, 401);
  assert.equal(response.body.error.code, "UNAUTHENTICATED");

  const allProperties = await request(app).get("/api/integrations/real-estate/properties/all");
  assert.equal(allProperties.status, 401);
  assert.equal(allProperties.body.error.code, "UNAUTHENTICATED");
});

test("admin integration property inventory includes unavailable CRM listings", async () => {
  const availableProperty = {
    id: "available-property",
    property_code: "SCX-AVAILABLE",
    is_demo: false,
    demo_source: null,
    name: "Available property",
    property_type: "Apartment",
    transaction_type: "sale",
    location: "Porur",
    city: "Chennai",
    full_address: "Porur, Chennai",
    price: "5000000.00",
    bhk: 2,
    bedrooms: 2,
    bathrooms: "2.0",
    square_feet: 1000,
    description: "",
    amenities: [],
    images: [],
    furnishing: "Unfurnished",
    availability: "Available",
    created_at: new Date("2025-01-01T00:00:00Z"),
    updated_at: new Date("2025-01-01T00:00:00Z"),
  };
  const reservedProperty = {
    ...availableProperty,
    id: "reserved-property",
    property_code: "SCX-RESERVED",
    name: "Reserved property",
    availability: "Reserved",
  };
  const originalQuery = pool.query;
  const statements = [];
  pool.query = async (statement) => {
    statements.push(statement);
    if (statement.includes("COUNT(*)")) return { rows: [{ total: 1 }] };
    return {
      rows: statement.includes("availability = 'Available'")
        ? [availableProperty]
        : [reservedProperty],
    };
  };

  try {
    const authorization = `Bearer ${process.env.CRM_INTEGRATION_TOKEN}`;
    const activeInventory = await request(app)
      .get("/api/integrations/real-estate/properties")
      .set("Authorization", authorization);
    assert.equal(activeInventory.status, 200);
    assert.equal(activeInventory.body.data.properties[0].availability, "Available");

    const allInventory = await request(app)
      .get("/api/integrations/real-estate/properties/all")
      .set("Authorization", authorization);
    assert.equal(allInventory.status, 200);
    assert.equal(allInventory.body.data.properties[0].property_id, "reserved-property");
    assert.equal(allInventory.body.data.properties[0].availability, "Reserved");
    assert.match(statements[0], /availability = 'Available'/);
    assert.doesNotMatch(statements[2], /availability = 'Available'/);
    assert.match(statements[2], /archived_at IS NULL/);
    assert.match(statements[2], /is_demo = FALSE/);
  } finally {
    pool.query = originalQuery;
  }
});

test("communication inbox and notification APIs require an authenticated CRM user", async () => {
  for (const channel of ["live_chat", "email", "telegram"]) {
    const conversations = await request(app).get(`/api/conversations?channel=${channel}`);
    assert.equal(conversations.status, 401);
    assert.equal(conversations.body.error.code, "UNAUTHENTICATED");
  }

  const notifications = await request(app).get("/api/notifications");
  assert.equal(notifications.status, 401);
  assert.equal(notifications.body.error.code, "UNAUTHENTICATED");

  const composedEmail = await request(app).post("/api/communications/email").send({
    contact_type: "lead",
    contact_id: "76c4c6a9-9b15-4f2e-bec0-3bd85af7727e",
    recipient_email: "customer@example.com",
    subject: "Viewing details",
    content: "The property is available.",
  });
  assert.equal(composedEmail.status, 401);
  assert.equal(composedEmail.body.error.code, "UNAUTHENTICATED");

  const emailHistory = await request(app).get("/api/communications/emails");
  assert.equal(emailHistory.status, 401);
  assert.equal(emailHistory.body.error.code, "UNAUTHENTICATED");

  const gmailStatus = await request(app).get("/api/integrations/gmail");
  assert.equal(gmailStatus.status, 401);
  assert.equal(gmailStatus.body.error.code, "UNAUTHENTICATED");

  const gmailSync = await request(app).post("/api/integrations/gmail/sync");
  assert.equal(gmailSync.status, 401);
  assert.equal(gmailSync.body.error.code, "UNAUTHENTICATED");

  const emailRetry = await request(app).post("/api/communications/emails/42/retry");
  assert.equal(emailRetry.status, 401);
  assert.equal(emailRetry.body.error.code, "UNAUTHENTICATED");
});

test("Telegram integration actions require an authenticated CRM admin", async () => {
  for (const path of [
    "/api/integrations/telegram/webhook/register",
    "/api/integrations/telegram/webhook/verify",
  ]) {
    const response = await request(app).post(path);
    assert.equal(response.status, 401);
    assert.equal(response.body.error.code, "UNAUTHENTICATED");
  }
});

test("Telegram webhook is POST-only, so a browser GET is not a webhook delivery test", async () => {
  const response = await request(app).get("/api/webhooks/telegram");
  assert.equal(response.status, 404);
  assert.equal(response.body.error.code, "NOT_FOUND");
});

test("API allows the Vite loopback origin preflight", async () => {
  const response = await request(app)
    .options("/api/auth/login")
    .set("Origin", "http://127.0.0.1:5173")
    .set("Access-Control-Request-Method", "POST")
    .set("Access-Control-Request-Headers", "content-type");

  assert.equal(response.status, 204);
  assert.equal(response.headers["access-control-allow-origin"], "http://127.0.0.1:5173");
});

test("login rejects malformed input before database access", async () => {
  const response = await request(app).post("/api/auth/login").send({ email: "not-an-email", password: "" });
  assert.equal(response.status, 400);
  assert.equal(response.body.error.code, "VALIDATION_FAILED");
});

test("API rejects origins not explicitly allowed by CORS", async () => {
  const response = await request(app).get("/api/health").set("Origin", "https://not-allowed.example");
  assert.equal(response.status, 403);
  assert.equal(response.body.error.code, "CORS_ORIGIN_DENIED");
});
