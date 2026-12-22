import nodemailer from "nodemailer";
import { config } from "../config.js";

function safeSmtpErrorCode(error) {
  const code = error && typeof error === "object"
    ? error.code || error.name
    : undefined;
  return typeof code === "string" && /^[A-Z0-9_-]{1,64}$/i.test(code)
    ? code
    : "SMTP_DELIVERY_FAILED";
}

function emailAddress(value) {
  if (typeof value === "string") return value.trim().toLowerCase();
  if (value && typeof value === "object" && typeof value.address === "string") {
    return value.address.trim().toLowerCase();
  }
  return "";
}

export async function sendEmail(
  message,
  {
    smtp = config.smtp,
    createTransport = nodemailer.createTransport,
  } = {},
) {
  if (!smtp) throw new Error("Email delivery is not configured.");

  let transporter;
  try {
    transporter = createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      requireTLS: smtp.requireTLS,
      auth: { user: smtp.user, pass: smtp.password },
      connectionTimeout: 5000,
      greetingTimeout: 5000,
      socketTimeout: 8000,
    });
    await transporter.verify();
  } catch (error) {
    console.error("SMTP connection verification failed.", {
      errorCode: safeSmtpErrorCode(error),
    });
    throw error;
  }

  const { idempotencyKey, ...email } = message;
  try {
    const result = await transporter.sendMail({ ...email, from: email.from || smtp.from });
    const recipients = (Array.isArray(message.to) ? message.to : [message.to])
      .map(emailAddress)
      .filter(Boolean);
    const acceptedRecipients = new Set(
      (Array.isArray(result?.accepted) ? result.accepted : [])
        .map(emailAddress)
        .filter(Boolean),
    );
    if (!recipients.length || recipients.some((recipient) => !acceptedRecipients.has(recipient))) {
      throw Object.assign(new Error("SMTP server did not accept the email recipient."), {
        code: "SMTP_RECIPIENT_REJECTED",
      });
    }
    return result;
  } catch (error) {
    console.error("SMTP email delivery failed.", {
      errorCode: safeSmtpErrorCode(error),
    });
    throw error;
  }
}
