"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createMockAlert, createMockBatch } from "@/lib/mock-alerts";
import type { Alert, TransactionEvent } from "@/lib/types";

// Backend mode is the default. Set NEXT_PUBLIC_MOCK_MODE=true for a standalone demo.
export const MOCK_MODE = process.env.NEXT_PUBLIC_MOCK_MODE === "true";
const API_URL = (process.env.NEXT_PUBLIC_API_URL || "http://localhost:8080").replace(/\/$/, "");
const WS_URL = process.env.NEXT_PUBLIC_WS_URL || API_URL.replace(/^http/, "ws") + "/stream";
const MAX_ALERTS = 160;
const ALERT_THRESHOLD = 80;

export type LiveMetrics = {
  totalEvents: number;
  anomaliesFlagged: number;
  p99Latency: number;
  eventsPerSec: number;
};

const emptyMetrics: LiveMetrics = { totalEvents: 0, anomaliesFlagged: 0, p99Latency: 0, eventsPerSec: 0 };

function normalizeAlert(value: unknown): Alert | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  const rawTransaction = (candidate.transaction ?? candidate.event ?? candidate) as Record<string, unknown>;
  const rawRisk = (candidate.riskScore ?? candidate.score) as number | Record<string, unknown> | undefined;
  const totalScore = typeof rawRisk === "number" ? rawRisk : typeof rawRisk?.totalScore === "number" ? rawRisk.totalScore : undefined;
  if (totalScore === undefined || typeof rawTransaction.merchant !== "string") return null;

  const id = typeof candidate.id === "string" ? candidate.id : typeof candidate.eventId === "string" ? candidate.eventId : typeof rawTransaction.id === "string" ? rawTransaction.id : null;
  const rawTimestamp = candidate.createdAt ?? rawTransaction.ts;
  const timestamp = typeof rawTimestamp === "number" ? new Date(rawTimestamp).toISOString() : typeof rawTimestamp === "string" ? rawTimestamp : null;
  if (!id || !timestamp) return null;

  const rawGeo = rawTransaction.geo;
  const geo = typeof rawGeo === "string"
    ? rawGeo
    : rawGeo && typeof rawGeo === "object" && "lat" in rawGeo && "lng" in rawGeo
      ? `${Number((rawGeo as { lat: number }).lat).toFixed(2)}, ${Number((rawGeo as { lng: number }).lng).toFixed(2)}`
      : "Unknown";
  const transaction: TransactionEvent = {
    id: typeof rawTransaction.id === "string" ? rawTransaction.id : id,
    ts: typeof rawTransaction.ts === "number" ? new Date(rawTransaction.ts).toISOString() : typeof rawTransaction.ts === "string" ? rawTransaction.ts : timestamp,
    cardId: typeof rawTransaction.cardId === "string" ? rawTransaction.cardId : "Unknown",
    amount: typeof rawTransaction.amount === "number" ? rawTransaction.amount : 0,
    currency: typeof rawTransaction.currency === "string" ? rawTransaction.currency : "USD",
    merchant: rawTransaction.merchant,
    merchantCategory: typeof rawTransaction.merchantCategory === "string" ? rawTransaction.merchantCategory : "Other",
    geo,
    deviceId: typeof rawTransaction.deviceId === "string" ? rawTransaction.deviceId : "Unknown",
  };
  const rawDecision = typeof rawRisk === "object" ? rawRisk.decision : undefined;
  const decision = rawDecision === "block" || rawDecision === "decline" ? "decline" : rawDecision === "review" ? "review" : "approve";
  const reasons = Array.isArray(candidate.reasons) ? candidate.reasons.filter((reason): reason is string => typeof reason === "string") : [];
  const rules = Array.isArray(candidate.rules) ? candidate.rules as Alert["rules"] : [];
  return {
    id,
    eventId: typeof candidate.eventId === "string" ? candidate.eventId : id,
    score: { eventId: id, totalScore, decision },
    reasons,
    createdAt: timestamp,
    transaction,
    rules,
    latencyMs: typeof candidate.latencyMs === "number" ? candidate.latencyMs : 0,
  };
}

function normalizeMetrics(value: unknown): LiveMetrics {
  if (!value || typeof value !== "object") return emptyMetrics;
  const source = value as Partial<LiveMetrics>;
  return {
    totalEvents: Number(source.totalEvents) || 0,
    anomaliesFlagged: Number(source.anomaliesFlagged) || 0,
    p99Latency: Number(source.p99Latency) || 0,
    eventsPerSec: Number(source.eventsPerSec) || 0,
  };
}

export function useAlerts() {
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [paused, setPaused] = useState(false);
  const [connection, setConnection] = useState<"connected" | "reconnecting">("reconnecting");
  const [metrics, setMetrics] = useState<LiveMetrics>(emptyMetrics);
  const pausedRef = useRef(false);
  const receivedRef = useRef<number[]>([]);

  const append = useCallback((alert: Alert) => {
    if (pausedRef.current) return;
    setAlerts((current) => [alert, ...current.filter((item) => item.id !== alert.id)].slice(0, MAX_ALERTS));
    const now = Date.now();
    receivedRef.current = [...receivedRef.current.filter((time) => now - time < 5000), now];
    setMetrics((current) => ({
      ...current,
      totalEvents: current.totalEvents + 1,
      anomaliesFlagged: current.anomaliesFlagged + (alert.score.totalScore >= ALERT_THRESHOLD ? 1 : 0),
      p99Latency: Math.max(current.p99Latency, alert.latencyMs),
      eventsPerSec: Math.round(receivedRef.current.length / 5),
    }));
  }, []);

  useEffect(() => {
    if (MOCK_MODE) {
      const initTimer = window.setTimeout(() => {
        setAlerts(createMockBatch(18));
        setMetrics({ totalEvents: 12_846, anomaliesFlagged: 284, p99Latency: 84, eventsPerSec: 1_240 });
        setConnection("connected");
      }, 0);
      const timer = window.setInterval(() => append(createMockAlert()), 1800);
      return () => {
        window.clearTimeout(initTimer);
        window.clearInterval(timer);
      };
    }

    let socket: WebSocket | null = null;
    let retryTimer = 0;
    let metricTimer = 0;
    let closed = false;

    const loadHistory = async () => {
      try {
        const response = await fetch(`${API_URL}/events?limit=${MAX_ALERTS}`);
        if (!response.ok) return;
        const payload = await response.json() as { events?: unknown[]; metrics?: unknown };
        const history = (payload.events ?? []).map(normalizeAlert).filter((alert): alert is Alert => Boolean(alert));
        setAlerts((current) => [...current, ...history].filter((alert, index, all) => all.findIndex((item) => item.id === alert.id) === index).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, MAX_ALERTS));
        if (payload.metrics) setMetrics(normalizeMetrics(payload.metrics));
      } catch {
        // WebSocket reconnects independently; keeping the page usable is preferable if history is unavailable.
      }
    };

    const refreshMetrics = async () => {
      try {
        const response = await fetch(`${API_URL}/events/metrics`);
        if (response.ok) setMetrics(normalizeMetrics(await response.json()));
      } catch {
        // Metrics will be refreshed on the next interval.
      }
    };

    const connect = () => {
      if (closed) return;
      setConnection("reconnecting");
      try {
        socket = new WebSocket(WS_URL);
        socket.onopen = () => setConnection("connected");
        socket.onmessage = (message) => {
          try {
            const alert = normalizeAlert(JSON.parse(message.data));
            if (alert) append(alert);
          } catch {
            // Ignore malformed messages and keep the stream open.
          }
        };
        socket.onerror = () => socket?.close();
        socket.onclose = () => {
          setConnection("reconnecting");
          if (!closed) retryTimer = window.setTimeout(connect, 2000);
        };
      } catch {
        setConnection("reconnecting");
        if (!closed) retryTimer = window.setTimeout(connect, 2000);
      }
    };

    void loadHistory();
    void refreshMetrics();
    connect();
    metricTimer = window.setInterval(() => void refreshMetrics(), 5000);
    return () => {
      closed = true;
      window.clearTimeout(retryTimer);
      window.clearInterval(metricTimer);
      socket?.close();
    };
  }, [append]);

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  return { alerts, paused, setPaused, connection, metrics };
}
