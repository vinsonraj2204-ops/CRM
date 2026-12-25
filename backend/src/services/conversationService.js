import { pool } from "../db/pool.js";
import { HttpError } from "../errors.js";
import { recordActivity } from "./activityService.js";
import { upsertLead } from "./leadService.js";
import { emitNotificationEvent } from "./notificationSocket.js";

function isHumanAssistanceRequest(message) {
  const text = typeof message === "string" ? message.trim() : "";
  return /^\/(?:human|agent)(?:@[A-Za-z0-9_]{5,32})?(?:\s|$)/i.test(text)
    || /\b(?:human|real person|representative|live agent|customer support|talk to someone|speak to someone|talk to a person|speak to a person|talk to an agent|speak to an agent|connect me with (?:a )?(?:person|agent|team))\b/i.test(text);
}

export async function syncConversation(conversationId, payload, { database = pool } = {}) {
  const channel = payload.channel === "web" ? "live_chat" : payload.channel;
  const requirements = payload.enquiry.requirements || {};
  const callbackCandidates = [
    requirements.callback_enquiry,
    requirements.callback_workflow,
  ].filter((candidate) => candidate && typeof candidate === "object" && !Array.isArray(candidate));
  const callback = callbackCandidates.find((candidate) => (
    [candidate.request_id, candidate.idempotency_key].some(
      (value) => typeof value === "string" && value.trim(),
    )
  )) || callbackCandidates[0] || {};
  const callbackReference = callback.request_id || callback.idempotency_key;
  const callbackRequestId = ["live_chat", "telegram"].includes(channel)
    && requirements.callback_requested === true
    && typeof callbackReference === "string"
    ? callbackReference.trim()
    : "";
  const isCallbackRequest = Boolean(callbackRequestId);
  const callbackSubmissionStarted = requirements.callback_status === "SUBMITTING"
    || callbackCandidates.some((candidate) => (
      typeof candidate.status === "string"
      && candidate.status.toUpperCase() === "SUBMITTING"
    ));
  if (
    channel === "live_chat"
    && requirements.callback_requested === true
    && callbackSubmissionStarted
    && !callbackRequestId
  ) {
    throw new HttpError(
      422,
      "The HAVEN callback request is missing its stable request reference.",
      "CALLBACK_REFERENCE_MISSING",
    );
  }

  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const createdNotifications = [];
    const siteVisit = requirements.site_visit;
    const sitePropertyId = siteVisit?.property_source === "CRM"
      ? (siteVisit.original_source_property_id || siteVisit.property_id)
      : null;
    let linkedPropertyId = null;
    if (sitePropertyId && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sitePropertyId)) {
      const property = await client.query(
        "SELECT id FROM properties WHERE id = $1::uuid AND archived_at IS NULL",
        [sitePropertyId],
      );
      if (property.rowCount) linkedPropertyId = sitePropertyId;
    }
    const identity = payload.identity || {
      channel,
      external_id: channel === "email" ? payload.customer.email || conversationId : conversationId,
    };
    const verifiedTelegramIdentity = channel === "telegram"
      && identity.metadata?.verified === true;
    const priorConversation = await client.query(
      `SELECT c.id, c.lead_id, l.customer_name
       FROM conversations c
       JOIN leads l ON l.id = c.lead_id
       WHERE c.id = $1
       FOR UPDATE OF c`,
      [conversationId],
    );
    const rawIncomingName = typeof payload.customer.name === "string" ? payload.customer.name.trim() : "";
    const incomingName = rawIncomingName.length >= 2 && rawIncomingName.length <= 160
      ? rawIncomingName
      : "";
    const genericNames = new Set(["", "new customer", "customer inquiry", "customer enquiry", "anonymous", "anonymous customer", "name not provided"]);
    const priorName = priorConversation.rowCount ? String(priorConversation.rows[0].customer_name || "").trim() : "";
    let legacySharedLead = false;
    if (priorConversation.rowCount) {
      const identityCount = await client.query(
        `SELECT COUNT(*)::int AS total
         FROM lead_identities
         WHERE lead_id = $1`,
        [priorConversation.rows[0].lead_id],
      );
      legacySharedLead = identityCount.rows[0].total > 1;
    }
    const forceCreate = !verifiedTelegramIdentity && priorConversation.rowCount
      && (
        legacySharedLead
        || (
          !genericNames.has(incomingName.toLowerCase())
          && !genericNames.has(priorName.toLowerCase())
          && incomingName.toLowerCase() !== priorName.toLowerCase()
        )
      );
    const leadData = {
      customer_name: incomingName || null,
      phone: payload.customer.phone,
      email: payload.customer.email || null,
      property_id: linkedPropertyId,
      identity,
      source: channel === "telegram" ? "Telegram" : "AI Agent",
      status: "New",
      budget: payload.enquiry.budget ?? null,
      requirements: payload.enquiry.requirements,
      notes: payload.enquiry.summary,
    };
    const leadOptions = {
      forceCreate,
      preserveSource: channel === "telegram" && payload.identity?.metadata?.verified === true,
    };
    let customerIdentityConflict = false;
    let lead;
    try {
      lead = await upsertLead(leadData, client, leadOptions);
    } catch (error) {
      if (!isCallbackRequest || error.code !== "CUSTOMER_IDENTITY_CONFLICT") throw error;
      const existingCallback = await client.query(
        `SELECT lead_id
         FROM notifications
         WHERE callback_request_id = $1
         FOR UPDATE`,
        [callbackRequestId],
      );
      customerIdentityConflict = true;
      lead = await upsertLead({
        ...leadData,
        requirements: {
          ...(leadData.requirements || {}),
          customer_identity_conflict: {
            required: true,
            reason: "phone_email_match_different_customers",
            status: "review_required",
          },
        },
      }, client, {
        ...leadOptions,
        forceCreate: !existingCallback.rowCount,
        skipCustomerUpsert: true,
        suppressNewLeadNotification: true,
      });
      console.warn("HAVEN callback contact conflict flagged for CRM review.", {
        errorCode: "CUSTOMER_IDENTITY_CONFLICT",
      });
    }
    const conversation = await client.query(
      `INSERT INTO conversations (id, lead_id, channel, subject)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (id) DO UPDATE SET lead_id = EXCLUDED.lead_id, channel = EXCLUDED.channel,
         subject = CASE WHEN conversations.subject = '' THEN EXCLUDED.subject ELSE conversations.subject END,
         updated_at = NOW()
       RETURNING control_mode AS mode, control_version AS version, waiting_for_employee`,
      [conversationId, lead.id, channel, payload.enquiry.subject || payload.enquiry.summary || "Property enquiry"],
    );
    if (forceCreate) {
      await client.query(
        "UPDATE site_visits SET lead_id = $2, updated_at = NOW() WHERE conversation_id = $1",
        [conversationId, lead.id],
      );
    }
    if (!priorConversation.rowCount) {
      const notification = await client.query(
        `INSERT INTO notifications (kind, channel, title, body, lead_id, conversation_id)
         VALUES ('new_conversation', $1, $2, $3, $4, $5)
         RETURNING id::text`,
        [channel, `New ${channel.replace("_", " ")} conversation`, payload.enquiry.summary || "", lead.id, conversationId],
      );
      if (notification.rows[0]?.id) {
        createdNotifications.push({ id: notification.rows[0].id, kind: "new_conversation" });
      }
    }

    let callbackNotificationId = null;
    if (callbackRequestId) {
      const callbackNotificationBody = customerIdentityConflict
        ? "Phone callback requested via HAVEN. Pending employee assignment. Contact conflict requires admin review; CRM customer records were not merged or overwritten."
        : "Phone callback requested via HAVEN. Pending employee assignment.";
      const notification = await client.query(
        `INSERT INTO notifications (
           kind, channel, title, body, lead_id, conversation_id,
           additional_question, response_deadline_at, response_status, callback_request_id
         ) VALUES (
           'callback_request', $1, 'NEW CALLBACK REQUEST', $2, $3, $4,
           $2, NOW() + INTERVAL '2 minutes', 'Pending', $5
         )
         ON CONFLICT (callback_request_id) WHERE callback_request_id IS NOT NULL DO NOTHING
         RETURNING id::text`,
        [
          channel,
          callbackNotificationBody,
          lead.id,
          conversationId,
          callbackRequestId,
        ],
      );
      callbackNotificationId = notification.rows[0]?.id || null;
      if (callbackNotificationId) {
        createdNotifications.push({ id: callbackNotificationId, kind: "callback_request" });
      } else {
        const existing = await client.query(
          `SELECT id::text FROM notifications WHERE callback_request_id = $1`,
          [callbackRequestId],
        );
        callbackNotificationId = existing.rows[0]?.id || null;
        if (callbackNotificationId) {
          await client.query(
            `UPDATE notifications
             SET body = $2, additional_question = $2, lead_id = $3, conversation_id = $4
             WHERE id = $1`,
            [
              callbackNotificationId,
              callbackNotificationBody,
              lead.id,
              conversationId,
            ],
          );
        }
      }
    }

    if (payload.customer_session_token_hash) {
      const token = await client.query(
        `INSERT INTO conversation_tokens (token_hash, conversation_id)
         VALUES ($1,$2) ON CONFLICT (token_hash) DO NOTHING RETURNING conversation_id`,
        [payload.customer_session_token_hash, conversationId],
      );
      if (!token.rowCount) {
        const owner = await client.query(
          "SELECT conversation_id FROM conversation_tokens WHERE token_hash = $1",
          [payload.customer_session_token_hash],
        );
        if (owner.rows[0]?.conversation_id !== conversationId) {
          throw new Error("Customer chat token is already assigned to another conversation.");
        }
      }
    }

    for (const message of payload.messages) {
      const inserted = await client.query(
        `INSERT INTO chat_messages (
           conversation_id, external_id, role, sender_name, content, occurred_at, delivery_status, metadata
         )
         VALUES (
           $1,$2,$3,$4,$5,$6,
           CASE WHEN $3 = 'assistant' AND $7 IN ('email', 'telegram') THEN 'queued' ELSE 'sent' END,
           $8::jsonb
         )
         ON CONFLICT (external_id) DO NOTHING RETURNING id`,
        [
          conversationId, message.id, message.role, message.sender_name || null,
          message.content, message.occurred_at, channel, JSON.stringify(message.metadata || {}),
        ],
      );
      if (
        inserted.rowCount
        && message.role === "customer"
        && !isCallbackRequest
        && !(["live_chat", "telegram"].includes(channel) && conversation.rows[0].mode === "ai")
        && !isHumanAssistanceRequest(message.content)
      ) {
        const notification = await client.query(
          `INSERT INTO notifications (kind, channel, title, body, lead_id, conversation_id)
           VALUES ('customer_message', $1, $2, $3, $4, $5)
           RETURNING id::text`,
          [channel, `New message from ${payload.customer.name || "customer"}`, message.content.slice(0, 500), lead.id, conversationId],
        );
        if (notification.rows[0]?.id) {
          createdNotifications.push({ id: notification.rows[0].id, kind: "customer_message" });
        }
      }
    }
    await client.query("UPDATE conversations SET updated_at = NOW() WHERE id = $1", [conversationId]);
    await client.query("COMMIT");
    const callbackWasCreated = callbackNotificationId
      && createdNotifications.some(({ id }) => id === callbackNotificationId);
    if (callbackWasCreated) {
      emitNotificationEvent("notification:created", {
        notificationIds: [callbackNotificationId],
        channel,
        kind: "callback_request",
      });
    }
    const otherNotificationsByKind = new Map();
    for (const notification of createdNotifications) {
      if (notification.id === callbackNotificationId) continue;
      const ids = otherNotificationsByKind.get(notification.kind) || [];
      ids.push(notification.id);
      otherNotificationsByKind.set(notification.kind, ids);
    }
    for (const [kind, notificationIds] of otherNotificationsByKind) {
      emitNotificationEvent("notification:created", {
        notificationIds,
        channel,
        kind,
      });
    }
    return {
      conversation_id: conversationId,
      lead_id: lead.id,
      control: conversation.rows[0],
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function getConversationControl(conversationId, { database = pool } = {}) {
  const result = await database.query(
    `SELECT c.control_mode AS mode, c.control_version AS version, c.waiting_for_employee,
            CASE WHEN callback.assigned_to IS NOT NULL THEN 'ASSIGNED' ELSE NULL END
              AS callback_assignment_status,
            callback.assigned_to AS callback_assignee_id,
            callback_assignee.display_name AS callback_assignee_name,
            callback.callback_confirmed_at,
            callback.requested_callback_date,
            callback.requested_callback_time,
            callback.requested_callback_timezone
     FROM conversations c
     LEFT JOIN LATERAL (
       SELECT notification.assigned_to,
            notification.callback_confirmed_at,
            COALESCE(
              lead.requirements #>> '{callback_enquiry,preferred_callback,date}',
              lead.requirements #>> '{callback_workflow,preferred_callback,date}',
              lead.requirements->>'preferred_callback_date'
            ) AS requested_callback_date,
            COALESCE(
              lead.requirements #>> '{callback_enquiry,preferred_callback,time}',
              lead.requirements #>> '{callback_workflow,preferred_callback,time}',
              lead.requirements->>'preferred_callback_time'
            ) AS requested_callback_time,
            COALESCE(
              lead.requirements #>> '{callback_enquiry,preferred_callback,timezone}',
              lead.requirements #>> '{callback_workflow,preferred_callback,timezone}',
              lead.requirements->>'preferred_callback_timezone',
              'Asia/Kolkata'
            ) AS requested_callback_timezone
       FROM notifications notification
       LEFT JOIN leads lead ON lead.id = notification.lead_id
       WHERE notification.conversation_id = c.id
         AND notification.kind = 'callback_request'
       ORDER BY notification.id DESC
       LIMIT 1
     ) callback ON TRUE
     LEFT JOIN users callback_assignee ON callback_assignee.id = callback.assigned_to
     WHERE c.id = $1`,
    [conversationId],
  );
  return result.rows[0] || { mode: "ai", version: 1, waiting_for_employee: false };
}

export async function listIntegrationConversationMessages(conversationId, afterId = null, limit = 100) {
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 100));
  const conversation = await pool.query("SELECT id FROM conversations WHERE id = $1", [conversationId]);
  if (!conversation.rowCount) return null;
  const result = await pool.query(
    `SELECT message.id::text, message.external_id, message.role, message.sender_id,
            CASE WHEN message.role = 'employee'
              THEN COALESCE(sender.display_name, message.sender_name)
              ELSE COALESCE(message.sender_name, sender.display_name)
            END AS sender_name,
            sender.profile_image_url AS sender_profile_image_url,
            message.content, message.occurred_at
     FROM chat_messages message
     LEFT JOIN users sender ON sender.id = message.sender_id
     WHERE message.conversation_id = $1 AND message.role = 'employee'
       AND ($2::bigint IS NULL OR message.id > $2::bigint)
     ORDER BY message.id LIMIT $3`,
     [conversationId, afterId, safeLimit + 1],
  );
  const hasMore = result.rows.length > safeLimit;
  const messages = result.rows.slice(0, safeLimit);
  return {
    messages,
    meta: {
      has_more: hasMore,
      next_after_id: hasMore && messages.length ? messages[messages.length - 1].id : null,
    },
  };
}

export async function requestConversationHandoff(conversationId, lastMessage = null, { database = pool } = {}) {
  const client = await database.connect();
  let createdNotificationId = null;
  try {
    await client.query("BEGIN");
    const conversation = await client.query(
      `SELECT c.id, c.control_mode, c.lead_id, c.channel,
              c.control_version, c.waiting_for_employee, c.assigned_to,
              assigned.display_name AS assigned_to_name,
              l.customer_name, l.phone, p.name AS property_name,
              (SELECT message.content FROM chat_messages message
               WHERE message.conversation_id = c.id AND message.role = 'user'
               ORDER BY message.occurred_at DESC, message.id DESC LIMIT 1) AS last_message
       FROM conversations c
       JOIN leads l ON l.id = c.lead_id
       LEFT JOIN properties p ON p.id = l.property_id
       LEFT JOIN users assigned ON assigned.id = c.assigned_to
       WHERE c.id = $1
       FOR UPDATE OF c`,
      [conversationId],
    );
    if (!conversation.rowCount) {
      await client.query("ROLLBACK");
      return null;
    }
    const current = conversation.rows[0];
    const shouldWaitForEmployee = current.control_mode !== "human"
      || (current.control_mode === "human" && !current.assigned_to && !current.waiting_for_employee);
    const changed = current.control_mode !== "human"
      || current.waiting_for_employee !== (current.waiting_for_employee || shouldWaitForEmployee);
    const nextWaitingForEmployee = current.control_mode === "human"
      ? current.waiting_for_employee || !current.assigned_to
      : true;
    const controlVersion = current.control_version + (changed ? 1 : 0);
    const result = !changed
      ? {
        rows: [{
          mode: current.control_mode,
          version: current.control_version,
          waiting_for_employee: nextWaitingForEmployee,
        }],
      }
      : await client.query(
        `UPDATE conversations
         SET control_mode = 'human', control_version = $2,
             waiting_for_employee = $3, updated_at = NOW()
         WHERE id = $1
         RETURNING control_mode AS mode, control_version AS version, waiting_for_employee`,
        [conversationId, controlVersion, nextWaitingForEmployee],
      );
    if (changed) {
      await client.query(
        `INSERT INTO conversation_control_events (
           conversation_id, control_version, event_type, actor_name,
           previous_mode, new_mode, previous_assigned_to, previous_assignee_name,
           assigned_to, assignee_name
         ) VALUES ($1,$2,'customer_requested_handoff','Customer',$3,'human',$4,$5,$4,$5)`,
        [
          conversationId,
          controlVersion,
          current.control_mode,
          current.assigned_to,
          current.assigned_to_name,
        ],
      );
    }
    const existing = await client.query(
      `SELECT id FROM notifications
       WHERE kind = 'customer_assistance' AND conversation_id = $1
         AND acknowledged_at IS NULL
         AND response_status IS DISTINCT FROM 'Resolved'
       LIMIT 1`,
      [conversationId],
    );
    if (!existing.rowCount) {
      const customerMessage = (typeof lastMessage === "string" ? lastMessage : current.last_message)
        ?.trim()
        .slice(0, 4000) || "Customer requested to speak with a property team employee.";
      const insertedNotification = await client.query(
        `INSERT INTO notifications (
           kind, channel, title, body, lead_id, conversation_id,
           additional_question, response_deadline_at, response_status
         ) VALUES (
           'customer_assistance', $1,
           'New Team Chat Request',
           $4,
           $2, $3,
           $4,
           NOW() + INTERVAL '2 minutes',
           'Pending'
         )
         RETURNING id::text`,
        [current.channel === "web" ? "live_chat" : current.channel, current.lead_id, conversationId, customerMessage],
      );
      createdNotificationId = insertedNotification.rows[0]?.id || null;
    }
    if (changed) {
      await recordActivity({
        activity_key: `conversation:${conversationId}:human_handoff:${controlVersion}`,
        employee_id: null,
        employee_name: "Customer",
        action: "Customer requested human assistance",
        module: "communication",
        record_id: conversationId,
        customer_name: current.customer_name,
        property_name: current.property_name,
        previous_status: current.control_mode,
        new_status: "HUMAN_REQUESTED",
      }, { database: client });
    }
    await client.query("COMMIT");
    if (createdNotificationId) {
      emitNotificationEvent("notification:created", {
        notificationId: createdNotificationId,
        channel: current.channel === "web" ? "live_chat" : current.channel,
        kind: "customer_assistance",
      });
    }
    const deadline = await client.query(
      `SELECT response_deadline_at
       FROM notifications
       WHERE conversation_id = $1 AND kind = 'customer_assistance'
       ORDER BY created_at DESC LIMIT 1`,
      [conversationId],
    );
    return {
      ...result.rows[0],
      response_deadline_at: deadline.rows[0]?.response_deadline_at || null,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function listCustomerMessages(visit, afterId, limit) {
  const result = await pool.query(
    `SELECT message.id::text, message.external_id, message.role, message.sender_id,
            CASE WHEN message.role = 'employee'
              THEN COALESCE(sender.display_name, message.sender_name)
              ELSE COALESCE(message.sender_name, sender.display_name)
            END AS sender_name,
            sender.profile_image_url AS sender_profile_image_url,
            message.content, message.occurred_at
     FROM chat_messages message
     LEFT JOIN users sender ON sender.id = message.sender_id
     WHERE message.conversation_id = $1 AND message.role IN ('employee', 'assistant')
       AND ($2::bigint IS NULL OR message.id > $2::bigint)
     ORDER BY message.id LIMIT $3`,
    [visit.conversation_id, afterId || null, limit],
  );
  return result.rows.map((row) => ({
    id: row.id,
    role: row.role,
    sender_id: row.sender_id,
    sender_name: row.sender_name,
    sender_profile_image_url: row.sender_profile_image_url,
    content: row.content,
    occurred_at: new Date(row.occurred_at).toISOString(),
  }));
}

export async function addEmployeeMessage(visitId, user, content) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const visit = await client.query(
      `SELECT v.conversation_id FROM site_visits v JOIN conversations c ON c.id = v.conversation_id
       WHERE v.id = $1 AND c.control_mode = 'human'
       FOR UPDATE`,
      [visitId],
    );
    if (!visit.rowCount) return null;
    await client.query(
      `INSERT INTO chat_messages (conversation_id, role, sender_id, sender_name, content)
       VALUES ($1,'employee',$2,$3,$4)`,
      [visit.rows[0].conversation_id, user.id || null, user.display_name, content],
    );
    await client.query(
      "UPDATE conversations SET waiting_for_employee = FALSE, updated_at = NOW() WHERE id = $1",
      [visit.rows[0].conversation_id],
    );
    await client.query(
      `UPDATE notifications
       SET first_response_at = COALESCE(first_response_at, NOW()),
           sla_met = COALESCE(response_deadline_at >= NOW(), FALSE),
           response_status = 'Responded'
       WHERE site_visit_id = $1 AND kind = 'customer_assistance'
         AND first_response_at IS NULL`,
      [visitId],
    );
    await recordActivity({
      activity_key: `site_visit:${visitId}:employee_reply:${user.id || "property-team"}`,
      employee_id: user.id || null,
      employee_name: user.display_name,
      action: "Customer conversation replied",
      module: "communication",
      record_id: visitId,
      previous_status: "In Progress",
      new_status: "Responded",
    }, { database: client });
    await client.query(
      `UPDATE site_visits
       SET status = CASE WHEN status = 'Assigned' THEN 'Confirmed' ELSE status END,
           updated_at = NOW()
       WHERE id = $1`,
      [visitId],
    );
    await client.query("COMMIT");
    return { conversation_id: visit.rows[0].conversation_id, content };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
