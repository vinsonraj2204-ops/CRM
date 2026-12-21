import { randomUUID } from "node:crypto";
import { pool } from "../db/pool.js";
import { HttpError } from "../errors.js";
import { recordActivity } from "./activityService.js";

const crmLocalDate = "(NOW() AT TIME ZONE 'Asia/Kolkata')::date";

const taskSelect = `
  SELECT t.id, t.title, t.description, t.assigned_to, t.due_date, t.priority, t.status,
         t.lead_id, t.property_id, t.created_by, t.assigned_by,
         t.completed_at, t.created_at, t.updated_at,
         COALESCE(t.status <> 'Completed' AND t.due_date < ${crmLocalDate}, FALSE) AS is_overdue,
         assigned.display_name AS assigned_to_name,
         assigner.display_name AS assigned_by_name,
         creator.display_name AS created_by_name,
         l.customer_id, l.customer_name AS lead_name,
         COALESCE(customer.full_name, l.customer_name) AS customer_name,
         p.name AS property_name
  FROM tasks t
  LEFT JOIN users assigned ON assigned.id = t.assigned_to
  LEFT JOIN users assigner ON assigner.id = t.assigned_by
  LEFT JOIN users creator ON creator.id = t.created_by
  LEFT JOIN leads l ON l.id = t.lead_id
  LEFT JOIN customers customer ON customer.id = l.customer_id
  LEFT JOIN properties p ON p.id = t.property_id
`;

function mapTask(row) {
  return {
    ...row,
    due_date: row.due_date ? String(row.due_date).slice(0, 10) : null,
  };
}

async function validateReferences(client, data) {
  if (data.assigned_to) {
    const employee = await client.query(
      "SELECT id FROM users WHERE id = $1 AND is_active = TRUE AND role = 'employee'",
      [data.assigned_to],
    );
    if (!employee.rowCount) throw new HttpError(400, "Select an active CRM employee.", "INVALID_ASSIGNEE");
  }
  if (data.lead_id) {
    const lead = await client.query("SELECT id FROM leads WHERE id = $1", [data.lead_id]);
    if (!lead.rowCount) throw new HttpError(404, "Lead not found.", "LEAD_NOT_FOUND");
  }
  if (data.property_id) {
    const property = await client.query(
      "SELECT id FROM properties WHERE id = $1 AND archived_at IS NULL AND is_demo = FALSE",
      [data.property_id],
    );
    if (!property.rowCount) throw new HttpError(404, "CRM property not found.", "PROPERTY_NOT_FOUND");
  }
}

function assertTaskUser(user) {
  if (!user || !["admin", "employee"].includes(user.role)) {
    throw new HttpError(403, "CRM employee access is required.", "FORBIDDEN");
  }
}

function assertTaskAccess(task, user) {
  assertTaskUser(user);
  if (user.role !== "admin" && task.assigned_to !== user.id) {
    throw new HttpError(403, "You can only access tasks assigned to you.", "FORBIDDEN");
  }
}

export async function listTasks(
  { q = "", status = "", assigned_to = "", page = 1, limit = 50 } = {},
  { client = pool, user } = {},
) {
  assertTaskUser(user);
  if (user.role !== "admin") {
    if (assigned_to && assigned_to !== user.id) {
      throw new HttpError(403, "You can only view tasks assigned to you.", "FORBIDDEN");
    }
    assigned_to = user.id;
  }
  const conditions = [];
  const values = [];
  const add = (condition, value) => {
    values.push(value);
    conditions.push(condition.replace("?", `$${values.length}`));
  };
  if (q) {
    values.push(`%${q}%`);
    conditions.push(`(t.title ILIKE $${values.length} OR t.description ILIKE $${values.length} OR l.customer_name ILIKE $${values.length} OR p.name ILIKE $${values.length})`);
  }
  if (status === "Overdue") {
    conditions.push(`t.status <> 'Completed' AND t.due_date < ${crmLocalDate}`);
  } else if (status) {
    add("t.status = ?", status);
  }
  if (assigned_to) add("t.assigned_to = ?", assigned_to);
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const summaryResult = await client.query(
    `SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE t.status <> 'Completed')::int AS open_count,
            COUNT(*) FILTER (WHERE t.status = 'To do')::int AS todo_count,
            COUNT(*) FILTER (WHERE t.status = 'Accepted')::int AS accepted_count,
            COUNT(*) FILTER (WHERE t.status = 'In progress')::int AS in_progress_count,
            COUNT(*) FILTER (WHERE t.status = 'Completed')::int AS completed_count,
            COUNT(*) FILTER (
              WHERE t.status <> 'Completed' AND t.due_date >= ${crmLocalDate}
                AND t.due_date < ${crmLocalDate} + 7
            )::int AS due_this_week_count,
            COUNT(*) FILTER (
              WHERE t.status <> 'Completed' AND t.due_date < ${crmLocalDate}
            )::int AS overdue_count
     FROM tasks t
     LEFT JOIN leads l ON l.id = t.lead_id
     LEFT JOIN properties p ON p.id = t.property_id
     ${where}`,
    values,
  );
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 50));
  const pageValues = [...values, safeLimit, (safePage - 1) * safeLimit];
  const result = await client.query(
    `${taskSelect} ${where}
     ORDER BY CASE WHEN t.status = 'Completed' THEN 1 ELSE 0 END,
              CASE t.priority WHEN 'High' THEN 1 WHEN 'Medium' THEN 2 ELSE 3 END,
              t.due_date NULLS LAST, t.created_at DESC, t.id
     LIMIT $${pageValues.length - 1} OFFSET $${pageValues.length}`,
    pageValues,
  );
  const summary = summaryResult.rows[0];
  return {
    tasks: result.rows.map(mapTask),
    total: Number(summary.total),
    page: safePage,
    limit: safeLimit,
    summary: {
      open_count: Number(summary.open_count),
      todo_count: Number(summary.todo_count),
      accepted_count: Number(summary.accepted_count),
      in_progress_count: Number(summary.in_progress_count),
      completed_count: Number(summary.completed_count),
      due_this_week_count: Number(summary.due_this_week_count),
      overdue_count: Number(summary.overdue_count),
    },
  };
}

export async function getTaskEmployeeSummaries(user, { database = pool } = {}) {
  assertTaskUser(user);
  if (user.role !== "admin") {
    throw new HttpError(403, "Administrator access is required.", "FORBIDDEN");
  }
  const result = await database.query(
    `SELECT employee.id AS employee_id, employee.display_name AS employee_name,
            COUNT(task.id)::int AS assigned_count,
            COUNT(task.id) FILTER (WHERE task.status = 'To do')::int AS pending_count,
            COUNT(task.id) FILTER (WHERE task.status = 'Accepted')::int AS accepted_count,
            COUNT(task.id) FILTER (WHERE task.status = 'In progress')::int AS in_progress_count,
            COUNT(task.id) FILTER (WHERE task.status = 'Completed')::int AS completed_count,
            COUNT(task.id) FILTER (
              WHERE task.status <> 'Completed' AND task.due_date < ${crmLocalDate}
            )::int AS overdue_count,
            MAX(task.updated_at) AS latest_task_activity
     FROM users employee
     LEFT JOIN tasks task ON task.assigned_to = employee.id
     WHERE employee.role = 'employee' AND employee.is_active = TRUE
     GROUP BY employee.id, employee.display_name
     ORDER BY employee.display_name`,
  );
  return result.rows;
}

export async function createTask(data, user, { database = pool } = {}) {
  assertTaskUser(user);
  if (user.role !== "admin") {
    throw new HttpError(403, "Only administrators can create or assign tasks.", "FORBIDDEN");
  }
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    await validateReferences(client, data);
    const result = await client.query(
      `INSERT INTO tasks (
         id, title, description, assigned_to, assigned_by, due_date, priority, status,
         lead_id, property_id, created_by, completed_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,CASE WHEN $8 = 'Completed' THEN NOW() ELSE NULL END)
       RETURNING id`,
      [
        randomUUID(), data.title, data.description, data.assigned_to ?? null,
        data.assigned_to ? user.id : null, data.due_date ?? null, data.priority,
        data.status, data.lead_id ?? null, data.property_id ?? null, user.id,
      ],
    );
    const detail = await client.query(`${taskSelect} WHERE t.id = $1`, [result.rows[0].id]);
    await recordActivity({
      activity_key: `task:${result.rows[0].id}:created`,
      employee_id: user.id,
      employee_name: detail.rows[0].created_by_name || "CRM employee",
      action: "Task created",
      module: "tasks",
      record_id: result.rows[0].id,
      customer_name: detail.rows[0].lead_name,
      property_name: detail.rows[0].property_name,
      previous_status: null,
      new_status: detail.rows[0].status,
    }, { database: client });
    await client.query("COMMIT");
    return mapTask(detail.rows[0]);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function updateTask(id, data, user, { database = pool } = {}) {
  assertTaskUser(user);
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const current = await client.query(
      "SELECT id, status, assigned_to FROM tasks WHERE id = $1 FOR UPDATE",
      [id],
    );
    if (!current.rowCount) throw new HttpError(404, "Task not found.", "TASK_NOT_FOUND");
    assertTaskAccess(current.rows[0], user);
    if (user.role !== "admin") {
      if (Object.keys(data).some((field) => field !== "status")) {
        throw new HttpError(403, "Employees can only update their assigned task status.", "FORBIDDEN");
      }
      const validTransitions = {
        "To do": ["Accepted", "In progress", "Completed"],
        Accepted: ["In progress", "Completed"],
        "In progress": ["Completed"],
        Completed: [],
      };
      if (data.status && !validTransitions[current.rows[0].status]?.includes(data.status)) {
        throw new HttpError(409, "That task status transition is not allowed.", "INVALID_TASK_TRANSITION");
      }
    }
    await validateReferences(client, data);

    const columns = {
      title: "title",
      description: "description",
      assigned_to: "assigned_to",
      due_date: "due_date",
      priority: "priority",
      status: "status",
      lead_id: "lead_id",
      property_id: "property_id",
    };
    const values = [id];
    const assignments = [];
    for (const [field, column] of Object.entries(columns)) {
      if (!Object.hasOwn(data, field)) continue;
      values.push(data[field]);
      assignments.push(`${column} = $${values.length}`);
    }
    if (Object.hasOwn(data, "status")) {
      values.push(data.status === "Completed");
      assignments.push(`completed_at = CASE WHEN $${values.length} THEN COALESCE(completed_at, NOW()) ELSE NULL END`);
    }
    if (
      user.role === "admin"
      && Object.hasOwn(data, "assigned_to")
      && data.assigned_to !== current.rows[0].assigned_to
    ) {
      values.push(user.id);
      assignments.push(`assigned_by = $${values.length}`);
    }
    assignments.push("updated_at = NOW()");
    await client.query(`UPDATE tasks SET ${assignments.join(", ")} WHERE id = $1`, values);
    const detail = await client.query(`${taskSelect} WHERE t.id = $1`, [id]);
    if (Object.hasOwn(data, "status") && data.status !== current.rows[0].status) {
      await recordActivity({
        activity_key: `task:${id}:status:${data.status}`,
        employee_id: user.id,
        employee_name: user.display_name,
        action: data.status === "Completed" ? "Task completed" : "Task status updated",
        module: "tasks",
        record_id: id,
        customer_name: detail.rows[0].lead_name,
        property_name: detail.rows[0].property_name,
        previous_status: current.rows[0].status,
        new_status: data.status,
      }, { database: client });
    }
    if (Object.hasOwn(data, "assigned_to") && data.assigned_to !== current.rows[0].assigned_to) {
      await recordActivity({
        activity_key: `task:${id}:assigned:${data.assigned_to || "unassigned"}`,
        employee_id: user.id,
        employee_name: user.display_name,
        action: "Task employee assigned",
        module: "tasks",
        record_id: id,
        customer_name: detail.rows[0].lead_name,
        property_name: detail.rows[0].property_name,
        previous_status: current.rows[0].assigned_to,
        new_status: data.assigned_to,
      }, { database: client });
    }
    await client.query("COMMIT");
    return mapTask(detail.rows[0]);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function listTaskNotes(taskId, user, { database = pool } = {}) {
  assertTaskUser(user);
  const task = await database.query("SELECT id, assigned_to FROM tasks WHERE id = $1", [taskId]);
  if (!task.rowCount) throw new HttpError(404, "Task not found.", "TASK_NOT_FOUND");
  assertTaskAccess(task.rows[0], user);
  const result = await database.query(
    `SELECT id::text, task_id, author_id, author_name, content, created_at
     FROM task_notes WHERE task_id = $1
     ORDER BY created_at, id`,
    [taskId],
  );
  return result.rows;
}

export async function addTaskNote(taskId, content, user, { database = pool } = {}) {
  assertTaskUser(user);
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const task = await client.query(
      "SELECT id, assigned_to FROM tasks WHERE id = $1 FOR UPDATE",
      [taskId],
    );
    if (!task.rowCount) throw new HttpError(404, "Task not found.", "TASK_NOT_FOUND");
    assertTaskAccess(task.rows[0], user);
    const result = await client.query(
      `INSERT INTO task_notes (id, task_id, author_id, author_name, content)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id::text, task_id, author_id, author_name, content, created_at`,
      [randomUUID(), taskId, user.id, user.display_name, content],
    );
    await client.query("UPDATE tasks SET updated_at = NOW() WHERE id = $1", [taskId]);
    await recordActivity({
      activity_key: `task:${taskId}:note:${result.rows[0].id}`,
      employee_id: user.id,
      employee_name: user.display_name,
      action: "Task note added",
      module: "tasks",
      record_id: taskId,
    }, { database: client });
    await client.query("COMMIT");
    return result.rows[0];
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
