import type { RiskScore } from "@vigilpay/shared";
import { ALERT_THRESHOLD, RULES } from "@vigilpay/shared";

const latencyLimits = [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000] as const;
const latencyBuckets = new Array<number>(latencyLimits.length + 1).fill(0);
const latencies: number[] = [];
const receivedTimes: number[] = [];
const scoredTimes: number[] = [];
const alertTimes: number[] = [];
const redisDataPathTimes: number[] = [];
const receivedAt = new Map<string, number>();
const ruleFires = new Map<string, number>(RULES.map((rule) => [rule.id, 0]));
let received = 0;
let scored = 0;
let alerts = 0;
let errors = 0;
let backlog = 0;
let dropped = 0;
let validationRejected = 0;
let produced = 0;
let consumed = 0;
let activeWorkers = 0;

export type RecentError = { ts: string; message: string; stack: string | null };
const recentErrors: RecentError[] = [];

export function markReceived(eventId: string, at = performance.now()) {
  received += 1;
  receivedAt.set(eventId, at);
  receivedTimes.push(Date.now());
  return at;
}

export function getReceivedAt(eventId: string) {
  return receivedAt.get(eventId) ?? Date.now();
}

export function ensureReceived(eventId: string) {
  return receivedAt.has(eventId) ? receivedAt.get(eventId)! : markReceived(eventId);
}

export function recordScored(score: RiskScore) {
  if (scored >= received) return;
  scored += 1;
  scoredTimes.push(Date.now());
  for (const ruleId of Object.keys(score.ruleScores)) {
    ruleFires.set(ruleId, (ruleFires.get(ruleId) ?? 0) + 1);
  }
}

export function recordRedisDataPath(durationMs: number) {
  redisDataPathTimes.push(Math.max(0, durationMs));
  if (redisDataPathTimes.length > 10_000) redisDataPathTimes.shift();
}

export function recordBroadcast(eventId: string, score: RiskScore, latencyMs: number) {
  if (score.totalScore >= ALERT_THRESHOLD) {
    alerts += 1;
    alertTimes.push(Date.now());
  }
  receivedAt.delete(eventId);
  const duration = Math.max(0, latencyMs);
  const bucketIndex = latencyLimits.findIndex((limit) => duration <= limit);
  const index = bucketIndex === -1 ? latencyBuckets.length - 1 : bucketIndex;
  latencyBuckets[index] += 1;
  latencies.push(duration);
  if (latencies.length > 10_000) {
    const oldest = latencies.shift()!;
    const oldestIndex = latencyLimits.findIndex((limit) => oldest <= limit);
    latencyBuckets[oldestIndex === -1 ? latencyBuckets.length - 1 : oldestIndex] -= 1;
  }
}

export function recordError(error?: unknown) {
  errors += 1;
  if (error !== undefined) {
    const normalized = error instanceof Error ? error : new Error(String(error));
    recentErrors.unshift({ ts: new Date().toISOString(), message: normalized.message, stack: normalized.stack ?? null });
    if (recentErrors.length > 20) recentErrors.length = 20;
  }
}

export function recordDropped() {
  dropped += 1;
}

export function recordValidationRejected() {
  validationRejected += 1;
}

export function recordProduced() {
  produced += 1;
}

export function recordConsumed() {
  consumed += 1;
}

export function setActiveWorkers(count: number) {
  activeWorkers = Math.max(0, count);
}

export function getHealthState() {
  return { dropped, validationRejected, produced, consumed, activeWorkers, recentErrors: [...recentErrors] };
}

export function setQueueDepth(depth: number) {
  backlog = Math.max(0, depth);
}

export function getMetrics() {
  const sorted = [...latencies].sort((a, b) => a - b);
  const percentile = (p: number) => sorted.length ? Number(sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)].toFixed(2)) : 0;
  const p50 = percentile(0.5);
  const p95 = percentile(0.95);
  const p99 = percentile(0.99);
  let cumulative = 0;
  const histogram: Array<{ leMs: number | string; count: number }> = latencyLimits.map((limit, index) => {
    cumulative += latencyBuckets[index];
    return { leMs: limit, count: cumulative };
  });
  cumulative += latencyBuckets[latencyBuckets.length - 1];
  histogram.push({ leMs: "+Inf", count: cumulative });
  const now = Date.now();
  while (receivedTimes.length && now - receivedTimes[0] > 60_000) receivedTimes.shift();
  while (scoredTimes.length && now - scoredTimes[0] > 60_000) scoredTimes.shift();
  while (alertTimes.length && now - alertTimes[0] > 60_000) alertTimes.shift();
  const eventsPerSec = receivedTimes.filter((at) => now - at < 1000).length;
  const redisSamples = [...redisDataPathTimes].sort((a, b) => a - b);
  const redisPercentile = (p: number) => redisSamples.length
    ? Number(redisSamples[Math.max(0, Math.ceil(redisSamples.length * p) - 1)].toFixed(2))
    : null;
  return {
    received,
    scored,
    receivedLast60s: receivedTimes.length,
    scoredLast60s: scoredTimes.length,
    alertsLast60s: alertTimes.length,
    redisDataPath: {
      p50: redisPercentile(0.5),
      p95: redisPercentile(0.95),
      p99: redisPercentile(0.99),
      samples: redisSamples.length,
    },
    backlog,
    p50,
    p95,
    p99,
    alerts,
    errorRate: received + errors ? Number((errors / (received + errors)).toFixed(4)) : 0,
    perRuleFireRates: Object.fromEntries([...ruleFires].map(([rule, count]) => [rule, scored ? Number((count / scored).toFixed(4)) : 0])),
    latencyBuckets: histogram,
    errors,
    dropped,
    validationRejected,
    produced,
    consumed,
    totalEvents: received,
    anomaliesFlagged: alerts,
    p99Latency: p99,
    eventsPerSec,
  };
}
