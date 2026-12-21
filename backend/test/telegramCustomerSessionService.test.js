import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";

const {
  getTelegramCustomerSessionStatus,
  setTelegramCustomerSessionStatus,
} = await import("../src/services/telegramCustomerSessionService.js");

function fakeDatabase() {
  const statuses = new Map();
  const statements = [];
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("SELECT status FROM telegram_customer_sessions")) {
        const status = statuses.get(String(values[0]));
        return status ? { rowCount: 1, rows: [{ status }] } : { rowCount: 0, rows: [] };
      }
      if (statement.includes("INSERT INTO telegram_customer_sessions")) {
        statuses.set(String(values[0]), values[1]);
        return { rowCount: 1, rows: [] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  return {
    statements,
    async query(statement, values = []) {
      return client.query(statement, values);
    },
    async connect() {
      return client;
    },
  };
}

test("Telegram stopped status persists per chat and /start reactivates only that chat", async () => {
  const database = fakeDatabase();

  assert.equal(await getTelegramCustomerSessionStatus("chat-one", { database }), "active");
  await setTelegramCustomerSessionStatus("chat-one", "stopped", { database });
  assert.equal(await getTelegramCustomerSessionStatus("chat-one", { database }), "stopped");
  assert.equal(await getTelegramCustomerSessionStatus("chat-two", { database }), "active");
  await setTelegramCustomerSessionStatus("chat-one", "active", { database });
  assert.equal(await getTelegramCustomerSessionStatus("chat-one", { database }), "active");

  const clearState = database.statements.find(({ statement }) => statement.includes("UPDATE leads AS l"));
  assert.match(clearState.statement, /NOT EXISTS/);
  assert.match(clearState.statement, /other_identity\.external_id <> \$1/);
});

test("invalid Telegram session statuses are rejected", async () => {
  await assert.rejects(
    setTelegramCustomerSessionStatus("chat-one", "paused", { database: fakeDatabase() }),
    /must be active or stopped/,
  );
});
