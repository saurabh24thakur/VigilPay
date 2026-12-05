import { createClient } from "redis";
import { computeScore } from "@vigilpay/shared";
import type { TransactionEvent } from "@vigilpay/shared";
import { MEMORY_MODE } from "../config.js";
import { saveScore, saveEvent, saveAlert } from "../db/postgres.js";
import { loadMemoryContext } from "../db/memory.js";
import { recordError, getReceivedAt, setQueueDepth } from "../metrics/memory.js";
import { consumeMemoryQueue, enqueueMemory } from "./memory.js";
import { evaluateTransaction, publishTransaction } from "../scoring/service.js";

type RedisClient = ReturnType<typeof createClient>;
let redis: RedisClient | undefined;
const STREAM = "vigilpay:events";
let redisConnect: Promise<void> | undefined;
let memoryEventsProcessed = 0;

const restUrl = process.env.UPSTASH_REDIS_REST_URL;
const restToken = process.env.UPSTASH_REDIS_REST_TOKEN;
const hasUpstashRest = Boolean(restUrl || restToken);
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
  if (MEMORY_MODE) {
    enqueueMemory(event as TransactionEvent);
    return;
  }
  if (hasUpstashRest) {
    await upstashCommand<string>("XADD", STREAM, "*", "event", JSON.stringify(event));
    return;
  }
  await connectRedis();
  await getRedisClient().xAdd(STREAM, "*", { event: JSON.stringify(event) });
}

/** Consume the stream, score each event, persist, and emit alerts. */
export async function runConsumer() {
  if (MEMORY_MODE) {
    console.log("VigilPay in-memory worker started");
    await consumeMemoryQueue(async (event) => {
      try {
        const receivedAt = getReceivedAt(event.id);
        const result = evaluateTransaction(event, loadMemoryContext(event));
        await saveEvent(event);
        await saveScore(result.riskScore);
        if (result.riskScore.totalScore >= 60) await saveAlert(result.riskScore);
        publishTransaction(result, receivedAt);
        memoryEventsProcessed += 1;
        if (memoryEventsProcessed === 1 || memoryEventsProcessed % 1000 === 0) {
          console.log(`[memory-worker] processed=${memoryEventsProcessed} latestScore=${result.riskScore.totalScore}`);
        }
      } catch (error) {
        recordError();
        console.error("In-memory worker failed to process event:", error);
      }
    });
    return;
  }

  if (hasUpstashRest) {
    console.log("VigilPay Upstash REST Streams worker started");
    let lastId = "0-0";
    for (;;) {
      try {
        // REST supports XREAD but not its blocking form, so poll briefly when idle.
        const entries = await upstashCommand<Array<[string, Array<[string, string[]]>]> | null>(
          "XREAD", "COUNT", "100", "STREAMS", STREAM, lastId,
        );
        if (!entries?.length) {
          await new Promise((resolve) => setTimeout(resolve, 150));
          continue;
        }
        for (const [, messages] of entries) {
          for (const [id, fields] of messages) {
            const eventJson = fields[fields.indexOf("event") + 1];
            if (!eventJson) {
              lastId = id;
              continue;
            }
            const event = JSON.parse(eventJson) as TransactionEvent;
            await saveEvent(event);
            const score = computeScore(event, await loadContext(event));
            await saveScore(score);
            if (score.totalScore >= 60) await saveAlert(score);
            // Advance only after persistence succeeds, so transient DB errors retry this entry.
            lastId = id;
          }
        }
      } catch (error) {
        recordError();
        console.error("Upstash Streams worker failed; retrying:", error);
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
    }
  }

  await connectRedis();
  const client = getRedisClient();
  console.log("VigilPay Redis worker started");
  let lastId = "0-0";
  for (;;) {
    const entries = await client.xRead([{ key: STREAM, id: lastId }], { COUNT: 100, BLOCK: 1000 });
    if (!entries) continue;
    for (const stream of entries) {
      for (const entry of stream.messages) {
        const ev = JSON.parse(entry.message.event as string);
        await saveEvent(ev);
        const score = computeScore(ev, await loadContext(ev));
        await saveScore(score);
        if (score.totalScore >= 60) await saveAlert(score);
        lastId = entry.id;
      }
    }
  }
}

async function loadContext(ev: any) {
  // TODO: read velocity counter, card average, last geo from Redis/Postgres.
  return {
    txCountInWindow: 0, cardAvgAmount: 5_000, isNewDevice: false, accountAgeDays: 90,
  };
}
