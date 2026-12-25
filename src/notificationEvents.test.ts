import assert from "node:assert/strict";
import test from "node:test";
import { collectNewNotifications } from "./notificationEvents.ts";
import { NotificationSoundManager } from "./notificationSoundManager.ts";

test("a new callback request creates one popup candidate and plays once across refreshes", async () => {
  const callback = {
    id: "callback-notification-1",
    kind: "callback_request",
    viewed_at: null,
    acknowledged_at: null,
  };
  const seenIds = new Set<string>();
  const playedIds: string[] = [];
  const soundManager = new NotificationSoundManager(null, {
    fallbackPlayer: () => {
      playedIds.push(callback.id);
      return () => undefined;
    },
  });
  soundManager.setFallbackEnabled(true);
  soundManager.setReady(true);

  soundManager.playOnce(callback.id, 0.6);
  const firstRefresh = collectNewNotifications([callback], seenIds);
  firstRefresh.newItems.forEach((item) => soundManager.playOnce(item.id, 0.6));
  assert.deepEqual(firstRefresh.newAlerts, [callback]);
  assert.deepEqual(playedIds, [callback.id]);

  const secondRefresh = collectNewNotifications([callback], seenIds);
  secondRefresh.newItems.forEach((item) => soundManager.playOnce(item.id, 0.6));
  assert.deepEqual(secondRefresh.newAlerts, []);
  assert.deepEqual(playedIds, [callback.id]);

  soundManager.destroy();
});
