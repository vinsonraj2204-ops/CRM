import assert from "node:assert/strict";
import test from "node:test";
import { isVisitReminderDue, VISIT_REMINDER_WINDOW_MS } from "./calendarReminders.ts";
import type { CalendarItem } from "./api.ts";

const now = Date.parse("2026-03-08T10:00:00.000Z");
const visit = (startsAt: string, status = "Confirmed"): CalendarItem => ({
  id: "visit-1",
  source_type: "site_visit",
  title: "Customer",
  description: "",
  event_type: "Site Visit",
  starts_at: startsAt,
  ends_at: startsAt,
  timezone: "Asia/Kolkata",
  assigned_to: null,
  assigned_to_name: null,
  lead_id: null,
  lead_name: "Customer",
  property_id: null,
  property_name: "Property",
  property_location: null,
  status,
});

test("visit reminders become due at and inside the 30-minute window", () => {
  assert.equal(isVisitReminderDue(
    visit(new Date(now + VISIT_REMINDER_WINDOW_MS).toISOString()),
    now,
  ), true);
  assert.equal(isVisitReminderDue(
    visit(new Date(now + VISIT_REMINDER_WINDOW_MS + 1).toISOString()),
    now,
  ), false);
  assert.equal(isVisitReminderDue(
    visit(new Date(now + VISIT_REMINDER_WINDOW_MS - 1).toISOString()),
    now,
  ), true);
});

test("visit reminders are not due once the visit starts or has passed", () => {
  assert.equal(isVisitReminderDue(visit(new Date(now).toISOString()), now), false);
  assert.equal(isVisitReminderDue(visit(new Date(now - 1).toISOString()), now), false);
});

test("only pending and confirmed site visits qualify for reminders", () => {
  assert.equal(isVisitReminderDue(
    visit(new Date(now + 5 * 60 * 1000).toISOString(), "Pending Confirmation"),
    now,
  ), true);
  assert.equal(isVisitReminderDue(
    visit(new Date(now + 5 * 60 * 1000).toISOString(), "Completed"),
    now,
  ), false);
  assert.equal(isVisitReminderDue({
    ...visit(new Date(now + 5 * 60 * 1000).toISOString()),
    source_type: "calendar_event",
  }, now), false);
});
