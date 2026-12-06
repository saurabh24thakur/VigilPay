import type { RiskScore, RuleContext, TransactionEvent } from "@vigilpay/shared";
import { DEFAULT_CARD_AVERAGE, VELOCITY_WINDOW_MS, haversine } from "@vigilpay/shared";

export const events = new Map<string, TransactionEvent>();
export const scores = new Map<string, RiskScore>();
export const alerts = new Map<string, RiskScore>();
const cardTimestamps = new Map<string, number[]>();
const amountStats = new Map<string, { sum: number; count: number }>();
const latestByCard = new Map<string, TransactionEvent>();
const devicesByCard = new Map<string, Set<string>>();
const createdByCard = new Map<string, number>();

export function saveMemoryEvent(event: TransactionEvent) {
  if (events.has(event.id)) return false;
  events.set(event.id, event);
  const stats = amountStats.get(event.cardId) ?? { sum: 0, count: 0 };
  amountStats.set(event.cardId, { sum: stats.sum + event.amount, count: stats.count + 1 });
  latestByCard.set(event.cardId, event);
  const times = cardTimestamps.get(event.cardId) ?? [];
  const recent = times.filter((timestamp) => timestamp <= event.ts && event.ts - timestamp < VELOCITY_WINDOW_MS);
  recent.push(event.ts);
  cardTimestamps.set(event.cardId, recent);
  if (!createdByCard.has(event.cardId)) createdByCard.set(event.cardId, event.ts);
  const devices = devicesByCard.get(event.cardId) ?? new Set<string>();
  devices.add(event.deviceId);
  devicesByCard.set(event.cardId, devices);
  return true;
}

export function saveMemoryScore(score: RiskScore) {
  scores.set(score.eventId, score);
}

export function saveMemoryAlert(score: RiskScore) {
  alerts.set(score.eventId, score);
}

export function loadMemoryContext(event: TransactionEvent): RuleContext {
  const recentTimes = (cardTimestamps.get(event.cardId) ?? []).filter((timestamp) => timestamp <= event.ts && event.ts - timestamp < VELOCITY_WINDOW_MS);
  cardTimestamps.set(event.cardId, recentTimes);
  const stats = amountStats.get(event.cardId);
  const cardAverage = stats && stats.count > 0 ? stats.sum / stats.count : DEFAULT_CARD_AVERAGE;
  const lastEvent = latestByCard.get(event.cardId);
  const created = createdByCard.get(event.cardId) ?? event.ts;
  createdByCard.set(event.cardId, created);
  return {
    txCountInWindow: recentTimes.length + 1,
    cardAvgAmount: cardAverage,
    lastKnownGeo: lastEvent?.geo,
    distanceKm: lastEvent ? haversine(event.geo, lastEvent.geo) : undefined,
    isNewDevice: !devicesByCard.get(event.cardId)?.has(event.deviceId),
    accountAgeDays: Math.max(0, (event.ts - created) / 86_400_000),
  };
}
