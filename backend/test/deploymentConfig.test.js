import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const backendRoot = fileURLToPath(new URL("../", import.meta.url));

test("production CORS allows only explicitly configured frontend origins", () => {
  const origins = execFileSync(process.execPath, [
    "--input-type=module",
    "-e",
    'import { config } from "./src/config.js"; process.stdout.write(JSON.stringify(config.corsOrigins));',
  ], {
    cwd: backendRoot,
    env: {
      ...process.env,
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://test:test@127.0.0.1:1/test",
      JWT_SECRET: "test-jwt-secret-that-is-long-enough-for-config",
      CRM_INTEGRATION_TOKEN: "test-integration-token-that-is-long-enough",
      CORS_ORIGINS: "https://crm.example.com,https://preview.example.com",
    },
    encoding: "utf8",
  });

  assert.deepEqual(JSON.parse(origins), [
    "https://crm.example.com",
    "https://preview.example.com",
  ]);
});

function readSmtpConfig(port) {
  return execFileSync(process.execPath, [
    "--input-type=module",
    "-e",
    'import { config } from "./src/config.js"; process.stdout.write(JSON.stringify({ port: config.smtp.port, secure: config.smtp.secure, requireTLS: config.smtp.requireTLS }));',
  ], {
    cwd: backendRoot,
    env: {
      ...process.env,
      NODE_ENV: "test",
      DATABASE_URL: "postgresql://test:test@127.0.0.1:1/test",
      JWT_SECRET: "test-jwt-secret-that-is-long-enough-for-config",
      CRM_INTEGRATION_TOKEN: "test-integration-token-that-is-long-enough",
      SMTP_HOST: "smtp.example.com",
      SMTP_PORT: String(port),
      SMTP_USER: "smtp-test-user",
      SMTP_PASS: "smtp-test-password",
      SMTP_FROM: "CRM <crm@example.com>",
    },
    encoding: "utf8",
  });
}

function readMailWebhookConfig(url, secret) {
  return spawnSync(process.execPath, [
    "--input-type=module",
    "-e",
    'import { config } from "./src/config.js"; process.stdout.write(JSON.stringify(config.mailWebhook));',
  ], {
    cwd: backendRoot,
    env: {
      ...process.env,
      NODE_ENV: "test",
      DATABASE_URL: "postgresql://test:test@127.0.0.1:1/test",
      JWT_SECRET: "test-jwt-secret-that-is-long-enough-for-config",
      CRM_INTEGRATION_TOKEN: "test-integration-token-that-is-long-enough",
      MAIL_WEBHOOK_URL: url,
      MAIL_WEBHOOK_SECRET: secret,
    },
    encoding: "utf8",
  });
}

test("SMTP port 465 uses implicit TLS", () => {
  assert.deepEqual(JSON.parse(readSmtpConfig(465)), {
    port: 465,
    secure: true,
    requireTLS: false,
  });
});

test("SMTP port 587 requires STARTTLS", () => {
  assert.deepEqual(JSON.parse(readSmtpConfig(587)), {
    port: 587,
    secure: false,
    requireTLS: true,
  });
});

test("partial SMTP configuration fails clearly", () => {
  const result = spawnSync(process.execPath, [
    "--input-type=module",
    "-e",
    'import "./src/config.js";',
  ], {
    cwd: backendRoot,
    env: {
      ...process.env,
      NODE_ENV: "test",
      DATABASE_URL: "postgresql://test:test@127.0.0.1:1/test",
      JWT_SECRET: "test-jwt-secret-that-is-long-enough-for-config",
      CRM_INTEGRATION_TOKEN: "test-integration-token-that-is-long-enough",
      SMTP_HOST: "smtp.example.com",
      SMTP_PORT: "",
      SMTP_USER: "",
      SMTP_PASS: "",
      SMTP_FROM: "",
    },
    encoding: "utf8",
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Configure SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, and SMTP_FROM together/);
});

test("mail webhook configuration requires both variables and an HTTPS URL", () => {
  const secret = "test-mail-webhook-secret-at-least-32-characters";
  const configured = readMailWebhookConfig("https://script.google.com/macros/s/test/exec", secret);
  assert.equal(configured.status, 0);
  assert.deepEqual(JSON.parse(configured.stdout), {
    url: "https://script.google.com/macros/s/test/exec",
    secret,
  });

  const partial = readMailWebhookConfig("https://script.google.com/macros/s/test/exec", "");
  assert.notEqual(partial.status, 0);
  assert.match(partial.stderr, /Configure MAIL_WEBHOOK_URL and MAIL_WEBHOOK_SECRET together/);

  const insecure = readMailWebhookConfig("http://script.google.com/macros/s/test/exec", secret);
  assert.notEqual(insecure.status, 0);
  assert.match(insecure.stderr, /MAIL_WEBHOOK_URL must be a valid HTTPS URL/);
});
