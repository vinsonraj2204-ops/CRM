import "dotenv/config";

function required(name, value = process.env[name]) {
  const normalized = value?.trim();
  if (!normalized) throw new Error(`${name} must be configured in backend/.env.`);
  return normalized;
}

const jwtSecret = required("JWT_SECRET");
const integrationToken = required("CRM_INTEGRATION_TOKEN");
if (jwtSecret.length < 32) throw new Error("JWT_SECRET must be at least 32 characters.");
if (integrationToken.length < 32) throw new Error("CRM_INTEGRATION_TOKEN must be at least 32 characters.");

const bootstrapEmail = process.env.BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase() || "";
const bootstrapPassword = process.env.BOOTSTRAP_ADMIN_PASSWORD || "";
const bootstrapDisplayName = process.env.BOOTSTRAP_ADMIN_DISPLAY_NAME?.trim() || "";
if (Boolean(bootstrapEmail) !== Boolean(bootstrapPassword)) {
  throw new Error("Set both BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD, or leave both empty.");
}
if (bootstrapPassword && bootstrapPassword.length < 12) {
  throw new Error("BOOTSTRAP_ADMIN_PASSWORD must be at least 12 characters.");
}

const smtpHost = process.env.SMTP_HOST?.trim() || "";
const smtpPort = process.env.SMTP_PORT?.trim() || "";
const smtpUser = process.env.SMTP_USER?.trim() || "";
const smtpPassword = process.env.SMTP_PASS || "";
const smtpFrom = process.env.SMTP_FROM?.trim() || "";
const smtpSettings = [smtpHost, smtpPort, smtpUser, smtpPassword, smtpFrom];
const smtpConfigured = smtpSettings.every(Boolean);
if (smtpSettings.some(Boolean) && !smtpConfigured) {
  throw new Error("Configure SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, and SMTP_FROM together.");
}
const parsedSmtpPort = Number(smtpPort);
if (smtpConfigured && ![465, 587].includes(parsedSmtpPort)) {
  throw new Error("SMTP_PORT must be 465 (implicit TLS) or 587 (STARTTLS).");
}
const mailWebhookUrl = process.env.MAIL_WEBHOOK_URL?.trim() || "";
const mailWebhookSecret = process.env.MAIL_WEBHOOK_SECRET?.trim() || "";
const mailWebhookSettings = [mailWebhookUrl, mailWebhookSecret];
const mailWebhookConfigured = mailWebhookSettings.every(Boolean);
if (mailWebhookSettings.some(Boolean) && !mailWebhookConfigured) {
  throw new Error("Configure MAIL_WEBHOOK_URL and MAIL_WEBHOOK_SECRET together.");
}
if (mailWebhookConfigured) {
  let parsedMailWebhookUrl;
  try {
    parsedMailWebhookUrl = new URL(mailWebhookUrl);
  } catch {
    throw new Error("MAIL_WEBHOOK_URL must be a valid HTTPS URL.");
  }
  if (parsedMailWebhookUrl.protocol !== "https:" || parsedMailWebhookUrl.username || parsedMailWebhookUrl.password) {
    throw new Error("MAIL_WEBHOOK_URL must be a valid HTTPS URL.");
  }
  if (mailWebhookSecret.length < 32) {
    throw new Error("MAIL_WEBHOOK_SECRET must be at least 32 characters.");
  }
}
const crmWebUrl = process.env.CRM_WEB_URL?.trim().replace(/\/+$/, "") || "";
if (crmWebUrl) {
  let parsedCrmWebUrl;
  try {
    parsedCrmWebUrl = new URL(crmWebUrl);
  } catch {
    throw new Error("CRM_WEB_URL must be a valid HTTPS URL.");
  }
  if (
    (parsedCrmWebUrl.protocol !== "https:" && parsedCrmWebUrl.hostname !== "localhost")
    || parsedCrmWebUrl.username
    || parsedCrmWebUrl.password
  ) {
    throw new Error("CRM_WEB_URL must be an HTTPS URL without embedded credentials.");
  }
}
const havenLogoUrl = process.env.HAVEN_LOGO_URL?.trim() || "";
if (havenLogoUrl) {
  let parsedHavenLogoUrl;
  try {
    parsedHavenLogoUrl = new URL(havenLogoUrl);
  } catch {
    throw new Error("HAVEN_LOGO_URL must be a valid HTTPS URL.");
  }
  if (parsedHavenLogoUrl.protocol !== "https:" || parsedHavenLogoUrl.username || parsedHavenLogoUrl.password) {
    throw new Error("HAVEN_LOGO_URL must be a valid HTTPS URL without embedded credentials.");
  }
}
const gmailInbox = {
  clientId: process.env.GMAIL_CLIENT_ID?.trim() || "",
  clientSecret: process.env.GMAIL_CLIENT_SECRET?.trim() || "",
  redirectUri: process.env.GMAIL_OAUTH_REDIRECT_URI?.trim() || "",
  encryptionKey: process.env.GMAIL_CREDENTIAL_ENCRYPTION_KEY?.trim() || "",
};
gmailInbox.oauthConfigured = Boolean(
  gmailInbox.clientId
  && gmailInbox.clientSecret
  && gmailInbox.redirectUri
  && /^[\da-f]{64}$/i.test(gmailInbox.encryptionKey),
);
gmailInbox.missingSettings = [
  ["GMAIL_CLIENT_ID", gmailInbox.clientId],
  ["GMAIL_CLIENT_SECRET", gmailInbox.clientSecret],
  ["GMAIL_OAUTH_REDIRECT_URI", gmailInbox.redirectUri],
  ["GMAIL_CREDENTIAL_ENCRYPTION_KEY (64 hex characters)", /^[\da-f]{64}$/i.test(gmailInbox.encryptionKey)],
].filter(([, value]) => !value).map(([name]) => name);
for (const name of ["TELEGRAM_WEBHOOK_SECRET", "EMAIL_WEBHOOK_SECRET"]) {
  const secret = process.env[name]?.trim();
  if (secret && secret.length < 32) throw new Error(`${name} must be at least 32 characters.`);
}

const developmentCorsOrigins = process.env.NODE_ENV === "production" ? [] : [
  "http://localhost:5173",
  "http://localhost:5174",
  "http://127.0.0.1:5173",
  "http://127.0.0.1:5174",
];

export const config = Object.freeze({
  port: Number(process.env.PORT || 4000),
  databaseUrl: required("DATABASE_URL"),
  jwtSecret,
  integrationToken,
  bootstrapEmail,
  bootstrapPassword,
  bootstrapDisplayName,
  smtp: smtpConfigured ? {
    host: smtpHost,
    port: parsedSmtpPort,
    secure: parsedSmtpPort === 465,
    requireTLS: parsedSmtpPort === 587,
    user: smtpUser,
    password: smtpPassword,
    from: smtpFrom,
    bookingFrom: smtpFrom,
  } : null,
  mailWebhook: mailWebhookConfigured ? {
    url: mailWebhookUrl,
    secret: mailWebhookSecret,
  } : null,
  crmWebUrl,
  havenLogoUrl,
  havenEmailFrom: process.env.HAVEN_EMAIL_FROM?.trim()
    || (smtpFrom ? `HAVEN Real Estate <${smtpFrom.match(/<([^>]+)>/)?.[1] || smtpFrom}>` : ""),
  gmailInbox: Object.freeze(gmailInbox),
  telegramBotToken: process.env.TELEGRAM_BOT_TOKEN?.trim() || "",
  telegramWebhookSecret: process.env.TELEGRAM_WEBHOOK_SECRET?.trim() || "",
  telegramWebhookUrl: process.env.TELEGRAM_WEBHOOK_URL?.trim() || "",
  telegramCredentialEncryptionKey: process.env.TELEGRAM_CREDENTIAL_ENCRYPTION_KEY?.trim() || "",
  emailWebhookSecret: process.env.EMAIL_WEBHOOK_SECRET?.trim() || "",
  aiAgentBaseUrl: process.env.AI_AGENT_BASE_URL?.trim().replace(/\/+$/, "") || "",
  corsOrigins: [
    ...developmentCorsOrigins,
    ...(process.env.CORS_ORIGINS || "").split(",").map((origin) => origin.trim()).filter(Boolean),
  ],
});
