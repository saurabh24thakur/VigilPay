import { createClient } from "redis";
import { computeScore } from "@vigilpay/shared";
import type { TransactionEvent } from "@vigilpay/shared";
import { MEMORY_MODE } from "../config.js";
import { saveScore, saveEvent, saveAlert } from "../db/postgres.js";
import { loadMemoryContext } from "../db/memory.js";
import { recordError, getReceivedAt, setQueueDepth } from "../metrics/memory.js";
import { consumeMemoryQueue, enqueueMemory } from "./memory.js";
import { evaluateTransaction, publishTransaction } from "../scoring/service.js";

const redis = createClient({ url: process.env.REDIS_URL || "redis://localhost:6379" });
const STREAM = "vigilpay:events";
let redisConnect: Promise<void> | undefined;

async function connectRedis() {
  if (redis.isOpen) return;
  redisConnect ??= redis.connect().then(() => undefined).catch((error: unknown) => {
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
  await connectRedis();
  await redis.xAdd(STREAM, "*", { event: JSON.stringify(event) });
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
        console.log(`[memory-worker] scored ${event.id}: ${result.riskScore.totalScore}`);
      } catch (error) {
        recordError();
        console.error("In-memory worker failed to process event:", error);
      }
    });
    return;
  }

  await connectRedis();
  console.log("VigilPay Redis worker started");
  let lastId = "0-0";
  for (;;) {
    const entries = await redis.xRead([{ key: STREAM, id: lastId }], { COUNT: 100, BLOCK: 1000 });
    if (!entries) continue;
    for (const stream of entries) {
      for (const entry of stream.messages) {
        lastId = entry.id;
        const ev = JSON.parse(entry.message.event as string);
        await saveEvent(ev);
        const score = computeScore(ev, await loadContext(ev));
        await saveScore(score);
        if (score.totalScore >= 60) await saveAlert(score);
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
