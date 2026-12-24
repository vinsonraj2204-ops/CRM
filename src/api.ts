export type CrmUser = {
  id: string;
  email: string;
  display_name: string;
  phone?: string | null;
  role: "admin" | "employee";
  profile_image_url: string | null;
};

export type AuthConfiguration = {
  email_verification_configured: boolean;
  providers: { google: boolean; microsoft: boolean };
};

export type TelegramEmployeeLinkStatus = {
  linked: boolean;
  linked_at: string | null;
};

export type TelegramEmployeeLinkCode = {
  verification_code: string;
  expires_at: string;
  expires_in_minutes: number;
};

export type CrmProperty = {
  id: string;
  property_id: string;
  property_code: string | null;
  is_demo: boolean;
  demo_source: string | null;
  name: string;
  property_type: string;
  transaction_type: "sale" | "rent";
  location: string;
  city: string;
  full_address: string;
  price: number;
  bhk: number | null;
  bedrooms: number | null;
  bathrooms: number | null;
  square_feet: number | null;
  description: string;
  amenities: string[];
  images: string[];
  furnishing: string;
  availability: string;
  created_at?: string;
  updated_at?: string;
};

export type CrmLead = {
  id: string;
  customer_id?: string | null;
  customer_name: string;
  phone: string;
  email: string | null;
  property_id: string | null;
  property_name: string | null;
  property_location: string | null;
  property_city?: string | null;
  property_type: string | null;
  property_price?: number | null;
  assigned_to?: string | null;
  assigned_at?: string | null;
  assignment_status?: "assigned" | "unassigned";
  assigned_to_name?: string | null;
  site_visit_id?: string | null;
  site_visit_reference?: string | null;
  site_visit_status?: string | null;
  site_visit_starts_at?: string | null;
  property_reservation_id?: string | null;
  property_reservation_reference?: string | null;
  property_reservation_status?: string | null;
  reservation_date?: string | null;
  reserved_property_name?: string | null;
  booked_deal_id?: string | null;
  booked_deal_status?: string | null;
  booked_deal_property_name?: string | null;
  source: string;
  status: string;
  budget: number | null;
  requirements?: Record<string, unknown>;
  notes: string;
  created_at: string;
  updated_at?: string;
};

export type CrmLeadUpdate = Partial<Pick<
  CrmLead,
  "customer_name" | "phone" | "email" | "property_id" | "source" | "status" | "budget" | "requirements" | "notes"
>>;

export type DealStage = "New" | "Qualified" | "Site Visit" | "Proposal" | "Negotiation" | "Booked" | "Won" | "Closed Won" | "Lost";

export type CrmDeal = {
  id: string;
  title: string;
  lead_id: string | null;
  property_id: string | null;
  amount: number;
  stage: DealStage;
  expected_close_date: string | null;
  notes: string;
  created_by: string | null;
  assigned_to: string | null;
  assigned_to_name: string | null;
  site_visit_id: string | null;
  reservation_id: string | null;
  follow_up_at: string | null;
  internal_notes: string;
  created_at: string;
  updated_at: string;
  lead_name: string;
  lead_phone: string;
  lead_status: string | null;
  lead_email: string | null;
  customer_budget: number | null;
  property_name: string;
  property_city: string;
  property_location: string | null;
  property_type: string | null;
  bhk: number | null;
  square_feet: number | null;
  property_image: string | null;
  property_price: number | null;
  site_visit_at: string | null;
  site_visit_status: string | null;
  booking_date: string | null;
  booking_status: string | null;
  created_by_name: string | null;
};

export type DealSummary = {
  negotiation_count: number;
  booked_count: number;
  closed_won_count: number;
  lost_count: number;
  open_count: number;
  pipeline_value: number;
  closed_won_value: number;
  average_amount: number;
  expected_revenue: number;
  stage_counts: Record<string, number>;
  stage_values: Record<string, number>;
};

export type CrmDealInput = {
  lead_id?: string;
  property_id?: string;
  customer_name?: string;
  customer_phone?: string;
  customer_email?: string | null;
  property_name?: string;
  property_location?: string;
  property_city?: string;
  property_price?: number | null;
  amount: number;
  assigned_to?: string | null;
  stage?: DealStage;
  expected_close_date?: string | null;
  notes?: string;
};

export type CrmDealUpdate = Partial<Pick<
  CrmDealInput,
  "amount" | "stage" | "expected_close_date" | "notes" | "assigned_to" |
  "customer_name" | "customer_phone" | "customer_email" | "property_name" |
  "property_location" | "property_city" | "property_price"
>>;

export type DealFilters = {
  q?: string;
  stage?: DealStage;
  assigned_to?: string;
  expected_from?: string;
  expected_to?: string;
  sort_by?: "created_at" | "amount";
  sort_order?: "asc" | "desc";
  page?: number;
  limit?: number;
};

export type TaskStatus = "To do" | "Accepted" | "In progress" | "Completed";
export type TaskPriority = "Low" | "Medium" | "High";

export type CrmTask = {
  id: string;
  title: string;
  description: string;
  assigned_to: string | null;
  due_date: string | null;
  priority: TaskPriority;
  status: TaskStatus;
  lead_id: string | null;
  property_id: string | null;
  created_by: string | null;
  assigned_by: string | null;
  completed_at: string | null;
  is_overdue: boolean;
  created_at: string;
  updated_at: string;
  assigned_to_name: string | null;
  assigned_by_name: string | null;
  created_by_name: string | null;
  customer_id: string | null;
  customer_name: string | null;
  lead_name: string | null;
  property_name: string | null;
};

export type TaskSummary = {
  open_count: number;
  todo_count: number;
  accepted_count: number;
  in_progress_count: number;
  completed_count: number;
  due_this_week_count: number;
  overdue_count: number;
};

export type TaskEmployeeSummary = {
  employee_id: string;
  employee_name: string;
  assigned_count: number;
  pending_count: number;
  accepted_count: number;
  in_progress_count: number;
  completed_count: number;
  overdue_count: number;
  latest_task_activity: string | null;
};

export type CrmTaskNote = {
  id: string;
  task_id: string;
  author_id: string | null;
  author_name: string;
  content: string;
  created_at: string;
};

export type CrmEmailHistoryItem = {
  id: string;
  conversation_id: string;
  direction: "sent" | "received";
  role: "employee" | "customer";
  sender_id: string | null;
  sender_name: string | null;
  correspondent_email: string | null;
  correspondent_name: string | null;
  recipient_email: string | null;
  subject: string;
  content: string;
  preview: string;
  lead_id: string | null;
  customer_name: string | null;
  employee_name: string | null;
  status: string;
  delivery_status: string;
  occurred_at: string;
  is_unread: boolean;
  attachments: {
    type: string;
    gmail_message_id?: string;
    gmail_attachment_id?: string;
    file_id?: string | null;
    file_name: string | null;
    mime_type: string | null;
    file_size: number | null;
  }[] | null;
};

export type GmailInboxStatus = {
  connection_status: "connected" | "disconnected" | "error";
  connected: boolean;
  oauth_configured: boolean;
  mailbox: string | null;
  missing_settings: string[];
  schema_ready: boolean;
  migration_032_applied: boolean;
  migration_033_applied: boolean;
  sync_available: boolean;
  last_synced_at: string | null;
  last_error_code: string | null;
  mode: "read-only";
};

export type CrmTaskInput = {
  title: string;
  description?: string;
  assigned_to?: string | null;
  due_date?: string | null;
  priority?: TaskPriority;
  status?: TaskStatus;
  lead_id?: string | null;
  property_id?: string | null;
};

export type CrmTaskUpdate = Partial<CrmTaskInput>;

export type CalendarSource = "calendar_event" | "site_visit" | "reservation";
export type CalendarEventType = "Meeting" | "Follow-up" | "Other" | "Site Visit" | "Reservation";

export type CalendarItem = {
  id: string;
  source_type: CalendarSource;
  title: string;
  description: string;
  event_type: CalendarEventType | "Site Visit";
  starts_at: string;
  ends_at: string;
  timezone: string;
  assigned_to: string | null;
  assigned_to_name: string | null;
  lead_id: string | null;
  lead_name: string | null;
  property_id: string | null;
  property_name: string | null;
  property_location: string | null;
  status?: string;
};

export type CalendarEventInput = {
  title: string;
  description?: string;
  event_type?: Exclude<CalendarEventType, "Site Visit" | "Reservation">;
  starts_at: string;
  ends_at: string;
  timezone?: "Asia/Kolkata";
  assigned_to?: string | null;
  lead_id?: string | null;
  property_id?: string | null;
};

export type CalendarEventUpdate = Partial<CalendarEventInput>;

export type CrmSiteVisit = {
  id: string;
  reference: string;
  lead_id: string;
  property_id: string | null;
  property_source: "LOCAL_AI" | "CRM";
  source_property_id: string;
  property_snapshot: Record<string, unknown> | null;
  availability_status: "Verified Available" | "Not Yet Verified";
  starts_at: string;
  timezone: string;
  customer_location: string;
  source: string;
  status: "Pending Assignment" | "Pending Confirmation" | "Assigned" | "Confirmed" | "Completed" | "Cancelled" | "Rescheduled";
  notes: string;
  customer_name: string;
  phone: string;
  email: string | null;
  email_status: "Not submitted" | "Submitting" | "Submitted" | "Failed" | "Not configured";
  email_submitted_at: string | null;
  property_name: string;
  location: string;
  city: string;
  property_image: string | null;
  property_type?: string | null;
  property_price?: number | string | null;
  assigned_to: string | null;
  assigned_to_name: string | null;
  history: SiteVisitHistory[];
  created_at: string;
  updated_at: string;
};

export type ReservationStatus = "Pending" | "Reserved" | "Payment Pending" | "Confirmed" | "Expired" | "Cancelled";
export type ReservationPaymentStatus = "Pending" | "Partially paid" | "Paid" | "Refunded";

export type CrmReservation = {
  id: string;
  lead_id: string;
  property_id: string;
  deal_id: string | null;
  customer_name: string;
  customer_phone: string;
  customer_email: string | null;
  reservation_date: string;
  amount: number;
  payment_status: ReservationPaymentStatus;
  expires_on: string;
  assigned_to: string | null;
  status: ReservationStatus;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  lead_status: string;
  property_name: string;
  property_location: string;
  property_city: string;
  property_image: string | null;
  deal_amount: number | null;
  assigned_to_name: string | null;
  telegram_notification_status: "pending" | "sending" | "sent" | "failed" | "not_linked" | "cancelled" | null;
  telegram_notification_error_code: string | null;
  history: ReservationHistory[];
};

export type ReservationHistory = {
  id: string;
  event_type: "created" | "updated" | "status_changed" | "payment_changed" | "expired";
  details: Record<string, unknown>;
  changed_by_name: string | null;
  created_at: string;
};

export type ReservationInput = {
  lead_id: string;
  property_id: string;
  deal_id?: string | null;
  assigned_to?: string | null;
  reservation_date?: string;
  expires_on?: string;
  amount: number;
  payment_status?: ReservationPaymentStatus;
  status?: Exclude<ReservationStatus, "Expired" | "Cancelled">;
};

export type ReservationUpdate = Omit<Partial<ReservationInput>, "status"> & {
  status?: ReservationStatus;
};

export type ReservationSummary = {
  active_count: number;
  confirmed_count: number;
  confirmed_amount: number;
};

export type SiteVisitHistory = {
  id: string;
  event_type: "created" | "status_changed" | "rescheduled" | "reassigned" | "updated";
  details: Record<string, unknown>;
  changed_by_name: string | null;
  created_at: string;
};

export type ConversationChannel = "live_chat" | "email" | "telegram";

export type CrmConversation = {
  id: string;
  channel: ConversationChannel;
  lead_id: string | null;
  customer_id: string | null;
  customer_name: string;
  email: string | null;
  phone: string | null;
  telegram_chat_id: string | null;
  channel_username: string | null;
  property_name: string | null;
  requirements: string | null;
  status: string;
  control_mode: "ai" | "human";
  waiting_for_employee: boolean;
  assigned_to: string | null;
  assigned_to_name: string | null;
  unread_count: number;
  last_message: string | null;
  last_activity: string;
};

export type CrmConversationMessage = {
  id: string;
  role: string;
  sender_id?: string | null;
  sender_name: string | null;
  sender_profile_image_url?: string | null;
  content: string;
  occurred_at: string;
  delivery_status: string | null;
  metadata?: {
    email?: {
      recipient?: string | null;
      from_email?: string | null;
      subject?: string | null;
      unread?: boolean;
    };
    attachments?: {
      type: string;
      file_id?: string | null;
      file_name: string | null;
      mime_type: string | null;
      file_size: number | null;
    }[];
  };
};

export type CrmConversationControlEvent = {
  id: string;
  event_type: "customer_requested_handoff" | "employee_takeover" | "returned_to_ai" | "reassigned";
  actor_name: string;
  previous_mode: "ai" | "human" | null;
  new_mode: "ai" | "human";
  previous_assigned_to: string | null;
  previous_assignee_name: string | null;
  assigned_to: string | null;
  assignee_name: string | null;
  created_at: string;
};

export type TelegramConfigurationStatus = {
  configured: boolean;
  status: "connecting" | "connected" | "error" | "environment" | "disconnected";
  source: "crm" | "environment" | "disconnected";
  bot_id: string | null;
  bot_username: string | null;
  bot_name: string | null;
  masked_token: string | null;
  webhook_ready: boolean;
  can_connect: boolean;
  last_verified_at: string | null;
  last_incoming_message_at: string | null;
  last_error_code: string | null;
};

export type TelegramWebhookStatus = {
  registered: boolean;
  url: string;
  pending_update_count: number;
  last_error: string | null;
};

export type TelegramTestSession = {
  id: string;
  bot_username: string;
  status: "pending" | "active" | "expired" | "closed";
  enrollment_expires_at: string;
  expires_at: string | null;
  last_activity_at: string | null;
  created_at: string;
  updated_at: string;
  updates: Array<{
    id: number;
    external_update_id: string;
    incoming_text: string;
    response_text: string | null;
    status: "processing" | "completed" | "failed";
    error_code: string | null;
    created_at: string;
  }>;
};

export type TelegramTestSessionEnrollment = {
  id: string;
  status: "pending";
  enrollment_expires_at: string;
  enrollment_link: string;
};

export type CrmEmployee = {
  id: string;
  display_name: string;
  email: string;
  profile_image_url: string | null;
};

export type CrmActivity = {
  id: string;
  employee_id: string | null;
  employee_name: string;
  action: string;
  module: string;
  record_id: string;
  customer_name: string | null;
  property_name: string | null;
  previous_status: string | null;
  new_status: string | null;
  created_at: string;
};

export type ReportSummary = {
  period: { from: string; to: string; days: number };
  totals: { leads: number; customers: number; properties: number; demo_properties: number; deals: number; site_visits: number; reservations: number; tasks: number };
  deals: { closed_won: number; revenue: number; conversion: number };
  site_visits: { pending: number; assigned: number; confirmed: number; completed: number; cancelled: number };
  reservations: { pending: number; confirmed: number; cancelled: number };
  tasks: { completed: number; pending: number };
  employee_performance: Array<{
    employee_id: string;
    employee_name: string;
    bookings: number;
    reservations: number;
    completed_tasks: number;
    revenue: number;
  }>;
  monthly: {
    leads: Array<{ month: string; count: number }>;
    bookings: Array<{ month: string; count: number }>;
    revenue: Array<{ month: string; revenue: number }>;
  };
  distributions: {
    lead_statuses: Array<{ status: string; count: number }>;
    lead_sources: Array<{ source: string; count: number }>;
    property_statuses: Array<{ status: string; count: number }>;
    property_types: Array<{ type: string; count: number }>;
    deal_stages: Array<{ stage: string; count: number }>;
    reservation_statuses: Array<{ status: string; count: number }>;
  };
};

export type CrmNotification = {
  id: string;
  kind: "new_lead" | "new_conversation" | "site_visit" | "customer_message" | "property_reservation" | "customer_assistance" | "callback_request";
  channel: ConversationChannel | null;
  title: string;
  body: string;
  lead_id: string | null;
  conversation_id: string | null;
  site_visit_id: string | null;
  callback_request_id?: string | null;
  customer_identity_conflict?: boolean;
  employee_email_status?: "pending" | "sending" | "submitted" | "failed" | null;
  customer_email_status?: "pending" | "sending" | "submitted" | "failed" | null;
  customer_confirmation_email_status?: "pending" | "sending" | "submitted" | "failed" | null;
  callback_confirmed_at?: string | null;
  requested_callback_date?: string | null;
  requested_callback_time?: string | null;
  requested_callback_timezone?: string | null;
  requested_callback_at?: string | null;
  callback_location?: string | null;
  reservation_id: string | null;
  created_at: string;
  read_at: string | null;
  viewed_at: string | null;
  acknowledged_at: string | null;
  notification_state: "NEW" | "PENDING" | "VIEWED" | "ASSIGNED" | "ACKNOWLEDGED" | "RESOLVED";
  additional_question: string;
  response_deadline_at: string | null;
  response_status: "Pending" | "Assigned" | "Responded" | "Overdue" | "Resolved" | null;
  first_response_at: string | null;
  sla_met: boolean | null;
  assigned_to: string | null;
  assigned_to_name: string | null;
  customer_name: string | null;
  phone: string | null;
  email: string | null;
  starts_at: string | null;
  timezone: string | null;
  visit_source: string | null;
  property_name: string | null;
  property_location: string | null;
  property_city: string | null;
  property_image: string | null;
};

const API_BASE = (
  import.meta.env.VITE_API_URL?.trim()
  || (import.meta.env.DEV ? "http://localhost:4000/api" : "")
).replace(/\/+$/, "");
const TOKEN_KEY = "shinecorex.access-token";

function getApiBase() {
  if (!API_BASE) {
    throw new Error("VITE_API_URL is not configured. Set it to the deployed ShinecoreX CRM API URL.");
  }
  return API_BASE;
}

export function getAccessToken() {
  return localStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(TOKEN_KEY);
}

export function setAccessToken(token: string | null, rememberMe = false) {
  if (!token) {
    localStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(TOKEN_KEY);
    return;
  }
  if (rememberMe) {
    localStorage.setItem(TOKEN_KEY, token);
    sessionStorage.removeItem(TOKEN_KEY);
  } else {
    sessionStorage.setItem(TOKEN_KEY, token);
    localStorage.removeItem(TOKEN_KEY);
  }
}

function requestErrorMessage(code: string | undefined, serverMessage: string | undefined, requestId: string | null) {
  if (code === "UNAUTHENTICATED") return "Your session has expired. Sign in again.";
  if (code === "EMAIL_NOT_VERIFIED") return "Verify your email address before signing in.";
  if (code === "EMAIL_ALREADY_REGISTERED") return "An account with this email already exists. Sign in instead.";
  if (code === "EMAIL_NOT_CONFIGURED") return "Email verification is not configured. Contact your CRM administrator.";
  if (code === "FORBIDDEN") return "Your account is not authorized to perform this action.";
  if (code === "CONVERSATION_ALREADY_ASSIGNED") {
    return "This conversation is assigned to another employee. Ask an administrator to reassign it.";
  }
  if (code === "CONVERSATION_NOT_FOUND" || code === "INVALID_ID") {
    return "The conversation was not found or its ID is invalid.";
  }
  if (code === "VALIDATION_FAILED" || code === "INVALID_JSON") {
    return "Message validation failed. Check the submitted fields and try again.";
  }
  if (code === "DATABASE_SCHEMA_NOT_READY") {
    return `The CRM database needs a pending migration.${requestId ? ` Reference: ${requestId}.` : ""}`;
  }
  if (code === "DATABASE_UNAVAILABLE") {
    return `The CRM database is unavailable. Try again later.${requestId ? ` Reference: ${requestId}.` : ""}`;
  }
  if (code === "INTERNAL_ERROR") {
    return `The server could not complete this request.${requestId ? ` Reference: ${requestId}.` : ""}`;
  }
  if (code?.startsWith("TELEGRAM_")) {
    return serverMessage || "Telegram could not deliver this message. Check the bot connection and chat mapping.";
  }
  if (serverMessage && serverMessage !== "The request could not be completed.") return serverMessage;
  return `Request failed${requestId ? ` (reference ${requestId})` : ""}.`;
}

export async function apiRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const token = getAccessToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  let response: Response;
  try {
    response = await fetch(`${getApiBase()}${path}`, { ...options, headers });
  } catch (error) {
    if (error instanceof DOMException && ["AbortError", "TimeoutError"].includes(error.name)) {
      throw new Error("The request was cancelled or timed out.");
    }
    if (error instanceof TypeError) {
      throw new Error("Network connection failed. Check your connection and the CRM server.");
    }
    throw error;
  }
  if (response.status === 204) return undefined as T;
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.success !== true) {
    const requestId = payload?.error?.request_id || response.headers.get("X-Request-ID");
    const message = requestErrorMessage(
      payload?.error?.code,
      payload?.error?.message,
      requestId,
    );
    if (response.status === 401) {
      setAccessToken(null);
      window.dispatchEvent(new Event("shinecorex:unauthorized"));
    }
    throw new Error(message);
  }
  return payload.data as T;
}

export async function login(email: string, password: string, rememberMe = false) {
  setAccessToken(null);
  const response = await apiRequest<{ token: string; user: CrmUser }>("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password, remember_me: rememberMe }),
  });
  setAccessToken(response.token, rememberMe);
  return response.user;
}

export function getAuthConfiguration() {
  return apiRequest<AuthConfiguration>("/auth/configuration");
}

export function registerAccount(input: {
  display_name: string;
  email: string;
  phone: string;
  password: string;
}) {
  return apiRequest<{ email: string; expires_in_minutes: number; message: string }>("/auth/register", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function verifyEmailCode(email: string, code: string) {
  const response = await apiRequest<{ token: string; user: CrmUser }>("/auth/email-verification/verify", {
    method: "POST",
    body: JSON.stringify({ email, code }),
  });
  setAccessToken(response.token);
  return response.user;
}

export function resendEmailVerification(email: string) {
  return apiRequest<{ message: string }>("/auth/email-verification/resend", {
    method: "POST",
    body: JSON.stringify({ email }),
  });
}

export function requestPasswordReset(email: string) {
  return apiRequest<{ message: string }>("/auth/password-reset/request", {
    method: "POST",
    body: JSON.stringify({ email }),
  });
}

export function confirmPasswordReset(email: string, code: string, newPassword: string) {
  return apiRequest<{ reset: boolean; message: string }>("/auth/password-reset/confirm", {
    method: "POST",
    body: JSON.stringify({ email, code, new_password: newPassword }),
  });
}

export function getCurrentUser() {
  return apiRequest<CrmUser>("/auth/me");
}

export function getTelegramEmployeeLinkStatus() {
  return apiRequest<TelegramEmployeeLinkStatus>("/telegram/employee-link");
}

export function createTelegramEmployeeLinkCode() {
  return apiRequest<TelegramEmployeeLinkCode>("/telegram/employee-link", { method: "POST" });
}

export function unlinkTelegramEmployeeAccount() {
  return apiRequest<TelegramEmployeeLinkStatus>("/telegram/employee-link", { method: "DELETE" });
}

export function listProperties(query = "") {
  const params = new URLSearchParams({ page: "1", limit: "100" });
  if (query) params.set("q", query);
  return apiRequest<{ properties: CrmProperty[]; total: number }>(`/properties?${params}`);
}

export function getPropertyById(id: string) {
  return apiRequest<CrmProperty>(`/properties/${encodeURIComponent(id)}`);
}

export function listLeads(query: string | { q?: string; status?: string; page?: number; limit?: number } = "") {
  const filters = typeof query === "string" ? { q: query } : query;
  const params = new URLSearchParams({
    page: String(filters.page ?? 1),
    limit: String(filters.limit ?? 100),
  });
  if (filters.q) params.set("q", filters.q);
  if (filters.status) params.set("status", filters.status);
  return apiRequest<{ leads: CrmLead[]; total: number }>(`/leads?${params}`);
}

export type CrmCustomer = {
  id: string;
  full_name: string;
  phone: string | null;
  email: string | null;
  primary_lead_email?: string | null;
  budget: number | null;
  customer_type: string | null;
  interested_property_id: string | null;
  interested_property_name: string | null;
  preferred_location: string | null;
  source: string;
  status: string;
  lead_count: number;
  primary_lead_id?: string | null;
  created_at: string;
  updated_at: string;
};

export function listCustomers(query = "") {
  const params = new URLSearchParams({ page: "1", limit: "100" });
  if (query) params.set("q", query);
  return apiRequest<{ customers: CrmCustomer[]; total: number }>(`/customers?${params}`);
}

export function updateLead(id: string, changes: CrmLeadUpdate) {
  return apiRequest<CrmLead>(`/leads/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(changes),
  });
}

export function createLeadTelegramLink(id: string) {
  return apiRequest<{ link: string; expires_at: string }>(
    `/leads/${encodeURIComponent(id)}/telegram-link`,
    { method: "POST" },
  );
}

export function listDeals(filters: DealFilters = {}) {
  const params = new URLSearchParams({
    page: String(filters.page ?? 1),
    limit: String(filters.limit ?? 50),
    sort_by: filters.sort_by ?? "created_at",
    sort_order: filters.sort_order ?? "desc",
  });
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== "" && key !== "page" && key !== "limit" && key !== "sort_by" && key !== "sort_order") {
      params.set(key, String(value));
    }
  }
  return apiRequest<{ deals: CrmDeal[]; total: number; page: number; limit: number; summary: DealSummary }>(`/deals?${params}`);
}

export function createDeal(data: CrmDealInput) {
  return apiRequest<CrmDeal>("/deals", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export function updateDeal(id: string, changes: CrmDealUpdate) {
  return apiRequest<CrmDeal>(`/deals/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(changes),
  });
}

export function deleteDeal(id: string) {
  return apiRequest<void>(`/deals/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export function listDealActivity(id: string) {
  return apiRequest<{ activities: CrmActivity[] }>(`/deals/${encodeURIComponent(id)}/activity`);
}

export function listReservations(filters: { q?: string; status?: ReservationStatus | "Active"; page?: number; limit?: number } = {}) {
  const params = new URLSearchParams();
  if (filters.q) params.set("q", filters.q);
  if (filters.status) params.set("status", filters.status);
  if (filters.page) params.set("page", String(filters.page));
  if (filters.limit) params.set("limit", String(filters.limit));
  return apiRequest<{
    reservations: CrmReservation[];
    total: number;
    page: number;
    limit: number;
    summary: ReservationSummary;
  }>(`/reservations${params.toString() ? `?${params}` : ""}`);
}

export function createReservation(data: ReservationInput) {
  return apiRequest<CrmReservation>("/reservations", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export function updateReservation(id: string, changes: ReservationUpdate) {
  return apiRequest<CrmReservation>(`/reservations/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(changes),
  });
}

export function createReservationTelegramLink(id: string) {
  return apiRequest<{ link: string; expires_at: string }>(
    `/reservations/${encodeURIComponent(id)}/telegram-link`,
    { method: "POST" },
  );
}

export function createSiteVisitTelegramLink(id: string) {
  return apiRequest<{ link: string; expires_at: string }>(
    `/site-visits/${encodeURIComponent(id)}/telegram-link`,
    { method: "POST" },
  );
}

export function listTasks(filters: { q?: string; status?: TaskStatus | "Overdue"; assigned_to?: string; page?: number; limit?: number } = {}) {
  const params = new URLSearchParams({
    page: String(filters.page ?? 1),
    limit: String(filters.limit ?? 50),
  });
  if (filters.q) params.set("q", filters.q);
  if (filters.status) params.set("status", filters.status);
  if (filters.assigned_to) params.set("assigned_to", filters.assigned_to);
  return apiRequest<{ tasks: CrmTask[]; total: number; page: number; limit: number; summary: TaskSummary }>(`/tasks?${params}`);
}

export function getTaskEmployeeSummaries() {
  return apiRequest<{ employees: TaskEmployeeSummary[] }>("/tasks/employee-summary");
}

export function getTaskNotes(id: string) {
  return apiRequest<{ notes: CrmTaskNote[] }>(`/tasks/${encodeURIComponent(id)}/notes`);
}

export function addTaskNote(id: string, content: string) {
  return apiRequest<CrmTaskNote>(`/tasks/${encodeURIComponent(id)}/notes`, {
    method: "POST",
    body: JSON.stringify({ content }),
  });
}

export function createTask(data: CrmTaskInput) {
  return apiRequest<CrmTask>("/tasks", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export function updateTask(id: string, changes: CrmTaskUpdate) {
  return apiRequest<CrmTask>(`/tasks/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(changes),
  });
}

export function listCalendarEvents(from: string, to: string) {
  const params = new URLSearchParams({ from, to });
  return apiRequest<{ events: CalendarItem[] }>(`/calendar/events?${params}`);
}

export function createCalendarEvent(data: CalendarEventInput) {
  return apiRequest<CalendarItem>("/calendar/events", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export function updateCalendarEvent(id: string, changes: CalendarEventUpdate) {
  return apiRequest<CalendarItem>(`/calendar/events/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(changes),
  });
}

export function listSiteVisits(query: string | {
  q?: string;
  status?: string;
  assigned_to?: string;
  from?: string;
  to?: string;
  source?: string;
  page?: number;
  limit?: number;
} = "") {
  const filters = typeof query === "string" ? { q: query } : query;
  const params = new URLSearchParams({
    page: String(filters.page ?? 1),
    limit: String(filters.limit ?? 100),
  });
  if (filters.q) params.set("q", filters.q);
  if (filters.status) params.set("status", filters.status);
  if ("assigned_to" in filters && filters.assigned_to) params.set("assigned_to", filters.assigned_to);
  if ("from" in filters && filters.from) params.set("from", filters.from);
  if ("to" in filters && filters.to) params.set("to", filters.to);
  if ("source" in filters && filters.source) params.set("source", filters.source);
  return apiRequest<{ site_visits: CrmSiteVisit[]; total: number; summary: { upcoming_count: number } }>(`/site-visits?${params}`);
}

export type DashboardOverview = {
  metrics: {
    lead_count: number;
    qualified_count: number;
    property_count: number;
    demo_property_count: number;
    active_deal_count: number;
    negotiation_count: number;
    pipeline_value: number;
    closed_won_value: number;
  };
  pipeline: { stage: string; count: number }[];
  recent_leads: CrmLead[];
  upcoming_visits: Pick<CrmSiteVisit, "id" | "lead_id" | "starts_at" | "status" | "customer_name" | "property_name" | "location" | "city" | "assigned_to_name">[];
  monthly_revenue: { month: string; revenue: number }[];
};

export function getDashboardOverview() {
  return apiRequest<DashboardOverview>("/dashboard/overview");
}

export function resendSiteVisitConfirmationEmail(id: string) {
  return apiRequest<{ status: "Submitted"; submittedAt: string }>(
    `/site-visits/${encodeURIComponent(id)}/email/resend`,
    { method: "POST" },
  );
}

export function listConversations(
  channel: ConversationChannel,
  filters: { q?: string; status?: string; assigned_to?: string } = {},
) {
  const params = new URLSearchParams({ channel });
  if (filters.q) params.set("q", filters.q);
  if (filters.status) params.set("status", filters.status);
  if (filters.assigned_to) params.set("assigned_to", filters.assigned_to);
  return apiRequest<{ conversations: CrmConversation[] }>(`/conversations?${params}`);
}

export function getTelegramConfiguration() {
  return apiRequest<TelegramConfigurationStatus>("/integrations/telegram");
}

export function connectTelegramBot(token: string) {
  return apiRequest<TelegramConfigurationStatus>("/integrations/telegram/connect", {
    method: "POST",
    body: JSON.stringify({ token }),
  });
}

export function testTelegramBot() {
  return apiRequest<{
    status: "connected";
    bot_id: string;
    bot_username: string | null;
    bot_name: string | null;
    last_verified_at: string;
  }>("/integrations/telegram/test", { method: "POST" });
}

export function registerTelegramWebhook() {
  return apiRequest<TelegramWebhookStatus>("/integrations/telegram/webhook/register", { method: "POST" });
}

export function verifyTelegramWebhook() {
  return apiRequest<TelegramWebhookStatus>("/integrations/telegram/webhook/verify", { method: "POST" });
}

export function createTelegramTestSession(botUsername: string) {
  return apiRequest<TelegramTestSessionEnrollment>("/integrations/telegram/test-sessions", {
    method: "POST",
    body: JSON.stringify({ bot_username: botUsername }),
  });
}

export function getTelegramTestSession(id: string) {
  return apiRequest<TelegramTestSession>(`/integrations/telegram/test-sessions/${encodeURIComponent(id)}`);
}

export function disconnectTelegramBot() {
  return apiRequest<TelegramConfigurationStatus>("/integrations/telegram", { method: "DELETE" });
}

export function listConversationMessages(id: string, afterId?: string, limit = 100) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (afterId) params.set("after_id", afterId);
  return apiRequest<{
    conversation: CrmConversation;
    messages: CrmConversationMessage[];
    control_events: CrmConversationControlEvent[];
  }>(
    `/conversations/${encodeURIComponent(id)}/messages?${params}`,
  );
}

export function sendConversationMessage(id: string, content: string) {
  return apiRequest<CrmConversationMessage>(`/conversations/${encodeURIComponent(id)}/messages`, {
    method: "POST",
    body: JSON.stringify({ content }),
  });
}

export function composeEmail(input: {
  request_id: string;
  contact_type?: "customer" | "lead";
  contact_id?: string;
  recipient_email: string;
  subject: string;
  content: string;
}) {
  return apiRequest<{
    conversation: {
      id: string;
      lead_id: string | null;
      customer_id: string | null;
      channel: "email";
      subject: string;
      email_address: string;
    };
    message: CrmConversationMessage;
  }>("/communications/email", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function listEmailHistory(filters: {
  q?: string;
  direction?: "sent" | "received";
  status?: "queued" | "sending" | "sent" | "failed" | "received";
  page?: number;
  limit?: number;
} = {}) {
  const params = new URLSearchParams({
    page: String(filters.page ?? 1),
    limit: String(filters.limit ?? 50),
  });
  if (filters.q) params.set("q", filters.q);
  if (filters.direction) params.set("direction", filters.direction);
  if (filters.status) params.set("status", filters.status);
  return apiRequest<{ emails: CrmEmailHistoryItem[]; total: number; page: number; limit: number }>(
    `/communications/emails?${params}`,
  );
}

export function getGmailInboxStatus() {
  return apiRequest<GmailInboxStatus>("/integrations/gmail");
}

export function createGmailAuthorization() {
  return apiRequest<{ authorization_url: string }>("/integrations/gmail/oauth/authorize", { method: "POST" });
}

export function syncGmailInbox() {
  return apiRequest<{
    imported: number;
    duplicates: number;
    ignored: number;
    has_more: boolean;
    mailbox: string;
  }>("/integrations/gmail/sync", { method: "POST" });
}

export function disconnectGmailInbox() {
  return apiRequest<{ disconnected: boolean }>("/integrations/gmail", { method: "DELETE" });
}

export function markEmailMessageRead(conversationId: string, messageId: string) {
  return apiRequest<{ id: string; is_unread: false }>(
    `/communications/${encodeURIComponent(conversationId)}/emails/${encodeURIComponent(messageId)}/read`,
    { method: "PATCH" },
  );
}

export function getApiOrigin() {
  return new URL(getApiBase()).origin;
}

export function retryEmailMessage(id: string) {
  return apiRequest<{ id: string; delivery_status: "sent" }>(
    `/communications/emails/${encodeURIComponent(id)}/retry`,
    { method: "POST" },
  );
}

export function sendTelegramAttachment(id: string, file: File, caption = "") {
  const params = new URLSearchParams({ file_name: file.name });
  if (caption) params.set("caption", caption);
  return apiRequest<CrmConversationMessage>(`/conversations/${encodeURIComponent(id)}/attachments?${params}`, {
    method: "POST",
    headers: { "Content-Type": file.type || "application/octet-stream" },
    body: file,
  });
}

export async function downloadTelegramAttachment(id: string, messageId: string, index: number) {
  const headers = new Headers();
  const token = getAccessToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(
    `${getApiBase()}/conversations/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageId)}/attachments/${index}`,
    { headers },
  );
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    if (response.status === 401) {
      setAccessToken(null);
      window.dispatchEvent(new Event("shinecorex:unauthorized"));
    }
    throw new Error(payload?.error?.message || `Request failed with status ${response.status}.`);
  }
  return response.blob();
}

export function takeOverConversation(id: string, assignedTo?: string) {
  return apiRequest<unknown>(`/conversations/${encodeURIComponent(id)}/takeover`, {
    method: "POST",
    body: JSON.stringify(assignedTo ? { assigned_to: assignedTo } : {}),
  });
}

export function updateConversationControl(
  id: string,
  mode: "ai" | "human",
  assignedTo?: string | null,
) {
  const body: { mode: "ai" | "human"; assigned_to?: string | null } = { mode };
  if (assignedTo !== undefined) body.assigned_to = assignedTo;
  return apiRequest<unknown>(`/conversations/${encodeURIComponent(id)}/control`, {
    method: "PATCH",
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
}

export function listEmployees() {
  return apiRequest<{ users: CrmEmployee[] }>("/users?role=employee");
}

export function listNotifications(unread = false, pending = false) {
  const params = new URLSearchParams({ limit: "100" });
  if (unread) params.set("unread", "true");
  if (pending) params.set("pending", "true");
  return apiRequest<{ notifications: CrmNotification[]; unread_count: number; pending_count: number }>(`/notifications?${params}`);
}

export function listActivity() {
  return apiRequest<{ activities: CrmActivity[]; total: number }>("/activity?limit=100");
}

export function getReportSummary(days = 90, employeeId = "") {
  const params = new URLSearchParams({ days: String(days) });
  if (employeeId) params.set("employee_id", employeeId);
  return apiRequest<ReportSummary>(`/reports/summary?${params}`);
}

export function markNotificationRead(id: string) {
  return apiRequest<{ updated: number }>(`/notifications/${encodeURIComponent(id)}/read`, { method: "POST" });
}

export function markNotificationViewed(id: string) {
  return apiRequest<{ updated: number }>(`/notifications/${encodeURIComponent(id)}/viewed`, { method: "POST" });
}

export function acknowledgeNotification(id: string) {
  return notificationActionRequest<{ updated: number }>(
    `/notifications/${encodeURIComponent(id)}/acknowledge`,
    { method: "POST" },
  );
}

export function confirmCallbackTime(id: string) {
  return notificationActionRequest<{
    id: string;
    conversation_id: string;
    callback_confirmed_at: string;
    requested_callback_date: string;
    requested_callback_time: string;
    requested_callback_timezone: string;
    assigned_to: string;
    assigned_to_name: string;
  }>(`/notifications/${encodeURIComponent(id)}/confirm-callback-time`, { method: "POST" });
}

export function retryCallbackCustomerEmail(id: string) {
  return notificationActionRequest<{ id: string; status: "pending" }>(
    `/notifications/${encodeURIComponent(id)}/retry-customer-email`,
    { method: "POST" },
  );
}

export function retryCallbackEmail(
  id: string,
  recipientType: "employee" | "customer" | "customer_confirmation",
) {
  return notificationActionRequest<{
    id: string;
    status: "pending";
    recipient_type: "employee" | "customer" | "customer_confirmation";
  }>(
    `/notifications/${encodeURIComponent(id)}/retry-email/${encodeURIComponent(recipientType)}`,
    { method: "POST" },
  );
}

export function markAllNotificationsRead() {
  return apiRequest<{ updated: number }>("/notifications/read-all", { method: "POST" });
}

async function notificationActionRequest<T>(path: string, options: RequestInit = {}) {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 15000);
  try {
    return await apiRequest<T>(path, { ...options, signal: controller.signal });
  } finally {
    window.clearTimeout(timeout);
  }
}

export function takeOverNotification(id: string) {
  return notificationActionRequest<Pick<CrmNotification, "id" | "assigned_to" | "assigned_to_name" | "response_status">>(
    `/notifications/${encodeURIComponent(id)}/takeover`,
    { method: "POST" },
  );
}

export function assignNotification(id: string, assignedTo: string, reassign = false) {
  return notificationActionRequest<Pick<CrmNotification, "id" | "assigned_to" | "assigned_to_name" | "response_status">>(
    `/notifications/${encodeURIComponent(id)}/assign`,
    {
      method: "POST",
      body: JSON.stringify({ assigned_to: assignedTo, reassign }),
    },
  );
}
