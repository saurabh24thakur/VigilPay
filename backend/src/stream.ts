import type { WebSocketServer } from "ws";

let streamServer: WebSocketServer | undefined;

export function bindStream(server: WebSocketServer) {
  streamServer = server;
}

export function broadcast(payload: unknown) {
  if (!streamServer) return;
  const message = JSON.stringify(payload);
  for (const client of streamServer.clients) {
    if (client.readyState === 1) client.send(message);
  }
}

export function getWsClientCount() {
  return streamServer?.clients.size ?? 0;
}

export function hasWsServer() {
  return Boolean(streamServer);
}
