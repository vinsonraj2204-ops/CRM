import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";
process.env.CRM_INTEGRATION_TOKEN ||= "unit-test-integration-secret-that-is-at-least-thirty-two-characters";

const {
  createTelegramAccountLink,
  createTelegramCustomerAccountLink,
  createTelegramSiteVisitAccountLink,
  dispatchTelegramBookingConfirmation,
  dispatchTelegramSiteVisitNotification,
  dispatchTelegramTeamSiteVisitNotification,
  formatTelegramBookingConfirmation,
  formatTelegramSiteVisitNotification,
  formatTelegramTeamSiteVisitNotification,
  linkTelegramAccount,
  queueTelegramTeamSiteVisitNotification,
} = await import("../src/services/telegramBookingService.js");
const {
  getTelegramCommandReply,
  parseTelegramStartCommand,
} = await import("../src/controllers/communicationController.js");

const reservationId = "c07b7fda-6652-4c4a-9c7d-41c07912e7b0";
const leadId = "76c4c6a9-9b15-4f2e-bec0-3bd85af7727e";
const otherLeadId = "8c2c06d7-7d3b-4359-8ed4-98bd9c6a5ff2";

function fakeDatabase(handler) {
  const statements = [];
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      return handler(statement, values);
    },
    release() {},
  };
  return {
    statements,
    async connect() {
      return client;
    },
    async query(statement, values = []) {
      statements.push({ statement, values });
      return handler(statement, values);
    },
  };
}

test("Telegram start command parsing extracts only a valid deep-link payload", () => {
  assert.deepEqual(parseTelegramStartCommand("/start"), { isStart: true, token: null });
  assert.deepEqual(parseTelegramStartCommand("/start@shinecorex_bot start_token-123"), {
    isStart: true,
    token: "start_token-123",
  });
  assert.deepEqual(parseTelegramStartCommand("hello"), { isStart: false, token: null });
});

test("Telegram help has a direct reply while stateful commands remain routed to the Agent", () => {
  assert.match(getTelegramCommandReply("/help"), /\/property/);
  assert.match(getTelegramCommandReply("/help@shinecorex_bot"), /\/booking/);
  assert.match(getTelegramCommandReply("/help"), /\/mybookings/);
  assert.match(getTelegramCommandReply("/help"), /\/reschedule/);
  assert.match(getTelegramCommandReply("/help"), /\/human/);
  assert.equal(getTelegramCommandReply("/property@shinecorex_bot"), null);
  assert.equal(getTelegramCommandReply("/booking"), null);
  assert.equal(getTelegramCommandReply("/cancel"), null);
  assert.equal(getTelegramCommandReply("show properties"), null);
});

test("customer site-visit notifications include only current CRM booking details", () => {
  const pending = formatTelegramSiteVisitNotification({
    event_type: "request_received",
    site_visit_id: reservationId,
    visit_status: "Pending Assignment",
    customer_name: "Asha Kumar",
    phone: "+919876543210",
    property_name: "Porur Heights",
    property_code: "CHN-001",
    source_property_id: "CHN-001",
    property_location: "Porur",
    property_city: "Chennai",
    starts_at: "2026-06-20T05:30:00.000Z",
    timezone: "Asia/Kolkata",
    assigned_to_name: null,
  });
  assert.match(pending, /Customer Name: Asha Kumar/);
  assert.match(pending, /Booking ID: SV-C07B7FDA6652/);
  assert.match(pending, /Property: Porur Heights/);
  assert.match(pending, /Property ID: CHN-001/);
  assert.match(pending, /Booking Status: Pending Assignment/);
  assert.match(pending, /Your employee has not been assigned yet/);
  assert.doesNotMatch(pending, /98765/);

  const assigned = formatTelegramSiteVisitNotification({
    event_type: "reassigned",
    site_visit_id: reservationId,
    visit_status: "Confirmed",
    customer_name: "Asha Kumar",
    phone: "+919876543210",
    property_name: "Porur Heights",
    property_code: "CHN-001",
    source_property_id: "CHN-001",
    starts_at: "2026-06-20T05:30:00.000Z",
    timezone: "Asia/Kolkata",
    assigned_to_name: "CRM Employee",
    assigned_to_email: "employee@example.test",
    assigned_to_contact_authorized: true,
  });
  assert.match(assigned, /Booking Status: Confirmed/);
  assert.match(assigned, /Name: CRM Employee/);
  assert.match(assigned, /Contact \(email\): employee@example\.test/);
  assert.match(assigned, /Designation: Not recorded by CRM/);
  assert.doesNotMatch(assigned, /Great news! Your booking has been confirmed/);
  assert.doesNotMatch(assigned, /98765/);
  const unapprovedContact = formatTelegramSiteVisitNotification({
    event_type: "reassigned",
    visit_status: "Confirmed",
    assigned_to_name: "CRM Employee",
    assigned_to_email: "employee@example.test",
  });
  assert.doesNotMatch(unapprovedContact, /employee@example\.test/);

  const confirmed = formatTelegramSiteVisitNotification({
    event_type: "confirmed",
    site_visit_id: reservationId,
    visit_status: "Confirmed",
    customer_name: "Asha Kumar",
    property_name: "Porur Heights",
    starts_at: "2026-06-20T05:30:00.000Z",
    timezone: "Asia/Kolkata",
  });
  assert.match(confirmed, /Great news! Your booking has been confirmed!/);
});

test("customer notification dispatch uses the booking's stored Telegram chat ID", async () => {
  const chatId = "customer-private-chat";
  let deliveredText = "";
  let deliveredChatId = "";
  const database = fakeDatabase((statement) => {
    if (statement.includes("SELECT n.id, n.event_type")) {
      assert.match(statement, /v\.telegram_chat_id/);
      return {
        rowCount: 1,
        rows: [{
          id: "notification-1",
          event_type: "confirmed",
          status: "pending",
          attempts: 0,
          updated_at: new Date(Date.now() - 10 * 60 * 1000),
          site_visit_id: reservationId,
          lead_id: leadId,
          property_id: null,
          source_property_id: "CHN-001",
          telegram_chat_id: chatId,
          property_snapshot: { property_name: "Porur Heights" },
          starts_at: "2026-12-21T11:30:00.000Z",
          timezone: "Asia/Kolkata",
          visit_status: "Confirmed",
          assigned_to: "assigned-user",
          source: "AI Agent",
          conversation_id: "live-chat-conversation",
          customer_name: "Asha Kumar",
          phone: "+919876543210",
          property_code: "CHN-001",
          source_property_id: "CHN-001",
          property_name: "Porur Heights",
          property_location: "Porur",
          property_city: "Chennai",
          assigned_to_name: "CRM Employee",
          assigned_to_email: "employee@example.test",
          assigned_to_contact_authorized: true,
          conversation_channel: "live_chat",
        }],
      };
    }
    if (statement.includes("FROM lead_identities")) {
      return { rowCount: 1, rows: [{ external_id: chatId, metadata: { verified: false } }] };
    }
    if (statement.includes("SELECT lead_id FROM conversations")) {
      return { rowCount: 1, rows: [{ lead_id: leadId }] };
    }
    if (statement.includes("INSERT INTO chat_messages")) {
      return { rowCount: 1, rows: [{ id: "message-1" }] };
    }
    return { rowCount: 1, rows: [] };
  });

  const result = await dispatchTelegramSiteVisitNotification("notification-1", {
    database,
    getBotToken: async () => "test-only-token",
    sendTelegram: async (_token, method, parameters) => {
      assert.equal(method, "sendMessage");
      deliveredChatId = parameters.chat_id;
      deliveredText = parameters.text;
      return { message_id: 456 };
    },
  });

  assert.deepEqual(result, { status: "sent" });
  assert.equal(deliveredChatId, chatId);
  assert.match(deliveredText, /Great news! Your booking has been confirmed!/);
  assert.match(deliveredText, /Customer Name: Asha Kumar/);
  assert.match(deliveredText, /Booking ID: SV-C07B7FDA6652/);
  assert.match(deliveredText, /Property: Porur Heights/);
  assert.match(deliveredText, /Booking Status: Confirmed/);
  assert.match(deliveredText, /Name: CRM Employee/);
  assert.match(deliveredText, /Contact \(email\): employee@example\.test/);
  assert.doesNotMatch(deliveredText, /98765/);
});

test("Website AI Agent booking notification contains booking details without customer contact fields", () => {
  const message = formatTelegramTeamSiteVisitNotification({
    site_visit_id: reservationId,
    property_id: null,
    source_property_id: "CHN-001",
    starts_at: "2030-08-20T04:30:00.000Z",
    timezone: "Asia/Kolkata",
    status: "Pending Confirmation",
    customer_name: "ShinecoreX Test Customer",
    property_name: "Porur Garden Villa",
    phone: "fake-test-phone",
    email: "test@example.test",
  });

  assert.match(message, /Customer: ShinecoreX Test Customer/);
  assert.match(message, /Property: Porur Garden Villa/);
  assert.match(message, /Property ID: CHN-001/);
  assert.match(message, /Booking ID: SCX-C07B7FDA66524C4A9C7D/);
  assert.match(message, /Site Visit Date:/);
  assert.match(message, /Site Visit Time:/);
  assert.match(message, /Booking Status: Pending Confirmation/);
  assert.match(message, /Booking Source: Website AI Agent/);
  assert.doesNotMatch(message, /fake-test-phone|test@example\.test/);
});

test("Website AI Agent booking event queue uses a stable idempotency key", async () => {
  const database = fakeDatabase(() => ({ rowCount: 1, rows: [] }));

  await queueTelegramTeamSiteVisitNotification(reservationId, { database });
  await queueTelegramTeamSiteVisitNotification(reservationId, { database });

  assert.equal(database.statements.length, 2);
  assert.deepEqual(database.statements[0].values, [
    reservationId,
    `website-ai-booking:${reservationId}`,
  ]);
  assert.match(database.statements[0].statement, /ON CONFLICT \(event_key\) DO NOTHING/);
});

test("Website AI Agent booking Telegram delivery sends once to linked CRM employees", async () => {
  let eventStatus = "pending";
  let deliveryStatus = "pending";
  let sendCount = 0;
  let deliveredText = "";
  let deliveredChat = "";
  const database = fakeDatabase((statement, values) => {
    if (statement.includes("SELECT n.id, n.status")) {
      assert.doesNotMatch(statement, /\borganization_id\b/);
      return { rowCount: 1, rows: [{
        id: "booking-notification-1",
        status: eventStatus,
        error_code: null,
        updated_at: new Date(Date.now() - 10 * 60 * 1000),
        next_attempt_at: new Date(Date.now() - 10 * 60 * 1000),
        site_visit_id: reservationId,
        property_id: null,
        source_property_id: "CHN-001",
        starts_at: "2030-08-20T04:30:00.000Z",
        timezone: "Asia/Kolkata",
        booking_status: "Pending Confirmation",
        source: "AI Agent",
        customer_name: "ShinecoreX Test Customer",
        property_name: "Porur Garden Villa",
        booking_id: "SCX-C07B7FDA66524C4A9C7D",
      }] };
    }
    if (statement.includes("SELECT e.user_id, e.chat_id")) {
      assert.doesNotMatch(statement, /\borganization_id\b/);
      assert.deepEqual(values, []);
      return { rowCount: 1, rows: [{ user_id: "authorized-employee", chat_id: "private-test-recipient" }] };
    }
    if (statement.includes("UPDATE telegram_team_site_visit_notification_deliveries d")) {
      assert.doesNotMatch(statement, /\borganization_id\b/);
    }
    if (statement.includes("SELECT id, status, updated_at")) {
      return { rowCount: 1, rows: [{
        id: "booking-delivery-1",
        status: deliveryStatus,
        updated_at: new Date(Date.now() - 10 * 60 * 1000),
      }] };
    }
    if (statement.includes("SET status = 'sending'") && statement.includes("notification_deliveries")) {
      deliveryStatus = "sending";
    }
    if (statement.includes("SET status = 'sent'") && statement.includes("notification_deliveries")) {
      deliveryStatus = "sent";
    }
    if (statement.includes("SET status = 'sending'") && statement.includes("team_site_visit_notifications")) {
      eventStatus = "sending";
    }
    if (statement.includes("SET status = 'sent'") && statement.includes("team_site_visit_notifications")) {
      eventStatus = "sent";
    }
    if (statement.includes("COUNT(*) FILTER")) {
      return { rowCount: 1, rows: [{ sent_count: 1, pending_count: 0, active_count: 1 }] };
    }
    return { rowCount: 1, rows: [] };
  });
  const dependencies = {
    database,
    getBotToken: async () => "test-only-token",
    sendTelegram: async (_token, method, parameters) => {
      sendCount += 1;
      assert.equal(method, "sendMessage");
      deliveredChat = parameters.chat_id;
      deliveredText = parameters.text;
      return { message_id: 123 };
    },
  };

  const first = await dispatchTelegramTeamSiteVisitNotification("booking-notification-1", dependencies);
  const second = await dispatchTelegramTeamSiteVisitNotification("booking-notification-1", dependencies);

  assert.deepEqual(first, { status: "sent" });
  assert.deepEqual(second, { status: "sent" });
  assert.equal(eventStatus, "sent");
  assert.equal(deliveryStatus, "sent");
  assert.equal(sendCount, 1);
  assert.equal(deliveredChat, "private-test-recipient");
  assert.match(deliveredText, /Booking Source: Website AI Agent/);
  assert.doesNotMatch(deliveredText, /phone|email/i);
});

test("Website AI Agent booking notification fails closed when no authorized recipient is linked", async () => {
  let tokenRequested = false;
  let sent = false;
  let logged = false;
  const originalWarn = console.warn;
  const database = fakeDatabase((statement) => {
    if (statement.includes("SELECT n.id, n.status")) {
      return { rowCount: 1, rows: [{
        id: "booking-notification-2",
        status: "pending",
        error_code: null,
        updated_at: new Date(),
        next_attempt_at: new Date(),
        site_visit_id: reservationId,
        property_id: null,
        source_property_id: "CHN-001",
        starts_at: "2030-08-20T04:30:00.000Z",
        timezone: "Asia/Kolkata",
        booking_status: "Pending Confirmation",
        source: "AI Agent",
        customer_name: "ShinecoreX Test Customer",
        property_name: "Porur Garden Villa",
        booking_id: "SCX-C07B7FDA66524C4A9C7D",
      }] };
    }
    if (statement.includes("SELECT e.user_id, e.chat_id")) return { rowCount: 0, rows: [] };
    return { rowCount: 1, rows: [] };
  });
  console.warn = () => { logged = true; };

  try {
    const result = await dispatchTelegramTeamSiteVisitNotification("booking-notification-2", {
      database,
      getBotToken: async () => { tokenRequested = true; return "test-only-token"; },
      sendTelegram: async () => { sent = true; return { message_id: 124 }; },
    });

    assert.deepEqual(result, {
      status: "failed",
      error_code: "TELEGRAM_RECIPIENT_NOT_CONFIGURED",
    });
    assert.equal(tokenRequested, false);
    assert.equal(sent, false);
    assert.equal(logged, true);
  } finally {
    console.warn = originalWarn;
  }
});

test("failed Website AI Agent Telegram delivery is recorded and retried after backoff", async () => {
  let eventStatus = "pending";
  let eventNextAttemptAt = new Date(Date.now() - 10 * 60 * 1000);
  let deliveryStatus = "pending";
  let deliveryUpdatedAt = new Date(Date.now() - 10 * 60 * 1000);
  let sendCount = 0;
  const loggedErrors = [];
  const originalError = console.error;
  const database = fakeDatabase((statement, values) => {
    if (statement.includes("SELECT n.id, n.status")) {
      assert.doesNotMatch(statement, /\borganization_id\b/);
      return { rowCount: 1, rows: [{
        id: "booking-notification-retry",
        status: eventStatus,
        error_code: eventStatus === "failed" ? "TELEGRAM_DELIVERY_FAILED" : null,
        updated_at: new Date(Date.now() - 10 * 60 * 1000),
        next_attempt_at: eventNextAttemptAt,
        site_visit_id: reservationId,
        property_id: null,
        source_property_id: "CHN-001",
        starts_at: "2030-08-20T04:30:00.000Z",
        timezone: "Asia/Kolkata",
        booking_status: "Pending Confirmation",
        source: "AI Agent",
        customer_name: "ShinecoreX Test Customer",
        property_name: "Porur Garden Villa",
        booking_id: "SCX-C07B7FDA66524C4A9C7D",
      }] };
    }
    if (statement.includes("SELECT e.user_id, e.chat_id")) {
      assert.doesNotMatch(statement, /\borganization_id\b/);
      assert.deepEqual(values, []);
      return { rowCount: 1, rows: [{ user_id: "authorized-employee", chat_id: "private-test-recipient" }] };
    }
    if (statement.includes("SELECT id, status, updated_at")) {
      return { rowCount: 1, rows: [{
        id: "booking-delivery-retry",
        status: deliveryStatus,
        updated_at: deliveryUpdatedAt,
      }] };
    }
    if (statement.includes("SET status = 'sending'") && statement.includes("notification_deliveries")) {
      deliveryStatus = "sending";
      deliveryUpdatedAt = new Date();
    }
    if (statement.includes("SET status = 'failed'") && statement.includes("notification_deliveries")) {
      deliveryStatus = "failed";
      deliveryUpdatedAt = new Date(Date.now() - 10 * 60 * 1000);
      assert.equal(values[1], "TELEGRAM_API_UNAVAILABLE");
    }
    if (statement.includes("SET status = 'sent'") && statement.includes("notification_deliveries")) {
      deliveryStatus = "sent";
    }
    if (statement.includes("SET status = 'sending'") && statement.includes("team_site_visit_notifications")) {
      eventStatus = "sending";
    }
    if (statement.includes("SET status = 'failed'") && statement.includes("team_site_visit_notifications")) {
      eventStatus = "failed";
      eventNextAttemptAt = new Date(Date.now() - 10 * 60 * 1000);
    }
    if (statement.includes("SET status = 'sent'") && statement.includes("team_site_visit_notifications")) {
      eventStatus = "sent";
    }
    if (statement.includes("COUNT(*) FILTER")) {
      const sent = deliveryStatus === "sent";
      return { rowCount: 1, rows: [{
        sent_count: sent ? 1 : 0,
        pending_count: sent ? 0 : 1,
        active_count: 1,
      }] };
    }
    return { rowCount: 1, rows: [] };
  });
  console.error = (message, details) => loggedErrors.push({ message, details });
  const dependencies = {
    database,
    getBotToken: async () => "test-only-token",
    sendTelegram: async () => {
      sendCount += 1;
      if (sendCount === 1) {
        const error = new Error("Telegram is temporarily unavailable.");
        error.code = "TELEGRAM_API_UNAVAILABLE";
        throw error;
      }
      return { message_id: 125 };
    },
  };

  try {
    const failed = await dispatchTelegramTeamSiteVisitNotification("booking-notification-retry", dependencies);
    const retried = await dispatchTelegramTeamSiteVisitNotification("booking-notification-retry", dependencies);

    assert.deepEqual(failed, { status: "failed", error_code: "TELEGRAM_DELIVERY_FAILED" });
    assert.deepEqual(retried, { status: "sent" });
    assert.equal(sendCount, 2);
    assert.equal(eventStatus, "sent");
    assert.equal(deliveryStatus, "sent");
    assert.equal(loggedErrors.length, 1);
    assert.equal(loggedErrors[0].details.errorCode, "TELEGRAM_API_UNAVAILABLE");
  } finally {
    console.error = originalError;
  }
});

test("Telegram account-link invitation is short-lived and stores only a token hash", async () => {
  const database = fakeDatabase((statement) => {
    if (statement.includes("SELECT id, lead_id, status")) {
      return { rowCount: 1, rows: [{ id: reservationId, lead_id: leadId, status: "Confirmed" }] };
    }
    if (statement.includes("INSERT INTO telegram_account_link_tokens")) {
      return { rowCount: 1, rows: [{ expires_at: "2026-08-20T10:20:00.000Z" }] };
    }
    return { rowCount: 1, rows: [] };
  });

  const result = await createTelegramAccountLink(
    reservationId,
    "809f345d-7dc7-4e16-84d2-8e27dbecf2a0",
    "shinecorex_bot",
    { database, createToken: () => "one_time_link_token" },
  );

  assert.equal(result.link, "https://t.me/shinecorex_bot?start=one_time_link_token");
  assert.equal(result.expires_at, "2026-08-20T10:20:00.000Z");
  const storedHash = database.statements.find(({ statement }) => statement.includes("INSERT INTO telegram_account_link_tokens")).values[0];
  assert.match(storedHash, /^[0-9a-f]{64}$/);
  assert.notEqual(storedHash, "one_time_link_token");
});

test("customer account links expire in 24 hours and store only a token hash", async () => {
  const database = fakeDatabase((statement) => {
    if (statement.includes("SELECT id FROM leads")) {
      return { rowCount: 1, rows: [{ id: leadId }] };
    }
    if (statement.includes("INSERT INTO telegram_customer_link_tokens")) {
      return { rowCount: 1, rows: [{ expires_at: "2026-08-21T10:00:00.000Z" }] };
    }
    return { rowCount: 1, rows: [] };
  });
  const result = await createTelegramCustomerAccountLink(
    leadId,
    "809f345d-7dc7-4e16-84d2-8e27dbecf2a0",
    "shinecorex_bot",
    { database, createToken: () => "one_time_customer_token" },
  );
  assert.equal(result.link, "https://t.me/shinecorex_bot?start=one_time_customer_token");
  assert.equal(result.expires_at, "2026-08-21T10:00:00.000Z");
  const insert = database.statements.find(({ statement }) => statement.includes("INSERT INTO telegram_customer_link_tokens"));
  assert.match(insert.values[0], /^[0-9a-f]{64}$/);
  assert.notEqual(insert.values[0], "one_time_customer_token");
});

test("Telegram site-visit linking tokens are tied to the CRM visit and retain only a token hash", async () => {
  const database = fakeDatabase((statement) => {
    if (statement.includes("SELECT id, lead_id, status") && statement.includes("FROM site_visits")) {
      return { rowCount: 1, rows: [{ id: reservationId, lead_id: leadId, status: "Confirmed" }] };
    }
    if (statement.includes("INSERT INTO telegram_account_link_tokens")) {
      return { rowCount: 1, rows: [{ expires_at: "2026-08-20T10:20:00.000Z" }] };
    }
    return { rowCount: 1, rows: [] };
  });

  const result = await createTelegramSiteVisitAccountLink(
    reservationId,
    "809f345d-7dc7-4e16-84d2-8e27dbecf2a0",
    "shinecorex_bot",
    { database, createToken: () => "one_time_site_visit_token" },
  );

  assert.equal(result.link, "https://t.me/shinecorex_bot?start=one_time_site_visit_token");
  const insert = database.statements.find(({ statement }) => statement.includes("INSERT INTO telegram_account_link_tokens"));
  assert.equal(insert.values[1], reservationId);
  assert.match(insert.values[0], /^[0-9a-f]{64}$/);
});

test("Telegram site-visit link redemption verifies the active visit and marks its source", async () => {
  const database = fakeDatabase((statement, values) => {
    if (statement.includes("SELECT token_hash, reservation_id")) {
      return {
        rowCount: 1,
        rows: [{
          token_hash: "c".repeat(64),
          reservation_id: null,
          site_visit_id: reservationId,
          lead_id: leadId,
          expires_at: "2027-01-01T00:00:00.000Z",
          used_at: null,
          telegram_chat_id: null,
          revoked_at: null,
          is_valid: true,
        }],
      };
    }
    if (statement.includes("FROM site_visits") && statement.includes("FOR UPDATE")) {
      return { rowCount: 1, rows: [{ status: "Confirmed" }] };
    }
    if (statement.includes("INSERT INTO lead_identities")) {
      return { rowCount: 1, rows: [{ lead_id: values[1] }] };
    }
    return { rowCount: 0, rows: [] };
  });

  const result = await linkTelegramAccount(
    "site_visit_link_token",
    "chat-42",
    { username: "customer42" },
    { database },
  );

  assert.equal(result.status, "linked");
  assert.equal(result.linked_via, "site_visit_invite");
  const metadata = JSON.parse(database.statements.find(({ statement }) => statement.includes("INSERT INTO lead_identities")).values[2]);
  assert.equal(metadata.site_visit_id, reservationId);
  assert.equal(metadata.verified, true);
});

test("Telegram account linking verifies the reservation identity and allows an idempotent retry", async () => {
  const tokenRow = {
    token_hash: "a".repeat(64),
    reservation_id: reservationId,
    lead_id: leadId,
    expires_at: "2026-08-20T10:20:00.000Z",
    used_at: null,
    telegram_chat_id: null,
    revoked_at: null,
    is_valid: true,
  };
  const statements = [];
  let identityLinked = false;
  const database = fakeDatabase((statement, values) => {
    statements.push({ statement, values });
    if (statement.includes("SELECT token_hash, reservation_id")) {
      return { rowCount: 1, rows: [{ ...tokenRow }] };
    }
    if (statement.includes("SELECT status FROM property_reservations")) {
      return { rowCount: 1, rows: [{ status: "Confirmed" }] };
    }
    if (statement.includes("SELECT lead_id, metadata FROM lead_identities")) {
      return identityLinked
        ? { rowCount: 1, rows: [{ lead_id: leadId, metadata: { verified: true } }] }
        : { rowCount: 0, rows: [] };
    }
    if (statement.includes("SELECT external_id FROM lead_identities")) {
      return { rowCount: 0, rows: [] };
    }
    if (statement.includes("INSERT INTO lead_identities")) {
      identityLinked = true;
      return { rowCount: 1, rows: [{ lead_id: values[1] }] };
    }
    return { rowCount: 1, rows: [] };
  });

  const linked = await linkTelegramAccount(
    "link_token",
    "chat-42",
    { username: "customer42" },
    { database },
  );
  assert.deepEqual(linked, {
    status: "linked",
    lead_id: leadId,
    linked_via: "reservation_invite",
    already_linked: false,
  });
  const identityValues = statements.find(({ statement }) => statement.includes("INSERT INTO lead_identities")).values;
  assert.equal(JSON.parse(identityValues[2]).verified, true);
  assert.equal(JSON.parse(identityValues[2]).linked_via, "reservation_invite");
  assert.ok(statements.some(({ statement }) => statement.includes("SET used_at = NOW()")));

  tokenRow.used_at = "2026-08-20T10:01:00.000Z";
  tokenRow.telegram_chat_id = "chat-42";
  const repeated = await linkTelegramAccount("link_token", "chat-42", {}, { database });
  assert.deepEqual(repeated, {
    status: "linked",
    lead_id: leadId,
    linked_via: "reservation_invite",
    already_linked: true,
  });
});

test("Telegram account linking refuses to move an identity from another CRM lead", async () => {
  const database = fakeDatabase((statement) => {
    if (statement.includes("SELECT token_hash, reservation_id")) {
      return { rowCount: 1, rows: [{
        token_hash: "b".repeat(64),
        reservation_id: reservationId,
        lead_id: leadId,
        used_at: null,
        telegram_chat_id: null,
        revoked_at: null,
        is_valid: true,
      }] };
    }
    if (statement.includes("SELECT status FROM property_reservations")) {
      return { rowCount: 1, rows: [{ status: "Confirmed" }] };
    }
    if (statement.includes("SELECT lead_id, metadata FROM lead_identities")) {
      return { rowCount: 1, rows: [{ lead_id: otherLeadId }] };
    }
    return { rowCount: 0, rows: [] };
  });

  const result = await linkTelegramAccount("link_token", "chat-42", {}, { database });
  assert.deepEqual(result, { status: "conflict" });
  assert.equal(database.statements.some(({ statement }) => statement.includes("INSERT INTO lead_identities")), false);
});

test("Telegram linking reuses an isolated Telegram-only lead and retains its source record", async () => {
  const database = fakeDatabase((statement, values) => {
    if (statement.includes("SELECT token_hash, reservation_id")) {
      return { rowCount: 1, rows: [{
        token_hash: "c".repeat(64),
        reservation_id: reservationId,
        lead_id: leadId,
        used_at: null,
        telegram_chat_id: null,
        revoked_at: null,
        is_valid: true,
      }] };
    }
    if (statement.includes("SELECT status FROM property_reservations")) {
      return { rowCount: 1, rows: [{ status: "Confirmed" }] };
    }
    if (statement.includes("SELECT lead_id, metadata FROM lead_identities")) {
      return { rowCount: 1, rows: [{ lead_id: otherLeadId, metadata: {} }] };
    }
    if (statement.includes("FROM leads l") && statement.includes("identity_count")) {
      return { rowCount: 1, rows: [{
        id: otherLeadId,
        customer_id: null,
        phone: null,
        email: null,
        source: "AI Agent",
        identity_count: 1,
        has_reservations: false,
        has_deals: false,
        has_site_visits: false,
        has_tasks: false,
        has_calendar_events: false,
      }] };
    }
    if (statement.includes("SELECT external_id FROM lead_identities")) {
      return { rowCount: 0, rows: [] };
    }
    if (statement.includes("INSERT INTO lead_identities")) {
      return { rowCount: 1, rows: [{ lead_id: leadId }] };
    }
    return { rowCount: 1, rows: [] };
  });

  const result = await linkTelegramAccount("link_token", "chat-42", {}, { database });

  assert.deepEqual(result, {
    status: "linked",
    lead_id: leadId,
    linked_via: "reservation_invite",
    already_linked: false,
  });
  assert.ok(database.statements.some(({ statement, values }) => (
    statement.includes("UPDATE conversations SET lead_id") && values[1] === leadId
  )));
  assert.ok(database.statements.some(({ statement }) => statement.includes("UPDATE notifications SET lead_id")));
  assert.ok(database.statements.some(({ statement, values }) => (
    statement.includes("SET status = 'Lost'") && values[0] === otherLeadId
  )));
});

test("booking confirmation notifications defer customer details until verification", () => {
  const message = formatTelegramBookingConfirmation({
    customer_name: "Customer Name",
    customer_phone: "555-0101",
    reservation_id: reservationId,
    reservation_date: "2026-08-20",
    property_id: "property-1",
    property_name: "Harbour View",
    property_price: 4500000,
    property_location: "Marina Road",
    property_city: "Chennai",
  });
  assert.match(message, /verify your CRM name and registered mobile number/i);
  assert.doesNotMatch(message, /Customer Name|555-0101|Harbour View|Marina Road|Booking ID|2026-08-20/);
});

test("historical booking notifications do not bypass customer verification", () => {
  const message = formatTelegramBookingConfirmation({
    customer_name: "Customer Name",
    reservation_id: reservationId,
    reservation_date: "2026-08-20",
    confirmed_at: "2026-08-20T08:30:00.000Z",
    property_id: "property-1",
    property_name: "Harbour View",
    property_location: "Marina Road",
    property_city: "Chennai",
    property_price: 4500000,
    is_historical: true,
  });

  assert.match(message, /verify your CRM name and registered mobile number/i);
  assert.doesNotMatch(message, /historical booking|Harbour View|Marina Road|Booking ID/);
});

test("booking confirmation stays not-linked until a verified Telegram identity exists", async () => {
  let notificationStatus = "pending";
  const database = fakeDatabase((statement) => {
    if (statement.includes("SELECT n.status, n.is_historical")) {
      return { rowCount: 1, rows: [{
        status: notificationStatus,
        reservation_id: reservationId,
        lead_id: leadId,
        reservation_status: "Confirmed",
        customer_name: "Customer Name",
        reservation_date: "2026-08-20",
        property_name: "Harbour View",
        property_location: "Marina Road",
        property_city: "Chennai",
      }] };
    }
    if (statement.includes("SELECT external_id FROM lead_identities")) {
      return { rowCount: 0, rows: [] };
    }
    if (statement.includes("SET status = 'not_linked'")) notificationStatus = "not_linked";
    return { rowCount: 1, rows: [] };
  });
  let sent = false;

  const result = await dispatchTelegramBookingConfirmation(reservationId, {
    database,
    getBotToken: async () => "test-only-token",
    sendTelegram: async () => {
      sent = true;
      return { message_id: 123 };
    },
  });

  assert.deepEqual(result, { status: "not_linked" });
  assert.equal(notificationStatus, "not_linked");
  assert.equal(sent, false);
});

test("booking confirmation sends once and persists delivery status", async () => {
  let notificationStatus = "pending";
  let messageStatus = "queued";
  let messageContent = "";
  let apiCalls = 0;
  const database = fakeDatabase((statement, values) => {
    if (statement.includes("SELECT n.status, n.is_historical")) {
      return { rowCount: 1, rows: [{
        status: notificationStatus,
        reservation_id: reservationId,
        lead_id: leadId,
        reservation_status: "Confirmed",
        customer_name: "Customer Name",
        reservation_date: "2026-08-20",
        property_name: "Harbour View",
        property_location: "Marina Road",
        property_city: "Chennai",
      }] };
    }
    if (statement.includes("SELECT external_id FROM lead_identities")) {
      return { rowCount: 1, rows: [{ external_id: "chat-42" }] };
    }
    if (statement.includes("INSERT INTO chat_messages")) {
      messageContent = values[2];
      return { rowCount: 1, rows: [{ id: "501" }] };
    }
    if (statement.includes("SET status = 'sending'")) notificationStatus = "sending";
    if (statement.includes("SET status = 'sent'")) notificationStatus = "sent";
    if (statement.includes("SET delivery_status = 'sent'")) messageStatus = "sent";
    return { rowCount: 1, rows: [] };
  });
  const sendTelegram = async (_token, method, parameters) => {
    apiCalls += 1;
    if (method === "getMe") return { is_bot: true, username: "test_bot" };
    assert.equal(method, "sendMessage");
    assert.equal(parameters.chat_id, "chat-42");
    assert.match(parameters.text, /verify your CRM name and registered mobile number/i);
    assert.doesNotMatch(parameters.text, /Customer Name|Harbour View|Marina Road|Booking ID/);
    return { message_id: 123 };
  };

  const first = await dispatchTelegramBookingConfirmation(reservationId, {
    database,
    getBotToken: async () => "test-only-token",
    sendTelegram,
  });
  const second = await dispatchTelegramBookingConfirmation(reservationId, {
    database,
    getBotToken: async () => "test-only-token",
    sendTelegram,
  });

  assert.deepEqual(first, { status: "sent" });
  assert.deepEqual(second, { status: "sent" });
  assert.equal(apiCalls, 2);
  assert.equal(notificationStatus, "sent");
  assert.equal(messageStatus, "sent");
  assert.match(messageContent, /verify your CRM name and registered mobile number/i);
});
