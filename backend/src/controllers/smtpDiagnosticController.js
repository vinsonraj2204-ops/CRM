import { config } from "../config.js";
import { verifySmtpConnection } from "../services/emailDeliveryService.js";

const requiredSmtpVariables = ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "SMTP_FROM"];
const requiredMailWebhookVariables = ["MAIL_WEBHOOK_URL", "MAIL_WEBHOOK_SECRET"];
const ignoredSmtpVariables = [
  "SMTP_PASSWORD",
  "GMAIL_SMTP_USER",
  "GMAIL_SMTP_APP_PASSWORD",
  "SMTP_SECURE",
  "SMTP_REQUIRE_TLS",
  "SMTP_FROM_NAME",
  "SMTP_FROM_EMAIL",
];
const smtpAliases = {
  SMTP_PASSWORD: "SMTP_PASS",
  GMAIL_SMTP_USER: "SMTP_USER",
  GMAIL_SMTP_APP_PASSWORD: "SMTP_PASS",
};

function isConfigured(name, environment) {
  const value = environment[name];
  return name === "SMTP_PASS" ? Boolean(value) : Boolean(value?.trim());
}

function safeSmtpHost(host) {
  if (typeof host !== "string") return null;
  const candidate = host.trim().replace(/^smtps?:\/\//i, "").split(/[/?#]/, 1)[0];
  const hostname = candidate.slice(candidate.lastIndexOf("@") + 1).split(":")[0];
  return /^[A-Za-z0-9.-]+$/.test(hostname) ? hostname : null;
}

export async function postSmtpDiagnostic(
  _request,
  response,
  {
    smtp = config.smtp,
    mailWebhook = config.mailWebhook,
    environment = process.env,
    verify = verifySmtpConnection,
  } = {},
) {
  const usingMailWebhook = Boolean(mailWebhook);
  const requiredVariables = usingMailWebhook ? requiredMailWebhookVariables : requiredSmtpVariables;
  const missingVariables = requiredVariables.filter((name) => !isConfigured(name, environment));
  const ignoredVariables = ignoredSmtpVariables.filter((name) => isConfigured(name, environment));
  const conflictingVariables = Object.entries(smtpAliases)
    .filter(([alias, canonical]) => (
      isConfigured(alias, environment)
      && isConfigured(canonical, environment)
      && environment[alias] !== environment[canonical]
    ))
    .map(([alias]) => alias);
  const verification = usingMailWebhook
    ? { status: "NOT_TESTED" }
    : await verify({ smtp });
  const success = usingMailWebhook || verification.status === "SUCCESS";

  response.status(success ? 200 : 503).json({
    success,
    data: {
      deliveryMode: usingMailWebhook ? "webhook" : "smtp",
      verification: verification.status,
      configured: usingMailWebhook || Boolean(smtp),
      mailWebhookConfigured: usingMailWebhook,
      requiredVariablesLoaded: missingVariables.length === 0,
      missingVariables,
      host: usingMailWebhook ? null : safeSmtpHost(smtp?.host),
      port: usingMailWebhook ? null : smtp?.port ?? null,
      secure: usingMailWebhook ? null : smtp?.secure ?? null,
      requireTLS: usingMailWebhook ? null : smtp?.requireTLS ?? null,
      ignoredVariables,
      conflictingVariables,
      ...(usingMailWebhook ? {
        note: "Mail webhook configuration is present; this diagnostic does not send an email.",
      } : success ? {} : {
        error: {
          code: verification.errorCode || "SMTP_VERIFICATION_FAILED",
          message: "SMTP connection verification failed.",
        },
      }),
    },
  });
}
