import { describe, expect, it, vi } from "vitest";
import type { RiskScore, TransactionEvent } from "@vigilpay/shared";
import {
  createConsumerName,
  processStreamBatch,
  type StreamBatchDeps,
  type StreamEntry,
} from "./consumer.js";
import { evaluateTransaction, publishTransaction } from "../scoring/service.js";

function validEvent(id: string, overrides: Partial<TransactionEvent> = {}): TransactionEvent {
  return {
    id,
    ts: 1_700_000_000_000,
    cardId: `card-${id}`,
    amount: 2_500,
    currency: "INR",
    merchant: "Test Merchant",
    merchantCategory: "retail",
    geo: { lat: 19.076, lng: 72.8777 },
    deviceId: `dev-${id}`,
    ...overrides,
  };
}

function makeDeps(overrides: Partial<StreamBatchDeps> = {}): {
  deps: StreamBatchDeps;
  persistedEvents: Map<string, TransactionEvent>;
  persistedScores: Map<string, RiskScore>;
  dlqCalls: Array<Parameters<StreamBatchDeps["dlq"]>[0]>;
  ackedIds: string[];
  retries: Map<string, number>;
} {
  const persistedEvents = new Map<string, TransactionEvent>();
  const persistedScores = new Map<string, RiskScore>();
  const dlqCalls: Array<Parameters<StreamBatchDeps["dlq"]>[0]> = [];
  const ackedIds: string[] = [];
  const retries = new Map<string, number>();

  const deps: StreamBatchDeps = {
    loadContext: async () => ({
      txCountInWindow: 1,
      cardAvgAmount: 2_000,
      isNewDevice: false,
      accountAgeDays: 30,
    }),
    persistEvent: async (ev) => {
      if (!persistedEvents.has(ev.id)) persistedEvents.set(ev.id, ev);
    },
    persistScore: async (score) => {
      if (!persistedScores.has(score.eventId)) persistedScores.set(score.eventId, score);
    },
    persistAlert: async () => undefined,
    publish: publishTransaction,
    incrementAttempt: async (eventId) => {
      const next = (retries.get(eventId) ?? 0) + 1;
      retries.set(eventId, next);
      return next;
    },
    clearAttempt: async (eventId) => {
      retries.delete(eventId);
    },
    dlq: async (entry) => {
      dlqCalls.push(entry);
    },
    ack: async (ids) => {
      ackedIds.push(...ids);
    },
    recordScoreWindow: async () => undefined,
    reportError: async () => undefined,
    ...overrides,
  };

  return { deps, persistedEvents, persistedScores, dlqCalls, ackedIds, retries };
}

describe("consumer unit tests", () => {
  it("derives unique consumer names per pod hostname across 3 workers and processes entries without duplicates", async () => {
    const names = [
      createConsumerName("vigilpay-worker-pod-a", 101),
      createConsumerName("vigilpay-worker-pod-b", 101),
      createConsumerName("vigilpay-worker-pod-c", 101),
    ];
    expect(new Set(names).size).toBe(3);

    const { deps, persistedEvents, persistedScores, ackedIds } = makeDeps();
    const entries: StreamEntry[] = Array.from({ length: 12 }, (_, idx) => ({
      id: `1700000000000-${idx}`,
      eventJson: JSON.stringify(validEvent(`tx-${idx}`)),
    }));
    // Simulate a consumer-group partition across 3 workers (4 entries each) plus a replayed event
    const shards = [entries.slice(0, 4), entries.slice(4, 8), [...entries.slice(8, 12), { id: "1700000000000-99", eventJson: JSON.stringify(validEvent("tx-0")) }]];
    await Promise.all(shards.map((shard) => processStreamBatch(shard, deps)));

    expect(persistedEvents.size).toBe(12);
    expect(persistedScores.size).toBe(12);
    expect(ackedIds).toHaveLength(13);
  });

  it("routes poison and schema-invalid events directly to DLQ without retrying or crashing", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { deps, persistedEvents, dlqCalls, ackedIds, retries } = makeDeps();

    const batch: StreamEntry[] = [
      { id: "1-0", eventJson: "{not-json" },
      { id: "2-0", eventJson: "null" },
      { id: "3-0", eventJson: JSON.stringify({ id: "bad-1", amount: -5, currency: "USD" }) },
      { id: "4-0", eventJson: JSON.stringify(validEvent("good-1")) },
    ];

    await processStreamBatch(batch, deps);

    expect(dlqCalls).toHaveLength(3);
    expect(dlqCalls.map((call) => call.reason)).toEqual(["invalid", "invalid", "invalid"]);
    expect(dlqCalls.every((call) => call.attempts === 0)).toBe(true);
    expect(dlqCalls[2]?.eventId).toBe("bad-1");
    expect(retries.size).toBe(0);
    expect(persistedEvents.has("good-1")).toBe(true);
    expect(ackedIds).toEqual(["1-0", "2-0", "3-0", "4-0"]);
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("retries transient processing failures up to 3 attempts and then dead-letters", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { deps, dlqCalls, ackedIds, retries } = makeDeps({
      persistScore: async () => {
        throw new Error("postgres connection refused");
      },
    });
    const entry: StreamEntry = { id: "9-0", eventJson: JSON.stringify(validEvent("retry-1")) };

    // Attempt 1 & 2: stays pending (not acked, not in DLQ)
    await processStreamBatch([entry], deps);
    expect(retries.get("retry-1")).toBe(1);
    expect(dlqCalls).toHaveLength(0);
    expect(ackedIds).toHaveLength(0);

    await processStreamBatch([entry], deps);
    expect(retries.get("retry-1")).toBe(2);
    expect(dlqCalls).toHaveLength(0);
    expect(ackedIds).toHaveLength(0);

    // Attempt 3: moved to DLQ, retry counter cleared, and ACKed
    await processStreamBatch([entry], deps);
    expect(dlqCalls).toHaveLength(1);
    expect(dlqCalls[0]).toMatchObject({
      eventId: "retry-1",
      reason: "processing_failed",
      error: "postgres connection refused",
      attempts: 3,
    });
    expect(retries.has("retry-1")).toBe(false);
    expect(ackedIds).toEqual(["9-0"]);
    expect(evaluateTransaction(validEvent("retry-1"), {
      txCountInWindow: 1,
      cardAvgAmount: 2_000,
      isNewDevice: false,
      accountAgeDays: 30,
    }).riskScore.eventId).toBe("retry-1");
    errorSpy.mockRestore();
  });

  it("uses loadContextBatch + persistBatch on the happy path and falls back per-event if batch persist fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { deps, persistedEvents, dlqCalls, ackedIds, retries } = makeDeps();
    const loadContextBatch = vi.fn(async (events: TransactionEvent[]) => events.map(() => ({
      txCountInWindow: 1,
      cardAvgAmount: 2_000,
      isNewDevice: false,
      accountAgeDays: 30,
    })));
    const persistBatch = vi.fn(async (events: TransactionEvent[]) => events.map((ev) => ev.id));
    const clearAttemptBatch = vi.fn(async () => undefined);

    const entries: StreamEntry[] = [
      { id: "10-0", eventJson: JSON.stringify(validEvent("batch-fast-1")) },
      { id: "10-1", eventJson: JSON.stringify(validEvent("batch-fast-2")) },
    ];
    await processStreamBatch(entries, { ...deps, loadContextBatch, persistBatch, clearAttemptBatch }, { clearRetries: true });

    expect(loadContextBatch).toHaveBeenCalledTimes(1);
    expect(persistBatch).toHaveBeenCalledTimes(1);
    expect(clearAttemptBatch).toHaveBeenCalledWith(["batch-fast-1", "batch-fast-2"]);
    expect(ackedIds).toEqual(["10-0", "10-1"]);

    // Fallback path: batch write fails, healthy event still persists while failing event retries
    const failingBatch = vi.fn(async () => {
      throw new Error("batch deadlock");
    });
    const selectivePersist = vi.fn(async (ev: TransactionEvent) => {
      if (ev.id === "bad-row") throw new Error("constraint error");
      persistedEvents.set(ev.id, ev);
    });
    const fallbackEntries: StreamEntry[] = [
      { id: "11-0", eventJson: JSON.stringify(validEvent("ok-row")) },
      { id: "11-1", eventJson: JSON.stringify(validEvent("bad-row")) },
    ];
    await processStreamBatch(fallbackEntries, {
      ...deps,
      loadContextBatch,
      persistBatch: failingBatch,
      persistEvent: selectivePersist,
      clearAttemptBatch,
    });

    expect(persistedEvents.has("ok-row")).toBe(true);
    expect(retries.get("bad-row")).toBe(1);
    expect(dlqCalls).toHaveLength(0);
    expect(ackedIds).toEqual(["10-0", "10-1", "11-0"]);
    errorSpy.mockRestore();
  });
});

