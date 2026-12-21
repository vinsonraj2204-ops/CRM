import { timingSafeEqual, createHash } from "node:crypto";
import { pool } from "../db/pool.js";
import { HttpError } from "../errors.js";
import { config } from "../config.js";
import { addEmployeeMessage, listCustomerMessages } from "../services/conversationService.js";
import { submitSiteVisitConfirmationEmail } from "../services/channelService.js";
import {
  findConversationIdentity,
  stableConversationId,
} from "../services/conversationIdentity.js";
import {
  checkAvailability,
  createSiteVisit,
  getSiteVisitEmailDetails,
  listSiteVisits,
  requestSiteVisitAssistance,
  updateSiteVisit,
} from "../services/siteVisitService.js";
import {
  dispatchPendingTelegramSiteVisitNotifications,
  dispatchPendingTelegramTeamSiteVisitNotifications,
} from "../services/telegramBookingService.js";

export async function getSiteVisits(request, response) {
  response.json({ success: true, data: await listSiteVisits(request.query) });
}

export async function postSiteVisit(request, response, dependencies = {}) {
  const database = dependencies.database || pool;
  const createVisit = dependencies.createVisit || createSiteVisit;
  const readVisit = dependencies.getVisit || getSiteVisitEmailDetails;
  const submitEmail = dependencies.submitEmail || submitSiteVisitConfirmationEmail;
  const visit = await createVisit(request.body, {
    actorId: request.auth.user.id,
    allowCustomerWideLookup: true,
    database,
  });
  if (!visit.duplicate) {
    try {
      await (dependencies.dispatchNotifications || dispatchSiteVisitNotifications)(visit.lead_id, visit.id);
    } catch (error) {
      console.error("Site-visit notifications could not be dispatched.", {
        errorCode: error?.code || error?.name || "NOTIFICATION_DELIVERY_FAILED",
      });
    }
  }
  let emailCommunication;
  if (!visit.duplicate) {
    try {
      const emailVisit = await readVisit(visit.id, database);
      if (!emailVisit) throw new Error("Saved site visit could not be loaded for email submission.");
      emailCommunication = await submitEmail(emailVisit, {
        database,
        smtp: Object.hasOwn(dependencies, "smtp") ? dependencies.smtp : config.smtp,
      });
    } catch (error) {
      console.error("Site-visit confirmation email could not be dispatched.", {
        errorCode: error?.code || error?.name || "EMAIL_DELIVERY_FAILED",
      });
      emailCommunication = { status: "Failed", submittedAt: null };
    }
  }
  const { bookingAccessToken: _accessToken, ...safeVisit } = visit;
  response.status(visit.duplicate ? 200 : 201).json({
    success: true,
    data: { ...safeVisit, ...(emailCommunication ? { emailCommunication } : {}) },
  });
}

export async function patchSiteVisit(request, response, dependencies = {}) {
  const database = dependencies.database || pool;
  const updateVisit = dependencies.updateVisit || updateSiteVisit;
  const readVisit = dependencies.getVisit || getSiteVisitEmailDetails;
  const submitEmail = dependencies.submitEmail || submitSiteVisitConfirmationEmail;
  const dispatchNotifications = dependencies.dispatchNotifications || dispatchSiteVisitNotifications;
  const visit = await updateVisit(request.params.id, request.body, {
    actorId: request.auth.user.id,
    database,
  });
  try {
    await dispatchNotifications(visit.lead_id, visit.id);
  } catch (error) {
    console.error("Site-visit Telegram notifications could not be dispatched.", {
      siteVisitId: visit.id,
      errorCode: error?.code || error?.name || "TELEGRAM_DELIVERY_FAILED",
    });
  }
  let emailCommunication;
  if (visit.status === "Confirmed") {
    try {
      const emailVisit = await readVisit(visit.id, database);
      if (!emailVisit) throw new Error("Confirmed site visit could not be loaded for email delivery.");
      emailCommunication = await submitEmail(emailVisit, {
        database,
        smtp: dependencies.smtp ?? config.smtp,
      });
    } catch (error) {
      console.error("Site-visit confirmation email could not be dispatched.", {
        siteVisitId: visit.id,
        errorCode: error?.code || error?.name || "EMAIL_DELIVERY_FAILED",
      });
    }
  }
  response.json({
    success: true,
    data: { ...visit, ...(emailCommunication ? { emailCommunication } : {}) },
  });
}

export async function getPublicAvailability(request, response) {
  const result = await checkAvailability(
    request.query.propertyId,
    request.query.startsAt,
    request.query.propertySource,
  );
  response.json({ success: true, data: result });
}

export async function postIntegrationBooking(request, response) {
  const { id: conversationId } = request.params;
  const conversation = await pool.query(
    "SELECT id, channel, lead_id FROM conversations WHERE id = $1",
    [conversationId],
  );
  if (!conversation.rowCount) throw new HttpError(404, "Conversation not found.", "CONVERSATION_NOT_FOUND");
  const identities = await pool.query(
    "SELECT channel, external_id, metadata FROM lead_identities WHERE lead_id = $1",
    [conversation.rows[0].lead_id],
  );
  const identity = findConversationIdentity(conversationId, identities.rows);
  const details = request.body;
  const visit = await createSiteVisit({
    lead_id: conversation.rows[0].lead_id,
    identity,
    property_id: details.property_id,
    property_source: details.property_source,
    original_source_property_id: details.original_source_property_id,
    property_snapshot: details.property_snapshot,
    customer_name: details.customer_name,
    phone: details.phone,
    email: details.customer_email,
    starts_at: details.starts_at,
    timezone: details.timezone,
    availability_status: details.availability_status,
    customer_location: details.meeting_location,
    source: conversation.rows[0].channel === "telegram"
      ? "Telegram"
      : details.source || "AI Agent",
    notes: details.customer_requirements,
    conversation_id: conversationId,
    idempotency_key: `agent:${conversationId}:${details.property_source}:${details.original_source_property_id}:${details.starts_at}`,
  }, {
    allowCustomerWideLookup: identity?.metadata?.verified === true,
    suppressTelegramNotification: conversation.rows[0].channel === "telegram",
    syncLeadContact: true,
  });
  if (!visit.duplicate) {
    await dispatchSiteVisitNotifications(visit.lead_id, visit.id, {
      includeTeam: visit.source === "AI Agent",
    });
  }
  const reference = `SCX-${visit.id.replaceAll("-", "").slice(0, 20).toUpperCase()}`;
  if (!visit.duplicate) {
    try {
      visit.emailCommunication = await submitSiteVisitConfirmationEmail({ ...visit, reference });
    } catch (error) {
      console.error("Site-visit confirmation email status could not be recorded.", {
        siteVisitId: visit.id,
        errorCode: error?.code || error?.name || "EMAIL_STATUS_UPDATE_FAILED",
      });
      visit.emailCommunication = { status: "Failed", submittedAt: null };
    }
  }
  response.status(visit.duplicate ? 200 : 201).json({
    success: true,
    data: {
      ...visit,
      reference,
      bookingAccessToken: visit.bookingAccessToken,
      responseDeadlineAt: null,
    },
  });
}

export async function postSiteVisitEmailRetry(request, response, dependencies = {}) {
  const database = dependencies.database || pool;
  const readVisit = dependencies.getVisit || getSiteVisitEmailDetails;
  const submitEmail = dependencies.submitEmail || submitSiteVisitConfirmationEmail;
  const smtp = Object.hasOwn(dependencies, "smtp") ? dependencies.smtp : config.smtp;
  const visit = await readVisit(request.params.id, database);
  if (!visit) throw new HttpError(404, "Site visit not found.", "SITE_VISIT_NOT_FOUND");
  const user = request.auth.user;
  if (user.role !== "admin" && visit.assigned_to !== user.id) {
    throw new HttpError(403, "Only an administrator or the assigned employee can resend this confirmation email.", "EMAIL_RETRY_FORBIDDEN");
  }
  if (!["Failed", "Not configured"].includes(visit.email_status)) {
    throw new HttpError(409, "Only unsent confirmation emails can be retried.", "EMAIL_NOT_RETRYABLE");
  }
  if (!visit.lead?.email) {
    throw new HttpError(409, "This booking has no valid customer email address.", "EMAIL_ADDRESS_MISSING");
  }
  const result = await submitEmail(visit, { database, smtp });
  if (result.status === "Not configured") {
    throw new HttpError(503, "Email delivery is not configured.", "EMAIL_NOT_CONFIGURED");
  }
  if (result.status !== "Submitted") {
    throw new HttpError(502, "The booking is saved, but the confirmation email could not be sent.", "EMAIL_SUBMISSION_FAILED");
  }
  response.json({ success: true, data: result });
}

export async function getIntegrationSiteVisits(request, response) {
  const conversation = await pool.query(
    `SELECT conversations.lead_id, conversations.channel, leads.customer_id
     FROM conversations
     JOIN leads ON leads.id = conversations.lead_id
     WHERE conversations.id = $1`,
    [request.params.id],
  );
  if (!conversation.rowCount) throw new HttpError(404, "Conversation not found.", "CONVERSATION_NOT_FOUND");
  if (conversation.rows[0].channel !== "telegram") {
    throw new HttpError(403, "Telegram site visits are available only in the customer's Telegram conversation.", "CHANNEL_MISMATCH");
  }
  const identities = await pool.query(
    "SELECT external_id, metadata FROM lead_identities WHERE lead_id = $1 AND channel = 'telegram'",
    [conversation.rows[0].lead_id],
  );
  const identity = identities.rows.find((row) => (
    stableConversationId("telegram", row.external_id) === request.params.id
  ));
  const visits = await pool.query(
    `SELECT v.id::text, v.lead_id, v.property_id, v.source_property_id,
            v.starts_at, v.timezone, v.customer_location, v.status, v.source,
            v.assigned_to, assigned.display_name AS assigned_to_name, assigned.email AS assigned_to_email,
            COALESCE(NULLIF(BTRIM(customer.full_name), ''), l.customer_name) AS customer_name,
            COALESCE(
              NULLIF(BTRIM(customer.phone), ''),
              NULLIF(BTRIM(customer.phone_normalized), ''),
              NULLIF(BTRIM(l.phone), ''),
              NULLIF(BTRIM(l.phone_normalized), '')
            ) AS phone,
            l.customer_id::text AS customer_id,
            COALESCE(p.name, v.property_snapshot->>'property_name') AS property_name,
            COALESCE(p.property_type, v.property_snapshot->>'property_type') AS property_type,
            COALESCE(v.source_property_id, p.property_code, '') AS property_reference,
            COALESCE(p.location, v.property_snapshot->>'location', '') AS property_location,
            COALESCE(p.city, '') AS property_city,
            COALESCE(p.full_address, v.property_snapshot->>'full_address', '') AS property_address,
            ('SV-' || UPPER(SUBSTRING(REPLACE(v.id::text, '-', ''), 1, 12))) AS reference
     FROM site_visits v
     JOIN leads l ON l.id = v.lead_id
     LEFT JOIN customers customer ON customer.id = l.customer_id
     LEFT JOIN properties p ON p.id = v.property_id
     LEFT JOIN users assigned ON assigned.id = v.assigned_to
     WHERE (
       v.lead_id = $1
       OR (
         $3::boolean = TRUE
         AND $4::uuid IS NOT NULL
         AND l.customer_id = $4::uuid
       )
     )
       AND (
         (v.source = 'Telegram' AND v.conversation_id = $2)
         OR $3::boolean = TRUE
       )
     ORDER BY v.starts_at DESC, v.created_at DESC
     LIMIT 100`,
    [
      conversation.rows[0].lead_id,
      request.params.id,
      identity?.metadata?.verified === true,
      conversation.rows[0].customer_id || null,
    ],
  );
  response.json({ success: true, data: { site_visits: visits.rows } });
}

export async function patchIntegrationSiteVisit(request, response) {
  const conversation = await pool.query(
    `SELECT conversations.lead_id, conversations.channel, leads.customer_id
     FROM conversations
     JOIN leads ON leads.id = conversations.lead_id
     WHERE conversations.id = $1`,
    [request.params.id],
  );
  if (!conversation.rowCount) throw new HttpError(404, "Conversation not found.", "CONVERSATION_NOT_FOUND");
  if (conversation.rows[0].channel !== "telegram") {
    throw new HttpError(403, "Telegram site visits can only be changed from the customer's Telegram conversation.", "CHANNEL_MISMATCH");
  }
  const identities = await pool.query(
    "SELECT external_id, metadata FROM lead_identities WHERE lead_id = $1 AND channel = 'telegram'",
    [conversation.rows[0].lead_id],
  );
  const identity = identities.rows.find((row) => (
    stableConversationId("telegram", row.external_id) === request.params.id
  ));
  const owner = await pool.query(
    `SELECT site_visits.lead_id, site_visits.source, site_visits.conversation_id,
            leads.customer_id
     FROM site_visits
     JOIN leads ON leads.id = site_visits.lead_id
     WHERE site_visits.id = $1`,
    [request.params.visitId],
  );
  const ownedByChat = owner.rowCount && isTelegramSiteVisitAccessible({
    conversationLeadId: conversation.rows[0].lead_id,
    conversationCustomerId: conversation.rows[0].customer_id,
    conversationId: request.params.id,
    identityVerified: identity?.metadata?.verified === true,
    visit: owner.rows[0],
  });
  if (!ownedByChat) {
    throw new HttpError(404, "Site visit not found.", "SITE_VISIT_NOT_FOUND");
  }
  const visit = await updateSiteVisit(
    request.params.visitId,
    request.body,
    { suppressTelegramNotification: true },
  );
  await dispatchSiteVisitNotifications(visit.lead_id, visit.id);
  response.json({
    success: true,
    data: {
      ...visit,
      reference: `SV-${visit.id.replaceAll("-", "").slice(0, 12).toUpperCase()}`,
    },
  });
}

export function isTelegramSiteVisitAccessible({
  conversationLeadId,
  conversationCustomerId,
  conversationId,
  identityVerified,
  visit,
}) {
  const sameLead = visit.lead_id === conversationLeadId;
  if (
    sameLead
    && visit.source === "Telegram"
    && visit.conversation_id === conversationId
  ) return true;

  return identityVerified && (
    sameLead
    || Boolean(conversationCustomerId && visit.customer_id === conversationCustomerId)
  );
}

async function dispatchSiteVisitNotifications(leadId, siteVisitId, { includeTeam = false } = {}) {
  try {
    await dispatchPendingTelegramSiteVisitNotifications(leadId);
  } catch (error) {
    console.error("Site-visit Telegram notifications could not be dispatched.", {
      siteVisitId,
      errorCode: error?.code || error?.name || "TELEGRAM_DELIVERY_FAILED",
    });
  }
  if (includeTeam) {
    try {
      await dispatchPendingTelegramTeamSiteVisitNotifications(siteVisitId);
    } catch (error) {
      console.error("Site-visit Telegram team notifications could not be dispatched.", {
        siteVisitId,
        errorCode: error?.code || error?.name || "TELEGRAM_DELIVERY_FAILED",
      });
    }
  }
}

function bearerToken(request) {
  const match = /^Bearer\s+([A-Za-z0-9_-]{43})$/i.exec(request.get("authorization") || "");
  return match?.[1] || null;
}

async function findVisitWithToken(token) {
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const result = await pool.query(
    `SELECT v.id, v.conversation_id, v.customer_chat_token_hash
     FROM site_visits v WHERE v.customer_chat_token_hash = $1`,
    [tokenHash],
  );
  if (!result.rowCount) {
    const conversation = await pool.query(
      "SELECT conversation_id FROM conversation_tokens WHERE token_hash = $1",
      [tokenHash],
    );
    if (!conversation.rowCount) return null;
    return { conversation_id: conversation.rows[0].conversation_id };
  }
  const stored = Buffer.from(result.rows[0].customer_chat_token_hash, "hex");
  const candidate = Buffer.from(tokenHash, "hex");
  if (stored.length !== candidate.length || !timingSafeEqual(stored, candidate)) return null;
  return result.rows[0];
}

export async function getCustomerMessages(request, response) {
  const token = bearerToken(request);
  if (!token) throw new HttpError(401, "A valid customer chat session is required.", "UNAUTHENTICATED");
  const visit = await findVisitWithToken(token);
  if (!visit || !visit.conversation_id) throw new HttpError(401, "This booking has no active chat session.", "UNAUTHENTICATED");
  const afterId = request.query.after_id || null;
  if (afterId !== null && !/^\d+$/.test(afterId)) throw new HttpError(400, "Invalid message cursor.", "INVALID_CURSOR");
  const limit = Math.min(100, Math.max(1, Number(request.query.limit) || 100));
  const result = await listCustomerMessages(visit, afterId, limit + 1);
  const hasMore = result.length > limit;
  const messages = result.slice(0, limit);
  response.json({
    success: true,
    data: {
      data: messages,
      meta: {
        has_more: hasMore,
        next_after_id: hasMore && messages.length ? messages[messages.length - 1].id : null,
      },
    },
  });
}

export async function postEmployeeChatMessage(request, response) {
  const message = await addEmployeeMessage(request.params.id, request.auth.user, request.body.content);
  if (!message) throw new HttpError(409, "This booking is not waiting for a team response.", "CHAT_NOT_WAITING");
  response.status(201).json({ success: true, data: message });
}

export async function postRequestHumanChat(request, response) {
  const token = request.get("x-booking-token") || "";
  const match = /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
  if (!match) throw new HttpError(401, "A valid booking token is required.", "UNAUTHENTICATED");
  const assistance = await requestSiteVisitAssistance(
    request.params.reference,
    match,
    request.body.question,
  );
  response.json({ success: true, data: assistance });
}

export async function getRequestHumanChatStatus(request, response) {
  const token = request.get("x-booking-token") || "";
  const match = /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
  if (!match) throw new HttpError(401, "A valid booking token is required.", "UNAUTHENTICATED");
  const visit = await findVisitWithToken(match);
  if (!visit) throw new HttpError(401, "This booking session is invalid.", "UNAUTHENTICATED");
  const reference = `SCX-${visit.id.replaceAll("-", "").slice(0, 20).toUpperCase()}`;
  if (reference !== request.params.reference) {
    throw new HttpError(404, "Booking not found.", "BOOKING_NOT_FOUND");
  }
  const result = await pool.query(
    `SELECT n.id::text AS request_id, n.response_deadline_at, n.response_status, n.first_response_at,
            n.assigned_to, u.display_name AS assigned_to_name
     FROM notifications n
     LEFT JOIN users u ON u.id = n.assigned_to
     WHERE n.kind = 'customer_assistance' AND n.site_visit_id = $1`,
    [visit.id],
  );
  if (!result.rowCount) throw new HttpError(404, "Team chat request not found.", "TEAM_CHAT_REQUEST_NOT_FOUND");
  const status = result.rows[0];
  const normalizedStatus = status.first_response_at
    ? "EMPLOYEE_CONNECTED"
    : status.response_status === "Assigned"
      ? "IN_PROGRESS"
      : status.response_status === "Overdue"
        ? "OVERDUE"
        : "WAITING_FOR_EMPLOYEE";
  response.json({
    success: true,
    data: {
      request_id: status.request_id,
      status: normalizedStatus,
      response_deadline_at: status.response_deadline_at,
      assigned_to: status.assigned_to,
      assigned_to_name: status.assigned_to_name,
      conversation_id: visit.conversation_id,
    },
  });
}

