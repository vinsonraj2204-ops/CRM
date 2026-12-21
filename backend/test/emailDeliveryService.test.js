import test from "node:test";
import assert from "node:assert/strict";

const { sendEmail } = await import("../src/services/emailDeliveryService.js");

test("Resend accepts an email over HTTPS with the configured sender", async () => {
  let request;
  const result = await sendEmail({
    to: "customer@example.com",
    subject: "Booking received",
    text: "Your booking is saved.",
    html: "<p>Your booking is saved.</p>",
    idempotencyKey: "site-visit-123",
  }, {
    resend: { apiKey: "resend-test-key", from: "ShinecoreX <updates@example.com>" },
    smtp: null,
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { ok: true, status: 200, json: async () => ({ id: "email_123" }) };
    },
  });

  assert.equal(request.url, "https://api.resend.com/emails");
  assert.equal(request.options.method, "POST");
  assert.equal(request.options.headers.Authorization, "Bearer resend-test-key");
  assert.equal(request.options.headers["Idempotency-Key"], "site-visit-123");
  assert.deepEqual(JSON.parse(request.options.body), {
    from: "ShinecoreX <updates@example.com>",
    to: ["customer@example.com"],
    subject: "Booking received",
    text: "Your booking is saved.",
    html: "<p>Your booking is saved.</p>",
  });
  assert.equal(result.id, "email_123");
});

test("Resend rejection returns a safe provider error code", async () => {
  await assert.rejects(
    sendEmail({
      to: "customer@example.com",
      subject: "Booking received",
      text: "Your booking is saved.",
    }, {
      resend: { apiKey: "resend-test-key", from: "ShinecoreX <updates@example.com>" },
      smtp: null,
      fetchImpl: async () => ({
        ok: false,
        status: 422,
        json: async () => ({ name: "validation_error", message: "Private provider detail." }),
      }),
    }),
    (error) => error.code === "RESEND_VALIDATION_ERROR"
      && error.status === 422
      && !error.message.includes("Private provider detail."),
  );
});
