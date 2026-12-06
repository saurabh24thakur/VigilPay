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

For the persistent path, set `MEMORY_MODE=false`, configure `DATABASE_URL` and one Redis connection, then apply `backend/sql/schema.sql`. When Redis is configured, the API starts the stream consumer automatically. You can also run `npm run worker` from `backend` as a separate consumer; Redis consumer groups distribute batches between consumers.

For sub-millisecond local service hops, start the bundled Postgres and Redis services with `docker compose up -d postgres redis` from the repository root. The compose network addresses are `postgres:5432` and `redis:6379` for containers; local processes can connect through `localhost:5432` and `localhost:6379`.

- Upstash REST: set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` from the database's **REST** tab in the Upstash console. The worker polls Redis Streams over HTTPS because REST does not support blocking `XREAD`.
- Native Redis protocol: set `REDIS_URL` to the `rediss://` connection string from the console. This uses `node-redis` and blocking stream reads.

When both are configured, the Upstash REST credentials take precedence. Keep the standard REST token and database URL in `backend/.env`; do not put them in frontend environment files or commit them. The REST worker command is `npm -w backend run worker` from the repository root (or `npm run worker` from `backend`).
