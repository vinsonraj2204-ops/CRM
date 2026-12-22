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

function safeSmtpErrorMessage(error, smtp) {
  let message = error instanceof Error ? error.message : String(error ?? "");
  for (const secret of [smtp?.password, smtp?.user]) {
    if (typeof secret === "string" && secret) message = message.split(secret).join("[REDACTED]");
  }
  return message
    .replace(/\b(password|pass|token|authorization|credential)\b(\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, "$1$2[REDACTED]")
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[REDACTED_EMAIL]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 500) || "Unknown SMTP error";
}

function emailAddress(value) {
  if (typeof value === "string") return value.trim().toLowerCase();
  if (value && typeof value === "object" && typeof value.address === "string") {
    return value.address.trim().toLowerCase();
  }
  return "";
}

function createSmtpTransport(smtp, createTransport) {
  return createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    requireTLS: smtp.requireTLS,
    auth: { user: smtp.user, pass: smtp.password },
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    socketTimeout: 8000,
  });
}

export async function verifySmtpConnection(
  {
    smtp = config.smtp,
    createTransport = nodemailer.createTransport,
  } = {},
) {
  if (!smtp) return { status: "FAILED", errorCode: "SMTP_NOT_CONFIGURED" };

  let transporter;
  try {
    transporter = createSmtpTransport(smtp, createTransport);
    await transporter.verify();
    return { status: "SUCCESS" };
  } catch (error) {
    console.error("SMTP connection verification failed.", {
      errorCode: safeSmtpErrorCode(error),
      errorMessage: safeSmtpErrorMessage(error, smtp),
    });
    return { status: "FAILED", errorCode: safeSmtpErrorCode(error) };
  } finally {
    if (typeof transporter?.close === "function") {
      try {
        await transporter.close();
      } catch (error) {
        console.error("SMTP diagnostic transport close failed.", {
          errorCode: safeSmtpErrorCode(error),
          errorMessage: safeSmtpErrorMessage(error, smtp),
        });
      }
    }
  }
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
    transporter = createSmtpTransport(smtp, createTransport);
    await transporter.verify();
  } catch (error) {
    console.error("SMTP connection verification failed.", {
      errorCode: safeSmtpErrorCode(error),
      errorMessage: safeSmtpErrorMessage(error, smtp),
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
      errorMessage: safeSmtpErrorMessage(error, smtp),
    });
    throw error;
  }
}
