import { randomUUID } from "node:crypto";
import { pool } from "../db/pool.js";
import { HttpError } from "../errors.js";
import { recordActivity } from "./activityService.js";

const dealSelect = `
  SELECT d.id, d.lead_id, d.property_id, d.amount, d.stage, d.expected_close_date,
         d.notes, d.created_by, d.assigned_to, d.site_visit_id, d.reservation_id,
         d.follow_up_at, d.internal_notes, d.created_at, d.updated_at,
         d.customer_name, d.customer_phone, d.customer_email,
         d.property_name AS property_name_snapshot, d.property_location AS property_location_snapshot,
         d.property_city AS property_city_snapshot,
         COALESCE(l.customer_name, d.customer_name, 'Unlinked customer') AS lead_name,
         COALESCE(l.phone, d.customer_phone, '') AS lead_phone,
         COALESCE(l.email, d.customer_email) AS lead_email, l.status AS lead_status,
         l.budget AS customer_budget,
         COALESCE(p.name, d.property_name, 'Unlinked property') AS property_name,
         COALESCE(p.city, d.property_city, '') AS property_city,
         COALESCE(p.location, d.property_location) AS property_location,
         p.property_type, p.bhk, p.square_feet, p.images->>0 AS property_image,
         COALESCE(p.price, d.property_price) AS property_price,
         sv.starts_at AS site_visit_at, sv.status AS site_visit_status,
         r.reservation_date AS booking_date, r.status AS booking_status,
         u.display_name AS created_by_name, assigned.display_name AS assigned_to_name
  FROM deals d
  LEFT JOIN leads l ON l.id = d.lead_id
  LEFT JOIN properties p ON p.id = d.property_id
  LEFT JOIN users u ON u.id = d.created_by
  LEFT JOIN users assigned ON assigned.id = d.assigned_to
  LEFT JOIN site_visits sv ON sv.id = d.site_visit_id
  LEFT JOIN property_reservations r ON r.id = d.reservation_id
`;

function mapDeal(row) {
  return {
    ...row,
    title: `${row.lead_name} · ${row.property_name}`,
    stage: row.stage === "Closed Won" ? "Won" : row.stage,
    amount: Number(row.amount),
    property_price: row.property_price === null ? null : Number(row.property_price),
    customer_budget: row.customer_budget === null ? null : Number(row.customer_budget),
    expected_close_date: row.expected_close_date
      ? String(row.expected_close_date).slice(0, 10)
      : null,
  };
}

function normalizeStage(stage) {
  return stage === "Won" ? "Closed Won" : stage;
}

export async function listDeals({
  q = "",
  stage = "",
  assigned_to = "",
  expected_from = "",
  expected_to = "",
  sort_by = "created_at",
  sort_order = "desc",
  page = 1,
  limit = 50,
} = {}, { client = pool } = {}) {
  const conditions = ["d.archived_at IS NULL"];
  const values = [];
  if (q) {
    values.push(`%${q}%`);
    const position = values.length;
    conditions.push(`(
      d.id::text ILIKE $${position}
      OR COALESCE(l.customer_name, d.customer_name, '') ILIKE $${position}
      OR COALESCE(p.name, d.property_name, '') ILIKE $${position}
      OR COALESCE(p.location, d.property_location, '') ILIKE $${position}
      OR COALESCE(p.city, d.property_city, '') ILIKE $${position}
    )`);
  }
  if (stage) {
    if (stage === "Won" || stage === "Closed Won") {
      conditions.push("d.stage IN ('Won', 'Closed Won')");
    } else {
      values.push(stage);
      conditions.push(`d.stage = $${values.length}`);
    }
  }
  if (assigned_to) {
    values.push(assigned_to);
    conditions.push(`d.assigned_to = $${values.length}`);
  }
  if (expected_from) {
    values.push(expected_from);
    conditions.push(`d.expected_close_date >= $${values.length}`);
  }
  if (expected_to) {
    values.push(expected_to);
    conditions.push(`d.expected_close_date <= $${values.length}`);
  }
  const where = `WHERE ${conditions.join(" AND ")}`;
  const summaryResult = await client.query(
    `SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE d.stage = 'Negotiation')::int AS negotiation_count,
            COUNT(*) FILTER (WHERE d.stage = 'Booked')::int AS booked_count,
            COUNT(*) FILTER (WHERE d.stage IN ('Closed Won','Won'))::int AS closed_won_count,
            COUNT(*) FILTER (WHERE d.stage = 'Lost')::int AS lost_count,
            COUNT(*) FILTER (WHERE d.stage NOT IN ('Closed Won', 'Won', 'Lost'))::int AS open_count,
            COALESCE(SUM(d.amount) FILTER (WHERE d.stage = 'Negotiation'), 0) AS pipeline_value,
            COALESCE(SUM(d.amount) FILTER (WHERE d.stage IN ('Closed Won','Won')), 0) AS closed_won_value,
            COALESCE(AVG(d.amount), 0) AS average_amount,
            COALESCE(SUM(d.amount) FILTER (WHERE d.stage NOT IN ('Closed Won', 'Won', 'Lost')), 0) AS active_pipeline_value,
            COALESCE(SUM(d.amount) FILTER (
              WHERE d.stage NOT IN ('Closed Won', 'Won', 'Lost') AND d.expected_close_date IS NOT NULL
            ), 0) AS expected_revenue,
            COUNT(*) FILTER (WHERE d.stage = 'New')::int AS new_count,
            COUNT(*) FILTER (WHERE d.stage = 'Qualified')::int AS qualified_count,
            COUNT(*) FILTER (WHERE d.stage = 'Site Visit')::int AS site_visit_count,
            COUNT(*) FILTER (WHERE d.stage = 'Proposal')::int AS proposal_count,
            COUNT(*) FILTER (WHERE d.stage = 'Negotiation')::int AS negotiation_stage_count,
            COUNT(*) FILTER (WHERE d.stage = 'Booked')::int AS booked_stage_count,
            COUNT(*) FILTER (WHERE d.stage IN ('Closed Won','Won'))::int AS won_count,
            COUNT(*) FILTER (WHERE d.stage = 'Lost')::int AS lost_stage_count,
            COALESCE(SUM(d.amount) FILTER (WHERE d.stage IN ('New','Qualified')), 0) AS new_value,
            COALESCE(SUM(d.amount) FILTER (WHERE d.stage = 'Site Visit'), 0) AS site_visit_value,
            COALESCE(SUM(d.amount) FILTER (WHERE d.stage IN ('Proposal','Booked')), 0) AS proposal_value,
            COALESCE(SUM(d.amount) FILTER (WHERE d.stage = 'Negotiation'), 0) AS negotiation_value,
            COALESCE(SUM(d.amount) FILTER (WHERE d.stage IN ('Closed Won','Won')), 0) AS won_value,
            COALESCE(SUM(d.amount) FILTER (WHERE d.stage = 'Lost'), 0) AS lost_value
     FROM deals d
     LEFT JOIN leads l ON l.id = d.lead_id
     LEFT JOIN properties p ON p.id = d.property_id
     ${where}`,
    values,
  );
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 50));
  const pageValues = [...values, safeLimit, (safePage - 1) * safeLimit];
  const sortColumn = sort_by === "amount" ? "d.amount" : "d.created_at";
  const sortDirection = sort_order === "asc" ? "ASC" : "DESC";
  const result = await client.query(
    `${dealSelect} ${where}
     ORDER BY ${sortColumn} ${sortDirection}, d.id
     LIMIT $${pageValues.length - 1} OFFSET $${pageValues.length}`,
    pageValues,
  );
  const summary = summaryResult.rows[0];
  const count = (value) => Number(value || 0);
  const amount = (value) => Number(value || 0);
  return {
    deals: result.rows.map(mapDeal),
    total: Number(summary.total),
    page: safePage,
    limit: safeLimit,
    summary: {
      negotiation_count: count(summary.negotiation_count),
      booked_count: count(summary.booked_count),
      closed_won_count: count(summary.closed_won_count),
      lost_count: count(summary.lost_count),
      open_count: count(summary.open_count),
      pipeline_value: amount(summary.active_pipeline_value ?? summary.pipeline_value),
      closed_won_value: amount(summary.closed_won_value),
      average_amount: amount(summary.average_amount),
      expected_revenue: amount(summary.expected_revenue),
      stage_counts: {
        New: count(summary.new_count),
        Qualified: count(summary.qualified_count),
        "Site Visit": count(summary.site_visit_count),
        Proposal: count(summary.proposal_count),
        Negotiation: count(summary.negotiation_stage_count ?? summary.negotiation_count),
        Booked: count(summary.booked_stage_count ?? summary.booked_count),
        Won: count(summary.won_count ?? summary.closed_won_count),
        Lost: count(summary.lost_stage_count ?? summary.lost_count),
      },
      stage_values: {
        New: amount(summary.new_value),
        "Site Visit": amount(summary.site_visit_value),
        Proposal: amount(summary.proposal_value),
        Negotiation: amount(summary.negotiation_value ?? summary.pipeline_value),
        Won: amount(summary.won_value ?? summary.closed_won_value),
        Lost: amount(summary.lost_value),
      },
    },
  };
}

export async function createDeal(data, userId, { database = pool } = {}) {
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    if (data.lead_id) {
      const leadResult = await client.query("SELECT id, status FROM leads WHERE id = $1 FOR UPDATE", [data.lead_id]);
      if (!leadResult.rowCount) throw new HttpError(404, "Lead not found.", "LEAD_NOT_FOUND");
      if (["Lost", "Closed Won", "Converted"].includes(leadResult.rows[0].status)) {
        throw new HttpError(409, "A deal cannot be created for a closed lead.", "LEAD_ALREADY_CLOSED");
      }
    } else if (!data.customer_name) {
      throw new HttpError(400, "Provide a CRM lead or new customer details.", "DEAL_CUSTOMER_REQUIRED");
    }
    if (!data.property_id && !data.property_name) {
      throw new HttpError(400, "Provide a CRM property or new property details.", "DEAL_PROPERTY_REQUIRED");
    }
    if (data.assigned_to) {
      const assignee = await client.query(
        "SELECT id FROM users WHERE id = $1 AND is_active = TRUE",
        [data.assigned_to],
      );
      if (!assignee.rowCount) throw new HttpError(400, "Select an active CRM employee.", "INVALID_ASSIGNEE");
    }
    if (data.lead_id && data.property_id) {
      const existingDeal = await client.query(
        `SELECT id FROM deals
         WHERE lead_id = $1 AND property_id = $2 AND archived_at IS NULL
           AND stage IN ('Negotiation', 'Booked')
         LIMIT 1`,
        [data.lead_id, data.property_id],
      );
      if (existingDeal.rowCount && existingDeal.rows?.[0]) {
        throw new HttpError(409, "A deal already exists for this lead and property.", "DEAL_ALREADY_EXISTS");
      }
    }
    if (data.property_id) {
      const propertyResult = await client.query(
        "SELECT id FROM properties WHERE id = $1 AND archived_at IS NULL AND is_demo = FALSE FOR UPDATE",
        [data.property_id],
      );
      if (!propertyResult.rowCount) {
        throw new HttpError(404, "CRM property not found.", "PROPERTY_NOT_FOUND");
      }
    }

    const insertResult = await client.query(
      `INSERT INTO deals (
         id, lead_id, property_id, amount, stage, expected_close_date, notes, created_by, assigned_to,
         customer_name, customer_phone, customer_email, property_name, property_location, property_city, property_price
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
       RETURNING id, lead_id, stage`,
      [
        randomUUID(), data.lead_id ?? null, data.property_id ?? null, data.amount, normalizeStage(data.stage),
        data.expected_close_date ?? null, data.notes, userId, data.assigned_to ?? null,
        data.lead_id ? null : data.customer_name,
        data.lead_id ? null : data.customer_phone,
        data.lead_id ? null : data.customer_email ?? null,
        data.property_id ? null : data.property_name,
        data.property_id ? null : data.property_location,
        data.property_id ? null : data.property_city,
        data.property_id ? null : data.property_price ?? null,
      ],
    );
    if (data.lead_id) {
      await client.query(
        "UPDATE leads SET status = $2, updated_at = NOW() WHERE id = $1",
        [data.lead_id, normalizeStage(data.stage)],
      );
    }
    const detail = await client.query(`${dealSelect} WHERE d.id = $1`, [insertResult.rows[0].id]);
    await recordActivity({
      activity_key: `deal:${insertResult.rows[0].id}:created`,
      employee_id: userId,
      employee_name: detail.rows[0].created_by_name || "CRM employee",
      action: "Deal created",
      module: "deals",
      record_id: insertResult.rows[0].id,
      customer_name: detail.rows[0].lead_name,
      property_name: detail.rows[0].property_name,
      previous_status: null,
      new_status: data.stage,
    }, { database: client });
    await client.query("COMMIT");
    return mapDeal(detail.rows[0]);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function updateDeal(id, data, { database = pool, userId = null } = {}) {
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const currentResult = await client.query(
      "SELECT lead_id, property_id FROM deals WHERE id = $1 AND archived_at IS NULL FOR UPDATE",
      [id],
    );
    if (!currentResult.rowCount) throw new HttpError(404, "Deal not found.", "DEAL_NOT_FOUND");
    const current = currentResult.rows[0];
    if (current.lead_id && ["customer_name", "customer_phone", "customer_email"].some((field) => Object.hasOwn(data, field))) {
      throw new HttpError(400, "Edit customer details on the linked CRM lead.", "LINKED_CUSTOMER_READ_ONLY");
    }
    if (current.property_id && ["property_name", "property_location", "property_city", "property_price"].some((field) => Object.hasOwn(data, field))) {
      throw new HttpError(400, "Edit property details on the linked CRM property.", "LINKED_PROPERTY_READ_ONLY");
    }
    if (Object.hasOwn(data, "assigned_to") && data.assigned_to) {
      const assignee = await client.query(
        "SELECT id FROM users WHERE id = $1 AND is_active = TRUE",
        [data.assigned_to],
      );
      if (!assignee.rowCount) throw new HttpError(400, "Select an active CRM employee.", "INVALID_ASSIGNEE");
    }

    const columns = {
      amount: "amount",
      stage: "stage",
      expected_close_date: "expected_close_date",
      notes: "notes",
      assigned_to: "assigned_to",
      follow_up_at: "follow_up_at",
      internal_notes: "internal_notes",
      customer_name: "customer_name",
      customer_phone: "customer_phone",
      customer_email: "customer_email",
      property_name: "property_name",
      property_location: "property_location",
      property_city: "property_city",
      property_price: "property_price",
    };
    const values = [id];
    const assignments = [];
    for (const [field, column] of Object.entries(columns)) {
      if (!Object.hasOwn(data, field)) continue;
      values.push(field === "stage" ? normalizeStage(data[field]) : data[field]);
      assignments.push(`${column} = $${values.length}`);
    }
    assignments.push("updated_at = NOW()");
    await client.query(
      `UPDATE deals SET ${assignments.join(", ")} WHERE id = $1`,
      values,
    );

    if (Object.hasOwn(data, "stage") && current.lead_id) {
      await client.query(
        "UPDATE leads SET status = $2, updated_at = NOW() WHERE id = $1",
        [current.lead_id, normalizeStage(data.stage)],
      );
    }
    const detail = await client.query(`${dealSelect} WHERE d.id = $1`, [id]);
    const activityEmployee = userId
      ? await client.query("SELECT display_name FROM users WHERE id = $1", [userId])
      : null;
    if (Object.hasOwn(data, "stage")) {
      await recordActivity({
        activity_key: `deal:${id}:stage:${randomUUID()}`,
        employee_id: userId || detail.rows[0].created_by,
        employee_name: activityEmployee?.rows[0]?.display_name || detail.rows[0].created_by_name || "CRM employee",
        action: "Deal stage updated",
        module: "deals",
        record_id: id,
        customer_name: detail.rows[0].lead_name,
        property_name: detail.rows[0].property_name,
        previous_status: null,
        new_status: data.stage,
      }, { database: client });
    } else {
      await recordActivity({
        activity_key: `deal:${id}:updated:${randomUUID()}`,
        employee_id: userId || detail.rows[0].created_by,
        employee_name: activityEmployee?.rows[0]?.display_name || detail.rows[0].created_by_name || "CRM employee",
        action: "Deal updated",
        module: "deals",
        record_id: id,
        customer_name: detail.rows[0].lead_name,
        property_name: detail.rows[0].property_name,
        previous_status: null,
        new_status: detail.rows[0].stage,
      }, { database: client });
    }
    await client.query("COMMIT");
    return mapDeal(detail.rows[0]);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function archiveDeal(id, userId, { database = pool } = {}) {
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const detail = await client.query(`${dealSelect} WHERE d.id = $1 AND d.archived_at IS NULL FOR UPDATE OF d`, [id]);
    if (!detail.rowCount) throw new HttpError(404, "Deal not found.", "DEAL_NOT_FOUND");
    await client.query(
      "UPDATE deals SET archived_at = NOW(), updated_at = NOW() WHERE id = $1 AND archived_at IS NULL",
      [id],
    );
    const employee = await client.query("SELECT display_name FROM users WHERE id = $1", [userId]);
    await recordActivity({
      activity_key: `deal:${id}:archived`,
      employee_id: userId,
      employee_name: employee.rows[0]?.display_name || "CRM employee",
      action: "Deal archived",
      module: "deals",
      record_id: id,
      customer_name: detail.rows[0].lead_name,
      property_name: detail.rows[0].property_name,
      previous_status: detail.rows[0].stage,
      new_status: "Archived",
    }, { database: client });
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function listDealActivity(id, { client = pool } = {}) {
  const deal = await client.query("SELECT id FROM deals WHERE id = $1 AND archived_at IS NULL", [id]);
  if (!deal.rowCount) throw new HttpError(404, "Deal not found.", "DEAL_NOT_FOUND");
  const result = await client.query(
    `SELECT id::text, employee_id, employee_name, action, previous_status, new_status, created_at
     FROM crm_activity WHERE module = 'deals' AND record_id = $1
     ORDER BY created_at DESC, id DESC`,
    [id],
  );
  return result.rows;
}
