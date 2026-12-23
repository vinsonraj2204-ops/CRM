import test from "node:test";
import assert from "node:assert/strict";
import {
  integrationBookingSchema,
  integrationConversationSchema,
  integrationConversationHandoffSchema,
  dealSchema,
  dealQuerySchema,
  dealUpdateSchema,
  calendarEventSchema,
  calendarEventUpdateSchema,
  calendarEventsQuerySchema,
  emailCompositionSchema,
  leadUpdateSchema,
  propertySchema,
  reservationQuerySchema,
  siteVisitSchema,
  siteVisitQuerySchema,
  reservationSchema,
  reservationUpdateSchema,
  taskNoteSchema,
  taskQuerySchema,
  taskSchema,
  taskUpdateSchema,
} from "../src/validation/schemas.js";

test("property input requires the full CRM property record", () => {
  const parsed = propertySchema.safeParse({
    name: "Test apartment",
    property_type: "Apartment",
    transaction_type: "sale",
    location: "Porur",
    city: "Chennai",
    full_address: "Porur, Chennai",
    price: 5000000,
  });

  assert.equal(parsed.success, true);
  assert.deepEqual(parsed.data.amenities, []);
});

test("AI Agent booking input rejects malformed property IDs and times", () => {
  const parsed = integrationBookingSchema.safeParse({
    property_id: "not-a-uuid",
    customer_name: "Customer Name",
    customer_email: "customer@example.com",
    phone: "+91 98765 43210",
    starts_at: "tomorrow",
    timezone: "Asia/Kolkata",
  });

  assert.equal(parsed.success, false);
});

test("integration handoffs accept an optional bounded callback summary", () => {
  assert.deepEqual(integrationConversationHandoffSchema.parse(undefined), {});
  assert.deepEqual(
    integrationConversationHandoffSchema.parse({ question: "  Callback request for Porur  " }),
    { question: "Callback request for Porur" },
  );
  assert.equal(integrationConversationHandoffSchema.safeParse({ question: "x".repeat(4001) }).success, false);
  assert.equal(integrationConversationHandoffSchema.safeParse({ unexpected: true }).success, false);
});

test("AI Agent booking input requires a valid customer email address", () => {
  const booking = {
    property_id: "00000000-0000-4000-8000-000000000001",
    customer_name: "Customer Name",
    phone: "+91 98765 43210",
    starts_at: "2030-01-02T10:00:00Z",
    timezone: "Asia/Kolkata",
  };

  assert.equal(integrationBookingSchema.safeParse(booking).success, false);
  assert.equal(integrationBookingSchema.safeParse({ ...booking, customer_email: "" }).success, false);
  assert.equal(integrationBookingSchema.safeParse({ ...booking, customer_email: "not-an-email" }).success, false);
  assert.equal(integrationBookingSchema.safeParse({ ...booking, customer_email: "customer@example.com" }).success, true);
});

test("AI Agent booking input accepts local snapshots without CRM property IDs", () => {
  const parsed = integrationBookingSchema.safeParse({
    property_id: null,
    property_source: "LOCAL_AI",
    original_source_property_id: "CHN-001",
    property_snapshot: {
      property_id: "CHN-001",
      property_name: "Porur Garden Villa",
      location: "Porur, Chennai",
      price: 12500000,
      property_type: "Villa",
      property_source: "LOCAL_AI",
      original_source_property_id: "CHN-001",
    },
    customer_name: "Customer Name",
    customer_email: "customer@example.com",
    phone: "+91 98765 43210",
    meeting_location: "Porur property location",
    starts_at: "2026-08-20T04:30:00Z",
    timezone: "Asia/Kolkata",
  });

  assert.equal(parsed.success, true);
});

test("integration bookings accept an explicit Live chat source", () => {
  const parsed = integrationBookingSchema.safeParse({
    property_id: "00000000-0000-4000-8000-000000000001",
    customer_name: "Customer Name",
    customer_email: "customer@example.com",
    phone: "+91 98765 43210",
    starts_at: "2030-01-02T10:00:00Z",
    timezone: "Asia/Kolkata",
    source: "Live chat",
  });

  assert.equal(parsed.success, true);
  assert.equal(parsed.data.source, "Live chat");
});

test("lead updates accept only valid, non-empty partial records", () => {
  const parsed = leadUpdateSchema.safeParse({
    status: "Qualified",
    email: "",
    budget: 4500000,
  });
  assert.equal(parsed.success, true);
  assert.equal(leadUpdateSchema.safeParse({}).success, false);
  assert.equal(leadUpdateSchema.safeParse({ status: "Won" }).success, false);
});

test("reservation query supports server-side active filtering and bounded pagination", () => {
  assert.equal(reservationQuerySchema.safeParse({ status: "Active", page: "2", limit: "50" }).success, true);
  assert.equal(reservationQuerySchema.safeParse({ status: "Unknown" }).success, false);
});

test("deal input requires valid CRM references and amounts", () => {
  const validDeal = {
    lead_id: "76c4c6a9-9b15-4f2e-bec0-3bd85af7727e",
    property_id: "1f2c6c79-8df9-4c79-a9a8-19b0f390f0d7",
    amount: 12500000,
    stage: "Negotiation",
  };
  assert.equal(dealSchema.safeParse(validDeal).success, true);
  assert.equal(dealSchema.safeParse({ ...validDeal, amount: -1 }).success, false);
  assert.equal(dealSchema.safeParse({ ...validDeal, stage: "Won" }).success, true);
  assert.equal(dealUpdateSchema.safeParse({ stage: "Booked" }).success, true);
  assert.equal(dealUpdateSchema.safeParse({}).success, false);

  const manualDeal = {
    customer_name: "New customer",
    customer_phone: "+91 98765 43210",
    property_name: "New property",
    property_location: "Porur",
    property_city: "Chennai",
    amount: 12500000,
  };
  assert.equal(dealSchema.safeParse(manualDeal).success, true);
  assert.equal(dealSchema.safeParse({ ...manualDeal, customer_phone: undefined }).success, false);
  assert.equal(dealSchema.safeParse({ amount: 12500000 }).success, false);
  assert.equal(dealQuerySchema.safeParse({
    stage: "Negotiation",
    assigned_to: "809f345d-7dc7-4e16-84d2-8e27dbecf2a0",
    expected_from: "2026-07-01",
    expected_to: "2026-07-31",
    sort_by: "amount",
    sort_order: "asc",
  }).success, true);
});

test("tasks validate title, priority, status, and partial updates", () => {
  const validTask = {
    title: "Call customer",
    priority: "High",
    status: "To do",
    due_date: "2026-08-20",
  };
  assert.equal(taskSchema.safeParse(validTask).success, true);
  assert.equal(taskSchema.safeParse({ ...validTask, priority: "Urgent" }).success, false);
  assert.equal(taskSchema.safeParse({ ...validTask, status: "Accepted" }).success, true);
  assert.equal(taskQuerySchema.safeParse({ status: "Overdue" }).success, true);
  assert.equal(taskUpdateSchema.safeParse({ status: "Completed" }).success, true);
  assert.equal(taskUpdateSchema.safeParse({}).success, false);
  assert.equal(taskNoteSchema.safeParse({ content: "Call tomorrow." }).success, true);
  assert.equal(taskNoteSchema.safeParse({ content: "  " }).success, false);
});

test("calendar events validate Asia/Kolkata time range and updates", () => {
  const event = {
    title: "Property follow-up",
    starts_at: "2026-08-20T10:00:00+05:30",
    ends_at: "2026-08-20T11:00:00+05:30",
    timezone: "Asia/Kolkata",
  };
  assert.equal(calendarEventSchema.safeParse(event).success, true);
  assert.equal(calendarEventSchema.safeParse({ ...event, ends_at: event.starts_at }).success, false);
  assert.equal(calendarEventUpdateSchema.safeParse({ starts_at: "2026-08-20T12:00:00+05:30" }).success, true);
  assert.equal(calendarEventsQuerySchema.safeParse({
    from: "2026-08-20T10:00:00+05:30",
    to: "2026-08-20T09:00:00+05:30",
  }).success, false);
});

test("conversation sync validates message identity, role, and timestamp", () => {
  const parsed = integrationConversationSchema.safeParse({
    schema_version: 1,
    channel: "web",
    customer: { name: "Customer Name", phone: "+91 98765 43210", email: "customer@example.com" },
    enquiry: { category: "general", summary: "Looking for a home", budget: 4500000, requirements: { city: "Chennai" } },
    messages: [{
      id: "agent:message-1",
      role: "customer",
      content: "I am looking in Chennai.",
      channel: "web",
      occurred_at: "2026-01-01T10:00:00Z",
    }],
  });
  assert.equal(parsed.success, true);
  assert.equal(parsed.data.enquiry.budget, 4500000);
});

test("channel conversation sync accepts a stable identity without fabricated contact details", () => {
  const parsed = integrationConversationSchema.safeParse({
    schema_version: 1,
    channel: "telegram",
    customer: { name: "Telegram customer" },
    identity: { channel: "telegram", external_id: "telegram-chat-123" },
    enquiry: { category: "general", summary: "Looking for an apartment", requirements: {} },
    messages: [{
      id: "telegram:update-123",
      role: "customer",
      content: "Looking for an apartment.",
      channel: "telegram",
      occurred_at: "2026-01-01T10:00:00Z",
    }],
  });
  assert.equal(parsed.success, true);
});

test("site visit booking requires an offset-aware date and contact details", () => {
  const parsed = siteVisitSchema.safeParse({
    customer_name: "Customer Name",
    phone: "+91 98765 43210",
    property_id: "76c4c6a9-9b15-4f2e-bec0-3bd85af7727e",
    starts_at: "2026-01-01T10:00:00Z",
    timezone: "Asia/Kolkata",
    source: "AI Agent",
    conversation_id: "agent-conversation-1",
    idempotency_key: "booking-key-123456",
  });
  assert.equal(parsed.success, true);
});

test("booking filters accept the persisted status labels and reject inverted date ranges", () => {
  assert.equal(siteVisitQuerySchema.safeParse({
    status: "Pending Confirmation",
    assigned_to: "76c4c6a9-9b15-4f2e-bec0-3bd85af7727e",
    from: "2026-07-01",
    to: "2026-07-31",
    source: "Telegram",
  }).success, true);
  assert.equal(siteVisitQuerySchema.safeParse({ from: "2026-08-01", to: "2026-07-01" }).success, false);
});

test("CRM email composition validates recipients and bounded content", () => {
  const valid = {
    contact_type: "lead",
    contact_id: "76c4c6a9-9b15-4f2e-bec0-3bd85af7727e",
    recipient_email: " Customer@Example.com ",
    subject: "Viewing details",
    content: "The property is available.",
  };
  const parsed = emailCompositionSchema.safeParse(valid);
  assert.equal(parsed.success, true);
  assert.equal(parsed.data.recipient_email, "customer@example.com");
  assert.equal(emailCompositionSchema.safeParse({
    recipient_email: "manual@example.com",
    subject: "A question",
    content: "A message",
  }).success, true);
  assert.equal(emailCompositionSchema.safeParse({ ...valid, recipient_email: "invalid" }).success, false);
  assert.equal(emailCompositionSchema.safeParse({ ...valid, contact_type: "employee" }).success, false);
});

test("reservations validate CRM links, amounts, dates and lifecycle statuses", () => {
  const reservation = {
    lead_id: "76c4c6a9-9b15-4f2e-bec0-3bd85af7727e",
    property_id: "1f2c6c79-8df9-4c79-a9a8-19b0f390f0d7",
    amount: 250000,
    reservation_date: "2026-08-20",
    expires_on: "2026-08-27",
  };
  assert.equal(reservationSchema.safeParse(reservation).success, true);
  assert.equal(reservationSchema.safeParse({ ...reservation, amount: -1 }).success, false);
  assert.equal(reservationSchema.safeParse({ ...reservation, expires_on: "2026-08-19" }).success, false);
  assert.equal(reservationSchema.safeParse({ ...reservation, status: "Expired" }).success, false);
  assert.equal(reservationUpdateSchema.safeParse({ status: "Confirmed" }).success, true);
  assert.equal(reservationUpdateSchema.safeParse({}).success, false);
});
