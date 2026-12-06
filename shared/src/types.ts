export type RuleId =
  | "velocity" | "amount" | "geo" | "newDevice" | "timeOfDay" | "merchantCategory";

export interface TransactionEvent {
  id: string;
  ts: number;
  cardId: string;
  amount: number;
  currency: string;
  merchant: string;
  merchantCategory: string; // MCC code
  geo: { lat: number; lng: number };
  deviceId: string;
}

export interface RuleContext {
  txCountInWindow: number;       // velocity
  cardAvgAmount: number;         // amount baseline
  lastKnownGeo?: { lat: number; lng: number };
  distanceKm?: number;
  isNewDevice: boolean;
  accountAgeDays: number;
}

export interface RiskScore {
  eventId: string;
  ruleScores: Partial<Record<RuleId, number>>;
  totalScore: number;
  decision: "clear" | "review" | "block";
  reasons: string[];
}

export interface Alert {
  id: string;
  eventId: string;
  score: number;
  reasons: string[];
  createdAt: number;
}

export const ALERT_THRESHOLD = 60;  // score >= 60 -> alert
export const REVIEW_THRESHOLD = 40;
export const MAX_SCORE = 100;
