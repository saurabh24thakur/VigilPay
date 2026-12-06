"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { Activity, Bell, ChevronDown, ChevronRight, CircleHelp, Clock3, CreditCard, ExternalLink, Filter, Pause, Play, Radio, Search, ShieldAlert, ShieldCheck, X } from "lucide-react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useAlerts } from "@/hooks/use-alerts";
import type { Alert } from "@/lib/types";
import { Badge, Button, Card, CardContent, CardHeader, Dialog, DialogContent, DialogTitle, ScrollArea, Select, Tabs, TabsList, TabsTrigger } from "@/components/ui/primitives";

type Severity = "all" | "warn" | "critical";
const scoreTone = (score: number) => score < 40
  ? { text: "text-emerald-300", border: "border-emerald-500/25", bg: "bg-emerald-500/10", dot: "bg-emerald-400" }
  : score < 60 ? { text: "text-amber-300", border: "border-amber-500/25", bg: "bg-amber-500/10", dot: "bg-amber-400" }
    : { text: "text-rose-300", border: "border-rose-500/25", bg: "bg-rose-500/10", dot: "bg-rose-400" };
const timeAgo = (date: string) => {
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(date).getTime()) / 1000));
  return seconds < 3 ? "just now" : seconds < 60 ? `${seconds}s ago` : `${Math.floor(seconds / 60)}m ago`;
};
const money = (amount: number, currency: string) => new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format(amount);

export function Sparkline({ values, color = "#818cf8" }: { values: number[]; color?: string }) {
  const max = Math.max(...values, 1); const min = Math.min(...values);
  const points = values.map((value, index) => `${(index / (values.length - 1)) * 100},${30 - ((value - min) / Math.max(1, max - min)) * 24}`).join(" ");
  return <svg viewBox="0 0 100 34" preserveAspectRatio="none" className="h-9 w-24 overflow-visible" aria-hidden="true"><polyline points={points} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

export function KpiCard({ title, value, suffix, values, icon: Icon, color }: { title: string; value: string; suffix?: string; values: number[]; icon: typeof Activity; color: string }) {
  return <Card className="min-w-0 flex-1"><CardContent className="p-4 sm:p-5">
    <div className="flex items-center justify-between"><span className="text-[11px] font-medium uppercase tracking-[.12em] text-zinc-500">{title}</span><span className="rounded-lg border border-zinc-800 bg-zinc-950 p-2 text-zinc-500"><Icon size={15} /></span></div>
    <div className="mt-4 flex items-end justify-between gap-3"><div><div className="font-mono text-[26px] font-semibold tracking-tight text-zinc-100 sm:text-3xl">{value}<span className="ml-1 text-sm font-medium text-zinc-500">{suffix}</span></div><div className="mt-1 flex items-center gap-1 text-[11px] text-emerald-600"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />Live <span className="text-zinc-500">from API</span></div></div><Sparkline values={values} color={color} /></div>
  </CardContent></Card>;
}

export function AlertRow({ alert, selected, expanded, onSelect, onExpand }: { alert: Alert; selected: boolean; expanded: boolean; onSelect: () => void; onExpand: () => void }) {
  const tone = scoreTone(alert.score.totalScore);
  return <div className={`border-b border-zinc-800/80 transition-colors last:border-0 ${selected ? "bg-indigo-500/[.045]" : "hover:bg-zinc-800/35"}`}>
    <div role="button" tabIndex={0} onClick={onSelect} onKeyDown={(event) => { if (event.key === "Enter") onSelect(); }} className="flex cursor-pointer items-center gap-3 px-4 py-3.5 sm:gap-4 sm:px-5">
      <Badge className={`min-w-[46px] justify-center border font-mono text-sm font-semibold ${tone.text} ${tone.bg} ${tone.border}`}>{alert.score.totalScore}</Badge>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2"><span className="truncate text-sm font-medium text-zinc-200">{alert.transaction.merchant}</span><Badge className="hidden border-zinc-800 bg-zinc-950 text-[10px] text-zinc-500 sm:inline-flex">{alert.transaction.merchantCategory}</Badge></div>
        <div className="mt-1 flex min-w-0 items-center gap-2 text-xs text-zinc-500"><span className="font-medium text-zinc-300">{money(alert.transaction.amount, alert.transaction.currency)}</span><span className="text-zinc-700">·</span><span className="truncate font-mono">{alert.transaction.cardId}</span></div>
      </div>
      <div className="hidden text-right sm:block"><div className="font-mono text-xs text-zinc-400">{alert.transaction.geo.split(",")[0]}</div><div className="mt-1 text-[11px] text-zinc-600">{timeAgo(alert.createdAt)}</div></div>
      <div className="text-[11px] text-zinc-600 sm:hidden">{timeAgo(alert.createdAt)}</div>
      <button type="button" aria-label={expanded ? "Hide rules" : "Show rules"} onClick={(event) => { event.stopPropagation(); onExpand(); }} className="rounded-md p-1.5 text-zinc-600 hover:bg-zinc-800 hover:text-zinc-300">{expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}</button>
    </div>
    {expanded && <div className="flex flex-wrap gap-2 px-5 pb-4 pl-[76px]">{alert.reasons.length ? alert.reasons.map((reason) => <Badge key={reason} className="border-zinc-800 bg-zinc-950 text-[10px] text-zinc-400">{reason}</Badge>) : <span className="text-xs text-zinc-600">No elevated rules contributed.</span>}</div>}
  </div>;
}

export function DetailDrawer({ alert, onClose }: { alert: Alert | null; onClose: () => void }) {
  return <Dialog open={Boolean(alert)} onOpenChange={(open) => { if (!open) onClose(); }}><DialogContent>
    {alert && <>
      <div className="flex items-start justify-between"><div><p className="text-xs font-medium uppercase tracking-[.14em] text-zinc-500">Transaction detail</p><DialogTitle className="mt-2">{alert.transaction.merchant}</DialogTitle><p className="mt-1 font-mono text-xs text-zinc-500">{alert.id}</p></div><Button variant="ghost" aria-label="Close details" onClick={onClose}><X size={17} /></Button></div>
      <div className="mt-6 flex items-center gap-4 rounded-xl border border-zinc-800 bg-zinc-900 p-4"><div className={`grid h-14 w-14 place-items-center rounded-xl border font-mono text-xl font-semibold ${scoreTone(alert.score.totalScore).text} ${scoreTone(alert.score.totalScore).bg} ${scoreTone(alert.score.totalScore).border}`}>{alert.score.totalScore}</div><div><div className="text-sm font-medium capitalize text-zinc-200">{alert.score.decision} decision</div><div className="mt-1 text-xs text-zinc-500">Risk score · 0–100</div></div><span className="ml-auto rounded-md bg-zinc-950 px-2 py-1 font-mono text-xs text-zinc-400">{alert.latencyMs} ms</span></div>
      <section className="mt-7"><h3 className="text-xs font-semibold uppercase tracking-[.12em] text-zinc-500">Transaction</h3><div className="mt-3 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-zinc-800 bg-zinc-800">{[["Amount", money(alert.transaction.amount, alert.transaction.currency)], ["Card", alert.transaction.cardId], ["Category", alert.transaction.merchantCategory], ["Location", alert.transaction.geo], ["Device", alert.transaction.deviceId], ["Event time", new Date(alert.transaction.ts).toLocaleString()]].map(([label, value]) => <div key={label} className="bg-zinc-900 p-3.5"><div className="text-[11px] text-zinc-500">{label}</div><div className="mt-1 break-words text-sm text-zinc-200">{value}</div></div>)}</div></section>
      <section className="mt-7"><div className="flex items-center justify-between"><h3 className="text-xs font-semibold uppercase tracking-[.12em] text-zinc-500">Contributing rules</h3><span className="text-[11px] text-zinc-600">Score · weight</span></div><div className="mt-3 space-y-2">{alert.rules.map((rule) => <div key={rule.name} className="rounded-xl border border-zinc-800 bg-zinc-900 p-3.5"><div className="flex items-center justify-between gap-3"><span className="text-sm font-medium text-zinc-200">{rule.name}</span><span className="whitespace-nowrap font-mono text-xs text-zinc-300">{rule.score} <span className="text-zinc-600">·</span> {Math.round(rule.weight * 100)}%</span></div><p className="mt-1.5 text-xs leading-relaxed text-zinc-500">{rule.detail}</p><div className="mt-3 h-1 overflow-hidden rounded-full bg-zinc-800"><div className="h-full rounded-full bg-indigo-400" style={{ width: `${Math.min(rule.score, 100)}%` }} /></div></div>)}</div></section>
    </>}
  </DialogContent></Dialog>;
}

export default function Home() {
  const { alerts, paused, setPaused, connection, metrics } = useAlerts();
  const [severity, setSeverity] = useState<Severity>("all");
  const [category, setCategory] = useState("all");
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [selected, setSelected] = useState<Alert | null>(null);
  const [tab, setTab] = useState("all");
  const feedRef = useRef<HTMLDivElement>(null);

  useEffect(() => { if (!paused && feedRef.current) feedRef.current.scrollTo({ top: 0, behavior: "smooth" }); }, [alerts.length, paused]);
  const categories = useMemo(() => ["all", ...Array.from(new Set(alerts.map((alert) => alert.transaction.merchantCategory))).sort()], [alerts]);
  const filtered = useMemo(() => alerts.filter((alert) => {
    const severityMatch = severity === "all" || (severity === "warn" ? alert.score.decision === "review" : alert.score.decision === "decline");
    const categoryMatch = category === "all" || alert.transaction.merchantCategory === category;
    const searchMatch = alert.transaction.cardId.toLowerCase().includes(query.trim().toLowerCase());
    const tabMatch = tab === "all" || (tab === "flagged" ? alert.score.decision !== "approve" : alert.score.decision === "decline");
    return severityMatch && categoryMatch && searchMatch && tabMatch;
  }), [alerts, severity, category, query, tab]);
  const decisionCounts = useMemo(() => {
    const approve = alerts.filter((alert) => alert.score.decision === "approve").length;
    const review = alerts.filter((alert) => alert.score.decision === "review").length;
    const decline = alerts.filter((alert) => alert.score.decision === "decline").length;
    return { approve, review, decline };
  }, [alerts]);
  const buckets = useMemo(() => Array.from({ length: 10 }, (_, index) => ({ bucket: `${index * 10}–${index * 10 + 9}`, count: alerts.filter((alert) => Math.floor(alert.score.totalScore / 10) === index).length })), [alerts]);

  return <main className="dashboard-light min-h-screen bg-zinc-950 text-zinc-100">
    <header className="sticky top-0 z-20 border-b border-zinc-800/90 bg-zinc-950/95 backdrop-blur"><div className="mx-auto flex h-[68px] max-w-[1600px] items-center justify-between px-4 sm:px-7 lg:px-10">
      <div className="flex items-center gap-3"><div className="grid h-9 w-9 place-items-center rounded-lg border border-indigo-400/20 bg-indigo-500/10 text-indigo-300"><ShieldCheck size={19} /></div><div><div className="text-sm font-semibold tracking-tight">Vigil<span className="text-indigo-300">Pay</span></div><div className="mt-0.5 text-[10px] uppercase tracking-[.14em] text-zinc-600">Risk operations</div></div><div className="mx-3 hidden h-7 w-px bg-zinc-800 sm:block" /><div className="hidden text-xs text-zinc-500 sm:block">Live monitoring <span className="mx-1.5 text-zinc-700">/</span> Payments</div></div>
      <div className="flex items-center gap-3"><Link href="/admin" className="hidden text-xs font-medium text-zinc-500 transition hover:text-indigo-300 sm:inline">System health</Link><div className="flex items-center gap-2 rounded-full border border-zinc-800 bg-zinc-900/70 px-3 py-1.5"><span className={`relative flex h-2 w-2 ${connection === "connected" ? "" : "opacity-50"}`}><span className={`absolute inline-flex h-full w-full rounded-full ${connection === "connected" ? "animate-ping bg-emerald-400/60" : "bg-amber-400/50"}`} /><span className={`relative inline-flex h-2 w-2 rounded-full ${connection === "connected" ? "bg-emerald-400" : "bg-amber-400"}`} /></span><span className={`text-xs ${connection === "connected" ? "text-emerald-300" : "text-amber-300"}`}>{connection}</span></div><button aria-label="Notifications" className="relative rounded-lg p-2 text-zinc-500 hover:bg-zinc-900 hover:text-zinc-200"><Bell size={17} /><span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-rose-400" /></button><div className="hidden h-8 w-8 place-items-center rounded-full border border-zinc-700 bg-zinc-800 text-xs font-medium text-zinc-300 sm:grid">OP</div></div>
    </div></header>

    <div className="mx-auto max-w-[1600px] px-4 pb-10 pt-7 sm:px-7 sm:pt-9 lg:px-10">
      <div className="mb-6 flex flex-col justify-between gap-3 sm:flex-row sm:items-end"><div><div className="flex items-center gap-2 text-xs text-zinc-500"><span>Monitoring</span><ChevronRight size={13} /><span className="text-zinc-300">Overview</span></div><h1 className="mt-3 text-2xl font-semibold tracking-tight text-zinc-100 sm:text-[28px]">Payment risk overview</h1><p className="mt-1.5 text-sm text-zinc-500">Real-time transaction signals and fraud activity.</p></div><div className="flex items-center gap-2 text-xs text-zinc-500"><span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />Last updated just now <span className="text-zinc-700">·</span> Rolling 60 min</div></div>

      <section aria-label="Key metrics" className="flex flex-wrap gap-3 sm:gap-4">
        <KpiCard title="Total events" value={metrics.totalEvents.toLocaleString("en-US")} values={[17, 22, 18, 29, 24, 31, 28, 39, 33, 44, 38, 52]} icon={Activity} color="#4f46e5" />
        <KpiCard title="Anomalies flagged" value={metrics.anomaliesFlagged.toLocaleString("en-US")} values={[21, 18, 28, 24, 34, 29, 40, 31, 37, 48, 43, 54]} icon={ShieldAlert} color="#e11d48" />
        <KpiCard title="P99 latency" value={String(metrics.p99Latency)} suffix="ms" values={[42, 38, 45, 39, 31, 35, 29, 33, 26, 28, 23, 20]} icon={Clock3} color="#059669" />
        <KpiCard title="Events / sec" value={String(metrics.eventsPerSec)} values={[22, 24, 20, 33, 28, 36, 31, 42, 38, 49, 45, 57]} icon={Radio} color="#4f46e5" />
      </section>

      <section className="mt-5 grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <Card className="min-w-0 overflow-hidden"><CardHeader className="gap-4 border-b border-zinc-800 px-4 py-4 sm:px-5"><div className="flex flex-wrap items-center justify-between gap-3"><div className="flex items-center gap-3"><div className="grid h-9 w-9 place-items-center rounded-lg bg-rose-500/10 text-rose-300"><ShieldAlert size={17} /></div><div><h2 className="text-sm font-semibold text-zinc-100">Live alert feed</h2><p className="mt-0.5 text-xs text-zinc-500">Streaming transaction risk signals</p></div><Badge className="border-zinc-800 bg-zinc-950 font-mono text-[10px] text-zinc-500">{alerts.length} events</Badge></div><Button variant="outline" onClick={() => setPaused(!paused)} className="h-8 text-xs">{paused ? <Play size={13} /> : <Pause size={13} />}{paused ? "Resume stream" : "Pause stream"}</Button></div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"><Tabs><TabsList><TabsTrigger active={tab === "all"} onClick={() => setTab("all")}>All events</TabsTrigger><TabsTrigger active={tab === "flagged"} onClick={() => setTab("flagged")}>Flagged</TabsTrigger><TabsTrigger active={tab === "critical"} onClick={() => setTab("critical")}>Critical</TabsTrigger></TabsList></Tabs><div className="flex flex-wrap items-center gap-2"><div className="relative min-w-[130px] flex-1 sm:flex-none"><Filter className="pointer-events-none absolute left-2.5 top-2.5 text-zinc-600" size={14} /><Select aria-label="Filter by severity" value={severity} onChange={(event) => setSeverity(event.target.value as Severity)} className="w-full pl-8 sm:w-[132px]"><option value="all">All severity</option><option value="warn">Warning</option><option value="critical">Critical</option></Select></div><Select aria-label="Filter by merchant category" value={category} onChange={(event) => setCategory(event.target.value)} className="min-w-0 flex-1 sm:w-[150px] sm:flex-none">{categories.map((item) => <option key={item} value={item}>{item === "all" ? "All categories" : item}</option>)}</Select><label className="relative min-w-[130px] flex-1 sm:flex-none"><Search className="pointer-events-none absolute left-2.5 top-2.5 text-zinc-600" size={14} /><input aria-label="Search by card" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search card" className="h-9 w-full rounded-lg border border-zinc-800 bg-zinc-900 pl-8 pr-3 text-sm text-zinc-200 outline-none placeholder:text-zinc-600 focus:border-indigo-500 sm:w-[142px]" /></label></div></div>
        </CardHeader><ScrollArea ref={feedRef} className="max-h-[600px] min-h-[390px]">{filtered.length ? filtered.map((alert) => <AlertRow key={alert.id} alert={alert} selected={selected?.id === alert.id} expanded={expanded === alert.id} onSelect={() => setSelected(alert)} onExpand={() => setExpanded(expanded === alert.id ? null : alert.id)} />) : <div className="flex min-h-[390px] flex-col items-center justify-center px-6 text-center"><div className="mb-3 grid h-11 w-11 place-items-center rounded-full border border-zinc-800 bg-zinc-950 text-zinc-600"><Search size={18} /></div><p className="text-sm font-medium text-zinc-400">No alerts match these filters</p><p className="mt-1 text-xs text-zinc-600">Try a different severity, category, or card number.</p></div>}</ScrollArea><div className="flex items-center justify-between border-t border-zinc-800 px-5 py-3"><span className="text-[11px] text-zinc-600">Showing {filtered.length} of {alerts.length} recent events</span><button className="flex items-center gap-1 text-[11px] text-indigo-300 hover:text-indigo-200">View event log <ExternalLink size={11} /></button></div></Card>

        <div className="space-y-4"><Card><CardHeader className="flex-row items-start justify-between pb-2"><div><h2 className="text-sm font-semibold text-zinc-100">Score distribution</h2><p className="mt-1 text-xs text-zinc-500">Risk scores across recent events</p></div><button title="Risk score distribution" className="text-zinc-600"><CircleHelp size={15} /></button></CardHeader><CardContent className="px-3 pb-4"><div className="mb-4 flex items-baseline gap-2 px-2"><span className="font-mono text-2xl font-semibold text-zinc-100">{alerts.length}</span><span className="text-xs text-zinc-500">scored events</span></div><div className="h-[225px] w-full"><ResponsiveContainer width="100%" height="100%"><BarChart data={buckets} margin={{ top: 4, right: 6, left: -22, bottom: 0 }}><CartesianGrid vertical={false} stroke="#e2e8f0" strokeDasharray="3 5" /><XAxis dataKey="bucket" tick={{ fill: "#94a3b8", fontSize: 9 }} tickLine={false} axisLine={false} interval={0} /><YAxis allowDecimals={false} tick={{ fill: "#94a3b8", fontSize: 10 }} tickLine={false} axisLine={false} /><Tooltip cursor={{ fill: "#f1f5f9", opacity: 0.8 }} contentStyle={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: 10, fontSize: 12, color: "#1e293b", boxShadow: "0 8px 24px rgba(15,23,42,.08)" }} labelStyle={{ color: "#64748b" }} /><Bar dataKey="count" name="Events" fill="#4f46e5" radius={[4, 4, 0, 0]} maxBarSize={22} /></BarChart></ResponsiveContainer></div><div className="mt-2 flex items-center justify-center gap-2 text-[10px] text-zinc-600"><span className="h-2 w-2 rounded-sm bg-indigo-400" />Risk score</div></CardContent></Card>
          <Card><CardHeader className="pb-3"><h2 className="text-sm font-semibold text-zinc-100">Decision mix</h2><p className="text-xs text-zinc-500">Current stream breakdown</p></CardHeader><CardContent className="space-y-3"><div className="flex items-center justify-between"><span className="flex items-center gap-2 text-xs text-zinc-400"><span className="h-2 w-2 rounded-full bg-emerald-400" />Approve</span><span className="font-mono text-xs text-zinc-300">{decisionCounts.approve}</span></div><div className="flex items-center justify-between"><span className="flex items-center gap-2 text-xs text-zinc-400"><span className="h-2 w-2 rounded-full bg-amber-400" />Review</span><span className="font-mono text-xs text-zinc-300">{decisionCounts.review}</span></div><div className="flex items-center justify-between"><span className="flex items-center gap-2 text-xs text-zinc-400"><span className="h-2 w-2 rounded-full bg-rose-400" />Decline</span><span className="font-mono text-xs text-zinc-300">{decisionCounts.decline}</span></div><div className="flex h-1.5 overflow-hidden rounded-full bg-zinc-800"><span className="bg-emerald-400" style={{ width: `${alerts.length ? decisionCounts.approve / alerts.length * 100 : 0}%` }} /><span className="bg-amber-400" style={{ width: `${alerts.length ? decisionCounts.review / alerts.length * 100 : 0}%` }} /><span className="bg-rose-400" style={{ width: `${alerts.length ? decisionCounts.decline / alerts.length * 100 : 0}%` }} /></div></CardContent></Card>
        </div>
      </section>
      <footer className="mt-7 flex flex-col justify-between gap-2 border-t border-zinc-900 pt-4 text-[11px] text-zinc-600 sm:flex-row"><span>VigilPay Risk Operations <span className="mx-1 text-zinc-800">·</span> Development environment</span><span className="flex items-center gap-1"><CreditCard size={12} /> PCI data masked <span className="mx-1 text-zinc-800">·</span> Secure stream</span></footer>
    </div>
    <DetailDrawer alert={selected} onClose={() => setSelected(null)} />
  </main>;
}
