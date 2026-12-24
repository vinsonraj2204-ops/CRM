import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";
process.env.CRM_INTEGRATION_TOKEN ||= "unit-test-integration-secret-that-is-at-least-thirty-two-characters";

const { getCommunications } = await import("../src/controllers/communicationController.js");
const { pool } = await import("../src/db/pool.js");

test("getCommunications returns after sending the conversation list", async () => {
  const originalQuery = pool.query;
  const response = {
    body: null,
    json(body) {
      this.body = body;
      return this;
    },
  };
  pool.query = async () => ({ rowCount: 0, rows: [] });

  try {
    await getCommunications({ query: {} }, response);
    assert.deepEqual(response.body, {
      success: true,
      data: { conversations: [] },
    });
  } finally {
    pool.query = originalQuery;
  }
});
