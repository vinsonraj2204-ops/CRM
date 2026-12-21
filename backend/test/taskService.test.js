import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";
process.env.CRM_INTEGRATION_TOKEN ||= "unit-test-integration-secret-that-is-at-least-thirty-two-characters";

const {
  addTaskNote,
  createTask,
  getTaskEmployeeSummaries,
  listTaskNotes,
  listTasks,
  updateTask,
} = await import("../src/services/taskService.js");

const taskRow = {
  id: "c07b7fda-6652-4c4a-9c7d-41c07912e7b0",
  title: "Call customer",
  description: "Follow up on requirements",
  assigned_to: "809f345d-7dc7-4e16-84d2-8e27dbecf2a0",
  due_date: "2026-08-20",
  priority: "High",
  status: "To do",
  lead_id: "76c4c6a9-9b15-4f2e-bec0-3bd85af7727e",
  property_id: "1f2c6c79-8df9-4c79-a9a8-19b0f390f0d7",
  created_by: "809f345d-7dc7-4e16-84d2-8e27dbecf2a0",
  completed_at: null,
  assigned_to_name: "CRM Agent",
  created_by_name: "CRM Agent",
  lead_name: "Customer Name",
  property_name: "CRM apartment",
};

function fakeDatabase(handler) {
  const statements = [];
  let released = false;
  const client = {
    statements,
    async query(statement, values = []) {
      statements.push({ statement, values });
      return handler(statement, values);
    },
    release() {
      released = true;
    },
  };
  return {
    statements,
    wasReleased: () => released,
    async connect() {
      return client;
    },
  };
}

test("task listing returns database summaries and related CRM records", async () => {
  const client = {
    statements: [],
    async query(statement) {
      this.statements.push(statement);
      if (statement.includes("COUNT(*) FILTER")) {
        return { rows: [{ total: 1, open_count: 1, todo_count: 1, accepted_count: 0, in_progress_count: 0, completed_count: 0, due_this_week_count: 1, overdue_count: 0 }] };
      }
      return { rows: [taskRow] };
    },
  };
  const result = await listTasks(
    { q: "Customer", status: "To do", page: 1, limit: 10 },
    { client, user: { id: taskRow.assigned_to, role: "employee" } },
  );

  assert.equal(result.tasks[0].lead_name, "Customer Name");
  assert.equal(result.tasks[0].due_date, "2026-08-20");
  assert.equal(result.summary.due_this_week_count, 1);
  assert.match(client.statements[0], /t\.status = \$2/);
});

test("task creation checks assignment and stores task data transactionally", async () => {
  const database = fakeDatabase((statement) => {
    if (statement.includes("SELECT id FROM users")) return { rowCount: 1, rows: [{ id: taskRow.assigned_to }] };
    if (statement.includes("SELECT id FROM leads")) return { rowCount: 1, rows: [{ id: taskRow.lead_id }] };
    if (statement.includes("SELECT id FROM properties")) return { rowCount: 1, rows: [{ id: taskRow.property_id }] };
    if (statement.includes("INSERT INTO tasks")) return { rowCount: 1, rows: [{ id: taskRow.id }] };
    if (statement.includes("FROM tasks t")) return { rowCount: 1, rows: [taskRow] };
    return { rowCount: 1, rows: [] };
  });
  const result = await createTask({
    title: taskRow.title,
    description: taskRow.description,
    assigned_to: taskRow.assigned_to,
    due_date: taskRow.due_date,
    priority: taskRow.priority,
    status: "To do",
    lead_id: taskRow.lead_id,
    property_id: taskRow.property_id,
  }, { id: "admin-1", display_name: "Administrator", role: "admin" }, { database });

  assert.equal(result.id, taskRow.id);
  assert.ok(database.statements.some(({ statement }) => statement === "BEGIN"));
  assert.ok(database.statements.some(({ statement }) => statement === "COMMIT"));
  assert.equal(database.wasReleased(), true);
});

test("completing a task records completion time and updates the task", async () => {
  const database = fakeDatabase((statement) => {
    if (statement.includes("SELECT id, status, assigned_to FROM tasks")) {
      return { rowCount: 1, rows: [{ id: taskRow.id, status: "To do", assigned_to: taskRow.assigned_to }] };
    }
    if (statement.includes("FROM tasks t")) {
      return { rowCount: 1, rows: [{ ...taskRow, status: "Completed", completed_at: "2026-08-19T10:00:00.000Z" }] };
    }
    return { rowCount: 1, rows: [] };
  });
  const result = await updateTask(
    taskRow.id,
    { status: "Completed" },
    { id: "admin-1", display_name: "Administrator", role: "admin" },
    { database },
  );

  assert.equal(result.status, "Completed");
  const update = database.statements.find(({ statement }) => statement.startsWith("UPDATE tasks"));
  assert.match(update.statement, /completed_at = CASE WHEN/);
  assert.equal(update.values[2], true);
  assert.equal(database.wasReleased(), true);
});

test("task creation rejects inactive assignees before inserting", async () => {
  const database = fakeDatabase((statement) => {
    if (statement.includes("SELECT id FROM users")) return { rowCount: 0, rows: [] };
    return { rowCount: 0, rows: [] };
  });

  await assert.rejects(
    createTask(
      { title: "Call customer", assigned_to: taskRow.assigned_to },
      { id: "admin-1", display_name: "Administrator", role: "admin" },
      { database },
    ),
    (error) => error.code === "INVALID_ASSIGNEE" && error.status === 400,
  );
  assert.equal(database.statements.some(({ statement }) => statement.includes("INSERT INTO tasks")), false);
  assert.ok(database.statements.some(({ statement }) => statement === "ROLLBACK"));
  assert.equal(database.wasReleased(), true);
});

test("employees cannot list another employee's tasks", async () => {
  let queries = 0;
  await assert.rejects(
    listTasks(
      { assigned_to: "other-employee" },
      {
        user: { id: taskRow.assigned_to, role: "employee" },
        client: { async query() { queries += 1; return { rows: [] }; } },
      },
    ),
    (error) => error.code === "FORBIDDEN",
  );
  assert.equal(queries, 0);
});

test("employees cannot change another employee's task", async () => {
  const database = fakeDatabase((statement) => {
    if (statement.includes("SELECT id, status, assigned_to FROM tasks")) {
      return { rowCount: 1, rows: [{ id: taskRow.id, status: "To do", assigned_to: "other-employee" }] };
    }
    return { rowCount: 0, rows: [] };
  });
  await assert.rejects(
    updateTask(
      taskRow.id,
      { status: "Accepted" },
      { id: taskRow.assigned_to, display_name: "Employee A", role: "employee" },
      { database },
    ),
    (error) => error.code === "FORBIDDEN",
  );
  assert.equal(database.statements.some(({ statement }) => statement.startsWith("UPDATE tasks")), false);
  assert.ok(database.statements.some(({ statement }) => statement === "ROLLBACK"));
});

test("an assigned employee can accept a task through the allowed status transition", async () => {
  const database = fakeDatabase((statement) => {
    if (statement.includes("SELECT id, status, assigned_to FROM tasks")) {
      return { rowCount: 1, rows: [{ id: taskRow.id, status: "To do", assigned_to: taskRow.assigned_to }] };
    }
    if (statement.includes("FROM tasks t")) {
      return { rowCount: 1, rows: [{ ...taskRow, status: "Accepted" }] };
    }
    return { rowCount: 1, rows: [] };
  });
  const result = await updateTask(
    taskRow.id,
    { status: "Accepted" },
    { id: taskRow.assigned_to, display_name: "Employee A", role: "employee" },
    { database },
  );
  assert.equal(result.status, "Accepted");
  assert.ok(database.statements.some(({ statement }) => statement.startsWith("UPDATE tasks")));
});

test("task reassignment records its administrator and task notes update activity", async () => {
  const database = fakeDatabase((statement) => {
    if (statement.includes("SELECT id, status, assigned_to FROM tasks")) {
      return { rowCount: 1, rows: [{ id: taskRow.id, status: "To do", assigned_to: taskRow.assigned_to }] };
    }
    if (statement.includes("SELECT id FROM users")) {
      return { rowCount: 1, rows: [{ id: "new-employee" }] };
    }
    if (statement.includes("FROM tasks t")) {
      return { rowCount: 1, rows: [{ ...taskRow, assigned_to: "new-employee", assigned_by: "admin-1" }] };
    }
    return { rowCount: 1, rows: [] };
  });
  await updateTask(
    taskRow.id,
    { assigned_to: "new-employee" },
    { id: "admin-1", display_name: "Administrator", role: "admin" },
    { database },
  );
  const update = database.statements.find(({ statement }) => statement.startsWith("UPDATE tasks"));
  assert.match(update.statement, /assigned_by =/);
  assert.equal(update.values[1], "new-employee");
  assert.ok(update.values.includes("admin-1"));

  const noteDatabase = fakeDatabase((statement, values) => {
    if (statement.includes("SELECT id, assigned_to FROM tasks")) {
      return { rowCount: 1, rows: [{ id: taskRow.id, assigned_to: taskRow.assigned_to }] };
    }
    if (statement.includes("INSERT INTO task_notes")) {
      return { rowCount: 1, rows: [{
        id: "note-1",
        task_id: taskRow.id,
        author_id: taskRow.assigned_to,
        author_name: "Employee A",
        content: values[4],
        created_at: "2026-08-19T10:00:00.000Z",
      }] };
    }
    return { rowCount: 1, rows: [] };
  });
  const note = await addTaskNote(
    taskRow.id,
    "Customer requested a call tomorrow.",
    { id: taskRow.assigned_to, display_name: "Employee A", role: "employee" },
    { database: noteDatabase },
  );
  assert.equal(note.author_name, "Employee A");
  assert.ok(noteDatabase.statements.some(({ statement }) => statement.startsWith("UPDATE tasks SET updated_at")));
  assert.ok(noteDatabase.statements.some(({ statement }) => statement.includes("INSERT INTO crm_activity")));
});

test("task notes remain scoped to assigned employees and summaries are administrator-only", async () => {
  let queries = 0;
  await assert.rejects(
    listTaskNotes(taskRow.id, { id: "other-employee", role: "employee" }, {
      database: { async query() {
        queries += 1;
        return { rowCount: 1, rows: [{ id: taskRow.id, assigned_to: taskRow.assigned_to }] };
      } },
    }),
    (error) => error.code === "FORBIDDEN",
  );
  assert.equal(queries, 1);
  let summaryQuery = "";
  const employees = await getTaskEmployeeSummaries(
    { id: "admin-1", role: "admin" },
    { database: { async query(statement) {
      queries += 1;
      summaryQuery = statement;
      assert.match(statement, /accepted_count/);
      return { rows: [{ employee_id: taskRow.assigned_to, pending_count: 2, accepted_count: 1 }] };
    } } },
  );
  assert.equal(employees[0].accepted_count, 1);
  assert.match(summaryQuery, /LEFT JOIN tasks task ON task\.assigned_to = employee\.id/);
  assert.match(summaryQuery, /task\.status <> 'Completed' AND task\.due_date < \(NOW\(\) AT TIME ZONE 'Asia\/Kolkata'\)::date/);
  await assert.rejects(
    getTaskEmployeeSummaries(
      { id: taskRow.assigned_to, role: "employee" },
      { database: { async query() { queries += 1; return { rows: [] }; } } },
    ),
    (error) => error.code === "FORBIDDEN",
  );
  assert.equal(queries, 2);
});
