import type { NextFunction, Request, Response } from "express";
import { timingSafeEqual } from "node:crypto";
import { recordError } from "../metrics/memory.js";

export function safeApiKeyMatch(provided: string, expected: string): boolean {
  const providedBuffer = Buffer.from(provided);
  const expectedBuffer = Buffer.from(expected);
  const maxLength = Math.max(providedBuffer.length, expectedBuffer.length, 1);
  const providedPadded = Buffer.alloc(maxLength);
  const expectedPadded = Buffer.alloc(maxLength);
  providedBuffer.copy(providedPadded);
  expectedBuffer.copy(expectedPadded);
  return timingSafeEqual(providedPadded, expectedPadded) && providedBuffer.length === expectedBuffer.length;
}

/** Constant-time API key authentication middleware for ingestion endpoints. */
export function requireApiKey(req: Request, res: Response, next: NextFunction) {
  const expectedApiKey = process.env.API_KEY;
  if (!expectedApiKey) {
    recordError(new Error("API_KEY is not configured"));
    return res.status(500).json({ error: "server misconfigured" });
  }

  const header = req.headers["x-api-key"];
  const providedApiKey = Array.isArray(header) ? header[0] : header;
  if (typeof providedApiKey !== "string" || !safeApiKeyMatch(providedApiKey, expectedApiKey)) {
    recordError(new Error("Invalid API key on event ingestion"));
    return res.status(401).json({ error: "invalid api key" });
  }

  return next();
}

