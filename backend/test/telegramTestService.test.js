import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";
process.env.CRM_INTEGRATION_TOKEN ||= "unit-test-integration-secret-that-is-at-least-thirty-two-characters";

const {
  createTelegramTestSession,
  enrollTelegramTestSession,
  processTelegramTestMessage,
} = await import("../src/services/telegramTestService.js");

class FakeDatabase {
  constructor() {
    this.sessions = new Map();
    this.updates = [];
    this.queries = [];
    this.hasProductionCustomerData = false;
  }

  async connect() {
    return {
      query: this.query.bind(this),
      release() {},
    };
  }

  async query(statement, values = []) {
    const sql = statement.replace(/\s+/g, " ").trim().toLowerCase();
    this.queries.push({ sql, values });
    if (["begin", "commit", "rollback"].includes(sql)) return { rowCount: 1, rows: [] };

    if (sql.startsWith("insert into telegram_test_sessions")) {
      const [id, tokenHash, botUsername, ttl, createdBy] = values;
      const session = {
        id,
        enrollment_token_hash: tokenHash,
        chat_id_hash: null,
        bot_username: botUsername,
        status: "pending",
        enrollment_expires_at: new Date(Date.now() + ttl * 60_000),
        expires_at: null,
        last_activity_at: null,
        created_by: createdBy,
        created_at: new Date(),
        updated_at: new Date(),
      };
      this.sessions.set(id, session);
      return { rowCount: 1, rows: [{ id, enrollment_expires_at: session.enrollment_expires_at }] };
    }

    if (sql.includes("select id, status, enrollment_expires_at")) {
      const session = [...this.sessions.values()].find((item) => item.enrollment_token_hash === values[0]);
      return { rowCount: session ? 1 : 0, rows: session ? [{
        id: session.id,
        status: session.status,
        enrollment_expires_at: session.enrollment_expires_at,
      }] : [] };
    }

    if (sql.includes("select") && sql.includes("exists (select 1 from conversations")) {
      const exists = this.hasProductionCustomerData;
      return { rowCount: 1, rows: [{
        has_conversation: exists,
        has_customer_identity: exists,
      }] };
    }

    if (sql.startsWith("select id from telegram_test_sessions")) {
      const active = [...this.sessions.values()].find((item) => (
        item.chat_id_hash === values[0] && item.status === "active" && item.expires_at > new Date()
      ));
      return { rowCount: active ? 1 : 0, rows: active ? [{ id: active.id }] : [] };
    }

    if (sql.startsWith("update telegram_test_sessions") && sql.includes("set enrollment_token_hash = null, chat_id_hash")) {
      const session = this.sessions.get(values[0]);
      Object.assign(session, {
        enrollment_token_hash: null,
        chat_id_hash: values[1],
        status: "active",
        expires_at: new Date(Date.now() + values[2] * 60_000),
        last_activity_at: new Date(),
        updated_at: new Date(),
      });
      return { rowCount: 1, rows: [] };
    }

    if (sql.startsWith("update telegram_test_sessions") && sql.includes("set status = 'expired'")) {
      const session = this.sessions.get(values[0]);
      if (session) session.status = "expired";
      return { rowCount: session ? 1 : 0, rows: [] };
    }

    if (sql.includes("select status, expires_at") && sql.includes("from telegram_test_sessions")) {
      const session = this.sessions.get(values[0]);
      return { rowCount: session ? 1 : 0, rows: session ? [{
        status: session.status,
        expires_at: session.expires_at,
      }] : [] };
    }

    if (sql.includes("select status, response_text, error_code")) {
      const update = this.updates.find((item) => item.session_id === values[0] && item.external_update_id === values[1]);
      return { rowCount: update ? 1 : 0, rows: update ? [{
        status: update.status,
        response_text: update.response_text,
        error_code: update.error_code,
      }] : [] };
    }

    if (sql.startsWith("update telegram_test_updates") && sql.includes("created_at < now() - interval '2 minutes'")) {
      return { rowCount: 0, rows: [] };
    }

    if (sql.includes("select 1 from telegram_test_updates") && sql.includes("status = 'processing'")) {
      const update = this.updates.find((item) => item.session_id === values[0] && item.status === "processing");
      return { rowCount: update ? 1 : 0, rows: update ? [{ "?column?": 1 }] : [] };
    }

    if (sql.startsWith("insert into telegram_test_updates")) {
      const isFailed = sql.includes("'failed'");
      const update = {
        id: this.updates.length + 1,
        session_id: values[0],
        external_update_id: values[1],
        incoming_text: values[2],
        response_text: null,
        status: isFailed ? "failed" : "processing",
        error_code: isFailed ? "TEST_SESSION_BUSY" : null,
        created_at: new Date(),
      };
      this.updates.push(update);
      return { rowCount: 1, rows: [{ id: update.id }] };
    }

    if (sql.startsWith("update telegram_test_sessions") && sql.includes("set last_activity_at = now()")) {
      const session = this.sessions.get(values[0]);
      session.last_activity_at = new Date();
      return { rowCount: 1, rows: [] };
    }

    if (sql.includes("select incoming_text, response_text")) {
      const rows = this.updates
        .filter((item) => item.session_id === values[0] && item.status === "completed")
        .map(({ incoming_text, response_text }) => ({ incoming_text, response_text }));
      return { rowCount: rows.length, rows };
    }

    if (sql.startsWith("update telegram_test_updates") && sql.includes("set response_text =")) {
      const update = this.updates.find((item) => item.id === values[0]);
      Object.assign(update, { response_text: values[1], status: "completed", error_code: null });
      return { rowCount: 1, rows: [] };
    }

    if (sql.startsWith("update telegram_test_updates") && sql.includes("set status = 'failed'")) {
      const update = this.updates.find((item) => item.id === values[0]);
      Object.assign(update, { status: "failed", error_code: values[1] });
      return { rowCount: 1, rows: [] };
    }

    throw new Error(`Unexpected test SQL: ${sql}`);
  }
}

test("Telegram test enrollment is private, one-use, and rejects production identities", async () => {
  const database = new FakeDatabase();
  const created = await createTelegramTestSession({
    createdBy: "3a0d4f82-011b-4bfc-aea1-74b50e1f3a5b",
    botUsername: "@shinecorex_test_bot",
    database,
  });
  const token = new URL(created.enrollment_link).searchParams.get("start");

  const groupResult = await enrollTelegramTestSession(token, {
    chatId: "123",
    chatType: "group",
    telegramUserId: "123",
  }, { database });
  assert.equal(groupResult.status, "private_chat_required");
  assert.equal(database.sessions.get(created.id).status, "pending");

  const enrolled = await enrollTelegramTestSession(token, {
    chatId: "123",
    chatType: "private",
    telegramUserId: "123",
  }, { database });
  assert.equal(enrolled.status, "enrolled");
  assert.equal(database.sessions.get(created.id).status, "active");
  assert.equal(database.sessions.get(created.id).enrollment_token_hash, null);

  const replay = await enrollTelegramTestSession(token, {
    chatId: "123",
    chatType: "private",
    telegramUserId: "123",
  }, { database });
  assert.equal(replay.status, "invalid_or_expired_token");

  const otherDatabase = new FakeDatabase();
  otherDatabase.hasProductionCustomerData = true;
  const otherSession = await createTelegramTestSession({
    createdBy: "3a0d4f82-011b-4bfc-aea1-74b50e1f3a5b",
    botUsername: "shinecorex_test_bot",
    database: otherDatabase,
  });
  const otherToken = new URL(otherSession.enrollment_link).searchParams.get("start");
  const rejected = await enrollTelegramTestSession(otherToken, {
    chatId: "456",
    chatType: "private",
    telegramUserId: "456",
  }, { database: otherDatabase });
  assert.equal(rejected.status, "chat_already_used");
  assert.equal(otherDatabase.sessions.get(otherSession.id).status, "pending");
  assert.equal(
    otherDatabase.queries.some(({ sql }) => /(?:insert|update|delete)\s+(?:into\s+)?(?:conversations|lead_identities)/.test(sql)),
    false,
  );
});

test("isolated Telegram messages persist AI results, failures, and duplicate protection", async () => {
  const database = new FakeDatabase();
  const created = await createTelegramTestSession({
    createdBy: "3a0d4f82-011b-4bfc-aea1-74b50e1f3a5b",
    botUsername: "shinecorex_test_bot",
    database,
  });
  const token = new URL(created.enrollment_link).searchParams.get("start");
  await enrollTelegramTestSession(token, {
    chatId: "789",
    chatType: "private",
    telegramUserId: "789",
  }, { database });

  let agentCalls = 0;
  const complete = await processTelegramTestMessage(
    created.id,
    "update-1",
    "My name is SRK",
    {
      database,
      runAgent: async ({ session_id, messages }) => {
        agentCalls += 1;
        assert.equal(session_id, created.id);
        assert.deepEqual(messages, [{ role: "customer", content: "My name is SRK" }]);
        return "Nice to meet you, SRK.";
      },
    },
  );
  assert.deepEqual(complete, { status: "completed", response: "Nice to meet you, SRK." });

  const duplicate = await processTelegramTestMessage(created.id, "update-1", "My name is SRK", {
    database,
    runAgent: async () => {
      agentCalls += 1;
      return "Unexpected duplicate response";
    },
  });
  assert.equal(duplicate.status, "duplicate");
  assert.equal(duplicate.response, "Nice to meet you, SRK.");
  assert.equal(agentCalls, 1);

  const failed = await processTelegramTestMessage(created.id, "update-2", "Show properties", {
    database,
    runAgent: async () => {
      const error = new Error("Gemini failed.");
      error.code = "GEMINI_TEST_FAILED";
      throw error;
    },
  });
  assert.deepEqual(failed, { status: "failed", error_code: "GEMINI_TEST_FAILED" });
  assert.deepEqual(
    database.updates.map(({ status, error_code }) => ({ status, error_code })),
    [
      { status: "completed", error_code: null },
      { status: "failed", error_code: "GEMINI_TEST_FAILED" },
    ],
  );
  assert.equal(
    database.queries.some(({ sql }) => /(?:insert|update|delete)\s+(?:into\s+)?(?:conversations|chat_messages|integration_outbox|channel_webhook_updates)/.test(sql)),
    false,
  );
});

test("expired Telegram test sessions do not invoke the Agent", async () => {
  const database = new FakeDatabase();
  const created = await createTelegramTestSession({
    createdBy: "3a0d4f82-011b-4bfc-aea1-74b50e1f3a5b",
    botUsername: "shinecorex_test_bot",
    database,
  });
  const session = database.sessions.get(created.id);
  session.status = "active";
  session.expires_at = new Date(Date.now() - 1_000);

  const result = await processTelegramTestMessage(created.id, "update-expired", "Hello", {
    database,
    runAgent: async () => {
      throw new Error("An expired session must not call the Agent.");
    },
  });

  assert.deepEqual(result, { status: "expired" });
  assert.equal(session.status, "expired");
  assert.equal(database.updates.length, 0);
});
