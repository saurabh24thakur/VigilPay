import type { RiskScore } from "@vigilpay/shared";
import { ALERT_THRESHOLD, RULES } from "@vigilpay/shared";

const latencyLimits = [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000] as const;
const MAX_SAMPLES = 10_000;
const MAX_TRACKED_RECEIVED = 50_000;
const WINDOW_BUCKET_MS = 100;
const WINDOW_BUCKETS = 600; // 600 * 100ms = 60s

class RingSamples {
  private readonly buffer: Float64Array;
  private head = 0;
  private count = 0;

  constructor(private readonly capacity: number) {
    this.buffer = new Float64Array(capacity);
  }

  push(value: number): number | undefined {
    const evicted = this.count === this.capacity ? this.buffer[this.head] : undefined;
    this.buffer[this.head] = value;
    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) this.count += 1;
    return evicted;
  }

  sorted(): number[] {
    if (this.count === 0) return [];
    const copy = Array.from(this.buffer.subarray(0, this.count));
    copy.sort((a, b) => a - b);
    return copy;
  }

  get size() {
    return this.count;
  }
}

class RollingWindowCounter {
  private readonly slots = new Int32Array(WINDOW_BUCKETS);
  private readonly stamps = new Float64Array(WINDOW_BUCKETS);

  record(nowMs = Date.now()) {
    const slotStamp = Math.floor(nowMs / WINDOW_BUCKET_MS);
    const index = slotStamp % WINDOW_BUCKETS;
    if (this.stamps[index] !== slotStamp) {
      this.stamps[index] = slotStamp;
      this.slots[index] = 1;
    } else {
      this.slots[index] += 1;
    }
  }

  sumWithin(windowMs: number, nowMs = Date.now()) {
    const currentStamp = Math.floor(nowMs / WINDOW_BUCKET_MS);
    const bucketSpan = Math.max(1, Math.floor(windowMs / WINDOW_BUCKET_MS));
    const minStamp = currentStamp - bucketSpan + 1;
    let total = 0;
    for (let index = 0; index < WINDOW_BUCKETS; index += 1) {
      const stamp = this.stamps[index];
      if (stamp >= minStamp && stamp <= currentStamp) {
        total += this.slots[index];
      }
    }
    return total;
  }
}

const latencyBuckets = new Array<number>(latencyLimits.length + 1).fill(0);
const latencies = new RingSamples(MAX_SAMPLES);
const redisDataPathTimes = new RingSamples(MAX_SAMPLES);
const receivedWindow = new RollingWindowCounter();
const scoredWindow = new RollingWindowCounter();
const alertWindow = new RollingWindowCounter();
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

function bucketIndexFor(duration: number) {
  const index = latencyLimits.findIndex((limit) => duration <= limit);
  return index === -1 ? latencyBuckets.length - 1 : index;
}

export function markReceived(eventId: string, at = performance.now()) {
  received += 1;
  if (receivedAt.size >= MAX_TRACKED_RECEIVED) {
    const oldestKey = receivedAt.keys().next().value;
    if (oldestKey !== undefined) receivedAt.delete(oldestKey);
  }
  receivedAt.set(eventId, at);
  receivedWindow.record();
  return at;
}

export function getReceivedAt(eventId: string) {
  return receivedAt.get(eventId) ?? performance.now();
}

export function ensureReceived(eventId: string) {
  return receivedAt.has(eventId) ? receivedAt.get(eventId)! : markReceived(eventId);
}

export function recordScored(score: RiskScore) {
  if (scored >= received) return;
  scored += 1;
  scoredWindow.record();
  for (const ruleId of Object.keys(score.ruleScores)) {
    ruleFires.set(ruleId, (ruleFires.get(ruleId) ?? 0) + 1);
  }
}

export function recordRedisDataPath(durationMs: number) {
  redisDataPathTimes.push(Math.max(0, durationMs));
}

export function recordBroadcast(eventId: string, score: RiskScore, latencyMs: number) {
  if (score.totalScore >= ALERT_THRESHOLD) {
    alerts += 1;
    alertWindow.record();
  }
  receivedAt.delete(eventId);
  const duration = Math.max(0, latencyMs);
  latencyBuckets[bucketIndexFor(duration)] += 1;
  const evicted = latencies.push(duration);
  if (evicted !== undefined) {
    latencyBuckets[bucketIndexFor(evicted)] -= 1;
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
  const sorted = latencies.sorted();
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
  const receivedLast60s = receivedWindow.sumWithin(60_000, now);
  const scoredLast60s = scoredWindow.sumWithin(60_000, now);
  const alertsLast60s = alertWindow.sumWithin(60_000, now);
  const eventsPerSec = receivedWindow.sumWithin(1_000, now);
  const redisSamples = redisDataPathTimes.sorted();
  const redisPercentile = (p: number) => redisSamples.length
    ? Number(redisSamples[Math.max(0, Math.ceil(redisSamples.length * p) - 1)].toFixed(2))
    : null;
  return {
    received,
    scored,
    receivedLast60s,
    scoredLast60s,
    alertsLast60s,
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
