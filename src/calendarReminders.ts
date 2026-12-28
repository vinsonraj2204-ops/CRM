import type { CalendarItem } from "./api";

export const VISIT_REMINDER_WINDOW_MS = 30 * 60 * 1000;

const reminderEligibleStatuses = new Set([
  "Pending Assignment",
  "Pending Confirmation",
  "Assigned",
  "Rescheduled",
  "Confirmed",
]);

export function isVisitReminderDue(event: CalendarItem, now: number): boolean {
  if (
    event.source_type !== "site_visit"
    || !event.status
    || !reminderEligibleStatuses.has(event.status)
  ) {
    return false;
  }
  const startsAt = Date.parse(event.starts_at);
  const timeUntilStart = startsAt - now;
  return Number.isFinite(startsAt)
    && timeUntilStart > 0
    && timeUntilStart <= VISIT_REMINDER_WINDOW_MS;
}
