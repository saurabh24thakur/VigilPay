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

For the production path, set `MEMORY_MODE=false`, configure `REDIS_URL` and `DATABASE_URL`, apply `backend/sql/schema.sql`, build the backend, and run `npm run worker` in a separate backend terminal.
