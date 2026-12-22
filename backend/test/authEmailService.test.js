import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";
process.env.CRM_INTEGRATION_TOKEN ||= "unit-test-crm-integration-token-that-is-at-least-thirty-two-characters";
process.env.MAIL_WEBHOOK_URL = "";
process.env.MAIL_WEBHOOK_SECRET = "";

const { authEmailService } = await import("../src/services/authEmailService.js");

for (const { purpose, expectedSubject } of [
  { purpose: "email_verification", expectedSubject: "Verify your ShinecoreX CRM email" },
  { purpose: "password_reset", expectedSubject: "Reset your ShinecoreX CRM password" },
]) {
  test(`${purpose} uses the shared SMTP service`, async () => {
    let sentMessage;
    let verificationCount = 0;
    await authEmailService.sendOtp({
      email: "customer@example.com",
      displayName: "Asha",
      code: "123456",
      purpose,
    }, {
      smtp: {
        host: "smtp.example.com",
        port: 587,
        secure: false,
        requireTLS: true,
        user: "smtp-user",
        password: "smtp-password",
        from: "ShinecoreX <crm@example.com>",
      },
      createTransport() {
        return {
          async verify() { verificationCount += 1; },
          async sendMail(message) {
            sentMessage = message;
            return { accepted: ["customer@example.com"] };
          },
        };
      },
    });

    assert.equal(verificationCount, 1);
    assert.deepEqual(sentMessage.to, "customer@example.com");
    assert.equal(sentMessage.subject, expectedSubject);
    assert.equal(sentMessage.from, "ShinecoreX <crm@example.com>");
    assert.match(sentMessage.text, /123456/);
  });
}
