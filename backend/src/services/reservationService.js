import { randomUUID } from "node:crypto";
import { pool } from "../db/pool.js";
import { HttpError } from "../errors.js";
import { recordActivity } from "./activityService.js";
import { dispatchTelegramBookingConfirmation } from "./telegramBookingService.js";

const activeStatuses = ["Pending", "Reserved", "Payment Pending", "Confirmed"];
const reservationSelect = `
  SELECT r.id, r.lead_id, r.property_id, r.deal_id, r.customer_name, r.customer_phone,
         r.customer_email, r.reservation_date::text AS reservation_date, r.amount, r.payment_status,
         r.expires_on::text AS expires_on,
         r.assigned_to, r.status, r.created_by, r.created_at, r.updated_at,
         l.status AS lead_status, p.name AS property_name, p.location AS property_location,
         p.city AS property_city, p.images->>0 AS property_image,
         d.amount AS deal_amount, assigned.display_name AS assigned_to_name,
         telegram_notification.status AS telegram_notification_status,
         telegram_notification.error_code AS telegram_notification_error_code,
         COALESCE(history.entries, '[]'::json) AS history
  FROM property_reservations r
  JOIN leads l ON l.id = r.lead_id
  JOIN properties p ON p.id = r.property_id
  LEFT JOIN deals d ON d.id = r.deal_id
  LEFT JOIN users assigned ON assigned.id = r.assigned_to
  LEFT JOIN telegram_booking_notifications telegram_notification ON telegram_notification.reservation_id = r.id
  LEFT JOIN LATERAL (
    SELECT json_agg(jsonb_build_object(
      'id', h.id, 'event_type', h.event_type, 'details', h.details,
      'changed_by_name', actor.display_name, 'created_at', h.created_at
    ) ORDER BY h.created_at, h.id) AS entries
    FROM property_reservation_history h
    LEFT JOIN users actor ON actor.id = h.changed_by
    WHERE h.reservation_id = r.id
  ) history ON TRUE
`;

function mapReservation(row) {
  return {
    ...row,
    amount: Number(row.amount),
    deal_amount: row.deal_amount === null ? null : Number(row.deal_amount),
    reservation_date: String(row.reservation_date).slice(0, 10),
    expires_on: String(row.expires_on).slice(0, 10),
  };
}

async function expireStaleReservations(client) {
  await client.query(
    `SELECT p.id FROM properties p
     WHERE EXISTS (
       SELECT 1 FROM property_reservations
       WHERE property_id = p.id AND status = ANY($1::text[]) AND expires_on < CURRENT_DATE
     )
     ORDER BY p.id FOR UPDATE`,
    [activeStatuses],
  );
  const expired = await client.query(
    `UPDATE property_reservations
     SET status = 'Expired', updated_at = NOW()
     WHERE status = ANY($1::text[]) AND expires_on < CURRENT_DATE
     RETURNING id, property_id`,
    [activeStatuses],
  );
  for (const reservation of expired.rows) {
    await client.query(
      `INSERT INTO property_reservation_history (reservation_id, event_type, details)
       VALUES ($1, 'expired', '{"reason":"Reservation expiry date passed"}'::jsonb)`,
      [reservation.id],
    );
    await client.query(
      `UPDATE properties SET availability = 'Available', updated_at = NOW()
       WHERE id = $1 AND availability = 'Reserved'
         AND NOT EXISTS (
           SELECT 1 FROM property_reservations
           WHERE property_id = $1 AND status = ANY($2::text[])
         )`,
      [reservation.property_id, activeStatuses],
    );
  }
}

async function validateAssignee(client, id) {
  if (!id) return;
  const result = await client.query(
    "SELECT id FROM users WHERE id = $1 AND is_active = TRUE",
    [id],
  );
  if (!result.rowCount) throw new HttpError(400, "Select an active CRM employee.", "INVALID_ASSIGNEE");
}

async function validateDeal(client, dealId, leadId, propertyId) {
  if (!dealId) return;
  const result = await client.query(
    "SELECT id, stage FROM deals WHERE id = $1 AND lead_id = $2 AND property_id = $3",
    [dealId, leadId, propertyId],
  );
  if (!result.rowCount) {
    throw new HttpError(400, "The selected deal must belong to this lead and property.", "DEAL_LINK_MISMATCH");
  }
  if (result.rows[0].stage === "Lost") {
    throw new HttpError(409, "A lost deal cannot be reserved.", "DEAL_ALREADY_LOST");
  }
}

async function getDetail(client, id) {
  const result = await client.query(`${reservationSelect} WHERE r.id = $1`, [id]);
  return result.rowCount ? mapReservation(result.rows[0]) : null;
}

export async function listReservations({ q = "", status = "", page = 1, limit = 50 } = {}, { database = pool } = {}) {
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    await expireStaleReservations(client);
    const conditions = [];
    const values = [];
    if (q) {
      values.push(`%${q}%`);
      conditions.push(`(r.customer_name ILIKE $${values.length} OR r.customer_phone ILIKE $${values.length} OR p.name ILIKE $${values.length} OR p.city ILIKE $${values.length})`);
    }
    if (status) {
      if (status === "Active") {
        values.push(activeStatuses);
        conditions.push(`r.status = ANY($${values.length}::text[])`);
      } else {
        values.push(status);
        conditions.push(`r.status = $${values.length}`);
      }
    }
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const summaryResult = await client.query(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE r.status = ANY($${values.length + 1}::text[]))::int AS active_count,
              COUNT(*) FILTER (WHERE r.status = 'Confirmed')::int AS confirmed_count,
              COALESCE(SUM(r.amount) FILTER (WHERE r.status = 'Confirmed'), 0) AS confirmed_amount
       FROM property_reservations r JOIN properties p ON p.id = r.property_id
       ${where}`,
      [...values, activeStatuses],
    );
    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 50));
    const pageValues = [...values, safeLimit, (safePage - 1) * safeLimit];
    const result = await client.query(
      `${reservationSelect} ${where}
       ORDER BY r.reservation_date DESC, r.created_at DESC, r.id
       LIMIT $${pageValues.length - 1} OFFSET $${pageValues.length}`,
      pageValues,
    );
    await client.query("COMMIT");
    const summary = summaryResult.rows[0];
    return {
      reservations: result.rows.map(mapReservation),
      total: Number(summary.total),
      page: safePage,
      limit: safeLimit,
      summary: {
        active_count: Number(summary.active_count),
        confirmed_count: Number(summary.confirmed_count),
        confirmed_amount: Number(summary.confirmed_amount),
      },
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function createReservation(data, userId, { database = pool } = {}) {
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    await expireStaleReservations(client);
    const propertyResult = await client.query(
      `SELECT id, availability, name FROM properties
       WHERE id = $1 AND archived_at IS NULL AND is_demo = FALSE FOR UPDATE`,
      [data.property_id],
    );
    if (!propertyResult.rowCount) throw new HttpError(404, "CRM property not found.", "PROPERTY_NOT_FOUND");
    if (propertyResult.rows[0].availability !== "Available") {
      throw new HttpError(409, "This property is not available for reservation.", "PROPERTY_UNAVAILABLE");
    }
    const leadResult = await client.query(
      `SELECT id, customer_name, phone, email, status FROM leads
       WHERE id = $1 FOR UPDATE`,
      [data.lead_id],
    );
    if (!leadResult.rowCount) throw new HttpError(404, "Lead not found.", "LEAD_NOT_FOUND");
    if (leadResult.rows[0].status === "Lost") {
      throw new HttpError(409, "A reservation cannot be created for a lost lead.", "LEAD_ALREADY_CLOSED");
    }
    await validateDeal(client, data.deal_id, data.lead_id, data.property_id);
    await validateAssignee(client, data.assigned_to);
    const dates = await client.query(
      `SELECT COALESCE($1::date, CURRENT_DATE)::text AS reservation_date,
              COALESCE($2::date, CURRENT_DATE + 7)::text AS expires_on`,
      [data.reservation_date ?? null, data.expires_on ?? null],
    );
    if (String(dates.rows[0].expires_on).slice(0, 10) < String(dates.rows[0].reservation_date).slice(0, 10)) {
      throw new HttpError(400, "The expiry date cannot be before the reservation date.", "INVALID_RESERVATION_DATES");
    }
    let linkedDealId = data.deal_id || null;
    if (linkedDealId) {
      await validateDeal(client, linkedDealId, data.lead_id, data.property_id);
    } else {
      const existingDeal = await client.query(
        `SELECT id FROM deals
         WHERE lead_id = $1 AND property_id = $2
           AND stage IN ('New','Qualified','Site Visit','Negotiation','Booked')
         ORDER BY created_at DESC LIMIT 1`,
        [data.lead_id, data.property_id],
      );
      if (existingDeal.rowCount && existingDeal.rows?.[0]) {
        linkedDealId = existingDeal.rows[0].id;
        await client.query(
          `UPDATE deals SET stage = $2, amount = $3, assigned_to = COALESCE($4, assigned_to),
                           updated_at = NOW() WHERE id = $1`,
          [linkedDealId, data.status === "Confirmed" ? "Booked" : "Negotiation", data.amount, data.assigned_to || null],
        );
      } else {
        const createdDeal = await client.query(
          `INSERT INTO deals (
             id, lead_id, property_id, amount, stage, notes, created_by, assigned_to
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
           RETURNING id`,
          [
            randomUUID(), data.lead_id, data.property_id, data.amount,
            data.status === "Confirmed" ? "Booked" : "Negotiation",
            "Automatically linked to property reservation.", userId, data.assigned_to || null,
          ],
        );
        linkedDealId = createdDeal.rows?.[0]?.id || null;
      }
    }
    const result = await client.query(
      `INSERT INTO property_reservations (
         id, lead_id, property_id, deal_id, customer_name, customer_phone, customer_email,
         reservation_date, amount, payment_status, expires_on, assigned_to, status, created_by
       ) VALUES (
         $1,$2,$3,$4,$5,$6,$7,COALESCE($8::date, CURRENT_DATE),$9,$10,
         COALESCE($11::date, CURRENT_DATE + 7),$12,$13,$14
       ) RETURNING id`,
      [
        randomUUID(), data.lead_id, data.property_id, linkedDealId,
        leadResult.rows[0].customer_name, leadResult.rows[0].phone, leadResult.rows[0].email,
        data.reservation_date ?? null, data.amount, data.payment_status, data.expires_on ?? null,
        data.assigned_to ?? null, data.status, userId,
      ],
    );
    if (linkedDealId) {
      await client.query(
        `UPDATE deals
         SET reservation_id = COALESCE(reservation_id, $2),
             stage = CASE WHEN $3 = 'Confirmed' THEN 'Booked' ELSE stage END,
             amount = COALESCE(NULLIF(amount,0), $4),
             updated_at = NOW()
         WHERE id = $1`,
        [linkedDealId, result.rows[0].id, data.status, data.amount],
      );
    }
    await client.query(
      "UPDATE properties SET availability = 'Reserved', updated_at = NOW() WHERE id = $1",
      [data.property_id],
    );
    if (data.status === "Confirmed") {
      await client.query("UPDATE leads SET status = 'Booked', updated_at = NOW() WHERE id = $1", [data.lead_id]);
      if (data.deal_id) await client.query("UPDATE deals SET stage = 'Booked', updated_at = NOW() WHERE id = $1", [data.deal_id]);
    }
    await client.query(
      `INSERT INTO property_reservation_history (reservation_id, event_type, details, changed_by)
       VALUES ($1, 'created', $2::jsonb, $3)`,
      [result.rows[0].id, JSON.stringify({ status: data.status, amount: data.amount }), userId],
    );
    await client.query(
      `INSERT INTO notifications (kind, title, body, lead_id, reservation_id)
       VALUES ('property_reservation', $1, $2, $3, $4)`,
      [
        `Property reservation: ${leadResult.rows[0].customer_name}`,
        `${propertyResult.rows[0].name} · Reservation amount ₹${data.amount}`,
        data.lead_id,
        result.rows[0].id,
      ],
    );
    const detail = await getDetail(client, result.rows[0].id);
    await recordActivity({
      activity_key: `reservation:${result.rows[0].id}:created`,
      employee_id: data.assigned_to || userId,
      employee_name: detail.assigned_to_name || "CRM employee",
      action: "Property reservation created",
      module: "reservations",
      record_id: result.rows[0].id,
      customer_name: detail.customer_name,
      property_name: detail.property_name,
      previous_status: null,
      new_status: detail.status,
    }, { database: client });
    await client.query("COMMIT");
    return detail;
  } catch (error) {
    await client.query("ROLLBACK");
    if (error.code === "23505") {
      throw new HttpError(409, "This property already has an active reservation.", "PROPERTY_ALREADY_RESERVED");
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function updateReservation(
  id,
  data,
  actorId,
  { database = pool, dispatchBookingConfirmation = dispatchTelegramBookingConfirmation } = {},
) {
  const client = await database.connect();
  let notifyTelegram = false;
  let committed = false;
  let released = false;
  try {
    await client.query("BEGIN");
    await expireStaleReservations(client);
    const referenceResult = await client.query(
      "SELECT property_id FROM property_reservations WHERE id = $1",
      [id],
    );
    if (!referenceResult.rowCount) throw new HttpError(404, "Reservation not found.", "RESERVATION_NOT_FOUND");
    await client.query("SELECT id FROM properties WHERE id = $1 FOR UPDATE", [referenceResult.rows[0].property_id]);
    const currentResult = await client.query(
      `SELECT id, lead_id, property_id, deal_id, customer_name, customer_phone, customer_email,
              reservation_date::text AS reservation_date, amount, payment_status,
              expires_on::text AS expires_on, assigned_to, status, created_by, created_at, updated_at
       FROM property_reservations WHERE id = $1 FOR UPDATE`,
      [id],
    );
    const current = currentResult.rows[0];
    const transitions = {
      Pending: ["Reserved", "Payment Pending", "Confirmed", "Cancelled", "Expired"],
      Reserved: ["Payment Pending", "Confirmed", "Cancelled", "Expired"],
      "Payment Pending": ["Reserved", "Confirmed", "Cancelled", "Expired"],
      Confirmed: ["Cancelled"],
      Expired: [],
      Cancelled: [],
    };
    if (data.status && data.status !== current.status && !transitions[current.status]?.includes(data.status)) {
      throw new HttpError(409, `A ${current.status} reservation cannot move to ${data.status}.`, "INVALID_RESERVATION_TRANSITION");
    }
    if (data.expires_on && data.expires_on < String(data.reservation_date ?? current.reservation_date).slice(0, 10)) {
      throw new HttpError(400, "The expiry date cannot be before the reservation date.", "INVALID_RESERVATION_DATES");
    }
    if (data.reservation_date && !data.expires_on && String(current.expires_on).slice(0, 10) < data.reservation_date) {
      throw new HttpError(400, "The expiry date cannot be before the reservation date.", "INVALID_RESERVATION_DATES");
    }
    await validateDeal(client, Object.hasOwn(data, "deal_id") ? data.deal_id : current.deal_id, current.lead_id, current.property_id);
    await validateAssignee(client, Object.hasOwn(data, "assigned_to") ? data.assigned_to : current.assigned_to);

    const columns = {
      deal_id: "deal_id",
      assigned_to: "assigned_to",
      reservation_date: "reservation_date",
      expires_on: "expires_on",
      amount: "amount",
      payment_status: "payment_status",
      status: "status",
    };
    const values = [id];
    const assignments = [];
    const changes = {};
    for (const [field, column] of Object.entries(columns)) {
      if (!Object.hasOwn(data, field) || data[field] === current[column]) continue;
      values.push(data[field]);
      assignments.push(`${column} = $${values.length}`);
      changes[field] = { previous: current[column], next: data[field] };
    }
    if (assignments.length) {
      assignments.push("updated_at = NOW()");
      await client.query(
        `UPDATE property_reservations SET ${assignments.join(", ")} WHERE id = $1`,
        values,
      );
    }
    if (Object.hasOwn(changes, "status")) {
      await client.query(
        `INSERT INTO property_reservation_history (reservation_id, event_type, details, changed_by)
         VALUES ($1, 'status_changed', $2::jsonb, $3)`,
        [id, JSON.stringify(changes.status), actorId],
      );
      if (changes.status.next === "Confirmed") {
        await client.query("UPDATE leads SET status = 'Booked', updated_at = NOW() WHERE id = $1", [current.lead_id]);
        let dealId = changes.deal_id?.next ?? current.deal_id;
        if (!dealId) {
          const existingDeal = await client.query(
            `SELECT id FROM deals
             WHERE lead_id = $1 AND property_id = $2
               AND stage IN ('New','Qualified','Site Visit','Negotiation','Booked')
             ORDER BY created_at DESC LIMIT 1`,
            [current.lead_id, current.property_id],
          );
          if (existingDeal.rowCount && existingDeal.rows?.[0]) {
            dealId = existingDeal.rows[0].id;
          } else {
            const createdDeal = await client.query(
              `INSERT INTO deals (
                 id, lead_id, property_id, amount, stage, notes, created_by, assigned_to
               ) VALUES ($1,$2,$3,$4,'Booked',$5,$6,$7) RETURNING id`,
              [
                randomUUID(), current.lead_id, current.property_id, current.amount,
                "Automatically linked to confirmed reservation.", actorId,
                Object.hasOwn(data, "assigned_to") ? data.assigned_to : current.assigned_to,
              ],
            );
            dealId = createdDeal.rows?.[0]?.id || null;
          }
          await client.query(
            "UPDATE property_reservations SET deal_id = $2, updated_at = NOW() WHERE id = $1",
            [id, dealId],
          );
        }
        await client.query(
          "UPDATE deals SET stage = 'Booked', amount = $2, updated_at = NOW() WHERE id = $1",
          [dealId, current.amount],
        );
        await client.query(
          `INSERT INTO notifications (kind, title, body, lead_id, reservation_id)
           VALUES ('property_reservation', $1, $2, $3, $4)`,
          [`Reservation confirmed: ${current.customer_name}`, `Reservation ${id} is confirmed.`, current.lead_id, id],
        );
        await client.query(
          `INSERT INTO telegram_booking_notifications (reservation_id, lead_id)
           VALUES ($1, $2) ON CONFLICT (reservation_id) DO NOTHING`,
          [id, current.lead_id],
        );
        notifyTelegram = true;
      }
    }
    if (Object.hasOwn(changes, "payment_status")) {
      await client.query(
        `INSERT INTO property_reservation_history (reservation_id, event_type, details, changed_by)
         VALUES ($1, 'payment_changed', $2::jsonb, $3)`,
        [id, JSON.stringify(changes.payment_status), actorId],
      );
    }
    if (Object.keys(changes).some((field) => !["status", "payment_status"].includes(field))) {
      await client.query(
        `INSERT INTO property_reservation_history (reservation_id, event_type, details, changed_by)
         VALUES ($1, $2, $3::jsonb, $4)`,
        [id, "updated", JSON.stringify(changes), actorId],
      );
    }
    const nextStatus = changes.status?.next ?? current.status;
    if (!activeStatuses.includes(nextStatus)) {
      await client.query(
        `UPDATE properties SET availability = 'Available', updated_at = NOW()
         WHERE id = $1 AND availability = 'Reserved'
           AND NOT EXISTS (
             SELECT 1 FROM property_reservations
             WHERE property_id = $1 AND id <> $2 AND status = ANY($3::text[])
           )`,
        [current.property_id, id, activeStatuses],
      );
    } else {
      await client.query(
        "UPDATE properties SET availability = 'Reserved', updated_at = NOW() WHERE id = $1",
        [current.property_id],
      );
    }
    const detail = await getDetail(client, id);
    if (Object.hasOwn(changes, "status")) {
      await recordActivity({
        activity_key: `reservation:${id}:status:${changes.status.next}`,
        employee_id: detail.assigned_to || actorId,
        employee_name: detail.assigned_to_name || "CRM employee",
        action: "Reservation status updated",
        module: "reservations",
        record_id: id,
        customer_name: detail.customer_name,
        property_name: detail.property_name,
        previous_status: changes.status.previous,
        new_status: changes.status.next,
      }, { database: client });
    }
    if (Object.hasOwn(changes, "assigned_to")) {
      await recordActivity({
        activity_key: `reservation:${id}:assigned:${changes.assigned_to.next || "unassigned"}`,
        employee_id: changes.assigned_to.next || null,
        employee_name: detail.assigned_to_name || "Unassigned",
        action: "Reservation employee assigned",
        module: "reservations",
        record_id: id,
        customer_name: detail.customer_name,
        property_name: detail.property_name,
        previous_status: changes.assigned_to.previous,
        new_status: changes.assigned_to.next,
      }, { database: client });
    }
    await client.query("COMMIT");
    committed = true;
    if (notifyTelegram) {
      client.release();
      released = true;
      await dispatchBookingConfirmation(id, { database });
    }
    return detail;
  } catch (error) {
    if (!committed) await client.query("ROLLBACK");
    if (error.code === "23505") {
      throw new HttpError(409, "This property already has an active reservation.", "PROPERTY_ALREADY_RESERVED");
    }
    throw error;
  } finally {
    if (!released) client.release();
  }
}
