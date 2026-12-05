import { Pool } from "pg";
import type { RiskScore, TransactionEvent } from "@vigilpay/shared";
import { MEMORY_MODE } from "../config.js";
import { saveMemoryAlert, saveMemoryEvent, saveMemoryScore } from "./memory.js";

const pool = new Pool({ connectionString: process.env.DATABASE_URL || "postgres://vigilpay:vigilpay@localhost:5432/vigilpay" });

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
