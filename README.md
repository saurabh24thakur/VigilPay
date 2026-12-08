# VigilPay

Real-time payment fraud risk scoring. Rules-only, explainable, built to scale.

**TypeScript · Node.js · Redis Streams · PostgreSQL · Docker · Kubernetes + KEDA**

> Every decision is explainable. Six deterministic rules produce a weighted risk score and a clear / review / block decision. No black-box ML.

---

## Why VigilPay

Payment fraud scoring has three hard requirements: it must be **fast** (decisions in the request path), **explainable** (you have to tell a merchant or a regulator *why* a payment was held), and **scalable** (traffic is bursty). VigilPay demonstrates that pipeline end to end: a rules engine, a real-time queue with consumer groups, batched persistence, a live dashboard, and a containerized stack that starts in one command.

---

## Live dashboard

![VigilPay system health dashboard](docs/dashboard.png)

---

## How it works

```
merchant / simulator ──POST /events──▶ API (validate + rate-limit) ──▶ Redis Stream (consumer group)
                                                                          │
                                                                          ▼
                                        worker (XREADGROUP · batch rules + card context · evalCachedLua)
                                                                          │
                                                                          ▼
                                PostgreSQL (one batched transaction per batch · ON CONFLICT DO NOTHING)
                                                                          │
                                                                          ▼
                              WebSocket ──▶ dashboard (live feed + system health)
```

1. **Ingest** — `POST /events` authenticates (`x-api-key` via `crypto.timingSafeEqual`), enforces a per-IP Redis rate limit (`INCR` + `EXPIRE`), validates the payload schema, and enqueues it onto `vigilpay:events`.
2. **Score** — a worker consumes from a Redis Stream consumer group (`XREADGROUP` with pod-unique `HOSTNAME-worker-PID` names) and runs the six rules with per-card context loaded via pipelined `EVALSHA` (`evalCachedLua`).
3. **Decide** — weighted score maps to `clear` (< 40), `review` (≥ 40), or `block` (≥ 80). Score is capped at 100.
4. **Persist** — events, scores, and alerts are written to Postgres in a single batched transaction (`BEGIN → multi-row INSERT ... ON CONFLICT DO NOTHING → COMMIT`). A failed batch falls back to per-event processing: transient errors retry up to 3 times and then move to `vigilpay:events:dlq`, while schema-invalid poison events go straight to the DLQ with `reason: invalid` (inspect via `GET /admin/dlq?limit=50` or `redis-cli XRANGE vigilpay:events:dlq - + COUNT 50`).
5. **Broadcast** — live scores stream over WebSocket (`/stream`), while `/admin/status` exposes queue lag, throughput, latency percentiles, and errors.

The worker acks each batch with `XACK` only after Postgres commits, so a crash can't lose events or double-score. A batch entry that fails after retries goes to the DLQ instead of blocking the stream.

---

## The rules engine

| Rule | Weight | Fires when |
|---|---|---|
| Velocity | 30 | More than 8 transactions in the 1-minute window |
| Amount | 25 | Amount > 4× card average, or > 100,000 |
| Geo mismatch | 25 | Transaction > 800 km from last-known location |
| New device / account | 15 | New device, or account younger than 7 days |
| Time-of-day | 15 | Off-hours (22:00–06:00) at a high-risk merchant |
| Merchant category | 15 | Gift cards, crypto, gambling, wire transfer |

Rules are deterministic and each one reports *why* it fired (`reasons`), so every decision is auditable. The score is `min(Σ weights, 100)`; thresholds are `ALERT = 80` and `REVIEW = 40`.

---

## Quickstart (Docker)

```bash
cp .env.compose.example .env.compose   # optional; defaults to vigilpay / vigilpay / vigilpay
docker compose up --build
```

- **API** — http://localhost:8080 (health: `GET /health`)
- **Dashboard** — http://localhost:3000/dashboard (live feed) and http://localhost:3000/admin (system health)
- **Redis** — localhost:6379 · **Postgres** — localhost:5432 (schema auto-applied on fresh volume via `backend/sql/schema.sql`)

Push a test event:

```bash
curl -X POST http://localhost:8080/events \
  -H "Content-Type: application/json" \
  -H "x-api-key: dev-key" \
  -d '{"id":"evt-1","cardId":"card-1","amount":2500,"currency":"INR","merchant":"Acme","merchantCategory":"crypto","geo":{"lat":28.6,"lng":77.2},"deviceId":"dev-1","ts":"2026-12-08T10:00:00Z"}'
```

Or run the load simulator: `npm -w backend run sim` (sends a configurable TPS of events to the API; note that default `RATE_LIMIT_MAX=1000` per 60s will return `429` above 1,000 req/min unless raised in `backend/.env` for load testing).

---

## Local development (no Docker)

```bash
npm ci
npm install --no-save @typescript/typescript-linux-x64@7.0.2 lightningcss-linux-x64-gnu@1.32.0 @tailwindcss/oxide-linux-x64-gnu@4.3.3   # Linux only; see Build note
npm -w shared run build
npm -w backend run dev      # API + in-process worker (MEMORY_MODE=true in backend/.env.example)
npm -w frontend run dev     # dashboard
```

Set `MEMORY_MODE=false` in `backend/.env` to use Redis/Postgres (`docker compose up -d postgres redis` starts local infra). To run the worker as a separate process, set `RUN_QUEUE_WORKER=false` for the API and start `npm -w backend run worker`; each worker joins the same consumer group with a hostname/PID-unique name.

---

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `8080` | API port |
| `API_KEY` | `dev-key` (`.env.example`) | Required on `POST /events` (`x-api-key` header) |
| `MEMORY_MODE` | `true` (`.env.example`) | In-process queue, worker, and persistence (no external services) |
| `TARGET_ANOMALY_RATE` | `0.008` | Tunable simulator anomaly rate |
| `REDIS_URL` | — | Redis TCP URL (when `MEMORY_MODE=false`) |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | — | Upstash REST alternative |
| `DATABASE_URL` | — | Postgres connection string |
| `RATE_LIMIT_MAX` / `RATE_LIMIT_WINDOW_SEC` | `1000` / `60` | Per-IP limit on `POST /events` |
| `CORS_ORIGIN` | `http://localhost:3000` | Allowed dashboard origin |
| `WORKER_GROUP` | `vigilpay:workers` (`vigilpay-workers` in Docker/K8s) | Redis Streams consumer group name |

---

## Measured behavior

From a 1M+ event load run on the project's own dashboard:

- **1,053,425 events produced, 1,053,376 consumed — 0 errors, 0 dropped, 0 validation rejected**
- Queue depth and consumer lag **stable at ~49** while absorbing a 30k/min burst
- Alert rate **143 / 32,300 (0.44%)** in the 60-second window — in the tuned band
- End-to-end **P50 ≈ 273 ms**; Postgres batch writes ≈ 12 ms; WebSocket broadcast ≈ 5 ms
- 2 active workers in the consumer group

---

## Deploy (Kubernetes + KEDA)

The `k8s/` directory ships production manifests: `deployment-api.yaml`, `deployment-worker.yaml`, `deployment-dashboard.yaml`, `service.yaml`, `scaledobject.yaml`, and `triggerauthentication.yaml`. The worker scales (`3`–`10` replicas) on Redis stream consumer-group lag (`lagCount: "1000"`, `cooldownPeriod: 60`), while the API and dashboard run as Deployments behind `service.yaml`.

Build images from the repository root:

```bash
docker build -f backend/Dockerfile -t vigilpay/backend:latest .
docker build -f frontend/Dockerfile -t vigilpay/frontend:latest .
```

---

## Repo layout

```
shared/   Rules engine, event types, validation (pure TypeScript, shared by backend and frontend)
backend/  Express API · Redis Streams consumer · batched Postgres writer · simulator · security
frontend/ Next.js dashboard (live feed + system health)
k8s/      Kubernetes + KEDA manifests
docker-compose.yml · Dockerfiles · .github/workflows/ci.yml
```

---

## Build note (important)

The frontend builds with **`next build --webpack`**, wiring `@tailwindcss/turbopack` into webpack's global CSS rule in `frontend/next.config.ts`. Next 16's Turbopack cannot load native `.node` addons cleanly in all Linux environments, so the webpack bundler is used; the build script is already set. On Linux, `npm ci` does not automatically install platform-native optional packages for TypeScript 7, lightningcss, and Tailwind oxide — install them with `--no-save` (they must not go in `package.json`, or builds on other OSes/architectures break):

```bash
npm install --no-save @typescript/typescript-linux-x64@7.0.2 lightningcss-linux-x64-gnu@1.32.0 @tailwindcss/oxide-linux-x64-gnu@4.3.3
npm install-scripts approve esbuild lightningcss @tailwindcss/oxide
```

Inside Alpine containers (`node:22-alpine`), use the `-musl` variants (`lightningcss-linux-x64-musl@1.32.0` and `@tailwindcss/oxide-linux-x64-musl@4.3.3`), as configured in `frontend/Dockerfile`.

---

## License

MIT
