import { createHash, timingSafeEqual } from "node:crypto";
import { config } from "../config.js";
import { HttpError } from "../errors.js";
import { pool } from "../db/pool.js";
import { asyncHandler } from "../middleware/asyncHandler.js";
import { retryCallbackEmail } from "../services/callbackAssignmentService.js";
import {
  addConversationReply,
  addConversationAttachment,
  assignNotification,
  assignConversation,
  createEmailComposition,
  getEmailMessageForRetry,
  finishTelegramAttachment,
  getCommunicationMessages,
  listEmailHistory,
  markEmailMessageRead,
  listCommunicationConversations,
  listEmployees,
  listNotifications,
  markNotificationViewed,
  acknowledgeNotification,
  confirmCallbackTime,
  markNotificationRead,
  setMessageDeliveryStatus,
  updateConversationControl,
} from "../services/communicationService.js";
import {
  claimWebhookUpdate,
  finishWebhookUpdate,
  getWebhookUpdateStatus,
  sendChannelMessage,
} from "../services/channelService.js";
import {
  getConversationControl,
  requestConversationHandoff,
  syncConversation,
} from "../services/conversationService.js";
import { stableConversationId } from "../services/conversationIdentity.js";
import { hasOnlineEmployees } from "../services/notificationSocket.js";
import { getProperty, listProperties } from "../services/propertyService.js";
import {
  dispatchPendingTelegramBookingNotifications,
  dispatchTelegramSiteVisitNotificationByChat,
  linkTelegramAccount,
} from "../services/telegramBookingService.js";
import {
  completeTelegramEmployeeLink,
  executeTelegramEmployeeCommand,
  getLinkedTelegramEmployee,
  recordTelegramEmployeeReply,
  unlinkTelegramEmployeeFromChat,
} from "../services/telegramEmployeeService.js";
import { listActivity } from "../services/activityService.js";
import {
  completeGmailAuthorization,
  createGmailAuthorization,
  disconnectGmailInbox,
  getGmailAttachment,
  getGmailInboxStatus,
  syncGmailInbox,
} from "../services/gmailInboxService.js";
import {
  createTelegramTestSession,
  closeTelegramTestSession,
  enrollTelegramTestSession,
  findTelegramTestSessionByChat,
  getTelegramTestSession,
  isTelegramTestStartToken,
  processTelegramTestMessage,
} from "../services/telegramTestService.js";
import {
  getTelegramBotToken,
  getTelegramWebhookSecret,
  sendTelegramMedia,
  telegramBotCommands,
  telegramApiRequest,
  maskTelegramChatId,
} from "../services/telegramService.js";
import {
  getTelegramCustomerSessionStatus,
  setTelegramCustomerSessionStatus,
} from "../services/telegramCustomerSessionService.js";
import {
  classifyTelegramMessage,
  formatTelegramInvalidLocationReply,
  formatTelegramPropertyDetails,
  formatTelegramUnsupportedCityReply,
  formatTelegramPromptReply,
  formatTelegramGreetingReply,
  shouldInterruptTelegramGreetingName,
  getAvailableChennaiLocalities,
  getUnsupportedListedCity,
  getTelegramSearchState,
  isTelegramResetMessage,
  matchTelegramLocation,
  parseTelegramPropertyReference,
  resolveTelegramSearchState,
  searchTelegramProperties,
  shouldSearchTelegramProperties,
} from "../services/telegramMessageService.js";
import {
  advanceTelegramPendingAction,
  handleTelegramGlobalIntent,
  handleTelegramBookingCommand,
  getTelegramMainMenuReplyMarkup,
  isTelegramCustomerVerificationActive,
  parseTelegramGlobalIntent,
  parseTelegramMenuSelection,
  parseTelegramYesNo,
  startTelegramBookingForProperty,
  telegramMainMenuWelcome,
} from "../services/telegramConversationService.js";
import {
  advanceTelegramBookingLookup,
  startTelegramBookingLookup,
} from "../services/telegramBookingLookupService.js";
import { telegramErrorLogDetails as errorLogDetails } from "../services/telegramErrorLogService.js";
import { redeemTelegramCustomerLink } from "../services/telegramIdentityService.js";

function respondWebhookIfPending(response, status, body) {
  if (!response.headersSent) response.status(status).json(body);
}

export function buildTelegramFallbackRequirements(requirements, telegramState) {
  const savedRequirements = requirements && typeof requirements === "object" ? requirements : {};
  return telegramState
    ? { ...savedRequirements, telegram_search_state: telegramState }
    : savedRequirements;
}

export function shouldInterruptTelegramBookingLookup(message, pendingAction) {
  if (typeof pendingAction !== "string" || !pendingAction.startsWith("booking_lookup_")) {
    return false;
  }
  const text = typeof message === "string" ? message.trim() : "";
  const intent = classifyTelegramMessage(text).intent;
  return intent === "greeting"
    || (
      intent === "property_search"
      && /\b(?:property|properties|home|house|apartment|flat|buy|rent|sell|looking for|find|search|show|browse|in|at|near|around)\b/i.test(text)
    );
}

export function migrateLegacyTelegramState(state) {
  if (state.customerVerificationVersion === 3) return state;

  const oldTelegramDisplayName = state.telegramDisplayName;
  const isLegacyPrivateLookup = [
    "verify_phone_contact",
    "verify_phone_last4",
    "select_verification_candidate",
    "verify_booking_reference",
  ].includes(state.pendingAction)
    || String(state.pendingAction || "").startsWith("booking_lookup_");
  if (state.customerVerificationVersion === 1) {
    state.bookingLookup = null;
  }
  if (isLegacyPrivateLookup) {
    state.pendingAction = "ask_name";
    state.pendingActionRetries = 0;
    state.verificationOnly = true;
    state.bookingLookup = null;
    state.bookingDraft = null;
  }
  if (
    oldTelegramDisplayName
    && state.bookingDraft
    && state.bookingDraft.customerName === oldTelegramDisplayName
  ) {
    state.bookingDraft.customerName = null;
  }
  state.customerName = state.bookingDraft?.customerName || null;
  delete state.telegramDisplayName;
  state.customerPhone = null;
  state.leadId = null;
  state.verifiedLeadId = null;
  state.verifiedUntil = null;
  state.verificationMethod = null;
  state.verificationCandidateLeadIds = [];
  state.verificationCandidates = [];
  state.pendingAfterVerification = null;
  state.pendingCustomerEmail = null;
  state.customerVerificationVersion = 3;
  return state;
}

export function shouldShowTelegramTypingIndicator(control) {
  return control.control_mode === "ai" && !control.waiting_for_employee;
}

export function shouldProcessTelegramWithAi(control) {
  return control?.mode === "ai" && !control.waiting_for_employee;
}

async function markMessageDeliveryFailure(messageId, error) {
  if (error?.code !== "EMAIL_DELIVERY_IN_PROGRESS") {
    await setMessageDeliveryStatus(messageId, "failed");
  }
}

async function sendAiChannelMessage(conversationId, messageId, content, options, expectedControlVersion) {
  const client = await pool.connect();
  let transactionOpen = false;
  try {
    await client.query("BEGIN");
    transactionOpen = true;
    const state = await client.query(
      `SELECT control_mode, control_version, waiting_for_employee
       FROM conversations WHERE id = $1 FOR UPDATE`,
      [conversationId],
    );
    if (!state.rowCount) throw new HttpError(404, "Conversation not found.", "CONVERSATION_NOT_FOUND");
    const conversation = state.rows[0];
    if (
      conversation.control_mode !== "ai" ||
      conversation.waiting_for_employee ||
      Number(conversation.control_version) !== Number(expectedControlVersion)
    ) {
      await client.query(
        `DELETE FROM chat_messages
         WHERE id = $1 AND conversation_id = $2 AND role = 'assistant'
           AND delivery_status = 'queued'`,
        [messageId, conversationId],
      );
      await client.query("COMMIT");
      transactionOpen = false;
      return false;
    }

    try {
      await sendChannelMessage(conversationId, messageId, content, options);
    } catch (error) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      await setMessageDeliveryStatus(messageId, "failed");
      throw error;
    }
    await client.query("COMMIT");
    transactionOpen = false;
    return true;
  } catch (error) {
    if (transactionOpen) await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

function stableInboundMessageId(channel, externalId, messageId) {
  const digest = createHash("sha256").update(`${externalId}:${messageId}`).digest("hex");
  return `${channel}:${digest}`;
}

export async function getCommunications(request, response) {
  response.json({
    success: true,
    data: { conversations: await listCommunicationConversations(request.query) },
  });
}

export async function getCommunicationMessagesRoute(request, response) {
  response.json({
    success: true,
    data: await getCommunicationMessages(
      request.params.id,
      request.query.after_id || null,
      request.query.limit,
    ),
  });
}

export async function postTelegramTestSession(request, response) {
  const session = await createTelegramTestSession({
    createdBy: request.auth.user.id,
    botUsername: request.body.bot_username,
  });
  response.status(201).json({ success: true, data: session });
}

export async function getTelegramTestSessionRoute(request, response) {
  const session = await getTelegramTestSession(request.params.id);
  if (!session) throw new HttpError(404, "Telegram test session not found.", "TELEGRAM_TEST_SESSION_NOT_FOUND");
  response.json({ success: true, data: session });
}

export async function closeTelegramTestSessionRoute(request, response) {
  const session = await closeTelegramTestSession(request.params.id);
  if (!session) throw new HttpError(404, "An active Telegram test session was not found.", "TELEGRAM_TEST_SESSION_NOT_FOUND");
  response.json({ success: true, data: session });
}

export async function postCommunicationReply(request, response) {
  const { conversation, message } = await addConversationReply(
    request.params.id,
    request.auth.user,
    request.body.content,
  );
  try {
    await sendChannelMessage(conversation.id, message.id, message.content);
  } catch (error) {
    await markMessageDeliveryFailure(message.id, error);
    throw error;
  }
  response.status(201).json({
    success: true,
    data: { ...message, delivery_status: "sent" },
  });
}

export async function postEmailComposition(request, response) {
  const { conversation, message, recipient, subject } = await createEmailComposition(
    request.body,
    request.auth.user,
  );
  try {
    await sendChannelMessage(conversation.id, message.id, message.content, {
      recipientEmail: recipient,
      emailSubject: subject,
      prefixReply: false,
    });
  } catch (error) {
    await markMessageDeliveryFailure(message.id, error);
    throw error;
  }
  response.status(201).json({
    success: true,
    data: {
      conversation,
      message: { ...message, delivery_status: "sent" },
    },
  });
}

export async function getEmailHistoryRoute(request, response) {
  response.json({
    success: true,
    data: await listEmailHistory(request.query),
  });
}

export async function patchEmailMessageRead(request, response) {
  response.json({
    success: true,
    data: await markEmailMessageRead(request.params.conversationId, request.params.messageId),
  });
}

export async function getGmailInboxStatusRoute(request, response) {
  const status = await getGmailInboxStatus();
  response.json({
    success: true,
    data: {
      ...status,
      mailbox: request.auth.user.role === "admin" ? status.mailbox : null,
    },
  });
}

export async function postGmailAuthorizationRoute(request, response) {
  const origin = request.get("origin");
  if (origin && !config.corsOrigins.includes(origin)) {
    throw new HttpError(403, "This CRM origin cannot start Gmail authorization.", "CORS_ORIGIN_DENIED");
  }
  response.json({
    success: true,
    data: await createGmailAuthorization({
      userId: request.auth.user.id,
      origin: origin || config.corsOrigins[0],
    }),
  });
}

function sendGmailOAuthResult(response, origin, success) {
  const targetOrigin = config.corsOrigins.includes(origin) ? origin : config.corsOrigins[0];
  const script = `if (window.opener) window.opener.postMessage({type:"shinecorex:gmail-oauth",success:${success}},${JSON.stringify(targetOrigin)}); window.close();`;
  response
    .status(success ? 200 : 400)
    .set("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'")
    .set("Cache-Control", "no-store")
    .type("html")
    .send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Gmail connection</title><body><main><h1>${success ? "Gmail connected" : "Gmail connection incomplete"}</h1><p>${success ? "Return to ShinecoreX CRM. You can close this window." : "Authorization did not complete. Return to the CRM and try again."}</p></main><script>${script}</script></body></html>`);
}

export async function getGmailOAuthCallback(request, response) {
  let origin = config.corsOrigins[0];
  try {
    const result = await completeGmailAuthorization({
      code: request.query.code,
      state: request.query.state,
      oauthError: request.query.error,
    });
    origin = result.frontend_origin || origin;
    sendGmailOAuthResult(response, origin, true);
  } catch (error) {
    origin = error.frontendOrigin || origin;
    console.error("Gmail OAuth callback failed.", {
      errorCode: error?.code || error?.name || "GMAIL_OAUTH_FAILED",
      httpStatus: error?.status || null,
    });
    sendGmailOAuthResult(response, origin, false);
  }
}

export async function postGmailInboxSync(request, response) {
  response.json({ success: true, data: await syncGmailInbox() });
}

export async function deleteGmailInboxRoute(_request, response) {
  response.json({ success: true, data: await disconnectGmailInbox() });
}

export async function postEmailRetry(request, response) {
  const retry = await getEmailMessageForRetry(request.params.messageId, request.auth.user);
  try {
    await sendChannelMessage(retry.conversationId, retry.messageId, retry.content, {
      recipientEmail: retry.recipient,
      emailSubject: retry.subject,
      prefixReply: false,
    });
  } catch (error) {
    await markMessageDeliveryFailure(retry.messageId, error);
    throw error;
  }
  response.json({
    success: true,
    data: { id: retry.messageId, delivery_status: "sent" },
  });
}

export async function postTelegramAttachment(request, response) {
  if (!Buffer.isBuffer(request.body) || request.body.length === 0) {
    throw new HttpError(400, "Choose a non-empty attachment to send.", "TELEGRAM_ATTACHMENT_REQUIRED");
  }
  if (request.body.length > 20 * 1024 * 1024) {
    throw new HttpError(413, "Telegram attachments must be 20 MB or smaller.", "TELEGRAM_ATTACHMENT_TOO_LARGE");
  }
  const rawName = typeof request.query.file_name === "string" ? request.query.file_name : "attachment";
  const fileName = rawName.replace(/[\r\n"\\/]/g, "_").trim().slice(0, 180) || "attachment";
  const requestedType = request.get("content-type")?.split(";")[0]?.trim() || "";
  const mimeType = /^[\w.+-]+\/[\w.+-]+$/.test(requestedType) ? requestedType : "application/octet-stream";
  const caption = typeof request.query.caption === "string" ? request.query.caption.trim().slice(0, 1024) : "";
  const { conversation, message } = await addConversationAttachment(
    request.params.id,
    request.auth.user,
    {
      type: mimeType.startsWith("image/") ? "photo" : "document",
      file_name: fileName,
      mime_type: mimeType,
      file_size: request.body.length,
    },
    caption,
  );
  try {
    const result = await sendTelegramMedia(
      await getTelegramBotToken(),
      conversation.external_id,
      request.body,
      { fileName, mimeType, caption },
    );
    await finishTelegramAttachment(message.id, {
      fileId: result.file_id,
      deliveryStatus: "sent",
    });
    response.status(201).json({
      success: true,
      data: {
        ...message,
        delivery_status: "sent",
        metadata: { ...message.metadata, attachments: [{ ...message.metadata.attachments[0], file_id: result.file_id }] },
      },
    });
  } catch (error) {
    await finishTelegramAttachment(message.id, { fileId: null, deliveryStatus: "failed" });
    throw error;
  }
}

export async function getTelegramAttachment(request, response) {
  const messageId = request.params.messageId;
  const attachmentIndex = Number(request.params.index);
  if (!/^\d+$/.test(messageId) || !Number.isSafeInteger(attachmentIndex) || attachmentIndex < 0 || attachmentIndex > 9) {
    throw new HttpError(400, "A valid attachment identifier is required.", "INVALID_ATTACHMENT_ID");
  }
  const result = await pool.query(
    `SELECT c.channel, cm.metadata
     FROM chat_messages cm
     JOIN conversations c ON c.id = cm.conversation_id
     WHERE c.id = $1 AND cm.id = $2`,
    [request.params.id, messageId],
  );
  if (!result.rowCount) {
    throw new HttpError(404, "Communication attachment not found.", "ATTACHMENT_NOT_FOUND");
  }
  if (result.rows[0].channel === "email") {
    const file = await getGmailAttachment({
      conversationId: request.params.id,
      messageId,
      index: attachmentIndex,
    });
    response
      .status(200)
      .set("Content-Type", file.mimeType)
      .set("Content-Length", String(file.bytes.length))
      .set("Content-Disposition", `attachment; filename="attachment"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`)
      .set("Cache-Control", "private, no-store")
      .set("X-Content-Type-Options", "nosniff")
      .send(file.bytes);
    return;
  }
  if (result.rows[0].channel !== "telegram") {
    throw new HttpError(404, "Communication attachment not found.", "ATTACHMENT_NOT_FOUND");
  }
  const metadata = result.rows[0].metadata || {};
  const attachment = metadata.attachments?.[attachmentIndex];
  if (!attachment || typeof attachment.file_id !== "string") {
    throw new HttpError(404, "Telegram attachment not found.", "TELEGRAM_ATTACHMENT_NOT_FOUND");
  }
  const token = await getTelegramBotToken();
  const file = await telegramApiRequest(token, "getFile", { file_id: attachment.file_id });
  if (typeof file?.file_path !== "string" || file.file_path.includes("..") || file.file_path.startsWith("/")) {
    throw new HttpError(502, "Telegram returned an invalid attachment path.", "TELEGRAM_FILE_PATH_INVALID");
  }
  const encodedPath = file.file_path.split("/").map(encodeURIComponent).join("/");
  let download;
  try {
    download = await fetch(`https://api.telegram.org/file/bot${token}/${encodedPath}`, {
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new HttpError(502, "Telegram attachment could not be downloaded.", "TELEGRAM_FILE_UNAVAILABLE");
  }
  if (!download.ok) {
    throw new HttpError(502, "Telegram attachment could not be downloaded.", "TELEGRAM_FILE_UNAVAILABLE");
  }
  const declaredSize = Number(download.headers.get("content-length"));
  if (Number.isFinite(declaredSize) && declaredSize > 20 * 1024 * 1024) {
    throw new HttpError(413, "Telegram attachment exceeds the supported download size.", "TELEGRAM_FILE_TOO_LARGE");
  }
  const bytes = Buffer.from(await download.arrayBuffer());
  if (bytes.length > 20 * 1024 * 1024) {
    throw new HttpError(413, "Telegram attachment exceeds the supported download size.", "TELEGRAM_FILE_TOO_LARGE");
  }
  const fileName = typeof attachment.file_name === "string"
    ? attachment.file_name.replace(/[\r\n"\\/]/g, "_").slice(0, 180)
    : "telegram-attachment";
  response
    .status(200)
    .set("Content-Type", typeof attachment.mime_type === "string" ? attachment.mime_type : "application/octet-stream")
    .set("Content-Length", String(bytes.length))
    .set("Content-Disposition", `attachment; filename="attachment"; filename*=UTF-8''${encodeURIComponent(fileName)}`)
    .set("Cache-Control", "private, no-store")
    .set("X-Content-Type-Options", "nosniff")
    .send(bytes);
}

export async function postConversationTakeover(request, response) {
  response.json({
    success: true,
    data: await applyConversationControl(
      request.params.id,
      "human",
      request.auth.user,
      request.body.assigned_to,
    ),
  });
}

export async function patchConversationControl(request, response) {
  response.json({
    success: true,
    data: await applyConversationControl(
      request.params.id,
      request.body.mode,
      request.auth.user,
      request.body.assigned_to,
    ),
  });
}

async function applyConversationControl(conversationId, mode, user, assignedTo) {
  const result = await updateConversationControl(conversationId, mode, user, assignedTo);
  const {
    notification_message: notificationMessage,
    notification_messages: notificationMessages = [],
    ...control
  } = result;
  console.info("Conversation control update persisted.", {
    conversationId,
    mode: control.mode,
    version: control.version,
    waitingForEmployee: control.waiting_for_employee,
  });
  void deliverControlNotification(conversationId, {
    ...control,
    notification_message: notificationMessage,
    notification_messages: notificationMessages,
  }).catch((error) => {
    console.error("Could not dispatch conversation control notifications.", {
      conversationId,
      errorCode: error?.code || error?.name || "CHANNEL_DELIVERY_FAILED",
    });
  });
  return control;
}

async function deliverControlNotification(conversationId, result) {
  const {
    notification_message: notificationMessage,
    notification_messages: notificationMessages = [],
    ...control
  } = result;
  const messages = [
    ...(notificationMessage ? [notificationMessage] : []),
    ...notificationMessages,
  ];
  for (const message of messages) {
    try {
      await sendChannelMessage(conversationId, message.id, message.content);
    } catch (error) {
      try {
        await setMessageDeliveryStatus(message.id, "failed");
      } catch (statusError) {
        console.error("Could not save failed conversation notification delivery status.", {
          errorCode: statusError?.code || statusError?.name || "DATABASE_ERROR",
        });
      }
      console.error("Conversation notification delivery failed.", {
        eventType: message.event_type,
        errorCode: error?.code || error?.name || "CHANNEL_DELIVERY_FAILED",
      });
    }
  }
  return control;
}

export async function patchConversationAssignment(request, response) {
  response.json({
    success: true,
    data: await deliverControlNotification(
      request.params.id,
      await assignConversation(request.params.id, request.body.assigned_to, request.auth.user),
    ),
  });
}

export async function getEmployees(request, response) {
  const role = request.query.role === "employee" ? "employee" : "";
  response.json({ success: true, data: { users: await listEmployees(role) } });
}

export async function getNotifications(request, response) {
  const unread = request.query.unread === "true";
  const pending = request.query.pending === "true";
  response.json({
    success: true,
    data: await listNotifications({ unread, pending, limit: request.query.limit }),
  });
}

export async function getActivity(request, response) {
  response.json({ success: true, data: await listActivity(request.query) });
}

export async function patchNotificationRead(request, response) {
  const result = await markNotificationRead(request.params.id);
  if (!result.updated) throw new HttpError(404, "Notification not found.", "NOTIFICATION_NOT_FOUND");
  response.json({ success: true, data: result });
}

export async function postNotificationViewed(request, response) {
  const result = await markNotificationViewed(request.params.id);
  if (!result.updated) throw new HttpError(404, "Notification not found.", "NOTIFICATION_NOT_FOUND");
  response.json({ success: true, data: result });
}

export async function postNotificationAcknowledged(request, response) {
  const result = await acknowledgeNotification(request.params.id);
  if (!result.updated) throw new HttpError(404, "Notification not found.", "NOTIFICATION_NOT_FOUND");
  response.json({ success: true, data: result });
}

export async function postNotificationTakeover(request, response) {
  const result = await assignNotification(
    request.params.id,
    request.auth.user.id,
    { actor: request.auth.user, actorId: request.auth.user.id, takeover: true },
  );
  response.json({ success: true, data: await deliverControlNotification(result.conversation_id, result) });
}

export async function postNotificationAssignment(request, response) {
  const result = await assignNotification(
    request.params.id,
    request.body.assigned_to,
    { actor: request.auth.user, actorId: request.auth.user.id, reassign: request.body.reassign },
  );
  response.json({ success: true, data: await deliverControlNotification(result.conversation_id, result) });
}

export async function postCallbackTimeConfirmation(request, response) {
  const result = await confirmCallbackTime(request.params.id, { actor: request.auth.user });
  response.json({ success: true, data: result });
}

export async function postRetryCallbackEmail(request, response) {
  const result = await retryCallbackEmail(
    request.params.id,
    { actor: request.auth.user, recipientType: request.params.recipientType },
  );
  response.json({ success: true, data: result });
}

export async function postMarkAllNotificationsRead(_request, response) {
  response.json({ success: true, data: await markNotificationRead() });
}

function verifyWebhookSecret(received, expected, message) {
  const candidate = Buffer.from(received || "");
  const trusted = Buffer.from(expected || "");
  if (!trusted.length || candidate.length !== trusted.length || !timingSafeEqual(candidate, trusted)) {
    throw new HttpError(401, message, "WEBHOOK_UNAUTHORIZED");
  }
}

async function callAgent(channel, payload) {
  if (!config.aiAgentBaseUrl) throw new HttpError(503, "The AI agent URL is not configured.", "AI_AGENT_NOT_CONFIGURED");
  let url;
  try {
    url = new URL(config.aiAgentBaseUrl);
  } catch {
    throw new HttpError(500, "The configured AI agent URL is invalid.", "AI_AGENT_URL_INVALID");
  }
  if (
    (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname))
    || url.username
    || url.password
    || url.search
    || url.hash
  ) {
    throw new HttpError(500, "The configured AI agent URL is not allowed.", "AI_AGENT_URL_INVALID");
  }
  let result;
  try {
    const response = await fetch(`${config.aiAgentBaseUrl}/api/integrations/channels/${channel}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.integrationToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
      redirect: "error",
      signal: AbortSignal.timeout(60_000),
    });
    result = await response.json();
    if (!response.ok || !result || typeof result.message !== "string") {
      throw new HttpError(502, "The AI agent could not process this message.", "AI_AGENT_REQUEST_FAILED");
    }
  } catch (error) {
    console.error("[AI AGENT] Request failed.", {
      channel,
      errorCode: error?.code || error?.name || "AI_AGENT_REQUEST_FAILED",
      httpStatus: error?.status || null,
    });
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, "The AI agent could not be reached.", "AI_AGENT_UNAVAILABLE");
  }
  return result;
}

async function processInbound({
  channel,
  externalId,
  externalUpdateId,
  messageId,
  message,
  subject,
  customer,
  identityMetadata,
  messageMetadata,
  telegramStartReply,
  telegramCommandReply,
  telegramReplyFactory,
  telegramReplySenderName = "HAVEN Real Estate",
  telegramReplyMarkup,
  allowCommandInHumanMode = false,
  onReplySent = null,
  budget = null,
  requirements = {},
  telegramCallbackData,
}) {
  const conversationId = stableConversationId(channel, externalId);
  const payload = {
    schema_version: 1,
    channel,
    customer: {
      name: customer.name || null,
      phone: customer.phone || null,
      email: customer.email || null,
    },
    identity: { channel, external_id: externalId, ...(identityMetadata ? { metadata: identityMetadata } : {}) },
    enquiry: {
      category: "general",
      summary: message.slice(0, 2000),
      ...(subject ? { subject: subject.slice(0, 500) } : {}),
      budget,
      requirements,
    },
    messages: [{
      id: stableInboundMessageId(channel, externalId, messageId),
      role: "customer",
      sender_name: customer.name || null,
      content: message.slice(0, 4000),
      ...(messageMetadata ? { metadata: messageMetadata } : {}),
      channel,
      occurred_at: new Date().toISOString(),
    }],
  };
  const synced = await syncConversation(conversationId, payload);
  const aiEnabled = shouldProcessTelegramWithAi(synced.control);
  const commandReplyAllowed = channel === "telegram" && allowCommandInHumanMode;
  const generatedReplyResult = (aiEnabled || commandReplyAllowed) && telegramReplyFactory
    ? await telegramReplyFactory()
    : null;
  const generatedTelegramReply = typeof generatedReplyResult === "string"
    ? generatedReplyResult
    : generatedReplyResult?.reply || null;
  const directReplyMarkup = channel === "telegram"
    ? telegramReplyMarkup || { remove_keyboard: true }
    : generatedReplyResult?.replyMarkup || telegramReplyMarkup;
  if (generatedReplyResult && typeof generatedReplyResult === "object") {
    if (generatedReplyResult.requirements) {
      payload.enquiry.requirements = generatedReplyResult.requirements;
    }
    if (Object.hasOwn(generatedReplyResult, "budget")) {
      payload.enquiry.budget = generatedReplyResult.budget;
    }
    if (generatedReplyResult.customer) {
      payload.customer = { ...payload.customer, ...generatedReplyResult.customer };
    }
    if (generatedReplyResult.identityMetadata) {
      payload.identity.metadata = {
        ...payload.identity.metadata,
        ...generatedReplyResult.identityMetadata,
      };
    }
  }
  const directTelegramReply = telegramStartReply || telegramCommandReply || generatedTelegramReply;
  if (directTelegramReply && (aiEnabled || commandReplyAllowed)) {
    if (channel === "telegram") {
      console.info("[TELEGRAM] Customer response generated by CRM flow.", {
        updateId: externalUpdateId,
        chatId: maskTelegramChatId(externalId),
        messageLength: directTelegramReply.length,
      });
    }
    const replyExternalId = telegramStartReply
      ? `telegram:start-reply:${externalUpdateId}`
      : telegramCommandReply
        ? `telegram:command-reply:${externalUpdateId}`
        : `telegram:intent-reply:${externalUpdateId}`;
    await syncConversation(conversationId, {
      ...payload,
      enquiry: { ...payload.enquiry,       summary: directTelegramReply.slice(0, 2000) },
      messages: [{
        id: replyExternalId,
        role: "assistant",
        sender_name: telegramReplySenderName,
        content: directTelegramReply.slice(0, 4000),
        channel,
        occurred_at: new Date().toISOString(),
      }],
    });
    const reply = await pool.query(
      `SELECT id, content FROM chat_messages
       WHERE conversation_id = $1 AND external_id = $2`,
      [conversationId, replyExternalId],
    );
      if (!reply.rowCount) {
        throw new HttpError(502, "The Telegram response was not persisted.", "TELEGRAM_REPLY_NOT_PERSISTED");
      }
      try {
        await sendChannelMessage(conversationId, reply.rows[0].id, reply.rows[0].content, {
          ...(directReplyMarkup ? { replyMarkup: directReplyMarkup } : {}),
        });
        onReplySent?.();
      } catch (error) {
        await setMessageDeliveryStatus(reply.rows[0].id, "failed");
        throw error;
    }
    return {
      conversation_id: conversationId,
      control: synced.control?.mode || "ai",
      welcome_sent: Boolean(reply.rowCount),
      message_id: reply.rowCount ? reply.rows[0].id : null,
    };
  }
  if (!aiEnabled && !commandReplyAllowed) {
    if (channel === "telegram") {
      console.info("[TELEGRAM] Customer reply suppressed by conversation control.", {
        updateId: externalUpdateId,
        chatId: maskTelegramChatId(externalId),
        control: synced.control?.mode || "human",
        waitingForEmployee: Boolean(synced.control?.waiting_for_employee),
      });
    }
    return {
      conversation_id: conversationId,
      control: synced.control?.mode || "human",
      response_suppressed: true,
    };
  }
  if (channel === "telegram") {
    console.info("[TELEGRAM] Customer update routed to HAVEN AI agent.", {
      updateId: externalUpdateId,
      chatId: maskTelegramChatId(externalId),
      handler: "haven_ai_agent",
    });
  }
  const agent = await callAgent(channel, {
    external_id: externalId,
    external_update_id: externalUpdateId,
    message_id: messageId,
    message: message.slice(0, 4000),
    ...(subject ? { subject: subject.slice(0, 500) } : {}),
    customer_name: customer.name || null,
    customer_email: customer.email || null,
    customer_phone: customer.phone || null,
    ...(telegramCallbackData ? { callback_data: telegramCallbackData } : {}),
  });
  if (channel === "telegram") {
    console.info("[TELEGRAM] HAVEN AI response generated.", {
      updateId: externalUpdateId,
      chatId: maskTelegramChatId(externalId),
      control: agent.control || "unknown",
      messageId: typeof agent.message_id === "string" ? agent.message_id : null,
      messageLength: typeof agent.message === "string" ? agent.message.length : 0,
    });
  }
  if (agent.control === "ai" && !agent.message) {
    console.error("[AI AGENT] Returned an empty reply while AI mode is active.", {
      errorCode: "AI_AGENT_RESPONSE_EMPTY",
    });
    agent.message = "Sorry, I couldn't prepare a reply just now. Please try again, or send /human to contact our team.";
    agent.message_id = `${channel}:empty-agent-reply:${externalUpdateId}`;
  }
  let responseMessageId = null;
  if (
    commandReplyAllowed
    && !aiEnabled
    && typeof agent.message === "string"
    && agent.message
    && ["human", "waiting"].includes(agent.control)
  ) {
    if (typeof agent.message_id !== "string" || !agent.message_id) {
      throw new HttpError(502, "The AI agent returned an invalid command reply identifier.", "AI_AGENT_RESPONSE_INVALID");
    }
    await syncConversation(conversationId, {
      ...payload,
      enquiry: { ...payload.enquiry, summary: agent.message.slice(0, 2000) },
      messages: [{
        id: agent.message_id,
        role: "assistant",
        sender_name: "Haven AI Agent",
        content: agent.message.slice(0, 4000),
        channel,
        occurred_at: new Date().toISOString(),
      }],
    });
    const reply = await pool.query(
      `SELECT id, content FROM chat_messages
       WHERE conversation_id = $1 AND external_id = $2 AND role = 'assistant'`,
      [conversationId, agent.message_id],
    );
    if (reply.rowCount) {
      await sendChannelMessage(conversationId, reply.rows[0].id, reply.rows[0].content, {
        replyMarkup: agent.reply_markup,
        propertyImages: agent.property_images,
      });
      onReplySent?.();
      responseMessageId = reply.rows[0].id;
    }
    return {
      conversation_id: conversationId,
      control: agent.control,
      message_id: responseMessageId,
    };
  }
  if (
    channel === "telegram"
    && ["human", "waiting"].includes(agent.control)
    && typeof agent.message === "string"
    && agent.message
  ) {
    if (typeof agent.message_id !== "string" || !agent.message_id) {
      throw new HttpError(502, "The AI agent returned an invalid handoff message identifier.", "AI_AGENT_RESPONSE_INVALID");
    }
    await syncConversation(conversationId, {
      ...payload,
      enquiry: { ...payload.enquiry, summary: agent.message.slice(0, 2000) },
      messages: [{
        id: agent.message_id,
        role: "assistant",
        sender_name: "HAVEN Real Estate",
        content: agent.message.slice(0, 4000),
        channel,
        occurred_at: new Date().toISOString(),
      }],
    });
    const reply = await pool.query(
      `SELECT id, content FROM chat_messages
       WHERE conversation_id = $1 AND external_id = $2 AND role = 'assistant'`,
      [conversationId, agent.message_id],
    );
    if (!reply.rowCount) {
      throw new HttpError(502, "The HAVEN handoff message was not persisted.", "AI_AGENT_RESPONSE_NOT_PERSISTED");
    }
    await sendChannelMessage(conversationId, reply.rows[0].id, reply.rows[0].content, {
      replyMarkup: { remove_keyboard: true },
    });
    onReplySent?.();
    return {
      conversation_id: conversationId,
      control: agent.control,
      message_id: reply.rows[0].id,
    };
  }
  if (agent.control === "ai" && agent.message) {
    const control = await pool.query(
      `SELECT control_mode, control_version, waiting_for_employee
       FROM conversations WHERE id = $1`,
      [conversationId],
    );
    if (
      !control.rowCount ||
      control.rows[0].control_mode !== "ai" ||
      control.rows[0].waiting_for_employee ||
      Number(control.rows[0].control_version) !== Number(synced.control?.version)
    ) {
        console.info("[TELEGRAM] Generated AI response suppressed by updated conversation control.", {
          updateId: externalUpdateId,
          chatId: maskTelegramChatId(externalId),
          control: control.rows[0]?.control_mode || "missing",
          waitingForEmployee: Boolean(control.rows[0]?.waiting_for_employee),
        });
      return {
        conversation_id: conversationId,
        control: control.rows[0]?.control_mode || "human",
        response_suppressed: true,
      };
    }
    if (typeof agent.message_id !== "string" || !agent.message_id) {
      throw new HttpError(502, "The AI agent returned an invalid message identifier.", "AI_AGENT_RESPONSE_INVALID");
    }
    await syncConversation(conversationId, {
      ...payload,
      enquiry: { ...payload.enquiry, summary: agent.message.slice(0, 2000) },
      messages: [{
        id: agent.message_id,
        role: "assistant",
        sender_name: "Haven AI Agent",
        content: agent.message.slice(0, 4000),
        channel,
        occurred_at: new Date().toISOString(),
      }],
    });
    const reply = await pool.query(
      `SELECT id, content FROM chat_messages
       WHERE conversation_id = $1 AND external_id = $2 AND role = 'assistant'`,
      [conversationId, agent.message_id],
    );
    if (!reply.rowCount) {
      throw new HttpError(502, "The AI agent response was not persisted.", "AI_AGENT_RESPONSE_NOT_PERSISTED");
    }
    responseMessageId = reply.rows[0].id;
    const delivered = await sendAiChannelMessage(
      conversationId,
      reply.rows[0].id,
      reply.rows[0].content,
      {
        replyMarkup: channel === "telegram" ? { remove_keyboard: true } : agent.reply_markup,
        propertyImages: channel === "telegram" ? [] : agent.property_images,
      },
      synced.control?.version,
    );
    if (delivered) onReplySent?.();
  }
  return {
    conversation_id: conversationId,
    control: agent.control,
    message_id: responseMessageId,
  };
}

export function parseTelegramStartCommand(value) {
  if (typeof value !== "string") return { isStart: false, token: null };
  const text = value.trim();
  const command = /^\/start(?:@[A-Za-z0-9_]{5,32})?(?:\s|$)/i.test(text);
  const match = /^\/start(?:@[A-Za-z0-9_]{5,32})?(?:\s+([A-Za-z0-9_-]{1,64}))?$/i.exec(text);
  return { isStart: command, token: match?.[1] || null };
}

export function getTelegramCommandReply(value) {
  return null;
}

export function parseTelegramCommand(value) {
  const match = /^\/([A-Za-z0-9_]+)(?:@[A-Za-z0-9_]{5,32})?(?:\s+([\s\S]*))?$/.exec(value.trim());
  if (!match) return null;
  const commandName = `/${match[1].toLowerCase()}`;
  const aliases = {
    "/myconversation": "/myconversations",
    "/mytask": "/mytasks",
  };
  return {
    name: aliases[commandName] || commandName,
    arguments: match[2]?.trim() || "",
  };
}

export function isTelegramEmployeeLinkCodeCommand(parsedCommand, linkedEmployee, isPrivateChat) {
  return Boolean(
    parsedCommand?.name === "/link"
    && parsedCommand.arguments
    && !linkedEmployee
    && isPrivateChat,
  );
}

async function sendTelegramEmployeeReply({ chatId, telegramUserId, command, text }) {
  try {
    const sent = await telegramApiRequest(
      await getTelegramBotToken(),
      "sendMessage",
      { chat_id: chatId, text },
    );
    if (!Number.isSafeInteger(sent?.message_id)) {
      throw new HttpError(502, "Telegram did not return an employee reply identifier.", "TELEGRAM_RESPONSE_INVALID");
    }
    await recordTelegramEmployeeReply({
      chatId,
      telegramUserId,
      command,
      outcome: "sent",
    });
    return { message_id: String(sent.message_id) };
  } catch (error) {
    try {
      await recordTelegramEmployeeReply({
        chatId,
        telegramUserId,
        command,
        outcome: "failed",
      });
    } catch (logError) {
      console.error("Telegram employee reply failure could not be audited.", {
        errorCode: logError?.code || logError?.name || "AUDIT_WRITE_FAILED",
      });
    }
    console.error("Telegram employee reply delivery failed.", {
      command,
      ...errorLogDetails(error),
    });
    throw error;
  }
}

export async function sendPersistedTelegramCommandReply({
  inbound,
  text,
  requirements = {},
  onReplySent = null,
  processInboundImpl = processInbound,
}) {
  const reply = await processInboundImpl({
    ...inbound,
    telegramCommandReply: text,
    telegramReplySenderName: "HAVEN Real Estate",
    allowCommandInHumanMode: true,
    requirements,
    onReplySent,
  });
  if (!reply.welcome_sent || !reply.message_id) {
    throw new HttpError(502, "The Telegram command reply was not persisted.", "TELEGRAM_REPLY_NOT_PERSISTED");
  }
  return { message_id: String(reply.message_id) };
}

export async function postEmailWebhook(request, response) {
  verifyWebhookSecret(
    request.get("x-email-webhook-secret"),
    config.emailWebhookSecret,
    "The email webhook secret is invalid.",
  );
  const data = request.body;
  const claimed = await claimWebhookUpdate("email", data.external_update_id);
  if (!claimed) {
    response.status(202).json({ success: true, data: { duplicate: true } });
    return;
  }
  try {
    const result = await processInbound({
      channel: "email",
      externalId: data.from_email.toLowerCase(),
      externalUpdateId: data.external_update_id,
      messageId: data.message_id,
      message: data.subject ? `Subject: ${data.subject}\n\n${data.text}` : data.text,
      subject: data.subject,
      customer: { name: data.from_name, email: data.from_email },
    });
    await finishWebhookUpdate("email", data.external_update_id);
    response.status(202).json({ success: true, data: result });
  } catch (error) {
    await finishWebhookUpdate("email", data.external_update_id, error);
    throw error;
  }
}

export async function postTelegramWebhook(request, response) {
  verifyWebhookSecret(
    request.get("x-telegram-bot-api-secret-token"),
    await getTelegramWebhookSecret(),
    "The Telegram webhook secret is invalid.",
  );
  const update = request.body;
  const callbackQuery = update.callback_query;
  const incoming = update.message || callbackQuery?.message;
  if (!incoming?.chat?.id || !incoming?.message_id) {
    response.status(200).json({ success: true, data: { ignored: true } });
    return;
  }
  const attachmentProperties = [
    ["photo", "photo"],
    ["document", "document"],
    ["audio", "audio"],
    ["voice", "voice"],
    ["video", "video"],
    ["animation", "animation"],
    ["sticker", "sticker"],
  ];
  const attachmentEntry = attachmentProperties
    .map(([property, type]) => ({ type, value: incoming[property] }))
    .find(({ value }) => Array.isArray(value) ? value.length > 0 : Boolean(value));
  const attachment = attachmentEntry
    ? (Array.isArray(attachmentEntry.value)
      ? attachmentEntry.value[attachmentEntry.value.length - 1]
      : attachmentEntry.value)
    : null;
  const attachmentMetadata = attachment && typeof attachment.file_id === "string"
    ? [{
      type: attachmentEntry.type,
      file_id: attachment.file_id,
      file_unique_id: typeof attachment.file_unique_id === "string" ? attachment.file_unique_id : null,
      file_name: typeof attachment.file_name === "string" ? attachment.file_name.slice(0, 255) : null,
      mime_type: typeof attachment.mime_type === "string" ? attachment.mime_type.slice(0, 120) : null,
      file_size: Number.isSafeInteger(attachment.file_size) ? attachment.file_size : null,
    }]
    : [];
  const contactEntry = incoming.contact && typeof incoming.contact.phone_number === "string"
    ? incoming.contact
    : null;
  let text = callbackQuery
    ? "Selected an option"
    : typeof incoming.text === "string" ? incoming.text : incoming.caption || (contactEntry ? "Shared phone contact" : "");
  const rawText = text;
  const callbackData = typeof callbackQuery?.data === "string" ? callbackQuery.data : null;
  if (!text && !attachmentMetadata.length && !contactEntry) {
    response.status(200).json({ success: true, data: { ignored: true } });
    return;
  }
  const updateId = String(update.update_id);
  const from = callbackQuery?.from || incoming.from || {};
  const telegramUserId = from.id === undefined || from.id === null ? "" : String(from.id);
  const chatId = String(incoming.chat.id);
  console.info("[TELEGRAM] Customer update received.", {
    updateId,
    chatId: maskTelegramChatId(chatId),
    chatType: incoming.chat.type || "unknown",
    messageId: String(incoming.message_id),
    hasText: Boolean(text),
    hasAttachment: attachmentMetadata.length > 0,
    isCallback: Boolean(callbackQuery),
  });
  const startCommand = parseTelegramStartCommand(text);
  if (!startCommand.isStart && text.startsWith("/")) {
    text = text.replace(/^\/([A-Za-z0-9_]+)(?:@[A-Za-z0-9_]{5,32})?/, "$1").trim();
  }
  if (startCommand.isStart && isTelegramTestStartToken(startCommand.token)) {
    const enrollment = await enrollTelegramTestSession(startCommand.token, {
      chatId,
      chatType: incoming.chat.type,
      telegramUserId,
    });
    console.info("[TELEGRAM_TEST] Enrollment processed.", {
      status: enrollment.status,
    });
    response.status(200).json({
      success: true,
      data: { test_mode: true, status: enrollment.status },
    });
    return;
  }

  const testSession = await findTelegramTestSessionByChat(chatId);
  if (testSession) {
    const privateChat = incoming.chat.type === "private" && chatId === telegramUserId;
    if (!privateChat) {
      response.status(200).json({ success: true, data: { test_mode: true, status: "private_chat_required" } });
      return;
    }
    if (testSession.status !== "active") {
      response.status(200).json({
        success: true,
        data: { test_mode: true, status: testSession.status },
      });
      return;
    }
    if (!text) {
      console.info("[TELEGRAM_TEST] Unsupported non-text update ignored.", {
        status: "unsupported_payload",
      });
      response.status(200).json({
        success: true,
        data: { test_mode: true, status: "unsupported_payload" },
      });
      return;
    }
    console.info("[TELEGRAM_TEST] Incoming isolated test update.", {
      status: "received",
    });
    const result = await processTelegramTestMessage(testSession.id, updateId, text);
    console.info("[TELEGRAM_TEST] Isolated test update completed.", {
      status: result.status,
      errorCode: result.error_code || null,
    });
    response.status(200).json({ success: true, data: { test_mode: true, ...result } });
    return;
  }

  const conversationId = stableConversationId("telegram", String(incoming.chat.id));
  const claimed = await claimWebhookUpdate("telegram", updateId);
  if (!claimed) {
    const updateStatus = await getWebhookUpdateStatus("telegram", updateId);
    if (updateStatus === "processing") {
      throw new HttpError(503, "This Telegram update is still being processed. Telegram should retry it.", "WEBHOOK_UPDATE_IN_PROGRESS");
    }
    response.status(200).json({ success: true, data: { duplicate: true } });
    return;
  }
  respondWebhookIfPending(response, 200, { success: true, data: { accepted: true } });
  void (async () => {
  const isPrivateCustomerChat = incoming.chat.type === "private"
    && chatId === telegramUserId;
  const inboundCommand = startCommand.isStart ? parseTelegramCommand(text) : null;
  const isStopRequest = /^(?:stop|stop this assistant|stop the assistant|pause this assistant)[.!? ]*$/i.test(text);
  const isStartOrStopRequest = startCommand.isStart || isStopRequest;
  let aiTypingAllowed = true;
  let replySentForUpdate = false;
  const markReplySent = () => {
    replySentForUpdate = true;
  };
  try {
    if (isPrivateCustomerChat) {
      const sessionStatus = await getTelegramCustomerSessionStatus(chatId);
      if (isStartOrStopRequest || sessionStatus === "stopped") {
        const linkedEmployee = await getLinkedTelegramEmployee(chatId, telegramUserId);
        if (!linkedEmployee) {
          if (isStopRequest) {
            await setTelegramCustomerSessionStatus(chatId, "stopped");
            await telegramApiRequest(
              await getTelegramBotToken(),
              "sendMessage",
              {
                chat_id: chatId,
                text: "Your HAVEN Real Estate assistant session has been stopped. Send /start whenever you want to use it again.",
                reply_markup: { remove_keyboard: true },
              },
            );
            await finishWebhookUpdate("telegram", updateId);
            return;
          }
          if (inboundCommand?.name === "/start") {
            await setTelegramCustomerSessionStatus(chatId, "active");
          } else if (sessionStatus === "stopped") {
            if (callbackQuery?.id) {
              await telegramApiRequest(
                await getTelegramBotToken(),
                "answerCallbackQuery",
                { callback_query_id: callbackQuery.id },
              );
            }
            await finishWebhookUpdate("telegram", updateId);
            return;
          }
        }
      }
    }
  } catch (error) {
    console.error("[TELEGRAM] Customer session command failed.", {
      ...errorLogDetails(error),
    });
    try {
      await finishWebhookUpdate("telegram", updateId, error);
    } catch (statusError) {
      console.error("[TELEGRAM] Failed to record customer session command failure.", {
        ...errorLogDetails(statusError),
      });
    }
    return;
  }
  try {
    const state = await pool.query(
      `SELECT control_mode, waiting_for_employee
       FROM conversations WHERE id = $1`,
      [conversationId],
    );
    if (state.rowCount && !shouldShowTelegramTypingIndicator(state.rows[0])) {
      aiTypingAllowed = false;
    }
  } catch (error) {
    aiTypingAllowed = false;
    console.error("[CRM] Conversation mode lookup failed before typing indicator.", {
      errorCode: error?.code || error?.name || "DATABASE_ERROR",
    });
  }
  if (aiTypingAllowed) {
    try {
      await telegramApiRequest(
        await getTelegramBotToken(),
        "sendChatAction",
        { chat_id: String(incoming.chat.id), action: "typing" },
      );
    } catch (error) {
      console.error("[TELEGRAM] Typing indicator could not be sent.", {
        errorCode: error?.code || "TELEGRAM_TYPING_INDICATOR_FAILED",
      });
    }
  }
  if (callbackQuery?.id) {
    try {
      await telegramApiRequest(
        await getTelegramBotToken(),
        "answerCallbackQuery",
        { callback_query_id: callbackQuery.id },
      );
    } catch (error) {
      console.error("Telegram callback acknowledgement failed.", {
        errorCode: error?.code || "TELEGRAM_CALLBACK_ACK_FAILED",
      });
    }
  }
  const name = [from.first_name, from.last_name].filter(Boolean).join(" ").slice(0, 160);
  const username = typeof from.username === "string" ? from.username.replace(/^@/, "").slice(0, 64) : null;
  const commandReply = startCommand.isStart ? null : getTelegramCommandReply(text);
  const identityMetadata = {
    telegram_user_id: from.id === undefined || from.id === null ? null : String(from.id),
    username,
    first_name: typeof from.first_name === "string" ? from.first_name.slice(0, 80) : null,
    last_name: typeof from.last_name === "string" ? from.last_name.slice(0, 80) : null,
  };
  const telegramCommandInbound = {
    channel: "telegram",
    externalId: chatId,
    externalUpdateId: updateId,
    messageId: callbackQuery ? String(callbackQuery.id) : String(incoming.message_id),
    message: startCommand.isStart ? "/start" : text || `Received ${attachmentEntry.type} attachment`,
    customer: { name: null, email: null, phone: null },
    identityMetadata,
    messageMetadata: attachmentMetadata.length ? { attachments: attachmentMetadata } : undefined,
  };
  let telegramRequirements = {};
  let storedRequirementsForFailure = {};
  let telegramStateForFailure = null;
  let currentTelegramStep = "load_state";
  async function persistCommandInbound() {
    const conversationId = stableConversationId("telegram", chatId);
    await syncConversation(conversationId, {
      schema_version: 1,
      channel: "telegram",
      customer: telegramCommandInbound.customer,
      identity: { channel: "telegram", external_id: chatId, metadata: identityMetadata },
      enquiry: {
        category: "general",
        summary: telegramCommandInbound.message.slice(0, 2000),
        requirements: telegramRequirements,
      },
      messages: [{
        id: stableInboundMessageId("telegram", chatId, telegramCommandInbound.messageId),
        role: "customer",
        sender_name: name || null,
        content: telegramCommandInbound.message.slice(0, 4000),
        ...(telegramCommandInbound.messageMetadata ? { metadata: telegramCommandInbound.messageMetadata } : {}),
        channel: "telegram",
        occurred_at: new Date().toISOString(),
      }],
    });
  }
  async function completeTelegramConversationReply({
    reply,
    state,
    originalRequirements = {},
    customer = telegramCommandInbound.customer,
    updatedIdentityMetadata = identityMetadata,
    replyMarkup,
    afterPersist = null,
  }) {
    const result = await processInbound({
      ...telegramCommandInbound,
      customer,
      identityMetadata: updatedIdentityMetadata,
      telegramCommandReply: afterPersist ? undefined : reply,
      allowCommandInHumanMode: Boolean(afterPersist),
      onReplySent: markReplySent,
      telegramReplyFactory: afterPersist
        ? async () => {
            const outcome = await afterPersist();
            return {
              ...outcome,
              replyMarkup: outcome.replyMarkup,
              reply: outcome.reply || reply,
              requirements: {
                ...originalRequirements,
                ...(outcome.requirements || {}),
                telegram_search_state: outcome.state
                  || outcome.requirements?.telegram_search_state
                  || state,
              },
            };
          }
        : undefined,
      budget: state.filters?.budget ?? null,
      telegramReplyMarkup: afterPersist ? undefined : replyMarkup,
      requirements: afterPersist
        ? originalRequirements
        : { ...originalRequirements, telegram_search_state: state },
    });
    await finishWebhookUpdate("telegram", updateId);
    respondWebhookIfPending(response, 200, { success: true, data: result });
  }
  try {
    let parsedCommand = parseTelegramCommand(rawText);
    const storedRequirements = await getTelegramSearchState(chatId) || {};
    storedRequirementsForFailure = storedRequirements;
    telegramRequirements = storedRequirements;
    const storedTelegramState = migrateLegacyTelegramState(
      storedRequirements.telegram_search_state || {},
    );
    const menuSelection = parseTelegramMenuSelection({
      callbackData,
      message: rawText,
      menuActive: storedTelegramState.pendingAction === "telegram_main_menu",
    });
    if (menuSelection) {
      text = menuSelection.label;
      telegramCommandInbound.message = menuSelection.label;
    }
    const interruptedBookingLookup = !callbackQuery
      && !parsedCommand
      && shouldInterruptTelegramBookingLookup(text, storedTelegramState.pendingAction);
    if (interruptedBookingLookup) {
      Object.assign(storedTelegramState, {
        pendingAction: null,
        pendingActionRetries: 0,
        bookingLookup: null,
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
        customerVerificationVersion: 3,
        updated_at: new Date().toISOString(),
      });
      storedRequirements.telegram_search_state = storedTelegramState;
      console.info("[TELEGRAM] Natural customer message resumed HAVEN conversation.", {
        updateId,
        chatId: maskTelegramChatId(chatId),
        previousStep: "booking_lookup",
        messageIntent: classifyTelegramMessage(text).intent,
      });
    }
    if (
      !interruptedBookingLookup
      &&
      text
      && (
        [
          "verify_phone_contact",
          "verify_phone_last4",
          "verify_booking_reference",
          "ask_name",
          "ask_booking_name",
          "ask_booking_email",
          "booking_lookup_name",
          "customer_email_entry",
          "confirm_customer_email_update",
          "ask_phone",
          "booking_lookup_verify",
          "booking_lookup_contact",
          "booking_lookup_select",
          "booking_lookup_phone",
          "booking_lookup_reference",
        ].includes(storedTelegramState.pendingAction)
      )
    ) {
      telegramCommandInbound.message = "[verification input redacted]";
    }
    const verificationNow = new Date();
    if (isTelegramCustomerVerificationActive(storedTelegramState, verificationNow)) {
      storedTelegramState.verifiedUntil = new Date(
        verificationNow.getTime() + 10 * 60 * 1000,
      ).toISOString();
    } else {
      const hadVerificationSession = Boolean(
        storedTelegramState.verifiedLeadId || storedTelegramState.verifiedUntil,
      );
      storedTelegramState.verifiedLeadId = null;
      storedTelegramState.verifiedUntil = null;
      if (hadVerificationSession) {
        storedTelegramState.customerName = null;
        storedTelegramState.customerPhone = null;
        storedTelegramState.leadId = null;
      }
    }
    const lockExpiry = Date.parse(storedTelegramState.verificationLockedUntil || "");
    if (Number.isFinite(lockExpiry) && lockExpiry <= verificationNow.getTime()) {
      storedTelegramState.verificationLockedUntil = null;
      storedTelegramState.verificationAttempts = 0;
    }
    storedRequirements.telegram_search_state = storedTelegramState;
    telegramStateForFailure = storedTelegramState;
    currentTelegramStep = storedTelegramState.pendingAction || "message_routing";
    const activeCustomerSession = isTelegramCustomerVerificationActive(storedTelegramState, verificationNow);
    const customerNameIsForBooking = Boolean(storedTelegramState.bookingDraft?.stage)
      && !storedTelegramState.verificationOnly;
    telegramCommandInbound.customer = {
      ...telegramCommandInbound.customer,
      name: activeCustomerSession || customerNameIsForBooking
        ? storedTelegramState.customerName || null
        : null,
    };
    const isPrivateTelegramChat = incoming.chat.type === "private"
      && from.id !== undefined
      && from.id !== null
      && String(incoming.chat.id) === String(from.id);
    const isPrivateChat = isPrivateTelegramChat;
    const employeeCommandNames = new Set([
      "/help",
      "/employee",
      "/myconversations",
      "/takeover",
      "/returnai",
      "/mytasks",
      "/leads",
      "/followups",
      "/visits",
      "/myprofile",
      "/human",
      "/agent",
      "/status",
    ]);
    const linkedEmployee = parsedCommand && isPrivateTelegramChat
      ? await getLinkedTelegramEmployee(chatId, telegramUserId)
      : null;
    const isEmployeeCommand = Boolean(
      linkedEmployee
      && parsedCommand
      && (employeeCommandNames.has(parsedCommand.name) || parsedCommand.name === "/followup"),
    );
    const isBookingLookupStep = String(storedTelegramState.pendingAction || "")
      .startsWith("booking_lookup_");
    if (callbackQuery) {
      await completeTelegramConversationReply({
        reply: "Please continue by sending a message in the chat.",
        state: storedTelegramState,
        originalRequirements: storedRequirements,
        replyMarkup: { remove_keyboard: true },
      });
      return;
    }
    if (
      parsedCommand?.name === "/start"
      || (!callbackQuery && !parsedCommand && !isBookingLookupStep)
    ) {
      telegramCommandInbound.message = parsedCommand?.name === "/start"
        ? "/start"
        : text || `Received ${attachmentEntry.type} attachment`;
      const aiState = {
        ...storedTelegramState,
        pendingAction: null,
        pendingActionRetries: 0,
        updated_at: new Date().toISOString(),
      };
      console.info("[TELEGRAM] Customer update routed to HAVEN.", {
        updateId,
        chatId: maskTelegramChatId(chatId),
        handler: "haven_ai_agent",
      });
      await completeTelegramConversationReply({
        state: aiState,
        originalRequirements: storedRequirements,
        replyMarkup: { remove_keyboard: true },
      });
      return;
    }
    if (
      parsedCommand
      && parsedCommand.name !== "/booking"
      && parsedCommand.name !== "/link"
      && parsedCommand.name !== "/unlink"
      && !isEmployeeCommand
    ) {
      await completeTelegramConversationReply({
        reply: "Please send your property question or request in a message. For booking status, use /booking.",
        state: storedTelegramState,
        originalRequirements: storedRequirements,
        replyMarkup: { remove_keyboard: true },
      });
      return;
    }
    if (parsedCommand?.name === "/cancel") {
      if (!parsedCommand.arguments && storedTelegramState.pendingAction?.startsWith("booking_lookup_")) {
        const cancelled = await advanceTelegramBookingLookup({
          chatId,
          conversationId,
          message: text,
          state: storedTelegramState,
          identityMetadata,
        });
        telegramStateForFailure = cancelled.state;
        currentTelegramStep = cancelled.state.pendingAction || "cancel_booking_lookup";
        await completeTelegramConversationReply({
          reply: cancelled.reply,
          state: cancelled.state,
          originalRequirements: storedRequirements,
          replyMarkup: cancelled.replyMarkup,
        });
      } else if (
        parsedCommand.arguments
        || !storedTelegramState.pendingAction
        || storedTelegramState.pendingAction === "telegram_main_menu"
      ) {
        const cancelVisit = async () => {
          if (!isPrivateTelegramChat) {
            return {
              reply: "For privacy, site-visit cancellation is available only in a private chat with the HAVEN bot.",
              state: storedTelegramState,
            };
          }
          return handleTelegramBookingCommand({
            command: "/cancel",
            argumentsText: parsedCommand.arguments || "visit",
            chatId,
            state: storedTelegramState,
          });
        };
        const commandResult = await cancelVisit();
        telegramStateForFailure = commandResult.state;
        currentTelegramStep = commandResult.state.pendingAction || "cancel_visit";
        await completeTelegramConversationReply({
          reply: commandResult.reply,
          state: commandResult.state,
          originalRequirements: storedRequirements,
        });
      } else {
        const cancelledState = {
          ...storedTelegramState,
          pendingAction: null,
          pendingActionRetries: 0,
          bookingDraft: null,
          selectedPropertyId: null,
          selectedVisitId: null,
          pendingCustomerFeedbackKey: null,
          updated_at: new Date().toISOString(),
        };
        telegramStateForFailure = cancelledState;
        currentTelegramStep = "cancel";
        await completeTelegramConversationReply({
          reply: "The current chat flow has been cancelled. No confirmed site visit was changed.",
          state: cancelledState,
          originalRequirements: storedRequirements,
        });
      }
      return;
    }

    if (parsedCommand?.name === "/menu") {
      const menuState = {
        ...storedTelegramState,
        pendingAction: "telegram_main_menu",
        pendingActionRetries: 0,
        updated_at: new Date().toISOString(),
      };
      telegramStateForFailure = menuState;
      telegramRequirements = {
        ...storedRequirements,
        telegram_search_state: menuState,
      };
      await completeTelegramConversationReply({
        reply: "Choose a HAVEN option below.",
        state: menuState,
        originalRequirements: storedRequirements,
        replyMarkup: getTelegramMainMenuReplyMarkup(),
      });
      return;
    }
    if (
      storedTelegramState.pendingAction === "telegram_main_menu"
      && !menuSelection
      && !callbackQuery
      && !parsedCommand
      && /^\d+$/.test(rawText.trim())
    ) {
      await completeTelegramConversationReply({
        reply: "Please choose a number from 1 to 9 or tap one of the HAVEN options.",
        state: storedTelegramState,
        originalRequirements: storedRequirements,
        replyMarkup: getTelegramMainMenuReplyMarkup(),
      });
      return;
    }
    if (
      storedTelegramState.pendingAction === "telegram_main_menu"
      && !menuSelection
      && !callbackQuery
      && !parsedCommand
    ) {
      storedTelegramState.pendingAction = null;
      storedTelegramState.pendingActionRetries = 0;
      storedRequirements.telegram_search_state = storedTelegramState;
    }

    const commandIntent = {
      "/recommend": "property_recommendations",
      "/update": "update_booking",
    }[parsedCommand?.name];
    const globalIntent = menuSelection?.intent
      || commandIntent
      || parseTelegramGlobalIntent(text);
    const pendingGreetingName = storedTelegramState.pendingAction === "greet_name";
    if (pendingGreetingName) {
      const greetingIntent = classifyTelegramMessage(text, parsedCommand);
      const greetingReset = Boolean(
        greetingIntent.reset
        || isTelegramResetMessage(text)
        || parsedCommand?.name === "/reset",
      );
      if (shouldInterruptTelegramGreetingName(text, {
        parsedCommand,
        intent: greetingIntent.intent,
        reset: greetingReset,
        globalIntent,
      })) {
        storedTelegramState.pendingAction = null;
        storedTelegramState.pendingActionRetries = 0;
        storedRequirements.telegram_search_state = storedTelegramState;
      }
    }
    if (globalIntent) {
      if (
        !isPrivateTelegramChat
        && [
          "my_bookings",
          "new_booking",
          "book_another_property",
          "change_visit",
          "site_visit_info",
          "cancel_visit",
        ].includes(globalIntent)
      ) {
        await completeTelegramConversationReply({
          reply: "For privacy, booking and visit commands are available only in a private chat with the ShinecoreX bot.",
          state: storedTelegramState,
          originalRequirements: storedRequirements,
        });
        return;
      }
      const globalResult = await handleTelegramGlobalIntent({
        intent: globalIntent,
        chatId,
        conversationId,
        state: storedTelegramState,
      });
      if (globalResult) {
        telegramStateForFailure = globalResult.state;
        currentTelegramStep = globalResult.state.pendingAction || `global_${globalIntent}`;
        await completeTelegramConversationReply({
          reply: globalResult.reply,
          state: globalResult.state,
          originalRequirements: storedRequirements,
          replyMarkup: globalResult.replyMarkup,
          afterPersist: globalResult.afterPersist,
        });
        return;
      }
    }

    if (!callbackQuery && !parsedCommand && storedTelegramState.pendingAction) {
      const isBookingLookupAction = storedTelegramState.pendingAction.startsWith("booking_lookup_");
      console.info("[TELEGRAM] Customer update routed to pending CRM flow.", {
        updateId,
        chatId: maskTelegramChatId(chatId),
        handler: isBookingLookupAction ? "booking_lookup" : "pending_action",
        currentStep: storedTelegramState.pendingAction,
      });
      if (!isPrivateTelegramChat && (
        isBookingLookupAction
        || [
          "ask_name",
          "ask_booking_name",
          "ask_phone",
          "select_verification_candidate",
          "verify_phone_contact",
          "verify_phone_last4",
          "verify_booking_reference",
          "customer_email_entry",
          "confirm_customer_email_update",
          "customer_feedback",
        ].includes(storedTelegramState.pendingAction)
      )) {
        await completeTelegramConversationReply({
          reply: "For privacy, please continue this booking flow in a private chat with the ShinecoreX bot.",
          state: storedTelegramState,
          originalRequirements: storedRequirements,
        });
        return;
      }
      const contactMatchesSender = Boolean(
        contactEntry
        && contactEntry.user_id !== undefined
        && contactEntry.user_id !== null
        && from.id !== undefined
        && from.id !== null
        && String(contactEntry.user_id) === String(from.id),
      );
      const verificationAction = [
        "verify_phone_contact",
        "verify_phone_last4",
        "verify_booking_reference",
      ].includes(storedTelegramState.pendingAction);
      if (contactEntry && !contactMatchesSender && !isBookingLookupAction && !verificationAction) {
        await completeTelegramConversationReply({
          reply: "I can only verify a number shared from your own Telegram account. Please use Share my number, or type the phone number you want to use.",
          state: storedTelegramState,
          originalRequirements: storedRequirements,
          replyMarkup: {
            keyboard: [[{ text: "Share my number", request_contact: true }]],
            resize_keyboard: true,
            one_time_keyboard: true,
          },
        });
        return;
      }
      const step = isBookingLookupAction
        ? await advanceTelegramBookingLookup({
            chatId,
            conversationId,
            message: text,
            state: storedTelegramState,
            identityMetadata,
          })
        : await advanceTelegramPendingAction({
            chatId,
            conversationId,
            message: text,
            state: storedTelegramState,
            identityMetadata,
            contactPhone: contactMatchesSender ? contactEntry.phone_number : null,
          });
      telegramStateForFailure = step.state;
      currentTelegramStep = step.state.pendingAction || (step.afterPersist ? "booking_commit" : "reply");
      const nextIdentityMetadata = {
        ...identityMetadata,
        ...(step.identityMetadata || {}),
      };
      await completeTelegramConversationReply({
        reply: step.reply,
        state: step.state,
        originalRequirements: storedRequirements,
        customer: {
          ...telegramCommandInbound.customer,
          ...(storedTelegramState.bookingDraft?.phone
            ? { phone: storedTelegramState.bookingDraft.phone }
            : {}),
          ...(step.customer || {}),
        },
        updatedIdentityMetadata: nextIdentityMetadata,
        replyMarkup: step.replyMarkup,
        afterPersist: step.afterPersist
          ? async () => {
              const outcome = await step.afterPersist();
              return {
                ...outcome,
                customer: outcome.customer,
                identityMetadata: outcome.identityMetadata,
              };
            }
          : null,
      });
      return;
    }

    if (parsedCommand && ["/book", "/booking", "/bookings", "/mybookings", "/visit", "/visits", "/myvisits", "/reschedule", "/update"].includes(parsedCommand.name)) {
      const command = parsedCommand.name === "/update" ? "/reschedule" : parsedCommand.name;
      const reply = isPrivateTelegramChat
        ? await handleTelegramBookingCommand({
            command,
            argumentsText: parsedCommand.arguments,
            chatId,
            state: storedTelegramState,
          })
        : {
            reply: "For privacy, booking and visit commands are available only in a private chat with the ShinecoreX bot.",
            state: storedTelegramState,
          };
      telegramStateForFailure = reply.state;
      currentTelegramStep = reply.state.pendingAction || parsedCommand.name;
      await completeTelegramConversationReply({
        reply: reply.reply,
        state: reply.state,
        originalRequirements: storedRequirements,
      });
      return;
    }

    if (parsedCommand?.name === "/property") {
      const query = parsedCommand.arguments.trim();
      let property = null;
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(query)) {
        try {
          property = await getProperty(query, { activeOnly: true });
        } catch (error) {
          if (error?.code !== "PROPERTY_NOT_FOUND") throw error;
        }
      } else if (query) {
        const results = await listProperties({ q: query, page: 1, limit: 20 }, { activeOnly: true, excludeDemo: false });
        property = results.properties.find((candidate) => candidate.property_code?.toLowerCase() === query.toLowerCase());
      }
      if (!property) {
        await completeTelegramConversationReply({
          reply: query
            ? "I couldn't find that available property. Send a property ID or code, or search by area."
            : "Send /property followed by a property ID or code, or use /properties to browse listings.",
          state: storedTelegramState,
          originalRequirements: storedRequirements,
        });
        return;
      }
      const booking = startTelegramBookingForProperty(storedTelegramState, property);
      telegramStateForFailure = booking.state;
      currentTelegramStep = booking.state.pendingAction;
      await completeTelegramConversationReply({
        reply: `${formatTelegramPropertyDetails(property)}\n\n${booking.reply}`,
        state: booking.state,
        originalRequirements: storedRequirements,
      });
      return;
    }

    if (!parsedCommand && !rawText.startsWith("/") && parseTelegramYesNo(text)) {
      await completeTelegramConversationReply({
        reply: "I don't have a pending yes/no question. Tell me an area to search, or say 'anything' to browse available properties.",
        state: storedTelegramState,
        originalRequirements: storedRequirements,
      });
      return;
    }

    const rawParsedCommand = parseTelegramCommand(rawText);
    if (linkedEmployee || isTelegramEmployeeLinkCodeCommand(rawParsedCommand, linkedEmployee, isPrivateChat)) {
      parsedCommand = rawParsedCommand;
    }
    if (parsedCommand?.name === "/human" && !linkedEmployee) {
      const handoff = await handleTelegramGlobalIntent({
        intent: "human_assistant",
        chatId,
        conversationId,
        state: storedTelegramState,
      });
      if (handoff) {
        telegramStateForFailure = handoff.state;
        currentTelegramStep = handoff.state.pendingAction || "global_human_assistant";
        await completeTelegramConversationReply({
          reply: handoff.reply,
          state: handoff.state,
          originalRequirements: storedRequirements,
          afterPersist: handoff.afterPersist,
        });
        return;
      }
    }
    const employeeLinkCodeCommand = isTelegramEmployeeLinkCodeCommand(
      parsedCommand,
      linkedEmployee,
      isPrivateChat,
    );
    if (parsedCommand && linkedEmployee && ["/human", "/agent", "/status"].includes(parsedCommand.name)) {
      const sent = await sendTelegramEmployeeReply({
        chatId,
        telegramUserId,
        command: parsedCommand.name,
        text: "Manage customer handoff and conversation status in CRM Communication, where you can select the customer conversation.",
      });
      markReplySent();
      await finishWebhookUpdate("telegram", updateId);
      respondWebhookIfPending(response, 200, {
        success: true,
        data: { employee_command: parsedCommand.name, message_id: sent.message_id },
      });
      return;
    }
    if (parsedCommand?.name === "/help" && !linkedEmployee) {
      const menuState = {
        ...storedTelegramState,
        pendingAction: "telegram_main_menu",
        pendingActionRetries: 0,
        updated_at: new Date().toISOString(),
      };
      await completeTelegramConversationReply({
        reply: "I can help with bookings, site visits, property search, recommendations, or a team member.",
        state: menuState,
        originalRequirements: storedRequirements,
        replyMarkup: getTelegramMainMenuReplyMarkup(),
      });
      return;
    }
    if (
      parsedCommand
      && (
        (linkedEmployee && (
          employeeCommandNames.has(parsedCommand.name)
          || parsedCommand.name === "/followup"
        ))
        || ["/link", "/unlink"].includes(parsedCommand.name)
      )
    ) {
      let employeeReply;
      const commandName = parsedCommand?.name || "message";
      if (!isPrivateChat) {
        employeeReply = "For CRM employee access, please use a private chat with the ShinecoreX bot.";
      } else if (parsedCommand?.name === "/link") {
        if (linkedEmployee) {
          employeeReply = "This private chat is already linked to your authenticated CRM employee account. Send /unlink before linking a different employee.";
        } else if (!parsedCommand.arguments) {
          employeeReply = "Generate a one-time Telegram link code from your signed-in CRM profile, then send /link followed by that code here.";
        } else {
          const result = await completeTelegramEmployeeLink(parsedCommand.arguments, {
            telegramUserId,
            chatId,
            chatType: incoming.chat.type,
          });
          employeeReply = result.status === "linked"
            ? "Your authenticated CRM employee account is linked. Use /leads, /followups, or /myprofile. Send /unlink to disconnect."
            : result.status === "conflict"
              ? "This CRM account or Telegram identity is already linked elsewhere. Unlink the existing account or contact your CRM administrator."
              : "That link code is invalid, expired, or already used. Generate a new code from your signed-in CRM profile.";
        }
      } else if (parsedCommand?.name === "/unlink") {
        const result = await unlinkTelegramEmployeeFromChat(chatId, telegramUserId, {
          chatType: incoming.chat.type,
        });
        employeeReply = result.status === "unlinked"
          ? "Your CRM employee account has been unlinked from Telegram."
          : "No linked employee account was found for this private chat.";
      } else if (parsedCommand?.name === "/help" || (linkedEmployee && !employeeCommandNames.has(parsedCommand?.name))) {
        employeeReply = [
          "ShinecoreX employee commands:",
          "/leads — view leads authorized for your role",
          "/followups — view your authorized open follow-ups",
          "/visits — view site visits authorized for your role",
          "/myprofile — view your linked CRM employee profile",
          "/unlink — disconnect your employee account",
          "",
          "Natural property questions and site-visit booking remain available in this chat.",
        ].join("\n");
      } else {
        const employeeCommand = parsedCommand.name === "/followup" ? "/followups" : parsedCommand.name;
        const result = await executeTelegramEmployeeCommand(employeeCommand, {
          chatId,
          telegramUserId,
          chatType: incoming.chat.type,
          argumentsText: parsedCommand.arguments,
        });
        if (result.notification_message) {
          await deliverControlNotification(
            String(parsedCommand.arguments).trim(),
            result,
          );
        }
        employeeReply = result.message || "That employee command is unavailable.";
      }
      const sent = await sendTelegramEmployeeReply({
        chatId,
        telegramUserId,
        command: commandName,
        text: employeeReply,
      });
      markReplySent();
      await finishWebhookUpdate("telegram", updateId);
      respondWebhookIfPending(response, 200, {
        success: true,
        data: { employee_command: true, message_id: sent.message_id },
      });
      return;
    }
    const supportedCommands = new Set([
      "/start",
      ...telegramBotCommands.map(({ command }) => `/${command}`),
      "/reset",
    ]);
    if (parsedCommand && !supportedCommands.has(parsedCommand.name)) {
      const unknownCommandReply = "That command isn't available. Ask your property question in a message.";
      let sent;
      if (linkedEmployee) {
        sent = await sendTelegramEmployeeReply({
          chatId,
          telegramUserId,
          command: parsedCommand.name,
          text: unknownCommandReply,
        });
        markReplySent();
      } else {
        await persistCommandInbound();
        sent = await sendPersistedTelegramCommandReply({
          inbound: telegramCommandInbound,
          text: unknownCommandReply,
          requirements: storedRequirements,
          onReplySent: markReplySent,
        });
      }
      await finishWebhookUpdate("telegram", updateId);
      respondWebhookIfPending(response, 200, {
        success: true,
        data: { unknown_command: true, message_id: sent.message_id },
      });
      return;
    }
    const isPropertyLookupCommand = parsedCommand?.name === "/property"
      && /^[A-Za-z0-9._-]{3,100}$/.test(parsedCommand.arguments || "");
    const messageIntent = classifyTelegramMessage(text, parsedCommand);
    const isResetRequest = Boolean(messageIntent.reset || isTelegramResetMessage(text) || parsedCommand?.name === "/reset");
    const canLinkCustomerAccount = incoming.chat.type === "private"
      && from.id !== undefined
      && from.id !== null
      && String(incoming.chat.id) === String(from.id);
    const isBookingLookupStart = startCommand.token === "booking_lookup";
    let telegramStartReply;
    let startReplyMarkup;
    let linkResult = null;
    if (startCommand.isStart && !startCommand.token) {
      telegramStartReply = telegramMainMenuWelcome;
      startReplyMarkup = getTelegramMainMenuReplyMarkup();
      storedTelegramState.pendingAction = "telegram_main_menu";
      storedTelegramState.pendingActionRetries = 0;
      storedTelegramState.updated_at = new Date().toISOString();
      storedRequirements.telegram_search_state = storedTelegramState;
    }
    if (startCommand.token && canLinkCustomerAccount && !isBookingLookupStart) {
      linkResult = await redeemTelegramCustomerLink({
        token: startCommand.token,
        chatId: String(incoming.chat.id),
        conversationId,
        identityMetadata,
      });
      if (linkResult.status === "not_found") {
        linkResult = await linkTelegramAccount(
          startCommand.token,
          String(incoming.chat.id),
          identityMetadata,
        );
      }
    } else if (startCommand.token && !isBookingLookupStart) {
      linkResult = { status: "invalid" };
    }
    if (linkResult?.status === "linked") {
      identityMetadata.linked_via = linkResult.linked_via || "crm_customer_link";
    }
    if (!parsedCommand && messageIntent.intent === "phone_number") {
      await completeTelegramConversationReply({
        reply: "To use this mobile number for a booking, start a new property booking with /book and enter it when prompted.",
        state: storedTelegramState,
        originalRequirements: storedRequirements,
      });
      return;
    }
    const isPropertySearch = messageIntent.intent === "property_search" && !isPropertyLookupCommand;
    const isDirectNaturalIntent = !parsedCommand
      && ["greeting", "other", "property_search"].includes(messageIntent.intent);
    const shouldResolveSearchState = isBookingLookupStart
      || isPropertySearch
      || isResetRequest
      || messageIntent.intent === "greeting";
    let resolvedSearch = null;
    let directReply;
    let telegramReplyFactory;
    if (shouldResolveSearchState) {
      const currentState = storedRequirements.telegram_search_state;
      if (currentState && typeof currentState === "object" && !isResetRequest && !startCommand.isStart) {
        const validStoredLocation = currentState.filters?.location
          ? await matchTelegramLocation(currentState.filters.location)
          : null;
        if (currentState.filters?.location && !validStoredLocation) {
          const lastGoodFilters = { ...(currentState.lastGoodFilters || {}) };
          const lastGoodLocation = lastGoodFilters.location
            ? await matchTelegramLocation(lastGoodFilters.location)
            : null;
          if (lastGoodLocation) lastGoodFilters.location = lastGoodLocation;
          else delete lastGoodFilters.location;
          const filters = lastGoodLocation
            ? { ...lastGoodFilters }
            : { ...(currentState.filters || {}) };
          if (!lastGoodLocation) delete filters.location;
          storedRequirements.telegram_search_state = {
            ...currentState,
            filters,
            lastGoodFilters,
          };
        } else if (validStoredLocation) {
          currentState.filters = { ...currentState.filters, location: validStoredLocation };
          if (currentState.lastGoodFilters?.location) {
            currentState.lastGoodFilters = {
              ...currentState.lastGoodFilters,
              location: validStoredLocation,
            };
          }
        }
      }

      const propertyReference = parseTelegramPropertyReference(
        text,
        storedRequirements.telegram_search_state?.lastProperties,
      );
      if (propertyReference) {
        if (propertyReference.propertyId) {
          telegramReplyFactory = async () => {
            let property;
            try {
              property = await getProperty(propertyReference.propertyId, { activeOnly: true });
            } catch (error) {
              if (error?.code !== "PROPERTY_NOT_FOUND") throw error;
              const nextState = {
                ...storedTelegramState,
                pendingAction: null,
                pendingActionRetries: 0,
                bookingDraft: null,
                bookingPropertyChoices: [],
                selectedPropertyId: null,
                lastProperties: [],
                updated_at: new Date().toISOString(),
              };
              return {
                reply: "That property is no longer available. Search properties again or send /human for help.",
                requirements: { ...storedRequirements, telegram_search_state: nextState },
              };
            }
            const booking = startTelegramBookingForProperty(storedTelegramState, property);
            telegramStateForFailure = booking.state;
            currentTelegramStep = booking.state.pendingAction;
            return {
              reply: `${formatTelegramPropertyDetails(property)}\n\n${booking.reply}`,
              requirements: { ...storedRequirements, telegram_search_state: booking.state },
            };
          };
        } else {
          directReply = "I don't have a recent property list to refer to. Search an area or say 'anything' to see available listings first.";
        }
      }

      const extractedFilters = { ...messageIntent.filters };
      let invalidLocation = null;
      if (extractedFilters.location) {
        const matchedLocation = await matchTelegramLocation(extractedFilters.location);
        if (matchedLocation) {
          extractedFilters.location = matchedLocation;
        } else {
          invalidLocation = extractedFilters.location;
        }
      }
      resolvedSearch = resolveTelegramSearchState({
        message: startCommand.isStart ? "/start" : text,
        command: parsedCommand,
        browseAll: messageIntent.browseAll,
        reset: isResetRequest,
        extractedFilters,
        storedState: storedRequirements.telegram_search_state,
      });
      if (isBookingLookupStart && canLinkCustomerAccount) {
        const bookingLookupStart = startTelegramBookingLookup({
          ...resolvedSearch.state,
          bookingLookup: storedTelegramState.bookingLookup,
        });
        resolvedSearch.state = bookingLookupStart.state;
        telegramStartReply = bookingLookupStart.reply;
        telegramCommandInbound.customer = {
          ...telegramCommandInbound.customer,
          name: null,
          phone: null,
          email: null,
        };
      } else if (isBookingLookupStart) {
        resolvedSearch.state.pendingAction = null;
        telegramStartReply = "For privacy, please open the Telegram bot in a private chat to check a booking.";
      } else if (startCommand.isStart) {
        resolvedSearch.state.pendingAction = null;
        resolvedSearch.state.pendingActionRetries = 0;
        resolvedSearch.state.customerName = null;
        resolvedSearch.state.customerPhone = null;
        resolvedSearch.state.leadId = null;
        resolvedSearch.state.verifiedLeadId = null;
        resolvedSearch.state.verifiedUntil = null;
        resolvedSearch.state.verificationMethod = null;
        resolvedSearch.state.verificationOnly = true;
        resolvedSearch.state.verificationCandidateLeadIds = [];
        resolvedSearch.state.verificationCandidates = [];
        resolvedSearch.state.bookingLookup = null;
        resolvedSearch.state.pendingAfterVerification = null;
        resolvedSearch.state.pendingCustomerEmail = null;
        resolvedSearch.state.pendingCustomerFeedbackKey = null;
        resolvedSearch.state.customerVerificationVersion = 3;
        resolvedSearch.state.bookingDraft = null;
        resolvedSearch.state.selectedPropertyId = null;
        resolvedSearch.state.selectedVisitId = null;
      }
      if (isResetRequest) {
        directReply = "Your search filters have been reset. Tell me an area, budget, or property type to start a new search.";
      } else if (propertyReference) {
        // The reference reply is fetched after the inbound message is persisted.
      } else if (invalidLocation) {
        const localities = await getAvailableChennaiLocalities();
        directReply = formatTelegramInvalidLocationReply(invalidLocation, localities);
        resolvedSearch.state = storedRequirements.telegram_search_state || resolvedSearch.state;
      } else if (messageIntent.intent === "greeting" && !parsedCommand) {
        directReply = formatTelegramGreetingReply(storedTelegramState.customerName);
        resolvedSearch.state.pendingAction = storedTelegramState.customerName ? null : "greet_name";
        resolvedSearch.state.pendingActionRetries = 0;
      } else if (isPropertySearch || (isDirectNaturalIntent && messageIntent.intent === "property_search")) {
        const filters = resolvedSearch.filters;
        const browseAll = messageIntent.browseAll
          || (parsedCommand?.name === "/properties" && !parsedCommand.arguments);
        const searchIntent = isPropertySearch ? "property_search" : messageIntent.intent;
        if (parsedCommand?.name === "/budget" && !parsedCommand.arguments) {
          directReply = "Send /budget followed by your maximum budget, for example /budget 80 lakh or /budget 1.5 crore.";
        } else if (!shouldSearchTelegramProperties(searchIntent, filters, browseAll)) {
          directReply = formatTelegramPromptReply("property_search", filters);
        } else {
          telegramReplyFactory = async () => {
            const outsideCity = await getUnsupportedListedCity(filters.location);
            if (outsideCity) {
              const localities = await getAvailableChennaiLocalities();
              return {
                reply: formatTelegramUnsupportedCityReply(outsideCity, localities),
                requirements: storedRequirements,
              };
            }
            const searchResult = await searchTelegramProperties(filters);
            const committedState = {
              ...resolvedSearch.state,
              filters,
              lastGoodFilters: { ...filters },
              lastProperties: searchResult.properties.map((property) => ({
                id: property.id,
                property_code: property.property_code || null,
              })),
              lastQuestion: searchResult.lastQuestion,
              updated_at: new Date().toISOString(),
            };
            return {
              reply: searchResult.reply,
              requirements: {
                ...storedRequirements,
                telegram_search_state: committedState,
              },
              budget: filters.budget ?? null,
            };
          };
        }
      }
    }
    const result = await processInbound({
      channel: "telegram",
      externalId: String(incoming.chat.id),
      externalUpdateId: updateId,
      messageId: callbackQuery ? String(callbackQuery.id) : String(incoming.message_id),
      message: startCommand.isStart ? "/start" : text || `Received ${attachmentEntry.type} attachment`,
      telegramCallbackData: callbackData,
      customer: linkResult?.status === "linked"
        ? { name: null, email: null, phone: null }
        : telegramCommandInbound.customer,
      identityMetadata,
      messageMetadata: attachmentMetadata.length ? { attachments: attachmentMetadata } : undefined,
      telegramStartReply,
      telegramCommandReply: telegramStartReply ? undefined : directReply || commandReply || undefined,
      telegramReplyMarkup: startReplyMarkup,
      telegramReplyFactory,
      allowCommandInHumanMode: false,
      onReplySent: markReplySent,
      budget: telegramReplyFactory
        ? storedRequirements.telegram_search_state?.filters?.budget ?? null
        : resolvedSearch?.filters.budget ?? null,
      requirements: telegramReplyFactory
        ? storedRequirements
        : resolvedSearch
          ? { ...storedRequirements, telegram_search_state: resolvedSearch.state }
          : storedRequirements,
    });
    if (linkResult?.status === "linked") {
      await dispatchPendingTelegramBookingNotifications(linkResult.lead_id);
    }
    try {
      await dispatchTelegramSiteVisitNotificationByChat(String(incoming.chat.id));
    } catch (error) {
      console.error("Pending site-visit Telegram notifications could not be retried.", {
        errorCode: error?.code || error?.name || "TELEGRAM_DELIVERY_FAILED",
      });
    }
    await finishWebhookUpdate("telegram", updateId);
    respondWebhookIfPending(response, 200, { success: true, data: result });
  } catch (error) {
    if (!replySentForUpdate) {
      const aiUnavailable = [
        "AI_AGENT_NOT_CONFIGURED",
        "AI_AGENT_URL_INVALID",
        "AI_AGENT_REQUEST_FAILED",
        "AI_AGENT_UNAVAILABLE",
      ].includes(error?.code);
      const fallbackText = aiUnavailable
        ? "The HAVEN assistant is temporarily unavailable. Please try again shortly."
        : "Sorry, I couldn't process that message. Please try again shortly.";
      const fallbackMessageId = `telegram:fallback:${updateId}`;
      const fallbackRequirements = buildTelegramFallbackRequirements(
        storedRequirementsForFailure,
        telegramStateForFailure,
      );
      const fallbackPayload = {
        schema_version: 1,
        channel: "telegram",
        customer: {
          name: null,
          phone: null,
          email: null,
        },
        identity: { channel: "telegram", external_id: chatId },
        enquiry: { category: "general", summary: fallbackText, requirements: fallbackRequirements },
        messages: [{
          id: fallbackMessageId,
          role: "assistant",
          sender_name: "HAVEN Real Estate",
          content: fallbackText,
          channel: "telegram",
          occurred_at: new Date().toISOString(),
        }],
      };
      try {
        await syncConversation(conversationId, fallbackPayload);
        const fallbackRecord = await pool.query(
          `SELECT id, content FROM chat_messages
           WHERE conversation_id = $1 AND external_id = $2`,
          [conversationId, fallbackMessageId],
        );
        if (!fallbackRecord.rowCount) {
          throw new HttpError(502, "The Telegram fallback reply was not persisted.", "TELEGRAM_FALLBACK_NOT_PERSISTED");
        }
        await sendChannelMessage(conversationId, fallbackRecord.rows[0].id, fallbackRecord.rows[0].content);
        markReplySent();
      } catch (fallbackError) {
        console.error("[TELEGRAM] Persisted fallback reply failed.", {
          ...errorLogDetails(fallbackError),
        });
        try {
          await telegramApiRequest(
            await getTelegramBotToken(),
            "sendMessage",
            { chat_id: chatId, text: fallbackText },
          );
        } catch (sendError) {
          console.error("[TELEGRAM] Direct fallback reply failed.", {
            ...errorLogDetails(sendError),
          });
        }
      }
    }
    try {
      await finishWebhookUpdate("telegram", updateId, error);
    } catch (statusError) {
      console.error("[TELEGRAM] Failed to record background update failure.", {
        ...errorLogDetails(statusError),
      });
    }
    const errorLabel = String(currentTelegramStep || "").startsWith("booking_lookup_")
      ? "[TELEGRAM] Booking lookup verification failed."
      : "[ERROR] Telegram update processing failed.";
    console.error(errorLabel, {
      currentStep: currentTelegramStep,
      ...errorLogDetails(error),
    });
  }
  })();
  return;
}
