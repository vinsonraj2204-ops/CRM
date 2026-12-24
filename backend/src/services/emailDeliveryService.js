import nodemailer from "nodemailer";
import { config } from "../config.js";

function safeSmtpErrorCode(error) {
  const code = error && typeof error === "object"
    ? error.code || error.cause?.code || error.name
    : undefined;
  return typeof code === "string" && /^[A-Z0-9_-]{1,64}$/i.test(code)
    ? code
    : "SMTP_DELIVERY_FAILED";
}

function safeErrorMessage(error, secrets = []) {
  let message = error instanceof Error ? error.message : String(error ?? "");
  if (error instanceof Error && error.cause instanceof Error && error.cause.message) {
    message = `${message}: ${error.cause.message}`;
  }
  for (const secret of secrets) {
    if (typeof secret === "string" && secret) message = message.split(secret).join("[REDACTED]");
  }
  return message
    .replace(/\b(password|pass|token|authorization|credential)\b(\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, "$1$2[REDACTED]")
    .replace(/https?:\/\/[^\s"'<>]+/gi, "[REDACTED_URL]")
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[REDACTED_EMAIL]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 500) || "Unknown SMTP error";
}

function safeSmtpErrorMessage(error, smtp) {
  return safeErrorMessage(error, [smtp?.password, smtp?.user]);
}

function safeMailWebhookErrorMessage(error, mailWebhook) {
  return safeErrorMessage(error, [mailWebhook?.secret, mailWebhook?.url]);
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

async function sendEmailThroughWebhook(email, mailWebhook, idempotencyKey) {
  if (!email.to) {
    throw Object.assign(new Error("Mail webhook email recipient is missing."), {
      code: "MAIL_WEBHOOK_RECIPIENT_MISSING",
    });
  }

  const response = await fetch(mailWebhook.url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      secret: mailWebhook.secret,
      to: email.to,
      from: email.from || "",
      subject: email.subject || "",
      text: email.text || "",
      html: email.html || "",
      idempotency_key: idempotencyKey || "",
    }),
    redirect: "follow",
    signal: AbortSignal.timeout(20_000),
  });

  let result;
  try {
    result = await response.json();
  } catch {
    const contentType = response.headers?.get?.("content-type") || "unknown";
    throw Object.assign(
      new Error(`Mail webhook returned a non-JSON response (HTTP ${response.status}, content-type ${contentType}).`),
      { code: "MAIL_WEBHOOK_INVALID_RESPONSE" },
    );
  }

  if (!response.ok || result?.ok !== true) {
    const reason = typeof result?.error === "string" && result.error.trim()
      ? result.error.trim()
      : `Mail webhook rejected the message (HTTP ${response.status}).`;
    throw Object.assign(new Error(reason), { code: "MAIL_WEBHOOK_REJECTED" });
  }

  return {
    accepted: Array.isArray(email.to) ? email.to : [email.to],
    rejected: [],
  };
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
  const { idempotencyKey, ...email } = message;
  if (config.mailWebhook) {
    try {
      return await sendEmailThroughWebhook(email, config.mailWebhook, idempotencyKey);
    } catch (error) {
      console.error("Mail webhook email delivery failed.", {
        errorCode: safeSmtpErrorCode(error),
        errorMessage: safeMailWebhookErrorMessage(error, config.mailWebhook),
      });
      throw error;
    }
  }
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
