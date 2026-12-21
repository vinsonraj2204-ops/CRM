let ioServer = null;

export function setNotificationSocketServer(server) {
  ioServer = server;
}

export function emitNotificationEvent(event, payload) {
  if (!ioServer) return;
  ioServer.to("crm-notification-employees").emit(event, payload);
}

export async function hasOnlineEmployees() {
  if (!ioServer || typeof ioServer.fetchSockets !== "function") return false;
  const sockets = await ioServer.fetchSockets();
  return sockets.some((socket) => ["admin", "employee"].includes(socket.data?.user?.role));
}
