import { describe, expect, it, vi } from "vitest";

describe("metrics ring buffers and rolling windows", () => {
  it("handles high-volume events in O(1) time without leaking receivedAt or blocking", async () => {
    vi.resetModules();
    const metricsMod = await import("./memory.js");

    const started = performance.now();
    for (let i = 0; i < 60_000; i += 1) {
      const id = `perf-${i}`;
      metricsMod.markReceived(id, started);
      if (i % 2 === 0) {
        const score = {
          eventId: id,
          ruleScores: {},
          totalScore: i % 20 === 0 ? 80 : 10,
          decision: i % 20 === 0 ? ("block" as const) : ("clear" as const),
          reasons: [],
        };
        metricsMod.recordScored(score);
        metricsMod.recordBroadcast(id, score, (i % 50) + 1);
      }
    }
    const snapshot = metricsMod.getMetrics();
    const elapsedMs = performance.now() - started;

    expect(snapshot.received).toBe(60_000);
    expect(snapshot.receivedLast60s).toBe(60_000);
    expect(snapshot.scored).toBe(30_000);
    expect(snapshot.scoredLast60s).toBe(30_000);
    expect(snapshot.alertsLast60s).toBe(3_000);
    expect(snapshot.p50).toBeGreaterThan(0);
    expect(snapshot.p99).toBeGreaterThanOrEqual(snapshot.p50);
    expect(elapsedMs).toBeLessThan(2_000);
  });
});

