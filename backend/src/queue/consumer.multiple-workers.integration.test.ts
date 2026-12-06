import { spawn, type ChildProcess } from "node:child_process";
import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { createClient } from "redis";
import { ALERT_THRESHOLD } from "@vigilpay/shared";
import { consumerName, createConsumerName, GROUP } from "./consumer.js";

const integrationEnabled = process.env.RUN_REDIS_INTEGRATION === "1";
const redisUrl = process.env.REDIS_URL || "redis://localhost:6379";
const databaseUrl = process.env.DATABASE_URL || "postgres://vigilpay:vigilpay@localhost:5432/vigilpay";

describe.skipIf(!integrationEnabled)("Redis consumer group with multiple workers", () => {
  const workers: ChildProcess[] = [];
  const redis = createClient({ url: redisUrl });
  const db = new Pool({ connectionString: databaseUrl });
  let cleanup: (() => Promise<void>) | undefined;

  afterEach(async () => {
    for (const worker of workers.splice(0)) worker.kill("SIGTERM");
    await cleanup?.();
    cleanup = undefined;
    await Promise.all([redis.isOpen ? redis.quit() : Promise.resolve(), db.end()]);
  }, 30_000);

  it("scores every stream event once across three uniquely named workers", async () => {
    const suffix = randomUUID();
    const stream = `vigilpay:test:events:${suffix}`;
    const group = `vigilpay:test:workers:${suffix}`;
    const events = Array.from({ length: 60 }, (_, index) => ({
      id: `vp-mw-${suffix}-${index}`,
      ts: Date.now() + index,
      cardId: `vp-mw-card-${suffix}-${index}`,
      amount: 1_000 + index,
      currency: "INR",
      merchant: "Integration Test Merchant",
      merchantCategory: "retail",
      geo: { lat: 19.076, lng: 72.8777 },
      deviceId: `vp-mw-device-${suffix}-${index}`,
    }));
    const ids = events.map((event) => event.id);

    await redis.connect();
    await redis.xGroupCreate(stream, group, "0", { MKSTREAM: true });
    cleanup = async () => {
      await db.query("DELETE FROM transaction_event WHERE id = ANY($1)", [ids]);
      await redis.xGroupDestroy(stream, group).catch(() => 0);
      await redis.del(stream);
      const cardKeys = events.flatMap((event) => {
        const base = `card:{${event.cardId}}`;
        return [`${base}:tx`, `${base}:sum`, `${base}:cnt`, `${base}:devices`, `${base}:geo`, `${base}:created`, `${base}:event:${encodeURIComponent(event.id)}`];
      });
      await redis.del(cardKeys);
    };

    const workerEntry = join(process.cwd(), "dist", "worker.js");
    for (let index = 0; index < 3; index += 1) {
      workers.push(spawn(process.execPath, [workerEntry], {
        cwd: process.cwd(),
        env: { ...process.env, WORKER_STREAM: stream, WORKER_GROUP: group },
        stdio: "ignore",
      }));
    }

    const consumerDeadline = Date.now() + 15_000;
    let consumersReady = false;
    while (Date.now() < consumerDeadline) {
      if ((await redis.xInfoConsumers(stream, group)).length === 3) {
        consumersReady = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(consumersReady, "all three distinct consumers should join the group before publishing").toBe(true);

    for (const event of events) {
      await redis.xAdd(stream, "*", { event: JSON.stringify(event) });
    }
    // A replayed stream entry with the same transaction ID must not create a
    // second score, state increment, or broadcast.
    await redis.xAdd(stream, "*", { event: JSON.stringify(events[0]) });

    const deadline = Date.now() + 45_000;
    let drained = false;
    while (Date.now() < deadline) {
      const [groups, rows] = await Promise.all([
        redis.xInfoGroups(stream),
        db.query<{ count: string }>("SELECT COUNT(*)::text AS count FROM risk_score WHERE event_id = ANY($1)", [ids]),
      ]);
      const groupInfo = groups.find((item) => item.name === group);
      if (groupInfo && Number(groupInfo.pending) === 0 && Number(rows.rows[0]?.count) === events.length) {
        drained = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(drained, "three workers should drain and persist the test stream").toBe(true);

    const windowCutoff = String(Date.now() - 60_000);
    const scoredWindowKey = `${stream}:${group}:ops:{window}:scored`;
    const alertsWindowKey = `${stream}:${group}:ops:{window}:alerts`;
    const [consumers, counts, duplicateCardCount, scoredWindowCount, alertsWindowCount, databaseAlertCount] = await Promise.all([
      redis.xInfoConsumers(stream, group),
      db.query<{ events: string; scores: string; distinct_cards: string; distinct_ids: string }>(
        `SELECT COUNT(DISTINCT e.id)::text AS events,
                COUNT(DISTINCT s.event_id)::text AS scores,
                COUNT(DISTINCT e.card_id)::text AS distinct_cards,
                COUNT(DISTINCT e.id)::text AS distinct_ids
         FROM transaction_event e JOIN risk_score s ON s.event_id = e.id
         WHERE e.id = ANY($1)`,
        [ids],
      ),
      redis.get(`card:{${events[0].cardId}}:cnt`),
      redis.zCount(scoredWindowKey, windowCutoff, "+inf"),
      redis.zCount(alertsWindowKey, windowCutoff, "+inf"),
      db.query<{ count: string }>("SELECT COUNT(*)::text AS count FROM risk_score WHERE event_id = ANY($1) AND total_score >= $2", [ids, ALERT_THRESHOLD]),
    ]);
    const names = consumers.map((item) => item.name);
    expect(names).toHaveLength(3);
    expect(new Set(names).size).toBe(3);
    expect(names.every((name) => /-worker-\d+$/.test(name))).toBe(true);
    expect(GROUP).toBe("vigilpay:workers");
    expect(consumerName).toContain(`worker-${process.pid}`);
    expect(createConsumerName(hostname(), process.pid)).toContain(`worker-${process.pid}`);
    expect(counts.rows[0]).toEqual({
      events: String(events.length),
      scores: String(events.length),
      distinct_cards: String(events.length),
      distinct_ids: String(events.length),
    });
    expect(duplicateCardCount).toBe("1");
    expect(scoredWindowCount).toBe(events.length);
    expect(alertsWindowCount).toBe(Number(databaseAlertCount.rows[0]?.count));

  }, 60_000);
});
