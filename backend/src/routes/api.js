import { raw, Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { authenticate, requireAdmin, requireIntegration, requireUser } from "../middleware/auth.js";
import { asyncHandler } from "../middleware/asyncHandler.js";
import { HttpError } from "../errors.js";
import { postSmtpDiagnostic } from "../controllers/smtpDiagnosticController.js";
import {
  confirmPasswordReset,
  currentUser,
  getAuthConfiguration,
  login,
  register,
  requestPasswordResetCode,
  resendVerification,
  verifyEmail,
} from "../controllers/authController.js";
import {
  deleteProperty,
  getIntegrationProperties,
  getIntegrationPropertyRecords,
  getProperties,
  getPropertyById,
  patchProperty,
  postProperty,
} from "../controllers/propertyController.js";
import { getCustomers, getLeads, patchLead, postLead, postLeadTelegramLink } from "../controllers/leadController.js";
import { deleteDeal, getDealActivity, getDeals, patchDeal, postDeal } from "../controllers/dealController.js";
import {
  getReservations,
  patchReservation,
  postReservation,
  postReservationTelegramLink,
  postSiteVisitTelegramLink,
} from "../controllers/reservationController.js";
import {
  getTaskEmployeeSummary,
  getTaskNotes,
  getTasks,
  patchTask,
  postTask,
  postTaskNote,
} from "../controllers/taskController.js";
import { getCalendarEvents, patchCalendarEvent, postCalendarEvent } from "../controllers/calendarController.js";
import {
  getCustomerMessages,
  getPublicAvailability,
  getIntegrationSiteVisits,
  getRequestHumanChatStatus,
  getSiteVisits,
  patchSiteVisit,
  patchIntegrationSiteVisit,
  postEmployeeChatMessage,
  postIntegrationBooking,
  postRequestHumanChat,
  postSiteVisit,
  postSiteVisitEmailRetry,
} from "../controllers/siteVisitController.js";
import {
  addEmployeeMessage,
  getConversationControl,
  listIntegrationConversationMessages,
  requestConversationHandoff,
  syncConversation,
} from "../services/conversationService.js";
import { loginSchema, registerAccountSchema, emailOtpSchema, emailSchema, passwordResetSchema,
  integrationBookingSchema, integrationConversationSchema, integrationConversationHandoffSchema,
  customerAssistanceSchema, notificationAssignmentSchema, leadSchema,
  leadQuerySchema, leadUpdateSchema, dealQuerySchema, dealSchema, dealUpdateSchema, emailHistoryQuerySchema, taskQuerySchema, taskSchema, taskUpdateSchema, taskNoteSchema, calendarEventsQuerySchema, calendarEventSchema, calendarEventUpdateSchema, propertyQuerySchema, propertySchema, propertyUpdateSchema, siteVisitQuerySchema,
  siteVisitSchema, siteVisitUpdateSchema, reservationQuerySchema, reservationSchema,
  reservationUpdateSchema, emailCompositionSchema } from "../validation/schemas.js";
import { pool } from "../db/pool.js";
import {
  getCommunications,
  getCommunicationMessagesRoute,
  getTelegramAttachment,
  getEmployees,
  getNotifications,
  getActivity,
  patchConversationAssignment,
  patchConversationControl,
  patchNotificationRead,
  postNotificationViewed,
  postNotificationAcknowledged,
  postCommunicationReply,
  getEmailHistoryRoute,
  patchEmailMessageRead,
  postEmailComposition,
  postEmailRetry,
  postGmailAuthorizationRoute,
  getGmailInboxStatusRoute,
  postGmailInboxSync,
  getGmailOAuthCallback,
  deleteGmailInboxRoute,
  postTelegramAttachment,
  postEmailWebhook,
  postMarkAllNotificationsRead,
  postNotificationAssignment,
  postCallbackTimeConfirmation,
  postRetryCallbackEmail,
  postNotificationTakeover,
  postTelegramWebhook,
  postConversationTakeover,
  postTelegramTestSession,
  getTelegramTestSessionRoute,
  closeTelegramTestSessionRoute,
} from "../controllers/communicationController.js";
import { getDashboard, getReports } from "../controllers/reportController.js";
import {
  deleteTelegramConfiguration,
  getIntegrationTelegramBotUsername,
  getTelegramConfigurationRoute,
  postTelegramConnect,
  postTelegramTest,
  postTelegramWebhookRegister,
  postTelegramWebhookVerify,
} from "../controllers/telegramController.js";
import {
  deleteTelegramEmployeeLink,
  getTelegramEmployeeLink,
  postTelegramEmployeeLink,
} from "../controllers/telegramEmployeeController.js";

const router = Router();
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
});
const accountCreationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-8",
  legacyHeaders: false,
});
const otpVerificationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
});
const telegramConfigLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-8",
  legacyHeaders: false,
});
const gmailSyncLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
});
const gmailOAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
});
const smtpDiagnosticLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-8",
  legacyHeaders: false,
});
const telegramEmployeeLinkLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-8",
  legacyHeaders: false,
});
const idSchema = z.string().uuid();
const emailMessageIdSchema = z.string().regex(/^\d+$/);
const availabilityQuerySchema = z.object({
  organizationId: z.string().max(100).optional(),
  propertyId: z.string().trim().min(1).max(100),
  propertySource: z.enum(["LOCAL_AI", "CRM"]).default("CRM"),
  startsAt: z.string().datetime({ offset: true }),
});
const employeeMessageSchema = z.object({ content: z.string().trim().min(1).max(4000) }).strict();
const telegramTestSessionSchema = z.object({
  bot_username: z.string().trim().regex(/^@?[A-Za-z0-9_]{5,32}$/),
}).strict();
const customerQuerySchema = z.object({
  after_id: z.string().regex(/^\d+$/).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(100),
});
const communicationsQuerySchema = z.object({
  channel: z.enum(["live_chat", "email", "telegram"]).optional(),
  q: z.string().trim().max(200).optional(),
  status: z.enum(["open", "pending", "closed"]).optional(),
  assigned_to: z.string().uuid().optional(),
}).strict();
const communicationIdSchema = z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9._:-]+$/);
const communicationMessagesQuerySchema = z.object({
  after_id: z.string().regex(/^\d+$/).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
}).strict();
const gmailOAuthCallbackSchema = z.object({
  state: z.string().trim().min(20).max(200),
  code: z.string().trim().min(1).max(4096).optional(),
  error: z.string().trim().max(100).optional(),
}).passthrough();
const assignmentSchema = z.object({ assigned_to: z.string().uuid().nullable().optional() }).strict();
const integrationSiteVisitUpdateSchema = z.union([
  z.object({ status: z.literal("Cancelled") }).strict(),
  z.object({
    status: z.literal("Rescheduled"),
    starts_at: z.string().datetime({ offset: true }),
    timezone: z.string().trim().min(1).max(64),
  }).strict(),
]);
const takeoverSchema = z.object({ assigned_to: z.string().uuid().nullable().optional() }).strict();
const webhookEmailSchema = z.object({
  external_update_id: z.string().trim().min(1).max(200),
  message_id: z.string().trim().min(1).max(200),
  from_email: z.string().trim().email().max(254),
  from_name: z.string().trim().max(160).optional(),
  subject: z.string().trim().max(500).optional(),
  text: z.string().trim().min(1).max(4000),
}).strict();
const telegramWebhookSchema = z.object({
  update_id: z.union([z.string().min(1), z.number().int().nonnegative()]),
  message: z.object({
    message_id: z.union([z.string().min(1), z.number().int().nonnegative()]),
    chat: z.object({ id: z.union([z.string().min(1), z.number()]) }).passthrough(),
    from: z.object({
      first_name: z.string().optional(),
      last_name: z.string().optional(),
    }).passthrough().optional(),
    text: z.string().max(4000).optional(),
    caption: z.string().max(4000).optional(),
  }).passthrough().optional(),
  callback_query: z.object({
    id: z.string().trim().min(1).max(200),
    from: z.object({
      first_name: z.string().optional(),
      last_name: z.string().optional(),
    }).passthrough(),
    message: z.object({
      message_id: z.union([z.string().min(1), z.number().int().nonnegative()]),
      chat: z.object({ id: z.union([z.string().min(1), z.number()]) }).passthrough(),
    }).passthrough().optional(),
    data: z.string().max(64).optional(),
  }).passthrough().optional(),
}).passthrough();

function parseBody(schema) {
  return (request, _response, next) => {
    try {
      request.body = schema.parse(request.body);
      next();
    } catch (error) {
      next(error);
    }
  };
}
function parseQuery(schema) {
  return (request, _response, next) => {
    try {
      schema.parse(request.query);
      next();
    } catch (error) {
      next(error);
    }
  };
}
function validateId(request, _response, next) {
  const parsed = idSchema.safeParse(request.params.id);
  if (!parsed.success) return next(new HttpError(400, "A valid record ID is required.", "INVALID_ID"));
  return next();
}
function validateConversationId(request, _response, next) {
  const parsed = communicationIdSchema.safeParse(request.params.id);
  if (!parsed.success) return next(new HttpError(400, "A valid conversation ID is required.", "INVALID_ID"));
  return next();
}
function validateEmailMessageId(request, _response, next) {
  const parsed = emailMessageIdSchema.safeParse(request.params.messageId);
  if (!parsed.success) return next(new HttpError(400, "A valid email message ID is required.", "INVALID_ID"));
  return next();
}
function validateSiteVisitId(request, _response, next) {
  const parsed = idSchema.safeParse(request.params.visitId);
  if (!parsed.success) return next(new HttpError(400, "A valid site visit ID is required.", "INVALID_ID"));
  return next();
}
function validateNotificationId(request, _response, next) {
  if (!/^\d+$/.test(request.params.id)) {
    return next(new HttpError(400, "A valid notification ID is required.", "INVALID_ID"));
  }
  return next();
}

router.get("/health", asyncHandler(async (_request, response) => {
  await pool.query("SELECT 1");
  response.json({ success: true, data: { status: "ok" } });
}));

router.get("/auth/configuration", getAuthConfiguration);
router.post("/auth/login", loginLimiter, parseBody(loginSchema), asyncHandler(login));
router.post("/auth/register", accountCreationLimiter, parseBody(registerAccountSchema), asyncHandler(register));
router.post("/auth/email-verification/resend", accountCreationLimiter, parseBody(emailSchema), asyncHandler(resendVerification));
router.post("/auth/email-verification/verify", otpVerificationLimiter, parseBody(emailOtpSchema), asyncHandler(verifyEmail));
router.post("/auth/password-reset/request", accountCreationLimiter, parseBody(emailSchema), asyncHandler(requestPasswordResetCode));
router.post("/auth/password-reset/confirm", otpVerificationLimiter, parseBody(passwordResetSchema), asyncHandler(confirmPasswordReset));
router.get("/auth/me", authenticate, requireUser, currentUser);
router.get("/telegram/employee-link", authenticate, requireUser, asyncHandler(getTelegramEmployeeLink));
router.post("/telegram/employee-link", authenticate, requireUser, telegramEmployeeLinkLimiter,
  asyncHandler(postTelegramEmployeeLink));
router.delete("/telegram/employee-link", authenticate, requireUser, asyncHandler(deleteTelegramEmployeeLink));

router.get("/conversations", authenticate, requireUser, parseQuery(communicationsQuerySchema), asyncHandler(getCommunications));
router.get("/communications/emails", authenticate, requireUser,
  parseQuery(emailHistoryQuerySchema), asyncHandler(getEmailHistoryRoute));
router.patch("/communications/:conversationId/emails/:messageId/read", authenticate, requireUser,
  validateConversationId, validateEmailMessageId, asyncHandler(patchEmailMessageRead));
router.get("/integrations/gmail/oauth/callback", gmailOAuthLimiter,
  parseQuery(gmailOAuthCallbackSchema), asyncHandler(getGmailOAuthCallback));
router.get("/integrations/gmail", authenticate, requireUser, asyncHandler(getGmailInboxStatusRoute));
router.post("/integrations/gmail/oauth/authorize", authenticate, requireAdmin, gmailOAuthLimiter,
  asyncHandler(postGmailAuthorizationRoute));
router.post("/integrations/gmail/sync", authenticate, requireAdmin, gmailSyncLimiter,
  asyncHandler(postGmailInboxSync));
router.delete("/integrations/gmail", authenticate, requireAdmin, gmailOAuthLimiter,
  asyncHandler(deleteGmailInboxRoute));
router.post("/communications/emails/:messageId/retry", authenticate, requireUser,
  validateEmailMessageId, asyncHandler(postEmailRetry));
router.get("/conversations/:id/messages", authenticate, requireUser, validateConversationId,
  parseQuery(communicationMessagesQuerySchema),
  asyncHandler(getCommunicationMessagesRoute));
router.post("/conversations/:id/messages", authenticate, requireUser, validateConversationId,
  parseBody(employeeMessageSchema), asyncHandler(postCommunicationReply));
router.post("/communications/email", authenticate, requireUser,
  parseBody(emailCompositionSchema), asyncHandler(postEmailComposition));
router.post("/conversations/:id/attachments", authenticate, requireUser, validateConversationId,
  raw({ type: () => true, limit: "20mb" }), asyncHandler(postTelegramAttachment));
router.get("/conversations/:id/messages/:messageId/attachments/:index", authenticate, requireUser,
  validateConversationId, asyncHandler(getTelegramAttachment));
router.post("/conversations/:id/takeover", authenticate, requireUser, validateConversationId,
  parseBody(takeoverSchema), asyncHandler(postConversationTakeover));
router.patch("/conversations/:id/control", authenticate, requireUser, validateConversationId,
  parseBody(z.object({
    mode: z.enum(["ai", "human"]),
    assigned_to: z.string().uuid().nullable().optional(),
  }).strict()), asyncHandler(patchConversationControl));
router.patch("/conversations/:id/assignment", authenticate, requireUser, validateConversationId,
  parseBody(assignmentSchema), asyncHandler(patchConversationAssignment));
router.get("/users", authenticate, requireUser, asyncHandler(getEmployees));
router.get("/employees", authenticate, requireUser, asyncHandler(getEmployees));
router.get("/notifications", authenticate, requireUser, asyncHandler(getNotifications));
router.get("/activity", authenticate, requireUser, asyncHandler(getActivity));
router.get("/dashboard/overview", authenticate, requireUser, asyncHandler(getDashboard));
router.get("/reports/summary", authenticate, requireUser, asyncHandler(getReports));
router.post("/notifications/read-all", authenticate, requireUser, asyncHandler(postMarkAllNotificationsRead));
router.post("/notifications/:id/takeover", authenticate, requireUser, validateNotificationId,
  asyncHandler(postNotificationTakeover));
router.post("/notifications/:id/assign", authenticate, requireUser, validateNotificationId,
  parseBody(notificationAssignmentSchema), asyncHandler(postNotificationAssignment));
router.post("/notifications/:id/confirm-callback-time", authenticate, requireUser, validateNotificationId,
  asyncHandler(postCallbackTimeConfirmation));
router.post("/notifications/:id/retry-customer-email", authenticate, requireUser, validateNotificationId,
  asyncHandler(postRetryCallbackEmail));
router.post("/notifications/:id/retry-email/:recipientType", authenticate, requireUser, validateNotificationId,
  asyncHandler(postRetryCallbackEmail));
router.post("/notifications/:id/viewed", authenticate, requireUser, validateNotificationId,
  asyncHandler(postNotificationViewed));
router.post("/notifications/:id/acknowledge", authenticate, requireUser, validateNotificationId,
  asyncHandler(postNotificationAcknowledged));
router.post("/notifications/:id/read", authenticate, requireUser, validateNotificationId,
  asyncHandler(patchNotificationRead));
router.post("/webhooks/email", parseBody(webhookEmailSchema), asyncHandler(postEmailWebhook));
router.post("/webhooks/telegram", parseBody(telegramWebhookSchema), asyncHandler(postTelegramWebhook));
router.get("/integrations/telegram", authenticate, requireAdmin, asyncHandler(getTelegramConfigurationRoute));
router.post("/integrations/telegram/connect", authenticate, requireAdmin, telegramConfigLimiter,
  asyncHandler(postTelegramConnect));
router.post("/integrations/telegram/test", authenticate, requireAdmin, telegramConfigLimiter,
  asyncHandler(postTelegramTest));
router.post("/integrations/telegram/test-sessions", authenticate, requireAdmin, telegramConfigLimiter,
  parseBody(telegramTestSessionSchema), asyncHandler(postTelegramTestSession));
router.get("/integrations/telegram/test-sessions/:id", authenticate, requireAdmin, validateId,
  asyncHandler(getTelegramTestSessionRoute));
router.patch("/integrations/telegram/test-sessions/:id/close", authenticate, requireAdmin, validateId,
  asyncHandler(closeTelegramTestSessionRoute));
router.post("/integrations/telegram/webhook/register", authenticate, requireAdmin, telegramConfigLimiter,
  asyncHandler(postTelegramWebhookRegister));
router.post("/integrations/telegram/webhook/verify", authenticate, requireAdmin, telegramConfigLimiter,
  asyncHandler(postTelegramWebhookVerify));
router.delete("/integrations/telegram", authenticate, requireAdmin, telegramConfigLimiter,
  asyncHandler(deleteTelegramConfiguration));
router.post("/admin/diagnostics/smtp", authenticate, requireAdmin, smtpDiagnosticLimiter,
  asyncHandler(postSmtpDiagnostic));

router.get("/communications", authenticate, requireUser, parseQuery(communicationsQuerySchema), asyncHandler(getCommunications));
router.get("/communications/:id/messages", authenticate, requireUser, validateConversationId,
  parseQuery(communicationMessagesQuerySchema),
  asyncHandler(getCommunicationMessagesRoute));
router.post("/communications/:id/messages", authenticate, requireUser, validateConversationId,
  parseBody(employeeMessageSchema), asyncHandler(postCommunicationReply));
router.post("/communications/:id/attachments", authenticate, requireUser, validateConversationId,
  raw({ type: () => true, limit: "20mb" }), asyncHandler(postTelegramAttachment));
router.get("/communications/:id/messages/:messageId/attachments/:index", authenticate, requireUser,
  validateConversationId, asyncHandler(getTelegramAttachment));
router.post("/communications/:id/takeover", authenticate, requireUser, validateConversationId,
  parseBody(takeoverSchema), asyncHandler(postConversationTakeover));
router.patch("/communications/:id/control", authenticate, requireUser, validateConversationId,
  parseBody(z.object({
    mode: z.enum(["ai", "human"]),
    assigned_to: z.string().uuid().nullable().optional(),
  }).strict()), asyncHandler(patchConversationControl));
router.patch("/communications/:id/assignment", authenticate, requireUser, validateConversationId,
  parseBody(assignmentSchema), asyncHandler(patchConversationAssignment));

router.get("/properties", authenticate, requireUser, parseQuery(propertyQuerySchema), asyncHandler(getProperties));
router.post("/properties", authenticate, requireAdmin, parseBody(propertySchema), asyncHandler(postProperty));
router.get("/properties/:id", authenticate, requireUser, validateId, asyncHandler(getPropertyById));
router.patch("/properties/:id", authenticate, requireAdmin, validateId, parseBody(propertyUpdateSchema), asyncHandler(patchProperty));
router.delete("/properties/:id", authenticate, requireAdmin, validateId, asyncHandler(deleteProperty));

router.get("/leads", authenticate, requireUser, parseQuery(leadQuerySchema), asyncHandler(getLeads));
router.post("/leads", authenticate, requireUser, parseBody(leadSchema), asyncHandler(postLead));
router.patch("/leads/:id", authenticate, requireUser, validateId,
  parseBody(leadUpdateSchema), asyncHandler(patchLead));
router.post("/leads/:id/telegram-link", authenticate, requireUser, validateId,
  asyncHandler(postLeadTelegramLink));

router.get("/customers", authenticate, requireUser, asyncHandler(getCustomers));

router.get("/deals", authenticate, requireUser, parseQuery(dealQuerySchema), asyncHandler(getDeals));
router.post("/deals", authenticate, requireUser, parseBody(dealSchema), asyncHandler(postDeal));
router.patch("/deals/:id", authenticate, requireUser, validateId,
  parseBody(dealUpdateSchema), asyncHandler(patchDeal));
router.get("/deals/:id/activity", authenticate, requireUser, validateId, asyncHandler(getDealActivity));
router.delete("/deals/:id", authenticate, requireAdmin, validateId, asyncHandler(deleteDeal));

router.get("/reservations", authenticate, requireUser, parseQuery(reservationQuerySchema), asyncHandler(getReservations));
router.post("/reservations", authenticate, requireUser, parseBody(reservationSchema), asyncHandler(postReservation));
router.patch("/reservations/:id", authenticate, requireUser, validateId,
  parseBody(reservationUpdateSchema), asyncHandler(patchReservation));
router.post("/reservations/:id/telegram-link", authenticate, requireUser, validateId,
  asyncHandler(postReservationTelegramLink));
router.post("/site-visits/:id/telegram-link", authenticate, requireUser, validateId,
  asyncHandler(postSiteVisitTelegramLink));

router.get("/tasks/employee-summary", authenticate, requireUser, asyncHandler(getTaskEmployeeSummary));
router.get("/tasks", authenticate, requireUser, parseQuery(taskQuerySchema), asyncHandler(getTasks));
router.post("/tasks", authenticate, requireUser, parseBody(taskSchema), asyncHandler(postTask));
router.get("/tasks/:id/notes", authenticate, requireUser, validateId, asyncHandler(getTaskNotes));
router.post("/tasks/:id/notes", authenticate, requireUser, validateId,
  parseBody(taskNoteSchema), asyncHandler(postTaskNote));
router.patch("/tasks/:id", authenticate, requireUser, validateId,
  parseBody(taskUpdateSchema), asyncHandler(patchTask));

router.get("/calendar/events", authenticate, requireUser, parseQuery(calendarEventsQuerySchema), asyncHandler(getCalendarEvents));
router.post("/calendar/events", authenticate, requireUser, parseBody(calendarEventSchema), asyncHandler(postCalendarEvent));
router.patch("/calendar/events/:id", authenticate, requireUser, validateId,
  parseBody(calendarEventUpdateSchema), asyncHandler(patchCalendarEvent));

router.get("/site-visits", authenticate, requireUser, parseQuery(siteVisitQuerySchema), asyncHandler(getSiteVisits));
router.post("/site-visits", authenticate, requireUser, parseBody(siteVisitSchema), asyncHandler(postSiteVisit));
router.patch("/site-visits/:id", authenticate, requireUser, validateId, parseBody(siteVisitUpdateSchema), asyncHandler(patchSiteVisit));
router.post("/site-visits/:id/email/resend", authenticate, requireUser, validateId, asyncHandler(postSiteVisitEmailRetry));
router.post("/site-visits/:id/messages", authenticate, requireUser, validateId, parseBody(employeeMessageSchema), asyncHandler(postEmployeeChatMessage));

router.get("/integrations/real-estate/properties", authenticate, requireIntegration,
  parseQuery(propertyQuerySchema), asyncHandler(getIntegrationProperties));
router.get("/integrations/real-estate/properties/all", authenticate, requireIntegration,
  parseQuery(propertyQuerySchema), asyncHandler(getIntegrationPropertyRecords));
router.get("/integrations/real-estate/telegram-bot", authenticate, requireIntegration,
  asyncHandler(getIntegrationTelegramBotUsername));
router.put("/integrations/real-estate/conversations/:id", authenticate, requireIntegration,
  parseBody(integrationConversationSchema), asyncHandler(async (request, response) => {
    const data = await syncConversation(request.params.id, request.body);
    response.json({ success: true, data });
  }));
router.get("/integrations/real-estate/conversations/:id/messages", authenticate, requireIntegration,
  validateConversationId, parseQuery(communicationMessagesQuerySchema), asyncHandler(async (request, response) => {
    const data = await listIntegrationConversationMessages(
      request.params.id,
      request.query.after_id || null,
      request.query.limit,
    );
    if (!data) throw new HttpError(404, "Conversation not found.", "CONVERSATION_NOT_FOUND");
    response.json({ success: true, data });
  }));
router.get("/integrations/real-estate/conversations/:id/control", authenticate, requireIntegration,
  asyncHandler(async (request, response) => {
    const data = await getConversationControl(request.params.id);
    response.json({ success: true, data });
  }));
router.get("/integrations/real-estate/conversations/:id/site-visits", authenticate, requireIntegration,
  validateConversationId, asyncHandler(getIntegrationSiteVisits));
router.patch("/integrations/real-estate/conversations/:id/site-visits/:visitId", authenticate,
  requireIntegration, validateConversationId, validateSiteVisitId,
  parseBody(integrationSiteVisitUpdateSchema), asyncHandler(patchIntegrationSiteVisit));
router.post("/integrations/real-estate/conversations/:id/site-visit-bookings", authenticate,
  requireIntegration, parseBody(integrationBookingSchema), asyncHandler(postIntegrationBooking));
router.post("/integrations/real-estate/conversations/:id/handoff", authenticate, requireIntegration,
  parseBody(integrationConversationHandoffSchema),
  asyncHandler(async (request, response) => {
    const result = await requestConversationHandoff(request.params.id, request.body.question || null);
    if (!result) throw new HttpError(404, "Conversation not found.", "CONVERSATION_NOT_FOUND");
    response.json({ success: true, data: { control: result } });
  }));
router.post("/integrations/real-estate/site-visit-bookings/:id/messages", authenticate, requireIntegration,
  validateId, parseBody(employeeMessageSchema), asyncHandler(async (request, response) => {
    const message = await addEmployeeMessage(request.params.id, { display_name: "Property Team" }, request.body.content);
    if (!message) throw new HttpError(409, "This booking is not waiting for a team response.", "CHAT_NOT_WAITING");
    response.status(201).json({ success: true, data: message });
  }));

router.get("/public/site-visit-bookings/availability", parseQuery(availabilityQuerySchema), asyncHandler(getPublicAvailability));
router.post("/public/site-visit-bookings/status/:reference/request-human-chat",
  parseBody(customerAssistanceSchema), asyncHandler(postRequestHumanChat));
router.get("/public/site-visit-bookings/status/:reference",
  asyncHandler(getRequestHumanChatStatus));
router.get("/customer-chat/messages", parseQuery(customerQuerySchema), asyncHandler(getCustomerMessages));

export default router;
