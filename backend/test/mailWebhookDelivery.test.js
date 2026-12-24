import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";
process.env.CRM_INTEGRATION_TOKEN ||= "unit-test-crm-integration-token-that-is-at-least-thirty-two-characters";
process.env.MAIL_WEBHOOK_URL = "https://script.google.com/macros/s/test-deployment/exec";
process.env.MAIL_WEBHOOK_SECRET = "test-mail-webhook-secret-at-least-32-characters";

const webhookUrl = process.env.MAIL_WEBHOOK_URL;
const webhookSecret = process.env.MAIL_WEBHOOK_SECRET;
const { sendEmail } = await import("../src/services/emailDeliveryService.js");
const { authEmailService } = await import("../src/services/authEmailService.js");
const { submitSiteVisitConfirmationEmail } = await import("../src/services/channelService.js");

function fakeDatabase() {
  const statements = [];
  return {
    statements,
    async query(statement, values = []) {
      statements.push(statement);
      if (statement.includes("email_status = 'Submitting'")) {
        return { rowCount: 1, rows: [{ id: values[0] }] };
      }
      return { rowCount: 1, rows: [] };
    },
  };
}

function mockResponse({ ok = true, status = 200, json = async () => ({ ok: true }) } = {}) {
  return { ok, status, json };
}

test("mail webhook sends the required JSON, follows redirects, and preserves sendEmail result shape", async () => {
  const originalFetch = globalThis.fetch;
  const originalTimeout = AbortSignal.timeout;
  let requestUrl;
  let requestOptions;
  let timeoutMs;
  globalThis.fetch = async (url, options) => {
    requestUrl = url;
    requestOptions = options;
    return mockResponse();
  };
  AbortSignal.timeout = (milliseconds) => {
    timeoutMs = milliseconds;
    return originalTimeout.call(AbortSignal, milliseconds);
  };

  try {
    const result = await sendEmail({
      from: "sender@example.com",
      to: "customer@example.com",
      subject: "Booking received",
      text: "Your booking is saved.",
      html: "<p>Your booking is saved.</p>",
      idempotencyKey: "booking-123",
    }, { smtp: null });

    assert.equal(requestUrl, webhookUrl);
    assert.equal(requestOptions.method, "POST");
    assert.equal(requestOptions.redirect, "follow");
    assert.equal(requestOptions.headers["content-type"], "application/json");
    assert.ok(requestOptions.signal instanceof AbortSignal);
    assert.equal(requestOptions.signal.aborted, false);
    assert.equal(timeoutMs, 20_000);
    assert.deepEqual(JSON.parse(requestOptions.body), {
      secret: webhookSecret,
      to: "customer@example.com",
      from: "sender@example.com",
      subject: "Booking received",
      text: "Your booking is saved.",
      html: "<p>Your booking is saved.</p>",
      idempotency_key: "booking-123",
    });
    assert.deepEqual(result, {
      accepted: ["customer@example.com"],
      rejected: [],
    });
  } finally {
    globalThis.fetch = originalFetch;
    AbortSignal.timeout = originalTimeout;
  }
});

test("auth email configuration uses the mail webhook when SMTP is unavailable", async () => {
  const originalFetch = globalThis.fetch;
  let payload;
  globalThis.fetch = async (_url, options) => {
    payload = JSON.parse(options.body);
    return mockResponse();
  };

  try {
    assert.equal(authEmailService.isConfigured(), true);
    assert.doesNotThrow(() => authEmailService.ensureConfigured());
    await authEmailService.sendOtp({
      email: "customer@example.com",
      displayName: "Asha",
      code: "123456",
      purpose: "email_verification",
    }, { smtp: null });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(payload.to, "customer@example.com");
  assert.equal(payload.subject, "Verify your ShinecoreX CRM email");
  assert.match(payload.text, /123456/);
  assert.equal(payload.secret, webhookSecret);
});

test("mail webhook rejection records the booking email as failed and redacts URL and secret from logs", async () => {
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  const logs = [];
  const database = fakeDatabase();
  globalThis.fetch = async () => mockResponse({
    json: async () => ({
      ok: false,
      error: `Mailer rejected the request for secret=${webhookSecret} at ${webhookUrl}`,
    }),
  });
  console.error = (...args) => logs.push(args);

  try {
    const result = await submitSiteVisitConfirmationEmail({
      id: "booking-123",
      lead: { customer_name: "Test Customer", email: "customer@example.com", phone: "5550100" },
      starts_at: "2030-12-20T04:30:00.000Z",
      timezone: "Asia/Kolkata",
      status: "Pending Confirmation",
    }, { database, smtp: null });

    assert.deepEqual(result, { status: "Failed", submittedAt: null });
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalError;
  }

  assert.ok(database.statements.some((statement) => statement.includes("email_status = 'Failed'")));
  const logsText = JSON.stringify(logs);
  assert.match(logsText, /Mailer rejected the request/);
  assert.doesNotMatch(logsText, new RegExp(webhookSecret));
  assert.doesNotMatch(logsText, /https?:\/\/|script\.google\.com/);
});

test("mail webhook requires both an HTTP-success response and JSON ok true", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });

  globalThis.fetch = async () => mockResponse({
    ok: false,
    status: 502,
    json: async () => ({ ok: true }),
  });
  await assert.rejects(sendEmail({
    to: "customer@example.com",
    subject: "Booking received",
    text: "Your booking is saved.",
  }), (error) => error.code === "MAIL_WEBHOOK_REJECTED");

  globalThis.fetch = async () => mockResponse({
    json: async () => { throw new SyntaxError("Unexpected token"); },
  });
  await assert.rejects(sendEmail({
    to: "customer@example.com",
    subject: "Booking received",
    text: "Your booking is saved.",
  }), (error) => error.code === "MAIL_WEBHOOK_INVALID_RESPONSE");
});
