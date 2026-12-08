import { Pool } from "pg";
import { ALERT_THRESHOLD, RULES } from "@vigilpay/shared";
import type { RiskScore, RuleId, TransactionEvent } from "@vigilpay/shared";
import { MEMORY_MODE } from "../config.js";
import type { DashboardEvent } from "../scoring/service.js";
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

/** Hydrate recent scored events from Postgres for split API/worker deployments. */
export async function getRecentDashboardEvents(limit = 100): Promise<DashboardEvent[]> {
  if (MEMORY_MODE) return [];
  const boundedLimit = Math.min(Math.max(Math.floor(limit) || 100, 1), 250);
  const { rows } = await pool.query<{
    id: string;
    ts: string;
    card_id: string;
    amount: string;
    currency: string;
    merchant: string;
    merchant_category: string;
    geo: { lat: number; lng: number };
    device_id: string;
    rule_scores: Partial<Record<RuleId, number>>;
    total_score: number;
    decision: "clear" | "review" | "block";
    reasons: string[] | null;
  }>(
    `SELECT e.id, e.ts, e.card_id, e.amount, e.currency, e.merchant, e.merchant_category, e.geo, e.device_id,
            s.rule_scores, s.total_score, s.decision, a.reasons
     FROM transaction_event e
     JOIN risk_score s ON s.event_id = e.id
     LEFT JOIN alert a ON a.event_id = e.id
     ORDER BY (s.total_score >= $2) DESC, e.ts DESC
     LIMIT $1`,
    [boundedLimit, ALERT_THRESHOLD],
  );
  return rows.map((row) => {
    const tsNumber = Number(row.ts) || Date.now();
    const mappedDecision = row.decision === "block" ? "decline" : row.decision === "clear" ? "approve" : "review";
    const geoLat = Number(row.geo?.lat) || 0;
    const geoLng = Number(row.geo?.lng) || 0;
    const txEvent: TransactionEvent = {
      id: row.id,
      ts: tsNumber,
      cardId: row.card_id,
      amount: Number(row.amount) || 0,
      currency: row.currency,
      merchant: row.merchant,
      merchantCategory: row.merchant_category,
      geo: { lat: geoLat, lng: geoLng },
      deviceId: row.device_id,
    };
    const ruleScores = row.rule_scores ?? {};
    const computedReasons = RULES.filter((rule) => (ruleScores[rule.id] ?? 0) > 0).map((rule) => rule.describe(txEvent));
    return {
      id: row.id,
      eventId: row.id,
      score: { eventId: row.id, totalScore: Number(row.total_score) || 0, decision: mappedDecision },
      reasons: Array.isArray(row.reasons) && row.reasons.length ? row.reasons : computedReasons,
      createdAt: new Date(tsNumber).toISOString(),
      transaction: {
        ...txEvent,
        ts: new Date(tsNumber).toISOString(),
        geo: `${geoLat.toFixed(2)}, ${geoLng.toFixed(2)}`,
      },
      rules: RULES.map((rule) => ({
        name: rule.name,
        score: ruleScores[rule.id] ?? 0,
        weight: rule.weight / 100,
        detail: ruleScores[rule.id] ? rule.describe(txEvent) : "No signal detected for this transaction.",
      })),
      latencyMs: 0,
    };
  });
}

export async function getPersistedAlertCount(): Promise<number> {
  if (MEMORY_MODE) return 0;
  const { rows } = await pool.query<{ count: string }>("SELECT COUNT(*)::text AS count FROM alert");
  return Number(rows[0]?.count) || 0;
}
