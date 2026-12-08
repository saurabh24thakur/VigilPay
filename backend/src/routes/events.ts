import { Router } from "express";
import { parseTransactionEvent } from "@vigilpay/shared";
import { MEMORY_MODE } from "../config.js";
import { markReceived, recordError, recordValidationRejected } from "../metrics/memory.js";
import { enqueue, REDIS_QUEUE_CONFIGURED } from "../queue/consumer.js";
import { requireApiKey } from "../security/auth.js";
import { checkIpRateLimit } from "../security/rate-limit.js";
import { getMetrics, getRecentEvents, scoreTransaction } from "../scoring/service.js";

export const eventsRouter = Router();

/** GET /events returns the latest scored events for dashboard hydration. */
eventsRouter.get("/", (req, res) => {
  const limit = Number(req.query.limit ?? 100);
  res.json({ events: getRecentEvents(Number.isFinite(limit) ? limit : 100), metrics: getMetrics() });
});

eventsRouter.get("/metrics", (_req, res) => res.json(getMetrics()));

/** POST /events authenticates, rate-limits, validates, and queues a transaction event. */
eventsRouter.post("/", requireApiKey, async (req, res) => {
  try {
    const ip = req.ip || req.socket.remoteAddress || "unknown";
    const rateLimit = await checkIpRateLimit(ip);
    res.setHeader("X-RateLimit-Limit", String(rateLimit.limit));
    res.setHeader("X-RateLimit-Remaining", String(rateLimit.remaining));
    if (!rateLimit.allowed) {
      res.setHeader("Retry-After", String(rateLimit.resetSeconds));
      return res.status(429).json({
        error: "rate limit exceeded",
        limit: rateLimit.limit,
        windowSeconds: rateLimit.resetSeconds,
      });
    }
  } catch (error) {
    recordError(error);
    return res.status(503).json({ error: "rate limiter unavailable" });
  }

  const parsed = parseTransactionEvent(req.body);
  if (!parsed.ok) {
    recordValidationRejected();
    recordError(new Error(`Rejected invalid transaction event payload: ${JSON.stringify(parsed.issues)}`));
    return res.status(400).json({ error: "invalid event payload", issues: parsed.issues });
  }

  const event = parsed.value;
  const receivedAt = markReceived(event.id);
  if (MEMORY_MODE || REDIS_QUEUE_CONFIGURED) {
    try {
      await enqueue(event);
      return res.status(202).json({ accepted: true, id: event.id, queued: true });
    } catch (error) {
      recordError(error);
      console.error("Could not enqueue event:", error);
      return res.status(500).json({ error: "could not enqueue event" });
    }
  }
  try {
    const scored = scoreTransaction(event, receivedAt);
    return res.status(202).json({ accepted: true, id: event.id, score: scored.score });
  } catch (error) {
    recordError(error);
    console.error("Could not score event:", error);
    return res.status(500).json({ error: "could not score event" });
  }
});
