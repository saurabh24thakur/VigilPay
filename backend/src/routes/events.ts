import { Router } from "express";
import type { TransactionEvent } from "@vigilpay/shared";
import { MEMORY_MODE } from "../config.js";
import { markReceived, recordError, recordValidationRejected } from "../metrics/memory.js";
import { enqueue, REDIS_QUEUE_CONFIGURED } from "../queue/consumer.js";
import { getMetrics, getRecentEvents, scoreTransaction } from "../scoring/service.js";

export const eventsRouter = Router();

const API_KEY = process.env.API_KEY || "dev-key";

/** GET /events returns the latest scored events for dashboard hydration. */
eventsRouter.get("/", (req, res) => {
  const limit = Number(req.query.limit ?? 100);
  res.json({ events: getRecentEvents(Number.isFinite(limit) ? limit : 100), metrics: getMetrics() });
});

eventsRouter.get("/metrics", (_req, res) => res.json(getMetrics()));

/** POST /events scores and broadcasts a synthetic transaction event. */
eventsRouter.post("/", async (req, res) => {
  if (req.headers["x-api-key"] !== API_KEY) {
    recordError(new Error("Invalid API key on event ingestion"));
    return res.status(401).json({ error: "invalid api key" });
  }
  const input = req.body as Record<string, unknown> | undefined;
  const timestamp = typeof input?.ts === "string" ? Date.parse(input.ts) : input?.ts;
  const geo = input?.geo as TransactionEvent["geo"] | undefined;
  if (
    !input || typeof input.id !== "string" || typeof input.cardId !== "string" ||
    typeof input.amount !== "number" || !Number.isFinite(input.amount) ||
    typeof timestamp !== "number" || !Number.isFinite(timestamp) ||
    typeof input.currency !== "string" || typeof input.merchant !== "string" ||
    typeof input.merchantCategory !== "string" || typeof input.deviceId !== "string" ||
    !geo || typeof geo.lat !== "number" || typeof geo.lng !== "number" ||
    !Number.isFinite(geo.lat) || !Number.isFinite(geo.lng)
  ) {
    recordValidationRejected();
    recordError(new Error("Rejected invalid transaction event payload"));
    return res.status(400).json({ error: "invalid event payload" });
  }
  const event: TransactionEvent = {
    id: input.id as string,
    ts: timestamp as number,
    cardId: input.cardId as string,
    amount: input.amount as number,
    currency: input.currency as string,
    merchant: input.merchant as string,
    merchantCategory: input.merchantCategory as string,
    geo,
    deviceId: input.deviceId as string,
  };
  const receivedAt = markReceived(event.id);
  if (MEMORY_MODE || REDIS_QUEUE_CONFIGURED) {
    try {
      await enqueue(event);
      return res.status(202).json({ accepted: true, id: event.id, queued: true });
    } catch (error) {
      recordError(error);
      console.error("Could not enqueue in-memory event:", error);
      return res.status(500).json({ error: "could not enqueue event" });
    }
  }
  try {
    const scored = scoreTransaction(event, receivedAt);
    if (REDIS_QUEUE_CONFIGURED) {
      await enqueue(event);
    }
    return res.status(202).json({ accepted: true, id: event.id, score: scored.score });
  } catch (error) {
    recordError(error);
    console.error("Could not score event:", error);
    return res.status(500).json({ error: "could not score event" });
  }
});
