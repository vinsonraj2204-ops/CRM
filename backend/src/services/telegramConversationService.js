import { randomUUID } from "node:crypto";
import { pool } from "../db/pool.js";
import { HttpError } from "../errors.js";
import { stableConversationId } from "./conversationIdentity.js";
import {
  createSiteVisit,
  getSiteVisitEmailDetails,
  updateSiteVisit,
} from "./siteVisitService.js";
import { submitSiteVisitConfirmationEmail } from "./channelService.js";
import { getProperty, listProperties } from "./propertyService.js";
import { recordActivity } from "./activityService.js";
import { emitNotificationEvent } from "./notificationSocket.js";
import { startTelegramBookingLookup } from "./telegramBookingLookupService.js";
import { requestConversationHandoff } from "./conversationService.js";
import {
  linkTelegramIdentityToLead,
  normalizeTelegramMobileE164,
  verifyTelegramCustomerPhone,
} from "./telegramIdentityService.js";
import {
  clearTelegramVerificationLimit,
  getTelegramVerificationLimit,
  recordTelegramVerificationFailure,
} from "./telegramVerificationLimitService.js";
import { parseTelegramGreetingName } from "./telegramMessageService.js";

const timeZone = "Asia/Kolkata";
const customerVerificationSessionMs = 10 * 60 * 1000;
const yesAnswers = new Set(["yes", "yeah", "ya", "y", "ok", "okay", "sure", "aama", "seri"]);
const noAnswers = new Set(["no", "nope", "n", "venam", "illa"]);
const customerVerificationQuestion = "Please enter the customer's complete registered Indian mobile number to verify their identity.";
const phoneInstruction = "Please share your contact using the button below or type a 10-digit mobile number (e.g. 9444171990 or +919444171990)";
const phoneQuestion = `${phoneInstruction}. Send /cancel to stop.`;
const invalidPhoneReply = formatBookingError("That phone number isn't valid", phoneInstruction);
const dateQuestion = "What date would you prefer? For example, tomorrow, Sunday, or 25 Dec. Reply /cancel to stop.";
const timeQuestion = "What time would you prefer? For example, 10:30 AM. Reply /cancel to stop.";

function normalizedAnswer(value) {
  return String(value || "").trim().toLowerCase().replace(/[.!?]+$/, "");
}

function getRegisteredPhone(row) {
  return [
    row.phone,
    row.lead_phone,
    row.lead_phone_normalized,
    row.customer_phone,
    row.customer_phone_normalized,
    row.reservation_phone,
    row.deal_phone,
  ].find((value) => normalizeTelegramMobileE164(value)) || null;
}

export function parseTelegramYesNo(value) {
  const answer = normalizedAnswer(value);
  if (yesAnswers.has(answer)) return "yes";
  if (noAnswers.has(answer)) return "no";
  return null;
}

export function parseTelegramGlobalIntent(message, { isCallback = false } = {}) {
  if (isCallback || typeof message !== "string") return null;
  const text = message.trim().toLowerCase().replace(/\s+/g, " ");
  if (/^(?:my booking details|my bookings?|booking details|show (?:me )?my bookings?|check (?:my )?booking(?: details| status)?|view (?:my )?booking(?: details| status)?)[.!? ]*$/.test(text)) {
    return "my_bookings";
  }
  if (/^(?:new property booking|new booking|book a property)[.!? ]*$/.test(text)) return "new_booking";
  if (/^(?:update existing booking|change existing booking)[.!? ]*$/.test(text)) {
    return "update_booking";
  }
  if (/^reschedule site visit[.!? ]*$/.test(text)) {
    return "change_visit";
  }
  if (/^(?:site visit information|site visit details|visit information|visit details)[.!? ]*$/.test(text)) {
    return "site_visit_info";
  }
  if (/^(?:search properties|search property)[.!? ]*$/.test(text)) return "search_properties";
  if (/^(?:ai property recommendations?|property recommendations|recommend a property)[.!? ]*$/.test(text)) {
    return "property_recommendations";
  }
  if (/^(?:ai faq assistant|faq|frequently asked questions)[.!? ]*$/.test(text)) return "faq";
  if (/^(?:human assistant|human assistance|talk to a person|speak to a person|talk to (?:a )?(?:human|real person|representative|agent|someone)|speak to (?:a )?(?:human|real person|representative|agent|someone)|connect me with (?:a )?(?:person|agent|team)|connect me to (?:a )?(?:person|agent|team))[.!? ]*$/.test(text)
    || /\b(?:talk|speak|connect|chat|call|reach)\b.{0,50}\b(?:someone|colleague|team|agent|human|person|representative|employee)\b/i.test(text)
    || /\b(?:colleague|team|agent|human|person|representative|employee)\b.{0,40}\b(?:call|connect|contact|talk|speak|reach)\b/i.test(text)) {
    return "human_assistant";
  }
  if (/^(?:customer feedback|share feedback|give feedback)[.!? ]*$/.test(text)) return "customer_feedback";
  if (/\b(?:cancel|call off)\b.{0,40}\b(?:site visit|appointment|visit)\b/.test(text)) {
    return "cancel_visit";
  }
  if (/\bbook another property\b/.test(text)) return "book_another_property";
  if (/\b(?:change|reschedule)\s+(?:my\s+)?(?:(?:existing|site)\s+)*visit\b/.test(text)) return "change_visit";
  if (/\b(?:when|what time|what date)\b.{0,30}\b(?:my )?(?:site )?visit\b/.test(text)) return "site_visit_info";
  if (/\b(?:talk|speak|connect|chat)\s+(?:to|with)\s+(?:a )?(?:human|person|real person|representative|agent|someone)\b/.test(text)) {
    return "human_assistant";
  }
  if (/\b(?:show|view|check|see)\b.{0,25}\bmy bookings?\b|\bmy booking status\b/.test(text)) {
    return "my_bookings";
  }
  if (/^(?:start over|start again|restart|reset)[.!? ]*$/.test(text)) return "start_over";
  if (/^(?:\/email|update(?:\s+my)?\s+email|change(?:\s+my)?\s+email)[.!? ]*$/.test(text)) return "update_email";
  if (/^(?:update|change)(?:\s+my)?\s+(?:mobile|phone|mobile number|phone number)[.!? ]*$/.test(text)) return "update_mobile";
  if (/^cancel(?:\s+(?:this|current|booking|request|flow))?[.!? ]*$/.test(text)) return "cancel";
  return null;
}

export const telegramMainMenuOptions = [
  { number: "1", label: "My Booking Details", intent: "my_bookings" },
  { number: "2", label: "New Property Booking", intent: "new_booking" },
  { number: "3", label: "Update Existing Booking", intent: "update_booking" },
  { number: "4", label: "Site Visit Information", intent: "site_visit_info" },
  { number: "5", label: "Search Property", intent: "search_properties" },
  { number: "6", label: "AI Property Recommendation", intent: "property_recommendations" },
  { number: "7", label: "Reschedule Site Visit", intent: "change_visit" },
  { number: "8", label: "Cancel Visit", intent: "cancel_visit" },
  { number: "9", label: "Human Assistant", intent: "human_assistant" },
];

export const telegramMainMenuWelcome = [
  "Hi! Welcome to HAVEN Property Assistant.",
  "",
  "How can I help you today? Please choose an option below.",
].join("\n");

export function getTelegramMainMenuReplyMarkup() {
  return {
    inline_keyboard: [
      telegramMainMenuOptions.slice(0, 2),
      telegramMainMenuOptions.slice(2, 4),
      telegramMainMenuOptions.slice(4, 6),
      telegramMainMenuOptions.slice(6, 8),
      telegramMainMenuOptions.slice(8),
    ].map((row) => row.map(({ number, label }) => ({
      text: `${number}. ${label}`,
      callback_data: `haven:menu:${number}`,
    }))),
  };
}

export function parseTelegramMenuSelection({ callbackData, message, menuActive = false } = {}) {
  const callbackMatch = /^haven:menu:([1-9])$/.exec(
    typeof callbackData === "string" ? callbackData.trim() : "",
  );
  const number = callbackMatch?.[1]
    || (menuActive && typeof message === "string" && /^[1-9]$/.test(message.trim())
      ? message.trim()
      : null);
  return telegramMainMenuOptions.find((option) => option.number === number) || null;
}

function clearTelegramBookingState(state) {
  return {
    ...state,
    pendingAction: null,
    pendingActionRetries: 0,
    searchPrompt: false,
    customerName: null,
    customerPhone: null,
    leadId: null,
    verifiedLeadId: null,
    verifiedUntil: null,
    verificationMethod: null,
    verificationOnly: false,
    verificationCandidateLeadIds: [],
    verificationCandidates: [],
    pendingAfterVerification: null,
    pendingAfterVerificationArguments: null,
    verifiedMobile: null,
    bookingDraft: null,
    bookingPropertyChoices: [],
    selectedPropertyId: null,
    selectedVisitId: null,
    visitChoices: [],
    lastProperties: [],
    bookingLookup: null,
    pendingCustomerEmail: null,
    pendingCustomerFeedbackKey: null,
    customerVerificationVersion: 3,
    updated_at: new Date().toISOString(),
  };
}

export async function handleTelegramGlobalIntent({
  intent,
  chatId,
  conversationId,
  state,
  database = pool,
}) {
  const clearedState = clearTelegramBookingState(state);
  if (intent === "my_bookings") {
    return startTelegramBookingLookup(clearedState);
  }
  if (intent === "new_booking") {
    return handleTelegramBookingCommand({
      command: "/book",
      chatId,
      state: clearedState,
      database,
    });
  }
  if (intent === "book_another_property") {
    return handleTelegramBookingCommand({
      command: "/book",
      chatId,
      state: { ...clearedState, lastProperties: [] },
      database,
    });
  }
  if (intent === "change_visit") {
    return handleTelegramBookingCommand({
      command: "/reschedule",
      chatId,
      state: clearedState,
      database,
    });
  }
  if (intent === "update_booking") {
    return {
      reply: "What would you like to update? Reply “site visit date/time” to reschedule, or “email” to update the registered email.",
      state: stateWithAction(clearedState, "select_booking_update"),
    };
  }
  if (intent === "site_visit_info") {
    return handleTelegramBookingCommand({
      command: "/myvisits",
      chatId,
      state: clearedState,
      database,
    });
  }
  if (intent === "cancel_visit") {
    return handleTelegramBookingCommand({
      command: "/cancel",
      argumentsText: "visit",
      chatId,
      state: clearedState,
      database,
    });
  }
  if (intent === "start_over") {
    return {
      reply: "Let's start over. Tell me an area, budget, or property type to begin a new search.",
      state: {
        ...clearedState,
        filters: {},
        lastGoodFilters: {},
        lastProperties: [],
        lastQuestion: null,
      },
    };
  }
  if (intent === "search_properties" || intent === "property_recommendations") {
    return {
      reply: intent === "property_recommendations"
        ? "I'd be happy to recommend available CRM properties. What area, budget, property type, or bedroom count should I use?"
        : "Tell me an area, budget, or property type to search the CRM inventory. You can also say “anything” to browse available properties.",
      state: stateWithAction(clearedState, null, { searchPrompt: true }),
    };
  }
  if (intent === "faq") {
    return {
      reply: "Of course. What would you like to know about properties, pricing, amenities, or the booking process?",
      state: stateWithAction(clearedState, null),
    };
  }
  if (intent === "customer_feedback") {
    return {
      reply: "Please share your feedback for the ShinecoreX team (up to 2,000 characters).",
      state: stateWithAction(clearedState, "customer_feedback", {
        pendingCustomerFeedbackKey: randomUUID(),
      }),
    };
  }
  if (intent === "human_assistant") {
    return {
      reply: "",
      state: clearedState,
      afterPersist: async () => {
        const handoff = conversationId
          ? await requestConversationHandoff(
              conversationId,
              "Customer requested human assistance from the Telegram assistant.",
              { database },
            )
          : false;
        return {
          reply: handoff
            ? "A team member has been notified and will follow up here."
            : "I couldn't locate this conversation. Please send your message again or contact the ShinecoreX team.",
          state: clearedState,
        };
      },
    };
  }
  if (intent === "update_email") {
    if (isTelegramCustomerVerificationActive(state)) {
      return {
        reply: "Please enter the new email address for your CRM record. Mobile-number changes must be handled through Live Chat.",
        state: stateWithAction(state, "customer_email_entry", { pendingCustomerEmail: null }),
      };
    }
    return {
      reply: "For privacy, enter the customer's CRM name first. I will verify the registered mobile number before changing the email.",
      state: stateWithAction(state, "ask_name", {
        customerName: null,
        customerPhone: null,
        verificationOnly: true,
        pendingAfterVerification: "email_update",
        verificationCandidateLeadIds: [],
        verificationCandidates: [],
        verifiedMobile: null,
        bookingDraft: null,
      }),
    };
  }
  if (intent === "update_mobile") {
    return {
      reply: "For your security, mobile-number changes must be handled through Live Chat.",
      state,
    };
  }
  if (intent === "cancel") {
    return {
      reply: "The current chat flow has been cancelled. No confirmed site visit was changed.",
      state: clearedState,
    };
  }
  return null;
}

function localDateParts(date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  return Object.fromEntries(parts.map(({ type, value }) => [type, value]));
}

function dateOnly(year, month, day) {
  const candidate = new Date(Date.UTC(year, month - 1, day));
  if (
    candidate.getUTCFullYear() !== year
    || candidate.getUTCMonth() !== month - 1
    || candidate.getUTCDate() !== day
  ) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function parseTelegramVisitDate(value, now = new Date()) {
  const text = normalizedAnswer(value).replace(/^(?:on|date)\s+/, "");
  const todayParts = localDateParts(now);
  const today = `${todayParts.year}-${todayParts.month}-${todayParts.day}`;
  if (text === "today") return today;
  if (text === "tomorrow") {
    const tomorrow = new Date(`${today}T00:00:00Z`);
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    return tomorrow.toISOString().slice(0, 10);
  }

  const weekdayNames = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  const weekday = weekdayNames.indexOf(text);
  if (weekday >= 0) {
    const todayDate = new Date(`${today}T00:00:00Z`);
    const difference = (weekday - todayDate.getUTCDay() + 7) % 7 || 7;
    todayDate.setUTCDate(todayDate.getUTCDate() + difference);
    return todayDate.toISOString().slice(0, 10);
  }

  const monthNames = [
    "jan", "feb", "mar", "apr", "may", "jun",
    "jul", "aug", "sep", "oct", "nov", "dec",
  ];
  const namedMonth = /^(?:(\d{1,2})\s+([a-z]+)|([a-z]+)\s+(\d{1,2}))(?:,?\s+(\d{4}))?$/.exec(text);
  if (namedMonth) {
    const day = Number(namedMonth[1] || namedMonth[4]);
    const monthText = (namedMonth[2] || namedMonth[3]).slice(0, 3);
    const month = monthNames.indexOf(monthText) + 1;
    if (!month) return null;
    let year = Number(namedMonth[5] || todayParts.year);
    let result = dateOnly(year, month, day);
    if (!result) return null;
    if (!namedMonth[5] && result < today) {
      year += 1;
      result = dateOnly(year, month, day);
    }
    return result;
  }

  const numericDate = /^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{4}))?$/.exec(text);
  if (numericDate) {
    let year = Number(numericDate[3] || todayParts.year);
    let result = dateOnly(year, Number(numericDate[2]), Number(numericDate[1]));
    if (!result) return null;
    if (!numericDate[3] && result < today) {
      year += 1;
      result = dateOnly(year, Number(numericDate[2]), Number(numericDate[1]));
    }
    return result;
  }
  return null;
}

export function parseTelegramVisitTime(value) {
  const match = /^(?:at\s*)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(normalizedAnswer(value));
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2] || 0);
  const meridiem = match[3]?.toLowerCase();
  if (minute > 59 || hour > 23 || (meridiem && (hour < 1 || hour > 12))) return null;
  if (meridiem) {
    hour %= 12;
    if (meridiem === "pm") hour += 12;
  }
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

export function telegramLocalDateTimeToIso(date, time) {
  if (!dateOnly(...date.split("-").map(Number))) return null;
  const parsedTime = parseTelegramVisitTime(time);
  if (!parsedTime) return null;
  return new Date(`${date}T${parsedTime}:00+05:30`).toISOString();
}

function formatVisitTime(value) {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone,
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

function displayStatus(status) {
  return ["Pending Assignment", "Pending Confirmation", "Pending confirmation"].includes(status)
    ? "Pending"
    : status;
}

export function formatTelegramSiteVisits(visits) {
  if (!visits.length) return "There are no site visits on your Telegram-linked CRM record.";
  return [
    "Your site visits:",
    ...visits.map((visit, index) => [
      `${index + 1}. ${visit.property_name || "Property"}${visit.property_location ? ` | ${visit.property_location}` : ""}`,
      `Visit: ${formatVisitTime(visit.starts_at)}`,
      `Status: ${displayStatus(visit.status)}`,
      `Reference: ${visit.reference}`,
    ].join(" | ")),
  ].join("\n");
}

export function isTelegramCustomerVerificationActive(state, now = new Date()) {
  const expiresAt = Date.parse(state?.verifiedUntil || "");
  return state?.customerVerificationVersion === 3
    && [
      "full_mobile_number",
      "telegram_contact",
      "telegram_booking_lookup_phone_last4",
      "telegram_booking_lookup_phone_and_reference",
    ].includes(state?.verificationMethod)
    && Boolean(state?.verifiedLeadId)
    && Number.isFinite(expiresAt)
    && expiresAt > now.getTime();
}

function verificationPromptReply() {
  return customerVerificationQuestion;
}

function formatCustomerRecordDate(value, recordType) {
  if (!value) return "Not recorded";
  if (recordType === "Site visit") return formatVisitTime(value);
  const date = String(value).slice(0, 10);
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "UTC",
    dateStyle: "medium",
  }).format(new Date(`${date}T00:00:00.000Z`));
}

export function formatTelegramVerifiedCustomer(lead, records) {
  const lines = [
    `Customer Name: ${lead.customer_name}`,
    "Verification: Successful",
  ];
  if (!records.length) {
    lines.push("No bookings found for this CRM customer.");
    return lines.join("\n");
  }
  for (const record of records) {
    lines.push(
      "",
      `Record: ${record.record_type}`,
      `Associated Property: ${record.property_name || "Property"}`,
      `Location: ${record.property_location || "Not recorded"}`,
      `Date: ${formatCustomerRecordDate(record.record_date, record.record_type)}`,
      `Status: ${displayStatus(record.status)}`,
    );
  }
  return lines.join("\n");
}

export async function getTelegramChatLead(chatId, { database = pool } = {}) {
  const result = await database.query(
    `SELECT i.lead_id, i.metadata, l.customer_id, l.customer_name,
            COALESCE(NULLIF(BTRIM(l.phone), ''), NULLIF(BTRIM(l.phone_normalized), ''),
                     NULLIF(BTRIM(c.phone), ''), NULLIF(BTRIM(c.phone_normalized), '')) AS phone,
            l.email, l.property_id,
            p.name AS interested_property
     FROM lead_identities i
     JOIN leads l ON l.id = i.lead_id
     LEFT JOIN customers c ON c.id = l.customer_id
     LEFT JOIN properties p ON p.id = l.property_id
     WHERE i.channel = 'telegram' AND i.external_id = $1
     LIMIT 1`,
    [String(chatId)],
  );
  return result.rows[0] || null;
}

async function getTelegramLeadById(leadId, { database = pool } = {}) {
  if (!leadId) return null;
  const result = await database.query(
    `SELECT l.id AS lead_id, l.customer_id, l.customer_name,
            COALESCE(NULLIF(BTRIM(l.phone), ''), NULLIF(BTRIM(l.phone_normalized), ''),
                     NULLIF(BTRIM(c.phone), ''), NULLIF(BTRIM(c.phone_normalized), ''),
                     NULLIF(BTRIM(booking.customer_phone), ''),
                     NULLIF(BTRIM(deal.customer_phone), '')) AS phone,
            l.phone AS lead_phone,
            l.phone_normalized AS lead_phone_normalized,
            c.phone AS customer_phone,
            c.phone_normalized AS customer_phone_normalized,
            booking.customer_phone AS reservation_phone,
            deal.customer_phone AS deal_phone,
            COALESCE(l.email, c.email) AS email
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
       ORDER BY d.created_at DESC
       LIMIT 1
     ) deal ON TRUE
     WHERE l.id = $1
     LIMIT 1`,
    [leadId],
  );
  const lead = result.rows[0];
  return lead ? { ...lead, phone: getRegisteredPhone(lead) } : null;
}

export async function listTelegramSiteVisits(chatId, {
  leadId = null,
  mode = "all",
  database = pool,
  now = new Date(),
} = {}) {
  const lead = await getTelegramLeadById(leadId, { database });
  if (!lead) return { lead: null, visits: [] };
  const conditions = [
    "(v.lead_id = $1 OR ($2::uuid IS NOT NULL AND visit_lead.customer_id = $2))",
  ];
  if (mode === "next") {
    conditions.push("v.starts_at >= $3");
    conditions.push("v.status NOT IN ('Cancelled', 'Completed')");
  }
  const values = [lead.lead_id, lead.customer_id || null];
  if (mode === "next") values.push(now.toISOString());
  const result = await database.query(
    `SELECT v.id, v.lead_id, v.starts_at, v.timezone, v.status,
            COALESCE(p.name, v.property_snapshot->>'property_name') AS property_name,
            COALESCE(p.location, v.property_snapshot->>'location', '') AS property_location,
            ('SV-' || UPPER(SUBSTRING(REPLACE(v.id::text, '-', ''), 1, 12))) AS reference
     FROM site_visits v
     JOIN leads visit_lead ON visit_lead.id = v.lead_id
     LEFT JOIN properties p ON p.id = v.property_id
     WHERE ${conditions.join(" AND ")}
     ORDER BY ${mode === "next" ? "v.starts_at ASC" : "v.starts_at DESC"}, v.created_at DESC
     LIMIT 50`,
    values,
  );
  console.info("[TELEGRAM] Site visit query completed.", {
    mode,
    resultCount: result.rowCount,
  });
  return { lead, visits: result.rows };
}

async function listTelegramCustomerRecords(leadId, { database = pool } = {}) {
  const result = await database.query(
    `WITH customer_scope AS (
       SELECT id AS lead_id FROM leads WHERE id = $1
       UNION
       SELECT sibling.id
       FROM leads root
       JOIN leads sibling ON sibling.customer_id = root.customer_id
       WHERE root.id = $1 AND root.customer_id IS NOT NULL
     )
     SELECT record_type, property_name, property_location, record_date, status
     FROM (
       SELECT 'Booking'::text AS record_type, p.name AS property_name, p.location AS property_location,
              r.reservation_date::text AS record_date, r.status, r.created_at AS sort_date
       FROM property_reservations r
       JOIN properties p ON p.id = r.property_id
       WHERE r.lead_id IN (SELECT lead_id FROM customer_scope)
       UNION ALL
       SELECT 'Site visit'::text, COALESCE(p.name, v.property_snapshot->>'property_name'),
              COALESCE(p.location, v.property_snapshot->>'location', ''),
              v.starts_at::text, v.status, v.created_at
       FROM site_visits v
       LEFT JOIN properties p ON p.id = v.property_id
       WHERE v.lead_id IN (SELECT lead_id FROM customer_scope)
       UNION ALL
       SELECT 'Booking'::text, p.name, p.location, d.created_at::date::text,
              d.stage, d.created_at
       FROM deals d
       JOIN properties p ON p.id = d.property_id
       WHERE d.lead_id IN (SELECT lead_id FROM customer_scope)
         AND d.archived_at IS NULL AND d.stage IN ('Booked', 'Closed Won')
     ) records
     ORDER BY sort_date DESC
     LIMIT 50`,
    [leadId],
  );
  return result.rows;
}

function formatBookingError(problem, fix) {
  const clean = (value) => String(value || "").replace(/(?:reply|send)\s+\/cancel\s+to\s+stop\.?/gi, "").trim().replace(/[. ]+$/, "");
  return `${clean(problem)}. ${clean(fix)}. Send /cancel to stop.`;
}

function retryStep(state, question) {
  const retries = Number(state.pendingActionRetries || 0);
  if (retries >= 1) {
    return {
      state: { ...state, pendingAction: null, pendingActionRetries: 0, bookingDraft: null },
      reply: formatBookingError("I couldn't understand that step, so I've stopped this flow", "Start again with /book"),
    };
  }
  return {
    state: { ...state, pendingActionRetries: retries + 1 },
    reply: formatBookingError("I couldn't understand that response", question || "Please try again"),
  };
}

async function retryVerification(state, question, showContactButton, {
  chatId,
  database,
  now = new Date(),
} = {}) {
  const limit = await recordTelegramVerificationFailure(chatId, "customer_data", {
    database,
    now,
    previousAttempts: Number(state.verificationAttempts || 0),
  });
  if (limit.lockedUntil) {
    return {
      state: stateWithAction(state, null, {
        verificationAttempts: limit.attempts,
        verificationCandidateLeadIds: [],
        verificationCandidates: [],
        verificationLockedUntil: limit.lockedUntil.toISOString(),
        verifiedLeadId: null,
        verifiedUntil: null,
        verificationMethod: null,
        customerName: null,
        customerPhone: null,
        leadId: null,
        pendingAfterVerification: null,
        verifiedMobile: null,
        bookingDraft: null,
        linkingNewLead: false,
      }),
      reply: "Too many incorrect attempts. I haven't shown any customer information. Please try again in 10 minutes or send /human for help.",
      replyMarkup: { remove_keyboard: true },
    };
  }
  const attemptsLeft = 3 - limit.attempts;
  return {
    state: { ...state, verificationAttempts: limit.attempts },
    reply: `${question} ${attemptsLeft} ${attemptsLeft === 1 ? "attempt" : "attempts"} left. Reply /cancel to stop.`,
    ...(showContactButton ? {
      replyMarkup: {
        keyboard: [[{ text: "Share my number", request_contact: true }]],
        resize_keyboard: true,
        one_time_keyboard: true,
      },
    } : {}),
  };
}

function stateWithAction(state, pendingAction, extra = {}) {
  return {
    ...state,
    ...extra,
    customerVerificationVersion: 3,
    pendingAction,
    pendingActionRetries: 0,
    updated_at: new Date().toISOString(),
  };
}

export function startTelegramBookingForProperty(state, property) {
  const bookingDraft = {
    stage: "collecting",
    propertyId: property.id,
    propertyName: property.name,
    propertyCode: property.property_code,
  };
  return {
    state: stateWithAction(state, "ask_booking_name", {
      customerName: null,
      customerPhone: null,
      leadId: null,
      verifiedLeadId: null,
      verifiedUntil: null,
      verificationMethod: null,
      verificationOnly: false,
      pendingAfterVerification: null,
      verificationCandidateLeadIds: [],
      verificationCandidates: [],
      selectedPropertyId: property.id,
      bookingPropertyChoices: [],
      bookingDraft,
    }),
    reply: `Selected ${property.name}${property.property_code ? ` (${property.property_code})` : ""}. What name and email address should I use for the booking?`,
  };
}

async function finishTelegramCustomerVerification({
  chatId,
  conversationId,
  lead,
  state,
  identityMetadata,
  database,
  linkIdentity,
  now,
}) {
  const verifiedUntil = new Date(now.getTime() + customerVerificationSessionMs).toISOString();
  const verifiedIdentityMetadata = {
    ...identityMetadata,
    verified: true,
    customer_verification_expires_at: verifiedUntil,
    linked_via: "full_mobile_number",
  };
  const linkedLead = await linkIdentity({
    chatId,
    conversationId,
    leadId: lead.id,
    identityMetadata: verifiedIdentityMetadata,
    linkedVia: "telegram_customer_full_phone",
    allowVerifiedCustomerSwitch: true,
    database,
    now,
  });
  await clearTelegramVerificationLimit(chatId, "customer_data", { database });
  if (state.pendingAfterVerification === "email_update") {
    return {
      state: stateWithAction(state, "customer_email_entry", {
        customerName: lead.customer_name,
        leadId: lead.id,
        verifiedLeadId: lead.id,
        verifiedUntil,
        verificationMethod: "full_mobile_number",
        verificationCandidateLeadIds: [],
        verificationCandidates: [],
        verificationAttempts: 0,
        verificationLockedUntil: null,
        verificationOnly: false,
        pendingAfterVerification: null,
        pendingCustomerEmail: null,
        verifiedMobile: null,
      }),
      reply: "Verification successful. Please enter the new email address for your CRM record. Mobile-number changes must be handled through Live Chat.",
      customer: { name: lead.customer_name },
      identityMetadata: verifiedIdentityMetadata,
      replyMarkup: { remove_keyboard: true },
    };
  }
  if (state.pendingAfterVerification === "site_visit_view") {
    const { visits } = await listTelegramSiteVisits(chatId, {
      leadId: lead.id,
      mode: "all",
      database,
    });
    return {
      state: stateWithAction(state, null, {
        customerName: lead.customer_name,
        leadId: lead.id,
        verifiedLeadId: lead.id,
        verifiedUntil,
        verificationMethod: "full_mobile_number",
        verificationCandidateLeadIds: [],
        verificationCandidates: [],
        verificationAttempts: 0,
        verificationLockedUntil: null,
        verificationOnly: false,
        pendingAfterVerification: null,
        pendingAfterVerificationArguments: null,
        verifiedMobile: null,
      }),
      reply: visits.length
        ? formatTelegramSiteVisits(visits)
        : "There are no site visits on this verified CRM record.",
      customer: { name: lead.customer_name },
      identityMetadata: verifiedIdentityMetadata,
      replyMarkup: { remove_keyboard: true },
    };
  }
  if (["site_visit_reschedule", "site_visit_cancel"].includes(state.pendingAfterVerification)) {
    const command = state.pendingAfterVerification === "site_visit_reschedule"
      ? "/reschedule"
      : "/cancel";
    const nextState = stateWithAction(state, null, {
      customerName: lead.customer_name,
      leadId: lead.id,
      verifiedLeadId: lead.id,
      verifiedUntil,
      verificationMethod: "full_mobile_number",
      verificationCandidateLeadIds: [],
      verificationCandidates: [],
      verificationAttempts: 0,
      verificationLockedUntil: null,
      verificationOnly: false,
      pendingAfterVerification: null,
      pendingAfterVerificationArguments: null,
      verifiedMobile: null,
    });
    const result = await handleTelegramBookingCommand({
      command,
      argumentsText: state.pendingAfterVerificationArguments || "",
      chatId,
      state: nextState,
      database,
    });
    return {
      ...result,
      customer: { name: lead.customer_name },
      identityMetadata: verifiedIdentityMetadata,
    };
  }
  const records = await listTelegramCustomerRecords(lead.id, { database });
  const nextState = stateWithAction(state, null, {
    customerName: lead.customer_name,
    customerPhone: null,
    leadId: lead.id,
    verifiedLeadId: lead.id,
    verifiedUntil,
    verificationMethod: "full_mobile_number",
    verificationCandidateLeadIds: [],
    verificationCandidates: [],
    verificationAttempts: 0,
    verificationReferenceAttempts: 0,
    verificationLockedUntil: null,
    verificationOnly: false,
    verifiedMobile: null,
  });
  return {
    state: nextState,
    reply: formatTelegramVerifiedCustomer({ ...lead, ...linkedLead }, records),
    customer: { name: lead.customer_name },
    identityMetadata: verifiedIdentityMetadata,
    replyMarkup: { remove_keyboard: true },
  };
}

async function nameMatchRows(name, database) {
  const search = String(name).trim().replace(/[!%_]/g, "!$&");
  const result = await database.query(
    `SELECT l.id,
            COALESCE(NULLIF(BTRIM(l.phone), ''), NULLIF(BTRIM(l.phone_normalized), ''),
                     NULLIF(BTRIM(c.phone), ''), NULLIF(BTRIM(c.phone_normalized), ''),
                     NULLIF(BTRIM(booking.customer_phone), ''),
                     NULLIF(BTRIM(deal.customer_phone), '')) AS phone,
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
       ORDER BY d.created_at DESC
       LIMIT 1
     ) deal ON TRUE
     WHERE (
       LOWER(BTRIM(l.customer_name)) LIKE '%' || LOWER(BTRIM($1)) || '%' ESCAPE '!'
       OR LOWER(BTRIM(COALESCE(c.full_name, ''))) LIKE '%' || LOWER(BTRIM($1)) || '%' ESCAPE '!'
       OR EXISTS (
         SELECT 1 FROM property_reservations r
         WHERE r.lead_id = l.id
           AND LOWER(BTRIM(r.customer_name)) LIKE '%' || LOWER(BTRIM($1)) || '%' ESCAPE '!'
       )
       OR EXISTS (
         SELECT 1 FROM deals d
         WHERE d.lead_id = l.id AND d.archived_at IS NULL
           AND LOWER(BTRIM(COALESCE(d.customer_name, ''))) LIKE '%' || LOWER(BTRIM($1)) || '%' ESCAPE '!'
       )
     )
     ORDER BY l.updated_at DESC
     LIMIT 20`,
    [search],
  );
  return result.rows;
}

async function createTelegramBookingOutcome({
  chatId,
  conversationId,
  state,
  draft,
  database,
  createVisit,
  getEmailDetails,
  submitBookingEmail,
}) {
  const lead = state.leadId ? await getTelegramLeadById(state.leadId, { database }) : null;
  if (!lead) throw new HttpError(404, "Verified CRM customer record was not found.", "TELEGRAM_LEAD_NOT_FOUND");
  const propertyId = state.selectedPropertyId || draft.propertyId;
  if (!propertyId) throw new HttpError(400, "Select a property before creating a site visit.", "TELEGRAM_PROPERTY_REQUIRED");
  const phone = normalizeTelegramMobileE164(draft.phone || state.customerPhone || lead.phone);
  if (!phone) throw new HttpError(400, "A valid mobile number is required to create this site visit.", "TELEGRAM_PHONE_REQUIRED");
  const visit = await createVisit({
    lead_id: lead.lead_id,
    property_id: propertyId,
    property_source: "CRM",
    original_source_property_id: propertyId,
    customer_name: state.customerName || draft.customerName || lead.customer_name,
    phone,
    email: draft.email || lead.email || null,
    starts_at: draft.startsAt,
    timezone: timeZone,
    customer_location: "At the property",
    source: "Telegram",
    telegram_chat_id: String(chatId),
    conversation_id: conversationId,
    idempotency_key: `telegram:${chatId}:${propertyId}:${draft.startsAt}`,
  }, {
    database,
    allowCustomerWideLookup: draft.customerVerified === true,
  });
  if (visit.already_booked) {
    const existing = visit.existing_booking;
    return {
      reply: [
        `You already have an active site visit for ${existing?.property_name || "this property"}.`,
        existing?.starts_at ? `Visit: ${formatVisitTime(existing.starts_at)}` : null,
        existing?.status ? `Status: ${displayStatus(existing.status)}` : null,
        `Reference: ${existing?.reference || visit.reference}`,
      ].filter(Boolean).join("\n"),
      requirements: {
        telegram_search_state: stateWithAction(state, null, {
          bookingDraft: null,
          selectedPropertyId: null,
          selectedVisitId: null,
          leadId: lead.lead_id,
        }),
      },
      state: stateWithAction(state, null, {
        bookingDraft: null,
        selectedPropertyId: null,
        selectedVisitId: null,
        leadId: lead.lead_id,
      }),
      budget: lead.budget ?? null,
    };
  }

  let emailCommunication;
  try {
    const emailVisit = await getEmailDetails(visit.id, database);
    if (!emailVisit) throw new Error("Saved Telegram booking could not be loaded for email submission.");
    emailCommunication = await submitBookingEmail(emailVisit, { database });
  } catch (error) {
    console.error("Telegram site-visit confirmation email could not be dispatched.", {
      errorCode: error?.code || error?.name || "EMAIL_DELIVERY_FAILED",
    });
    emailCommunication = { status: "Failed", submittedAt: null };
  }

  const nextState = stateWithAction(state, null, {
    bookingDraft: null,
    selectedPropertyId: null,
    selectedVisitId: null,
    leadId: lead.lead_id,
  });
  const property = visit.property || {};
  const location = [property.location, property.city].filter(Boolean).join(", ");
  if (!visit.status || !visit.reference) {
    throw new HttpError(502, "The CRM saved the request without returning its status and reference.", "TELEGRAM_BOOKING_RESULT_INCOMPLETE");
  }
  return {
    reply: [
      "Your property booking request has been submitted successfully.",
      `Customer: ${visit.lead?.customer_name || state.customerName || draft.customerName || lead.customer_name}`,
      `Property: ${property.name || visit.property_snapshot?.property_name || draft.propertyName || "Selected property"}`,
      `Location: ${location || property.location || "Not provided"}`,
      `Booking ID: ${visit.reference}`,
      `Status: ${visit.status}`,
      "Our property team will contact you when the request is confirmed.",
      ...(emailCommunication?.status === "Submitted"
        ? ["The confirmation email was accepted by our SMTP server."]
        : ["We could not submit the confirmation email. Our team can provide assistance."]),
    ].join("\n"),
    requirements: { telegram_search_state: nextState },
    state: nextState,
    budget: lead.budget ?? null,
  };
}

async function updateVerifiedCustomerEmail({ leadId, conversationId, email, database }) {
  const client = await database.connect();
  let notificationId = null;
  try {
    await client.query("BEGIN");
    const leadResult = await client.query(
      "SELECT id, customer_id, customer_name FROM leads WHERE id = $1 FOR UPDATE",
      [leadId],
    );
    const lead = leadResult.rows[0];
    if (!lead) throw new HttpError(404, "The verified CRM customer could not be found.", "TELEGRAM_CUSTOMER_NOT_FOUND");

    const leadConflict = await client.query(
      `SELECT 1 FROM leads
       WHERE email_normalized = $1 AND id <> $2
         AND ($3::uuid IS NULL OR customer_id IS DISTINCT FROM $3::uuid)
       LIMIT 1`,
      [email, leadId, lead.customer_id],
    );
    const customerConflict = lead.customer_id
      ? await client.query(
        "SELECT 1 FROM customers WHERE email_normalized = $1 AND id <> $2 LIMIT 1",
        [email, lead.customer_id],
      )
      : { rowCount: 0 };
    if (leadConflict.rowCount || customerConflict.rowCount) {
      throw new HttpError(409, "That email address is already associated with another CRM customer.", "TELEGRAM_EMAIL_CONFLICT");
    }

    await client.query(
      "UPDATE leads SET email = $2, email_normalized = $2, updated_at = NOW() WHERE id = $1",
      [leadId, email],
    );
    if (lead.customer_id) {
      await client.query(
        "UPDATE customers SET email = $2, email_normalized = $2, updated_at = NOW() WHERE id = $1",
        [lead.customer_id, email],
      );
    }
    await client.query(
      "UPDATE property_reservations SET customer_email = $2, updated_at = NOW() WHERE lead_id = $1",
      [leadId, email],
    );
    await client.query(
      "UPDATE deals SET customer_email = $2, updated_at = NOW() WHERE lead_id = $1 AND archived_at IS NULL",
      [leadId, email],
    );
    await recordActivity({
      activity_key: `telegram-email-update:${randomUUID()}`,
      employee_name: "Telegram customer",
      action: "customer_email_updated",
      module: "telegram",
      record_id: leadId,
      customer_name: lead.customer_name,
    }, { database: client });
    const notification = await client.query(
      `INSERT INTO notifications (kind, channel, title, body, lead_id, conversation_id)
       VALUES ('customer_message', 'telegram', 'Customer email updated',
               'A customer updated their registered CRM email address via Telegram.',
               $1, $2)
       RETURNING id::text`,
      [leadId, conversationId],
    );
    notificationId = notification.rows[0]?.id || null;
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    if (error?.code === "23505") {
      throw new HttpError(409, "That email address is already associated with another CRM customer.", "TELEGRAM_EMAIL_CONFLICT");
    }
    throw error;
  } finally {
    client.release();
  }
  if (notificationId) {
    emitNotificationEvent("notification:created", {
      notificationId,
      channel: "telegram",
      kind: "customer_message",
    });
  }
}

export async function advanceTelegramPendingAction({
  chatId,
  conversationId,
  message,
  state,
  identityMetadata = {},
  contactPhone = null,
  database = pool,
  createVisit = createSiteVisit,
  getEmailDetails = getSiteVisitEmailDetails,
  submitBookingEmail = submitSiteVisitConfirmationEmail,
  verifyPhone = verifyTelegramCustomerPhone,
  linkIdentity = linkTelegramIdentityToLead,
  now = new Date(),
}) {
  const action = state.pendingAction;
  const text = String(message || "").trim();
  const consent = parseTelegramYesNo(text);
  const draft = { ...(state.bookingDraft || {}) };
  const lockedUntil = Date.parse(state.verificationLockedUntil || "");
  if (
    ["ask_name", "select_verification_candidate", "verify_phone_last4", "verify_phone_contact", "verify_booking_reference"].includes(action)
    && Number.isFinite(lockedUntil)
    && lockedUntil > now.getTime()
  ) {
    return {
      state,
      reply: "Too many incorrect attempts. Please try again in 10 minutes or send /human for help.",
    };
  }
  if (action === "greet_name") {
    const name = parseTelegramGreetingName(text);
    if (!name) {
      return {
        state,
        reply: "May I know your name, please?",
      };
    }
    return {
      state: stateWithAction(state, null, {
        customerName: name,
        customerVerificationVersion: 3,
      }),
      reply: `Nice to meet you, ${name}! Are you looking to buy or sell a property?`,
      customer: { name },
    };
  }
  if (["verify_phone_last4", "verify_booking_reference"].includes(action)) {
    const limit = await getTelegramVerificationLimit(chatId, "customer_data", { database });
    if (limit.lockedUntil && limit.lockedUntil.getTime() > now.getTime()) {
      return {
        state,
        reply: "Too many incorrect attempts. Please try again in 10 minutes or send /human for help.",
      };
    }
  }

  if (action === "customer_feedback") {
    const feedback = text.trim();
    if (feedback.length < 3) {
      return { state, reply: "Please share a little more feedback, or send /cancel to stop." };
    }
    if (feedback.length > 2000) {
      return { state, reply: "Please keep your feedback under 2,000 characters, or send /cancel to stop." };
    }
    const isVerified = Boolean(state.verifiedLeadId)
      && isTelegramCustomerVerificationActive(state, now);
    await recordActivity({
      activity_key: `telegram-feedback:${conversationId}:${state.pendingCustomerFeedbackKey || randomUUID()}`,
      employee_name: "Telegram customer",
      action: `Customer feedback: ${feedback}`,
      module: "telegram",
      record_id: isVerified ? state.verifiedLeadId : conversationId,
      customer_name: isVerified ? state.customerName : null,
    }, { database });
    return {
      state: stateWithAction(state, null, { pendingCustomerFeedbackKey: null }),
      reply: "Thank you. Your feedback has been shared with the ShinecoreX team.",
    };
  }

  if (action === "select_booking_update") {
    if (/\b(?:email|email address)\b/i.test(text)) {
      return handleTelegramGlobalIntent({
        intent: "update_email",
        chatId,
        conversationId,
        state,
        database,
      });
    }
    if (/\b(?:site visit|visit|date|time|reschedule)\b/i.test(text)) {
      return handleTelegramGlobalIntent({
        intent: "change_visit",
        chatId,
        conversationId,
        state,
        database,
      });
    }
    return {
      state,
      reply: "Please choose “site visit date/time” or “email”.",
    };
  }

  if (action === "customer_email_entry") {
    if (!isTelegramCustomerVerificationActive(state, now)) {
      return {
        state: stateWithAction(state, "ask_name", {
          customerName: null,
          customerPhone: null,
          verificationOnly: true,
          pendingAfterVerification: "email_update",
          verificationCandidateLeadIds: [],
          verificationCandidates: [],
          bookingDraft: null,
        }),
        reply: "Your verification session expired. Enter the customer's CRM name and verify the registered mobile number to continue.",
      };
    }
    const email = text.trim().toLowerCase();
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return {
        state,
        reply: "Please enter a valid email address. Mobile-number changes must be handled through Live Chat.",
      };
    }
    return {
      state: stateWithAction(state, "confirm_customer_email_update", {
        pendingCustomerEmail: email,
      }),
      reply: `Confirm changing your CRM email address to ${email}? Reply Yes or No.`,
    };
  }

  if (action === "confirm_customer_email_update") {
    if (consent === "no") {
      return {
        state: stateWithAction(state, null, { pendingCustomerEmail: null }),
        reply: "Email update cancelled. No CRM contact details were changed.",
      };
    }
    if (consent !== "yes") {
      return { state, reply: "Please reply Yes to confirm the email update or No to cancel." };
    }
    if (!isTelegramCustomerVerificationActive(state, now) || !state.verifiedLeadId) {
      return {
        state: stateWithAction(state, "ask_name", {
          customerName: null,
          customerPhone: null,
          verificationOnly: true,
          pendingAfterVerification: "email_update",
          pendingCustomerEmail: null,
          verificationCandidateLeadIds: [],
          verificationCandidates: [],
        }),
        reply: "Your verification session expired. Enter the customer's CRM name and verify the registered mobile number to continue.",
      };
    }
    try {
      await updateVerifiedCustomerEmail({
        leadId: state.verifiedLeadId,
        conversationId,
        email: state.pendingCustomerEmail,
        database,
      });
    } catch (error) {
      if (error?.code === "TELEGRAM_EMAIL_CONFLICT") {
        return {
          state: stateWithAction(state, "customer_email_entry", { pendingCustomerEmail: null }),
          reply: "That email address is already associated with another CRM customer. Please enter a different email address.",
        };
      }
      throw error;
    }
    return {
      state: stateWithAction(state, null, { pendingCustomerEmail: null }),
      reply: "Your CRM email address has been updated. Mobile-number changes must be handled through Live Chat.",
    };
  }

  if (action === "ask_name") {
    const name = text.replace(/\s+/g, " ").trim();
    if (
      name.length < 2
      || name.length > 160
      || /[0-9]/.test(name)
      || ["hi", "hello", "hey"].includes(normalizedAnswer(name))
      || consent
    ) {
      return { ...retryStep(state, "What is your name?"), customer: null };
    }
    if (draft.stage === "collecting" && draft.propertyId && !state.verificationOnly) {
      return {
        state: stateWithAction(state, "ask_visit_date", {
          customerName: name,
          linkingNewLead: true,
          bookingDraft: { ...draft, customerName: name },
        }),
        reply: dateQuestion,
        customer: { name },
      };
    }
    const matches = await nameMatchRows(name, database);
    if (!matches.length) {
      return {
        state: stateWithAction(state, null, {
          customerName: null,
          customerPhone: null,
          leadId: null,
          verifiedLeadId: null,
          verifiedUntil: null,
          pendingAfterVerification: null,
          verificationCandidateLeadIds: [],
          verificationCandidates: [],
          verificationOnly: false,
          bookingDraft: null,
          selectedPropertyId: null,
          selectedVisitId: null,
        }),
        reply: "I couldn't find a CRM record matching that name. To start a new property enquiry, send /book or /human for help.",
      };
    }
    const candidates = matches.filter((lead) => normalizeTelegramMobileE164(getRegisteredPhone(lead)));
    if (!candidates.length) {
      return {
        state: stateWithAction(state, null, {
          customerName: null,
          verificationCandidateLeadIds: [],
          verificationCandidates: [],
          pendingAfterVerification: null,
        }),
        reply: "I found a matching CRM record, but it has no registered mobile number to verify. Please send /human for help.",
      };
    }
    return {
      state: stateWithAction(state, "verify_phone_last4", {
        customerName: null,
        verificationCandidateLeadIds: candidates.map((candidate) => candidate.id),
        verificationCandidates: [],
        verificationAttempts: Number(state.verificationAttempts || 0),
        verificationReferenceAttempts: 0,
        verificationLockedUntil: null,
      }),
      reply: verificationPromptReply(),
    };
  }

  if (action === "select_verification_candidate") {
    const storedCandidates = Array.isArray(state.verificationCandidates) ? state.verificationCandidates : [];
    const candidateIds = Array.isArray(state.verificationCandidateLeadIds) && state.verificationCandidateLeadIds.length
      ? state.verificationCandidateLeadIds
      : storedCandidates.map((candidate) => candidate.id).filter(Boolean);
    return {
      state: stateWithAction(state, candidateIds.length ? "verify_phone_last4" : "ask_name", {
        customerName: null,
        verificationCandidateLeadIds: candidateIds,
        verificationCandidates: [],
        verificationAttempts: 0,
      }),
      reply: candidateIds.length
        ? verificationPromptReply()
        : "Please enter the customer's CRM name first so I can verify the booking.",
    };
  }

  if (action === "ask_booking_name") {
    const name = text.replace(/\s+/g, " ").trim();
    if (
      name.length < 2
      || name.length > 160
      || /[0-9]/.test(name)
      || ["hi", "hello", "hey"].includes(normalizedAnswer(name))
      || consent
    ) {
      return retryStep(state, "What name should I use for the booking?");
    }
    const bookingDraft = { ...draft, customerName: name };
    return {
      state: stateWithAction(state, "ask_booking_email", {
        customerName: name,
        bookingDraft,
      }),
      reply: "What email address should I use for the booking?",
      customer: { name },
    };
  }

  if (action === "ask_booking_email") {
    const email = text.trim().toLowerCase();
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return retryStep(state, "Please enter a valid email address.");
    }
    const bookingDraft = { ...draft, email };
    return {
      state: stateWithAction(state, "ask_visit_date", { bookingDraft }),
      reply: dateQuestion,
    };
  }

  if (action === "verify_phone_contact") {
    return {
      state: stateWithAction(state, "ask_name", {
        customerName: null,
        verificationCandidateLeadIds: [],
        verificationCandidates: [],
      }),
      reply: "For privacy, please enter the customer's CRM name first. I will then ask for the complete registered mobile number.",
      replyMarkup: { remove_keyboard: true },
    };
  }

  if (action === "verify_booking_reference") {
    const reference = text.slice(0, 40);
    const validReference = /^[A-Za-z0-9][A-Za-z0-9-]{2,39}$/.test(reference);
    const matched = validReference
      ? await database.query(
        `SELECT DISTINCT v.lead_id
         FROM site_visits v
         WHERE v.lead_id = ANY($1::uuid[])
           AND v.source IN ('AI Agent', 'Telegram')
           AND v.status <> 'Cancelled'
           AND (
             'SCX-' || UPPER(SUBSTRING(REPLACE(v.id::text, '-', ''), 1, 20)) = UPPER($2)
             OR 'SV-' || UPPER(SUBSTRING(REPLACE(v.id::text, '-', ''), 1, 12)) = UPPER($2)
           )`,
        [state.verificationCandidateLeadIds || [], reference],
      )
      : { rows: [] };
    if (matched.rows.length === 1) {
      const lead = await getTelegramLeadById(matched.rows[0].lead_id, { database });
      if (lead && normalizeTelegramMobileE164(lead.phone) === state.verifiedMobile) {
        console.info("[TELEGRAM] Phone verification completed.", { matched: true });
        return finishTelegramCustomerVerification({
          chatId,
          conversationId,
          lead: { ...lead, id: lead.lead_id },
          state,
          identityMetadata,
          database,
          linkIdentity,
          now,
        });
      }
    }
    console.info("[TELEGRAM] Booking reference verification completed.", { matched: false });
    return retryVerification(state, "That booking reference does not match. Please check it and try again.", false, {
      chatId,
      database,
      now,
    });
  }

  if (action === "verify_phone_last4") {
    const suppliedPhone = normalizeTelegramMobileE164(text);
    if (!suppliedPhone) {
      return retryVerification(state, customerVerificationQuestion, false, {
        chatId,
        database,
        now,
      });
    }
    const candidates = Array.isArray(state.verificationCandidateLeadIds)
      ? state.verificationCandidateLeadIds
      : [];
    if (!candidates.length) {
      return retryVerification(state, customerVerificationQuestion, false, {
        chatId,
        database,
        now,
      });
    }
    const verified = await database.query(
      `SELECT l.id, l.customer_name,
              COALESCE(NULLIF(BTRIM(l.phone), ''), NULLIF(BTRIM(l.phone_normalized), ''),
                       NULLIF(BTRIM(c.phone), ''), NULLIF(BTRIM(c.phone_normalized), ''),
                       NULLIF(BTRIM(booking.customer_phone), ''),
                       NULLIF(BTRIM(deal.customer_phone), '')) AS phone,
              l.phone AS lead_phone,
              l.phone_normalized AS lead_phone_normalized,
              c.phone AS customer_phone,
              c.phone_normalized AS customer_phone_normalized,
              booking.customer_phone AS reservation_phone,
              deal.customer_phone AS deal_phone,
              COALESCE(l.email, c.email) AS email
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
         ORDER BY d.created_at DESC
         LIMIT 1
       ) deal ON TRUE
       WHERE l.id = ANY($1::uuid[])`,
      [candidates],
    );
    const candidatesWithPhone = verified.rows.filter((lead) => normalizeTelegramMobileE164(getRegisteredPhone(lead)));
    if (!candidatesWithPhone.length) {
      console.info("[TELEGRAM] Phone verification unavailable.", { reason: "missing_registered_phone" });
      return {
        state: stateWithAction(state, null, {
          customerName: null,
          verificationCandidateLeadIds: [],
          verificationCandidates: [],
        }),
        reply: "I can't verify this CRM record because no registered mobile number is on file. Please contact the ShinecoreX team.",
      };
    }
    const matchingLeads = candidatesWithPhone.filter((lead) => (
      normalizeTelegramMobileE164(getRegisteredPhone(lead)) === suppliedPhone
    ));
    console.info("[TELEGRAM] Phone verification completed.", { matched: matchingLeads.length > 0 });
    if (!matchingLeads.length) {
      return retryVerification(state, "That number does not match the registered mobile number.", false, {
        chatId,
        database,
        now,
      });
    }
    if (matchingLeads.length > 1) {
      return {
        state: stateWithAction(state, "verify_booking_reference", {
          verificationCandidateLeadIds: matchingLeads.map((lead) => lead.id),
          verifiedMobile: suppliedPhone,
        }),
        reply: "The mobile number matched multiple CRM records. Please enter the booking reference shown on your confirmation to select the correct record.",
      };
    }
    return finishTelegramCustomerVerification({
      chatId,
      conversationId,
      lead: matchingLeads[0],
      state,
      identityMetadata,
      database,
      linkIdentity,
      now,
    });
  }

  if (action === "ask_phone") {
    const rawPhone = contactPhone || text;
    const normalizedPhone = normalizeTelegramMobileE164(rawPhone);
    if (!normalizedPhone) {
      return {
        state: { ...state, pendingActionRetries: Number(state.pendingActionRetries || 0) + 1 },
        reply: invalidPhoneReply,
        replyMarkup: {
          keyboard: [[{ text: "Share my number", request_contact: true }]],
          resize_keyboard: true,
          one_time_keyboard: true,
        },
      };
    }
    const identity = await verifyPhone({
      chatId,
      conversationId,
      phone: rawPhone,
      customerName: state.customerName || draft.customerName || "Name not provided",
      customerEmail: draft.email || null,
      identityMetadata,
      linkedVia: contactPhone ? "telegram_contact" : "phone_number",
      createIfMissing: !state.verificationOnly,
      database,
      now,
    });
    if (identity.status === "invalid_phone") {
      return {
        state: { ...state, pendingActionRetries: Number(state.pendingActionRetries || 0) + 1 },
        reply: invalidPhoneReply,
        replyMarkup: {
          keyboard: [[{ text: "Share my number", request_contact: true }]],
          resize_keyboard: true,
          one_time_keyboard: true,
        },
      };
    }
    if (identity.status === "unmatched") {
      return retryStep(state, "I couldn't find a CRM record for that number. Please check the number or share your Telegram contact.");
    }
    if (identity.status === "ambiguous") {
      return {
        state: stateWithAction(state, null, {
          customerName: null,
          customerPhone: null,
          leadId: null,
          bookingDraft: null,
          selectedPropertyId: null,
        }),
        reply: "We couldn't safely identify one CRM record for this number. No booking was created. Please contact our team through Live Chat for help.",
        replyMarkup: { remove_keyboard: true },
      };
    }
    if (
      ["linked", "existing_unverified"].includes(identity.status)
      && identity.verified !== true
      && !contactPhone
      && !(
        state.verifiedLeadId === identity.lead_id
        && isTelegramCustomerVerificationActive(state, now)
      )
    ) {
      return {
        state: stateWithAction(state, "ask_phone", {
          bookingDraft: { ...draft, phone: null },
          customerPhone: null,
        }),
        reply: "For an existing CRM record, please use the Share my number button to verify ownership. A typed number alone cannot be used for a booking.",
        replyMarkup: {
          keyboard: [[{ text: "Share my number", request_contact: true }]],
          resize_keyboard: true,
          one_time_keyboard: true,
        },
      };
    }
    const nextDraft = {
      ...draft,
      phone: normalizedPhone,
      customerName: identity.customer_name || state.customerName || draft.customerName,
      customerVerified: identity.verified === true || Boolean(contactPhone),
    };
    const bookingContinuation = draft.stage === "collecting" || Boolean(draft.propertyId) || draft.flow === "reschedule";
    if (!bookingContinuation) {
      return {
        state: stateWithAction(state, "ask_name", {
          customerName: null,
          customerPhone: null,
          leadId: null,
          verificationOnly: true,
        }),
        reply: "For privacy, enter the customer's CRM name to look up a record. I will then ask for the complete registered mobile number.",
      };
    }
    if (!identity.lead_id) {
      console.error("[TELEGRAM] Phone lookup returned no CRM lead reference.", {
        status: identity.status || "unknown",
      });
      return {
        state: stateWithAction(state, null, {
          customerName: null,
          customerPhone: null,
          leadId: null,
          bookingDraft: null,
        }),
        reply: "We couldn't safely identify your CRM record. Please contact our team through Live Chat for help.",
        replyMarkup: { remove_keyboard: true },
      };
    }
    if (bookingContinuation && draft.stage === "confirm_booking" && draft.startsAt) {
      const bookingState = stateWithAction(state, "ask_phone", {
        customerName: nextDraft.customerName,
        customerPhone: normalizedPhone,
        leadId: identity.lead_id,
        bookingDraft: nextDraft,
        linkingNewLead: false,
      });
      return {
        state: bookingState,
        reply: "",
        customer: { name: nextDraft.customerName, phone: normalizedPhone },
        identityMetadata: {
          ...identityMetadata,
          ...(identity.verified === false ? { verified: false, linked_via: "phone_number" } : {}),
        },
        replyMarkup: { remove_keyboard: true },
        afterPersist: () => createTelegramBookingOutcome({
          chatId,
          conversationId,
          state: bookingState,
          draft: nextDraft,
          database,
          createVisit,
          getEmailDetails,
          submitBookingEmail,
        }),
      };
    }
    return {
      state: stateWithAction(state, "ask_visit_date", {
        bookingDraft: nextDraft,
        leadId: identity.lead_id,
        customerName: nextDraft.customerName,
        customerPhone: normalizedPhone,
      }),
      reply: dateQuestion,
      customer: { name: nextDraft.customerName, phone: normalizedPhone },
      identityMetadata: {
        ...identityMetadata,
        verified: identity.verified === true || Boolean(contactPhone),
        linked_via: identity.verified === true || contactPhone
          ? identity.status === "created" ? "telegram_contact_new_lead" : "telegram_contact"
          : "phone_number",
      },
      replyMarkup: { remove_keyboard: true },
    };
  }

  if (action === "ask_visit_date") {
    const date = parseTelegramVisitDate(text, now);
    if (!date) return retryStep(state, dateQuestion);
    return {
      state: stateWithAction(state, "ask_visit_time", {
        bookingDraft: { ...draft, visitDate: date },
      }),
      reply: timeQuestion,
    };
  }

  if (action === "ask_visit_time") {
    const time = parseTelegramVisitTime(text);
    if (!time) return retryStep(state, timeQuestion);
    const startsAt = telegramLocalDateTimeToIso(draft.visitDate, time);
    if (!startsAt) return retryStep(state, timeQuestion);
    const nextDraft = { ...draft, visitTime: time, startsAt };
    const dateLabel = formatVisitTime(startsAt);
    const stage = draft.flow === "reschedule" ? "confirm_reschedule" : "confirm_booking";
    return {
      state: stateWithAction(state, "confirm_booking", {
        bookingDraft: { ...nextDraft, stage },
      }),
      reply: [
        "Please confirm your site visit:",
        `Property: ${draft.propertyName || "Selected property"} (${draft.propertyCode || "CRM property"})`,
        `Date and time: ${dateLabel} (${timeZone})`,
        "Reply Yes to confirm or No to cancel this request. Reply /cancel to stop.",
      ].join("\n"),
    };
  }

  if (action === "select_reschedule_visit" || action === "select_cancel_visit") {
    const choices = Array.isArray(state.visitChoices) ? state.visitChoices : [];
    const selected = choices.find((visit) => (
      normalizedAnswer(text) === String(visit.reference).toLowerCase()
      || normalizedAnswer(text) === String(visit.id).toLowerCase()
    ));
    if (!selected) return retryStep(state, `Reply with one of these visit references: ${choices.map((visit) => visit.reference).join(", ")}.`);
    if (action === "select_cancel_visit") {
      return {
        state: stateWithAction(state, "confirm_booking", {
          selectedVisitId: selected.id,
          bookingDraft: { flow: "cancel", visitId: selected.id, propertyName: selected.property_name },
        }),
        reply: `Cancel the visit for ${selected.property_name || "this property"} (${selected.reference})? Reply Yes or No.`,
      };
    }
    return {
      state: stateWithAction(state, "ask_visit_date", {
        selectedVisitId: selected.id,
        bookingDraft: { flow: "reschedule", visitId: selected.id, propertyName: selected.property_name },
      }),
      reply: dateQuestion,
    };
  }

  if (action === "select_property_to_book") {
    const choices = Array.isArray(state.bookingPropertyChoices) ? state.bookingPropertyChoices : [];
    const selection = normalizedAnswer(text).replace(/^(?:option|property|number)\s*/, "");
    const selected = choices.find((property, index) => (
      selection === String(index + 1)
      || selection === String(property.id).toLowerCase()
      || selection === String(property.property_code || "").toLowerCase()
    ));
    if (!selected) {
      return retryStep(state, `Reply with a number or property code: ${choices.map((property, index) => `${index + 1}. ${property.property_code || property.name}`).join("; ")}.`);
    }
    let property;
    try {
      property = await getProperty(selected.id, { client: database, activeOnly: true });
    } catch (error) {
      if (error?.code !== "PROPERTY_NOT_FOUND") throw error;
      return {
        state: stateWithAction(state, null, {
          bookingDraft: null,
          bookingPropertyChoices: [],
          selectedPropertyId: null,
        }),
        reply: "That property is no longer available. Search properties again or send /human for help.",
      };
    }
    return startTelegramBookingForProperty(state, property);
  }

  if (action === "confirm_booking") {
    const suppliedDate = parseTelegramVisitDate(text, now);
    const effectiveConsent = consent || (suppliedDate ? "yes" : null);
    if (effectiveConsent === "no") {
      return {
        state: stateWithAction(state, null, {
          selectedPropertyId: null,
          selectedVisitId: null,
          bookingDraft: null,
        }),
        reply: "No changes made. You can search for another property or use /cancel.",
      };
    }
    if (effectiveConsent !== "yes") return retryStep(state, "Please reply Yes or No. Reply /cancel to stop.");
    if (draft.stage === "offer") {
      if (suppliedDate) {
        return {
          state: stateWithAction(state, "ask_visit_time", {
            bookingDraft: { ...draft, stage: "collecting", visitDate: suppliedDate },
          }),
          reply: timeQuestion,
        };
      }
      return startTelegramBookingForProperty(state, {
        id: draft.propertyId,
        name: draft.propertyName || "Selected property",
        property_code: draft.propertyCode,
      });
    }
    if (draft.stage === "confirm_reschedule") {
      return {
        state: stateWithAction(state, null, { bookingDraft: null, selectedVisitId: null }),
        reply: "",
        afterPersist: async () => {
          const visit = await updateSiteVisit(draft.visitId, {
            starts_at: draft.startsAt,
            timezone: timeZone,
            status: "Rescheduled",
          }, { database });
          return {
            reply: `Your visit has been rescheduled. New date and time: ${formatVisitTime(visit.starts_at)} (${timeZone}). Reference: SV-${visit.id.replaceAll("-", "").slice(0, 12).toUpperCase()}.`,
            state: stateWithAction(state, null, { bookingDraft: null, selectedVisitId: null }),
          };
        },
      };
    }
    if (draft.stage === "cancel") {
      return {
        state: stateWithAction(state, null, { bookingDraft: null, selectedVisitId: null }),
        reply: "",
        afterPersist: async () => {
          const visit = await updateSiteVisit(draft.visitId, { status: "Cancelled" }, { database });
          return {
            reply: `Your site visit has been cancelled. Reference: SV-${visit.id.replaceAll("-", "").slice(0, 12).toUpperCase()}.`,
            state: stateWithAction(state, null, { bookingDraft: null, selectedVisitId: null }),
          };
        },
      };
    }
    const bookingDraft = suppliedDate && draft.stage === "confirm_booking"
      ? {
          ...draft,
          visitDate: suppliedDate,
          startsAt: telegramLocalDateTimeToIso(suppliedDate, draft.visitTime),
        }
      : draft;
    const phone = bookingDraft.phone || state.customerPhone;
    const normalizedPhone = normalizeTelegramMobileE164(phone);
    if (!normalizedPhone) {
      return {
        state: stateWithAction(state, "ask_phone", { bookingDraft }),
        reply: phoneQuestion,
        replyMarkup: {
          keyboard: [[{ text: "Share my number", request_contact: true }]],
          resize_keyboard: true,
          one_time_keyboard: true,
        },
      };
    }
    const bookingState = stateWithAction(state, "confirm_booking", {
      bookingDraft: { ...bookingDraft, phone: normalizedPhone },
    });
    return {
      state: bookingState,
      reply: "",
      afterPersist: () => createTelegramBookingOutcome({
        chatId,
        conversationId,
        state: bookingState,
        draft: bookingState.bookingDraft,
        database,
        createVisit,
        getEmailDetails,
        submitBookingEmail,
      }),
    };
  }

  return retryStep(state, "Please tell me what you would like to do next.");
}

export async function handleTelegramBookingCommand({
  command,
  argumentsText = "",
  chatId,
  state,
  database = pool,
}) {
  const name = command.toLowerCase();
  const rawArgs = argumentsText.trim();
  const args = name === "/cancel" && rawArgs.toLowerCase() === "visit" ? "" : rawArgs;
  if (name === "/booking") return startTelegramBookingLookup(state);
  const recordViewingCommand = ["/bookings", "/mybookings", "/myvisits", "/visit", "/visits"].includes(name);
  const visitChangeCommand = name === "/reschedule" || (name === "/cancel" && Boolean(rawArgs));
  if ((recordViewingCommand || visitChangeCommand) && !isTelegramCustomerVerificationActive(state)) {
    const lockedUntil = Date.parse(state.verificationLockedUntil || "");
    if (Number.isFinite(lockedUntil) && lockedUntil > Date.now()) {
      return {
        reply: "Too many incorrect attempts. Please try again in 10 minutes or send /human for help.",
        state,
      };
    }
    return {
      reply: "What name should I use to find your CRM records?",
      state: stateWithAction(state, "ask_name", {
        customerName: null,
        customerPhone: null,
        leadId: null,
        verificationCandidateLeadIds: [],
        verificationCandidates: [],
        verificationOnly: true,
        bookingDraft: null,
        selectedPropertyId: null,
        selectedVisitId: null,
        pendingAfterVerification: name === "/myvisits"
          ? "site_visit_view"
          : name === "/reschedule"
            ? "site_visit_reschedule"
            : "site_visit_cancel",
        pendingAfterVerificationArguments: name === "/cancel" ? args : "",
      }),
    };
  }
  if (recordViewingCommand) {
    const mode = name === "/visit" ? "next" : "all";
    const { visits } = await listTelegramSiteVisits(chatId, { leadId: state.verifiedLeadId, mode, database });
    const message = visits.length
      ? formatTelegramSiteVisits(visits)
      : mode === "next"
        ? "You don't have an upcoming site visit on this verified CRM record."
        : "There are no site visits on this verified CRM record.";
    return { reply: message, state };
  }

  if (name === "/book") {
    const activeBookingSteps = new Set([
      "ask_booking_name",
      "ask_booking_email",
      "ask_visit_date",
      "ask_visit_time",
      "confirm_booking",
      "ask_phone",
    ]);
    if (
      !args
      && state.bookingDraft?.propertyId
      && activeBookingSteps.has(state.pendingAction)
    ) {
      try {
        await getProperty(state.bookingDraft.propertyId, { client: database, activeOnly: true });
        return {
          reply: `Your booking for ${state.bookingDraft.propertyName || "the selected property"} is already in progress. Please answer the current question to continue, or send /cancel to stop.`,
          state,
        };
      } catch (error) {
        if (error?.code !== "PROPERTY_NOT_FOUND") throw error;
      }
    }

    let property = null;
    if (args) {
      const propertyIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      if (propertyIdPattern.test(args)) {
        try {
          property = await getProperty(args, { client: database, activeOnly: true });
        } catch (error) {
          if (error?.code !== "PROPERTY_NOT_FOUND") throw error;
        }
      } else {
        const matches = await listProperties(
          { q: args, page: 1, limit: 10 },
          { activeOnly: true, excludeDemo: false, client: database },
        );
        property = matches.properties.find((candidate) => (
          candidate.id.toLowerCase() === args.toLowerCase()
          || candidate.property_code?.toLowerCase() === args.toLowerCase()
          || candidate.name.trim().toLowerCase() === args.toLowerCase()
        )) || null;
      }
    } else if (state.selectedPropertyId) {
      try {
        property = await getProperty(state.selectedPropertyId, { client: database, activeOnly: true });
      } catch (error) {
        if (error?.code !== "PROPERTY_NOT_FOUND") throw error;
      }
    }
    if (args && !property) {
      return {
        reply: "I couldn't find that available property. Search by area or use /property with a valid property ID or code.",
        state: stateWithAction(state, null, {
          bookingDraft: null,
          bookingPropertyChoices: [],
          selectedPropertyId: null,
        }),
      };
    }
    if (!property) {
      const available = await listProperties(
        { page: 1, limit: 100 },
        { activeOnly: true, excludeDemo: false, client: database },
      );
      const choices = available.properties.slice(0, 5);
      if (choices.length) {
        const nextState = stateWithAction(state, "select_property_to_book", {
          bookingDraft: null,
          selectedPropertyId: null,
          selectedVisitId: null,
          customerName: null,
          customerPhone: null,
          leadId: null,
          bookingPropertyChoices: choices.map(({ id, property_code, name }) => ({ id, property_code, name })),
        });
        return {
          reply: [
            "Choose a property to book by number or property code:",
            ...choices.map((candidate, index) => `${index + 1}. ${candidate.name} | ${candidate.city || candidate.location || "Chennai"}${candidate.property_code ? ` | ${candidate.property_code}` : ""}`),
          ].join("\n"),
          state: nextState,
        };
      }
      return {
        reply: args
          ? "I couldn't find that available property. Search by area or use /property with a valid property ID or code."
          : "I couldn't find an available property to book right now. Try /properties or send /human for help.",
        state: stateWithAction(state, state.pendingAction, {
          ...(state.selectedPropertyId ? { selectedPropertyId: null } : {}),
          ...(state.bookingDraft ? { bookingDraft: null } : {}),
        }),
      };
    }
    return startTelegramBookingForProperty(state, property);
  }

  if (name === "/cancel" && !args && !isTelegramCustomerVerificationActive(state)) {
    return {
      reply: "This clears the current chat flow only. To cancel a site visit, send /cancel followed by its visit reference.",
      state: stateWithAction(state, null, { bookingDraft: null }),
    };
  }

  if (name === "/reschedule" || name === "/cancel") {
    const { visits } = await listTelegramSiteVisits(chatId, {
      leadId: state.verifiedLeadId,
      mode: "all",
      database,
    });
    const eligible = visits.filter((visit) => !["Cancelled", "Completed"].includes(visit.status));
    if (!eligible.length) {
      return { reply: "There are no active site visits to change.", state };
    }
    const selected = args
      ? eligible.find((visit) => (
        visit.reference.toLowerCase() === args.toLowerCase()
        || visit.id.toLowerCase() === args.toLowerCase()
      ))
      : eligible.length === 1 ? eligible[0] : null;
    if (args && !selected) {
      return { reply: `I couldn't find an active visit with reference ${args}.`, state };
    }
    if (!selected) {
      const nextState = stateWithAction(state, name === "/reschedule" ? "select_reschedule_visit" : "select_cancel_visit", {
        visitChoices: eligible.map(({ id, reference, property_name }) => ({ id, reference, property_name })),
      });
      return {
        reply: `Which visit should I ${name === "/reschedule" ? "reschedule" : "cancel"}? ${eligible.map((visit) => `${visit.reference} (${visit.property_name})`).join("; ")}`,
        state: nextState,
      };
    }
    if (name === "/cancel") {
      return {
        reply: `Cancel the visit for ${selected.property_name || "this property"} (${selected.reference})? Reply Yes or No.`,
        state: stateWithAction(state, "confirm_booking", {
          selectedVisitId: selected.id,
          bookingDraft: { flow: "cancel", stage: "cancel", visitId: selected.id, propertyName: selected.property_name },
        }),
      };
    }
    return {
      reply: dateQuestion,
      state: stateWithAction(state, "ask_visit_date", {
        selectedVisitId: selected.id,
        bookingDraft: { flow: "reschedule", visitId: selected.id, propertyName: selected.property_name },
      }),
    };
  }

  return { reply: "That booking command isn't available. Send /help to see supported commands.", state };
}
