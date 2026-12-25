type NotificationRefreshItem = {
  id: string;
  kind: string;
  viewed_at?: string | null;
};

const toastNotificationKinds = new Set([
  "customer_assistance",
  "site_visit",
  "customer_message",
  "callback_request",
]);

export function collectNewNotifications<T extends NotificationRefreshItem>(
  notifications: readonly T[],
  seenIds: Set<string>,
) {
  const newItems = notifications.filter((item) => !seenIds.has(item.id));
  newItems.forEach((item) => seenIds.add(item.id));
  const newAlerts = newItems.filter((item) => (
    !item.viewed_at && toastNotificationKinds.has(item.kind)
  ));
  return { newItems, newAlerts };
}
