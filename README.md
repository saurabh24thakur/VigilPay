# VigilPay local demo

The dashboard reads recent scored events and metrics from the API, then receives new scores over WebSocket. The API currently keeps its demo history and counters in memory.

## Start the API

```powershell
cd shared
npm install
npm run build

cd ..\backend
npm install
Copy-Item .env.example .env
npm run dev
```

With `MEMORY_MODE=true`, the API starts the in-process queue worker automatically and stores events, scores, and alerts in memory. No Docker, Redis, or Postgres services are needed. The API listens on `http://localhost:8080`; its WebSocket stream is `ws://localhost:8080/stream`, and metrics are available at `http://localhost:8080/metrics`.

## Start the dashboard

```powershell
cd frontend
npm install
Copy-Item .env.local.example .env.local
npm run dev
```

Open `http://localhost:3000`. Backend mode is enabled by default. Set `NEXT_PUBLIC_MOCK_MODE=true` in `.env.local` to run the dashboard without the API.

## Generate transactions

In another terminal, run:

```powershell
cd backend
npm run sim
```

The simulator posts synthetic transactions to `/events` using the development API key. It sends concurrent batches, checks HTTP responses, and reports accepted/rejected totals and measured throughput. Configure the target with `TPS`, `BATCH_SIZE`, `API_URL`, and `MAX_EVENTS` (set `MAX_EVENTS` for a bounded run). The dashboard updates from the API history, metrics endpoint, and WebSocket stream.

For the persistent local path, set `MEMORY_MODE=false`, `DATABASE_URL=postgres://vigilpay:vigilpay@localhost:5432/vigilpay`, and `REDIS_URL=redis://localhost:6379`, then run `docker compose up -d postgres redis` and apply `backend/sql/schema.sql`. By default, the API starts a stream consumer and flushes batches of up to 500. To run a separate worker process, set `RUN_QUEUE_WORKER=false` for the API, then start `npm -w backend run worker`; each process joins the same consumer group with a hostname/PID-unique name. The admin dashboard shows Redis group received totals over the last 60 seconds and unique scored/alert IDs from workers.

For sub-millisecond local service hops, start the bundled Postgres and Redis services with `docker compose up -d postgres redis` from the repository root. The compose network addresses are `postgres:5432` and `redis:6379` for containers; local processes can connect through `localhost:5432` and `localhost:6379`.

- Local Redis: start it with `docker compose up -d redis`, then set `REDIS_URL=redis://localhost:6379` in `backend/.env`. A native `REDIS_URL` takes precedence over Upstash credentials, so local Redis works even when those credentials remain in `.env`.
- Upstash REST: set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` from the database's **REST** tab in the Upstash console. The worker polls Redis Streams over HTTPS because REST does not support blocking `XREAD`.
- Native remote Redis: set `REDIS_URL` to the `rediss://` connection string from the console. This uses `node-redis` and blocking stream reads.

Keep the standard REST token and database URL in `backend/.env`; do not put them in frontend environment files or commit them. The standalone worker command is `npm -w backend run worker` from the repository root (or `npm run worker` from `backend`).

## Containers & Kubernetes

Build both images from the repository root so workspace dependencies (`@vigilpay/shared`) are included:

```bash
docker build -f backend/Dockerfile -t vigilpay/backend:latest .
docker build -f frontend/Dockerfile -t vigilpay/frontend:latest .
```

The backend image runs the API by default (`node dist/index.js`), and the Kubernetes worker Deployment (`k8s/deployment-worker.yaml`) overrides the command to `["node", "dist/queue/consumer.js"]`. Worker scaling is managed by KEDA (`k8s/scaledobject.yaml` + `k8s/triggerauthentication.yaml`) based on Redis Stream lag.

## Inspecting the Dead-Letter Queue (DLQ)

Failed (after 3 retries) or schema-invalid poison events are written to `vigilpay:events:dlq`. Inspect them via:

```bash
curl http://localhost:8080/admin/dlq?limit=50
# or directly in Redis:
redis-cli XRANGE vigilpay:events:dlq - + COUNT 50
```
