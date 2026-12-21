import test from "node:test";
import assert from "node:assert/strict";

import { telegramErrorLogDetails } from "../src/services/telegramErrorLogService.js";

test("Telegram error logs preserve stack details but redact customer and credential data", () => {
  const error = new Error(
    "Identity conflict for +1 (555) 123-4567, lead 76c4c6a9-9b15-4f2e-bec0-3bd85af7727e, customer@example.test, token 123456789:abcdefghijklmnopqrstuvwxyzABCDE",
  );
  error.code = "TELEGRAM_IDENTITY_CONFLICT";
  error.status = 409;
  error.stack = `${error.name}: ${error.message}\n    at verify (C:\\repo\\telegramConversationService.js:134:7)`;

  const details = telegramErrorLogDetails(error);
  const serialized = JSON.stringify(details);

  assert.equal(details.errorCode, "TELEGRAM_IDENTITY_CONFLICT");
  assert.equal(details.httpStatus, 409);
  assert.match(details.errorMessage, /Identity conflict/);
  assert.match(details.errorStack, /telegramConversationService\.js:134:7/);
  assert.doesNotMatch(serialized, /555|123-4567|76c4c6a9|customer@example\.test|abcdefghijklmnopqrstuvwxyzABCDE/);
});
