import { describe, expect, it } from "vitest";
import { ALERT_THRESHOLD, MAX_SCORE, computeScore, haversine } from "./rules.js";
import { parseTransactionEvent } from "./validation.js";
import type { RuleContext, TransactionEvent } from "./types.js";

function makeEvent(overrides: Partial<TransactionEvent> = {}): TransactionEvent {
  return {
    id: "tx-1",
    ts: new Date(2026, 0, 15, 14, 0, 0).getTime(), // 14:00 local time (on-hours)
    cardId: "card-1",
    amount: 1_500,
    currency: "INR",
    merchant: "Mumbai Mart",
    merchantCategory: "retail",
    geo: { lat: 19.076, lng: 72.8777 },
    deviceId: "dev-1",
    ...overrides,
  };
}

function makeContext(overrides: Partial<RuleContext> = {}): RuleContext {
  return {
    txCountInWindow: 1,
    cardAvgAmount: 2_000,
    lastKnownGeo: { lat: 19.076, lng: 72.8777 },
    isNewDevice: false,
    accountAgeDays: 90,
    ...overrides,
  };
}

describe("rules engine", () => {
  it("clears a normal on-hours transaction with no risk signals", () => {
    const score = computeScore(makeEvent(), makeContext());
    expect(score.totalScore).toBe(0);
    expect(score.decision).toBe("clear");
    expect(score.reasons).toEqual([]);
  });

  it("fires individual rules and escalates to review/block thresholds", () => {
    const reviewScore = computeScore(
      makeEvent({ amount: 12_000 }), // > 3x 2000 -> +25
      makeContext({ isNewDevice: true }), // +15
    );
    expect(reviewScore.ruleScores).toEqual({ amount: 25, newDevice: 15 });
    expect(reviewScore.totalScore).toBe(40);
    expect(reviewScore.decision).toBe("review");

    const blockScore = computeScore(
      makeEvent({
        ts: new Date(2026, 0, 15, 2, 30, 0).getTime(), // off-hours
        amount: 150_000,
        merchantCategory: "crypto",
        geo: { lat: 28.6139, lng: 77.209 }, // Delhi vs Mumbai (> 500km)
      }),
      makeContext({
        txCountInWindow: 10,
        isNewDevice: true,
        accountAgeDays: 2,
      }),
    );
    // All 6 rules sum to 30+25+20+15+15+10 = 115, capped at MAX_SCORE (100)
    expect(blockScore.totalScore).toBe(MAX_SCORE);
    expect(blockScore.totalScore).toBeGreaterThanOrEqual(ALERT_THRESHOLD);
    expect(blockScore.decision).toBe("block");
    expect(Object.keys(blockScore.ruleScores)).toHaveLength(6);
  });

  it("computes haversine distance accurately between Mumbai and Delhi", () => {
    const distanceKm = haversine({ lat: 19.076, lng: 72.8777 }, { lat: 28.6139, lng: 77.209 });
    expect(distanceKm).toBeGreaterThan(1_100);
    expect(distanceKm).toBeLessThan(1_200);
  });
});

describe("parseTransactionEvent validation", () => {
  it("accepts a valid INR transaction event", () => {
    const result = parseTransactionEvent(makeEvent());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.currency).toBe("INR");
      expect(result.value.amount).toBe(1_500);
    }
  });

  it("rejects non-INR currency, non-positive amounts, invalid geo, and non-objects", () => {
    expect(parseTransactionEvent(null).ok).toBe(false);
    expect(parseTransactionEvent([]).ok).toBe(false);

    const invalid = parseTransactionEvent({
      id: "",
      cardId: "card-1",
      amount: -10,
      currency: "USD",
      merchant: "",
      merchantCategory: "retail",
      deviceId: "dev-1",
      ts: 0,
      geo: { lat: 120, lng: -200 },
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      const fields = invalid.issues.map((issue) => issue.field);
      expect(fields).toContain("id");
      expect(fields).toContain("amount");
      expect(fields).toContain("currency");
      expect(fields).toContain("merchant");
      expect(fields).toContain("ts");
      expect(fields).toContain("geo.lat");
      expect(fields).toContain("geo.lng");
    }
  });
});

