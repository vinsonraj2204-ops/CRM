import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";

const {
  completeTelegramEmployeeLink,
  executeTelegramEmployeeCommand,
} = await import("../src/services/telegramEmployeeService.js");
const { executeTelegramCustomerCommand } = await import("../src/services/telegramCustomerService.js");

function fakeDatabase(handler) {
  const statements = [];
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      return handler(statement, values);
    },
    release() {},
  };
  return {
    statements,
    async connect() {
      return client;
    },
    async query(statement, values = []) {
      statements.push({ statement, values });
      return handler(statement, values);
    },
  };
}

test("employee linking rejects non-private or mismatched Telegram identities", async () => {
  const database = fakeDatabase(() => ({ rowCount: 1, rows: [] }));
  const result = await completeTelegramEmployeeLink("A".repeat(43), {
    telegramUserId: "12345",
    chatId: "67890",
    chatType: "group",
    database,
  });

  assert.deepEqual(result, { status: "invalid" });
  assert.equal(database.statements.length, 1);
  assert.match(database.statements[0].statement, /telegram_employee_access_logs/);
  assert.equal(database.statements[0].values[5], "invalid_request");
});

test("employee link codes expire and cannot create an account mapping", async () => {
  const database = fakeDatabase((statement) => {
    if (statement.includes("SELECT token_hash, user_id")) {
      return {
        rowCount: 1,
        rows: [{
          token_hash: "a".repeat(64),
          user_id: "crm-user",
          expires_at: "2026-01-01T00:00:00.000Z",
          used_at: null,
          telegram_user_id: null,
          chat_id: null,
          revoked_at: null,
        }],
      };
    }
    return { rowCount: 1, rows: [] };
  });

  const result = await completeTelegramEmployeeLink("A".repeat(43), {
    telegramUserId: "12345",
    chatId: "12345",
    chatType: "private",
    database,
    now: new Date("2026-01-01T00:10:00.000Z"),
  });

  assert.deepEqual(result, { status: "invalid" });
  assert.equal(database.statements.some(({ statement }) => statement.includes("INSERT INTO telegram_employee_links")), false);
  assert.ok(database.statements.some(({ statement, values }) => (
    statement.includes("telegram_employee_access_logs") && values[5] === "invalid_or_expired_code"
  )));
});

test("employee link redemption is idempotent only for the same Telegram identity", async () => {
  const database = fakeDatabase((statement) => {
    if (statement.includes("SELECT token_hash, user_id")) {
      return {
        rowCount: 1,
        rows: [{
          token_hash: "a".repeat(64),
          user_id: "crm-user",
          expires_at: "2027-01-01T00:00:00.000Z",
          used_at: "2026-06-01T00:00:00.000Z",
          telegram_user_id: "12345",
          chat_id: "12345",
          revoked_at: null,
        }],
      };
    }
    if (statement.includes("SELECT id FROM users")) {
      return { rowCount: 1, rows: [{ id: "crm-user" }] };
    }
    if (statement.includes("SELECT user_id, telegram_user_id, chat_id")) {
      return {
        rowCount: 1,
        rows: [{ user_id: "crm-user", telegram_user_id: "12345", chat_id: "12345" }],
      };
    }
    return { rowCount: 1, rows: [] };
  });

  const result = await completeTelegramEmployeeLink("A".repeat(43), {
    telegramUserId: "12345",
    chatId: "12345",
    chatType: "private",
    database,
    now: new Date("2026-06-01T00:10:00.000Z"),
  });

  assert.deepEqual(result, { status: "linked", already_linked: true });
  assert.equal(database.statements.some(({ statement }) => statement.includes("INSERT INTO telegram_employee_links")), false);
});

test("employee lead and follow-up commands constrain non-admin results to assigned records", async () => {
  for (const command of ["/leads", "/followups", "/visits"]) {
    const database = fakeDatabase((statement) => {
      if (statement.includes("SELECT u.id, u.display_name")) {
        return {
          rowCount: 1,
          rows: [{ id: "employee-id", display_name: "CRM Employee", email: "employee@crm.test", role: "employee" }],
        };
      }
      if (statement.includes("FROM leads l")) {
        return { rowCount: 1, rows: [{ customer_name: "Assigned Customer", status: "New" }] };
      }
      if (statement.includes("FROM tasks t")) {
        return { rowCount: 1, rows: [{ title: "Assigned follow-up", status: "Open" }] };
      }
      if (statement.includes("FROM site_visits v")) {
        return { rowCount: 1, rows: [{ customer_name: "Assigned Customer", status: "Pending Confirmation" }] };
      }
      return { rowCount: 1, rows: [] };
    });

    const result = await executeTelegramEmployeeCommand(command, {
      chatId: "12345",
      telegramUserId: "12345",
      chatType: "private",
      database,
    });
    const scopedQuery = database.statements.find(({ statement }) => (
      statement.includes("FROM leads l") || statement.includes("FROM tasks t") || statement.includes("FROM site_visits v")
    ));

    assert.equal(result.status, "authorized", command);
    assert.match(scopedQuery.statement, /assigned_to = \$1/, command);
    assert.deepEqual(scopedQuery.values, ["employee-id"], command);
  }
});

test("employee commands are denied outside a private chat even if the chat IDs match", async () => {
  const database = fakeDatabase(() => ({ rowCount: 0, rows: [] }));
  const result = await executeTelegramEmployeeCommand("/myprofile", {
    chatId: "12345",
    telegramUserId: "12345",
    chatType: "group",
    database,
  });

  assert.equal(result.status, "not_linked");
  assert.equal(database.statements.some(({ statement }) => statement.includes("FROM telegram_employee_links")), false);
});

test("Telegram customer data commands require a verified lead and omit private/internal fields", async () => {
  const database = fakeDatabase((statement) => {
    if (statement.includes("FROM leads l")) {
      return {
        rowCount: 1,
        rows: [{
          lead_id: "lead-123",
          customer_name: "Vinson",
          phone: "+919876543210",
          email: "customer@example.test",
          interested_property: "Porur Heights",
          assigned_employee: "Daniel",
          assigned_to: "employee-123",
          status: "Qualified",
          updated_at: "2026-12-18T10:00:00.000Z",
        }],
      };
    }
    if (statement.includes("SELECT lead_id FROM lead_identities")) {
      return { rowCount: 1, rows: [{ lead_id: "lead-123" }] };
    }
    if (statement.includes("COUNT(*)::int AS count")) {
      return { rowCount: 1, rows: [{ count: 2 }] };
    }
    if (statement.includes("SELECT l.id, l.status")) {
      return {
        rowCount: 1,
        rows: [{ id: "lead-123", status: "Qualified", property_name: "Porur Heights" }],
      };
    }
    if (statement.includes("SELECT id FROM tasks")) {
      return { rowCount: 0, rows: [] };
    }
    return { rowCount: 1, rows: [] };
  });

  const profile = await executeTelegramCustomerCommand("/myprofile", "12345", "", { database, leadId: "lead-123" });
  assert.equal(profile.status, "authorized");
  assert.match(profile.message, /Name: Vinson/);
  assert.doesNotMatch(profile.message, /9876543210|customer@example\.test|Daniel|employee-123/);

  const leads = await executeTelegramCustomerCommand("/leads", "12345", "", { database, leadId: "lead-123" });
  assert.equal(leads.status, "authorized");
  assert.match(leads.message, /Lead status: Qualified/);
  assert.doesNotMatch(leads.message, /lead-123|Daniel|employee-123/);

  const unverified = await executeTelegramCustomerCommand("/myprofile", "12345", "", { database });
  assert.equal(unverified.status, "verification_required");
  assert.doesNotMatch(unverified.message, /Vinson|Porur Heights/);

  const followup = await executeTelegramCustomerCommand("/followup", "12345", "", { database, leadId: "lead-123" });
  assert.equal(followup.status, "authorized");
  assert.match(followup.message, /follow-up request has been sent/);
  const followupInsert = database.statements.find(({ statement }) => statement.includes("INSERT INTO tasks"));
  assert.equal(followupInsert.values[3], "employee-123");
  assert.equal(followupInsert.values[4], "lead-123");

  const unlinkFirst = await executeTelegramCustomerCommand("/unlink", "12345", "", { database });
  assert.equal(unlinkFirst.status, "confirmation_required");

  const unlink = await executeTelegramCustomerCommand("/unlink", "12345", "confirm", { database });
  assert.equal(unlink.status, "authorized");
  assert.match(unlink.message, /historical CRM records remain unchanged/);
  assert.ok(database.statements.some(({ statement }) => (
    statement.includes("UPDATE lead_identities")
    && statement.includes('"verified":false')
  )));
});
