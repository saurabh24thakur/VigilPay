# PulseRisk — Product Requirements Document (PRD)

**Version:** 1.0 · **Status:** Draft · **Owner:** Saurabh Singh (portfolio project)
**Target:** SWE internship applications (fintech: PayPal/Stripe/Intuit; general SWE: Salesforce/Microsoft/MongoDB; AI: Matrice AI/Xocket)

---

## 1. Overview

A real-time payment risk scoring service. It ingests transaction events, scores each one for fraud risk using deterministic rules, raises alerts on anomalies, and streams them to a live dashboard. Deliberately **rules-only** (no ML) to keep the build small and the engineering the star.

## 2. Problem

Fraud detection requires scoring high volumes of transactions at low latency. Building it demonstrates real-time processing, queuing, caching, horizontal scaling, deployment, and observability — the transferable skills top-tier SWE roles screen for.

## 3. Goals

- Build a real-time, rules-based transaction risk scoring service.
- Deploy it on Kubernetes and load-test it to prove throughput and latency.
- Produce honest, defensible metrics (events scored, P99 latency, TPS, anomalies flagged).
- Ship a live demo, a clean README with an architecture diagram, and a repo that reads like production code.

**Non-goals (out of scope):** no ML model, no real payment/PSP integration, no production financial liability, no PCI/auth compliance, no two-phase commits.

## 4. Users & use cases

- **Primary user:** a risk analyst watching the dashboard (live alerts, score distribution, drill-down on a transaction).
- For this project the "user" is the demo audience / interviewer. The analyst persona exists to make the demo real and the metrics meaningful.

## 5. Functional requirements

| ID | Requirement |
|----|-------------|
| FR1 | Ingest transaction events over a REST `POST /events` endpoint and a WebSocket stream. |
| FR2 | A simulator generates realistic events (card, amount, merchant, category, geo, device, timestamp) at a configurable rate. |
| FR3 | The rules engine scores every event against the rule set in §6 and computes a 0–100 score. |
| FR4 | Events scoring ≥ threshold (60) raise an alert with the contributing rules. |
| FR5 | The dashboard streams alerts and score distribution in real time over WebSocket. |
| FR6 | Persist events and alerts in Postgres; keep hot counters (velocity) in Redis. |
| FR7 | Query historical events/alerts (drill-down, replay, filter by card/merchant/score). |

## 6. Rules specification

| Rule | Logic | Weight |
|------|-------|--------|
| Velocity | > N transactions per card in a sliding window | +30 |
| Amount | > 3× the card's average, or > absolute cap | +25 |
| Geo mismatch | Distance from last-known location too far in a short window | +20 |
| New device / account | First use of a device or a very young account | +15 |
| Time-of-day | Off-hours transaction + high-risk merchant category | +15 |
| Merchant category | High-risk MCC (e.g., gift cards, crypto, gambling) | +10 |

Total 0–100. Alert fires at **≥ 60**. Rules are deterministic and explainable — every decision is defensible in an interview.

## 7. Non-functional requirements

| Area | Target |
|------|--------|
| Latency | P99 end-to-end < 100 ms |
| Throughput | Sustain 1,000 events/sec on a 3-node cluster |
| Availability | Stateless services; restart without data loss (Postgres persistence) |
| Security | API key on ingestion; only synthetic demo data, no real PII |
| Observability | Prometheus + Grafana metrics, structured logs |

## 8. Architecture (components)

1. **Ingestion API** — Node.js/Express (or FastAPI): REST + WebSocket intake.
2. **Queue** — Redis Streams (or BullMQ) to decouple ingestion from scoring.
3. **Rules engine workers** — stateless, horizontally scalable; consume, score, persist, emit alerts.
4. **Redis** — velocity counters and hot state.
5. **Postgres** — events, alerts, historical queries.
6. **Dashboard** — Next.js/React: live WebSocket feed, score distribution, alert list.
7. **Simulator** — event generator at configurable TPS.
8. **Kubernetes** — Deployments + HPA, Prometheus/Grafana, GitHub Actions CI.

## 9. Data model

- `transaction_event`: id, ts, card_id, amount, currency, merchant, merchant_category, geo, device_id
- `risk_score`: event_id, per-rule scores, total_score, decision
- `alert`: id, event_id, score, reasons[], created_at

## 10. Success criteria

- 1,000 TPS sustained with P99 < 100 ms on a 3-node K8s cluster.
- ≥ 500,000 synthetic events scored; anomaly rate in a believable band (5–10%).
- CI green; unit tests for every rule; live demo recorded; README with architecture diagram.

## 11. Milestones

| Phase | Week | Deliverable |
|-------|------|-------------|
| M1 | 1 | Simulator + ingestion + rules engine v1 + rule unit tests |
| M2 | 2 | Redis counters, Postgres persistence, alerting, metrics |
| M3 | 3 | Dashboard, Docker, Kubernetes deploy, CI |
| M4 | 4 | Load test, docs, demo video, README, per-company framing notes |

## 12. Risks & open questions

- **P99 vs 1,000 TPS on modest hardware** — tune worker count and batch size; document the trade-off honestly rather than tuning numbers to look good.
- **Synthetic data** — the simulator must be believable; state clearly that no real transaction data is used.
- **Scope creep** — resist adding auth, ML, or two-phase commits. Keep it to §3's scope.

## 13. Framing notes (per company)

- **Fintech (PayPal, Stripe, Intuit, Matrice AI):** domain-first — "Real-time payment-fraud scoring service, rules engine, Redis, Postgres, 1,000 TPS on Kubernetes."
- **General SWE (Salesforce, Microsoft, MongoDB, Red Hat, Agoda, Qualcomm, Assurant, Xocket):** system-first — "Real-time event-processing system with anomaly detection — REST + WebSocket ingestion, queuing, caching, horizontal scaling."
- **AI-heavy (Matrice AI, Xocket, Interview Kickstart):** lead with the AI projects; list PulseRisk as an engineering bullet.
