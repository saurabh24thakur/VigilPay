import { afterEach, describe, expect, it, vi } from "vitest";
import type { RiskScore, TransactionEvent } from "@vigilpay/shared";

function makeEvent(id: string, amount = 1_000): TransactionEvent {
  return {
    id,
    ts: 1_700_000_000_000,
    cardId: `card-${id}`,
    amount,
    currency: "INR",
    merchant: "Test Store",
    merchantCategory: "retail",
    geo: { lat: 19.076, lng: 72.8777 },
    deviceId: `dev-${id}`,
  };
}

function makeScore(eventId: string, totalScore: number): RiskScore {
  return {
    eventId,
    ruleScores: totalScore >= 75 ? { velocity: 30, amount: 25, geo: 20 } : {},
    totalScore,
    decision: totalScore >= 75 ? "block" : totalScore >= 40 ? "review" : "clear",
    reasons: totalScore >= 75 ? ["High risk"] : [],
  };
}

describe("saveBatch batch-flush logic", () => {
  afterEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
    delete process.env.MEMORY_MODE;
  });

  it("flushes events, scores, and threshold alerts idempotently in MEMORY_MODE", async () => {
    process.env.MEMORY_MODE = "true";
    const { saveBatch } = await import("./postgres.js");
    const memory = await import("./memory.js");
    memory.events.clear();
    memory.scores.clear();
    memory.alerts.clear();

    const ev1 = makeEvent("batch-1");
    const ev2 = makeEvent("batch-2");
    const sc1 = makeScore("batch-1", 20);
    const sc2 = makeScore("batch-2", 85);

    const inserted = await saveBatch([ev1, ev2, ev1], [sc1, sc2, sc1]);
    expect(inserted).toEqual(["batch-1", "batch-2"]);
    expect(memory.events.size).toBe(2);
    expect(memory.scores.size).toBe(2);
    expect(memory.alerts.size).toBe(1);
    expect(memory.alerts.has("batch-2")).toBe(true);
  });

  it("throws if events and scores lengths differ", async () => {
    process.env.MEMORY_MODE = "true";
    const { saveBatch } = await import("./postgres.js");
    await expect(saveBatch([makeEvent("mismatch-1")], [])).rejects.toThrow("Event and score batch sizes differ");
  });

  it("wraps Postgres batch flush in BEGIN/COMMIT and rolls back on failure", async () => {
    process.env.MEMORY_MODE = "false";
    const query = vi.fn(async (sql: string) => {
      if (sql.startsWith("INSERT INTO transaction_event")) {
        return { rows: [{ id: "pg-1" }, { id: "pg-2" }] };
      }
      return { rows: [] };
    });
    const release = vi.fn();
    vi.doMock("pg", () => ({
      Pool: class {
        connect = vi.fn(async () => ({ query, release }));
        query = vi.fn();
      },
    }));

    const { saveBatch } = await import("./postgres.js");
    const inserted = await saveBatch(
      [makeEvent("pg-1"), makeEvent("pg-2")],
      [makeScore("pg-1", 10), makeScore("pg-2", 90)],
    );

    expect(inserted).toEqual(["pg-1", "pg-2"]);
    expect(query.mock.calls.map((c) => c[0])).toEqual([
      "BEGIN",
      expect.stringContaining("INSERT INTO transaction_event"),
      expect.stringContaining("INSERT INTO risk_score"),
      expect.stringContaining("INSERT INTO alert"),
      "COMMIT",
    ]);
    expect(release).toHaveBeenCalledTimes(1);

    // Verify rollback when an insert throws
    query.mockImplementationOnce(async () => ({ rows: [] })) // BEGIN
      .mockImplementationOnce(async () => {
        throw new Error("db write failed");
      });
    await expect(saveBatch([makeEvent("pg-3")], [makeScore("pg-3", 10)])).rejects.toThrow("db write failed");
    expect(query).toHaveBeenCalledWith("ROLLBACK");
    expect(release).toHaveBeenCalledTimes(2);
  });
});

