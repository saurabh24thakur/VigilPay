import type { TransactionEvent } from "@vigilpay/shared";
import { randomUUID } from "node:crypto";

const NORMAL_MERCHANTS = [
  { name: "Amazon", category: "retail" },
  { name: "Flipkart", category: "retail" },
  { name: "Swiggy", category: "food" },
  { name: "Uber", category: "travel" },
  { name: "Myntra", category: "retail" },
];
const HIGH_RISK_MERCHANTS = [
  { name: "CryptoX", category: "crypto" },
  { name: "GiftCardStore", category: "gift_cards" },
  { name: "CasinoBet", category: "gambling" },
];
const DEFAULT_ANOMALY_RATE = 0.008;
const configuredRate = Number(process.env.TARGET_ANOMALY_RATE ?? DEFAULT_ANOMALY_RATE);
export const TARGET_ANOMALY_RATE = Number.isFinite(configuredRate) ? Math.min(0.25, Math.max(0, configuredRate)) : DEFAULT_ANOMALY_RATE;
const MUMBAI = { lat: 19.076, lng: 72.878 };
const DELHI = { lat: 28.614, lng: 77.209 };

type CardProfile = {
  cardId: string;
  averageAmount: number;
  amountTotal: number;
  amountCount: number;
  geo: { lat: number; lng: number };
  deviceId: string;
  initialized: boolean;
};

// Reuse a bounded card set so velocity, device, and location rules see realistic per-card history.
const cards: CardProfile[] = Array.from({ length: 15_000 }, (_, index) => ({
  cardId: `card-${index}`,
  averageAmount: 250 + Math.random() * 1_750,
  amountTotal: 0,
  amountCount: 0,
  geo: MUMBAI,
  deviceId: `device-${index}-primary`,
  initialized: false,
}));

/** Generate synthetic traffic with a configurable, labeled anomaly share (~0.8% by default). */
export function generateEvent(): TransactionEvent {
  const profile = cards[Math.floor(Math.random() * cards.length)];
  const injectAnomaly = profile.initialized && Math.random() < TARGET_ANOMALY_RATE;
  const merchant = injectAnomaly
    ? HIGH_RISK_MERCHANTS[Math.floor(Math.random() * HIGH_RISK_MERCHANTS.length)]!
    : Math.random() < 0.02
      ? HIGH_RISK_MERCHANTS[Math.floor(Math.random() * HIGH_RISK_MERCHANTS.length)]!
      : NORMAL_MERCHANTS[Math.floor(Math.random() * NORMAL_MERCHANTS.length)]!;
  const amount = injectAnomaly
    ? Math.max(10_000, profile.averageAmount * 6)
    : profile.averageAmount * (0.75 + Math.random() * 0.5);
  const geo = injectAnomaly
    ? profile.geo.lat < 24 ? DELHI : MUMBAI
    : profile.geo;
  const deviceId = injectAnomaly ? `device-${profile.cardId}-new-${randomUUID()}` : profile.deviceId;

  const event: TransactionEvent = {
    id: randomUUID(),
    ts: Date.now(),
    cardId: profile.cardId,
    amount: Math.round(amount * 100) / 100,
    currency: "INR",
    merchant: merchant.name,
    merchantCategory: merchant.category,
    geo: { ...geo },
    deviceId,
  };

  if (!injectAnomaly) {
    profile.amountTotal += event.amount;
    profile.amountCount += 1;
    profile.averageAmount = profile.amountTotal / profile.amountCount;
    profile.geo = event.geo;
    profile.deviceId = event.deviceId;
  }
  profile.initialized = true;
  return event;
}
