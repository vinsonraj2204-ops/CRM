import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";
process.env.CRM_INTEGRATION_TOKEN ||= "unit-test-crm-integration-token-that-is-at-least-thirty-two-characters";

const { postSmtpDiagnostic } = await import("../src/controllers/smtpDiagnosticController.js");

function responseDouble() {
  return {
    statusCode: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
    },
  };
}

const smtp = {
  host: "smtp.gmail.com",
  port: 587,
  secure: false,
  requireTLS: true,
  user: "private-user",
  password: "private-password",
  from: "private-sender@example.com",
};

test("SMTP diagnostic reports safe transport status and detects ignored conflicting aliases", async () => {
  const response = responseDouble();
  let verifyCalls = 0;
  await postSmtpDiagnostic({}, response, {
    smtp,
    environment: {
      SMTP_HOST: smtp.host,
      SMTP_PORT: "587",
      SMTP_USER: smtp.user,
      SMTP_PASS: smtp.password,
      SMTP_FROM: smtp.from,
      SMTP_PASSWORD: "different-private-password",
      SMTP_SECURE: "true",
    },
    verify: async (options) => {
      verifyCalls += 1;
      assert.equal(options.smtp, smtp);
      return { status: "SUCCESS" };
    },
  });

  assert.equal(verifyCalls, 1);
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.data.verification, "SUCCESS");
  assert.equal(response.body.data.requiredVariablesLoaded, true);
  assert.equal(response.body.data.host, "smtp.gmail.com");
  assert.equal(response.body.data.port, 587);
  assert.equal(response.body.data.secure, false);
  assert.equal(response.body.data.requireTLS, true);
  assert.deepEqual(response.body.data.ignoredVariables, ["SMTP_PASSWORD", "SMTP_SECURE"]);
  assert.deepEqual(response.body.data.conflictingVariables, ["SMTP_PASSWORD"]);
  assert.doesNotMatch(JSON.stringify(response.body), /private-user|private-password|private-sender/);
});

test("SMTP diagnostic returns a sanitized failure without credentials", async () => {
  const response = responseDouble();
  await postSmtpDiagnostic({}, response, {
    smtp: { ...smtp, host: "private-user:private-password@smtp.gmail.com" },
    environment: {
      SMTP_HOST: smtp.host,
      SMTP_PORT: "587",
      SMTP_USER: smtp.user,
      SMTP_PASS: smtp.password,
      SMTP_FROM: smtp.from,
    },
    verify: async () => ({ status: "FAILED", errorCode: "EAUTH" }),
  });

  assert.equal(response.statusCode, 503);
  assert.equal(response.body.data.verification, "FAILED");
  assert.equal(response.body.data.host, "smtp.gmail.com");
  assert.deepEqual(response.body.data.error, {
    code: "EAUTH",
    message: "SMTP connection verification failed.",
  });
  assert.doesNotMatch(JSON.stringify(response.body), /private-user|private-password|private-sender/);
});

test("SMTP diagnostic reports missing variable names without attempting email", async () => {
  const response = responseDouble();
  let verifyOptions;
  await postSmtpDiagnostic({}, response, {
    smtp: null,
    environment: {},
    verify: async (options) => {
      verifyOptions = options;
      return { status: "FAILED", errorCode: "SMTP_NOT_CONFIGURED" };
    },
  });

  assert.equal(response.statusCode, 503);
  assert.equal(verifyOptions.smtp, null);
  assert.equal(response.body.data.requiredVariablesLoaded, false);
  assert.deepEqual(response.body.data.missingVariables, [
    "SMTP_HOST",
    "SMTP_PORT",
    "SMTP_USER",
    "SMTP_PASS",
    "SMTP_FROM",
  ]);
});

test("mail webhook diagnostic reports configuration without sending an email or exposing secrets", async () => {
  const response = responseDouble();
  const url = "https://script.google.com/macros/s/test-deployment/exec";
  const secret = "test-mail-webhook-secret-at-least-32-characters";
  let verifyCalls = 0;
  await postSmtpDiagnostic({}, response, {
    smtp: null,
    mailWebhook: { url, secret },
    environment: {
      MAIL_WEBHOOK_URL: url,
      MAIL_WEBHOOK_SECRET: secret,
    },
    verify: async () => {
      verifyCalls += 1;
      return { status: "FAILED" };
    },
  });

  assert.equal(verifyCalls, 0);
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.data.deliveryMode, "webhook");
  assert.equal(response.body.data.verification, "NOT_TESTED");
  assert.equal(response.body.data.mailWebhookConfigured, true);
  assert.equal(response.body.data.requiredVariablesLoaded, true);
  assert.deepEqual(response.body.data.missingVariables, []);
  assert.doesNotMatch(JSON.stringify(response.body), /script\.google\.com|test-mail-webhook-secret/);
});
