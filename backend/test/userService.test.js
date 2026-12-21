import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";
process.env.CRM_INTEGRATION_TOKEN ||= "unit-test-integration-secret-that-is-at-least-thirty-two-characters";
process.env.BOOTSTRAP_ADMIN_EMAIL = "admin@example.test";
process.env.BOOTSTRAP_ADMIN_DISPLAY_NAME = "Morgan Lee";
process.env.BOOTSTRAP_ADMIN_PASSWORD = "unit-test-password-with-enough-length";

const { ensureBootstrapAdmin } = await import("../src/services/userService.js");
const { pool } = await import("../src/db/pool.js");

test("bootstrap administrator uses its configured registered display name", async () => {
  const originalQuery = pool.query;
  const statements = [];
  pool.query = async (statement, values = []) => {
    statements.push({ statement, values });
    if (statement.startsWith("SELECT COUNT(*)")) {
      return { rowCount: 1, rows: [{ total: 0 }] };
    }
    return { rowCount: 1, rows: [] };
  };

  try {
    await ensureBootstrapAdmin();
    const insert = statements.find(({ statement }) => statement.startsWith("INSERT INTO users"));
    assert.ok(insert);
    assert.equal(insert.values[1], "admin@example.test");
    assert.equal(insert.values[3], "Morgan Lee");
    assert.notEqual(insert.values[3], "admin");
  } finally {
    pool.query = originalQuery;
  }
});
