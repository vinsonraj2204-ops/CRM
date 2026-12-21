import assert from "node:assert/strict";
import test from "node:test";
import {
  getConversationScrollAction,
  isNearBottom,
  mergeConversationMessages,
  reconcileOptimisticMessage,
} from "./conversationMessages.ts";

const message = (id, role, content, occurred_at) => ({
  id,
  role,
  sender_name: role === "employee" ? "Vinson" : "Haven",
  content,
  occurred_at,
  delivery_status: "sent",
});

test("detects whether the conversation is within the latest-message threshold", () => {
  assert.equal(isNearBottom({ scrollHeight: 1000, scrollTop: 836, clientHeight: 100 }), true);
  assert.equal(isNearBottom({ scrollHeight: 1000, scrollTop: 800, clientHeight: 100 }), false);
});

test("follows only a new message when already at the bottom", () => {
  assert.equal(getConversationScrollAction("3", "2", true), "follow");
  assert.equal(getConversationScrollAction("3", "2", false), "show-jump");
  assert.equal(getConversationScrollAction("3", "3", true), "none");
});

test("merges polled messages once and keeps them chronologically ordered", () => {
  const first = message("1", "customer", "Hello", "2026-01-03T10:00:00Z");
  const second = message("2", "employee", "Hi", "2026-01-03T10:01:00Z");
  const merged = mergeConversationMessages([second], [first, second]);
  assert.deepEqual(merged.map(({ id }) => id), ["1", "2"]);
});

test("replaces an optimistic employee message with its saved database row", () => {
  const optimistic = message("local-1", "employee", "Hi", "2026-01-03T10:01:00Z");
  const persisted = message("2", "employee", "Hi", "2026-01-03T10:01:01Z");
  const merged = reconcileOptimisticMessage([optimistic, persisted], optimistic.id, persisted);
  assert.deepEqual(merged.map(({ id }) => id), ["2"]);
});

test("does not collapse separate messages just because their content matches", () => {
  const first = message("2", "employee", "Hi", "2026-01-03T10:01:00Z");
  const second = message("3", "employee", "Hi", "2026-01-03T10:02:00Z");
  assert.equal(mergeConversationMessages([first], [second]).length, 2);
});
