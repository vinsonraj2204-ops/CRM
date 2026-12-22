import test from "node:test";
import assert from "node:assert/strict";

const { sendEmail } = await import("../src/services/emailDeliveryService.js");

const smtp = {
  host: "smtp.example.com",
  port: 587,
  secure: false,
  requireTLS: true,
  user: "smtp-user",
  password: "smtp-password",
  from: "ShinecoreX <crm@example.com>",
};

test("SMTP verifies its connection before sending and uses the configured sender", async () => {
  const calls = [];
  let transportOptions;
  let sentMessage;
  const result = await sendEmail({
    to: "customer@example.com",
    subject: "Booking received",
    text: "Your booking is saved.",
    html: "<p>Your booking is saved.</p>",
    idempotencyKey: "site-visit-123",
  }, {
    smtp,
    createTransport(options) {
      transportOptions = options;
      return {
        async verify() { calls.push("verify"); },
        async sendMail(message) {
          calls.push("sendMail");
          sentMessage = message;
          return { accepted: ["customer@example.com"] };
        },
      };
    },
  });

  assert.deepEqual(calls, ["verify", "sendMail"]);
  assert.deepEqual(transportOptions.auth, { user: "smtp-user", pass: "smtp-password" });
  assert.equal(transportOptions.port, 587);
  assert.equal(transportOptions.secure, false);
  assert.equal(transportOptions.requireTLS, true);
  assert.equal(sentMessage.from, smtp.from);
  assert.equal(sentMessage.to, "customer@example.com");
  assert.equal(sentMessage.subject, "Booking received");
  assert.equal(sentMessage.html, "<p>Your booking is saved.</p>");
  assert.equal("idempotencyKey" in sentMessage, false);
  assert.deepEqual(result.accepted, ["customer@example.com"]);
});

test("SMTP verification failure does not send and logs no credentials or provider message", async () => {
  const originalError = console.error;
  const logs = [];
  let sendCount = 0;
  console.error = (...args) => logs.push(args);
  try {
    await assert.rejects(
      sendEmail({
        to: "customer@example.com",
        subject: "Booking received",
        text: "Your booking is saved.",
      }, {
        smtp,
        createTransport() {
          return {
            async verify() {
              const error = new Error("AUTH failed with password smtp-password");
              error.code = "EAUTH";
              throw error;
            },
            async sendMail() { sendCount += 1; return { accepted: ["customer@example.com"] }; },
          };
        },
      }),
      (error) => error.code === "EAUTH",
    );
  } finally {
    console.error = originalError;
  }

  assert.equal(sendCount, 0);
  assert.doesNotMatch(JSON.stringify(logs), /smtp-password|AUTH failed/);
  assert.match(JSON.stringify(logs), /EAUTH/);
});

test("SMTP recipient rejection is an error and is not reported as sent", async () => {
  await assert.rejects(
    sendEmail({
      to: "customer@example.com",
      subject: "Booking received",
      text: "Your booking is saved.",
    }, {
      smtp,
      createTransport() {
        return {
          async verify() {},
          async sendMail() { return { accepted: [], rejected: ["customer@example.com"] }; },
        };
      },
    }),
    (error) => error.code === "SMTP_RECIPIENT_REJECTED",
  );
});
