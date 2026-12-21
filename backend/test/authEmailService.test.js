import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";
process.env.CRM_INTEGRATION_TOKEN ||= "unit-test-crm-integration-token-that-is-at-least-thirty-two-characters";

const { authEmailService } = await import("../src/services/authEmailService.js");

test("account verification codes can be sent through Resend", async () => {
  let request;
  await authEmailService.sendOtp({
    email: "customer@example.com",
    displayName: "Asha",
    code: "123456",
    purpose: "email_verification",
  }, {
    smtp: null,
    resend: { apiKey: "resend-test-key", from: "ShinecoreX <updates@example.com>" },
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { ok: true, status: 200, json: async () => ({ id: "email_456" }) };
    },
  });

  assert.equal(request.url, "https://api.resend.com/emails");
  assert.equal(request.options.headers.Authorization, "Bearer resend-test-key");
  const body = JSON.parse(request.options.body);
  assert.deepEqual(body.to, ["customer@example.com"]);
  assert.equal(body.subject, "Verify your ShinecoreX CRM email");
  assert.match(body.text, /123456/);
});
