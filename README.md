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

The simulator posts synthetic transactions to `/events` using the development API key. The dashboard updates from the API history, metrics endpoint, and WebSocket stream.

For the persistent path, set `MEMORY_MODE=false`, configure `DATABASE_URL`, apply `backend/sql/schema.sql`, build the backend, and run `npm run worker` in a separate backend terminal. Redis can use either connection method:

- Upstash REST: set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` from the database's **REST** tab in the Upstash console. The worker polls Redis Streams over HTTPS because REST does not support blocking `XREAD`.
- Native Redis protocol: set `REDIS_URL` to the `rediss://` connection string from the console. This uses `node-redis` and blocking stream reads.

When both are configured, the Upstash REST credentials take precedence. Keep the standard REST token and database URL in `backend/.env`; do not put them in frontend environment files or commit them. The REST worker command is `npm -w backend run worker` from the repository root (or `npm run worker` from `backend`).
