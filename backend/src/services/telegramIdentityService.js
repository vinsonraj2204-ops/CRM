import { createHash, randomUUID } from "node:crypto";
import { pool } from "../db/pool.js";
import { HttpError } from "../errors.js";
import { recordActivity } from "./activityService.js";
import { upsertLead } from "./leadService.js";
import { stableConversationId } from "./conversationIdentity.js";

export function normalizeTelegramPhone(value) {
  let digits = String(value || "").replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  while (digits.length > 10 && digits.startsWith("0")) digits = digits.slice(1);
  return digits;
}

export function normalizeTelegramMobileE164(value) {
  const raw = String(value || "").trim();
  if (!/^(?:\+|00)?[\d\s().-]+$/.test(raw)) return null;
  const digits = normalizeTelegramPhone(value);
  return /^[6-9]\d{9}$/.test(digits) ? `+91${digits}` : null;
}

function normalizedPhoneSql(expression) {
  const digits = `REGEXP_REPLACE(COALESCE(${expression}, ''), '[^0-9]', '', 'g')`;
  return `CASE
    WHEN ${digits} LIKE '0091%' THEN SUBSTRING(${digits} FROM 5)
    WHEN LENGTH(${digits}) = 12 AND LEFT(${digits}, 2) = '91' THEN SUBSTRING(${digits} FROM 3)
    WHEN LENGTH(${digits}) = 11 AND LEFT(${digits}, 1) = '0' THEN SUBSTRING(${digits} FROM 2)
    ELSE ${digits}
  END`;
}

function normalizedIdentityValue(value) {
  return String(value || "").trim().replace(/\s+/g, " ").toLowerCase();
}

function selectPhoneMatch(rows, { customerName, customerEmail } = {}) {
  if (rows.length <= 1) return rows[0] || null;

  const expectedEmail = normalizedIdentityValue(customerEmail);
  const expectedName = normalizedIdentityValue(customerName);
  if (expectedEmail) {
    const emailMatches = rows.filter((row) => (
      [row.email, row.customer_email].some(
        (email) => normalizedIdentityValue(email) === expectedEmail,
      )
    ));
    if (emailMatches.length === 1) return emailMatches[0];
    if (emailMatches.length > 1 && expectedName) {
      const emailAndNameMatches = emailMatches.filter((row) => (
        [row.customer_name, row.customer_full_name, row.full_name].some(
          (name) => normalizedIdentityValue(name) === expectedName,
        )
      ));
      if (emailAndNameMatches.length === 1) return emailAndNameMatches[0];
      if (emailAndNameMatches.length > 1) {
        const customerIds = new Set(
          emailAndNameMatches.map((row) => row.customer_id).filter(Boolean),
        );
        if (
          customerIds.size === 1
          && emailAndNameMatches.every(
            (row) => row.customer_id === [...customerIds][0],
          )
        ) {
          return emailAndNameMatches[0];
        }
      }
    }
  }

  if (expectedName) {
    const nameMatches = rows.filter((row) => (
      [row.customer_name, row.customer_full_name, row.full_name].some(
        (name) => normalizedIdentityValue(name) === expectedName,
      )
    ));
    if (nameMatches.length === 1) return nameMatches[0];
    if (nameMatches.length > 1) {
      const customerIds = new Set(nameMatches.map((row) => row.customer_id).filter(Boolean));
      if (customerIds.size === 1 && nameMatches.every((row) => row.customer_id === [...customerIds][0])) {
        return nameMatches[0];
      }
    }
  }

  const customerIds = new Set(rows.map((row) => row.customer_id).filter(Boolean));
  if (
    customerIds.size === 1
    && rows.every((row) => row.customer_id === [...customerIds][0])
  ) {
    return rows[0];
  }
  return null;
}

export async function findTelegramLeadCandidatesByName(name, { database = pool } = {}) {
  const result = await database.query(
    `SELECT l.id, l.customer_name,
            COALESCE(NULLIF(BTRIM(l.phone), ''), NULLIF(BTRIM(l.phone_normalized), ''),
                     NULLIF(BTRIM(c.phone), ''), NULLIF(BTRIM(c.phone_normalized), '')) AS phone,
            l.customer_id, l.created_at
     FROM leads l
     LEFT JOIN customers c ON c.id = l.customer_id
     WHERE LOWER(BTRIM(l.customer_name)) LIKE '%' || LOWER(BTRIM($1)) || '%'
        OR LOWER(BTRIM(COALESCE(c.full_name, ''))) LIKE '%' || LOWER(BTRIM($1)) || '%'
     ORDER BY l.created_at ASC
     LIMIT 20`,
    [name],
  );
  return result.rows;
}

async function findLeadByPhone(client, normalizedPhone) {
  const leadPhone = normalizedPhoneSql("l.phone");
  const normalizedLeadPhone = normalizedPhoneSql("l.phone_normalized");
  const customerPhone = normalizedPhoneSql("c.phone");
  const normalizedCustomerPhone = normalizedPhoneSql("c.phone_normalized");
  const result = await client.query(
    `SELECT l.id AS lead_id, l.customer_id, l.customer_name,
            c.full_name AS customer_full_name,
            l.email, c.email AS customer_email,
            l.phone AS lead_phone, c.phone AS customer_phone,
            COALESCE(NULLIF(BTRIM(l.phone), ''), NULLIF(BTRIM(l.phone_normalized), ''),
                     NULLIF(BTRIM(c.phone), ''), NULLIF(BTRIM(c.phone_normalized), '')) AS phone,
            COALESCE(l.email, c.email) AS resolved_email
     FROM leads l
     LEFT JOIN customers c ON c.id = l.customer_id
     WHERE ${leadPhone} = $1 OR ${normalizedLeadPhone} = $1
        OR ${customerPhone} = $1 OR ${normalizedCustomerPhone} = $1
     ORDER BY l.created_at ASC
     LIMIT 20
     FOR UPDATE OF l`,
    [normalizedPhone],
  );
  return result.rows;
}

async function findCustomerByPhone(client, normalizedPhone) {
  const phone = normalizedPhoneSql("c.phone");
  const phoneNormalized = normalizedPhoneSql("c.phone_normalized");
  const result = await client.query(
    `SELECT c.id, c.full_name, c.phone, c.email, c.created_at
     FROM customers c
     WHERE ${phone} = $1 OR ${phoneNormalized} = $1
    ORDER BY c.created_at ASC, c.id ASC
     LIMIT 20
     FOR UPDATE`,
    [normalizedPhone],
  );
  return result.rows;
}

function logAmbiguousPhoneMatches(source, matchCount) {
  console.warn("[TELEGRAM] Full-phone lookup matched multiple CRM records.", {
    source,
    matchCount,
  });
}

async function attachTelegramIdentity({
  client,
  chatId,
  conversationId,
  leadId,
  identityMetadata,
  linkedVia,
  allowVerifiedCustomerSwitch = false,
  now,
  customerName,
}) {
  const currentIdentity = await client.query(
    `SELECT lead_id, metadata FROM lead_identities
     WHERE channel = 'telegram' AND external_id = $1
     FOR UPDATE`,
    [String(chatId)],
  );
  const canSwitchVerifiedCustomer = allowVerifiedCustomerSwitch
    && [
      "phone_last4",
      "telegram_booking_lookup_phone_last4",
      "telegram_customer_full_phone",
      "telegram_booking_lookup_full_phone",
      "telegram_booking_lookup_phone_and_reference",
    ].includes(linkedVia);
  const existingVerifiedIdentity = await client.query(
    `SELECT external_id FROM lead_identities
     WHERE channel = 'telegram' AND lead_id = $1
       AND metadata->>'verified' = 'true' AND external_id <> $2
     LIMIT 1 FOR UPDATE`,
    [leadId, String(chatId)],
  );
  if (existingVerifiedIdentity.rowCount && !canSwitchVerifiedCustomer) {
    throw new HttpError(409, "This CRM record is already linked to another verified Telegram account.", "TELEGRAM_IDENTITY_CONFLICT");
  }

  const metadata = {
    ...identityMetadata,
    verified: true,
    verified_at: now.toISOString(),
    linked_via: linkedVia,
  };
  if (currentIdentity.rowCount && currentIdentity.rows[0].lead_id !== leadId) {
    if (currentIdentity.rows[0].metadata?.verified === true && !canSwitchVerifiedCustomer) {
      throw new HttpError(409, "This Telegram chat is already linked to a different verified CRM customer.", "TELEGRAM_IDENTITY_CONFLICT");
    }
    const oldLeadId = currentIdentity.rows[0].lead_id;
    const oldLead = await client.query(
      `SELECT l.id, l.customer_id, l.phone, l.phone_normalized,
              l.email, l.email_normalized, l.source,
              (SELECT COUNT(*)::int FROM lead_identities i WHERE i.lead_id = l.id) AS identity_count,
              EXISTS (SELECT 1 FROM property_reservations r WHERE r.lead_id = l.id) AS has_reservations,
              EXISTS (SELECT 1 FROM deals d WHERE d.lead_id = l.id) AS has_deals,
              EXISTS (SELECT 1 FROM site_visits v WHERE v.lead_id = l.id) AS has_site_visits,
              EXISTS (SELECT 1 FROM tasks t WHERE t.lead_id = l.id) AS has_tasks,
              EXISTS (SELECT 1 FROM calendar_events e WHERE e.lead_id = l.id) AS has_calendar_events
       FROM leads l
       WHERE l.id = $1
       FOR UPDATE OF l`,
      [oldLeadId],
    );
    const shadow = oldLead.rows[0];
    if (!shadow) {
      throw new HttpError(409, "The Telegram chat's current CRM record could not be safely relinked.", "TELEGRAM_IDENTITY_CONFLICT");
    }
    const canDeleteShadow = !shadow.customer_id
      && !shadow.phone
      && !shadow.phone_normalized
      && !shadow.email
      && !shadow.email_normalized
      && ["Telegram", "AI Agent"].includes(shadow.source)
      && Number(shadow.identity_count) === 1
      && !shadow.has_reservations
      && !shadow.has_deals
      && !shadow.has_site_visits
      && !shadow.has_tasks
      && !shadow.has_calendar_events;
    await client.query(
      "UPDATE conversations SET lead_id = $2, updated_at = NOW() WHERE id = $1 AND lead_id = $3",
      [conversationId || stableConversationId("telegram", String(chatId)), leadId, oldLeadId],
    );
    if (canDeleteShadow) {
      await client.query(
        "UPDATE notifications SET lead_id = $2 WHERE lead_id = $1",
        [oldLeadId, leadId],
      );
    } else {
      await client.query(
        "UPDATE notifications SET lead_id = $2 WHERE lead_id = $1 AND conversation_id = $3",
        [oldLeadId, leadId, conversationId || stableConversationId("telegram", String(chatId))],
      );
    }
    await client.query(
      `UPDATE lead_identities
       SET lead_id = $2, metadata = metadata || $3::jsonb, updated_at = NOW()
       WHERE channel = 'telegram' AND external_id = $1 AND lead_id = $4`,
      [String(chatId), leadId, JSON.stringify(metadata), oldLeadId],
    );
    if (canDeleteShadow) await client.query("DELETE FROM leads WHERE id = $1", [oldLeadId]);
  } else if (currentIdentity.rowCount) {
    await client.query(
      `UPDATE lead_identities
       SET metadata = metadata || $2::jsonb, updated_at = NOW()
       WHERE channel = 'telegram' AND external_id = $1 AND lead_id = $3`,
      [String(chatId), JSON.stringify(metadata), leadId],
    );
  } else {
    await client.query(
      `INSERT INTO lead_identities (channel, external_id, lead_id, metadata)
       VALUES ('telegram', $1, $2, $3::jsonb)`,
      [String(chatId), leadId, JSON.stringify(metadata)],
    );
  }
  await recordActivity({
    activity_key: `telegram_link:${chatId}:${leadId}`,
    employee_name: "Customer",
    action: "Linked via Telegram",
    module: "leads",
    record_id: leadId,
    customer_name: customerName,
  }, { database: client });
}

export async function linkTelegramIdentityToLead({
  chatId,
  conversationId,
  leadId,
  identityMetadata = {},
  linkedVia = "telegram_contact",
  allowVerifiedCustomerSwitch = false,
  database = pool,
  now = new Date(),
}) {
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const leadResult = await client.query(
      `SELECT l.id, l.customer_name, l.phone, l.email
       FROM leads l WHERE l.id = $1 FOR UPDATE`,
      [leadId],
    );
    if (!leadResult.rowCount) throw new HttpError(404, "CRM lead was not found.", "LEAD_NOT_FOUND");
    const lead = leadResult.rows[0];
    await attachTelegramIdentity({
      client,
      chatId,
      conversationId,
      leadId,
      identityMetadata,
      linkedVia,
      allowVerifiedCustomerSwitch,
      now,
      customerName: lead.customer_name,
    });
    await client.query("COMMIT");
    return {
      status: "linked",
      lead_id: lead.id,
      customer_name: lead.customer_name,
      phone: lead.phone,
      email: lead.email,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    if (error.code === "23505") {
      throw new HttpError(409, "This Telegram account or phone is already linked to another CRM record.", "TELEGRAM_IDENTITY_CONFLICT");
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function verifyTelegramCustomerPhone({
  chatId,
  conversationId,
  phone,
  customerName,
  customerEmail = null,
  identityMetadata = {},
  linkedVia = "telegram_contact",
  createIfMissing = true,
  database = pool,
  saveLead = upsertLead,
  now = new Date(),
}) {
  const e164Phone = normalizeTelegramMobileE164(phone);
  if (!e164Phone) {
    return { status: "invalid_phone" };
  }
  const normalizedPhone = normalizeTelegramPhone(phone);
  const client = await database.connect();
  try {
    await client.query("BEGIN");

    const leadMatches = await findLeadByPhone(client, normalizedPhone);
    const matchedLead = selectPhoneMatch(leadMatches, { customerName, customerEmail });
    if (leadMatches.length > 1 && !matchedLead) {
      logAmbiguousPhoneMatches("leads", leadMatches.length);
      await client.query("COMMIT");
      return { status: "ambiguous" };
    }
    if (matchedLead) {
      if (linkedVia === "phone_number") {
        await client.query("COMMIT");
        return {
          status: "linked",
          lead_id: matchedLead.lead_id,
          verified: false,
        };
      }
      const customerMatches = await findCustomerByPhone(client, normalizedPhone);
      const linkedCustomer = selectPhoneMatch(customerMatches, { customerName, customerEmail });
      if (customerMatches.length > 1 && !linkedCustomer) {
        logAmbiguousPhoneMatches("customers", customerMatches.length);
        await client.query("COMMIT");
        return { status: "ambiguous" };
      }
      if (matchedLead.customer_id && linkedCustomer && linkedCustomer.id !== matchedLead.customer_id) {
        logAmbiguousPhoneMatches("lead_customer_mismatch", 2);
        await client.query("COMMIT");
        return { status: "ambiguous" };
      }
      if (!matchedLead.customer_id && linkedCustomer) {
        await client.query(
          "UPDATE leads SET customer_id = $2, updated_at = NOW() WHERE id = $1 AND customer_id IS NULL",
          [matchedLead.lead_id, linkedCustomer.id],
        );
      }
      if (linkedVia !== "phone_number") {
        await attachTelegramIdentity({
          client,
          chatId,
          conversationId,
          leadId: matchedLead.lead_id,
          identityMetadata,
          linkedVia,
          now,
          customerName: matchedLead.customer_name,
        });
      }
      await client.query("COMMIT");
      return {
        status: "linked",
        lead_id: matchedLead.lead_id,
        customer_name: matchedLead.customer_name,
        phone: e164Phone,
        email: matchedLead.resolved_email || matchedLead.email || linkedCustomer?.email || null,
      };
    }

    const customerMatches = await findCustomerByPhone(client, normalizedPhone);
    const matchedCustomer = selectPhoneMatch(customerMatches, { customerName, customerEmail });
    if (customerMatches.length > 1 && !matchedCustomer) {
      logAmbiguousPhoneMatches("customers", customerMatches.length);
      await client.query("COMMIT");
      return { status: "ambiguous" };
    }
    if (matchedCustomer) {
      if (linkedVia === "phone_number") {
        await client.query("COMMIT");
        return { status: "existing_unverified" };
      }
      const existingLeadResult = await client.query(
        `SELECT id AS lead_id, customer_id, customer_name, phone, email
         FROM leads
         WHERE customer_id = $1
            OR (
              customer_id IS NULL
              AND NULLIF(BTRIM($2), '') IS NOT NULL
              AND LOWER(REGEXP_REPLACE(BTRIM(COALESCE(customer_name, '')), '[[:space:]]+', ' ', 'g'))
                = LOWER(REGEXP_REPLACE(BTRIM($2), '[[:space:]]+', ' ', 'g'))
            )
         ORDER BY (customer_id = $1) DESC, created_at ASC
         LIMIT 1
         FOR UPDATE`,
        [matchedCustomer.id, customerName || matchedCustomer.full_name || ""],
      );
      const existingLead = existingLeadResult.rows[0];
      if (existingLead) {
        if (!existingLead.customer_id) {
          await client.query(
            "UPDATE leads SET customer_id = $2, updated_at = NOW() WHERE id = $1 AND customer_id IS NULL",
            [existingLead.lead_id, matchedCustomer.id],
          );
        }
        await attachTelegramIdentity({
          client,
          chatId,
          conversationId,
          leadId: existingLead.lead_id,
          identityMetadata,
          linkedVia,
          now,
          customerName: existingLead.customer_name,
        });
        await client.query("COMMIT");
        return {
          status: "linked",
          lead_id: existingLead.lead_id,
          customer_name: existingLead.customer_name || matchedCustomer.full_name,
          phone: e164Phone,
          email: existingLead.email || matchedCustomer.email,
        };
      }
      const leadId = randomUUID();
      const name = customerName || matchedCustomer.full_name || "Name not provided";
      const inserted = await client.query(
        `INSERT INTO leads (id, customer_id, customer_name, phone, phone_normalized, email, email_normalized, source)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'Telegram')
         RETURNING id`,
        [
          leadId,
          matchedCustomer.id,
          name,
          e164Phone,
          normalizedPhone,
          matchedCustomer.email,
          matchedCustomer.email?.trim().toLowerCase() || null,
        ],
      );
      if (linkedVia !== "phone_number") {
        await attachTelegramIdentity({
          client,
          chatId,
          conversationId,
          leadId: inserted.rows[0].id,
          identityMetadata,
          linkedVia,
          now,
          customerName: name,
        });
      }
      await client.query("COMMIT");
      return {
        status: "linked",
        lead_id: inserted.rows[0].id,
        customer_name: name,
        phone: e164Phone,
        email: matchedCustomer.email,
      };
    }

    if (!createIfMissing) {
      await client.query("COMMIT");
      return { status: "unmatched" };
    }

    const isTypedPhone = linkedVia === "phone_number";
    const verified = !isTypedPhone;
    const leadData = {
      customer_name: customerName,
      phone: e164Phone,
      email: customerEmail,
      source: "Telegram",
      status: "New",
      requirements: {},
      notes: "",
    };
    if (!isTypedPhone) {
      leadData.identity = {
        channel: "telegram",
        external_id: String(chatId),
        metadata: {
          ...identityMetadata,
          verified,
          ...(verified ? { verified_at: now.toISOString() } : {}),
          linked_via: isTypedPhone ? "phone_number" : "telegram_contact_new_lead",
        },
      };
    }
    const lead = await saveLead(leadData, client);
    await client.query("COMMIT");
    return {
      status: "created",
      lead_id: lead.id,
      customer_name: lead.customer_name,
      phone: e164Phone,
      verified,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    if (error.code === "23505") {
      throw new HttpError(409, "This Telegram account or phone is already linked to another CRM record.", "TELEGRAM_IDENTITY_CONFLICT");
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function redeemTelegramCustomerLink({
  token,
  chatId,
  conversationId,
  identityMetadata = {},
  database = pool,
  now = new Date(),
}) {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(token)) {
    return { status: "not_found" };
  }
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const tokenResult = await client.query(
      `SELECT token_hash, lead_id, expires_at, used_at, telegram_chat_id, revoked_at
       FROM telegram_customer_link_tokens
       WHERE token_hash = $1
       FOR UPDATE`,
      [tokenHash],
    );
    const link = tokenResult.rows[0];
    if (!link || link.revoked_at || new Date(link.expires_at) <= now) {
      await client.query("ROLLBACK");
      return { status: "invalid" };
    }
    if (link.used_at) {
      if (link.telegram_chat_id === String(chatId)) {
        await client.query("COMMIT");
        return { status: "linked", lead_id: link.lead_id, already_linked: true };
      }
      await client.query("ROLLBACK");
      return { status: "invalid" };
    }
    await client.query(
      "SELECT id FROM leads WHERE id = $1 FOR UPDATE",
      [link.lead_id],
    );
    await attachTelegramIdentity({
      client,
      chatId,
      conversationId,
      leadId: link.lead_id,
      identityMetadata,
      linkedVia: "crm_customer_link",
      now,
      customerName: null,
    });
    await client.query(
      `UPDATE telegram_customer_link_tokens
       SET used_at = NOW(), telegram_chat_id = $2
       WHERE token_hash = $1`,
      [tokenHash, String(chatId)],
    );
    await client.query("COMMIT");
    return { status: "linked", lead_id: link.lead_id, already_linked: false };
  } catch (error) {
    await client.query("ROLLBACK");
    if (error.code === "23505") return { status: "conflict" };
    throw error;
  } finally {
    client.release();
  }
}

export async function createTelegramCustomerLinkAudit({ database = pool } = {}) {
  const digits = (expression) => `REGEXP_REPLACE(COALESCE(${expression}, ''), '[^0-9]', '', 'g')`;
  const normalized = (expression) => {
    const phone = digits(expression);
    return `CASE
      WHEN ${phone} LIKE '0091%' THEN SUBSTRING(${phone} FROM 5)
      WHEN LENGTH(${phone}) = 12 AND LEFT(${phone}, 2) = '91' THEN SUBSTRING(${phone} FROM 3)
      WHEN LENGTH(${phone}) = 11 AND LEFT(${phone}, 1) = '0' THEN SUBSTRING(${phone} FROM 2)
      ELSE ${phone}
    END`;
  };
  const counts = await database.query(
    `SELECT COUNT(DISTINCT c.id) FILTER (
              WHERE NULLIF(${digits("COALESCE(c.phone, c.phone_normalized)")}, '') IS NOT NULL
            )::int AS customers_with_phone,
            COUNT(DISTINCT c.id) FILTER (
              WHERE identity.metadata->>'verified' = 'true'
            )::int AS customers_linked_to_telegram
     FROM customers c
     LEFT JOIN leads l ON l.customer_id = c.id
     LEFT JOIN lead_identities identity
       ON identity.lead_id = l.id AND identity.channel = 'telegram'`,
  );
  const duplicates = await database.query(
    `WITH phone_records AS (
       SELECT 'customer'::text AS record_type, c.id::text AS record_id,
              c.full_name AS name, c.phone AS phone,
              ${normalized("COALESCE(c.phone, c.phone_normalized)")} AS normalized_phone
       FROM customers c
       WHERE NULLIF(${digits("COALESCE(c.phone, c.phone_normalized)")}, '') IS NOT NULL
       UNION ALL
       SELECT 'lead'::text, l.id::text, l.customer_name, l.phone,
              ${normalized("COALESCE(l.phone, l.phone_normalized)")}
       FROM leads l
       WHERE l.customer_id IS NULL
         AND NULLIF(${digits("COALESCE(l.phone, l.phone_normalized)")}, '') IS NOT NULL
     )
     SELECT normalized_phone,
            JSON_AGG(JSON_BUILD_OBJECT(
              'record_type', record_type,
              'record_id', record_id,
              'name', name,
              'phone_last4', RIGHT(normalized_phone, 4)
            ) ORDER BY record_type, record_id) AS records
     FROM phone_records
     GROUP BY normalized_phone
     HAVING COUNT(*) > 1
     ORDER BY normalized_phone`,
  );
  return {
    customers_with_phone: counts.rows[0]?.customers_with_phone || 0,
    customers_linked_to_telegram: counts.rows[0]?.customers_linked_to_telegram || 0,
    possible_duplicate_phone_groups: duplicates.rows,
    note: "Possible duplicates are reported only; no records are merged.",
  };
}
