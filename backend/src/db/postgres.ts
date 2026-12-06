import { Pool } from "pg";
import { ALERT_THRESHOLD } from "@vigilpay/shared";
import type { RiskScore, TransactionEvent } from "@vigilpay/shared";
import { MEMORY_MODE } from "../config.js";
import { saveMemoryAlert, saveMemoryEvent, saveMemoryScore } from "./memory.js";

const pool = new Pool({ connectionString: process.env.DATABASE_URL || "postgres://vigilpay:vigilpay@localhost:5432/vigilpay" });

export async function pingPostgres() {
  if (MEMORY_MODE && !process.env.DATABASE_URL) return { status: "in-memory", latencyMs: null as number | null };
  const started = performance.now();
  try {
    await pool.query("SELECT 1");
    return { status: "connected", latencyMs: Number((performance.now() - started).toFixed(2)) };
  } catch {
    return { status: "error", latencyMs: Number((performance.now() - started).toFixed(2)) };
  }
}

export async function saveEvent(ev: TransactionEvent) {
  if (MEMORY_MODE) {
    saveMemoryEvent(ev);
    return;
  }
  await pool.query(
    `INSERT INTO transaction_event (id, ts, card_id, amount, currency, merchant, merchant_category, geo, device_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (id) DO NOTHING`,
    [ev.id, ev.ts, ev.cardId, ev.amount, ev.currency, ev.merchant, ev.merchantCategory, JSON.stringify(ev.geo), ev.deviceId],
  );
}

export async function saveScore(score: RiskScore) {
  if (MEMORY_MODE) {
    saveMemoryScore(score);
    return;
  }
  await pool.query(
    `INSERT INTO risk_score (event_id, rule_scores, total_score, decision) VALUES ($1,$2,$3,$4) ON CONFLICT (event_id) DO NOTHING`,
    [score.eventId, JSON.stringify(score.ruleScores), score.totalScore, score.decision],
  );
}

export async function saveAlert(score: RiskScore) {
  if (MEMORY_MODE) {
    saveMemoryAlert(score);
    return;
  }
  await pool.query(
    `INSERT INTO alert (id, event_id, score, reasons) VALUES ($1,$2,$3,$4) ON CONFLICT (id) DO NOTHING`,
    [`alert-${score.eventId}`, score.eventId, score.totalScore, JSON.stringify(score.reasons)],
  );
}

/** Persist a scored stream batch in one database transaction. */
export async function saveBatch(events: TransactionEvent[], scores: RiskScore[]) {
  if (events.length !== scores.length) throw new Error("Event and score batch sizes differ");
  if (MEMORY_MODE) {
    const insertedIds: string[] = [];
    for (let i = 0; i < events.length; i += 1) {
      if (!saveMemoryEvent(events[i])) continue;
      insertedIds.push(events[i].id);
      saveMemoryScore(scores[i]);
      if (scores[i].totalScore >= ALERT_THRESHOLD) saveMemoryAlert(scores[i]);
    }
    return insertedIds;
  }
  if (events.length === 0) return [];

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const insertedIds = await insertRows(client, "transaction_event", ["id", "ts", "card_id", "amount", "currency", "merchant", "merchant_category", "geo", "device_id"], events.map((ev) => [ev.id, ev.ts, ev.cardId, ev.amount, ev.currency, ev.merchant, ev.merchantCategory, JSON.stringify(ev.geo), ev.deviceId]), "id", "id");
    await insertRows(client, "risk_score", ["event_id", "rule_scores", "total_score", "decision"], scores.map((score) => [score.eventId, JSON.stringify(score.ruleScores), score.totalScore, score.decision]), "event_id");
    const alerts = scores.filter((score) => score.totalScore >= ALERT_THRESHOLD);
    await insertRows(client, "alert", ["id", "event_id", "score", "reasons"], alerts.map((score) => [`alert-${score.eventId}`, score.eventId, score.totalScore, JSON.stringify(score.reasons)]), "id");
    await client.query("COMMIT");
    return insertedIds;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function insertRows(client: import("pg").PoolClient, table: string, columns: string[], rows: unknown[][], conflictKey: string, returning?: string): Promise<string[]> {
  if (rows.length === 0) return [];
  const values: unknown[] = [];
  const tuples = rows.map((row, rowIndex) => {
    const placeholders = row.map((value, columnIndex) => {
      values.push(value);
      return `$${rowIndex * columns.length + columnIndex + 1}`;
    });
    return `(${placeholders.join(",")})`;
  });
  const result = await client.query<{ id: string }>(`INSERT INTO ${table} (${columns.join(",")}) VALUES ${tuples.join(",")} ON CONFLICT (${conflictKey}) DO NOTHING${returning ? ` RETURNING ${returning}` : ""}`, values);
  return returning ? result.rows.map((row) => row[returning as keyof typeof row] as string) : [];
}
