import { HttpError } from "../errors.js";
import {
  connectTelegramBot,
  disconnectTelegramBot,
  getTelegramBotUsername,
  getTelegramConfiguration,
  registerTelegramWebhook,
  testTelegramBot,
  verifyTelegramWebhook,
} from "../services/telegramService.js";

export async function getTelegramConfigurationRoute(_request, response) {
  response.json({ success: true, data: await getTelegramConfiguration() });
}

export async function getIntegrationTelegramBotUsername(_request, response) {
  const configuredUsername = await getTelegramBotUsername();
  const botUsername = typeof configuredUsername === "string"
    ? configuredUsername.replace(/^@/, "")
    : null;
  if (botUsername && !/^[A-Za-z0-9_]{5,32}$/.test(botUsername)) {
    throw new HttpError(503, "The configured Telegram bot username is unavailable.", "TELEGRAM_USERNAME_INVALID");
  }
  response.json({ success: true, data: { bot_username: botUsername } });
}

export async function postTelegramConnect(request, response) {
  const token = request.body?.token;
  if (typeof token !== "string" || token.length < 20 || token.length > 512 || /\s/.test(token)) {
    throw new HttpError(400, "Provide a valid Telegram bot token.", "TELEGRAM_TOKEN_INVALID");
  }
  response.json({
    success: true,
    data: await connectTelegramBot(token, request.auth.user.id),
  });
}

export async function postTelegramTest(_request, response) {
  response.json({ success: true, data: await testTelegramBot() });
}

export async function postTelegramWebhookRegister(_request, response) {
  response.json({ success: true, data: await registerTelegramWebhook() });
}

export async function postTelegramWebhookVerify(_request, response) {
  response.json({ success: true, data: await verifyTelegramWebhook() });
}

export async function deleteTelegramConfiguration(_request, response) {
  response.json({ success: true, data: await disconnectTelegramBot() });
}
