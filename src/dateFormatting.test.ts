import { strict as assert } from "node:assert";
import { test } from "node:test";
import { formatDueDate } from "./dateFormatting.ts";

test("formats date-only due dates without timezone shifts", () => {
  assert.equal(formatDueDate("2026-03-08"), "8 Mar 2026");
});

test("formats full due-date timestamps in India Standard Time", () => {
  assert.equal(formatDueDate("2026-03-07T20:00:00.000Z"), "8 Mar 2026");
});

test("handles missing and malformed due dates", () => {
  assert.equal(formatDueDate(null), "No due date");
  assert.equal(formatDueDate("not-a-date"), "not-a-date");
});
