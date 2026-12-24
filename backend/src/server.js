import { createServer } from "node:http";
import jwt from "jsonwebtoken";
import { Server as SocketIoServer } from "socket.io";
import { app } from "./app.js";
import { config } from "./config.js";
import { pool } from "./db/pool.js";
import { getActiveUser, ensureBootstrapAdmin } from "./services/userService.js";
import {
  dispatchAllPendingTelegramSiteVisitNotifications,
  dispatchAllPendingTelegramTeamSiteVisitNotifications,
} from "./services/telegramBookingService.js";
import { dispatchPendingTelegramHandoffUpdates } from "./services/communicationService.js";
import { dispatchPendingCallbackAssignmentEmails } from "./services/callbackAssignmentService.js";
import { retryGmailInboxSync } from "./services/gmailInboxService.js";
import { setNotificationSocketServer } from "./services/notificationSocket.js";
import { telegramWebhookSupervisor } from "./services/telegramWebhookStartupService.js";

await ensureBootstrapAdmin();
app.set("trust proxy", 1);
const server = createServer(app);
const io = new SocketIoServer(server, {
  cors: {
    origin: config.corsOrigins,
    methods: ["GET", "POST"],
  },
});
io.use(async (socket, next) => {
  try {
    const token = socket.handshake.auth?.token;
    if (typeof token !== "string" || !token) throw new Error("Missing token.");
    const claims = jwt.verify(token, config.jwtSecret);
    if (!claims || typeof claims !== "object" || typeof claims.sub !== "string") {
      throw new Error("Invalid token claims.");
    }
    const user = await getActiveUser(claims.sub);
    if (!user || !["admin", "employee"].includes(user.role)) {
      throw new Error("Inactive CRM user.");
    }
    socket.data.user = user;
    next();
  } catch {
    next(new Error("UNAUTHORIZED"));
  }
});
io.on("connection", (socket) => {
  socket.join("crm-notification-employees");
});
setNotificationSocketServer(io);

server.listen(config.port, "0.0.0.0", () => {
  console.log(`ShinecoreX API listening on port ${config.port}`);
  telegramWebhookSupervisor.start();
});

let dispatchingSiteVisitNotifications = false;
async function retryPendingSiteVisitNotifications() {
  if (dispatchingSiteVisitNotifications) return;
  dispatchingSiteVisitNotifications = true;
  try {
    await dispatchAllPendingTelegramSiteVisitNotifications();
  } catch (error) {
    console.error("Pending site-visit Telegram notifications could not be retried.", {
      errorCode: error?.code || error?.name || "TELEGRAM_DELIVERY_FAILED",
    });
  }
  try {
    await dispatchAllPendingTelegramTeamSiteVisitNotifications();
  } catch (error) {
    console.error("Pending Website AI Agent Telegram booking notifications could not be retried.", {
      errorCode: error?.code || error?.name || "TELEGRAM_DELIVERY_FAILED",
    });
  } finally {
    dispatchingSiteVisitNotifications = false;
  }
}
const siteVisitNotificationRetry = setInterval(() => {
  void retryPendingSiteVisitNotifications();
}, 60_000);
siteVisitNotificationRetry.unref();
void retryPendingSiteVisitNotifications();

let dispatchingTelegramHandoffUpdates = false;
async function retryPendingTelegramHandoffUpdates() {
  if (dispatchingTelegramHandoffUpdates) return;
  dispatchingTelegramHandoffUpdates = true;
  try {
    await dispatchPendingTelegramHandoffUpdates();
  } catch (error) {
    console.error("Pending Telegram handoff status updates could not be dispatched.", {
      errorCode: error?.code || error?.name || "TELEGRAM_DELIVERY_FAILED",
    });
  } finally {
    dispatchingTelegramHandoffUpdates = false;
  }
}
const telegramHandoffUpdates = setInterval(() => {
  void retryPendingTelegramHandoffUpdates();
}, 30_000);
telegramHandoffUpdates.unref();
void retryPendingTelegramHandoffUpdates();

let dispatchingCallbackAssignmentEmails = false;
async function retryPendingCallbackAssignmentEmails() {
  if (dispatchingCallbackAssignmentEmails) return;
  dispatchingCallbackAssignmentEmails = true;
  try {
    await dispatchPendingCallbackAssignmentEmails();
  } catch (error) {
    console.error("Pending HAVEN callback assignment emails could not be dispatched.", {
      errorCode: error?.code || error?.name || "EMAIL_DELIVERY_FAILED",
    });
  } finally {
    dispatchingCallbackAssignmentEmails = false;
  }
}
const callbackAssignmentEmailRetry = setInterval(() => {
  void retryPendingCallbackAssignmentEmails();
}, 30_000);
callbackAssignmentEmailRetry.unref();
void retryPendingCallbackAssignmentEmails();

let synchronizingGmailInbox = false;
async function retryGmailInbox() {
  if (synchronizingGmailInbox) return;
  synchronizingGmailInbox = true;
  try {
    const result = await retryGmailInboxSync();
    if (result && (result.imported > 0 || result.history_expired_recovered)) {
      console.info("Gmail inbox synchronization completed.", {
        imported: result.imported,
        duplicates: result.duplicates,
        ignored: result.ignored,
        historyExpiredRecovered: result.history_expired_recovered,
      });
    }
  } catch (error) {
    console.error("Gmail inbox synchronization failed.", {
      errorCode: error?.code || error?.name || "GMAIL_SYNC_FAILED",
      httpStatus: error?.status || null,
    });
  } finally {
    synchronizingGmailInbox = false;
  }
}
const gmailInboxSync = setInterval(() => {
  void retryGmailInbox();
}, 60_000);
gmailInboxSync.unref();
void retryGmailInbox();

async function shutdown(signal) {
  console.log(`${signal} received; closing API server.`);
  telegramWebhookSupervisor.stop();
  clearInterval(siteVisitNotificationRetry);
  clearInterval(telegramHandoffUpdates);
  clearInterval(gmailInboxSync);
  io.close(async () => {
    await pool.end();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000).unref();
}

process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));
