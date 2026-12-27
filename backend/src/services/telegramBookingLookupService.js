import { createHmac } from "node:crypto";
import { config } from "../config.js";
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
import { telegramErrorLogDetails } from "./telegramErrorLogService.js";

const SESSION_TTL_MS = 10 * 60 * 1000;
const MAX_VERIFICATION_ATTEMPTS = 3;
const MAX_MATCHES = 20;

function safeLogReference(value) {
  return createHmac("sha256", config.jwtSecret)
    .update(String(value || ""))
    .digest("hex")
    .slice(0, 12);
}

function logBookingLookup(event, details) {
  console.info(`[TELEGRAM] ${event}`, {
    telegramUserRef: safeLogReference(details.chatId),
    currentStep: details.currentStep,
    ...details.fields,
  });
}

export const TELEGRAM_BOOKING_LOOKUP_WELCOME =
  "Please enter your registered full name.";
export const TELEGRAM_BOOKING_LOOKUP_VERIFY_PROMPT =
  "Please enter your registered mobile number.";
export const TELEGRAM_BOOKING_LOOKUP_REFERENCE_PROMPT =
  "Please enter the Booking ID from your confirmation.";
export const TELEGRAM_BOOKING_LOOKUP_NOT_FOUND =
  "We couldn't find a CRM record matching those details. Please check your registered name.";

function normalizedNameSql(expression) {
  return `LOWER(REGEXP_REPLACE(BTRIM(COALESCE(${expression}, '')), '[[:space:]]+', ' ', 'g'))`;
}

const FIND_BOOKING_CUSTOMERS_SQL = `
  SELECT DISTINCT l.id::text AS lead_id,
         l.customer_id::text AS customer_id,
         COALESCE(NULLIF(BTRIM(c.full_name), ''), NULLIF(BTRIM(l.customer_name), '')) AS customer_name,
         CASE WHEN l.customer_id IS NULL THEN 'Lead record' ELSE 'Customer record' END AS record_type,
         COALESCE(NULLIF(BTRIM(c.phone), ''), NULLIF(BTRIM(c.phone_normalized), ''),
                  NULLIF(BTRIM(l.phone), ''), NULLIF(BTRIM(l.phone_normalized), '')) AS registered_phone,
         l.phone AS lead_phone,
         l.phone_normalized AS lead_phone_normalized,
         c.phone AS customer_phone,
         c.phone_normalized AS customer_phone_normalized
  FROM leads l
  LEFT JOIN customers c ON c.id = l.customer_id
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
                  NULLIF(BTRIM(l.phone), ''), NULLIF(BTRIM(l.phone_normalized), '')) AS registered_phone,
         l.phone AS lead_phone,
         l.phone_normalized AS lead_phone_normalized,
         c.phone AS customer_phone,
         c.phone_normalized AS customer_phone_normalized
  FROM leads l
  LEFT JOIN customers c ON c.id = l.customer_id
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
         COALESCE(visit_assigned.display_name, lead_assigned.display_name) AS assigned_employee_name,
         COALESCE(visit_assigned.email, lead_assigned.email) AS assigned_employee_email
  FROM site_visits v
  JOIN leads l ON l.id = v.lead_id
  LEFT JOIN customers c ON c.id = l.customer_id
  LEFT JOIN properties p ON p.id = v.property_id
  LEFT JOIN users visit_assigned ON visit_assigned.id = v.assigned_to
  LEFT JOIN users lead_assigned ON lead_assigned.id = l.assigned_to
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
         COALESCE(visit_assigned.display_name, lead_assigned.display_name) AS assigned_employee_name,
         COALESCE(visit_assigned.email, lead_assigned.email) AS assigned_employee_email
  FROM property_reservations r
  JOIN leads l ON l.id = r.lead_id
  LEFT JOIN customers c ON c.id = l.customer_id
  JOIN properties p ON p.id = r.property_id
  LEFT JOIN LATERAL (
    SELECT v.starts_at, v.timezone, v.assigned_to
    FROM deals d
    JOIN site_visits v ON v.id = d.site_visit_id
    WHERE d.reservation_id = r.id
    ORDER BY v.created_at DESC
    LIMIT 1
  ) visit ON TRUE
  LEFT JOIN users visit_assigned ON visit_assigned.id = visit.assigned_to
  LEFT JOIN users lead_assigned ON lead_assigned.id = l.assigned_to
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
         lead_assigned.display_name AS assigned_employee_name,
         lead_assigned.email AS assigned_employee_email
  FROM deals d
  JOIN leads l ON l.id = d.lead_id
  LEFT JOIN customers c ON c.id = l.customer_id
  LEFT JOIN properties p ON p.id = d.property_id
  LEFT JOIN site_visits visit ON visit.id = d.site_visit_id
  LEFT JOIN users lead_assigned ON lead_assigned.id = l.assigned_to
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
  return [...new Set([
    row.customer_phone,
    row.customer_phone_normalized,
    row.lead_phone,
    row.lead_phone_normalized,
    row.registered_phone,
  ].map(normalizeTelegramMobileE164).filter(Boolean))];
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
    const locality = [row.property_location, row.property_city].filter(Boolean).join(", ");
    const address = row.property_address || locality;
    const mapQuery = row.property_address
      ? [row.property_address, row.property_city].filter(Boolean).join(", ")
      : locality;
    const mapUrl = mapQuery
      ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(mapQuery)}`
      : null;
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
      `Property Type: ${oneLine(row.property_type)}`,
      `Property Address: ${oneLine(address)}`,
      `Location: ${oneLine(locality)}`,
      ...(mapUrl ? [`Google Maps: ${mapUrl}`] : []),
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

async function findBookingDetails(database, leadId, phase, chatId) {
  try {
    const result = await database.query(FIND_BOOKING_DETAILS_SQL, [null, leadId]);
    logBookingLookup("CRM booking database lookup completed.", {
      chatId,
      currentStep: phase,
      fields: {
        source: "postgresql",
        resultCount: result.rows.length,
        leadRef: safeLogReference(leadId),
      },
    });
    return result;
  } catch (error) {
    if (!isTransientDatabaseError(error)) {
      console.error("[TELEGRAM] Booking details database query failed.", {
        phase,
        telegramUserRef: safeLogReference(chatId),
        leadRef: safeLogReference(leadId),
        ...telegramErrorLogDetails(error),
      });
    }
    throw error;
  }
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

async function failedBookingVerification({
  chatId,
  currentState,
  lookup,
  reply,
  database,
  now,
}) {
  const failure = await recordTelegramVerificationFailure(chatId, "customer_data", {
    database,
    now,
    previousAttempts: Number(lookup.attempts || 0),
  });
  if (failure.lockedUntil) {
    return {
      state: createLookupState(currentState, "booking_lookup_name", {
        ...lookup,
        attempts: failure.attempts,
        lockedUntil: failure.lockedUntil.toISOString(),
        candidateLeadIds: [],
        candidateLabels: [],
        candidateCustomerIds: [],
        selectedLeadId: null,
        selectedCustomerId: null,
        phoneVerified: false,
        bookingOptions: [],
      }, now),
      reply: "Verification failed. Too many attempts; please try again in 10 minutes or contact our team.",
    };
  }
  const attemptsLeft = Math.max(0, MAX_VERIFICATION_ATTEMPTS - failure.attempts);
  return {
    state: createLookupState(currentState, currentState.pendingAction, {
      ...lookup,
      attempts: failure.attempts,
    }, now),
    reply: `${reply} ${attemptsLeft} ${attemptsLeft === 1 ? "attempt" : "attempts"} left.`,
    replyMarkup: { remove_keyboard: true },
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
      candidateLabels: [],
      candidateCustomerIds: [],
      bookingOptions: [],
      phoneVerified: false,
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
    candidateLabels: [],
    candidateCustomerIds: [],
    selectedLeadId: null,
    selectedCustomerId: null,
    attempts: 0,
    bookingOptions: [],
    lockedUntil: null,
    phoneVerified: false,
    verificationVersion: 3,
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
  verificationMethod = "telegram_booking_lookup_phone_and_reference",
}) {
  const verifiedAt = now.toISOString();
  const verifiedUntil = new Date(now.getTime() + SESSION_TTL_MS).toISOString();
  const verifiedMetadata = {
    ...identityMetadata,
    verified: true,
    verification_method: verificationMethod,
    verified_at: verifiedAt,
  };
  try {
    await linkIdentity({
      chatId,
      conversationId,
      leadId: customer.lead_id,
      identityMetadata: verifiedMetadata,
      linkedVia: "telegram_booking_lookup_phone_and_reference",
      allowVerifiedCustomerSwitch: true,
      database,
      now,
    });
    logBookingLookup("Verified Telegram identity relink completed.", {
      chatId,
      currentStep: "booking_lookup_reference",
      fields: {
        verificationResult: "verified",
        leadRef: safeLogReference(customer.lead_id),
      },
    });
  } catch (error) {
    console.error("[TELEGRAM] Verified booking identity relink failed.", {
      currentStep: "booking_lookup_reference",
      telegramUserRef: safeLogReference(chatId),
      leadRef: safeLogReference(customer.lead_id),
      ...telegramErrorLogDetails(error),
    });
    throw error;
  }
  const bookings = bookingRows
    ? { rows: bookingRows }
    : await findBookingDetails(database, customer.lead_id, "lookup_completion", chatId);
  await clearTelegramVerificationLimit(chatId, "customer_data", { database });
  const nextAction = "booking_lookup_done";
  const nextLookup = {
    ...lookup,
    attempts: 0,
    lockedUntil: null,
    selectedLeadId: customer.lead_id,
    selectedCustomerId: customer.customer_id || null,
    candidateLeadIds: [],
    candidateLabels: [],
    candidateCustomerIds: [],
    bookingOptions: [],
    verificationVersion: 3,
    verificationMethod: "telegram_booking_lookup_phone_and_reference",
  };
  const nextState = createLookupState(currentState, nextAction, nextLookup, now);
  nextState.customerName = customer.customer_name;
  nextState.leadId = customer.lead_id;
  nextState.verifiedLeadId = customer.lead_id;
  nextState.verifiedUntil = verifiedUntil;
  nextState.customerVerificationVersion = 3;
  nextState.verificationMethod = "telegram_booking_lookup_phone_and_reference";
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
    candidateLabels: [],
    candidateCustomerIds: [],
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
    ["booking_lookup_verify", "booking_lookup_contact", "booking_lookup_select_booking"].includes(action)
    || (
      ["booking_lookup_select", "booking_lookup_phone", "booking_lookup_reference"].includes(action)
      && (
        lookup.verificationVersion !== 3
        || !Array.isArray(lookup.candidateLeadIds)
        || (action === "booking_lookup_select" && !Array.isArray(lookup.candidateLabels))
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
      candidateLabels: [],
      candidateCustomerIds: [],
      selectedLeadId: null,
      selectedCustomerId: null,
      bookingOptions: [],
      phoneVerified: false,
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
    const candidates = result.rows.filter((row) => getRegisteredPhones(row).length > 0);
    const customerKeys = new Set();
    const distinctCustomers = candidates.filter((candidate) => {
      const key = candidate.customer_id
        ? `customer:${candidate.customer_id}`
        : `lead:${candidate.lead_id}`;
      if (customerKeys.has(key)) return false;
      customerKeys.add(key);
      return true;
    });
    logBookingLookup("CRM customer verification candidates loaded.", {
      chatId,
      currentStep: action,
      fields: {
        candidateCount: candidates.length,
        matchedRecordCount: result.rows.length,
      },
    });
    if (result.rows.length === 0) {
      return {
        state: createLookupState(currentState, action, {
          ...lookup,
          candidateLeadIds: [],
          candidateLabels: [],
          candidateCustomerIds: [],
          selectedLeadId: null,
          phoneVerified: false,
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
          candidateLabels: [],
          selectedLeadId: null,
          phoneVerified: false,
          bookingOptions: [],
        }, now),
        reply: "We found a CRM record, but a registered mobile number is not available for verification. Please contact our team through Live Chat.",
      };
    }
    const nextLookup = {
      ...lookup,
      candidateLeadIds: distinctCustomers.map((candidate) => candidate.lead_id),
      candidateLabels: distinctCustomers.map((candidate) => (
        `${oneLine(candidate.customer_name, "CRM customer")} — ${oneLine(candidate.record_type, "CRM record")}`
      )),
      candidateCustomerIds: distinctCustomers.map((candidate) => candidate.customer_id || null),
      selectedLeadId: distinctCustomers.length === 1 ? distinctCustomers[0].lead_id : null,
      selectedCustomerId: distinctCustomers.length === 1 ? distinctCustomers[0].customer_id || null : null,
      attempts: 0,
      bookingOptions: [],
      lockedUntil: null,
      phoneVerified: false,
      verificationVersion: 3,
    };
    if (distinctCustomers.length > 1) {
      return {
        state: createLookupState(currentState, "booking_lookup_select", nextLookup, now),
        reply: [
          "We found multiple matching CRM records. Select the correct customer record:",
          ...nextLookup.candidateLabels.map((label, index) => `${index + 1}. ${label}`),
          "Enter the number of the correct record.",
        ].join("\n"),
        replyMarkup: { remove_keyboard: true },
      };
    }
    return {
      state: createLookupState(currentState, "booking_lookup_phone", nextLookup, now),
      reply: TELEGRAM_BOOKING_LOOKUP_VERIFY_PROMPT,
    };
  }

  if (action === "booking_lookup_select") {
    const selection = Number(String(message || "").trim());
    if (
      !Number.isInteger(selection)
      || selection < 1
      || selection > lookup.candidateLeadIds.length
      || lookup.candidateLabels.length !== lookup.candidateLeadIds.length
    ) {
      return {
        state: createLookupState(currentState, action, lookup, now),
        reply: "Please enter the number of the CRM customer record you want to verify.",
      };
    }
    const index = selection - 1;
    const selectedLeadId = lookup.candidateLeadIds[index];
    const selectedCustomerId = lookup.candidateCustomerIds?.[index] || null;
    const nextLookup = {
      ...lookup,
      candidateLeadIds: [selectedLeadId],
      candidateLabels: [],
      candidateCustomerIds: [],
      selectedLeadId,
      selectedCustomerId,
      phoneVerified: false,
      bookingOptions: [],
    };
    return {
      state: createLookupState(currentState, "booking_lookup_phone", nextLookup, now),
      reply: TELEGRAM_BOOKING_LOOKUP_VERIFY_PROMPT,
    };
  }

  if (action === "booking_lookup_phone") {
    if (
      !lookup.selectedLeadId
      || !Array.isArray(lookup.candidateLeadIds)
      || lookup.candidateLeadIds.length !== 1
      || lookup.candidateLeadIds[0] !== lookup.selectedLeadId
    ) {
      const restarted = startTelegramBookingLookup(currentState, now);
      return { state: restarted.state, reply: "Please enter the customer name again to restart verification." };
    }
    let limit;
    try {
      limit = await getTelegramVerificationLimit(chatId, "customer_data", { database });
    } catch (error) {
      if (isTransientDatabaseError(error)) return bookingLookupUnavailable(currentState, error);
      throw error;
    }
    if (limit.lockedUntil && limit.lockedUntil.getTime() > now.getTime()) {
      return {
        state: currentState,
        reply: "Too many incorrect attempts. Please try again after the 10-minute cooldown or contact our team through Live Chat.",
      };
    }
    const submittedPhone = normalizeTelegramMobileE164(message);
    if (!submittedPhone) {
      return failedBookingVerification({
        chatId,
        currentState,
        lookup,
        reply: "Please enter a valid registered mobile number.",
        database,
        now,
      });
    }
    try {
      const customerResult = await database.query(
        FIND_SELECTED_CUSTOMERS_SQL,
        [[lookup.selectedLeadId]],
      );
      const customer = customerResult.rows.find((row) => (
        row.lead_id === lookup.selectedLeadId
        && getRegisteredPhones(row).includes(submittedPhone)
      ));
      if (!customer) {
        logBookingLookup("CRM customer phone verification rejected.", {
          chatId,
          currentStep: action,
          fields: {
            verificationResult: "rejected",
            leadRef: safeLogReference(lookup.selectedLeadId),
          },
        });
        return failedBookingVerification({
          chatId,
          currentState,
          lookup,
          reply: "That mobile number did not match the selected CRM record.",
          database,
          now,
        });
      }
      logBookingLookup("CRM customer phone verification succeeded.", {
        chatId,
        currentStep: action,
        fields: {
          verificationResult: "verified",
          leadRef: safeLogReference(customer.lead_id),
        },
      });
      const bookingResult = await findBookingDetails(database, customer.lead_id, "phone_verification", chatId);
      if (!bookingResult.rows.length) {
        await clearTelegramVerificationLimit(chatId, "customer_data", { database });
        const nextLookup = {
          ...lookup,
          selectedCustomerId: customer.customer_id || null,
          candidateLeadIds: [],
          candidateLabels: [],
          phoneVerified: true,
          bookingOptions: [],
        };
        return {
          state: createLookupState(currentState, "booking_lookup_done", nextLookup, now),
          reply: "Your registered mobile number was verified, but no bookings were found for this CRM record. Please contact our team for assistance.",
          replyMarkup: { remove_keyboard: true },
        };
      }
      const nextLookup = {
        ...lookup,
        selectedCustomerId: customer.customer_id || null,
        phoneVerified: true,
      };
      return {
        state: createLookupState(currentState, "booking_lookup_reference", nextLookup, now),
        reply: TELEGRAM_BOOKING_LOOKUP_REFERENCE_PROMPT,
        replyMarkup: { remove_keyboard: true },
      };
    } catch (error) {
      if (isTransientDatabaseError(error)) return bookingLookupUnavailable(currentState, error);
      throw error;
    }
  }

  if (action === "booking_lookup_reference") {
    if (!lookup.phoneVerified || !lookup.selectedLeadId) {
      const restarted = startTelegramBookingLookup(currentState, now);
      return { state: restarted.state, reply: "Please enter the customer name again to restart verification." };
    }
    let limit;
    try {
      limit = await getTelegramVerificationLimit(chatId, "customer_data", { database });
    } catch (error) {
      if (isTransientDatabaseError(error)) return bookingLookupUnavailable(currentState, error);
      throw error;
    }
    if (limit.lockedUntil && limit.lockedUntil.getTime() > now.getTime()) {
      return {
        state: currentState,
        reply: "Too many incorrect attempts. Please try again after the 10-minute cooldown or contact our team through Live Chat.",
      };
    }
    const reference = String(message || "").trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9-]{1,63}$/.test(reference)) {
      logBookingLookup("Booking ID input rejected as invalid.", {
        chatId,
        currentStep: action,
        fields: { bookingRef: safeLogReference(reference), verificationResult: "invalid_format" },
      });
      return failedBookingVerification({
        chatId,
        currentState,
        lookup,
        reply: "Please enter the Booking ID from your confirmation.",
        database,
        now,
      });
    }
    try {
      logBookingLookup("Booking ID lookup attempted.", {
        chatId,
        currentStep: action,
        fields: {
          bookingRef: safeLogReference(reference),
          leadRef: safeLogReference(lookup.selectedLeadId),
        },
      });
      const bookingResult = await findBookingDetails(
        database,
        lookup.selectedLeadId,
        "booking_id_verification",
        chatId,
      );
      const matches = bookingResult.rows.filter((row) => bookingReferenceMatches(row, reference));
      if (matches.length !== 1) {
        logBookingLookup("Booking ID did not match the verified CRM lead.", {
          chatId,
          currentStep: action,
          fields: {
            bookingRef: safeLogReference(reference),
            databaseResultCount: bookingResult.rows.length,
            matchCount: matches.length,
            verificationResult: "rejected",
            leadRef: safeLogReference(lookup.selectedLeadId),
          },
        });
        return failedBookingVerification({
          chatId,
          currentState,
          lookup,
          reply: "That Booking ID did not match the selected CRM record.",
          database,
          now,
        });
      }
      const [booking] = matches;
      logBookingLookup("Booking ID verification succeeded.", {
        chatId,
        currentStep: action,
        fields: {
          bookingRef: safeLogReference(reference),
          databaseResultCount: bookingResult.rows.length,
          verificationResult: "verified",
          leadRef: safeLogReference(lookup.selectedLeadId),
        },
      });
      return await completeBookingLookup({
        chatId,
        conversationId,
        customer: {
          lead_id: lookup.selectedLeadId,
          customer_id: lookup.selectedCustomerId,
          customer_name: booking.customer_name,
        },
        bookingRows: bookingResult.rows,
        lookup,
        currentState,
        identityMetadata,
        database,
        linkIdentity,
        now,
      });
    } catch (error) {
      if (isTransientDatabaseError(error)) return bookingLookupUnavailable(currentState, error);
      throw error;
    }
  }

  return {
    state: createLookupState(currentState, "booking_lookup_done", lookup, now),
    reply: "For additional assistance, please contact our team through Live Chat.",
  };
}
