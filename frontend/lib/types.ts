export type TransactionEvent = {
  id: string;
  ts: string;
  cardId: string;
  amount: number;
  currency: string;
  merchant: string;
  merchantCategory: string;
  geo: string;
  deviceId: string;
};

export type RiskScore = {
  eventId: string;
  totalScore: number;
  decision: "approve" | "review" | "decline";
};

export type RiskRule = { name: string; score: number; weight: number; detail: string };

export type Alert = {
  id: string;
  eventId: string;
  score: RiskScore;
  reasons: string[];
  createdAt: string;
  transaction: TransactionEvent;
  rules: RiskRule[];
  latencyMs: number;
};
