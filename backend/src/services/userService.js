import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { pool } from "../db/pool.js";
import { config } from "../config.js";

export async function ensureBootstrapAdmin() {
  if (!config.bootstrapEmail) return;
  const count = await pool.query(
    `SELECT COUNT(*)::int AS total
     FROM users
     WHERE role = 'admin' AND is_active = TRUE AND email_verified = TRUE`,
  );
  if (count.rows[0].total > 0) return;
  if (!config.bootstrapDisplayName) {
    throw new Error("Set BOOTSTRAP_ADMIN_DISPLAY_NAME before creating the bootstrap administrator.");
  }
  const passwordHash = await bcrypt.hash(config.bootstrapPassword, 12);
  await pool.query(
    `INSERT INTO users (id, email, password_hash, display_name, role)
     VALUES ($1,$2,$3,$4,'admin')
     ON CONFLICT (email) DO NOTHING`,
    [
      randomUUID(),
      config.bootstrapEmail,
      passwordHash,
      config.bootstrapDisplayName,
    ],
  );
}

export async function authenticateUser(email, password) {
  const result = await pool.query(
    `SELECT id, email, display_name, phone, role, profile_image_url,
            password_hash, is_active, email_verified, auth_version
     FROM users
     WHERE LOWER(email) = $1`,
    [email.toLowerCase()],
  );
  if (!result.rowCount || !(await bcrypt.compare(password, result.rows[0].password_hash))) return null;
  const {
    password_hash: _passwordHash,
    is_active: isActive,
    email_verified: emailVerified,
    ...user
  } = result.rows[0];
  if (!emailVerified) return { ...user, email_verification_required: true };
  if (!isActive) return null;
  return user;
}

export async function getActiveUser(id) {
  const result = await pool.query(
    `SELECT id, email, display_name, phone, role, profile_image_url
     FROM users
     WHERE id = $1 AND is_active = TRUE AND email_verified = TRUE`,
    [id],
  );
  return result.rows[0] || null;
}
