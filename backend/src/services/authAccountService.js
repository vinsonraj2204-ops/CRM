import { createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import bcrypt from "bcryptjs";
import { pool } from "../db/pool.js";
import { config } from "../config.js";
import { HttpError } from "../errors.js";
import { authEmailService } from "./authEmailService.js";

const OTP_TTL_MINUTES = 10;
const OTP_MAX_ATTEMPTS = 5;

function digestOtp(email, purpose, code) {
  return createHmac("sha256", config.jwtSecret)
    .update(`${email}:${purpose}:${code}`)
    .digest("hex");
}

function matchesDigest(expected, provided) {
  const expectedBuffer = Buffer.from(expected, "hex");
  const providedBuffer = Buffer.from(provided, "hex");
  return expectedBuffer.length === providedBuffer.length
    && timingSafeEqual(expectedBuffer, providedBuffer);
}

function makeOtp() {
  return randomInt(0, 1_000_000).toString().padStart(6, "0");
}

async function transaction(database, operation) {
  const client = await database.connect();
  let started = false;
  try {
    await client.query("BEGIN");
    started = true;
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    if (started) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Authentication transaction rollback failed.", {
          errorCode: rollbackError?.code || rollbackError?.name || "ROLLBACK_FAILED",
        });
      }
    }
    throw error;
  } finally {
    client.release();
  }
}

async function createOtp(client, { userId, email, purpose }) {
  const recent = await client.query(
    `SELECT 1
     FROM auth_email_otps
     WHERE email = $1 AND purpose = $2 AND consumed_at IS NULL
       AND created_at > NOW() - INTERVAL '60 seconds'
     LIMIT 1`,
    [email, purpose],
  );
  if (recent.rowCount) {
    throw new HttpError(429, "Wait a moment before requesting another code.", "OTP_RESEND_LIMIT");
  }

  await client.query(
    `UPDATE auth_email_otps
     SET consumed_at = NOW()
     WHERE email = $1 AND purpose = $2 AND consumed_at IS NULL`,
    [email, purpose],
  );
  const code = makeOtp();
  await client.query(
    `INSERT INTO auth_email_otps
       (id, user_id, email, purpose, code_digest, expires_at)
     VALUES ($1, $2, $3, $4, $5, NOW() + ($6 * INTERVAL '1 minute'))`,
    [randomUUID(), userId, email, purpose, digestOtp(email, purpose, code), OTP_TTL_MINUTES],
  );
  return code;
}

async function verifyOtp(client, { email, purpose, code }) {
  const result = await client.query(
    `SELECT id, user_id, code_digest, attempts
     FROM auth_email_otps
     WHERE email = $1 AND purpose = $2
       AND consumed_at IS NULL AND expires_at > NOW()
     ORDER BY created_at DESC
     LIMIT 1
     FOR UPDATE`,
    [email, purpose],
  );
  const challenge = result.rows[0];
  if (!challenge) return { error: "OTP_INVALID_OR_EXPIRED" };

  if (!matchesDigest(challenge.code_digest, digestOtp(email, purpose, code))) {
    const attempts = challenge.attempts + 1;
    await client.query(
      `UPDATE auth_email_otps
       SET attempts = $2,
           consumed_at = CASE WHEN $2::smallint >= $3::smallint THEN NOW() ELSE consumed_at END
       WHERE id = $1`,
      [challenge.id, attempts, OTP_MAX_ATTEMPTS],
    );
    return {
      error: attempts >= OTP_MAX_ATTEMPTS ? "OTP_ATTEMPTS_EXCEEDED" : "OTP_INVALID",
    };
  }

  await client.query(
    "UPDATE auth_email_otps SET consumed_at = NOW() WHERE id = $1",
    [challenge.id],
  );
  return { challenge };
}

function otpError(code) {
  if (code === "OTP_ATTEMPTS_EXCEEDED") {
    return new HttpError(429, "Too many incorrect codes. Request a new code and try again.", code);
  }
  return new HttpError(400, "The code is invalid or has expired. Request a new code and try again.", code);
}

function publicUser(row) {
  return {
    id: row.id,
    email: row.email,
    display_name: row.display_name,
    phone: row.phone,
    role: row.role,
    profile_image_url: row.profile_image_url,
    auth_version: row.auth_version,
  };
}

async function sendOtp(sendEmail, details) {
  await sendEmail(details);
}

export async function registerAccount(
  { display_name: displayName, email, phone, password },
  { database = pool, sendEmail = authEmailService.sendOtp } = {},
) {
  const normalizedEmail = email.trim().toLowerCase();
  const passwordHash = await bcrypt.hash(password, 12);
  const result = await transaction(database, async (client) => {
    const existing = await client.query(
      `SELECT id, email_verified
       FROM users
       WHERE LOWER(email) = $1
       FOR UPDATE`,
      [normalizedEmail],
    );
    if (existing.rows[0]?.email_verified) {
      throw new HttpError(409, "An account with this email already exists. Sign in instead.", "EMAIL_ALREADY_REGISTERED");
    }

    const userId = existing.rows[0]?.id || randomUUID();
    if (existing.rowCount) {
      const code = await createOtp(client, {
        userId,
        email: normalizedEmail,
        purpose: "email_verification",
      });
      await client.query(
        `UPDATE users
         SET email = $2, display_name = $3, phone = $4, password_hash = $5, is_active = FALSE
         WHERE id = $1`,
        [userId, normalizedEmail, displayName, phone, passwordHash],
      );
      return { userId, code };
    }

    await client.query(
      `INSERT INTO users
         (id, email, password_hash, display_name, role, is_active, phone, email_verified)
       VALUES ($1, $2, $3, $4, 'employee', FALSE, $5, FALSE)`,
      [userId, normalizedEmail, passwordHash, displayName, phone],
    );
    const code = await createOtp(client, {
      userId,
      email: normalizedEmail,
      purpose: "email_verification",
    });
    return { userId, code };
  }).catch((error) => {
    if (error?.code === "23505") {
      throw new HttpError(409, "An account with this email already exists. Sign in instead.", "EMAIL_ALREADY_REGISTERED");
    }
    throw error;
  });

  await sendOtp(sendEmail, {
    email: normalizedEmail,
    displayName,
    code: result.code,
    purpose: "email_verification",
  });
  return { email: normalizedEmail, expires_in_minutes: OTP_TTL_MINUTES };
}

export async function resendVerificationCode(
  email,
  { database = pool, sendEmail = authEmailService.sendOtp } = {},
) {
  const normalizedEmail = email.trim().toLowerCase();
  const result = await transaction(database, async (client) => {
    const user = await client.query(
      `SELECT id, display_name
       FROM users
       WHERE LOWER(email) = $1 AND email_verified = FALSE AND is_active = FALSE
       FOR UPDATE`,
      [normalizedEmail],
    );
    if (!user.rowCount) return null;
    const code = await createOtp(client, {
      userId: user.rows[0].id,
      email: normalizedEmail,
      purpose: "email_verification",
    });
    return { code, displayName: user.rows[0].display_name };
  });

  if (result) {
    await sendOtp(sendEmail, {
      email: normalizedEmail,
      displayName: result.displayName,
      code: result.code,
      purpose: "email_verification",
    });
  }
  return { sent: true };
}

export async function verifyEmailCode(
  email,
  code,
  { database = pool } = {},
) {
  const normalizedEmail = email.trim().toLowerCase();
  const result = await transaction(database, async (client) => {
    const userResult = await client.query(
      `SELECT id, email, display_name, phone, role, profile_image_url, auth_version,
              email_verified, is_active
       FROM users
       WHERE LOWER(email) = $1
       FOR UPDATE`,
      [normalizedEmail],
    );
    const user = userResult.rows[0];
    if (!user || user.email_verified || user.is_active) return { error: "OTP_INVALID_OR_EXPIRED" };

    const verification = await verifyOtp(client, {
      email: normalizedEmail,
      purpose: "email_verification",
      code,
    });
    if (verification.error) return verification;

    const updated = await client.query(
      `UPDATE users
       SET email_verified = TRUE, is_active = TRUE
       WHERE id = $1
       RETURNING id, email, display_name, phone, role, profile_image_url, auth_version`,
      [user.id],
    );
    return { user: publicUser(updated.rows[0]) };
  });

  if (result.error) throw otpError(result.error);
  return result.user;
}

export async function requestPasswordReset(
  email,
  { database = pool, sendEmail = authEmailService.sendOtp } = {},
) {
  const normalizedEmail = email.trim().toLowerCase();
  const result = await transaction(database, async (client) => {
    const user = await client.query(
      `SELECT id, display_name
       FROM users
       WHERE LOWER(email) = $1 AND email_verified = TRUE AND is_active = TRUE
       FOR UPDATE`,
      [normalizedEmail],
    );
    if (!user.rowCount) return null;
    const code = await createOtp(client, {
      userId: user.rows[0].id,
      email: normalizedEmail,
      purpose: "password_reset",
    });
    return { code, displayName: user.rows[0].display_name };
  });

  if (result) {
    await sendOtp(sendEmail, {
      email: normalizedEmail,
      displayName: result.displayName,
      code: result.code,
      purpose: "password_reset",
    });
  }
  return { sent: true };
}

export async function resetPassword(
  { email, code, new_password: newPassword },
  { database = pool } = {},
) {
  const normalizedEmail = email.trim().toLowerCase();
  const passwordHash = await bcrypt.hash(newPassword, 12);
  const result = await transaction(database, async (client) => {
    const user = await client.query(
      `SELECT id
       FROM users
       WHERE LOWER(email) = $1 AND email_verified = TRUE AND is_active = TRUE
       FOR UPDATE`,
      [normalizedEmail],
    );
    if (!user.rowCount) return { error: "OTP_INVALID_OR_EXPIRED" };

    const verification = await verifyOtp(client, {
      email: normalizedEmail,
      purpose: "password_reset",
      code,
    });
    if (verification.error) return verification;

    await client.query(
      `UPDATE users
       SET password_hash = $2, auth_version = auth_version + 1
       WHERE id = $1`,
      [user.rows[0].id, passwordHash],
    );
    return { reset: true };
  });

  if (result.error) throw otpError(result.error);
  return result;
}
