import test from "node:test";
import assert from "node:assert/strict";

process.env.MAIL_WEBHOOK_URL = "";
process.env.MAIL_WEBHOOK_SECRET = "";

const { sendEmail, verifySmtpConnection } = await import("../src/services/emailDeliveryService.js");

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

test("SMTP verification failure logs sanitized provider details without credentials", async () => {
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
  assert.match(JSON.stringify(logs), /AUTH failed with password \[REDACTED\]/);
  assert.doesNotMatch(JSON.stringify(logs), /smtp-password/);
  assert.match(JSON.stringify(logs), /EAUTH/);
});

test("SMTP send failure logs the provider message while redacting passwords and addresses", async () => {
  const originalError = console.error;
  const logs = [];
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
            async verify() {},
            async sendMail() {
              const error = new Error("535 invalid login for smtp-user with password=smtp-password; recipient customer@example.com");
              error.code = "EAUTH";
              throw error;
            },
          };
        },
      }),
      (error) => error.code === "EAUTH",
    );
  } finally {
    console.error = originalError;
  }

  const log = JSON.stringify(logs);
  assert.match(log, /535 invalid login/);
  assert.doesNotMatch(log, /smtp-password|smtp-user|customer@example\.com/);
  assert.match(log, /\[REDACTED_EMAIL\]/);
});

test("the SMTP diagnostic verifies the configured transport without sending email", async () => {
  for (const transport of [
    { ...smtp, port: 465, secure: true, requireTLS: false },
    { ...smtp, port: 587, secure: false, requireTLS: true },
  ]) {
    let options;
    let sendCount = 0;
    let closeCount = 0;
    const result = await verifySmtpConnection({
      smtp: transport,
      createTransport(value) {
        options = value;
        return {
          async verify() {},
          async sendMail() { sendCount += 1; },
          close() { closeCount += 1; },
        };
      },
    });

    assert.deepEqual(result, { status: "SUCCESS" });
    assert.equal(options.port, transport.port);
    assert.equal(options.secure, transport.secure);
    assert.equal(options.requireTLS, transport.requireTLS);
    assert.deepEqual(options.auth, { user: smtp.user, pass: smtp.password });
    assert.equal(sendCount, 0);
    assert.equal(closeCount, 1);
  }
});

test("the SMTP diagnostic response returns only a safe error code on verification failure", async () => {
  const originalError = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args);
  try {
    const result = await verifySmtpConnection({
      smtp,
      createTransport() {
        return {
          async verify() {
            const error = new Error("AUTH failed with password smtp-password");
            error.code = "EAUTH";
            throw error;
          },
          async sendMail() { assert.fail("SMTP diagnostics must not send email."); },
          close() {},
        };
      },
    });

    assert.deepEqual(result, { status: "FAILED", errorCode: "EAUTH" });
    assert.match(JSON.stringify(logs), /AUTH failed with password \[REDACTED\]/);
    assert.doesNotMatch(JSON.stringify(logs), /smtp-password/);
    assert.match(JSON.stringify(logs), /EAUTH/);
  } finally {
    console.error = originalError;
  }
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
