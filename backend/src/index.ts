import "dotenv/config";
import express from "express";
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import { eventsRouter } from "./routes/events.js";
import { bindStream, broadcast } from "./stream.js";
import { MEMORY_MODE } from "./config.js";
import { getMetrics } from "./metrics/memory.js";
import { REDIS_QUEUE_CONFIGURED, runConsumerSupervisor, subscribeBroadcast } from "./queue/consumer.js";
import { recordError, recordValidationRejected } from "./metrics/memory.js";
import { adminRouter } from "./routes/admin.js";
import { recordIncomingDashboardEvent } from "./scoring/service.js";

const app = express();
app.set("trust proxy", 1);
const allowedOrigins = new Set(["http://localhost:3000", "http://127.0.0.1:3000", process.env.CORS_ORIGIN].filter((value): value is string => Boolean(value)));
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && allowedOrigins.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type,X-API-Key");
  }
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});
app.use(express.json());
app.use("/events", eventsRouter);
app.use("/admin", adminRouter);
app.get("/health", (_req, res) => res.json({ ok: true, service: "vigilpay-api" }));
app.get("/metrics", (_req, res) => res.json(getMetrics()));
app.use((error: unknown, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (req.method === "POST" && req.path === "/events") recordValidationRejected();
  recordError(error);
  console.error("API request failed:", error);
  return res.status(400).json({ error: "invalid request" });
});

const server = createServer(app);
const wss = new WebSocketServer({ server, path: "/stream" });
wss.on("connection", (socket) => {
  socket.on("message", (data) => {
    try {
      const payload = JSON.parse(data.toString()) as { type?: string; ts?: number };
      if (payload.type !== "ping" || typeof payload.ts !== "number") return;
      socket.send(JSON.stringify({ type: "pong", ts: payload.ts, serverTs: Date.now() }));
    } catch {
      // Ignore non-JSON and non-control messages from clients.
    }
  });
});
bindStream(wss);

if (process.env.RUN_QUEUE_WORKER !== "false" && (MEMORY_MODE || REDIS_QUEUE_CONFIGURED)) {
  void runConsumerSupervisor();
} else if (!MEMORY_MODE && REDIS_QUEUE_CONFIGURED) {
  void subscribeBroadcast((dashboardEvent) => {
    recordIncomingDashboardEvent(dashboardEvent);
    broadcast(dashboardEvent);
  }).catch((error) => {
    console.error("Could not subscribe to worker broadcast channel:", error);
  });
}

const PORT = Number(process.env.PORT || 8080);
server.listen(PORT, "0.0.0.0", () => console.log(`VigilPay API listening on :${PORT}`));
