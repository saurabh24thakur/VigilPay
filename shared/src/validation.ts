import type { TransactionEvent } from "./types.js";

export type ValidationIssue = { field: string; message: string };
export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; issues: ValidationIssue[] };

function nonEmptyString(value: unknown) {
  return typeof value === "string" && value.trim().length > 0;
}

function toTimestamp(value: unknown) {
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : Number.NaN;
  }
  return Number.NaN;
}

export function parseTransactionEvent(input: unknown): ValidationResult<TransactionEvent> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, issues: [{ field: "body", message: "must be an object" }] };
  }

  const candidate = input as Record<string, unknown>;
  const issues: ValidationIssue[] = [];
  const timestamp = toTimestamp(candidate.ts);
  const geo = candidate.geo as Record<string, unknown> | undefined;

  if (!nonEmptyString(candidate.id)) issues.push({ field: "id", message: "is required" });
  if (!nonEmptyString(candidate.cardId)) issues.push({ field: "cardId", message: "is required" });
  if (typeof candidate.amount !== "number" || !Number.isFinite(candidate.amount) || candidate.amount <= 0) {
    issues.push({ field: "amount", message: "must be a positive number" });
  }
  if (candidate.currency !== "INR") {
    issues.push({ field: "currency", message: "must be INR" });
  }
  if (!nonEmptyString(candidate.merchant)) issues.push({ field: "merchant", message: "is required" });
  if (!nonEmptyString(candidate.merchantCategory)) issues.push({ field: "merchantCategory", message: "is required" });
  if (!nonEmptyString(candidate.deviceId)) issues.push({ field: "deviceId", message: "is required" });
  if (!Number.isFinite(timestamp) || timestamp <= 0) issues.push({ field: "ts", message: "must be a valid timestamp" });
  if (!geo || typeof geo !== "object") {
    issues.push({ field: "geo", message: "is required" });
  } else {
    const lat = geo.lat;
    const lng = geo.lng;
    if (typeof lat !== "number" || !Number.isFinite(lat) || lat < -90 || lat > 90) {
      issues.push({ field: "geo.lat", message: "must be a number between -90 and 90" });
    }
    if (typeof lng !== "number" || !Number.isFinite(lng) || lng < -180 || lng > 180) {
      issues.push({ field: "geo.lng", message: "must be a number between -180 and 180" });
    }
  }

  if (issues.length) return { ok: false, issues };

  return {
    ok: true,
    value: {
      id: candidate.id as string,
      ts: timestamp,
      cardId: candidate.cardId as string,
      amount: candidate.amount as number,
      currency: "INR",
      merchant: candidate.merchant as string,
      merchantCategory: candidate.merchantCategory as string,
      geo: {
        lat: (geo as { lat: number }).lat,
        lng: (geo as { lng: number }).lng,
      },
      deviceId: candidate.deviceId as string,
    },
  };
}
