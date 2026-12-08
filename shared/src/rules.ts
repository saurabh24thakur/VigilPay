import { TransactionEvent, RuleContext, RuleId, RiskScore, ALERT_THRESHOLD, REVIEW_THRESHOLD, MAX_SCORE } from "./types.js";

export interface RuleDef {
  id: RuleId;
  name: string;
  weight: number;
  evaluate: (ev: TransactionEvent, ctx: RuleContext) => boolean;
  describe: (ev: TransactionEvent) => string;
}

export const VELOCITY_WINDOW_MS = 60 * 1_000;
export const VELOCITY_THRESHOLD = 8;
export const AMOUNT_RATIO = 4;
export const AMOUNT_ABSOLUTE_CAP = 100_000;
export const GEO_THRESHOLD_KM = 800;
export const NEW_ACCOUNT_AGE_DAYS = 7;
export const DEFAULT_CARD_AVERAGE = 5_000;
export const HIGH_RISK_MCC = new Set(["gift_cards", "crypto", "gambling", "wire_transfer"]);

/** The six deterministic rules from the PRD (section 6). */
export const RULES: RuleDef[] = [
  {
    id: "velocity",
    name: "Velocity",
    weight: 30,
    evaluate: (_ev, ctx) => ctx.txCountInWindow > VELOCITY_THRESHOLD,
    describe: () => `More than ${VELOCITY_THRESHOLD} transactions in the 1-minute window`,
  },
  {
    id: "amount",
    name: "Amount",
    weight: 25,
    evaluate: (ev, ctx) => ev.amount > ctx.cardAvgAmount * AMOUNT_RATIO || ev.amount > AMOUNT_ABSOLUTE_CAP,
    describe: (ev) => `Amount ${ev.amount} exceeds ${AMOUNT_RATIO}x card average or the 100k cap`,
  },
  {
    id: "geo",
    name: "Geo mismatch",
    weight: 25,
    evaluate: (ev, ctx) => {
      if (!ctx.lastKnownGeo) return false;
      const d = haversine(ev.geo, ctx.lastKnownGeo);
      return (ctx.distanceKm ?? d) > GEO_THRESHOLD_KM;
    },
    describe: () => `Transaction far from last-known location`,
  },
  {
    id: "newDevice",
    name: "New device / account",
    weight: 15,
    evaluate: (_ev, ctx) => ctx.isNewDevice || ctx.accountAgeDays < NEW_ACCOUNT_AGE_DAYS,
    describe: (_ev) => `New device or account younger than 7 days`,
  },
  {
    id: "timeOfDay",
    name: "Time-of-day",
    weight: 15,
    evaluate: (ev, ctx) => {
      const hour = new Date(ev.ts).getHours();
      const offHours = hour < 6 || hour >= 22;
      return offHours && HIGH_RISK_MCC.has(ev.merchantCategory);
    },
    describe: (ev) => `Off-hours transaction at a high-risk merchant (${ev.merchantCategory})`,
  },
  {
    id: "merchantCategory",
    name: "Merchant category",
    weight: 15,
    evaluate: (ev) => HIGH_RISK_MCC.has(ev.merchantCategory),
    describe: (ev) => `High-risk merchant category: ${ev.merchantCategory}`,
  },
];

export function haversine(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const la1 = (a.lat * Math.PI) / 180;
  const la2 = (b.lat * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Score an event against the rules. Deterministic and explainable. */
export function computeScore(ev: TransactionEvent, ctx: RuleContext): RiskScore {
  const ruleScores: Partial<Record<RuleId, number>> = {};
  const reasons: string[] = [];
  let total = 0;
  for (const rule of RULES) {
    if (rule.evaluate(ev, ctx)) {
      ruleScores[rule.id] = rule.weight;
      reasons.push(rule.describe(ev));
      total += rule.weight;
    }
  }
  const totalScore = Math.min(total, MAX_SCORE);
  const decision = totalScore >= ALERT_THRESHOLD ? "block" : totalScore >= REVIEW_THRESHOLD ? "review" : "clear";
  return { eventId: ev.id, ruleScores, totalScore, decision, reasons };
}

export { ALERT_THRESHOLD, REVIEW_THRESHOLD, MAX_SCORE };
