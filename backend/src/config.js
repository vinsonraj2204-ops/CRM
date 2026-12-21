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
const smtpUser = process.env.SMTP_USER?.trim() || process.env.GMAIL_SMTP_USER?.trim() || "";
const gmailAppPassword = process.env.GMAIL_SMTP_APP_PASSWORD?.replace(/\s/g, "") || "";
const smtpPassword = process.env.SMTP_PASSWORD || process.env.SMTP_PASS || gmailAppPassword;
const smtpFrom = process.env.SMTP_FROM?.trim() || "";
const smtpFromName = process.env.SMTP_FROM_NAME?.trim() || "";
const smtpFromEmail = process.env.SMTP_FROM_EMAIL?.trim() || "";
const smtpConfigured = Boolean(smtpHost && smtpPort && smtpUser && smtpPassword);
const resendApiKey = process.env.RESEND_API_KEY?.trim() || "";
const resendFrom = process.env.RESEND_FROM?.trim() || "";
const resendConfigured = Boolean(resendApiKey && resendFrom);
if (Boolean(resendApiKey) !== Boolean(resendFrom)) {
  throw new Error("Configure both RESEND_API_KEY and RESEND_FROM together.");
}
if (
  !resendConfigured
  && [smtpHost, smtpPort, smtpUser, smtpPassword, smtpFrom, smtpFromName, smtpFromEmail].some(Boolean)
  && !smtpConfigured
) {
  throw new Error("Configure SMTP_HOST, SMTP_PORT, SMTP_USER, and SMTP_PASSWORD (or SMTP_PASS) together.");
}
if (smtpConfigured && (!Number.isInteger(Number(smtpPort)) || Number(smtpPort) < 1 || Number(smtpPort) > 65535)) {
  throw new Error("SMTP_PORT must be a valid TCP port.");
}
const smtpSecure = process.env.SMTP_SECURE === undefined
  ? Number(smtpPort) === 465
  : process.env.SMTP_SECURE === "true";
const smtpRequireTls = process.env.SMTP_REQUIRE_TLS === undefined
  ? Number(smtpPort) === 587 && !smtpSecure
  : process.env.SMTP_REQUIRE_TLS === "true";
const smtpBookingFrom = smtpFrom || {
  name: smtpFromName || "ShinecoreX | HAVEN AI Agent",
  address: smtpFromEmail || smtpUser,
};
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
    port: Number(smtpPort),
    secure: smtpSecure,
    requireTLS: smtpRequireTls,
    user: smtpUser,
    password: smtpPassword,
    from: smtpFrom || smtpBookingFrom,
    bookingFrom: smtpBookingFrom,
  } : null,
  resend: resendConfigured ? Object.freeze({ apiKey: resendApiKey, from: resendFrom }) : null,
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
