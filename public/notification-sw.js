const DATABASE_NAME = "shinecorex-desktop-notifications";
const STORE_NAME = "shown-events";

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE_NAME, { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Could not open notification storage."));
  });
}

async function claimEvent(id) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    const store = transaction.objectStore(STORE_NAME);
    let claimed = false;
    const lookup = store.get(id);
    lookup.onsuccess = () => {
      if (lookup.result) return;
      store.add({ id, createdAt: Date.now() });
      claimed = true;
    };
    transaction.oncomplete = () => {
      database.close();
      resolve(claimed);
    };
    transaction.onerror = () => {
      database.close();
      reject(transaction.error || new Error("Could not save notification state."));
    };
    transaction.onabort = () => {
      database.close();
      reject(transaction.error || new Error("Could not save notification state."));
    };
  });
}

async function releaseEvent(id) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).delete(id);
    transaction.oncomplete = () => {
      database.close();
      resolve();
    };
    transaction.onerror = () => {
      database.close();
      reject(transaction.error || new Error("Could not release notification state."));
    };
  });
}

self.addEventListener("message", (event) => {
  const message = event.data;
  if (!message || message.type !== "SHOW_CRM_NOTIFICATION") return;

  event.waitUntil((async () => {
    const notification = message.notification;
    if (
      !notification
      || typeof notification.id !== "string"
      || typeof notification.title !== "string"
      || typeof notification.body !== "string"
    ) return;

    let claimed = false;
    try {
      claimed = await claimEvent(notification.id);
      if (!claimed) return;
      await self.registration.showNotification(notification.title.slice(0, 80), {
        body: notification.body.slice(0, 180),
        icon: "/shinecorex-logo.png",
        badge: "/assets/branding/browser-favicon-2048px.png",
        tag: `shinecorex-${notification.id}`,
        renotify: false,
        silent: true,
        data: notification.data || {},
      });
    } catch (error) {
      if (claimed) {
        try {
          await releaseEvent(notification.id);
        } catch (releaseError) {
          console.error("Could not release failed desktop notification.", releaseError);
        }
      }
      console.error("Could not show desktop notification.", error);
    }
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const data = event.notification.data || {};
    const target = new URL("/", self.location.origin);
    if (data.calendarDate) {
      target.searchParams.set("desktop_calendar_date", data.calendarDate);
    } else {
      if (data.conversationId) target.searchParams.set("conversation_id", data.conversationId);
      if (data.channel) target.searchParams.set("desktop_channel", data.channel);
      if (data.notificationId) target.searchParams.set("desktop_notification_id", data.notificationId);
    }

    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const existing = windows.find((client) => new URL(client.url).origin === self.location.origin);
    if (existing) {
      try {
        const navigated = await existing.navigate(target.href);
        if (navigated) {
          await navigated.focus();
          return;
        }
      } catch (error) {
        console.error("Could not navigate the open CRM window from its desktop notification.", error);
      }
      try {
        await existing.focus();
      } catch (error) {
        console.error("Could not focus the open CRM window from its desktop notification.", error);
      }
    }
    await self.clients.openWindow(target.href);
  })());
});
