import { z } from "zod";

const uuid = z.string().uuid();
const email = z.string().trim().email().max(254).transform((value) => value.toLowerCase());
const phone = z.string().trim().min(10).max(24).refine(
  (value) => value.replace(/\D/g, "").length >= 10 && value.replace(/\D/g, "").length <= 15,
  "Enter a valid phone number.",
);

export const loginSchema = z.object({
  email,
  password: z.string().min(1).max(200),
  remember_me: z.boolean().optional().default(false),
});

const accountPassword = z.string()
  .min(12, "Password must be at least 12 characters.")
  .max(72, "Password must be no longer than 72 characters.")
  .refine((value) => Buffer.byteLength(value, "utf8") <= 72, "Password must be no longer than 72 UTF-8 bytes.");

export const registerAccountSchema = z.object({
  display_name: z.string().trim().min(2).max(120),
  email,
  phone,
  password: accountPassword,
}).strict();

export const emailOtpSchema = z.object({
  email,
  code: z.string().regex(/^\d{6}$/, "Enter the 6-digit code."),
}).strict();

export const emailSchema = z.object({ email }).strict();

export const passwordResetSchema = z.object({
  email,
  code: z.string().regex(/^\d{6}$/, "Enter the 6-digit code."),
  new_password: accountPassword,
}).strict();

export const propertySchema = z.object({
  name: z.string().trim().min(2).max(180),
  property_type: z.string().trim().min(2).max(80),
  transaction_type: z.enum(["sale", "rent"]),
  location: z.string().trim().min(2).max(160),
  city: z.string().trim().min(2).max(100),
  full_address: z.string().trim().min(4).max(500),
  price: z.coerce.number().finite().min(0).max(1_000_000_000_000),
  bhk: z.coerce.number().int().min(0).max(20).nullable().optional(),
  bedrooms: z.coerce.number().int().min(0).max(20).nullable().optional(),
  bathrooms: z.coerce.number().min(0).max(20).nullable().optional(),
  square_feet: z.coerce.number().int().min(0).max(10_000_000).nullable().optional(),
  description: z.string().trim().max(5000).default(""),
  amenities: z.array(z.string().trim().min(1).max(80)).max(50).default([]),
  images: z.array(z.string().url().max(2000)).max(20).default([]),
  furnishing: z.string().trim().max(80).default("Unfurnished"),
  availability: z.enum(["Available", "Reserved", "Pending", "Sold", "Rented"]).default("Available"),
}).strict();

export const propertyUpdateSchema = propertySchema.partial().strict();
export const propertyQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  property_id: z.string().trim().min(1).max(100).optional(),
  property_code: z.string().trim().min(1).max(100).optional(),
  location: z.string().trim().max(160).optional(),
  city: z.string().trim().max(100).optional(),
  transaction_type: z.enum(["sale", "rent"]).optional(),
  property_type: z.string().trim().max(80).optional(),
  bhk: z.coerce.number().int().min(0).max(20).optional(),
  bathrooms: z.coerce.number().min(0).max(20).optional(),
  furnishing: z.string().trim().max(80).optional(),
  amenities: z.string().trim().max(500).optional(),
  min_budget: z.coerce.number().finite().min(0).optional(),
  max_budget: z.coerce.number().finite().min(0).optional(),
  min_area: z.coerce.number().int().min(0).optional(),
  max_area: z.coerce.number().int().min(0).optional(),
  availability: z.enum(["Available", "Reserved", "Pending", "Sold", "Rented"]).optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
}).strict();
export const leadQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  status: z.enum(["New", "Contacted", "Qualified", "Site Visit Scheduled", "Site Visit", "Negotiation", "Booked", "Closed Won", "Converted", "Lost"]).optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
}).strict();
export const siteVisitQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  status: z.enum(["Pending Assignment", "Pending Confirmation", "Assigned", "Confirmed", "Completed", "Cancelled", "Rescheduled"]).optional(),
  assigned_to: uuid.optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  source: z.string().trim().max(80).optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
}).strict().refine((value) => !value.from || !value.to || value.from <= value.to, {
  message: "The booking start date must be on or before the end date.",
  path: ["to"],
});

export const leadSchema = z.object({
  customer_name: z.string().trim().min(2).max(160),
  phone,
  email: email.optional().or(z.literal("")),
  property_id: uuid.optional().nullable(),
  source: z.string().trim().min(2).max(80).default("CRM"),
  status: z.enum(["New", "Contacted", "Qualified", "Site Visit Scheduled", "Site Visit", "Negotiation", "Booked", "Closed Won", "Converted", "Lost"]).default("New"),
  budget: z.coerce.number().finite().min(0).max(1_000_000_000_000).nullable().optional(),
  requirements: z.record(z.string(), z.unknown()).default({}),
  notes: z.string().trim().max(5000).default(""),
}).strict();
export const leadUpdateSchema = z.object({
  customer_name: z.string().trim().min(2).max(160).optional(),
  phone: phone.optional(),
  email: email.optional().or(z.literal("")),
  property_id: uuid.nullable().optional(),
  source: z.string().trim().min(2).max(80).optional(),
  status: z.enum(["New", "Contacted", "Qualified", "Site Visit Scheduled", "Site Visit", "Negotiation", "Booked", "Closed Won", "Converted", "Lost"]).optional(),
  budget: z.coerce.number().finite().min(0).max(1_000_000_000_000).nullable().optional(),
  requirements: z.record(z.string(), z.unknown()).optional(),
  notes: z.string().trim().max(5000).optional(),
}).strict().refine((value) => Object.keys(value).length > 0, "Provide at least one field to update.");

export const emailCompositionSchema = z.object({
  request_id: uuid.optional(),
  contact_type: z.enum(["customer", "lead"]).optional(),
  contact_id: uuid.optional(),
  recipient_email: email,
  subject: z.string().trim().min(1).max(200),
  content: z.string().trim().min(1).max(10000),
}).strict().refine(
  (value) => Boolean(value.contact_type) === Boolean(value.contact_id),
  { message: "Select both a CRM contact type and ID, or leave both empty.", path: ["contact_id"] },
);

export const emailHistoryQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  direction: z.enum(["sent", "received"]).optional(),
  status: z.enum(["queued", "sending", "sent", "failed", "received"]).optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
}).strict();

export const dealQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  stage: z.enum(["New", "Qualified", "Site Visit", "Proposal", "Negotiation", "Booked", "Won", "Closed Won", "Lost"]).optional(),
  assigned_to: uuid.optional(),
  expected_from: z.iso.date().optional(),
  expected_to: z.iso.date().optional(),
  sort_by: z.enum(["created_at", "amount"]).default("created_at"),
  sort_order: z.enum(["asc", "desc"]).default("desc"),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
}).strict();

export const dealSchema = z.object({
  lead_id: uuid.optional(),
  property_id: uuid.optional(),
  customer_name: z.string().trim().min(2).max(100).optional(),
  customer_phone: z.string().trim().min(5).max(40).optional(),
  customer_email: z.string().trim().email().max(254).nullable().optional(),
  property_name: z.string().trim().min(2).max(160).optional(),
  property_location: z.string().trim().min(2).max(160).optional(),
  property_city: z.string().trim().min(2).max(100).optional(),
  property_price: z.coerce.number().finite().min(0).max(1_000_000_000_000).nullable().optional(),
  amount: z.coerce.number().finite().min(0).max(1_000_000_000_000),
  assigned_to: uuid.nullable().optional(),
  stage: z.enum(["New", "Qualified", "Site Visit", "Proposal", "Negotiation", "Booked", "Won", "Closed Won", "Lost"]).default("Negotiation"),
  expected_close_date: z.iso.date().nullable().optional(),
  follow_up_at: z.string().datetime({ offset: true }).nullable().optional(),
  internal_notes: z.string().trim().max(5000).optional(),
  notes: z.string().trim().max(5000).default(""),
}).strict()
  .refine((value) => Boolean(value.lead_id) || Boolean(value.customer_name && value.customer_phone), {
    message: "Select a CRM lead or provide the new customer's name and phone.",
    path: ["customer_name"],
  })
  .refine((value) => Boolean(value.property_id) || Boolean(value.property_name && value.property_location && value.property_city), {
    message: "Select a CRM property or provide the new property's name, location, and city.",
    path: ["property_name"],
  });

export const dealUpdateSchema = z.object({
  amount: z.coerce.number().finite().min(0).max(1_000_000_000_000).optional(),
  assigned_to: uuid.nullable().optional(),
  stage: z.enum(["New", "Qualified", "Site Visit", "Proposal", "Negotiation", "Booked", "Won", "Closed Won", "Lost"]).optional(),
  expected_close_date: z.iso.date().nullable().optional(),
  follow_up_at: z.string().datetime({ offset: true }).nullable().optional(),
  internal_notes: z.string().trim().max(5000).optional(),
  notes: z.string().trim().max(5000).optional(),
  customer_name: z.string().trim().min(2).max(100).optional(),
  customer_phone: z.string().trim().min(5).max(40).optional(),
  customer_email: z.string().trim().email().max(254).nullable().optional(),
  property_name: z.string().trim().min(2).max(160).optional(),
  property_location: z.string().trim().min(2).max(160).optional(),
  property_city: z.string().trim().min(2).max(100).optional(),
  property_price: z.coerce.number().finite().min(0).max(1_000_000_000_000).nullable().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, "Provide at least one field to update.");

export const taskQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  status: z.enum(["To do", "Accepted", "In progress", "Completed", "Overdue"]).optional(),
  assigned_to: uuid.optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
}).strict();

export const taskSchema = z.object({
  title: z.string().trim().min(2).max(180),
  description: z.string().trim().max(5000).default(""),
  assigned_to: uuid.nullable().optional(),
  due_date: z.iso.date().nullable().optional(),
  priority: z.enum(["Low", "Medium", "High"]).default("Medium"),
  status: z.enum(["To do", "Accepted", "In progress", "Completed"]).default("To do"),
  lead_id: uuid.nullable().optional(),
  property_id: uuid.nullable().optional(),
}).strict();

export const taskUpdateSchema = z.object({
  title: z.string().trim().min(2).max(180).optional(),
  description: z.string().trim().max(5000).optional(),
  assigned_to: uuid.nullable().optional(),
  due_date: z.iso.date().nullable().optional(),
  priority: z.enum(["Low", "Medium", "High"]).optional(),
  status: z.enum(["To do", "Accepted", "In progress", "Completed"]).optional(),
  lead_id: uuid.nullable().optional(),
  property_id: uuid.nullable().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, "Provide at least one field to update.");

export const taskNoteSchema = z.object({
  content: z.string().trim().min(1).max(5000),
}).strict();

export const calendarEventsQuerySchema = z.object({
  from: z.string().datetime({ offset: true }),
  to: z.string().datetime({ offset: true }),
}).strict().refine((value) => new Date(value.to) > new Date(value.from), {
  message: "The calendar end must be after its start.",
  path: ["to"],
});

export const calendarEventSchema = z.object({
  title: z.string().trim().min(2).max(180),
  description: z.string().trim().max(5000).default(""),
  event_type: z.enum(["Meeting", "Follow-up", "Other"]).default("Meeting"),
  starts_at: z.string().datetime({ offset: true }),
  ends_at: z.string().datetime({ offset: true }),
  timezone: z.literal("Asia/Kolkata").default("Asia/Kolkata"),
  assigned_to: uuid.nullable().optional(),
  lead_id: uuid.nullable().optional(),
  property_id: uuid.nullable().optional(),
}).strict().refine((value) => new Date(value.ends_at) > new Date(value.starts_at), {
  message: "Event end must be after its start.",
  path: ["ends_at"],
});

export const calendarEventUpdateSchema = z.object({
  title: z.string().trim().min(2).max(180).optional(),
  description: z.string().trim().max(5000).optional(),
  event_type: z.enum(["Meeting", "Follow-up", "Other"]).optional(),
  starts_at: z.string().datetime({ offset: true }).optional(),
  ends_at: z.string().datetime({ offset: true }).optional(),
  timezone: z.literal("Asia/Kolkata").optional(),
  assigned_to: uuid.nullable().optional(),
  lead_id: uuid.nullable().optional(),
  property_id: uuid.nullable().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, "Provide at least one field to update.")
  .refine((value) => !value.starts_at || !value.ends_at || new Date(value.ends_at) > new Date(value.starts_at), {
    message: "Event end must be after its start.",
    path: ["ends_at"],
  });

export const siteVisitSchema = z.object({
  customer_name: z.string().trim().min(2).max(160),
  phone,
  email: email.optional().or(z.literal("")),
  property_id: uuid,
  starts_at: z.string().datetime({ offset: true }),
  timezone: z.string().trim().min(1).max(80).default("Asia/Kolkata"),
  assigned_to: uuid.nullable().optional(),
  customer_location: z.string().trim().max(500).default(""),
  source: z.string().trim().min(2).max(80).default("CRM"),
  notes: z.string().trim().max(5000).default(""),
  conversation_id: z.string().trim().min(1).max(100).optional(),
  idempotency_key: z.string().trim().min(8).max(200).optional(),
}).strict();

export const siteVisitUpdateSchema = z.object({
  starts_at: z.string().datetime({ offset: true }).optional(),
  timezone: z.string().trim().min(1).max(80).optional(),
  status: z.enum(["Pending Assignment", "Pending Confirmation", "Assigned", "Confirmed", "Completed", "Cancelled", "Rescheduled"]).optional(),
  notes: z.string().trim().max(5000).optional(),
  assigned_to: uuid.nullable().optional(),
  customer_name: z.string().trim().min(2).max(160).optional(),
  phone: phone.optional(),
  email: email.optional().or(z.literal("")),
}).strict().refine((value) => Object.keys(value).length > 0, "Provide at least one field to update.");

export const reservationQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  status: z.enum(["Pending", "Reserved", "Payment Pending", "Confirmed", "Expired", "Cancelled", "Active"]).optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
}).strict();

export const reservationSchema = z.object({
  lead_id: uuid,
  property_id: uuid,
  deal_id: uuid.nullable().optional(),
  assigned_to: uuid.nullable().optional(),
  reservation_date: z.iso.date().optional(),
  expires_on: z.iso.date().optional(),
  amount: z.coerce.number().finite().min(0).max(1_000_000_000_000),
  payment_status: z.enum(["Pending", "Partially paid", "Paid", "Refunded"]).default("Pending"),
  status: z.enum(["Pending", "Reserved", "Payment Pending", "Confirmed"]).default("Pending"),
}).strict().refine(
  (value) => !value.reservation_date || !value.expires_on || value.expires_on >= value.reservation_date,
  { message: "The expiry date cannot be before the reservation date.", path: ["expires_on"] },
);

export const reservationUpdateSchema = z.object({
  deal_id: uuid.nullable().optional(),
  assigned_to: uuid.nullable().optional(),
  reservation_date: z.iso.date().optional(),
  expires_on: z.iso.date().optional(),
  amount: z.coerce.number().finite().min(0).max(1_000_000_000_000).optional(),
  payment_status: z.enum(["Pending", "Partially paid", "Paid", "Refunded"]).optional(),
  status: z.enum(["Pending", "Reserved", "Payment Pending", "Confirmed", "Expired", "Cancelled"]).optional(),
}).strict()
  .refine((value) => Object.keys(value).length > 0, "Provide at least one field to update.")
  .refine(
    (value) => !value.reservation_date || !value.expires_on || value.expires_on >= value.reservation_date,
    { message: "The expiry date cannot be before the reservation date.", path: ["expires_on"] },
  );

export const integrationConversationSchema = z.object({
  schema_version: z.number().int().positive(),
  channel: z.enum(["web", "live_chat", "email", "telegram"]).default("live_chat"),
  customer: z.object({
    name: z.string().trim().min(2).max(160).nullable().optional(),
    phone: phone.nullable().optional(),
    email: email.optional().nullable(),
  }).strict(),
  identity: z.object({
    channel: z.enum(["live_chat", "email", "telegram"]),
    external_id: z.string().trim().min(1).max(254),
  }).strict().optional(),
  customer_session_token_hash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  enquiry: z.object({
    category: z.string().trim().min(1).max(80).default("general"),
    summary: z.string().trim().max(2000).default(""),
    subject: z.string().trim().max(500).optional(),
    budget: z.coerce.number().finite().min(0).max(1_000_000_000_000).nullable().optional(),
    requirements: z.record(z.string(), z.unknown()).default({}),
  }).strict(),
  messages: z.array(z.object({
    id: z.string().trim().min(1).max(150),
    role: z.enum(["customer", "assistant", "employee"]),
    sender_name: z.string().trim().max(120).nullable().optional(),
    content: z.string().trim().min(1).max(4000),
    channel: z.string().trim().min(1).max(40).default("web"),
    occurred_at: z.string().datetime({ offset: true }),
  }).strict()).max(500),
}).strict().refine(
  (payload) => !payload.identity || payload.identity.channel === (payload.channel === "web" ? "live_chat" : payload.channel),
  { message: "The conversation identity channel must match the conversation channel.", path: ["identity", "channel"] },
);

export const integrationConversationHandoffSchema = z.object({
  question: z.string().trim().min(1).max(4000).optional(),
}).strict().default({});

const integrationBookingPropertySnapshotSchema = z.object({
  property_id: z.string().trim().min(1).max(100),
  property_name: z.string().trim().min(1).max(180),
  location: z.string().trim().min(1).max(500),
  price: z.number().finite().nonnegative(),
  property_type: z.string().trim().min(1).max(80),
  image_url: z.string().trim().max(1000).optional(),
  property_source: z.enum(["LOCAL_AI", "CRM"]),
  original_source_property_id: z.string().trim().min(1).max(100),
}).strict();

export const integrationBookingSchema = z.object({
  property_source: z.enum(["LOCAL_AI", "CRM"]).default("CRM"),
  original_source_property_id: z.string().trim().min(1).max(100).optional(),
  property_snapshot: integrationBookingPropertySnapshotSchema.optional(),
  property_id: uuid.nullable().optional(),
  customer_name: z.string().trim().min(2).max(160),
  customer_email: email,
  phone,
  customer_requirements: z.string().trim().max(1000).default(""),
  meeting_location: z.string().trim().max(1000).default(""),
  starts_at: z.string().datetime({ offset: true }),
  timezone: z.string().trim().min(1).max(80),
  availability_status: z.enum(["Verified Available", "Not Yet Verified"]).default("Not Yet Verified"),
  status: z.literal("Pending Confirmation").default("Pending Confirmation"),
  source: z.enum(["AI Agent", "Live chat"]).optional(),
}).strict().superRefine((booking, context) => {
  if (booking.property_source === "CRM" && !booking.property_id) {
    context.addIssue({ code: "custom", path: ["property_id"], message: "A CRM property ID is required." });
  }
  if (booking.property_source === "LOCAL_AI") {
    if (booking.property_id) {
      context.addIssue({ code: "custom", path: ["property_id"], message: "Local properties must not use a CRM property ID." });
    }
    if (!booking.original_source_property_id || !booking.property_snapshot) {
      context.addIssue({
        code: "custom",
        path: ["property_snapshot"],
        message: "Local property identity and snapshot are required.",
      });
    } else if (
      booking.property_snapshot.property_source !== "LOCAL_AI"
      || booking.property_snapshot.property_id !== booking.original_source_property_id
      || booking.property_snapshot.original_source_property_id !== booking.original_source_property_id
    ) {
      context.addIssue({
        code: "custom",
        path: ["property_snapshot"],
        message: "The local property snapshot must match its source identifier.",
      });
    }
  } else if (
    booking.property_snapshot
    && (booking.property_snapshot.property_source !== "CRM"
      || booking.property_snapshot.property_id !== booking.property_id
      || booking.property_snapshot.original_source_property_id !== booking.property_id)
  ) {
    context.addIssue({
      code: "custom",
      path: ["property_snapshot"],
      message: "The CRM property snapshot must match its CRM property identifier.",
    });
  }
});

export const customerAssistanceSchema = z.object({
  question: z.string().trim().min(2).max(1000),
}).strict();

export const notificationAssignmentSchema = z.object({
  assigned_to: uuid,
  reassign: z.boolean().default(false),
}).strict();

