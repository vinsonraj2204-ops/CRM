import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { pool } from "../db/pool.js";
import { HttpError } from "../errors.js";
import { recordActivity } from "./activityService.js";
import {
  syncLeadContactForBooking,
  updateLead,
  upsertLead,
} from "./leadService.js";
import { getProperty } from "./propertyService.js";
import { emitNotificationEvent } from "./notificationSocket.js";
import {
  queueTelegramSiteVisitNotification,
  queueTelegramTeamSiteVisitNotification,
} from "./telegramBookingService.js";

function bookingKey(data, leadId) {
  const propertySource = data.property_source || "CRM";
  const sourcePropertyId = data.original_source_property_id || data.property_id;
  const source = data.idempotency_key || [
    data.conversation_id || "",
    leadId,
    propertySource,
    sourcePropertyId,
    new Date(data.starts_at).toISOString(),
  ].join(":");
  return createHash("sha256").update(source).digest("hex");
}

export async function findExistingSiteVisitForCustomer(
  customerId,
  propertySource,
  sourcePropertyId,
  { database = pool } = {},
) {
  if (!customerId || !propertySource || !sourcePropertyId) return null;
  const result = await database.query(
    `SELECT v.id, v.lead_id, v.property_id, v.property_source, v.source_property_id,
            v.property_snapshot, v.availability_status, v.email_status, v.email_submitted_at,
            v.starts_at, v.timezone, v.customer_location, v.assigned_to, v.source, v.status,
            v.notes, v.conversation_id, v.created_at, v.updated_at,
            l.customer_name, l.phone, l.email,
            COALESCE(p.name, v.property_snapshot->>'property_name') AS property_name,
            assigned.display_name AS assigned_to_name,
            ('SV-' || UPPER(SUBSTRING(REPLACE(v.id::text, '-', ''), 1, 12))) AS reference
     FROM site_visits v
     JOIN leads l ON l.id = v.lead_id
     LEFT JOIN properties p ON p.id = v.property_id
     LEFT JOIN users assigned ON assigned.id = v.assigned_to
     WHERE l.customer_id = $1
       AND v.property_source = $2
       AND v.source_property_id = $3
       AND LOWER(v.status) IN (
         'pending assignment', 'pending confirmation', 'assigned', 'confirmed', 'rescheduled'
       )
     ORDER BY (v.starts_at >= NOW()) DESC, v.starts_at ASC, v.created_at DESC
     LIMIT 1`,
    [customerId, propertySource, sourcePropertyId],
  );
  return result.rows[0] || null;
}

export async function createSiteVisit(
  data,
  {
    client,
    database = pool,
    actorId = null,
    allowCustomerWideLookup = false,
    suppressTelegramNotification = false,
    syncLeadContact = false,
  } = {},
) {
  const ownsTransaction = !client;
  const connection = ownsTransaction ? await database.connect() : client;
  try {
    if (ownsTransaction) await connection.query("BEGIN");
    const propertySource = data.property_source || "CRM";
    const sourcePropertyId = data.original_source_property_id || data.property_id;
    const availabilityStatus = data.availability_status === "Verified Available"
      ? "Verified Available"
      : "Not Yet Verified";
    let property;
    let propertySnapshot;
    let propertyId = data.property_id || null;
    if (propertySource === "CRM") {
      await connection.query("SELECT id FROM properties WHERE id = $1 FOR UPDATE", [propertyId]);
      property = await getProperty(propertyId, { client: connection });
      if (sourcePropertyId !== property.id) {
        throw new HttpError(400, "The CRM property identifier does not match the selected property.", "INVALID_PROPERTY_SOURCE_ID");
      }
      propertySnapshot = {
        property_id: property.id,
        property_name: property.name,
        location: [property.location, property.city].filter(Boolean).join(", "),
        price: property.price,
        property_type: property.property_type,
        property_source: "CRM",
        original_source_property_id: property.id,
      };
    } else {
      propertyId = null;
      propertySnapshot = data.property_snapshot;
      property = {
        id: sourcePropertyId,
        property_id: sourcePropertyId,
        name: propertySnapshot.property_name,
        location: propertySnapshot.location,
        price: propertySnapshot.price,
        property_type: propertySnapshot.property_type,
        source: "LOCAL_AI",
      };
    }
    const normalizedSourcePropertyId = sourcePropertyId || property.id;
    if (data.assigned_to) {
      const assignee = await connection.query(
        "SELECT id FROM users WHERE id = $1 AND is_active = TRUE",
        [data.assigned_to],
      );
      if (!assignee.rowCount) throw new HttpError(400, "Select an active CRM employee.", "INVALID_ASSIGNEE");
    }
    const leadData = {
      customer_name: data.customer_name,
      phone: data.phone,
      email: data.email || null,
      property_id: propertyId,
      source: data.source || "CRM",
      status: "Site Visit",
      requirements: {
        ...(data.requirements || {}),
        site_visit: {
          property_source: propertySource,
          original_source_property_id: normalizedSourcePropertyId,
          property_snapshot: propertySnapshot,
        },
      },
      notes: data.notes || "",
      identity: data.identity,
    };
    let lead = syncLeadContact && data.lead_id
      ? await syncLeadContactForBooking(data.lead_id, leadData, { client: connection })
      : data.identity
        ? await upsertLead(leadData, connection, { preserveSource: data.source === "Telegram" })
        : data.lead_id
          ? await getLeadForVisit(data.lead_id, connection)
          : await upsertLead(leadData, connection);
    const customerIdentity = await connection.query(
      "SELECT customer_id FROM leads WHERE id = $1",
      [lead.id],
    );
    if (!customerIdentity.rowCount) {
      throw new HttpError(404, "CRM lead was not found.", "LEAD_NOT_FOUND");
    }
    const customerId = customerIdentity.rows[0]?.customer_id || null;
    const key = bookingKey(data, lead.id);
    let existing = await connection.query(
      `SELECT id, lead_id, property_id, property_source, source_property_id, property_snapshot,
              availability_status, email_status, email_submitted_at, starts_at, timezone,
              customer_location, assigned_to, source, status, notes,
              conversation_id, created_at, updated_at
       FROM site_visits
       WHERE (idempotency_key = $1 AND lead_id = $2 AND property_source = $3
              AND source_property_id = $4 AND starts_at = $5)
          OR (lead_id = $2 AND property_source = $3 AND source_property_id = $4
              AND starts_at = $5)
       ORDER BY created_at LIMIT 1`,
      [key, lead.id, propertySource, normalizedSourcePropertyId, new Date(data.starts_at).toISOString()],
    );
    let visit = existing.rows[0];
    let duplicate = Boolean(visit);
    const bookingAccessToken = !duplicate && data.conversation_id
      ? randomBytes(32).toString("base64url")
      : null;
    const customerChatTokenHash = bookingAccessToken
      ? createHash("sha256").update(bookingAccessToken).digest("hex")
      : null;
    if (!duplicate) {
      if (ownsTransaction) {
        await connection.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
          [`site-visit:${propertySource}:${normalizedSourcePropertyId}`],
        );
      }
      existing = await connection.query(
        `SELECT id, lead_id, property_id, property_source, source_property_id, property_snapshot,
                availability_status, email_status, email_submitted_at, starts_at, timezone,
                customer_location, assigned_to, source, status, notes,
                conversation_id, created_at, updated_at
         FROM site_visits
         WHERE (idempotency_key = $1 AND lead_id = $2 AND property_source = $3
                AND source_property_id = $4 AND starts_at = $5)
            OR (lead_id = $2 AND property_source = $3 AND source_property_id = $4
                AND starts_at = $5)
         ORDER BY created_at LIMIT 1`,
        [key, lead.id, propertySource, normalizedSourcePropertyId, new Date(data.starts_at).toISOString()],
      );
      if (existing.rows[0]) {
        visit = existing.rows[0];
        duplicate = true;
      }
    }
    let alreadyBooked = false;
    if (!duplicate && customerId && (actorId || allowCustomerWideLookup)) {
      const customerBooking = await findExistingSiteVisitForCustomer(
        customerId,
        propertySource,
        normalizedSourcePropertyId,
        { database: connection },
      );
      if (customerBooking) {
        visit = customerBooking;
        duplicate = true;
        alreadyBooked = true;
        lead = {
          ...lead,
          id: customerBooking.lead_id,
          customer_id: customerId,
          customer_name: customerBooking.customer_name || lead.customer_name,
          phone: customerBooking.phone || lead.phone,
          email: customerBooking.email || lead.email,
        };
      }
    }
    if (!duplicate) {
      const conflictingKey = await connection.query(
        "SELECT id FROM site_visits WHERE idempotency_key = $1",
        [key],
      );
      if (conflictingKey.rowCount) {
        throw new HttpError(409, "This booking request key was already used for a different visit.", "IDEMPOTENCY_KEY_REUSED");
      }
      const overlap = await connection.query(
        `SELECT EXISTS (
           SELECT 1 FROM site_visits
           WHERE property_source = $1 AND source_property_id = $2
             AND status NOT IN ('Cancelled', 'Completed', 'Rescheduled')
             AND starts_at < $3::timestamptz + INTERVAL '1 hour'
             AND starts_at + INTERVAL '1 hour' > $3::timestamptz
         ) AS booked`,
        [propertySource, normalizedSourcePropertyId, new Date(data.starts_at).toISOString()],
      );
      if (overlap.rows[0].booked) {
        throw new HttpError(409, "That property already has a visit scheduled around this time.", "SITE_VISIT_TIME_UNAVAILABLE");
      }
    }

    const initialStatus = data.source === "Telegram" && !data.assigned_to
      ? "Pending Assignment"
      : "Pending Confirmation";
    const insert = duplicate ? { rowCount: 0, rows: [] } : await connection.query(
      `INSERT INTO site_visits (
         id, lead_id, property_id, property_source, source_property_id, property_snapshot,
         availability_status, starts_at, timezone, customer_location, source, status, notes, conversation_id,
         idempotency_key, customer_chat_token_hash, assigned_to, telegram_chat_id
       ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
       ON CONFLICT DO NOTHING
       RETURNING id, lead_id, property_id, property_source, source_property_id,
               property_snapshot, availability_status, email_status, email_submitted_at,
               starts_at, timezone,
                 customer_location, assigned_to, source, status, notes, conversation_id,
                 created_at, updated_at`,
      [
        randomUUID(), lead.id, propertyId, propertySource, normalizedSourcePropertyId,
        JSON.stringify(propertySnapshot), availabilityStatus, new Date(data.starts_at).toISOString(),
        data.timezone, data.customer_location || "", data.source || "CRM", initialStatus,
        data.notes || "", data.conversation_id || null, key, customerChatTokenHash,
        data.assigned_to || null, data.source === "Telegram" ? String(data.telegram_chat_id || "") || null : null,
      ],
    );
    visit = insert.rows[0] || visit;
    if (!insert.rowCount && !visit) {
      const concurrentDuplicate = await connection.query(
        `SELECT id, lead_id, property_id, property_source, source_property_id, property_snapshot,
                availability_status, email_status, email_submitted_at, starts_at, timezone,
                customer_location, assigned_to, source, status, notes,
                conversation_id, created_at, updated_at
         FROM site_visits
         WHERE lead_id = $1 AND property_source = $2 AND source_property_id = $3 AND starts_at = $4
         ORDER BY created_at LIMIT 1`,
        [lead.id, propertySource, normalizedSourcePropertyId, new Date(data.starts_at).toISOString()],
      );
      visit = concurrentDuplicate.rows[0];
      duplicate = Boolean(visit);
    }
    if (!visit) {
      throw new Error("Site visit uniqueness conflict could not be resolved.");
    }
    if (!duplicate) {
      const leadUpdate = await connection.query(
        `UPDATE leads
         SET status = 'Site Visit',
             property_id = CASE WHEN $2::uuid IS NOT NULL THEN $2::uuid ELSE property_id END,
             updated_at = NOW()
         WHERE id = $1
         RETURNING customer_id`,
        [lead.id, propertyId],
      );
      if (propertyId && leadUpdate.rows[0]?.customer_id) {
        await connection.query(
          "UPDATE customers SET interested_property_id = $2, updated_at = NOW() WHERE id = $1",
          [leadUpdate.rows[0].customer_id, propertyId],
        );
      }
      if (propertySource === "CRM" && propertyId) {
        const existingDeal = await connection.query(
          `SELECT id FROM deals
           WHERE lead_id = $1 AND property_id = $2
             AND stage NOT IN ('Won','Closed Won','Lost')
           ORDER BY created_at DESC LIMIT 1`,
          [lead.id, propertyId],
        );
        if (existingDeal.rowCount && existingDeal.rows?.[0]) {
          await connection.query(
            `UPDATE deals
             SET stage = CASE WHEN stage IN ('New','Qualified','Proposal','Negotiation','Booked')
                              THEN 'Site Visit' ELSE stage END,
                 site_visit_id = COALESCE(site_visit_id, $2),
                 assigned_to = COALESCE(assigned_to, $3),
                 updated_at = NOW()
             WHERE id = $1`,
            [existingDeal.rows[0].id, visit.id, data.assigned_to || null],
          );
        } else {
          await connection.query(
            `INSERT INTO deals (
               id, lead_id, property_id, amount, stage, notes, created_by, assigned_to, site_visit_id
             ) VALUES (
               $1,$2,$3,$4,'Site Visit',$5,$6,$7,$8
             )`,
            [
              randomUUID(), lead.id, propertyId,
              property.price || 0,
              "Automatically created from a confirmed AI/CRM site visit.",
              actorId,
              data.assigned_to || null,
              visit.id,
            ],
          );
        }
      }
      if (insert.rowCount) {
        await connection.query(
          `INSERT INTO site_visit_history (site_visit_id, event_type, details, changed_by)
           VALUES ($1, 'created', $2::jsonb, $3)`,
          [
            visit.id,
            JSON.stringify({ status: visit.status, source: visit.source, assigned_to: visit.assigned_to }),
            actorId,
          ],
        );
        if (data.source === "Telegram") {
          await recordActivity({
            activity_key: `site_visit:${visit.id}:created`,
            employee_name: "Telegram customer",
            action: "Site visit requested",
            module: "leads",
            record_id: lead.id,
            customer_name: lead.customer_name,
            property_name: propertySnapshot.property_name,
            new_status: initialStatus,
          }, { database: connection });
        }
        const notification = await connection.query(
          `INSERT INTO notifications (kind, channel, title, body, lead_id, conversation_id, site_visit_id)
           VALUES (
             'site_visit',
             (SELECT CASE WHEN channel = 'web' THEN 'live_chat' ELSE channel END
              FROM conversations WHERE id = $1),
             $2, $3, $4, $1, $5
           )
           RETURNING id::text, channel`,
          [
            data.conversation_id || null,
            `New site visit booking: ${propertySnapshot.property_name}`,
            [
              `Customer: ${lead.customer_name}`,
              `Phone: ${lead.phone || "Not provided"}`,
              `Visit: ${new Date(data.starts_at).toISOString()}`,
              `Meeting location: ${data.customer_location || "At the property location"}`,
              initialStatus === "Pending Assignment" ? "Employee assignment pending." : `Status: ${initialStatus}`,
            ].join(" · "),
            lead.id,
            visit.id,
          ],
        );
        visit.notification_id = notification.rows[0]?.id || null;
        visit.notification_channel = notification.rows[0]?.channel || null;
        if (!suppressTelegramNotification) {
          await queueTelegramSiteVisitNotification(
            visit.id,
            "request_received",
            `created:${visit.id}`,
            { database: connection },
          );
        }
        if (data.source === "AI Agent") {
          await queueTelegramTeamSiteVisitNotification(
            visit.id,
            { database: connection },
          );
        }
      }
    }
    if (ownsTransaction) {
      await connection.query("COMMIT");
      if (!duplicate && visit.notification_id) {
        emitNotificationEvent("notification:created", {
          notificationId: visit.notification_id,
          channel: visit.notification_channel,
          kind: "site_visit",
        });
      }
    }
    return {
      ...visit,
      starts_at: new Date(visit.starts_at).toISOString(),
      property,
      lead: { ...lead, status: duplicate ? lead.status : "Site Visit" },
      duplicate,
      already_booked: alreadyBooked,
      existing_booking: alreadyBooked
        ? {
            id: visit.id,
            reference: visit.reference || `SV-${visit.id.replaceAll("-", "").slice(0, 12).toUpperCase()}`,
            property_id: visit.property_id,
            property_source: visit.property_source,
            source_property_id: visit.source_property_id,
            property_name: visit.property_name || propertySnapshot.property_name,
            starts_at: new Date(visit.starts_at).toISOString(),
            timezone: visit.timezone,
            status: visit.status,
            assigned_to_name: visit.assigned_to_name || null,
          }
        : null,
      actor_id: actorId,
      reference: `SV-${visit.id.replaceAll("-", "").slice(0, 12).toUpperCase()}`,
      startsAt: new Date(visit.starts_at).toISOString(),
      responseDeadlineAt: null,
      employee: null,
      emailCommunication: {
        status: visit.email_status || "Not submitted",
        submittedAt: visit.email_submitted_at || null,
      },
      bookingAccessToken: duplicate ? null : bookingAccessToken,
    };
  } catch (error) {
    if (ownsTransaction) await connection.query("ROLLBACK");
    throw error;
  } finally {
    if (ownsTransaction) connection.release();
  }
}

async function getLeadForVisit(id, client) {
  const result = await client.query(
    `SELECT id, customer_name, phone, email, property_id, source, status, budget,
            requirements, notes, created_at, updated_at
     FROM leads WHERE id = $1 FOR UPDATE`,
    [id],
  );
  if (!result.rowCount) throw new HttpError(404, "Lead not found.", "LEAD_NOT_FOUND");
  return result.rows[0];
}

export async function listSiteVisits({
  q = "",
  status = "",
  assigned_to = "",
  from = "",
  to = "",
  source = "",
  page = 1,
  limit = 50,
  database = pool,
} = {}) {
  const conditions = [];
  const values = [];
  if (q) {
    values.push(`%${q}%`);
    conditions.push(`(l.customer_name ILIKE $${values.length} OR l.phone ILIKE $${values.length}
      OR COALESCE(l.email, '') ILIKE $${values.length}
      OR COALESCE(p.name, v.property_snapshot->>'property_name') ILIKE $${values.length}
      OR COALESCE(p.location, v.property_snapshot->>'location') ILIKE $${values.length}
      OR v.id::text ILIKE $${values.length}
      OR ('SV-' || UPPER(SUBSTRING(REPLACE(v.id::text, '-', ''), 1, 12))) ILIKE $${values.length}
      OR EXISTS (SELECT 1 FROM users employee WHERE employee.id = v.assigned_to
        AND employee.display_name ILIKE $${values.length}))`);
  }
  if (status) {
    values.push(status);
    conditions.push(`v.status = $${values.length}`);
  }
  if (assigned_to) {
    values.push(assigned_to);
    conditions.push(`v.assigned_to = $${values.length}`);
  }
  if (from) {
    values.push(from);
    conditions.push(`v.starts_at AT TIME ZONE 'Asia/Kolkata' >= $${values.length}::date`);
  }
  if (to) {
    values.push(to);
    conditions.push(`v.starts_at AT TIME ZONE 'Asia/Kolkata' < ($${values.length}::date + INTERVAL '1 day')`);
  }
  if (source) {
    values.push(source);
    conditions.push(`v.source = $${values.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const countResult = await database.query(
    `SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE v.starts_at >= NOW() AND v.status NOT IN ('Cancelled', 'Completed'))::int AS upcoming_count
     FROM site_visits v
     JOIN leads l ON l.id = v.lead_id LEFT JOIN properties p ON p.id = v.property_id ${where}`,
    values,
  );
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 50));
  const pageValues = [...values, safeLimit, (safePage - 1) * safeLimit];
  const result = await database.query(
    `SELECT v.id, v.lead_id, v.property_id, v.property_source, v.source_property_id,
            v.property_snapshot, v.availability_status, v.email_status, v.email_submitted_at,
            v.starts_at, v.timezone, v.customer_location,
            v.assigned_to, assigned.display_name AS assigned_to_name,
            v.source, v.status, v.notes, v.conversation_id, v.created_at, v.updated_at,
            l.customer_name, l.phone, l.email,
            COALESCE(p.name, v.property_snapshot->>'property_name') AS property_name,
            COALESCE(p.location, v.property_snapshot->>'location') AS location,
            COALESCE(p.city, '') AS city,
            COALESCE(p.property_type, v.property_snapshot->>'property_type') AS property_type,
            COALESCE(p.price, NULLIF(v.property_snapshot->>'price', '')::numeric) AS property_price,
            COALESCE(p.images->>0, v.property_snapshot->>'image_url') AS property_image,
            ('SV-' || UPPER(SUBSTRING(REPLACE(v.id::text, '-', ''), 1, 12))) AS reference,
            COALESCE(history.entries, '[]'::json) AS history
     FROM site_visits v JOIN leads l ON l.id = v.lead_id LEFT JOIN properties p ON p.id = v.property_id
     LEFT JOIN users assigned ON assigned.id = v.assigned_to
     LEFT JOIN LATERAL (
       SELECT json_agg(jsonb_build_object(
         'id', h.id, 'event_type', h.event_type, 'details', h.details,
         'changed_by_name', actor.display_name, 'created_at', h.created_at
       ) ORDER BY h.created_at, h.id) AS entries
       FROM site_visit_history h LEFT JOIN users actor ON actor.id = h.changed_by
       WHERE h.site_visit_id = v.id
     ) history ON TRUE
     ${where} ORDER BY v.created_at DESC, v.starts_at DESC, v.id LIMIT $${pageValues.length - 1} OFFSET $${pageValues.length}`,
    pageValues,
  );
  return {
    site_visits: result.rows,
    count: result.rowCount,
    total: countResult.rows[0].total,
    page: safePage,
    limit: safeLimit,
    summary: { upcoming_count: countResult.rows[0].upcoming_count },
  };
}

export async function getSiteVisitEmailDetails(id, database = pool) {
  const result = await database.query(
    `SELECT v.id, v.lead_id, v.property_id, v.property_source, v.source_property_id,
            v.property_snapshot, v.starts_at, v.timezone, v.customer_location, v.status,
            v.assigned_to, v.email_status, v.email_submitted_at,
            l.customer_name, l.phone, l.email,
            COALESCE(p.name, v.property_snapshot->>'property_name') AS property_name,
            COALESCE(p.location, v.property_snapshot->>'location') AS property_location,
            COALESCE(p.city, v.property_snapshot->>'city', '') AS property_city
     FROM site_visits v
     JOIN leads l ON l.id = v.lead_id
     LEFT JOIN properties p ON p.id = v.property_id
     WHERE v.id = $1`,
    [id],
  );
  if (!result.rowCount) return null;
  const row = result.rows[0];
  const propertyLocation = row.property_location || "";
  const propertyCity = row.property_city || "";
  return {
    ...row,
    lead: { customer_name: row.customer_name, phone: row.phone, email: row.email },
    property: {
      id: row.property_id || row.source_property_id,
      name: row.property_name,
      location: propertyCity && !propertyLocation.toLowerCase().includes(propertyCity.toLowerCase())
        ? `${propertyLocation}, ${propertyCity}`.replace(/^, /, "")
        : propertyLocation,
    },
    reference: `SCX-${String(row.id).replaceAll("-", "").slice(0, 20).toUpperCase()}`,
  };
}

export async function updateSiteVisit(
  id,
  data,
  { actorId = null, database = pool, suppressTelegramNotification = false } = {},
) {
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const currentResult = await client.query(
      `SELECT id, lead_id, property_id, property_source, source_property_id, property_snapshot,
              status, starts_at, timezone, notes, assigned_to, source
       FROM site_visits WHERE id = $1 FOR UPDATE`,
      [id],
    );
    if (!currentResult.rowCount) throw new HttpError(404, "Site visit not found.", "SITE_VISIT_NOT_FOUND");
    const current = currentResult.rows[0];
    const fieldChanged = (field) => {
      if (!Object.hasOwn(data, field)) return false;
      if (field === "starts_at") {
        return new Date(data.starts_at).getTime() !== new Date(current.starts_at).getTime();
      }
      return data[field] !== current[field];
    };
    if (Object.hasOwn(data, "assigned_to") && !Object.hasOwn(data, "status") && fieldChanged("assigned_to")) {
      if (data.assigned_to && current.status === "Pending Assignment") data.status = "Assigned";
      if (!data.assigned_to && current.status === "Assigned" && current.source === "Telegram") {
        data.status = "Pending Assignment";
      }
    }
    const allowedTransitions = {
      "Pending Assignment": ["Assigned", "Confirmed", "Cancelled", "Rescheduled"],
      "Pending Confirmation": ["Assigned", "Confirmed", "Cancelled", "Rescheduled"],
      Assigned: ["Confirmed", "Completed", "Cancelled", "Rescheduled"],
      Confirmed: ["Completed", "Cancelled", "Rescheduled"],
      Rescheduled: ["Confirmed", "Completed", "Cancelled"],
      Completed: [],
      Cancelled: [],
    };
    if (data.status && data.status !== current.status && !allowedTransitions[current.status]?.includes(data.status)) {
      throw new HttpError(409, `A ${current.status} site visit cannot move to ${data.status}.`, "INVALID_SITE_VISIT_TRANSITION");
    }
    const completing = data.status === "Completed" && current.status !== "Completed";
    const assignedTo = Object.hasOwn(data, "assigned_to") ? data.assigned_to : current.assigned_to;
    if (completing && !assignedTo) {
      throw new HttpError(409, "Assign an employee before completing this site visit.", "SITE_VISIT_ASSIGNEE_REQUIRED");
    }
    if (completing && !Object.hasOwn(data, "assigned_to")) {
      const assignee = await client.query(
        "SELECT id FROM users WHERE id = $1 AND is_active = TRUE",
        [assignedTo],
      );
      if (!assignee.rowCount) {
        throw new HttpError(409, "The assigned employee is no longer active.", "SITE_VISIT_ASSIGNEE_INACTIVE");
      }
    }
    if (data.assigned_to) {
      const assignee = await client.query(
        "SELECT id, display_name, email FROM users WHERE id = $1 AND is_active = TRUE",
        [data.assigned_to],
      );
      if (!assignee.rowCount) throw new HttpError(400, "Select an active CRM employee.", "INVALID_ASSIGNEE");
      data.assigned_to_name = assignee.rows[0].display_name;
    }

    const requestedLeadChanges = {};
    for (const field of ["customer_name", "phone", "email"]) {
      if (Object.hasOwn(data, field)) requestedLeadChanges[field] = data[field];
    }
    let leadChanges = {};
    if (Object.keys(requestedLeadChanges).length) {
      const leadResult = await client.query(
        "SELECT customer_name, phone, email FROM leads WHERE id = $1 FOR UPDATE",
        [current.lead_id],
      );
      const lead = leadResult.rows[0];
      for (const [field, value] of Object.entries(requestedLeadChanges)) {
        const normalized = field === "email" ? value.trim().toLowerCase() || null : value.trim();
        if (normalized !== lead[field]) leadChanges[field] = value;
      }
    }
    if (Object.keys(leadChanges).length) {
      await updateLead(current.lead_id, leadChanges, { client });
    }

    const columns = [];
    const values = [];
    for (const [field, column] of [
      ["starts_at", "starts_at"],
      ["timezone", "timezone"],
      ["status", "status"],
      ["notes", "notes"],
      ["assigned_to", "assigned_to"],
    ]) {
      if (!fieldChanged(field)) continue;
      values.push(field === "starts_at" ? new Date(data[field]).toISOString() : data[field]);
      columns.push(`${column} = $${values.length}`);
    }
    values.push(id);
    const updated = columns.length
      ? await client.query(
          `UPDATE site_visits SET ${columns.join(", ")}, updated_at = NOW()
           WHERE id = $${values.length}
           RETURNING id, lead_id, property_id, availability_status, starts_at, timezone, customer_location,
                      assigned_to, source, status, notes, updated_at`,
          values,
        )
      : await client.query(
          `SELECT id, lead_id, property_id, availability_status, starts_at, timezone, customer_location,
                  assigned_to, source, status, notes, updated_at
           FROM site_visits WHERE id = $1`,
          [id],
        );

    const historyFields = [
      ["status", "status_changed"],
      ["starts_at", "rescheduled"],
      ["assigned_to", "reassigned"],
    ];
    const historyIds = {};
    let historyWritten = false;
    for (const [field, eventType] of historyFields) {
      if (!fieldChanged(field)) continue;
      const history = await client.query(
        `INSERT INTO site_visit_history (site_visit_id, event_type, details, changed_by)
         VALUES ($1,$2,$3::jsonb,$4)
         RETURNING id`,
        [id, eventType, JSON.stringify({
          previous: current[field] ?? null,
          next: data[field],
          ...(field === "assigned_to" ? { next_name: data.assigned_to_name || null } : {}),
        }), actorId],
      );
      historyIds[eventType] = history.rows[0]?.id;
      historyWritten = true;
    }
    if (fieldChanged("status") || fieldChanged("starts_at") || fieldChanged("assigned_to")) {
      const eventType = data.status === "Cancelled"
        ? "cancelled"
        : fieldChanged("status") && data.status === "Confirmed"
          ? "confirmed"
          : fieldChanged("status") && data.status === "Completed"
            ? "completed"
            : fieldChanged("starts_at") || data.status === "Rescheduled"
              ? "rescheduled"
              : fieldChanged("assigned_to")
                ? !data.assigned_to ? "unassigned" : current.assigned_to ? "reassigned" : "assigned"
                : null;
      if (eventType) {
        const historyId = eventType === "rescheduled"
          ? historyIds.rescheduled || historyIds.status_changed
          : eventType === "assigned" || eventType === "reassigned" || eventType === "unassigned"
            ? historyIds.reassigned
            : historyIds.status_changed;
        if (historyId && !suppressTelegramNotification) {
          await queueTelegramSiteVisitNotification(
            id,
            eventType,
            `history:${historyId}:${eventType}`,
            { database: client },
          );
        }
      }
    }
    if (fieldChanged("assigned_to")) {
      await recordActivity({
        activity_key: `site_visit:${id}:assigned:${data.assigned_to}`,
        employee_id: data.assigned_to,
        employee_name: data.assigned_to_name || "CRM employee",
        action: "Booking employee assigned",
        module: "bookings",
        record_id: id,
        previous_status: current.assigned_to,
        new_status: data.assigned_to,
      }, { database: client });
      const detailsResult = await client.query(
        `SELECT l.customer_name, l.phone, v.starts_at, v.timezone, v.customer_location,
                COALESCE(p.name, v.property_snapshot->>'property_name') AS property_name,
                COALESCE(p.location, v.property_snapshot->>'location', '') AS property_location,
                COALESCE(p.city, '') AS property_city,
                assigned.display_name AS assigned_name, assigned.email AS assigned_email
         FROM site_visits v
         JOIN leads l ON l.id = v.lead_id
         LEFT JOIN properties p ON p.id = v.property_id
         LEFT JOIN users assigned ON assigned.id = v.assigned_to
         WHERE v.id = $1`,
        [id],
      );
      const details = detailsResult.rows[0];
      const body = [
        `Customer: ${details.customer_name}`,
        `Phone: ${details.phone || "Not provided"}`,
        `Property: ${details.property_name || "Property"}`,
        `Location: ${[details.property_location, details.property_city].filter(Boolean).join(", ") || "Not listed"}`,
        `Site visit: ${new Date(details.starts_at).toISOString()} (${details.timezone})`,
        `Meeting location: ${details.customer_location || "At the property location"}`,
        details.assigned_name
          ? `Assigned employee: ${details.assigned_name}${details.assigned_email ? ` (${details.assigned_email})` : ""}`
          : "Employee assignment pending.",
      ].join(" · ");
      if (data.assigned_to) {
        await client.query(
          `INSERT INTO notifications (kind, channel, title, body, lead_id, site_visit_id, assigned_to)
           VALUES ('site_visit', 'telegram', $1, $2, $3, $4, $5)`,
          [`Site visit assigned to ${details.assigned_name}`, body, current.lead_id, id, data.assigned_to],
        );
      }
      if (current.assigned_to && current.assigned_to !== data.assigned_to) {
        await client.query(
          `INSERT INTO notifications (kind, channel, title, body, lead_id, site_visit_id, assigned_to)
           VALUES ('site_visit', 'telegram', 'Site visit assignment changed', $1, $2, $3, $4)`,
          [body, current.lead_id, id, current.assigned_to],
        );
      }
    }
    if (fieldChanged("status")) {
      await recordActivity({
        activity_key: `site_visit:${id}:status:${data.status}`,
        employee_id: actorId,
        employee_name: "CRM employee",
        action: "Booking status updated",
        module: "bookings",
        record_id: id,
        previous_status: current.status,
        new_status: data.status,
      }, { database: client });
    }
    const assignmentStatusUpdate = fieldChanged("assigned_to")
      && ["Assigned", "Pending Assignment"].includes(data.status);
    if ((fieldChanged("status") || fieldChanged("starts_at")) && !assignmentStatusUpdate) {
      const detailsResult = await client.query(
        `SELECT l.customer_name, l.phone, v.starts_at, v.timezone, v.customer_location,
                COALESCE(p.name, v.property_snapshot->>'property_name') AS property_name,
                COALESCE(p.location, v.property_snapshot->>'location', '') AS property_location,
                COALESCE(p.city, '') AS property_city
         FROM site_visits v
         JOIN leads l ON l.id = v.lead_id
         LEFT JOIN properties p ON p.id = v.property_id
         WHERE v.id = $1`,
        [id],
      );
      const details = detailsResult.rows[0];
      const title = data.status === "Cancelled"
        ? "Site visit cancelled"
        : fieldChanged("starts_at") || data.status === "Rescheduled"
          ? "Site visit rescheduled"
          : `Site visit ${String(data.status || current.status).toLowerCase()}`;
      const body = [
        `Customer: ${details.customer_name}`,
        `Phone: ${details.phone || "Not provided"}`,
        `Property: ${details.property_name || "Property"}`,
        `Location: ${[details.property_location, details.property_city].filter(Boolean).join(", ") || "Not listed"}`,
        `Site visit: ${new Date(details.starts_at).toISOString()} (${details.timezone})`,
        `Meeting location: ${details.customer_location || "At the property location"}`,
      ].join(" · ");
      await client.query(
        `INSERT INTO notifications (kind, channel, title, body, lead_id, site_visit_id, assigned_to)
         VALUES ('site_visit', 'telegram', $1, $2, $3, $4, $5)`,
        [title, body, current.lead_id, id, current.assigned_to],
      );
    }
    if (fieldChanged("notes") || Object.keys(leadChanges).length) {
      await client.query(
        `INSERT INTO site_visit_history (site_visit_id, event_type, details, changed_by)
         VALUES ($1,'updated',$2::jsonb,$3)`,
        [id, JSON.stringify({ notes: data.notes, customer: leadChanges }), actorId],
      );
      historyWritten = true;
    }
    if (!historyWritten && columns.length) {
      await client.query(
        `INSERT INTO site_visit_history (site_visit_id, event_type, details, changed_by)
         VALUES ($1,'updated',$2::jsonb,$3)`,
        [id, JSON.stringify({ changes: data }), actorId],
      );
    }
    if (completing) {
      await createCompletedSiteVisitOutcomes(client, {
        visit: { ...current, assigned_to: assignedTo },
        actorId,
      });
    }
    await client.query("COMMIT");
    return updated.rows[0];
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function createCompletedSiteVisitOutcomes(client, { visit, actorId }) {
  const leadResult = await client.query(
    "SELECT id, status, customer_name FROM leads WHERE id = $1 FOR UPDATE",
    [visit.lead_id],
  );
  if (!leadResult.rowCount) throw new HttpError(404, "The site visit lead could not be found.", "LEAD_NOT_FOUND");

  const snapshot = typeof visit.property_snapshot === "string"
    ? JSON.parse(visit.property_snapshot)
    : visit.property_snapshot || {};
  const propertyResult = visit.property_id
    ? await client.query(
      "SELECT id, name, location, city, price FROM properties WHERE id = $1",
      [visit.property_id],
    )
    : { rows: [] };
  const property = propertyResult.rows[0] || {};
  const propertyName = property.name || snapshot.property_name;
  const propertyLocation = property.location || snapshot.location || "";
  const propertyCity = property.city || snapshot.city || "";
  const propertyPrice = Number(property.price ?? snapshot.price ?? 0);
  if (!propertyName) {
    throw new HttpError(409, "The site visit property details are unavailable.", "SITE_VISIT_PROPERTY_REQUIRED");
  }
  if (!Number.isFinite(propertyPrice) || propertyPrice < 0) {
    throw new HttpError(409, "The site visit property price is invalid.", "SITE_VISIT_PROPERTY_INVALID");
  }

  const existingDealResult = await client.query(
    `SELECT id, stage FROM deals
     WHERE archived_at IS NULL AND stage NOT IN ('Won', 'Closed Won', 'Lost')
       AND (
         site_visit_id = $1
         OR (
           lead_id = $2 AND property_id IS NOT DISTINCT FROM $3
           AND (
             $3::uuid IS NOT NULL
             OR (
               property_name = $4
               AND COALESCE(property_location, '') = $5
               AND COALESCE(property_city, '') = $6
             )
           )
         )
       )
     ORDER BY CASE WHEN stage IN ('Negotiation', 'Booked') THEN 0 ELSE 1 END,
              (site_visit_id = $1) DESC,
              created_at DESC
     LIMIT 1 FOR UPDATE`,
    [
      visit.id,
      visit.lead_id,
      visit.property_id,
      propertyName,
      propertyLocation,
      propertyCity,
    ],
  );
  const existingDeal = existingDealResult.rows[0];
  if (existingDeal) {
    const stageOrder = ["New", "Qualified", "Site Visit", "Proposal", "Negotiation", "Booked"];
    const negotiationIndex = stageOrder.indexOf("Negotiation");
    const currentStageIndex = stageOrder.indexOf(existingDeal.stage);
    const stage = currentStageIndex >= negotiationIndex ? existingDeal.stage : "Negotiation";
    await client.query(
      `UPDATE deals
       SET stage = $2, assigned_to = $3, site_visit_id = COALESCE(site_visit_id, $4),
           updated_at = NOW()
       WHERE id = $1`,
      [existingDeal.id, stage, visit.assigned_to, visit.id],
    );
    if (stage === "Negotiation") {
      await client.query(
        `UPDATE leads SET status = 'Negotiation', updated_at = NOW()
         WHERE id = $1 AND status IN ('New', 'Contacted', 'Qualified', 'Site Visit Scheduled', 'Site Visit')`,
        [visit.lead_id],
      );
    }
  } else {
    if (["Lost", "Closed Won", "Converted"].includes(leadResult.rows[0].status)) {
      throw new HttpError(409, "A deal cannot be created for a closed lead.", "LEAD_ALREADY_CLOSED");
    }
    await client.query(
      `INSERT INTO deals (
         id, lead_id, property_id, amount, stage, notes, created_by, assigned_to,
         site_visit_id, property_name, property_location, property_city, property_price
       ) VALUES ($1, $2, $3, $4, 'Negotiation', $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        randomUUID(),
        visit.lead_id,
        visit.property_id,
        propertyPrice,
        "Automatically created after a completed site visit.",
        actorId,
        visit.assigned_to,
        visit.id,
        propertyName,
        propertyLocation,
        propertyCity,
        propertyPrice,
      ],
    );
    await client.query(
      `UPDATE leads SET status = 'Negotiation', updated_at = NOW()
       WHERE id = $1 AND status IN ('New', 'Contacted', 'Qualified', 'Site Visit Scheduled', 'Site Visit')`,
      [visit.lead_id],
    );
  }

  const taskResult = await client.query(
    `INSERT INTO tasks (
       id, title, description, assigned_to, assigned_by, due_date, priority, status,
       lead_id, property_id, created_by, site_visit_id
     ) VALUES (
       $1, $2, $3, $4, $5, (NOW() AT TIME ZONE 'Asia/Kolkata')::date + 1,
       'Medium', 'To do', $6, $7, $5, $8
     )
     ON CONFLICT (site_visit_id) WHERE site_visit_id IS NOT NULL DO NOTHING
     RETURNING id`,
    [
      randomUUID(),
      "Follow up after site visit",
      `Follow up with the customer about ${propertyName} after the completed site visit.`,
      visit.assigned_to,
      actorId,
      visit.lead_id,
      visit.property_id,
      visit.id,
    ],
  );
  const task = taskResult.rows[0];
  if (task) {
    await recordActivity({
      activity_key: `task:${task.id}:created`,
      employee_id: actorId,
      employee_name: "CRM employee",
      action: "Follow-up task created after site visit",
      module: "tasks",
      record_id: task.id,
      customer_name: leadResult.rows[0].customer_name,
      property_name: propertyName,
      previous_status: null,
      new_status: "To do",
    }, { database: client });
  }
}

export async function checkAvailability(propertyId, startsAt, propertySource = "CRM", { database = pool } = {}) {
  if (propertySource === "CRM") {
    const propertyResult = await database.query(
      "SELECT id FROM properties WHERE id = $1 AND archived_at IS NULL",
      [propertyId],
    );
    if (!propertyResult.rowCount) return { available: false, reason: "Property is no longer listed." };
  }
  const conflict = await database.query(
    `SELECT EXISTS (
       SELECT 1 FROM site_visits
       WHERE property_source = $1 AND source_property_id = $2
         AND status NOT IN ('Cancelled', 'Completed', 'Rescheduled')
         AND starts_at < $3::timestamptz + INTERVAL '1 hour'
         AND starts_at + INTERVAL '1 hour' > $3::timestamptz
     ) AS booked`,
    [propertySource, propertyId, new Date(startsAt).toISOString()],
  );
  if (!conflict.rows[0].booked) return { available: true, alternatives: [] };
  const alternatives = await database.query(
    `WITH candidates AS (
      SELECT $3::timestamptz + step * INTERVAL '1 hour' AS starts_at
      FROM generate_series(-3, 3) AS offsets(step)
       WHERE step <> 0
     )
     SELECT candidates.starts_at
     FROM candidates
     WHERE candidates.starts_at > NOW()
       AND (candidates.starts_at AT TIME ZONE 'Asia/Kolkata')::date
           = ($3::timestamptz AT TIME ZONE 'Asia/Kolkata')::date
       AND NOT EXISTS (
         SELECT 1 FROM site_visits
         WHERE property_source = $1 AND source_property_id = $2
           AND status NOT IN ('Cancelled', 'Completed', 'Rescheduled')
           AND starts_at < candidates.starts_at + INTERVAL '1 hour'
           AND starts_at + INTERVAL '1 hour' > candidates.starts_at
       )
     ORDER BY ABS(EXTRACT(EPOCH FROM (candidates.starts_at - $3::timestamptz))), candidates.starts_at
     LIMIT 5`,
    [propertySource, propertyId, new Date(startsAt).toISOString()],
  );
  return {
    available: false,
    alternatives: alternatives.rows.map((row) => new Date(row.starts_at).toISOString()),
  };
}

export async function requestSiteVisitAssistance(reference, bookingToken, question, { database = pool } = {}) {
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const visitResult = await client.query(
      `SELECT v.id, v.lead_id, v.property_id, v.property_source, v.source_property_id,
              v.property_snapshot, v.starts_at, v.timezone, v.conversation_id,
              v.customer_chat_token_hash, v.chat_requested_at,
              l.customer_name, l.phone, l.email,
              COALESCE(p.name, v.property_snapshot->>'property_name') AS property_name,
              COALESCE(p.location, v.property_snapshot->>'location', '') AS location,
              COALESCE(p.city, '') AS city
       FROM site_visits v
       JOIN leads l ON l.id = v.lead_id
       LEFT JOIN properties p ON p.id = v.property_id
       WHERE 'SCX-' || UPPER(SUBSTRING(REPLACE(v.id::text, '-', ''), 1, 20)) = $1
       FOR UPDATE OF v`,
      [reference],
    );
    if (!visitResult.rowCount || !visitResult.rows[0].conversation_id || !visitResult.rows[0].customer_chat_token_hash) {
      throw new HttpError(404, "Booking not found.", "BOOKING_NOT_FOUND");
    }

    const visit = visitResult.rows[0];
    const tokenHash = createHash("sha256").update(bookingToken).digest();
    const storedHash = Buffer.from(visit.customer_chat_token_hash, "hex");
    if (storedHash.length !== tokenHash.length || !timingSafeEqual(storedHash, tokenHash)) {
      throw new HttpError(401, "The booking token is invalid.", "UNAUTHENTICATED");
    }

    if (visit.chat_requested_at) {
      const existing = await client.query(
        `SELECT id::text, additional_question, response_deadline_at, response_status,
                first_response_at, sla_met, assigned_to, created_at
         FROM notifications
         WHERE kind = 'customer_assistance' AND site_visit_id = $1
           AND acknowledged_at IS NULL
           AND response_status IS DISTINCT FROM 'Resolved'`,
        [visit.id],
      );
      if (existing.rowCount) {
        await client.query("COMMIT");
        return { ...existing.rows[0], conversation_id: visit.conversation_id, duplicate: true };
      }
    }

    await client.query(
      `UPDATE conversations
       SET control_mode = 'human',
           control_version = control_version + CASE WHEN control_mode = 'human' THEN 0 ELSE 1 END,
           waiting_for_employee = TRUE,
           updated_at = NOW()
       WHERE id = $1`,
      [visit.conversation_id],
    );
    await client.query(
      `INSERT INTO chat_messages (conversation_id, role, sender_name, content)
       VALUES ($1, 'customer', $2, $3)`,
      [visit.conversation_id, visit.customer_name, question],
    );
    await client.query(
      "UPDATE site_visits SET chat_requested_at = COALESCE(chat_requested_at, NOW()) WHERE id = $1",
      [visit.id],
    );
    const notification = await client.query(
      `INSERT INTO notifications (
         kind, channel, title, body, lead_id, conversation_id, site_visit_id,
         additional_question, response_deadline_at, response_status
       ) VALUES (
         'customer_assistance', 'live_chat', 'New Team Chat Request',
         $1, $2, $3, $4, $1, NOW() + INTERVAL '2 minutes', 'Pending'
       )
       ON CONFLICT (site_visit_id)
       WHERE kind = 'customer_assistance'
         AND acknowledged_at IS NULL
         AND response_status IS DISTINCT FROM 'Resolved'
       DO NOTHING
       RETURNING id::text, additional_question, response_deadline_at, response_status,
                 first_response_at, sla_met, assigned_to, created_at`,
      [question, visit.lead_id, visit.conversation_id, visit.id],
    );
    let result = notification.rows[0];
    if (!result) {
      const existing = await client.query(
        `SELECT id::text, additional_question, response_deadline_at, response_status,
                first_response_at, sla_met, assigned_to, created_at
         FROM notifications
         WHERE kind = 'customer_assistance' AND site_visit_id = $1
           AND acknowledged_at IS NULL
           AND response_status IS DISTINCT FROM 'Resolved'`,
        [visit.id],
      );
      result = existing.rows[0];
    }
    if (!result) throw new Error("The employee assistance notification could not be persisted.");
    await client.query("COMMIT");
    if (notification.rowCount) {
      emitNotificationEvent("notification:created", {
        notificationId: result.id,
        channel: "live_chat",
        kind: "customer_assistance",
      });
    }
    return { ...result, conversation_id: visit.conversation_id, duplicate: false };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
