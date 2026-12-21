function redactTelegramErrorText(value) {
  return String(value || "")
    .replace(/\b\d{5,}:[A-Za-z0-9_-]{20,}\b/g, "[REDACTED_TOKEN]")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi, "[REDACTED_ID]")
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[REDACTED_EMAIL]")
    .replace(/\+?\d[\d\s().-]{6,}\d/g, "[REDACTED_PHONE]")
    .replace(/\b\d{5,}\b/g, "[REDACTED_ID]");
}

export function telegramErrorLogDetails(error) {
  const details = {
    errorCode: error?.code || error?.name || "UNEXPECTED_ERROR",
  };
  if (typeof error?.status === "number") details.httpStatus = error.status;
  if (typeof error?.message === "string" && error.message) {
    details.errorMessage = redactTelegramErrorText(error.message).slice(0, 500);
  }
  if (typeof error?.stack === "string" && error.stack) {
    details.errorStack = redactTelegramErrorText(error.stack)
      .split("\n")
      .slice(0, 12)
      .join("\n")
      .slice(0, 2000);
  }
  return details;
}
