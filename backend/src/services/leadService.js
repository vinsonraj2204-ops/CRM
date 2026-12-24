import { randomUUID } from "node:crypto";
import { pool } from "../db/pool.js";
import { HttpError } from "../errors.js";

const customerPhoneDigitsSql = `REGEXP_REPLACE(
  COALESCE(NULLIF(phone, ''), NULLIF(phone_normalized, ''), ''),
  '[^0-9]', '', 'g'
)`;
const customerEmailNormalizedSql = "LOWER(BTRIM(COALESCE(NULLIF(email_normalized, ''), email, '')))";

function customerPhoneTailMatchSql(position) {
  return `RIGHT(${customerPhoneDigitsSql}, 10) = $${position}`;
}

function normalizePhone(phone) {
  return phone.replace(/\D/g, "");
}

function normalizeCustomerName(name) {
  const normalized = typeof name === "string" ? name.trim() : "";
  const genericNames = new Set([
    "new customer",
    "customer inquiry",
    "customer enquiry",
    "anonymous customer",
    "anonymous",
  ]);
  if (!normalized || genericNames.has(normalized.toLowerCase()) || normalized.length < 2) {
    return null;
  }
  return normalized.slice(0, 160);
}

async function upsertCustomer(data, client, { preserveSource = false } = {}) {
  const customerName = normalizeCustomerName(data.customer_name);
  const phone = data.phone?.trim() || null;
  const phoneNormalized = phone ? normalizePhone(phone) || null : null;
  const nationalMobile = phone ? normalizeIndianMobile(phone) : null;
  const email = data.email?.trim().toLowerCase() || null;
  const conditions = [];
  const values = [];
  if (phoneNormalized) {
    values.push(phoneNormalized);
    const phonePosition = values.length;
    if (nationalMobile) {
      values.push(nationalMobile);
      conditions.push(
        `(phone_normalized = $${phonePosition} OR ${customerPhoneTailMatchSql(values.length)})`,
      );
    } else {
      conditions.push(`phone_normalized = $${phonePosition}`);
    }
  }
  if (email) {
    values.push(email);
    conditions.push(`${customerEmailNormalizedSql} = $${values.length}`);
  }
  if (!conditions.length) return null;
  const existing = await client.query(
    `SELECT id FROM customers WHERE ${conditions.join(" OR ")}
     ORDER BY created_at ASC FOR UPDATE`,
    values,
  );
  const existingCustomerIds = [...new Set(existing.rows.map((row) => row.id))];
  if (existingCustomerIds.length > 1) {
    console.warn("Customer upsert identity conflict.", {
      stage: "customer_upsert",
      errorCode: "CUSTOMER_IDENTITY_CONFLICT",
      matchingCustomerCount: existingCustomerIds.length,
    });
    throw new HttpError(
      409,
      "The phone number and email address match different CRM customers. Verify the contact details or ask an administrator to reconcile the records; no customer records were merged or overwritten.",
      "CUSTOMER_IDENTITY_CONFLICT",
    );
  }
  if (existingCustomerIds.length === 1) {
    const result = await client.query(
      `UPDATE customers SET
         full_name = CASE WHEN $2::text IS NOT NULL THEN $2::text ELSE full_name END,
         phone = COALESCE(NULLIF($3::text,''), phone),
         phone_normalized = COALESCE(NULLIF($4::text,''), phone_normalized),
         email = COALESCE(NULLIF($5::text,''), email),
         email_normalized = COALESCE(NULLIF($6::text,''), email_normalized),
         budget = COALESCE($7::numeric, budget),
         interested_property_id = COALESCE($8::uuid, interested_property_id),
         preferred_location = COALESCE(NULLIF($9::text,''), preferred_location),
         customer_type = COALESCE(NULLIF($10::text,''), customer_type),
         source = CASE
           WHEN $12::boolean THEN source
           WHEN $11::text <> '' THEN $11::text
           ELSE source
         END,
         updated_at = NOW()
       WHERE id = $1
       RETURNING id, full_name, phone, email, budget, interested_property_id,
                 preferred_location, customer_type, source, status, created_at, updated_at`,
      [
        existingCustomerIds[0],
        customerName,
        phone || "",
        phoneNormalized || "",
        email || "",
        email || "",
        data.budget ?? null,
        data.property_id || null,
        data.requirements?.location || data.requirements?.preferred_location || "",
        data.requirements?.customer_type || data.requirements?.interest_type || "",
        data.source || "AI Agent",
        preserveSource,
      ],
    );
    return result.rows[0];
  }
  const result = await client.query(
    `INSERT INTO customers (
       id, full_name, phone, phone_normalized, email, email_normalized,
       budget, customer_type, interested_property_id, preferred_location, source, status
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'New')
     ON CONFLICT DO NOTHING
     RETURNING id, full_name, phone, email, budget, interested_property_id,
               preferred_location, customer_type, source, status, created_at, updated_at`,
    [
      randomUUID(),
      customerName || "Name not provided",
      phone,
      phoneNormalized,
      email,
      email,
      data.budget ?? null,
      data.requirements?.customer_type || data.requirements?.interest_type || null,
      data.property_id || null,
      data.requirements?.location || data.requirements?.preferred_location || null,
      data.source || "AI Agent",
    ],
  );
  if (result.rowCount) return result.rows[0];
  const duplicate = await client.query(
    `SELECT id, full_name, phone, email, budget, interested_property_id,
            preferred_location, customer_type, source, status, created_at, updated_at
     FROM customers WHERE ${conditions.join(" OR ")}
     ORDER BY created_at ASC`,
    values,
  );
  const duplicateCustomerIds = [...new Set(duplicate.rows.map((row) => row.id))];
  if (duplicateCustomerIds.length > 1) {
    console.warn("Customer upsert identity conflict after insert race.", {
      stage: "customer_upsert",
      errorCode: "CUSTOMER_IDENTITY_CONFLICT",
      matchingCustomerCount: duplicateCustomerIds.length,
    });
    throw new HttpError(
      409,
      "The phone number and email address match different CRM customers. Verify the contact details or ask an administrator to reconcile the records; no customer records were merged or overwritten.",
      "CUSTOMER_IDENTITY_CONFLICT",
    );
  }
  return duplicate.rows[0] || null;
}

function normalizeIndianMobile(phone) {
  let digits = normalizePhone(phone || "");
  if (digits.startsWith("0091") && digits.length === 14) digits = digits.slice(4);
  else if (digits.startsWith("91") && digits.length === 12) digits = digits.slice(2);
  else if (digits.startsWith("0") && digits.length === 11) digits = digits.slice(1);
  return digits.length === 10 && /^[6-9]\d{9}$/.test(digits) ? digits : null;
}

async function findBookingContactCustomers(
  client,
  { phoneNormalized, nationalMobile, emailNormalized },
) {
  const result = await client.query(
    `SELECT id,
            ($1::text IS NOT NULL AND (
              phone_normalized = $1
              OR ($3::text IS NOT NULL AND ${customerPhoneTailMatchSql(3)})
            )) AS phone_match,
            ($2::text IS NOT NULL AND ${customerEmailNormalizedSql} = $2) AS email_match
     FROM customers
     WHERE (
       ($1::text IS NOT NULL AND phone_normalized = $1)
       OR ($2::text IS NOT NULL AND ${customerEmailNormalizedSql} = $2)
       OR ($3::text IS NOT NULL AND ${customerPhoneTailMatchSql(3)})
     )
     ORDER BY created_at ASC
     FOR UPDATE`,
    [phoneNormalized, emailNormalized, nationalMobile],
  );
  return result.rows;
}

export async function syncLeadContactForBooking(id, data, { client = pool } = {}) {
  const leadResult = await client.query(
    "SELECT id, customer_id FROM leads WHERE id = $1 FOR UPDATE",
    [id],
  );
  if (!leadResult.rowCount) throw new HttpError(404, "Lead not found.", "LEAD_NOT_FOUND");

  const lead = leadResult.rows[0];
  const customerName = normalizeCustomerName(data.customer_name);
  const phone = typeof data.phone === "string" ? data.phone.trim() : "";
  const phoneNormalized = phone ? normalizePhone(phone) || null : null;
  const nationalMobile = phone ? normalizeIndianMobile(phone) : null;
  const email = typeof data.email === "string" ? data.email.trim().toLowerCase() : "";
  const emailNormalized = email || null;
  let customerId = lead.customer_id || null;

  const matchingCustomers = await findBookingContactCustomers(client, {
    phoneNormalized,
    nationalMobile,
    emailNormalized,
  });
  const phoneCustomerIds = [...new Set(
    matchingCustomers.filter((row) => row.phone_match).map((row) => row.id),
  )];
  const emailCustomerIds = [...new Set(
    matchingCustomers.filter((row) => row.email_match).map((row) => row.id),
  )];
  const matchedCustomerIds = [...new Set([...phoneCustomerIds, ...emailCustomerIds])];
  const identityConflictMessage = "The phone number and email address match different CRM customers. Verify the contact details or ask an administrator to reconcile the records; no customer records were merged or overwritten.";

  if (phoneCustomerIds.length > 1 || emailCustomerIds.length > 1) {
    console.warn("Site-visit booking customer identity is ambiguous.", {
      stage: "customer_identity_resolution",
      errorCode: "CUSTOMER_IDENTITY_AMBIGUOUS",
      phoneMatchCount: phoneCustomerIds.length,
      emailMatchCount: emailCustomerIds.length,
    });
    throw new HttpError(
      409,
      "The booking contact details match multiple CRM customers. Verify the contact details or ask an administrator to reconcile the records; no customer records were merged or overwritten.",
      "CUSTOMER_IDENTITY_AMBIGUOUS",
    );
  }
  if (phoneCustomerIds.length && emailCustomerIds.length
    && phoneCustomerIds[0] !== emailCustomerIds[0]) {
    console.warn("Site-visit booking customer identity conflict.", {
      stage: "customer_identity_resolution",
      errorCode: "CUSTOMER_IDENTITY_CONFLICT",
      phoneMatchCount: phoneCustomerIds.length,
      emailMatchCount: emailCustomerIds.length,
      identifiersMatchSameCustomer: false,
    });
    throw new HttpError(
      409,
      identityConflictMessage,
      "CUSTOMER_IDENTITY_CONFLICT",
    );
  }
  const matchedCustomerId = matchedCustomerIds[0] || null;
  if (customerId && matchedCustomerId && customerId !== matchedCustomerId) {
    console.warn("Site-visit booking customer identity conflict.", {
      stage: "customer_identity_resolution",
      errorCode: "BOOKING_CUSTOMER_LINK_CONFLICT",
      phoneMatchCount: phoneCustomerIds.length,
      emailMatchCount: emailCustomerIds.length,
      linkedCustomerMatched: false,
    });
    throw new HttpError(
      409,
      "The booking contact details do not match the CRM customer linked to this conversation. Verify the details or ask an administrator to reconcile the records; no customer records were merged or overwritten.",
      "BOOKING_CUSTOMER_LINK_CONFLICT",
    );
  }
  if (!customerId && matchedCustomerId) {
    customerId = matchedCustomerId;
  } else if (!customerId && (phoneNormalized || emailNormalized)) {
    const customer = await upsertCustomer({
      ...data,
      customer_name: customerName,
      phone,
      email,
    }, client);
    customerId = customer?.id || null;
  }

  if (customerId) {
    const customerUpdate = await client.query(
      `UPDATE customers SET
         full_name = COALESCE($2::text, full_name),
         phone = COALESCE(NULLIF($3::text, ''), phone),
         phone_normalized = COALESCE(NULLIF($4::text, ''), phone_normalized),
         email = COALESCE(NULLIF($5::text, ''), email),
         email_normalized = COALESCE(NULLIF($6::text, ''), email_normalized),
         updated_at = NOW()
       WHERE id = $1
       RETURNING id`,
      [customerId, customerName, phone, phoneNormalized || "", email, emailNormalized || ""],
    );
    if (!customerUpdate.rowCount) {
      throw new HttpError(409, "The linked CRM customer could not be updated.", "CUSTOMER_NOT_FOUND");
    }
  }

  const updatedLead = await client.query(
    `UPDATE leads SET
       customer_id = COALESCE(customer_id, $2::uuid),
       customer_name = COALESCE($3::text, customer_name),
       phone = COALESCE(NULLIF($4::text, ''), phone),
       phone_normalized = COALESCE(NULLIF($5::text, ''), phone_normalized),
       email = COALESCE(NULLIF($6::text, ''), email),
       email_normalized = COALESCE(NULLIF($7::text, ''), email_normalized),
       updated_at = NOW()
     WHERE id = $1
     RETURNING id, customer_name, phone, email, property_id, source, status, budget,
               requirements, notes, created_at, updated_at`,
    [id, customerId, customerName, phone, phoneNormalized || "", email, emailNormalized || ""],
  );
  return updatedLead.rows[0] || null;
}

export async function upsertLead(data, client = pool, options = {}) {
  const forceCreate = options.forceCreate === true;
  const preserveSource = options.preserveSource === true;
  const skipCustomerUpsert = options.skipCustomerUpsert === true;
  const suppressNewLeadNotification = options.suppressNewLeadNotification === true;
  const customerName = normalizeCustomerName(data.customer_name);
  const customer = skipCustomerUpsert ? null : await upsertCustomer(data, client, { preserveSource });
  const phone = data.phone?.trim() || null;
  const phoneNormalized = phone ? normalizePhone(phone) || null : null;
  const emailNormalized = data.email?.trim().toLowerCase() || null;
  const hasRequirementsAndBudget = data.budget !== null
    && data.budget !== undefined
    && Object.keys(data.requirements || {}).length > 0;
  const requestedStatus = data.status || "New";
  const initialStatus = hasRequirementsAndBudget && ["New", "Contacted"].includes(requestedStatus)
    ? "Qualified"
    : requestedStatus;
  const identity = data.identity;
  const matchClauses = [];
  const matchValues = [];
  const addMatch = (clause, value) => {
    matchValues.push(value);
    matchClauses.push(clause.replace("?", `$${matchValues.length}`));
  };
  if (identity?.channel && identity?.external_id) {
    matchValues.push(identity.channel, identity.external_id);
    matchClauses.push(`EXISTS (
      SELECT 1 FROM lead_identities i
      WHERE i.lead_id = leads.id AND i.channel = $${matchValues.length - 1}
        AND i.external_id = $${matchValues.length}
    )`);
  } else {
    if (phoneNormalized) addMatch("phone_normalized = ?", phoneNormalized);
    if (emailNormalized) addMatch("email_normalized = ?", emailNormalized);
  }
  if (!matchClauses.length) throw new Error("A lead requires a phone, email, or stable channel identity.");
  const existing = forceCreate
    ? { rowCount: 0, rows: [] }
    : await client.query(
        `SELECT id FROM leads WHERE ${matchClauses.join(" OR ")}
         ORDER BY created_at ASC LIMIT 1 FOR UPDATE`,
        matchValues,
      );

  if (existing.rowCount) {
    const result = await client.query(
      `UPDATE leads SET
         customer_name = CASE
           WHEN $2::text IS NOT NULL THEN $2::text
             WHEN customer_name IN ('New customer', 'Customer Inquiry', 'Customer Enquiry', 'Anonymous Customer', 'Name not provided')
               THEN COALESCE(NULLIF($2::text, ''), 'Name not provided')
           ELSE customer_name
         END,
         phone = COALESCE(NULLIF($3::text, ''), phone),
         phone_normalized = COALESCE(NULLIF($4::text, ''), phone_normalized),
         email = COALESCE(NULLIF($5::text, ''), email),
         email_normalized = COALESCE(NULLIF($6::text, ''), email_normalized),
         property_id = COALESCE($7::uuid, property_id),
         customer_id = COALESCE($14::uuid, customer_id),
         source = CASE
           WHEN $15::boolean THEN source
           WHEN $8::text IN ('AI Agent', 'Telegram') THEN $8::text
           ELSE source
         END,
         status = CASE
           WHEN $9::text IN ('Site Visit Scheduled', 'Site Visit') THEN $9::text
           WHEN $13 = TRUE AND status IN ('New', 'Contacted') THEN 'Qualified'
           ELSE status
         END,
         budget = COALESCE($10::numeric, budget),
         requirements = requirements || $11::jsonb,
         notes = CASE WHEN $12::text = '' THEN notes ELSE $12::text END,
         updated_at = NOW()
       WHERE id = $1
       RETURNING id, customer_name, phone, email, property_id, source, status, budget,
                 requirements, notes, created_at, updated_at`,
      [
        existing.rows[0].id, customerName, phone || "", phoneNormalized || "",
        data.email || "", emailNormalized || "", data.property_id || null, data.source || "CRM",
        requestedStatus, data.budget ?? null, JSON.stringify(data.requirements || {}),
        data.notes || "", hasRequirementsAndBudget,
        customer?.id || null,
        preserveSource,
      ],
    );
    if (identity?.channel && identity?.external_id) {
      await client.query(
        `INSERT INTO lead_identities (channel, external_id, lead_id, metadata)
         VALUES ($1,$2,$3,$4::jsonb)
         ON CONFLICT (channel, external_id) DO UPDATE
         SET lead_id = EXCLUDED.lead_id, metadata = lead_identities.metadata || EXCLUDED.metadata,
             updated_at = NOW()`,
        [identity.channel, identity.external_id, result.rows[0].id, JSON.stringify(identity.metadata || {})],
      );
    }
    return result.rows[0];
  }

  const result = await client.query(
    `INSERT INTO leads (
       id, customer_id, customer_name, phone, phone_normalized, email, email_normalized,
       property_id, source, status, budget, requirements, notes
     ) VALUES ($1::uuid,$13::uuid,$2::text,$3::text,$4::text,$5::text,$6::text,$7::uuid,$8::text,$9::text,$10::numeric,$11::jsonb,$12::text)
     ON CONFLICT DO NOTHING
     RETURNING id, customer_name, phone, email, property_id, source, status, budget,
               requirements, notes, created_at, updated_at`,
    [
      randomUUID(), customerName || "Name not provided", phone, phoneNormalized, emailNormalized,
      emailNormalized, data.property_id || null, data.source || "CRM", initialStatus,
      data.budget ?? null, JSON.stringify(data.requirements || {}), data.notes || "",
      customer?.id || null,
    ],
  );
  if (result.rowCount) {
    const lead = result.rows[0];
    if (identity?.channel && identity?.external_id) {
      await client.query(
        `INSERT INTO lead_identities (channel, external_id, lead_id, metadata)
         VALUES ($1,$2,$3,$4::jsonb)
         ON CONFLICT (channel, external_id) DO UPDATE
         SET lead_id = EXCLUDED.lead_id, metadata = lead_identities.metadata || EXCLUDED.metadata,
             updated_at = NOW()`,
        [identity.channel, identity.external_id, lead.id, JSON.stringify(identity.metadata || {})],
      );
    }
    if (!suppressNewLeadNotification) {
      await client.query(
        `INSERT INTO notifications (kind, channel, title, body, lead_id)
         VALUES ('new_lead', $1, $2, $3, $4)`,
        [
          identity?.channel || null,
          `New lead: ${lead.customer_name}`,
          data.notes || "A new customer lead was created.",
          lead.id,
        ],
      );
    }
    return lead;
  }

  const duplicate = await client.query(`SELECT id FROM leads WHERE ${matchClauses.join(" OR ")} ORDER BY created_at ASC LIMIT 1`, matchValues);
  if (!duplicate.rowCount) throw new Error("A lead uniqueness conflict could not be resolved.");
  return upsertLead(data, client, { ...options, forceCreate: false });
}

export async function listCustomers({ q = "", page = 1, limit = 100, database = pool } = {}) {
  const values = [];
  const conditions = [];
  if (q) {
    values.push(`%${q}%`);
    const position = values.length;
    conditions.push(`(c.full_name ILIKE $${position} OR c.phone ILIKE $${position}
      OR c.email ILIKE $${position} OR p.name ILIKE $${position})`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const count = await database.query(
    `SELECT COUNT(*)::int AS total FROM customers c
     LEFT JOIN properties p ON p.id = c.interested_property_id ${where}`,
    values,
  );
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 100));
  const pageValues = [...values, safeLimit, (safePage - 1) * safeLimit];
  const result = await database.query(
    `SELECT c.*, p.name AS interested_property_name,
            primary_lead.id AS primary_lead_id,
            primary_lead.email AS primary_lead_email,
            COUNT(l.id)::int AS lead_count
     FROM customers c
     LEFT JOIN properties p ON p.id = c.interested_property_id
     LEFT JOIN LATERAL (
       SELECT linked.id, linked.email FROM leads linked
       WHERE linked.customer_id = c.id
       ORDER BY linked.updated_at DESC, linked.id DESC
       LIMIT 1
     ) primary_lead ON TRUE
     LEFT JOIN leads l ON l.customer_id = c.id
     ${where}
     GROUP BY c.id, p.name, primary_lead.id, primary_lead.email
     ORDER BY c.created_at DESC, c.id
     LIMIT $${pageValues.length - 1} OFFSET $${pageValues.length}`,
    pageValues,
  );
  return {
    customers: result.rows.map((row) => ({
      ...row,
      budget: row.budget === null ? null : Number(row.budget),
    })),
    total: count.rows[0].total,
    page: safePage,
    limit: safeLimit,
  };
}

export async function createLead(data) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const lead = await upsertLead(data, client);
    await client.query("COMMIT");
    return lead;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function listLeads({ q = "", status = "", page = 1, limit = 50, database = pool } = {}) {
  const conditions = [];
  const values = [];
  if (q) {
    values.push(`%${q}%`);
    conditions.push(`(l.customer_name ILIKE $${values.length} OR l.email ILIKE $${values.length} OR l.phone ILIKE $${values.length} OR p.name ILIKE $${values.length})`);
  }
  if (status) {
    values.push(status);
    conditions.push(`l.status = $${values.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const countResult = await database.query(
    `SELECT COUNT(*)::int AS total FROM leads l LEFT JOIN properties p ON p.id = l.property_id ${where}`,
    values,
  );
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 50));
  const pageValues = [...values, safeLimit, (safePage - 1) * safeLimit];
  const result = await database.query(
    `SELECT l.id, l.customer_id, l.customer_name, l.phone, l.email, l.property_id,
           COALESCE(p.name, l.requirements->'site_visit'->'property_snapshot'->>'property_name') AS property_name,
           COALESCE(p.location, l.requirements->'site_visit'->'property_snapshot'->>'location') AS property_location,
           COALESCE(p.city, l.requirements->'site_visit'->'property_snapshot'->>'city') AS property_city,
           COALESCE(p.property_type, l.requirements->>'property_type',
                    l.requirements->'site_visit'->'property_snapshot'->>'property_type') AS property_type,
           COALESCE(p.price, NULLIF(l.requirements->'site_visit'->'property_snapshot'->>'price', '')::numeric) AS property_price,
           l.assigned_to, l.assigned_at,
           CASE WHEN COALESCE(l.assigned_to, lead_owner.user_id) IS NULL
             THEN 'unassigned' ELSE 'assigned' END AS assignment_status,
           assignee.display_name AS assigned_to_name,
           visit.id AS site_visit_id,
           ('SV-' || UPPER(SUBSTRING(REPLACE(visit.id::text, '-', ''), 1, 12))) AS site_visit_reference,
           visit.status AS site_visit_status,
           visit.starts_at AS site_visit_starts_at,
           reservation.id AS property_reservation_id,
           ('PR-' || UPPER(SUBSTRING(REPLACE(reservation.id::text, '-', ''), 1, 12))) AS property_reservation_reference,
           reservation.status AS property_reservation_status,
           reservation.reservation_date,
           reserved_property.name AS reserved_property_name,
           booked_deal.id AS booked_deal_id,
           booked_deal.stage AS booked_deal_status,
           booked_deal.property_name AS booked_deal_property_name,
           l.source, l.status, l.budget, l.requirements, l.notes, l.created_at, l.updated_at
     FROM leads l
     LEFT JOIN properties p ON p.id = l.property_id
     LEFT JOIN LATERAL (
       SELECT v.id, v.status, v.starts_at
       FROM site_visits v
       JOIN leads visit_lead ON visit_lead.id = v.lead_id
       WHERE visit_lead.id = l.id
          OR (l.customer_id IS NOT NULL AND visit_lead.customer_id = l.customer_id)
       ORDER BY v.created_at DESC, v.id DESC
       LIMIT 1
     ) visit ON TRUE
     LEFT JOIN LATERAL (
       SELECT r.id, r.status, r.reservation_date, r.property_id
       FROM property_reservations r
       JOIN leads reservation_lead ON reservation_lead.id = r.lead_id
       WHERE reservation_lead.id = l.id
          OR (l.customer_id IS NOT NULL AND reservation_lead.customer_id = l.customer_id)
       ORDER BY r.updated_at DESC, r.created_at DESC, r.id DESC
       LIMIT 1
     ) reservation ON TRUE
     LEFT JOIN properties reserved_property ON reserved_property.id = reservation.property_id
     LEFT JOIN LATERAL (
       SELECT d.id, d.stage,
              COALESCE(deal_property.name, d.property_name) AS property_name
       FROM deals d
       JOIN leads deal_lead ON deal_lead.id = d.lead_id
       LEFT JOIN properties deal_property ON deal_property.id = d.property_id
       WHERE (deal_lead.id = l.id
          OR (l.customer_id IS NOT NULL AND deal_lead.customer_id = l.customer_id))
         AND d.archived_at IS NULL
         AND LOWER(BTRIM(d.stage)) IN ('booked', 'won', 'closed won')
       ORDER BY d.updated_at DESC, d.created_at DESC, d.id DESC
       LIMIT 1
     ) booked_deal ON TRUE
     LEFT JOIN LATERAL (
       SELECT assignments.user_id
       FROM (
         SELECT v.assigned_to AS user_id, v.updated_at AS changed_at
         FROM site_visits v WHERE v.lead_id = l.id AND v.assigned_to IS NOT NULL
         UNION ALL
         SELECT r.assigned_to, r.updated_at
         FROM property_reservations r WHERE r.lead_id = l.id AND r.assigned_to IS NOT NULL
         UNION ALL
         SELECT COALESCE(d.assigned_to, d.created_by), d.updated_at
         FROM deals d WHERE d.lead_id = l.id AND d.archived_at IS NULL AND COALESCE(d.assigned_to, d.created_by) IS NOT NULL
       ) assignments
       ORDER BY assignments.changed_at DESC
       LIMIT 1
     ) lead_owner ON TRUE
     LEFT JOIN users assignee ON assignee.id = COALESCE(l.assigned_to, lead_owner.user_id)
     ${where} ORDER BY l.updated_at DESC, l.created_at DESC, l.id DESC
     LIMIT $${pageValues.length - 1} OFFSET $${pageValues.length}`,
    pageValues,
  );
  return {
    leads: result.rows.map((row) => ({
      ...row,
      budget: row.budget === null ? null : Number(row.budget),
      property_price: row.property_price === null ? null : Number(row.property_price),
    })),
    count: result.rowCount,
    total: countResult.rows[0].total,
    page: safePage,
    limit: safeLimit,
  };
}

export async function updateLead(id, data, { client = pool } = {}) {
  const values = [id];
  const assignments = [];
  const assign = (column, value, cast = "") => {
    values.push(value);
    assignments.push(`${column} = $${values.length}${cast}`);
  };

  if (Object.hasOwn(data, "customer_name")) {
    assign("customer_name", normalizeCustomerName(data.customer_name) || "Name not provided");
  }
  if (Object.hasOwn(data, "phone")) {
    const phone = data.phone.trim();
    assign("phone", phone);
    assign("phone_normalized", normalizePhone(phone));
  }
  if (Object.hasOwn(data, "email")) {
    const email = data.email.trim().toLowerCase() || null;
    assign("email", email);
    assign("email_normalized", email);
  }
  if (Object.hasOwn(data, "property_id")) assign("property_id", data.property_id);
  if (Object.hasOwn(data, "source")) assign("source", data.source);
  if (Object.hasOwn(data, "status")) assign("status", data.status);
  if (Object.hasOwn(data, "budget")) assign("budget", data.budget);
  if (Object.hasOwn(data, "requirements")) assign("requirements", JSON.stringify(data.requirements), "::jsonb");
  if (Object.hasOwn(data, "notes")) assign("notes", data.notes);

  if (!assignments.length) throw new HttpError(400, "Provide at least one field to update.", "EMPTY_UPDATE");

  try {
    const updated = await client.query(
      `UPDATE leads SET ${assignments.join(", ")}, updated_at = NOW()
       WHERE id = $1 RETURNING id`,
      values,
    );
    if (!updated.rowCount) return null;
    const result = await client.query(
      `SELECT l.id, l.customer_name, l.phone, l.email, l.property_id,
              COALESCE(p.name, l.requirements->'site_visit'->'property_snapshot'->>'property_name') AS property_name,
              COALESCE(p.location, l.requirements->'site_visit'->'property_snapshot'->>'location') AS property_location,
              COALESCE(p.property_type, l.requirements->>'property_type',
                       l.requirements->'site_visit'->'property_snapshot'->>'property_type') AS property_type,
              l.source, l.status, l.budget, l.requirements, l.notes, l.created_at, l.updated_at
       FROM leads l LEFT JOIN properties p ON p.id = l.property_id
       WHERE l.id = $1`,
      [id],
    );
    const lead = result.rows[0];
    return { ...lead, budget: lead.budget === null ? null : Number(lead.budget) };
  } catch (error) {
    if (error?.code === "23505") {
      throw new HttpError(409, "That phone number or email already belongs to another lead.", "LEAD_CONTACT_CONFLICT");
    }
    throw error;
  }
}
