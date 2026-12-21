import nodemailer from "nodemailer";
import { config } from "../config.js";

async function sendWithResend(resend, message, fetchImpl) {
  const response = await fetchImpl("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${resend.apiKey}`,
      "Content-Type": "application/json",
      ...(message.idempotencyKey ? { "Idempotency-Key": message.idempotencyKey } : {}),
    },
    body: JSON.stringify({
      from: resend.from,
      to: [message.to],
      subject: message.subject,
      text: message.text,
      ...(message.html ? { html: message.html } : {}),
    }),
    signal: AbortSignal.timeout(10_000),
  });
  let result = null;
  try {
    result = await response.json();
  } catch {
    result = null;
  }
  if (!response.ok || typeof result?.id !== "string" || !result.id) {
    const responseName = typeof result?.name === "string" && /^[A-Za-z0-9_-]+$/.test(result.name)
      ? result.name.toUpperCase()
      : `HTTP_${response.status}`;
    throw Object.assign(new Error("Resend did not accept the email."), {
      code: `RESEND_${responseName}`,
      status: response.status,
    });
  }
  return result;
}

export async function sendEmail(
  message,
  {
    resend = config.resend,
    smtp = config.smtp,
    createTransport = nodemailer.createTransport,
    fetchImpl = globalThis.fetch,
  } = {},
) {
  if (resend) return sendWithResend(resend, message, fetchImpl);
  if (!smtp) throw new Error("Email delivery is not configured.");

  const transporter = createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    requireTLS: smtp.requireTLS,
    auth: { user: smtp.user, pass: smtp.password },
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    socketTimeout: 8000,
  });
  const { idempotencyKey, ...email } = message;
  return transporter.sendMail({ ...email, from: email.from || smtp.from });
}
