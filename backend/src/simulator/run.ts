import "dotenv/config";
import { generateEvent, TARGET_ANOMALY_RATE } from "./generate.js";

const configuredTps = Number(process.env.TPS || 1000);
const TPS = Number.isFinite(configuredTps) && configuredTps > 0 ? configuredTps : 125;
const URL = process.env.API_URL || "http://localhost:8080/events";
const API_KEY = process.env.API_KEY || "dev-key";
const configuredBatchSize = Number(process.env.BATCH_SIZE);
const BATCH_SIZE = Number.isFinite(configuredBatchSize) && configuredBatchSize > 0
  ? Math.floor(configuredBatchSize)
  : Math.max(1, Math.min(50, Math.ceil(TPS / 10)));
const configuredMaxEvents = Number(process.env.MAX_EVENTS);
const MAX_EVENTS = Number.isFinite(configuredMaxEvents) && configuredMaxEvents > 0 ? Math.floor(configuredMaxEvents) : 0;

let accepted = 0;
let rejected = 0;
let attempts = 0;
let latestFailure = "";

async function main() {
  console.log(`VigilPay simulator: target=${TPS} events/sec batch=${BATCH_SIZE} -> ${URL}; target synthetic anomaly rate ${(TARGET_ANOMALY_RATE * 100).toFixed(1)}%`);
  let lastReportAt = Date.now();
  let lastReportAttempts = 0;

  for (;;) {
    const remaining = MAX_EVENTS ? MAX_EVENTS - attempts : BATCH_SIZE;
    if (MAX_EVENTS && remaining <= 0) break;
    const batchCount = Math.min(BATCH_SIZE, remaining);
    const batchStartedAt = Date.now();
    const events = Array.from({ length: batchCount }, generateEvent);
    const results = await Promise.all(events.map(async (event) => {
      try {
        const response = await fetch(URL, {
          method: "POST",
          headers: { "content-type": "application/json", "x-api-key": API_KEY },
          body: JSON.stringify(event),
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) {
          const detail = (await response.text()).slice(0, 240);
          throw new Error(`HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
        }
        return { accepted: true as const };
      } catch (error) {
        return { accepted: false as const, message: error instanceof Error ? error.message : String(error) };
      }
    }));

    attempts += batchCount;
    accepted += results.filter((result) => result.accepted).length;
    const failures = results.filter((result): result is { accepted: false; message: string } => !result.accepted);
    rejected += failures.length;
    if (failures.length) latestFailure = failures[failures.length - 1]!.message;

    const now = Date.now();
    if (now - lastReportAt >= 1_000 || (MAX_EVENTS && attempts >= MAX_EVENTS)) {
      const elapsedSec = Math.max((now - lastReportAt) / 1000, 0.001);
      const actualTps = Math.round((attempts - lastReportAttempts) / elapsedSec);
      console.log(`[simulator] accepted=${accepted} rejected=${rejected} actual=${actualTps} events/sec${latestFailure ? ` lastError="${latestFailure}"` : ""}`);
      lastReportAt = now;
      lastReportAttempts = attempts;
    }

    const targetBatchMs = batchCount * 1000 / TPS;
    const remainingDelay = targetBatchMs - (Date.now() - batchStartedAt);
    if (remainingDelay > 0 && !(MAX_EVENTS && attempts >= MAX_EVENTS)) {
      await new Promise((resolve) => setTimeout(resolve, remainingDelay));
    }
  }

  console.log(`[simulator] finished accepted=${accepted} rejected=${rejected} attempted=${attempts}`);
}
main();
