import { ZodError } from "zod";
import { HttpError } from "../errors.js";

function logUnhandledError(error, request) {
  const stackFrames = typeof error?.stack === "string"
    ? error.stack.split("\n").slice(1, 7).map((frame) => frame.trim())
    : [];
  console.error("Unhandled API error.", {
    request_id: request.id || null,
    method: request.method,
    route: request.route?.path || "unmatched",
    error_name: typeof error?.name === "string" ? error.name : "Error",
    error_code: typeof error?.code === "string" ? error.code.slice(0, 40) : null,
    stack_frames: stackFrames,
  });
}

function serverError(response, request, status, code, message) {
  return response.status(status).json({
    success: false,
    error: {
      code,
      message: `${message} Reference: ${request.id || "unavailable"}.`,
      request_id: request.id || null,
    },
  });
}

export function errorHandler(error, request, response, next) {
  if (response.headersSent) {
    return next(error);
  }
  if (error?.type === "entity.parse.failed") {
    return response.status(400).json({
      success: false,
      error: { code: "INVALID_JSON", message: "The request body must be valid JSON." },
    });
  }
  if (error instanceof ZodError) {
    return response.status(400).json({
      success: false,
      error: { code: "VALIDATION_FAILED", message: "Check the submitted fields.", details: error.issues },
    });
  }
  if (error instanceof HttpError) {
    return response.status(error.status).json({
      success: false,
      error: { code: error.code, message: error.message },
    });
  }
  if (error?.code === "23503") {
    return response.status(409).json({
      success: false,
      error: { code: "RELATED_RECORD_MISSING", message: "A referenced CRM record does not exist." },
    });
  }
  if (error?.code === "23505") {
    return response.status(409).json({
      success: false,
      error: { code: "DUPLICATE_RECORD", message: "A matching record already exists." },
    });
  }
  if (error?.code === "22P02" || error?.code === "22003" || error?.code === "23514") {
    return response.status(400).json({
      success: false,
      error: { code: "INVALID_VALUE", message: "One or more submitted values are invalid." },
    });
  }

  if (error?.code === "42P01" || error?.code === "42703") {
    logUnhandledError(error, request);
    return serverError(
      response,
      request,
      503,
      "DATABASE_SCHEMA_NOT_READY",
      "The CRM database schema is missing a required migration.",
    );
  }
  if (
    ["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "57P01"].includes(error?.code)
  ) {
    logUnhandledError(error, request);
    return serverError(
      response,
      request,
      503,
      "DATABASE_UNAVAILABLE",
      "The CRM database connection is unavailable.",
    );
  }

  logUnhandledError(error, request);
  return serverError(
    response,
    request,
    500,
    "INTERNAL_ERROR",
    "The server could not complete this request.",
  );
}
