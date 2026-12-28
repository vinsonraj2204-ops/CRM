import type { CalendarItem, CrmNotification } from "./api";

export type DesktopNotificationClickData = {
  notificationId?: string;
  conversationId?: string;
  channel?: string | null;
  calendarDate?: string;
};

export type DesktopNotificationPayload = {
  id: string;
  title: string;
  body: string;
  data: DesktopNotificationClickData;
};

const notificationTitles: Record<CrmNotification["kind"], string> = {
  new_lead: "New lead",
  new_conversation: "New conversation",
  site_visit: "Site visit",
  customer_message: "New customer message",
  property_reservation: "Property reservation",
  customer_assistance: "Customer assistance",
  callback_request: "Callback request",
};

const notificationSummaries: Record<CrmNotification["kind"], string> = {
  new_lead: "A new lead was added.",
  new_conversation: "A new conversation started.",
  site_visit: "A site visit was scheduled.",
  customer_message: "A new message arrived.",
  property_reservation: "A property was reserved.",
  customer_assistance: "A customer needs assistance.",
  callback_request: "A callback was requested.",
};

function oneLine(value: string | null | undefined, fallback: string) {
  const normalized = (value || "")
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, " ")
    .replace(/\+?\d[\d\s().-]{5,}\d/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return normalized || fallback;
}

export function notificationTypeLabel(kind: CrmNotification["kind"]) {
  return notificationTitles[kind];
}

export function shouldShowDesktopNotification(
  isNew: boolean,
  permissionGranted: boolean,
  documentHidden: boolean,
  documentFocused: boolean,
) {
  return isNew && permissionGranted && (documentHidden || !documentFocused);
}

export function createCrmDesktopNotification(item: Pick<CrmNotification, "id" | "kind" | "customer_name" | "conversation_id" | "channel">): DesktopNotificationPayload {
  const customerName = oneLine(item.customer_name, "A customer");
  return {
    id: `crm:${item.id}`,
    title: notificationTitles[item.kind],
    body: `${customerName} · ${notificationSummaries[item.kind]}`,
    data: {
      notificationId: item.id,
      conversationId: item.conversation_id || undefined,
      channel: item.channel,
    },
  };
}

export function createVisitDesktopNotification(item: Pick<CalendarItem, "id" | "starts_at" | "lead_name" | "title">): DesktopNotificationPayload {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(item.starts_at));
  const dateParts = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const customerName = oneLine(item.lead_name || item.title, "A customer");
  return {
    id: `calendar-visit:${item.id}`,
    title: "Upcoming site visit",
    body: `${customerName} · Your visit starts soon.`,
    data: { calendarDate: `${dateParts.year}-${dateParts.month}-${dateParts.day}` },
  };
}
