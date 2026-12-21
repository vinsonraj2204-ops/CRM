import { pool } from "../db/pool.js";

export async function recordActivity(data, { database = pool } = {}) {
  await database.query(
    `INSERT INTO crm_activity (
       activity_key, employee_id, employee_name, action, module, record_id,
       customer_name, property_name, previous_status, new_status
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     ON CONFLICT (activity_key) DO NOTHING`,
    [
      data.activity_key,
      data.employee_id || null,
      data.employee_name,
      data.action,
      data.module,
      data.record_id,
      data.customer_name || null,
      data.property_name || null,
      data.previous_status || null,
      data.new_status || null,
    ],
  );
}

export async function listActivity({ page = 1, limit = 100 } = {}) {
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 100));
  const result = await pool.query(
    `SELECT id::text, employee_id, employee_name, action, module, record_id,
            customer_name, property_name, previous_status, new_status, created_at
     FROM crm_activity
     ORDER BY created_at DESC, id DESC
     LIMIT $1 OFFSET $2`,
    [safeLimit, (safePage - 1) * safeLimit],
  );
  const count = await pool.query("SELECT COUNT(*)::int AS total FROM crm_activity");
  return {
    activities: result.rows,
    total: count.rows[0].total,
    page: safePage,
    limit: safeLimit,
  };
}
