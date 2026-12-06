import "dotenv/config";
import "dotenv/config";
import express from "express";
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import { eventsRouter } from "./routes/events.js";
import { bindStream } from "./stream.js";
import { MEMORY_MODE } from "./config.js";
import { getMetrics } from "./metrics/memory.js";
import { REDIS_QUEUE_CONFIGURED, runConsumer } from "./queue/consumer.js";
import { recordError, recordValidationRejected } from "./metrics/memory.js";
import { adminRouter } from "./routes/admin.js";

const app = express();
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
bindStream(wss);

if (MEMORY_MODE || REDIS_QUEUE_CONFIGURED) {
  void runConsumer().catch((error: unknown) => {
    console.error("Queue worker stopped:", error);
    process.exitCode = 1;
  });
}

const PORT = Number(process.env.PORT || 8080);
server.listen(PORT, "0.0.0.0", () => console.log(`VigilPay API listening on :${PORT}`));
