import { createClient } from "redis";
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { ALERT_THRESHOLD } from "@vigilpay/shared";
import type { TransactionEvent } from "@vigilpay/shared";
import { MEMORY_MODE } from "../config.js";
import { saveBatch, saveScore, saveEvent, saveAlert } from "../db/postgres.js";
import { loadMemoryContext } from "../db/memory.js";
import { createRedisContextLoader } from "../db/redis-context.js";
import { getMetrics, recordConsumed, recordDropped, recordError, recordProduced, getHealthState, ensureReceived, setActiveWorkers, recordRedisDataPath } from "../metrics/memory.js";
import { consumeMemoryQueue, enqueueMemory } from "./memory.js";
import { evaluateTransaction, publishTransaction } from "../scoring/service.js";

type RedisClient = ReturnType<typeof createClient>;
let redis: RedisClient | undefined;
export const STREAM = process.env.WORKER_STREAM || "vigilpay:events";
const STREAM_BATCH_SIZE = 500;
export const GROUP = process.env.WORKER_GROUP || "vigilpay:workers";
export function createConsumerName(host: string, pid: number) {
  return `${host}-worker-${pid}`;
}
export const consumerName = createConsumerName(process.env.HOSTNAME || process.env.COMPUTERNAME || hostname(), process.pid);
const OPS_PREFIX = STREAM === "vigilpay:events" && GROUP === "vigilpay:workers"
  ? "vigilpay:ops"
  : `${STREAM}:${GROUP}:ops`;
const WORKER_CONSUMED = `${OPS_PREFIX}:worker:consumed`;
const WORKER_ERRORS = `${OPS_PREFIX}:worker:errors`;
const WORKER_RECENT_ERRORS = `${OPS_PREFIX}:worker:recent-errors`;
const WORKER_SCORED_WINDOW = `${OPS_PREFIX}:{window}:scored`;
const WORKER_ALERTS_WINDOW = `${OPS_PREFIX}:{window}:alerts`;
const RECORD_SCORE_WINDOW_LUA = `
local now = tonumber(ARGV[1])
local cutoff = now - 60000
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', cutoff)
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', cutoff)
for index = 2, #ARGV, 2 do
  local eventId = ARGV[index]
  local isAlert = ARGV[index + 1]
  redis.call('ZADD', KEYS[1], 'NX', now, eventId)
  if isAlert == '1' then redis.call('ZADD', KEYS[2], 'NX', now, eventId) end
end
redis.call('PEXPIRE', KEYS[1], 120000)
redis.call('PEXPIRE', KEYS[2], 120000)
return 1
`;
let redisConnect: Promise<void> | undefined;
let memoryEventsProcessed = 0;

const restUrl = process.env.UPSTASH_REDIS_REST_URL;
const restToken = process.env.UPSTASH_REDIS_REST_TOKEN;
// Prefer a configured native Redis URL, which also makes local Redis override
// stale Upstash credentials left in a developer's .env file.
const hasUpstashRest = !process.env.REDIS_URL && Boolean(restUrl || restToken);
export const REDIS_QUEUE_CONFIGURED = hasUpstashRest || Boolean(process.env.REDIS_URL);

async function upstashCommand<T>(...command: Array<string | number>): Promise<T> {
  if (!restUrl || !restToken) throw new Error("Upstash REST credentials are not configured");
  const response = await fetch(restUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${restToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
  });
  const body = await response.json() as { result?: T; error?: string };
  if (!response.ok || body.error) {
    throw new Error(`Upstash Redis command failed: ${body.error ?? response.statusText}`);
  }
  return body.result as T;
}

const loadRedisContext = createRedisContextLoader(async (script, keys, args) => {
  const started = performance.now();
  try {
    if (hasUpstashRest) return await upstashCommand("EVAL", script, keys.length, ...keys, ...args);
    await connectRedis();
    return await getRedisClient().eval(script, { keys, arguments: args });
  } finally {
    recordRedisDataPath(performance.now() - started);
  }
}, async (commands) => {
  const started = performance.now();
  try {
  if (hasUpstashRest) {
    if (!restUrl || !restToken) throw new Error("Upstash REST credentials are not configured");
    const response = await fetch(`${restUrl.replace(/\/$/, "")}/pipeline`, {
      method: "POST",
      headers: { Authorization: `Bearer ${restToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(commands.map(({ script, keys, args }) => ["EVAL", script, String(keys.length), ...keys, ...args])),
    });
    const results = await response.json() as Array<{ result?: unknown; error?: string }>;
    if (!response.ok || !Array.isArray(results)) throw new Error(`Upstash Redis pipeline failed: ${response.statusText}`);
    const failure = results.find((item) => item.error);
    if (failure?.error) throw new Error(`Upstash Redis pipeline command failed: ${failure.error}`);
    return results.map((item) => item.result);
  }
  await connectRedis();
  const client = getRedisClient();
  // node-redis batches commands issued in the same event-loop tick while Redis
  // executes the Lua scripts in stream order.
  return Promise.all(commands.map(({ script, keys, args }) => client.eval(script, { keys, arguments: args })));
  } finally {
    recordRedisDataPath(performance.now() - started);
  }
});

type QueueHealth = { depth: number; consumerLag: number; produced: number; consumed: number; receivedLast60s: number; scoredLast60s: number; alertsLast60s: number; activeWorkers: number; redis: { status: string; latencyMs: number | null }; workerErrors: number; recentErrors: Array<{ ts: string; message: string; stack: string | null }> };
const queueTotalsSamples: Array<{ at: number; produced: number; consumed: number }> = [];

function withQueueWindow(health: Omit<QueueHealth, "receivedLast60s" | "scoredLast60s" | "alertsLast60s">, scoredLast60s?: number, alertsLast60s = 0): QueueHealth {
  const now = Date.now();
  queueTotalsSamples.push({ at: now, produced: health.produced, consumed: health.consumed });
  const cutoff = now - 60_000;
  while (queueTotalsSamples.length > 2 && queueTotalsSamples[1].at <= cutoff) queueTotalsSamples.shift();
  const baseline = queueTotalsSamples[0];
  return {
    ...health,
    receivedLast60s: baseline ? Math.max(0, health.produced - baseline.produced) : 0,
    scoredLast60s: scoredLast60s ?? (baseline ? Math.max(0, health.consumed - baseline.consumed) : 0),
    alertsLast60s,
  };
}

async function readScoringWindow(now = Date.now()) {
  const cutoff = String(now - 60_000);
  if (hasUpstashRest) {
    const [scored, alerts] = await upstashPipeline([
      ["ZCOUNT", WORKER_SCORED_WINDOW, cutoff, "+inf"],
      ["ZCOUNT", WORKER_ALERTS_WINDOW, cutoff, "+inf"],
    ]);
    return { scored: Number(scored) || 0, alerts: Number(alerts) || 0 };
  }
  const client = getRedisClient();
  const [scored, alerts] = await Promise.all([
    client.zCount(WORKER_SCORED_WINDOW, cutoff, "+inf"),
    client.zCount(WORKER_ALERTS_WINDOW, cutoff, "+inf"),
  ]);
  return { scored, alerts };
}

function parseWorkerErrors(values: string[]) {
  return values.flatMap((value) => {
    try {
      const error = JSON.parse(value) as { ts?: string; message?: string; stack?: string | null };
      return error.message ? [{ ts: error.ts ?? new Date().toISOString(), message: error.message, stack: error.stack ?? null }] : [];
    } catch {
      return [];
    }
  });
}

function redisGroupDepth(groups: unknown): number {
  if (!Array.isArray(groups)) return 0;
  for (const group of groups) {
    const fields = new Map<string, unknown>();
    if (Array.isArray(group)) {
      for (let index = 0; index + 1 < group.length; index += 2) {
        fields.set(String(group[index]), group[index + 1]);
      }
    } else if (group instanceof Map) {
      for (const [key, value] of group) fields.set(String(key), value);
    } else if (group && typeof group === "object") {
      for (const [key, value] of Object.entries(group)) fields.set(key, value);
    }
    if (fields.get("name") === GROUP) {
      return Math.max(0, Number(fields.get("pending") ?? 0) + Number(fields.get("lag") ?? 0));
    }
  }
  return 0;
}

function activeRedisConsumers(consumers: unknown, activeWithinMs = 30_000): number {
  if (!Array.isArray(consumers)) return 0;
  return consumers.reduce((active, consumer) => {
    const fields = new Map<string, unknown>();
    if (Array.isArray(consumer)) {
      for (let index = 0; index + 1 < consumer.length; index += 2) {
        fields.set(String(consumer[index]), consumer[index + 1]);
      }
    } else if (consumer instanceof Map) {
      for (const [key, value] of consumer) fields.set(String(key), value);
    } else if (consumer && typeof consumer === "object") {
      for (const [key, value] of Object.entries(consumer)) fields.set(key, value);
    }
    return Number(fields.get("idle")) <= activeWithinMs ? active + 1 : active;
  }, 0);
}

export async function getQueueHealth(): Promise<QueueHealth> {
  const local = getHealthState();
  if (MEMORY_MODE) {
    const configured = hasUpstashRest || Boolean(process.env.REDIS_URL);
    let redis = { status: "in-memory", latencyMs: null as number | null };
    if (configured) redis = await pingRedis();
    const metrics = getMetrics();
    return withQueueWindow({
      depth: Math.max(0, local.produced - local.consumed),
      consumerLag: Math.max(0, local.produced - local.consumed),
      produced: local.produced,
      consumed: local.consumed,
      activeWorkers: local.activeWorkers,
      redis,
      workerErrors: 0,
      recentErrors: [],
    }, metrics.scoredLast60s, metrics.alertsLast60s);
  }

  try {
    if (hasUpstashRest) {
      const redis = await pingRedis();
      if (redis.status !== "connected") throw new Error("Redis ping failed");
      const [groupInfo, consumersRaw, consumedRaw, errorsRaw, recentRaw] = await Promise.all([
        upstashCommand<unknown>("XINFO", "GROUPS", STREAM),
        upstashCommand<unknown>("XINFO", "CONSUMERS", STREAM, GROUP),
        upstashCommand<string | null>("GET", WORKER_CONSUMED),
        upstashCommand<string | null>("GET", WORKER_ERRORS),
        upstashCommand<string[]>("LRANGE", WORKER_RECENT_ERRORS, "0", "19"),
      ]);
      const consumed = Number(consumedRaw) || 0;
      const depth = redisGroupDepth(groupInfo);
      const produced = consumed + depth;
      const scoringWindow = await readScoringWindow();
      return withQueueWindow({
        depth,
        consumerLag: depth,
        produced,
        consumed,
        activeWorkers: activeRedisConsumers(consumersRaw),
        redis,
        workerErrors: Number(errorsRaw) || 0,
        recentErrors: parseWorkerErrors(recentRaw ?? []),
      }, scoringWindow.scored, scoringWindow.alerts);
    }

    await connectRedis();
    const client = getRedisClient();
    const started = performance.now();
    await client.ping();
    const redis = { status: "connected", latencyMs: Number((performance.now() - started).toFixed(2)) };
    const [groups, consumersRaw, consumedRaw, errorsRaw, recentRaw] = await Promise.all([
      client.sendCommand(["XINFO", "GROUPS", STREAM]),
      client.sendCommand(["XINFO", "CONSUMERS", STREAM, GROUP]),
      client.get(WORKER_CONSUMED),
      client.get(WORKER_ERRORS),
      client.lRange(WORKER_RECENT_ERRORS, 0, 19),
    ]);
    const consumed = Number(consumedRaw) || 0;
    const depth = redisGroupDepth(groups);
    const produced = consumed + depth;
    const scoringWindow = await readScoringWindow();
    return withQueueWindow({
      depth,
      consumerLag: depth,
      produced,
      consumed,
      activeWorkers: activeRedisConsumers(consumersRaw),
      redis,
      workerErrors: Number(errorsRaw) || 0,
      recentErrors: parseWorkerErrors(recentRaw ?? []),
    }, scoringWindow.scored, scoringWindow.alerts);
  } catch (error) {
    const redis = await pingRedis();
    const normalized = error instanceof Error ? error : new Error(String(error));
    const scoringWindow = redis.status === "connected"
      ? await readScoringWindow().catch(() => ({ scored: 0, alerts: 0 }))
      : { scored: 0, alerts: 0 };
    return withQueueWindow({
      depth: Math.max(0, local.produced - local.consumed),
      consumerLag: Math.max(0, local.produced - local.consumed),
      produced: local.produced,
      consumed: local.consumed,
      activeWorkers: local.activeWorkers,
      redis,
      workerErrors: 1,
      recentErrors: [{ ts: new Date().toISOString(), message: normalized.message, stack: normalized.stack ?? null }],
    }, scoringWindow.scored, scoringWindow.alerts);
  }
}
async function pingRedis() {
  if (MEMORY_MODE && !hasUpstashRest && !process.env.REDIS_URL) return { status: "in-memory", latencyMs: null as number | null };
  const started = performance.now();
  try {
    if (hasUpstashRest) await upstashCommand<string>("PING");
    else {
      await connectRedis();
      await getRedisClient().ping();
    }
    return { status: "connected", latencyMs: Number((performance.now() - started).toFixed(2)) };
  } catch {
    return { status: "error", latencyMs: Number((performance.now() - started).toFixed(2)) };
  }
}

async function markBatchConsumed(ids: string[]) {
  if (!ids.length) return;
  let acknowledged = 0;
  if (hasUpstashRest) {
    acknowledged = await upstashCommand<number>("XACK", STREAM, GROUP, ...ids);
    if (acknowledged > 0) await upstashPipeline([["INCRBY", WORKER_CONSUMED, acknowledged]]);
  } else if (redis?.isOpen) {
    acknowledged = await redis.xAck(STREAM, GROUP, ids);
    if (acknowledged > 0) await redis.incrBy(WORKER_CONSUMED, acknowledged);
  }
  for (let index = 0; index < acknowledged; index += 1) recordConsumed();
}

async function recordBatchScoreWindow(batch: Array<{ event: TransactionEvent; result: ReturnType<typeof evaluateTransaction> }>) {
  if (!batch.length) return;
  const args = [String(Date.now()), ...batch.flatMap(({ event, result }) => [event.id, result.riskScore.totalScore >= ALERT_THRESHOLD ? "1" : "0"])];
  if (hasUpstashRest) {
    await upstashCommand("EVAL", RECORD_SCORE_WINDOW_LUA, 2, WORKER_SCORED_WINDOW, WORKER_ALERTS_WINDOW, ...args);
    return;
  }
  await connectRedis();
  await getRedisClient().eval(RECORD_SCORE_WINDOW_LUA, { keys: [WORKER_SCORED_WINDOW, WORKER_ALERTS_WINDOW], arguments: args });
}

async function upstashPipeline(commands: Array<Array<string | number>>) {
  if (!restUrl || !restToken) throw new Error("Upstash REST credentials are not configured");
  const response = await fetch(`${restUrl.replace(/\/$/, "")}/pipeline`, {
    method: "POST",
    headers: { Authorization: `Bearer ${restToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(commands),
  });
  const results = await response.json() as Array<{ result?: unknown; error?: string }>;
  if (!response.ok || !Array.isArray(results)) throw new Error(`Upstash Redis pipeline failed: ${response.statusText}`);
  const failure = results.find((item) => item.error);
  if (failure?.error) throw new Error(`Upstash Redis pipeline command failed: ${failure.error}`);
  return results.map((item) => item.result);
}

async function reportWorkerError(error: unknown) {
  recordError(error);
  const normalized = error instanceof Error ? error : new Error(String(error));
  if (normalized.message.includes("max requests limit exceeded")) return;
  const value = JSON.stringify({ ts: new Date().toISOString(), message: normalized.message, stack: normalized.stack ?? null });
  try {
    if (hasUpstashRest) {
      await upstashCommand<number>("INCR", WORKER_ERRORS);
      await upstashCommand<number>("LPUSH", WORKER_RECENT_ERRORS, value);
      await upstashCommand<number>("LTRIM", WORKER_RECENT_ERRORS, "0", "19");
    } else if (redis?.isOpen) {
      await redis.incr(WORKER_ERRORS);
      await redis.lPush(WORKER_RECENT_ERRORS, value);
      await redis.lTrim(WORKER_RECENT_ERRORS, 0, 19);
    }
  } catch {
    // Keep the worker alive when Redis is also unavailable.
  }
}

function isUpstashQuotaExceeded(error: unknown) {
  return error instanceof Error && error.message.includes("max requests limit exceeded");
}

function getRedisClient() {
  redis ??= createClient({ url: process.env.REDIS_URL || "redis://localhost:6379" });
  return redis;
}

async function connectRedis() {
  const client = getRedisClient();
  if (client.isOpen) return;
  redisConnect ??= client.connect().then(() => undefined).catch((error: unknown) => {
    redisConnect = undefined;
    throw error;
  });
  await redisConnect;
}

/** Push an event onto the queue (called by the ingestion route). */
export async function enqueue(event: unknown) {
  try {
    if (MEMORY_MODE) {
      enqueueMemory(event as TransactionEvent);
      recordProduced();
      return;
    }
    if (hasUpstashRest) {
      await upstashCommand<string>("XADD", STREAM, "*", "event", JSON.stringify(event));
      recordProduced();
      return;
    }
    await connectRedis();
    await getRedisClient().xAdd(STREAM, "*", { event: JSON.stringify(event) });
    recordProduced();
  } catch (error) {
    recordDropped();
    throw error;
  }
}

type StreamEntry = { id: string; eventJson: string };

async function ensureStreamGroup() {
  try {
    if (hasUpstashRest) await upstashCommand("XGROUP", "CREATE", STREAM, GROUP, "0", "MKSTREAM");
    else await getRedisClient().xGroupCreate(STREAM, GROUP, "0", { MKSTREAM: true });
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes("BUSYGROUP")) throw error;
  }
}

function parseUpstashEntries(response: unknown): StreamEntry[] {
  if (!Array.isArray(response)) return [];
  const entries: StreamEntry[] = [];
  for (const stream of response as Array<[string, Array<[string, string[]]>]>) {
    for (const [id, fields] of stream[1]) {
      const eventIndex = fields.indexOf("event");
      if (eventIndex >= 0 && fields[eventIndex + 1]) entries.push({ id, eventJson: fields[eventIndex + 1] });
    }
  }
  return entries;
}

async function readStreamBatch(): Promise<StreamEntry[]> {
  if (hasUpstashRest) {
    const result = await upstashCommand<unknown>("XREADGROUP", "GROUP", GROUP, consumerName, "COUNT", String(STREAM_BATCH_SIZE), "STREAMS", STREAM, ">");
    return parseUpstashEntries(result);
  }
  const result = await getRedisClient().xReadGroup(GROUP, consumerName, [{ key: STREAM, id: ">" }], { COUNT: STREAM_BATCH_SIZE, BLOCK: 200 });
  return (result ?? []).flatMap((stream) => stream.messages.flatMap((message) => {
    const eventJson = message.message.event;
    return typeof eventJson === "string" ? [{ id: message.id, eventJson }] : [];
  }));
}

async function claimAbandonedBatch(): Promise<StreamEntry[]> {
  const result = hasUpstashRest
    ? await upstashCommand<unknown>("XAUTOCLAIM", STREAM, GROUP, consumerName, "30000", "0-0", "COUNT", String(STREAM_BATCH_SIZE))
    : await getRedisClient().sendCommand(["XAUTOCLAIM", STREAM, GROUP, consumerName, "30000", "0-0", "COUNT", String(STREAM_BATCH_SIZE)]);
  if (!Array.isArray(result) || !Array.isArray(result[1])) return [];
  return parseUpstashEntries([[STREAM, result[1] as Array<[string, string[]]>]]);
}

async function processStreamBatch(entries: StreamEntry[]) {
  if (!entries.length) return;
  const events = entries.map(({ eventJson }) => JSON.parse(eventJson) as TransactionEvent);
  const contexts = await loadRedisContext.batch(events);
  const batch = events.map((event, index) => ({
    id: entries[index].id,
    event,
    result: evaluateTransaction(event, contexts[index]),
    receivedAt: ensureReceived(event.id),
  }));
  const insertedIds = new Set(await saveBatch(batch.map((item) => item.event), batch.map((item) => item.result.riskScore)));
  await recordBatchScoreWindow(batch);
  // Acknowledge exactly this committed batch so failures remain pending for retry.
  // Redis XACK requires the individual stream IDs; it does not ack a cumulative range.
  await markBatchConsumed(batch.map((item) => item.id));
  for (const item of batch) {
    if (insertedIds.delete(item.event.id)) publishTransaction(item.result, item.receivedAt);
  }
}

/** Keep transient Redis/bootstrap failures from taking down the API process. */
export async function runConsumerSupervisor() {
  let retryDelayMs = 1_000;
  for (;;) {
    try {
      await runConsumer();
      console.error("Queue worker returned unexpectedly; restarting it");
    } catch (error) {
      if (isUpstashQuotaExceeded(error)) {
        recordError(error);
        console.error("Redis worker suspended: Upstash request quota is exhausted. Set REDIS_URL to a reachable native Redis and restart the process.");
        return;
      }
      recordError(error);
      console.error(`Queue worker failed; retrying in ${retryDelayMs}ms:`, error);
    }
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    retryDelayMs = Math.min(retryDelayMs * 2, 60_000);
  }
}

/** Consume the stream, score each event, persist, and emit alerts. */
export async function runConsumer() {
  if (MEMORY_MODE) {
    console.log("VigilPay in-memory worker started");
    setActiveWorkers(1);
    await consumeMemoryQueue(async (event) => {
      try {
        const receivedAt = ensureReceived(event.id);
        const result = evaluateTransaction(event, loadMemoryContext(event));
        await saveEvent(event);
        await saveScore(result.riskScore);
        if (result.riskScore.totalScore >= ALERT_THRESHOLD) await saveAlert(result.riskScore);
        publishTransaction(result, receivedAt);
        recordConsumed();
        memoryEventsProcessed += 1;
        if (memoryEventsProcessed === 1 || memoryEventsProcessed % 1000 === 0) {
          console.log(`[memory-worker] processed=${memoryEventsProcessed} latestScore=${result.riskScore.totalScore}`);
        }
      } catch (error) {
        recordError(error);
        console.error("In-memory worker failed to process event:", error);
      }
    });
    return;
  }

  if (hasUpstashRest) {
    console.log("VigilPay Upstash REST Streams worker started");
    await ensureStreamGroup();
    let lastClaimAt = 0;
    for (;;) {
      try {
        let entries: StreamEntry[] = [];
        if (Date.now() - lastClaimAt >= 15_000) {
          lastClaimAt = Date.now();
          entries = await claimAbandonedBatch();
        }
        if (!entries.length) entries = await readStreamBatch();
        if (!entries.length) {
          await new Promise((resolve) => setTimeout(resolve, 1_000));
          continue;
        }
        await processStreamBatch(entries);
      } catch (error) {
        if (isUpstashQuotaExceeded(error)) throw error;
        await reportWorkerError(error);
        console.error("Upstash Streams worker failed; retrying:", error);
        await new Promise((resolve) => setTimeout(resolve, 5_000));
      }
    }
  }

  await connectRedis();
  const client = getRedisClient();
  console.log("VigilPay Redis worker started");
  await ensureStreamGroup();
  let lastClaimAt = 0;
  for (;;) {
    try {
      let entries: StreamEntry[] = [];
      if (Date.now() - lastClaimAt >= 15_000) {
        lastClaimAt = Date.now();
        entries = await claimAbandonedBatch();
      }
      if (!entries.length) entries = await readStreamBatch();
      if (!entries.length) continue;
      await processStreamBatch(entries);
    } catch (error) {
      if (isUpstashQuotaExceeded(error)) throw error;
      await reportWorkerError(error);
      console.error("Redis Streams worker failed; retrying:", error);
      await new Promise((resolve) => setTimeout(resolve, 5_000));
    }
  }
}
