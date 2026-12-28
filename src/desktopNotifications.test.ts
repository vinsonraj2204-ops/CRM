import assert from "node:assert/strict";
import test from "node:test";
import { createCrmDesktopNotification, shouldShowDesktopNotification } from "./desktopNotifications.ts";

test("desktop notifications show only for new items while hidden or unfocused", () => {
  assert.equal(shouldShowDesktopNotification(true, true, true, false), true);
  assert.equal(shouldShowDesktopNotification(true, true, false, false), true);
  assert.equal(shouldShowDesktopNotification(true, true, false, true), false);
  assert.equal(shouldShowDesktopNotification(false, true, true, false), false);
  assert.equal(shouldShowDesktopNotification(true, false, true, false), false);
});

test("desktop notification content omits contact and message details", () => {
  const notificationData = {
    id: "notification-1",
    kind: "customer_message",
    customer_name: "Priya Shah +91 98765 43210 private@example.test",
    conversation_id: "conversation-1",
    channel: "live_chat",
    phone: "+91 98765 43210",
    email: "private@example.test",
    body: "A private customer message",
  } as const;
  const notification = createCrmDesktopNotification(notificationData);
  assert.equal(notification.title, "New customer message");
  assert.equal(notification.body, "Priya Shah · A new message arrived.");
  assert.equal(notification.body.includes("98765"), false);
  assert.equal(notification.body.includes("private@example.test"), false);
  assert.equal(notification.body.includes("private customer message"), false);
});
