import { createClient } from "redis";
import { MEMORY_MODE } from "../config.js";

function envPositiveInt(name: string, fallback: number) {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

let client: ReturnType<typeof createClient> | undefined;
let connectPromise: Promise<void> | undefined;
const memoryBuckets = new Map<string, { count: number; expiresAt: number }>();

function sanitizeIp(ip: string) {
  return ip.replace(/[^\w:.\-]/g, "_");
}

function getRedisClient() {
  if (!client) {
    client = createClient({
      url: process.env.REDIS_URL || "redis://localhost:6379",
      socket: { connectTimeout: 3_000 },
    });
    client.on("error", (error) => {
      console.error("Rate-limiter Redis client error:", error);
    });
  }
  return client;
}

async function getClient() {
  const redis = getRedisClient();
  if (redis.isOpen) return redis;
  connectPromise ??= redis.connect().then(() => undefined).catch((error: unknown) => {
    connectPromise = undefined;
    throw error;
  });
  await connectPromise;
  return redis;
}

function checkMemoryRateLimit(key: string, limit: number, windowSeconds: number) {
  const now = Date.now();
  const current = memoryBuckets.get(key);
  if (!current || current.expiresAt <= now) {
    memoryBuckets.set(key, { count: 1, expiresAt: now + windowSeconds * 1000 });
    return { allowed: 1 <= limit, remaining: Math.max(0, limit - 1), resetSeconds: windowSeconds, limit };
  }
  current.count += 1;
  return {
    allowed: current.count <= limit,
    remaining: Math.max(0, limit - current.count),
    resetSeconds: Math.max(1, Math.ceil((current.expiresAt - now) / 1000)),
    limit,
  };
}

export async function checkIpRateLimit(
  ip: string,
  limit = envPositiveInt("RATE_LIMIT_MAX", 1_000),
  windowSeconds = envPositiveInt("RATE_LIMIT_WINDOW_SEC", 60),
) {
  const key = `ratelimit:${sanitizeIp(ip)}`;
  if (MEMORY_MODE && !process.env.REDIS_URL) {
    return checkMemoryRateLimit(key, limit, windowSeconds);
  }

  const redis = await getClient();
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, windowSeconds);
  const remaining = Math.max(0, limit - count);
  return {
    allowed: count <= limit,
    remaining,
    resetSeconds: windowSeconds,
    limit,
  };
}
