import type { RiskScore, RuleContext, TransactionEvent } from "@vigilpay/shared";

export const events = new Map<string, TransactionEvent>();
export const scores = new Map<string, RiskScore>();
export const alerts = new Map<string, RiskScore>();
const velocityCounts = new Map<string, number>();
const cardTimestamps = new Map<string, number[]>();
const amountStats = new Map<string, { sum: number; count: number }>();
const latestByCard = new Map<string, TransactionEvent>();
const devicesByCard = new Map<string, Set<string>>();

export function saveMemoryEvent(event: TransactionEvent) {
  if (events.has(event.id)) return;
  events.set(event.id, event);
  const stats = amountStats.get(event.cardId) ?? { sum: 0, count: 0 };
  amountStats.set(event.cardId, { sum: stats.sum + event.amount, count: stats.count + 1 });
  latestByCard.set(event.cardId, event);
  const times = cardTimestamps.get(event.cardId) ?? [];
  const recent = times.filter((timestamp) => event.ts - timestamp < 60_000);
  recent.push(event.ts);
  cardTimestamps.set(event.cardId, recent);
  velocityCounts.set(event.cardId, recent.length);
  const devices = devicesByCard.get(event.cardId) ?? new Set<string>();
  devices.add(event.deviceId);
  devicesByCard.set(event.cardId, devices);
}

export function saveMemoryScore(score: RiskScore) {
  scores.set(score.eventId, score);
}

export function saveMemoryAlert(score: RiskScore) {
  alerts.set(score.eventId, score);
}

export function loadMemoryContext(event: TransactionEvent): RuleContext {
  const recentTimes = (cardTimestamps.get(event.cardId) ?? []).filter((timestamp) => event.ts - timestamp < 60_000);
  cardTimestamps.set(event.cardId, recentTimes);
  velocityCounts.set(event.cardId, recentTimes.length);
  const stats = amountStats.get(event.cardId);
  const cardAverage = stats ? stats.sum / stats.count : 500;
  const lastEvent = latestByCard.get(event.cardId);
  return {
    txCountInWindow: velocityCounts.get(event.cardId) ?? 0,
    cardAvgAmount: cardAverage,
    lastKnownGeo: lastEvent?.geo,
    isNewDevice: !devicesByCard.get(event.cardId)?.has(event.deviceId),
    accountAgeDays: 90,
  };
}
