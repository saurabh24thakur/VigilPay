import type { Alert } from "@/lib/types";

const merchants = [
  ["Northstar Electronics", "Electronics"], ["Aster & Oak", "Retail"],
  ["Metroline Tickets", "Travel"], ["Juniper Market", "Groceries"],
  ["Harbor House", "Dining"], ["Cloudnine Digital", "Digital goods"],
  ["Cedar Pharmacy", "Health"], ["Forma Studio", "Retail"],
];
const locations = ["New York, US", "London, GB", "Singapore, SG", "Austin, US", "Berlin, DE", "Toronto, CA"];
const ruleNames = ["Velocity spike", "Unusual location", "Device mismatch", "Amount deviation", "Merchant risk"];

export function createMockAlert(): Alert {
  const id = `evt_${Math.random().toString(36).slice(2, 10)}`;
  const score = Math.floor(Math.random() * 100);
  const [merchant, merchantCategory] = merchants[Math.floor(Math.random() * merchants.length)];
  const rules = ruleNames.map((name, index) => {
    const weight = [0.28, 0.24, 0.2, 0.16, 0.12][index];
    const points = Math.round(Math.random() * score * weight * 1.7);
    return { name, score: Math.min(100, points), weight, detail: ["Multiple attempts in a short window", "Transaction origin differs from recent activity", "First seen on this device", "Outside the cardholder's typical range", "Elevated merchant risk signal"][index] };
  });
  const decision = score >= 70 ? "decline" : score >= 40 ? "review" : "approve";
  return {
    id, eventId: id, score: { eventId: id, totalScore: score, decision },
    reasons: rules.filter((rule) => rule.score >= 10).sort((a, b) => b.score - a.score).slice(0, 3).map((rule) => rule.name),
    createdAt: new Date().toISOString(), latencyMs: Math.floor(18 + Math.random() * 120),
    transaction: {
      id, ts: new Date().toISOString(), cardId: `•••• ${Math.floor(1000 + Math.random() * 9000)}`,
      amount: Math.round((8 + Math.random() * 1100) * 100) / 100, currency: "USD", merchant, merchantCategory,
      geo: locations[Math.floor(Math.random() * locations.length)], deviceId: `dev_${Math.random().toString(36).slice(2, 8)}`,
    }, rules,
  };
}

export function createMockBatch(count: number): Alert[] {
  return Array.from({ length: count }, () => createMockAlert()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
