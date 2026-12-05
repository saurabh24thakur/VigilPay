import type { TransactionEvent } from "@vigilpay/shared";
import { randomUUID } from "node:crypto";

const MERCHANTS = ["Amazon", "Flipkart", "Swiggy", "Uber", "Myntra", "CryptoX", "GiftCardStore", "CasinoBet"];
const CATEGORIES = ["retail", "food", "travel", "crypto", "gift_cards", "gambling"];

/** Generate a believable synthetic transaction event. */
export function generateEvent(): TransactionEvent {
  const cat = CATEGORIES[Math.floor(Math.random() * CATEGORIES.length)];
  const base = Math.random() * 2_000;
  return {
    id: randomUUID(),
    ts: Date.now(),
    cardId: `card-${Math.floor(Math.random() * 1000)}`,
    amount: Math.random() < 0.06 ? base * 20 : base, // ~6% anomalous amounts
    currency: "INR",
    merchant: MERCHANTS[Math.floor(Math.random() * MERCHANTS.length)],
    merchantCategory: cat,
    geo: { lat: 20 + Math.random() * 10, lng: 75 + Math.random() * 10 },
    deviceId: `dev-${Math.floor(Math.random() * 500)}`,
  };
}
