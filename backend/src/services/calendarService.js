import { randomUUID } from "node:crypto";
import { pool } from "../db/pool.js";
import { HttpError } from "../errors.js";

async function validateReferences(client, data) {
  if (data.assigned_to) {
    const assigned = await client.query(
      "SELECT id FROM users WHERE id = $1 AND is_active = TRUE",
      [data.assigned_to],
    );
    if (!assigned.rowCount) throw new HttpError(400, "Select an active CRM employee.", "INVALID_ASSIGNEE");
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

function mapCalendarEvent(row) {
  return {
    ...row,
    source_type: "calendar_event",
    starts_at: new Date(row.starts_at).toISOString(),
    ends_at: new Date(row.ends_at).toISOString(),
  };
}

function mapSiteVisit(row) {
  return {
    id: row.id,
    source_type: "site_visit",
    title: `${row.customer_name} · ${row.property_name}`,
    description: row.notes,
    event_type: "Site Visit",
    starts_at: new Date(row.starts_at).toISOString(),
    ends_at: new Date(new Date(row.starts_at).getTime() + 60 * 60 * 1000).toISOString(),
    timezone: row.timezone || "Asia/Kolkata",
    assigned_to: row.assigned_to,
    assigned_to_name: row.assigned_to_name,
    lead_id: row.lead_id,
    lead_name: row.customer_name,
    property_id: row.property_id,
    property_name: row.property_name,
    property_location: row.property_location,
    status: row.status,
  };
}

function mapReservation(row) {
  const startsAt = new Date(`${String(row.reservation_date).slice(0, 10)}T00:00:00+05:30`);
  return {
    id: row.id,
    source_type: "reservation",
    title: `${row.customer_name} · ${row.property_name}`,
    description: `Property reservation · ${row.status}`,
    event_type: "Reservation",
    starts_at: startsAt.toISOString(),
    ends_at: new Date(startsAt.getTime() + 60 * 60 * 1000).toISOString(),
    timezone: "Asia/Kolkata",
    assigned_to: row.assigned_to,
    assigned_to_name: row.assigned_to_name,
    lead_id: row.lead_id,
    lead_name: row.customer_name,
    property_id: row.property_id,
    property_name: row.property_name,
    property_location: row.property_location,
    status: row.status,
  };
}

export async function listCalendarEvents({ from, to }, { client = pool } = {}) {
  const [eventsResult, visitsResult, reservationsResult] = await Promise.all([
    client.query(
      `SELECT e.id, e.title, e.description, e.event_type, e.starts_at, e.ends_at, e.timezone,
              e.assigned_to, e.lead_id, e.property_id, e.created_by, e.created_at, e.updated_at,
              assigned.display_name AS assigned_to_name, l.customer_name AS lead_name,
              p.name AS property_name, p.location AS property_location
       FROM calendar_events e
       LEFT JOIN users assigned ON assigned.id = e.assigned_to
       LEFT JOIN leads l ON l.id = e.lead_id
       LEFT JOIN properties p ON p.id = e.property_id
       WHERE e.starts_at >= $1::timestamptz AND e.starts_at < $2::timestamptz
       ORDER BY e.starts_at, e.id`,
      [from, to],
    ),
    client.query(
      `SELECT v.id, v.lead_id, v.property_id, v.property_source, v.source_property_id,
              v.property_snapshot, v.starts_at, v.timezone, v.status, v.notes,
              v.assigned_to, assigned.display_name AS assigned_to_name,
              l.customer_name,
              COALESCE(p.name, v.property_snapshot->>'property_name') AS property_name,
              COALESCE(p.location, v.property_snapshot->>'location') AS property_location
       FROM site_visits v
       JOIN leads l ON l.id = v.lead_id
       LEFT JOIN properties p ON p.id = v.property_id
       LEFT JOIN users assigned ON assigned.id = v.assigned_to
       WHERE v.starts_at >= $1::timestamptz AND v.starts_at < $2::timestamptz
         AND v.status <> 'Cancelled'
       ORDER BY v.starts_at, v.id`,
      [from, to],
    ),
    client.query(
      `SELECT r.id, r.lead_id, r.property_id, r.reservation_date::text AS reservation_date, r.status, r.assigned_to,
              r.customer_name, p.name AS property_name, p.location AS property_location,
              assigned.display_name AS assigned_to_name
       FROM property_reservations r
       JOIN properties p ON p.id = r.property_id
       LEFT JOIN users assigned ON assigned.id = r.assigned_to
       WHERE r.reservation_date >= ($1::timestamptz AT TIME ZONE 'Asia/Kolkata')::date
         AND r.reservation_date < ($2::timestamptz AT TIME ZONE 'Asia/Kolkata')::date
         AND r.expires_on >= CURRENT_DATE
         AND r.status IN ('Pending', 'Reserved', 'Payment Pending', 'Confirmed')
       ORDER BY r.reservation_date, r.id`,
      [from, to],
    ),
  ]);
  return [...eventsResult.rows.map(mapCalendarEvent), ...visitsResult.rows.map(mapSiteVisit), ...reservationsResult.rows.map(mapReservation)]
    .sort((left, right) => left.starts_at.localeCompare(right.starts_at));
}

export async function createCalendarEvent(data, userId, { database = pool } = {}) {
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    await validateReferences(client, data);
    const result = await client.query(
      `INSERT INTO calendar_events (
         id, title, description, event_type, starts_at, ends_at, timezone,
         assigned_to, lead_id, property_id, created_by
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       RETURNING id`,
      [
        randomUUID(), data.title, data.description, data.event_type, data.starts_at,
        data.ends_at, data.timezone, data.assigned_to ?? null, data.lead_id ?? null,
        data.property_id ?? null, userId,
      ],
    );
    const detail = await client.query(
      `SELECT e.id, e.title, e.description, e.event_type, e.starts_at, e.ends_at, e.timezone,
              e.assigned_to, e.lead_id, e.property_id, e.created_by, e.created_at, e.updated_at,
              assigned.display_name AS assigned_to_name, l.customer_name AS lead_name,
              p.name AS property_name
       FROM calendar_events e
       LEFT JOIN users assigned ON assigned.id = e.assigned_to
       LEFT JOIN leads l ON l.id = e.lead_id
       LEFT JOIN properties p ON p.id = e.property_id
       WHERE e.id = $1`,
      [result.rows[0].id],
    );
    await client.query("COMMIT");
    return mapCalendarEvent(detail.rows[0]);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function updateCalendarEvent(id, data, { database = pool } = {}) {
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const current = await client.query("SELECT id, starts_at, ends_at FROM calendar_events WHERE id = $1 FOR UPDATE", [id]);
    if (!current.rowCount) throw new HttpError(404, "Calendar event not found.", "CALENDAR_EVENT_NOT_FOUND");
    const startsAt = data.starts_at ?? current.rows[0].starts_at;
    const endsAt = data.ends_at ?? current.rows[0].ends_at;
    if (new Date(endsAt) <= new Date(startsAt)) {
      throw new HttpError(400, "Event end must be after its start.", "INVALID_EVENT_TIME");
    }
    await validateReferences(client, data);

    const columns = {
      title: "title",
      description: "description",
      event_type: "event_type",
      starts_at: "starts_at",
      ends_at: "ends_at",
      timezone: "timezone",
      assigned_to: "assigned_to",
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
    assignments.push("updated_at = NOW()");
    await client.query(`UPDATE calendar_events SET ${assignments.join(", ")} WHERE id = $1`, values);
    const detail = await client.query(
      `SELECT e.id, e.title, e.description, e.event_type, e.starts_at, e.ends_at, e.timezone,
              e.assigned_to, e.lead_id, e.property_id, e.created_by, e.created_at, e.updated_at,
              assigned.display_name AS assigned_to_name, l.customer_name AS lead_name,
              p.name AS property_name
       FROM calendar_events e
       LEFT JOIN users assigned ON assigned.id = e.assigned_to
       LEFT JOIN leads l ON l.id = e.lead_id
       LEFT JOIN properties p ON p.id = e.property_id
       WHERE e.id = $1`,
      [id],
    );
    await client.query("COMMIT");
    return mapCalendarEvent(detail.rows[0]);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
