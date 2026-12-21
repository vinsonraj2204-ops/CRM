import { timingSafeEqual } from "node:crypto";
import jwt from "jsonwebtoken";
import { pool } from "../db/pool.js";
import { config } from "../config.js";
import { HttpError } from "../errors.js";

function bearerToken(request) {
  const header = request.get("authorization") || "";
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match?.[1] || null;
}

function matchesIntegrationToken(token) {
  const candidate = Buffer.from(token);
  const expected = Buffer.from(config.integrationToken);
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

export async function authenticate(request, _response, next) {
  const token = bearerToken(request);
  if (!token) return next(new HttpError(401, "Authentication is required.", "UNAUTHENTICATED"));

  if (matchesIntegrationToken(token)) {
    request.auth = { kind: "integration" };
    return next();
  }

  try {
    const claims = jwt.verify(token, config.jwtSecret);
    if (
      !claims
      || typeof claims !== "object"
      || typeof claims.sub !== "string"
      || (claims.av !== undefined && !Number.isInteger(claims.av))
    ) {
      throw new Error("Invalid token claims.");
    }
    const result = await pool.query(
      `SELECT id, email, display_name, phone, role, profile_image_url, auth_version
       FROM users
       WHERE id = $1 AND is_active = TRUE AND email_verified = TRUE AND auth_version = $2`,
      [claims.sub, claims.av ?? 0],
    );
    if (!result.rowCount) throw new HttpError(401, "This account is no longer active.", "UNAUTHENTICATED");
    const { auth_version: _authVersion, ...user } = result.rows[0];
    request.auth = { kind: "user", user };
    return next();
  } catch (error) {
    return next(error instanceof HttpError ? error : new HttpError(401, "The access token is invalid or expired.", "UNAUTHENTICATED"));
  }
}

export function requireUser(request, _response, next) {
  if (request.auth?.kind !== "user") {
    return next(new HttpError(403, "CRM user access is required.", "FORBIDDEN"));
  }
  return next();
}

export function requireAdmin(request, _response, next) {
  if (request.auth?.kind !== "user" || request.auth.user.role !== "admin") {
    return next(new HttpError(403, "Administrator access is required.", "FORBIDDEN"));
  }
  return next();
}

export function requireIntegration(request, _response, next) {
  if (request.auth?.kind !== "integration") {
    return next(new HttpError(403, "Server integration access is required.", "FORBIDDEN"));
  }
  return next();
}
