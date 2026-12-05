import type { RiskScore } from "@vigilpay/shared";
import { RULES } from "@vigilpay/shared";

const latencyLimits = [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000] as const;
const latencyBuckets = new Array<number>(latencyLimits.length + 1).fill(0);
const latencies: number[] = [];
const receivedTimes: number[] = [];
const receivedAt = new Map<string, number>();
const ruleFires = new Map<string, number>(RULES.map((rule) => [rule.id, 0]));
let received = 0;
let scored = 0;
let alerts = 0;
let errors = 0;
let backlog = 0;

export function markReceived(eventId: string, at = performance.now()) {
  received += 1;
  receivedAt.set(eventId, at);
  receivedTimes.push(Date.now());
  return at;
}

export function getReceivedAt(eventId: string) {
  return receivedAt.get(eventId) ?? Date.now();
}

export function recordScored(score: RiskScore) {
  scored += 1;
  for (const ruleId of Object.keys(score.ruleScores)) {
    ruleFires.set(ruleId, (ruleFires.get(ruleId) ?? 0) + 1);
  }
}

export function recordBroadcast(eventId: string, score: RiskScore, latencyMs: number) {
  if (score.totalScore >= 60) alerts += 1;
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

export function recordError() {
  errors += 1;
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
  const eventsPerSec = receivedTimes.filter((at) => now - at < 1000).length;
  return {
    received,
    scored,
    backlog,
    p50,
    p95,
    p99,
    alerts,
    errorRate: received + errors ? Number((errors / (received + errors)).toFixed(4)) : 0,
    perRuleFireRates: Object.fromEntries([...ruleFires].map(([rule, count]) => [rule, scored ? Number((count / scored).toFixed(4)) : 0])),
    latencyBuckets: histogram,
    errors,
    totalEvents: received,
    anomaliesFlagged: alerts,
    p99Latency: p99,
    eventsPerSec,
  };
}
