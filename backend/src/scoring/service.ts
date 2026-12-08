import { computeScore, RULES } from "@vigilpay/shared";
import type { RiskScore, RuleContext, TransactionEvent } from "@vigilpay/shared";
import { getMetrics, recordBroadcast, recordScored } from "../metrics/memory.js";
import { broadcast } from "../stream.js";

export type DashboardEvent = {
  id: string;
  eventId: string;
  score: { eventId: string; totalScore: number; decision: "approve" | "review" | "decline" };
  reasons: string[];
  createdAt: string;
  transaction: Omit<TransactionEvent, "ts" | "geo"> & { ts: string; geo: string };
  rules: Array<{ name: string; score: number; weight: number; detail: string }>;
  latencyMs: number;
};

export type ScoringResult = { dashboardEvent: DashboardEvent; riskScore: RiskScore };
type RecentSignal = { event: TransactionEvent; deviceId: string };

const MAX_EVENTS = 1000;
const recentEvents = new Array<DashboardEvent | undefined>(MAX_EVENTS);
let recentHead = 0;
let recentCount = 0;
const cardSignals = new Map<string, RecentSignal[]>();
const devicesByCard = new Map<string, Set<string>>();

function loadLocalContext(event: TransactionEvent): RuleContext {
  const history = (cardSignals.get(event.cardId) ?? []).filter((signal) => event.ts - signal.event.ts < 60_000);
  return {
    txCountInWindow: history.length,
    cardAvgAmount: history.length ? history.reduce((sum, signal) => sum + signal.event.amount, 0) / history.length : 500,
    lastKnownGeo: history.at(-1)?.event.geo,
    isNewDevice: !devicesByCard.get(event.cardId)?.has(event.deviceId),
    accountAgeDays: 90,
  };
}

export function evaluateTransaction(event: TransactionEvent, context: RuleContext): ScoringResult {
  const riskScore = computeScore(event, context);
  const decision = riskScore.decision === "block" ? "decline" : riskScore.decision === "clear" ? "approve" : "review";
  return {
    riskScore,
    dashboardEvent: {
      id: event.id,
      eventId: event.id,
      score: { eventId: event.id, totalScore: riskScore.totalScore, decision },
      reasons: riskScore.reasons,
      createdAt: new Date(event.ts).toISOString(),
      transaction: {
        ...event,
        ts: new Date(event.ts).toISOString(),
        geo: `${event.geo.lat.toFixed(2)}, ${event.geo.lng.toFixed(2)}`,
      },
      rules: RULES.map((rule) => ({
        name: rule.name,
        score: riskScore.ruleScores[rule.id] ?? 0,
        weight: rule.weight / 100,
        detail: riskScore.ruleScores[rule.id] ? rule.describe(event) : "No signal detected for this transaction.",
      })),
      latencyMs: 0,
    },
  };
}

export function recordIncomingDashboardEvent(dashboardEvent: DashboardEvent) {
  recentEvents[recentHead] = dashboardEvent;
  recentHead = (recentHead + 1) % MAX_EVENTS;
  if (recentCount < MAX_EVENTS) recentCount += 1;
}

export function publishTransaction(result: ScoringResult, receivedAt: number) {
  const latencyMs = Math.max(0, performance.now() - receivedAt);
  result.dashboardEvent.latencyMs = latencyMs;
  recordIncomingDashboardEvent(result.dashboardEvent);
  recordScored(result.riskScore);
  broadcast(result.dashboardEvent);
  recordBroadcast(result.riskScore.eventId, result.riskScore, latencyMs);
  return result.dashboardEvent;
}

export function scoreTransaction(event: TransactionEvent, receivedAt = Date.now()) {
  const context = loadLocalContext(event);
  const result = evaluateTransaction(event, context);
  const history = (cardSignals.get(event.cardId) ?? []).filter((signal) => event.ts - signal.event.ts < 60_000);
  history.push({ event, deviceId: event.deviceId });
  cardSignals.set(event.cardId, history);
  const devices = devicesByCard.get(event.cardId) ?? new Set<string>();
  devices.add(event.deviceId);
  devicesByCard.set(event.cardId, devices);
  return publishTransaction(result, receivedAt);
}

export function getRecentEvents(limit = 100) {
  const count = Math.min(Math.min(Math.max(limit, 1), 250), recentCount);
  const result: DashboardEvent[] = [];
  for (let offset = 1; offset <= count; offset += 1) {
    const index = (recentHead - offset + MAX_EVENTS) % MAX_EVENTS;
    const item = recentEvents[index];
    if (item) result.push(item);
  }
  return result;
}

export { getMetrics };
