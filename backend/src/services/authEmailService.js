import { config } from "../config.js";
import { HttpError } from "../errors.js";
import { sendEmail } from "./emailDeliveryService.js";

function configurationError() {
  return new HttpError(
    503,
    "Account verification email is not configured. Contact your CRM administrator.",
    "EMAIL_NOT_CONFIGURED",
  );
}

export const authEmailService = {
  isConfigured() {
    return Boolean(config.mailWebhook || config.smtp);
  },

  ensureConfigured() {
    if (!config.mailWebhook && !config.smtp) throw configurationError();
  },

  async sendOtp(
    { email, displayName, code, purpose },
    {
      smtp = config.smtp,
      createTransport,
    } = {},
  ) {
    if (!smtp && !config.mailWebhook) throw configurationError();

    const isPasswordReset = purpose === "password_reset";
    const subject = isPasswordReset
      ? "Reset your ShinecoreX CRM password"
      : "Verify your ShinecoreX CRM email";
    const action = isPasswordReset ? "reset your password" : "verify your email address";
    const text = [
      `Hello ${displayName},`,
      "",
      `Use this one-time code to ${action}: ${code}`,
      "The code expires in 10 minutes and can only be used once.",
      "",
      "If you did not request this, you can ignore this email.",
      "",
      "ShinecoreX CRM",
    ].join("\n");

    try {
      await sendEmail({
        to: email,
        subject,
        text,
      }, { smtp, createTransport });
    } catch {
      throw new HttpError(
        502,
        "The verification email could not be delivered. Check the CRM email delivery configuration.",
        "AUTH_EMAIL_DELIVERY_FAILED",
      );
    }
  },
};
