"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Activity, ArrowLeft, CircleAlert, Clock3, Database, Gauge, Pause, Play, Radio, RefreshCw, Server, ShieldCheck, Terminal, WifiOff, Zap } from "lucide-react";
import { Badge, Button, Card, CardContent, CardHeader, ScrollArea } from "@/components/ui/primitives";

type Connection = { status: string; latencyMs: number | null };
type StatusPayload = {
  queue: { depth: number; consumerLag: number; produced: number; consumed: number };
  counters: { received: number; scored: number; alerts: number; dropped: number; validationRejected: number; errors: number };
  connections: { redis: Connection & { measurement?: string }; redisDataPath: { p50: number | null; p95: number | null; p99: number | null; samples: number }; postgres: Connection; wsClients: number };
  latency: { p50: number; p95: number; p99: number };
  system: { uptimeSec: number; eventLoopLagMs: number; activeWorkers: number };
  recentErrors: Array<{ ts: string; message: string; stack: string | null }>;
};

const API_URL = (process.env.NEXT_PUBLIC_API_URL || "http://localhost:8080").replace(/\/$/, "");
const WS_URL = process.env.NEXT_PUBLIC_WS_URL || API_URL.replace(/^http/, "ws") + "/stream";

function Sparkline({ values }: { values: number[] }) {
  const points = useMemo(() => {
    const series = values.length > 1 ? values : [0, ...values];
    const max = Math.max(1, ...series);
    const min = Math.min(...series);
    return series.map((value, index) => `${(index / (series.length - 1)) * 100},${30 - ((value - min) / Math.max(1, max - min)) * 24}`).join(" ");
  }, [values]);
  return <svg viewBox="0 0 100 34" preserveAspectRatio="none" className="h-10 w-32" aria-hidden="true"><polyline points={points} fill="none" stroke="#818cf8" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

function ConnectionChip({ name, status, latencyMs, detail, showLatencyPlaceholder = false }: { name: string; status: string; latencyMs?: number | null; detail?: string; showLatencyPlaceholder?: boolean }) {
  const healthy = status === "connected" || status === "in-memory" || status === "listening";
  const latencyLabel = latencyMs != null && Number.isFinite(latencyMs) && latencyMs >= 0
    ? `${latencyMs} ms`
    : latencyMs != null
      ? "N/A"
      : null;
  return <div className="flex min-w-0 flex-1 items-center gap-3 rounded-xl border border-zinc-800 bg-zinc-900 px-4 py-3 shadow-[0_8px_28px_rgba(0,0,0,.14)]">
    <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${healthy ? "bg-emerald-400 shadow-[0_0_12px_rgba(52,211,153,.35)]" : "bg-rose-400"}`} />
    <div className="min-w-0 flex-1"><div className="text-xs font-semibold text-zinc-100">{name}</div><div className={`mt-0.5 truncate text-[11px] ${healthy ? "text-emerald-300" : "text-rose-300"}`}>{status}{detail ? ` · ${detail}` : ""}</div></div>
    {(latencyLabel != null || showLatencyPlaceholder) && <span className="shrink-0 font-mono text-xs text-zinc-400">{latencyLabel ?? "N/A"}</span>}
  </div>;
}

function MetricCard({ label, value, icon: Icon, tone = "text-zinc-100" }: { label: string; value: string; icon: typeof Activity; tone?: string }) {
  return <Card><CardContent className="p-4 sm:p-5"><div className="flex items-center justify-between"><span className="text-[10px] font-medium uppercase tracking-[.14em] text-zinc-500">{label}</span><Icon size={15} className="text-zinc-600" /></div><div className={`mt-4 font-mono text-2xl font-semibold tracking-tight ${tone}`}>{value}</div></CardContent></Card>;
}

function formatDuration(seconds: number) {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  return days ? `${days}d ${hours}h` : hours ? `${hours}h ${minutes}m` : `${minutes}m ${seconds % 60}s`;
}

export default function AdminPage() {
  const [status, setStatus] = useState<StatusPayload | null>(null);
  const [queueHistory, setQueueHistory] = useState<number[]>([]);
  const [paused, setPaused] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [apiState, setApiState] = useState<"connected" | "disconnected">("disconnected");
  const [wsState, setWsState] = useState<{ status: string; latencyMs: number | null }>({ status: "connecting", latencyMs: null });
  const [fetchError, setFetchError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch(`${API_URL}/admin/status`, { cache: "no-store" });
      if (!response.ok) throw new Error(`Status endpoint returned ${response.status}`);
      const next = await response.json() as StatusPayload;
      setStatus(next);
      setQueueHistory((previous) => [...previous, next.queue.depth].slice(-30));
      setLastUpdated(new Date());
      setApiState("connected");
      setFetchError(null);
    } catch (error) {
      setApiState("disconnected");
      setFetchError(error instanceof Error ? error.message : "Could not reach backend");
    }
  }, []);

  useEffect(() => {
    if (paused) return;
    const initialRefresh = window.setTimeout(() => void refresh(), 0);
    const interval = window.setInterval(() => void refresh(), 2_000);
    return () => { window.clearTimeout(initialRefresh); window.clearInterval(interval); };
  }, [paused, refresh]);

  useEffect(() => {
    let socket: WebSocket | null = null;
    let retryTimer = 0;
    let pingTimer = 0;
    let closed = false;
    let pingSentAt: number | null = null;

    const sendPing = () => {
      if (!socket || socket.readyState !== WebSocket.OPEN) return;
      pingSentAt = Date.now();
      socket.send(JSON.stringify({ type: "ping", ts: pingSentAt }));
    };

    const connect = () => {
      if (closed) return;
      setWsState({ status: "connecting", latencyMs: null });
      try {
        socket = new WebSocket(WS_URL);
        socket.onopen = () => {
          setWsState({ status: "connected", latencyMs: null });
          sendPing();
          pingTimer = window.setInterval(sendPing, 2_500);
        };
        socket.onmessage = (event) => {
          try {
            const payload = JSON.parse(event.data) as { type?: string; ts?: number };
            if (payload.type !== "pong" || typeof payload.ts !== "number") return;
            if (pingSentAt == null || payload.ts !== pingSentAt) return;
            const latency = Date.now() - pingSentAt;
            if (latency >= 0 && Number.isFinite(latency)) {
              setWsState({ status: "connected", latencyMs: Number(latency.toFixed(1)) });
            }
          } catch {
            // Ignore non-JSON stream messages used by the dashboard feed.
          }
        };
        socket.onerror = () => socket?.close();
        socket.onclose = () => {
          window.clearInterval(pingTimer);
          pingTimer = 0;
          pingSentAt = null;
          setWsState({ status: "disconnected", latencyMs: null });
          if (!closed) retryTimer = window.setTimeout(connect, 2_000);
        };
      } catch {
        setWsState({ status: "disconnected", latencyMs: null });
        if (!closed) retryTimer = window.setTimeout(connect, 2_000);
      }
    };
    connect();
    return () => {
      closed = true;
      window.clearTimeout(retryTimer);
      window.clearInterval(pingTimer);
      socket?.close();
    };
  }, []);

  const counters = status?.counters;
  const errors = status?.recentErrors ?? [];
  const wsClients = status?.connections.wsClients ?? 0;

  return <main className="min-h-screen bg-zinc-950 text-zinc-100">
    <header className="sticky top-0 z-20 border-b border-zinc-800/90 bg-zinc-950/95 backdrop-blur"><div className="mx-auto flex h-[68px] max-w-[1500px] items-center justify-between px-4 sm:px-7 lg:px-10">
      <div className="flex items-center gap-3"><div className="grid h-9 w-9 place-items-center rounded-lg border border-indigo-400/20 bg-indigo-500/10 text-indigo-300"><ShieldCheck size={19} /></div><div><div className="text-sm font-semibold tracking-tight">Vigil<span className="text-indigo-300">Pay</span></div><div className="mt-0.5 text-[10px] uppercase tracking-[.14em] text-zinc-600">System health</div></div></div>
      <div className="flex items-center gap-3"><div className={`flex items-center gap-2 rounded-full border px-3 py-1.5 ${apiState === "connected" ? "border-emerald-500/20 bg-emerald-500/5" : "border-rose-500/20 bg-rose-500/5"}`}><span className={`h-1.5 w-1.5 rounded-full ${apiState === "connected" ? "bg-emerald-400" : "bg-rose-400"}`} /><span className={`text-xs ${apiState === "connected" ? "text-emerald-300" : "text-rose-300"}`}>API {apiState}</span></div><Button variant="outline" onClick={() => setPaused((value) => !value)} className="h-8 text-xs">{paused ? <Play size={13} /> : <Pause size={13} />}{paused ? "Resume" : "Pause"}</Button><Link href="/dashboard" className="hidden items-center gap-1.5 text-xs text-zinc-400 hover:text-zinc-100 sm:flex"><ArrowLeft size={14} />Dashboard</Link></div>
    </div></header>

    <div className="mx-auto max-w-[1500px] space-y-5 px-4 pb-10 pt-7 sm:px-7 sm:pt-9 lg:px-10">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end"><div><div className="flex items-center gap-2 text-xs text-zinc-500"><span>Operations</span><span className="text-zinc-700">/</span><span className="text-zinc-300">System health</span></div><h1 className="mt-3 text-2xl font-semibold tracking-tight sm:text-[28px]">Backend status</h1><p className="mt-1.5 text-sm text-zinc-500">Queue, service connections, processing latency, and recent failures.</p></div><div className="flex items-center gap-2 text-xs text-zinc-500"><span className={`h-1.5 w-1.5 rounded-full ${paused ? "bg-amber-400" : "animate-pulse bg-emerald-400"}`} />{paused ? "Refresh paused" : "Polling every 2 seconds"}{lastUpdated && <span className="text-zinc-600">· Updated {lastUpdated.toLocaleTimeString()}</span>}</div></div>

      {fetchError && <div role="status" className="flex items-center gap-2 rounded-xl border border-rose-500/20 bg-rose-500/5 px-4 py-3 text-sm text-rose-300"><CircleAlert size={16} />{fetchError}</div>}

      <section aria-label="Connection status" className="grid gap-3 sm:grid-cols-3">
        <ConnectionChip name="Redis" status={status?.connections.redis.status ?? "checking"} latencyMs={status?.connections.redis.status === "in-memory" ? null : status?.connections.redisDataPath.p95} detail={status?.connections.redis.status === "in-memory" ? "local queue" : `Lua/pipeline P95 · ${status?.connections.redisDataPath.samples ?? 0} batches`} />
        <ConnectionChip name="Postgres" status={status?.connections.postgres.status ?? "checking"} latencyMs={status?.connections.postgres.latencyMs} detail={status?.connections.postgres.status === "in-memory" ? "local storage" : undefined} />
        <ConnectionChip name="WebSocket" status={wsState.status === "connected" ? "connected" : wsState.status} latencyMs={wsState.latencyMs} detail={`${wsClients} client${wsClients === 1 ? "" : "s"}`} showLatencyPlaceholder />
      </section>

      <section aria-label="Queue health" className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
        <Card><CardHeader className="flex-row items-start justify-between pb-3"><div><h2 className="text-sm font-semibold">Event queue</h2><p className="mt-1 text-xs text-zinc-500">Cumulative Redis totals since boot · produced = consumed + depth</p></div><span className="rounded-lg border border-zinc-800 bg-zinc-950 p-2 text-indigo-300"><Radio size={16} /></span></CardHeader><CardContent><div className="grid grid-cols-2 gap-4 sm:grid-cols-4"><div><div className="text-[10px] uppercase tracking-wider text-zinc-500">Depth</div><div className="mt-1.5 font-mono text-2xl font-semibold">{status?.queue.depth.toLocaleString() ?? "—"}</div></div><div><div className="text-[10px] uppercase tracking-wider text-zinc-500">Consumer lag</div><div className="mt-1.5 font-mono text-2xl font-semibold">{status?.queue.consumerLag.toLocaleString() ?? "—"}</div></div><div><div className="text-[10px] uppercase tracking-wider text-zinc-500">Produced (total)</div><div className="mt-1.5 font-mono text-2xl font-semibold">{status?.queue.produced.toLocaleString() ?? "—"}</div></div><div><div className="text-[10px] uppercase tracking-wider text-zinc-500">Consumed (total)</div><div className="mt-1.5 font-mono text-2xl font-semibold">{status?.queue.consumed.toLocaleString() ?? "—"}</div></div></div></CardContent></Card>
        <Card><CardHeader className="pb-3"><div className="flex items-center justify-between"><div><h2 className="text-sm font-semibold">Queue depth</h2><p className="mt-1 text-xs text-zinc-500">Recent samples · every 2 seconds</p></div><Sparkline values={queueHistory} /></div></CardHeader><CardContent className="flex items-center gap-2 text-xs text-zinc-500"><Activity size={14} className="text-indigo-300" />{queueHistory.length} samples · {queueHistory.length > 1 ? `${(queueHistory.length - 1) * 2}s shown` : "collecting history"}</CardContent></Card>
      </section>

      <section aria-label="Event counters" className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        <p className="col-span-2 text-xs text-zinc-500 sm:col-span-3 xl:col-span-6">60s rolling window across the consumer group vs cumulative totals since boot</p>
        <MetricCard label="Received (60s)" value={counters?.received.toLocaleString() ?? "—"} icon={Radio} />
        <MetricCard label="Scored (60s)" value={counters?.scored.toLocaleString() ?? "—"} icon={ShieldCheck} />
        <MetricCard label="Alerts (60s)" value={counters?.alerts.toLocaleString() ?? "—"} icon={CircleAlert} tone="text-amber-300" />
        <MetricCard label="Dropped (total)" value={counters?.dropped.toLocaleString() ?? "—"} icon={WifiOff} tone="text-rose-300" />
        <MetricCard label="Validation rejected (total)" value={counters?.validationRejected.toLocaleString() ?? "—"} icon={Terminal} />
        <MetricCard label="Errors (total)" value={counters?.errors.toLocaleString() ?? "—"} icon={CircleAlert} tone="text-rose-300" />
      </section>

      <section className="grid gap-4 lg:grid-cols-[minmax(0,.8fr)_minmax(0,1.2fr)]">
        <Card><CardHeader className="flex-row items-center justify-between pb-3"><div><h2 className="text-sm font-semibold">End-to-end latency</h2><p className="mt-1 text-xs text-zinc-500">Event received through alert broadcast</p></div><Gauge size={17} className="text-indigo-300" /></CardHeader><CardContent className="grid grid-cols-3 gap-3">{(["p50", "p95", "p99"] as const).map((key) => <div key={key} className="rounded-lg border border-zinc-800 bg-zinc-950 p-3"><div className="text-[10px] font-medium uppercase tracking-wider text-zinc-500">{key}</div><div className="mt-2 font-mono text-xl font-semibold text-zinc-100">{status?.latency[key] ?? "—"}<span className="ml-1 text-xs font-normal text-zinc-500">ms</span></div></div>)}</CardContent></Card>
        <Card><CardHeader className="flex-row items-center justify-between pb-3"><div><h2 className="text-sm font-semibold">Runtime</h2><p className="mt-1 text-xs text-zinc-500">API process health</p></div><Server size={17} className="text-indigo-300" /></CardHeader><CardContent className="grid grid-cols-2 gap-3 xl:grid-cols-4"><div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3"><div className="text-[10px] uppercase tracking-wider text-zinc-500">Uptime</div><div className="mt-2 font-mono text-lg font-semibold">{status ? formatDuration(status.system.uptimeSec) : "—"}</div></div><div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3"><div className="text-[10px] uppercase tracking-wider text-zinc-500">Event loop lag</div><div className="mt-2 font-mono text-lg font-semibold">{status?.system.eventLoopLagMs ?? "—"}<span className="ml-1 text-xs font-normal text-zinc-500">ms</span></div></div><div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3"><div className="text-[10px] uppercase tracking-wider text-zinc-500">Active workers</div><div className="mt-2 flex items-center gap-2 font-mono text-lg font-semibold"><Zap size={15} className="text-indigo-300" />{status?.system.activeWorkers ?? "—"}</div></div><div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3"><div className="text-[10px] uppercase tracking-wider text-zinc-500">Redis Lua/pipeline P95</div><div className="mt-2 font-mono text-lg font-semibold">{status?.connections.redisDataPath.p95 ?? "—"}<span className="ml-1 text-xs font-normal text-zinc-500">ms</span></div><div className="mt-1 text-[10px] text-zinc-600">{status?.connections.redisDataPath.samples ?? 0} samples</div></div></CardContent></Card>
      </section>

      <Card className="overflow-hidden"><CardHeader className="flex-row items-center justify-between border-b border-zinc-800"><div><div className="flex items-center gap-2"><h2 className="text-sm font-semibold">Recent errors</h2><Badge className="border-zinc-800 bg-zinc-950 font-mono text-[10px] text-zinc-500">{errors.length} / 20</Badge></div><p className="mt-1 text-xs text-zinc-500">Latest API and worker errors with stack traces</p></div><Clock3 size={16} className="text-zinc-600" /></CardHeader><ScrollArea className="max-h-[360px]">{errors.length ? <div className="divide-y divide-zinc-800/80">{errors.map((error, index) => <div key={`${error.ts}-${index}`} className="px-4 py-3 sm:px-5"><div className="flex flex-wrap items-center justify-between gap-2"><time className="font-mono text-[10px] text-zinc-600">{new Date(error.ts).toLocaleString()}</time><Badge className="border-rose-500/20 bg-rose-500/5 text-[10px] text-rose-300">error</Badge></div><p className="mt-2 break-words font-mono text-xs text-rose-200">{error.message}</p>{error.stack && <pre className="mt-2 whitespace-pre-wrap break-all font-mono text-[10px] leading-relaxed text-zinc-600">{error.stack}</pre>}</div>)}</div> : <div className="flex min-h-36 flex-col items-center justify-center px-6 text-center"><div className="mb-2 grid h-9 w-9 place-items-center rounded-full border border-zinc-800 bg-zinc-950 text-emerald-300"><ShieldCheck size={16} /></div><p className="text-sm text-zinc-400">No recent errors</p><p className="mt-1 text-xs text-zinc-600">Backend errors will appear here as they happen.</p></div>}</ScrollArea><div className="flex items-center justify-between border-t border-zinc-800 px-4 py-3 text-[11px] text-zinc-600 sm:px-5"><span>{paused ? "Polling paused" : "Auto-refresh active"}</span><span className="flex items-center gap-1"><RefreshCw size={11} className={!paused ? "animate-spin [animation-duration:3s]" : ""} />2s interval</span></div></Card>
      <footer className="flex items-center justify-between border-t border-zinc-900 pt-4 text-[11px] text-zinc-600"><span>VigilPay Operations</span><span className="flex items-center gap-1"><Database size={12} />Health snapshots are not persisted</span></footer>
    </div>
  </main>;
}
