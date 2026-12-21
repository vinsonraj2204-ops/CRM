import { pool } from "../db/pool.js";
import {
  linkTelegramIdentityToLead,
  normalizeTelegramMobileE164,
} from "./telegramIdentityService.js";
import {
  clearTelegramVerificationLimit,
  getTelegramVerificationLimit,
  recordTelegramVerificationFailure,
} from "./telegramVerificationLimitService.js";

const SESSION_TTL_MS = 10 * 60 * 1000;
const MAX_VERIFICATION_ATTEMPTS = 3;
const MAX_MATCHES = 20;

export const TELEGRAM_BOOKING_LOOKUP_WELCOME =
  "Please enter your registered full name.";
export const TELEGRAM_BOOKING_LOOKUP_VERIFY_PROMPT =
  "Please enter the last 4 digits of your registered mobile number.";
export const TELEGRAM_BOOKING_LOOKUP_REFERENCE_PROMPT =
  "Multiple bookings match those details. Please enter the booking reference from your confirmation to continue.";
export const TELEGRAM_BOOKING_LOOKUP_NOT_FOUND =
  "We couldn't find a CRM record matching those details. Please check your registered name.";

function normalizedNameSql(expression) {
  return `LOWER(REGEXP_REPLACE(BTRIM(COALESCE(${expression}, '')), '[[:space:]]+', ' ', 'g'))`;
}

const FIND_BOOKING_CUSTOMERS_SQL = `
  SELECT DISTINCT l.id::text AS lead_id,
         l.customer_id::text AS customer_id,
         COALESCE(NULLIF(BTRIM(c.phone), ''), NULLIF(BTRIM(c.phone_normalized), ''),
                  NULLIF(BTRIM(l.phone), ''), NULLIF(BTRIM(l.phone_normalized), ''),
                  NULLIF(BTRIM(booking.customer_phone), ''),
                  NULLIF(BTRIM(deal.customer_phone), '')) AS registered_phone,
         l.phone AS lead_phone,
         l.phone_normalized AS lead_phone_normalized,
         c.phone AS customer_phone,
         c.phone_normalized AS customer_phone_normalized,
         booking.customer_phone AS reservation_phone,
         deal.customer_phone AS deal_phone
  FROM leads l
  LEFT JOIN customers c ON c.id = l.customer_id
  LEFT JOIN LATERAL (
    SELECT r.customer_phone
    FROM property_reservations r
    WHERE r.lead_id = l.id
    ORDER BY r.created_at DESC
    LIMIT 1
  ) booking ON TRUE
  LEFT JOIN LATERAL (
    SELECT d.customer_phone
    FROM deals d
    WHERE d.lead_id = l.id AND d.archived_at IS NULL
      AND d.stage IN ('Booked', 'Closed Won')
    ORDER BY d.created_at DESC
    LIMIT 1
  ) deal ON TRUE
  WHERE (
      ${normalizedNameSql("l.customer_name")} LIKE '%' || LOWER($1) || '%' ESCAPE '!'
      OR ${normalizedNameSql("c.full_name")} LIKE '%' || LOWER($1) || '%' ESCAPE '!'
      OR EXISTS (
        SELECT 1
        FROM property_reservations r
        WHERE r.lead_id = l.id
          AND r.status IN ('Pending', 'Reserved', 'Payment Pending', 'Confirmed', 'Cancelled')
          AND ${normalizedNameSql("r.customer_name")} LIKE '%' || LOWER($1) || '%' ESCAPE '!'
      )
      OR EXISTS (
        SELECT 1 FROM deals d
        WHERE d.lead_id = l.id AND d.archived_at IS NULL
          AND d.stage IN ('Booked', 'Closed Won')
          AND ${normalizedNameSql("d.customer_name")} LIKE '%' || LOWER($1) || '%' ESCAPE '!'
      )
    )
  ORDER BY lead_id
  LIMIT ${MAX_MATCHES}
`;

const FIND_SELECTED_CUSTOMERS_SQL = `
  SELECT l.id::text AS lead_id,
         l.customer_id::text AS customer_id,
         l.status AS lead_status,
         c.status AS customer_status,
         COALESCE(NULLIF(BTRIM(c.full_name), ''), NULLIF(BTRIM(l.customer_name), '')) AS customer_name,
         COALESCE(NULLIF(BTRIM(c.phone), ''), NULLIF(BTRIM(c.phone_normalized), ''),
                  NULLIF(BTRIM(l.phone), ''), NULLIF(BTRIM(l.phone_normalized), ''),
                  NULLIF(BTRIM(booking.customer_phone), ''),
                  NULLIF(BTRIM(deal.customer_phone), '')) AS registered_phone,
         l.phone AS lead_phone,
         l.phone_normalized AS lead_phone_normalized,
         c.phone AS customer_phone,
         c.phone_normalized AS customer_phone_normalized,
         booking.customer_phone AS reservation_phone,
         deal.customer_phone AS deal_phone
  FROM leads l
  LEFT JOIN customers c ON c.id = l.customer_id
  LEFT JOIN LATERAL (
    SELECT r.customer_phone
    FROM property_reservations r
    WHERE r.lead_id = l.id
    ORDER BY r.created_at DESC
    LIMIT 1
  ) booking ON TRUE
  LEFT JOIN LATERAL (
    SELECT d.customer_phone
    FROM deals d
    WHERE d.lead_id = l.id AND d.archived_at IS NULL
      AND d.stage IN ('Booked', 'Closed Won')
    ORDER BY d.created_at DESC
    LIMIT 1
  ) deal ON TRUE
  WHERE l.id = ANY($1::uuid[])
`;

const FIND_BOOKING_DETAILS_SQL = `
  WITH booking_records AS (
  SELECT COALESCE(NULLIF(BTRIM(c.full_name), ''), NULLIF(BTRIM(l.customer_name), '')) AS customer_name,
         ('SV-' || UPPER(SUBSTRING(REPLACE(v.id::text, '-', ''), 1, 12))) AS booking_reference,
         ARRAY_REMOVE(ARRAY[
           CASE WHEN reservation.id IS NOT NULL
             THEN 'PR-' || UPPER(SUBSTRING(REPLACE(reservation.id::text, '-', ''), 1, 12)) END,
           CASE WHEN deal.id IS NOT NULL
             THEN 'DEAL-' || UPPER(SUBSTRING(REPLACE(deal.id::text, '-', ''), 1, 12)) END,
           'SCX-' || UPPER(SUBSTRING(REPLACE(v.id::text, '-', ''), 1, 20))
         ], NULL) AS booking_reference_aliases,
         COALESCE(reservation.reservation_date::timestamptz, reservation.created_at, deal.created_at, v.created_at) AS booking_date,
         CASE
           WHEN reservation.status = 'Cancelled' OR (reservation.id IS NULL AND v.status = 'Cancelled') THEN 'Cancelled'
           WHEN reservation.status IN ('Confirmed') OR deal.stage IN ('Booked', 'Closed Won')
             OR v.status IN ('Confirmed', 'Completed', 'Rescheduled') THEN 'Confirmed'
           ELSE 'Pending'
         END AS booking_status,
         COALESCE(p.property_code, p.id::text) AS property_id,
         COALESCE(p.name, v.property_snapshot->>'property_name', '') AS property_name,
         COALESCE(p.property_type, v.property_snapshot->>'property_type', '') AS property_type,
         p.bedrooms,
         p.bhk,
         p.bathrooms,
         p.price,
         COALESCE(p.full_address, v.property_snapshot->>'full_address', '') AS property_address,
         COALESCE(p.location, v.property_snapshot->>'location', '') AS property_location,
         COALESCE(p.city, v.property_snapshot->>'city', '') AS property_city,
         v.starts_at AS site_visit_starts_at,
         v.timezone AS site_visit_timezone,
         assigned.display_name AS assigned_employee_name,
         assigned.email AS assigned_employee_email
  FROM site_visits v
  JOIN leads l ON l.id = v.lead_id
  LEFT JOIN customers c ON c.id = l.customer_id
  LEFT JOIN properties p ON p.id = v.property_id
  LEFT JOIN users assigned ON assigned.id = v.assigned_to
  LEFT JOIN LATERAL (
    SELECT r.id, r.status, r.created_at, r.reservation_date
    FROM property_reservations r
    WHERE r.lead_id = v.lead_id
      AND r.property_id = v.property_id
      AND r.status IN ('Pending', 'Reserved', 'Payment Pending', 'Confirmed', 'Cancelled')
    ORDER BY r.created_at DESC
    LIMIT 1
  ) reservation ON TRUE
  LEFT JOIN LATERAL (
    SELECT d.id, d.stage, d.created_at
    FROM deals d
    WHERE d.lead_id = v.lead_id AND d.site_visit_id = v.id
      AND d.archived_at IS NULL AND d.stage IN ('Booked', 'Closed Won')
    ORDER BY d.created_at DESC
    LIMIT 1
  ) deal ON TRUE
  WHERE (($1::uuid IS NOT NULL AND l.customer_id = $1)
      OR ($1::uuid IS NULL AND l.id = $2))
  
  UNION ALL

  SELECT COALESCE(NULLIF(BTRIM(c.full_name), ''), NULLIF(BTRIM(l.customer_name), '')) AS customer_name,
         'PR-' || UPPER(SUBSTRING(REPLACE(r.id::text, '-', ''), 1, 12)) AS booking_reference,
         ARRAY[]::text[] AS booking_reference_aliases,
         r.reservation_date::timestamptz AS booking_date,
         CASE WHEN r.status = 'Cancelled' THEN 'Cancelled'
              WHEN r.status = 'Confirmed' THEN 'Confirmed'
              ELSE 'Pending' END AS booking_status,
         COALESCE(p.property_code, p.id::text) AS property_id,
         COALESCE(p.name, '') AS property_name,
         COALESCE(p.property_type, '') AS property_type,
         p.bedrooms,
         p.bhk,
         p.bathrooms,
         p.price,
         COALESCE(p.full_address, '') AS property_address,
         COALESCE(p.location, '') AS property_location,
         COALESCE(p.city, '') AS property_city,
         visit.starts_at AS site_visit_starts_at,
         visit.timezone AS site_visit_timezone,
         NULL::text AS assigned_employee_name,
         NULL::text AS assigned_employee_email
  FROM property_reservations r
  JOIN leads l ON l.id = r.lead_id
  LEFT JOIN customers c ON c.id = l.customer_id
  JOIN properties p ON p.id = r.property_id
  LEFT JOIN LATERAL (
    SELECT v.starts_at, v.timezone
    FROM deals d
    JOIN site_visits v ON v.id = d.site_visit_id
    WHERE d.reservation_id = r.id
    ORDER BY v.created_at DESC
    LIMIT 1
  ) visit ON TRUE
  WHERE (($1::uuid IS NOT NULL AND l.customer_id = $1)
      OR ($1::uuid IS NULL AND l.id = $2))
    AND r.status IN ('Pending', 'Reserved', 'Payment Pending', 'Confirmed', 'Cancelled')
    AND NOT EXISTS (
      SELECT 1
      FROM site_visits v
      LEFT JOIN deals d ON d.site_visit_id = v.id
      WHERE v.lead_id = r.lead_id
        AND (v.property_id = r.property_id OR d.reservation_id = r.id)
    )

  UNION ALL

  SELECT COALESCE(
           NULLIF(BTRIM(c.full_name), ''),
           NULLIF(BTRIM(d.customer_name), ''),
           NULLIF(BTRIM(l.customer_name), '')
         ) AS customer_name,
         'DEAL-' || UPPER(SUBSTRING(REPLACE(d.id::text, '-', ''), 1, 12)) AS booking_reference,
         ARRAY[]::text[] AS booking_reference_aliases,
         d.created_at AS booking_date,
         'Confirmed'::text AS booking_status,
         COALESCE(p.property_code, p.id::text) AS property_id,
         COALESCE(p.name, d.property_name, '') AS property_name,
         COALESCE(p.property_type, '') AS property_type,
         p.bedrooms,
         p.bhk,
         p.bathrooms,
         p.price,
         COALESCE(p.full_address, '') AS property_address,
         COALESCE(p.location, d.property_location, '') AS property_location,
         COALESCE(p.city, d.property_city, '') AS property_city,
         visit.starts_at AS site_visit_starts_at,
         visit.timezone AS site_visit_timezone,
         NULL::text AS assigned_employee_name,
         NULL::text AS assigned_employee_email
  FROM deals d
  JOIN leads l ON l.id = d.lead_id
  LEFT JOIN customers c ON c.id = l.customer_id
  LEFT JOIN properties p ON p.id = d.property_id
  LEFT JOIN site_visits visit ON visit.id = d.site_visit_id
  WHERE (($1::uuid IS NOT NULL AND l.customer_id = $1)
      OR ($1::uuid IS NULL AND l.id = $2))
    AND d.archived_at IS NULL
    AND d.stage IN ('Booked', 'Closed Won')
    AND (d.reservation_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM property_reservations r WHERE r.id = d.reservation_id
    ))
    AND (d.site_visit_id IS NULL OR visit.id IS NULL)
  )
  SELECT * FROM (
    SELECT DISTINCT ON (booking_reference) *
    FROM booking_records
    ORDER BY booking_reference, booking_date DESC
  ) unique_bookings
  ORDER BY booking_date DESC
`;

function isoDate(value) {
  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function oneLine(value, fallback = "Not available in the CRM record.") {
  const clean = String(value || "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return clean || fallback;
}

function getRegisteredPhones(row) {
  const customerPhones = [row.customer_phone, row.customer_phone_normalized]
    .map(normalizeTelegramMobileE164)
    .filter(Boolean);
  const leadPhones = [row.lead_phone, row.lead_phone_normalized]
    .map(normalizeTelegramMobileE164)
    .filter(Boolean);
  const canonicalPhones = row.customer_id ? customerPhones : leadPhones;
  const phones = canonicalPhones.length
    ? canonicalPhones
    : [...leadPhones, ...customerPhones, row.registered_phone, row.reservation_phone, row.deal_phone]
      .map(normalizeTelegramMobileE164)
      .filter(Boolean);
  return [...new Set(phones)];
}

function getRegisteredPhone(row) {
  return getRegisteredPhones(row)[0] || null;
}

function formatDate(value, timezone, options) {
  const parsed = isoDate(value);
  if (!parsed) return "Not recorded in the CRM";
  const timeZone = timezone || "Asia/Kolkata";
  try {
    return new Intl.DateTimeFormat("en-IN", { timeZone, ...options }).format(parsed);
  } catch {
    return new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", ...options }).format(parsed);
  }
}

function createLookupState(state, pendingAction, lookup, now) {
  return {
    ...state,
    pendingAction,
    pendingActionRetries: 0,
    bookingLookup: { ...lookup, updatedAt: now.toISOString() },
    customerName: null,
    customerPhone: null,
    leadId: lookup.selectedLeadId || null,
    updated_at: now.toISOString(),
  };
}

function expiredLookup(state, now) {
  const updatedAt = isoDate(state.bookingLookup?.updatedAt || state.updated_at);
  return !updatedAt || now.getTime() - updatedAt.getTime() >= SESSION_TTL_MS;
}

function lockedUntil(lookup, now) {
  const expiry = isoDate(lookup.lockedUntil);
  return expiry && expiry.getTime() > now.getTime() ? expiry : null;
}

function formatBookingDetails(rows) {
  const lines = ["My Booking Details", "Verification: Successful"];
  for (const [index, row] of rows.entries()) {
    const location = [
      row.property_address,
      [row.property_location, row.property_city].filter(Boolean).join(", "),
    ].filter(Boolean).join(" | ");
    const visit = row.site_visit_starts_at
      ? `${formatDate(row.site_visit_starts_at, row.site_visit_timezone, { day: "numeric", month: "short", year: "numeric" })}, ${formatDate(row.site_visit_starts_at, row.site_visit_timezone, { hour: "numeric", minute: "2-digit" })}`
      : "Not scheduled";
    const bedrooms = row.bedrooms ?? row.bhk;
    const price = row.price === null || row.price === undefined || !Number.isFinite(Number(row.price))
      ? null
      : `₹${Number(row.price).toLocaleString("en-IN")}`;
    lines.push(
      "",
      `Customer Name: ${oneLine(row.customer_name)}`,
      `${index + 1}. Booking ID: ${oneLine(row.booking_reference)}`,
      `Property: ${oneLine(row.property_name)}`,
      `Property ID: ${oneLine(row.property_id)}`,
      `Property Type: ${oneLine(row.property_type)}`,
      `Location: ${oneLine(location)}`,
      ...(bedrooms === null || bedrooms === undefined ? [] : [`Bedrooms: ${bedrooms}`]),
      ...(row.bathrooms === null || row.bathrooms === undefined ? [] : [`Bathrooms: ${row.bathrooms}`]),
      ...(price ? [`Price: ${price}`] : []),
      `Booking Date: ${formatDate(row.booking_date, "Asia/Kolkata", { day: "numeric", month: "short", year: "numeric" })}`,
      `Booking Status: ${oneLine(row.booking_status)}`,
      `Site Visit: ${visit}`,
      `Assigned Employee: ${oneLine(row.assigned_employee_name, "Not assigned in the CRM record.")}`,
      `Employee Contact: ${oneLine(row.assigned_employee_email, "Not provided in the CRM record.")}`,
    );
  }
  return lines.join("\n");
}

function bookingReferenceMatches(record, reference) {
  const aliases = Array.isArray(record.bookingReferenceAliases)
    ? record.bookingReferenceAliases
    : Array.isArray(record.booking_reference_aliases)
      ? record.booking_reference_aliases
      : [];
  const primary = record.bookingReference || record.booking_reference;
  return [primary, ...aliases].some(
    (candidate) => typeof candidate === "string" && candidate.toUpperCase() === reference,
  );
}

function isTransientDatabaseError(error) {
  const code = typeof error?.code === "string" ? error.code : "";
  return [
    "ECONNRESET",
    "ECONNREFUSED",
    "ETIMEDOUT",
    "EHOSTUNREACH",
    "ENETUNREACH",
    "53300",
    "57014",
    "57P01",
    "57P02",
    "57P03",
  ].includes(code) || code.startsWith("08");
}

function bookingLookupUnavailable(state, error) {
  console.warn("[TELEGRAM] Booking lookup database request failed temporarily.", {
    errorCode: error.code || "DATABASE_UNAVAILABLE",
  });
  return {
    state,
    reply: "The CRM booking lookup is temporarily unavailable. Your Booking ID was not marked incorrect; please send it again shortly.",
  };
}

export function startTelegramBookingLookup(state = {}, now = new Date()) {
  const previous = state.bookingLookup || {};
  const activeLock = lockedUntil(previous, now);
  const resetState = (lookup) => ({
    ...createLookupState(state, "booking_lookup_name", lookup, now),
    customerName: null,
    customerPhone: null,
    leadId: null,
    verifiedLeadId: null,
    verifiedUntil: null,
    verificationMethod: null,
    verificationOnly: true,
    verificationAttempts: 0,
    verificationLockedUntil: null,
    verificationCandidateLeadIds: [],
    verificationCandidates: [],
    customerVerificationVersion: 3,
    verificationMethod: null,
    bookingDraft: null,
    selectedPropertyId: null,
    selectedVisitId: null,
    pendingCustomerFeedbackKey: null,
  });
  if (activeLock) {
    const lookup = {
      ...previous,
      selectedLeadId: null,
      candidateLeadIds: [],
      bookingOptions: [],
      lastFour: null,
    };
    return {
      state: resetState(lookup),
      reply: `Too many incorrect attempts. Please try again after ${formatDate(activeLock, "Asia/Kolkata", {
        hour: "numeric",
        minute: "2-digit",
      })}, or contact our team through Live Chat.`,
    };
  }
  const lookup = {
    candidateLeadIds: [],
    selectedLeadId: null,
    selectedCustomerId: null,
    attempts: 0,
    bookingOptions: [],
    lockedUntil: null,
    verificationVersion: 2,
  };
  return {
    state: resetState(lookup),
    reply: TELEGRAM_BOOKING_LOOKUP_WELCOME,
  };
}

async function completeBookingLookup({
  chatId,
  conversationId,
  customer,
  bookingRows,
  lookup,
  currentState,
  identityMetadata,
  database,
  linkIdentity,
  now,
  verificationMethod = "telegram_booking_lookup_phone_last4",
}) {
  const verifiedAt = now.toISOString();
  const verifiedUntil = new Date(now.getTime() + SESSION_TTL_MS).toISOString();
  const verifiedMetadata = {
    ...identityMetadata,
    verified: true,
    verification_method: verificationMethod,
    verified_at: verifiedAt,
  };
  await linkIdentity({
    chatId,
    conversationId,
    leadId: customer.lead_id,
    identityMetadata: verifiedMetadata,
    linkedVia: "telegram_booking_lookup_phone_last4",
    allowVerifiedCustomerSwitch: true,
    database,
    now,
  });
  const bookings = bookingRows
    ? { rows: bookingRows }
    : await database.query(
        FIND_BOOKING_DETAILS_SQL,
        [customer.customer_id || null, customer.lead_id],
      );
  await clearTelegramVerificationLimit(chatId, "customer_data", { database });
  const nextAction = "booking_lookup_done";
  const nextLookup = {
    ...lookup,
    attempts: 0,
    lockedUntil: null,
    selectedLeadId: customer.lead_id,
    selectedCustomerId: customer.customer_id || null,
    candidateLeadIds: [],
    bookingOptions: [],
    verificationVersion: 2,
    verificationMethod: "telegram_booking_lookup_phone_last4",
  };
  const nextState = createLookupState(currentState, nextAction, nextLookup, now);
  nextState.customerName = customer.customer_name;
  nextState.leadId = customer.lead_id;
  nextState.verifiedLeadId = customer.lead_id;
  nextState.verifiedUntil = verifiedUntil;
  nextState.customerVerificationVersion = 3;
  nextState.verificationMethod = "telegram_booking_lookup_phone_last4";
  const reply = bookings.rows.length === 0
    ? [
        "We verified your details, but no bookings were found under your account. You can contact our team for assistance.",
        customer.customer_id
          ? null
          : `Your CRM record is a Lead (status: ${oneLine(customer.lead_status, "not recorded")}), not a confirmed Customer or booking.`,
      ].filter(Boolean).join("\n")
    : formatBookingDetails(bookings.rows);
  return {
    state: nextState,
    reply,
    replyMarkup: { remove_keyboard: true },
    identityMetadata: verifiedMetadata,
    customer: { name: customer.customer_name, phone: null, email: null },
  };
}

export async function advanceTelegramBookingLookup({
  chatId,
  conversationId,
  message,
  state,
  identityMetadata = {},
  database = pool,
  linkIdentity = linkTelegramIdentityToLead,
  now = new Date(),
}) {
  let currentState = state;
  let lookup = currentState.bookingLookup || {
    candidateLeadIds: [],
    selectedLeadId: null,
    selectedCustomerId: null,
    attempts: 0,
    bookingOptions: [],
    lockedUntil: null,
    verificationVersion: null,
  };
  let action = currentState.pendingAction;

  if (String(message || "").trim().toLowerCase() === "/cancel") {
    return {
      state: {
        ...currentState,
        pendingAction: null,
        pendingActionRetries: 0,
        bookingLookup: null,
        bookingDraft: null,
        selectedPropertyId: null,
        selectedVisitId: null,
        customerName: null,
        customerPhone: null,
        leadId: null,
        verifiedLeadId: null,
        verifiedUntil: null,
        verificationMethod: null,
        verificationOnly: false,
        verificationAttempts: 0,
        verificationLockedUntil: null,
        verificationCandidateLeadIds: [],
        verificationCandidates: [],
      },
      reply: "Booking lookup cancelled. Send /booking to start again.",
      replyMarkup: { remove_keyboard: true },
    };
  }

  if (
    action === "booking_lookup_select"
    || action === "booking_lookup_select_booking"
    || (
      ["booking_lookup_verify", "booking_lookup_contact", "booking_lookup_reference"].includes(action)
      && (
        lookup.verificationVersion !== 2
        || !Array.isArray(lookup.candidateLeadIds)
        || (action === "booking_lookup_reference" && !Array.isArray(lookup.bookingOptions))
      )
    )
  ) {
    const restarted = startTelegramBookingLookup(currentState, now);
    return {
      state: restarted.state,
      reply: "This booking lookup was updated for your privacy. Please enter the customer name again.",
    };
  }

  if (expiredLookup(currentState, now)) {
    const restarted = startTelegramBookingLookup(currentState, now);
    return {
      state: restarted.state,
      reply: restarted.reply === TELEGRAM_BOOKING_LOOKUP_WELCOME
        ? "This booking lookup expired. Please enter the customer name again."
        : restarted.reply,
    };
  }

  const activeLock = lockedUntil(lookup, now);
  if (activeLock) {
    return {
      state: currentState,
      reply: "Too many incorrect attempts. Please try again after the 10-minute cooldown or contact our team through Live Chat.",
    };
  }
  if (lookup.lockedUntil && !activeLock) {
    lookup = {
      ...lookup,
      attempts: 0,
      lockedUntil: null,
      candidateLeadIds: [],
      selectedLeadId: null,
      selectedCustomerId: null,
      bookingOptions: [],
      lastFour: null,
    };
    action = "booking_lookup_name";
  }

  if (action === "booking_lookup_name") {
    const enteredName = String(message || "").replace(/\s+/g, " ").trim().slice(0, 120);
    if (enteredName.length < 2) {
      return {
        state: createLookupState(currentState, action, lookup, now),
        reply: "Please enter the customer name used during your property booking.",
      };
    }
    const escapedName = enteredName.replace(/[!%_]/g, "!$&");
    if (!/[a-z]/i.test(enteredName)) {
      return {
        state: createLookupState(currentState, action, lookup, now),
        reply: "Please enter your registered full name.",
      };
    }
    const verificationLimit = await getTelegramVerificationLimit(chatId, "customer_data", { database });
    if (verificationLimit.lockedUntil && verificationLimit.lockedUntil.getTime() > now.getTime()) {
      return {
        state: currentState,
        reply: `Too many incorrect attempts. Please try again after ${formatDate(verificationLimit.lockedUntil, "Asia/Kolkata", {
          hour: "numeric",
          minute: "2-digit",
        })}, or contact our team through Live Chat.`,
      };
    }
    const result = await database.query(FIND_BOOKING_CUSTOMERS_SQL, [escapedName]);
    const candidates = result.rows.filter((row) => normalizeTelegramMobileE164(getRegisteredPhone(row)));
    if (result.rows.length === 0) {
      return {
        state: createLookupState(currentState, action, {
          ...lookup,
          candidateLeadIds: [],
          selectedLeadId: null,
          bookingOptions: [],
        }, now),
        reply: TELEGRAM_BOOKING_LOOKUP_NOT_FOUND,
      };
    }
    if (candidates.length === 0) {
      return {
        state: createLookupState(currentState, action, {
          ...lookup,
          candidateLeadIds: [],
          selectedLeadId: null,
          bookingOptions: [],
        }, now),
        reply: "We found a CRM record, but a registered mobile number is not available for verification. Please contact our team through Live Chat.",
      };
    }
    const nextLookup = {
      ...lookup,
      candidateLeadIds: candidates.map((candidate) => candidate.lead_id),
      selectedLeadId: null,
      selectedCustomerId: null,
      attempts: 0,
      bookingOptions: [],
      lockedUntil: null,
      verificationVersion: 2,
    };
    return {
      state: createLookupState(currentState, "booking_lookup_verify", nextLookup, now),
      reply: TELEGRAM_BOOKING_LOOKUP_VERIFY_PROMPT,
    };
  }

  if (["booking_lookup_verify", "booking_lookup_contact", "booking_lookup_reference"].includes(action)) {
    if (!Array.isArray(lookup.candidateLeadIds) || lookup.candidateLeadIds.length === 0) {
      const restarted = startTelegramBookingLookup(currentState, now);
      return {
        state: restarted.state,
        reply: "This booking lookup expired. Please enter the customer name again.",
      };
    }
    let limit;
    try {
      limit = await getTelegramVerificationLimit(chatId, "customer_data", { database });
    } catch (error) {
      if (action === "booking_lookup_reference" && isTransientDatabaseError(error)) {
        return bookingLookupUnavailable(currentState, error);
      }
      throw error;
    }
    if (limit.lockedUntil && limit.lockedUntil.getTime() > now.getTime()) {
      return {
        state: currentState,
        reply: "Too many incorrect attempts. Please try again after the 10-minute cooldown or contact our team through Live Chat.",
      };
    }
    const failAttempt = async (reply, retryAction = action) => {
      const failure = await recordTelegramVerificationFailure(chatId, "customer_data", {
        database,
        now,
        previousAttempts: Number(lookup.attempts || 0),
      });
      const attemptsLeft = Math.max(0, MAX_VERIFICATION_ATTEMPTS - failure.attempts);
      if (failure.lockedUntil) {
        const lockedLookup = {
          ...lookup,
          attempts: failure.attempts,
          lockedUntil: failure.lockedUntil.toISOString(),
          candidateLeadIds: [],
          selectedLeadId: null,
          selectedCustomerId: null,
          bookingOptions: [],
          lastFour: null,
        };
        return {
          state: createLookupState(currentState, "booking_lookup_name", lockedLookup, now),
          reply: "Verification failed. Too many attempts; please try again in 10 minutes or contact our team.",
        };
      }
      const nextLookup = { ...lookup, attempts: failure.attempts };
      return {
        state: createLookupState(currentState, retryAction, nextLookup, now),
        reply: `${reply} ${attemptsLeft} ${attemptsLeft === 1 ? "attempt" : "attempts"} left.`,
        replyMarkup: { remove_keyboard: true },
      };
    };

    if (action === "booking_lookup_verify" || action === "booking_lookup_contact") {
      const lastFour = String(message || "").trim();
      if (!/^\d{4}$/.test(lastFour)) {
        return failAttempt("Please enter exactly 4 numeric digits from your registered mobile number.");
      }
      const customerResult = await database.query(FIND_SELECTED_CUSTOMERS_SQL, [lookup.candidateLeadIds]);
      const matchingLeadIds = customerResult.rows
        .filter((customer) => getRegisteredPhones(customer).some((phone) => phone.slice(-4) === lastFour))
        .map((customer) => customer.lead_id);
      if (!matchingLeadIds.length) {
        return failAttempt("Those details did not match a CRM record. Please check the last 4 digits.");
      }
      const matchedCustomersByCustomer = new Map();
      for (const leadId of matchingLeadIds) {
        const customer = customerResult.rows.find((row) => row.lead_id === leadId);
        if (!customer) continue;
        const key = customer.customer_id || customer.lead_id;
        if (!matchedCustomersByCustomer.has(key)) {
          matchedCustomersByCustomer.set(key, customer);
        }
      }

      const matchedCustomers = [...matchedCustomersByCustomer.values()];
      if (!matchedCustomers.length) {
        return failAttempt("Those details did not match a CRM record. Please check the last 4 digits.");
      }
      const bookingGroups = await Promise.all(matchedCustomers.map(async (customer) => {
        const result = await database.query(
          FIND_BOOKING_DETAILS_SQL,
          [customer.customer_id || null, customer.lead_id],
        );
        return { customer, rows: result.rows };
      }));
      const bookingOptions = bookingGroups.flatMap(({ customer, rows }) =>
        rows.map((row) => ({
          customerId: customer.customer_id || null,
          leadId: customer.lead_id,
          bookingReference: String(row.booking_reference || ""),
          bookingReferenceAliases: Array.isArray(row.booking_reference_aliases)
            ? row.booking_reference_aliases.filter((reference) => typeof reference === "string")
            : [],
        })).filter((option) => option.bookingReference)
      );
      const nextLookup = {
        ...lookup,
        candidateLeadIds: [...new Set(matchingLeadIds)],
        lastFour,
        attempts: 0,
      };

      if (matchedCustomers.length > 1 || bookingOptions.length > 1) {
        if (!bookingOptions.length) {
          return failAttempt(
            "We couldn't safely identify one CRM customer with a booking. Please contact our team for assistance.",
            "booking_lookup_name",
          );
        }
        return {
          state: createLookupState(currentState, "booking_lookup_reference", {
            ...nextLookup,
            bookingOptions,
          }, now),
          reply: TELEGRAM_BOOKING_LOOKUP_REFERENCE_PROMPT,
          replyMarkup: { remove_keyboard: true },
        };
      }

      const group = bookingGroups[0];
      return completeBookingLookup({
        chatId,
        conversationId,
        customer: group.customer,
        bookingRows: group.rows,
        lookup: nextLookup,
        currentState,
        identityMetadata,
        database,
        linkIdentity,
        now,
      });
    }

    if (action === "booking_lookup_reference") {
      try {
        const reference = String(message || "").trim().toUpperCase();
        if (!/^[A-Z0-9][A-Z0-9-]{1,63}$/.test(reference)) {
          return failAttempt("Please enter the booking reference from your confirmation.");
        }
        const matches = lookup.bookingOptions.filter(
          (option) => bookingReferenceMatches(option, reference),
        );
        if (matches.length !== 1) {
          return failAttempt("That booking reference did not match. Please check it and try again.");
        };
        const [option] = matches;
        const selectedResult = await database.query(
          FIND_SELECTED_CUSTOMERS_SQL,
          [[option.leadId]],
        );
        const customer = selectedResult.rows.find((row) =>
          row.lead_id === option.leadId
          && getRegisteredPhones(row).some((phone) => phone.slice(-4) === lookup.lastFour)
        );
        if (!customer) {
          const restarted = startTelegramBookingLookup(currentState, now);
          return {
            state: restarted.state,
            reply: "Those CRM details changed during verification. Please start again with your registered name.",
          };
        }
        const bookingResult = await database.query(
          FIND_BOOKING_DETAILS_SQL,
          [customer.customer_id || null, customer.lead_id],
        );
        const booking = bookingResult.rows.find(
          (row) => bookingReferenceMatches(row, reference),
        );
        if (!booking) {
          return failAttempt("That booking reference did not match. Please check it and try again.");
        }
        return await completeBookingLookup({
          chatId,
          conversationId,
          customer,
          bookingRows: [booking],
          lookup,
          currentState,
          identityMetadata,
          database,
          linkIdentity,
          now,
        });
      } catch (error) {
        if (isTransientDatabaseError(error)) {
          return bookingLookupUnavailable(currentState, error);
        }
        throw error;
      }
    }
  }

  return {
    state: createLookupState(currentState, "booking_lookup_done", lookup, now),
    reply: "For additional assistance, please contact our team through Live Chat.",
  };
}
