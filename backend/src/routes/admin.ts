import { Router } from "express";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { pingPostgres } from "../db/postgres.js";
import { getHealthState, getMetrics } from "../metrics/memory.js";
import { DLQ_STREAM, getDlqEntries, getQueueHealth } from "../queue/consumer.js";
import { getWsClientCount } from "../stream.js";
import { MEMORY_MODE } from "../config.js";

export const adminRouter = Router();

const eventLoopDelay = monitorEventLoopDelay({ resolution: 20 });
eventLoopDelay.enable();

adminRouter.get("/status", async (_req, res) => {
  const [queue, postgres] = await Promise.all([getQueueHealth(), pingPostgres()]);
  const metrics = getMetrics();
  const health = getHealthState();
  const recentErrors = [...queue.recentErrors, ...health.recentErrors]
    .sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts))
    .filter((error, index, all) => all.findIndex((item) => item.ts === error.ts && item.message === error.message) === index)
    .slice(0, 20);

  res.json({
    queue: {
      depth: queue.depth,
      consumerLag: queue.consumerLag,
      produced: queue.produced,
      consumed: queue.consumed,
    },
    counters: {
      received: queue.receivedLast60s,
      scored: queue.scoredLast60s,
      alerts: MEMORY_MODE ? metrics.alertsLast60s : queue.alertsLast60s,
      dropped: health.dropped,
      validationRejected: health.validationRejected,
      errors: metrics.errors + queue.workerErrors,
    },
    connections: {
      redis: { ...queue.redis, measurement: "PING" },
      redisDataPath: metrics.redisDataPath,
      postgres,
      wsClients: getWsClientCount(),
    },
    latency: { p50: metrics.p50, p95: metrics.p95, p99: metrics.p99 },
    system: {
      uptimeSec: Math.floor(process.uptime()),
      eventLoopLagMs: Number.isFinite(eventLoopDelay.mean) ? Number((eventLoopDelay.mean / 1e6).toFixed(2)) : 0,
      activeWorkers: queue.activeWorkers,
    },
    recentErrors,
  });
  eventLoopDelay.reset();
});

adminRouter.get("/dlq", async (req, res) => {
  try {
    const rawLimit = Number(req.query.limit ?? 50);
    const limit = Number.isFinite(rawLimit) ? rawLimit : 50;
    const entries = await getDlqEntries(limit);
    res.json({ stream: DLQ_STREAM, count: entries.length, entries });
  } catch (error) {
    res.status(503).json({
      error: "could not inspect dead-letter queue",
      detail: error instanceof Error ? error.message : String(error),
    });
  }
});
