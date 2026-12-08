import express from "express";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const validBody = {
  id: "evt-auth-1",
  ts: 1_700_000_000_000,
  cardId: "card-100",
  amount: 1_200,
  currency: "INR",
  merchant: "Corner Cafe",
  merchantCategory: "dining",
  geo: { lat: 19.076, lng: 72.8777 },
  deviceId: "dev-100",
};

async function invokePostEvents(
  app: express.Express,
  options: { headers?: Record<string, string>; body: unknown },
): Promise<{ status: number; headers: Record<string, string>; body: unknown }> {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter() as unknown as express.Request & {
      push?: unknown;
      read?: unknown;
    };
    Object.assign(req, {
      method: "POST",
      url: "/events",
      originalUrl: "/events",
      headers: Object.fromEntries(
        Object.entries(options.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
      ),
      body: options.body,
      ip: "203.0.113.10",
      socket: { remoteAddress: "203.0.113.10" },
      // Mark body already parsed so express.json skips reading raw socket
      _body: true,
    });

    const responseHeaders: Record<string, string> = {};
    let finished = false;
    let statusCode = 200;
    let headersSent = false;
    const res = {
      get statusCode() {
        return statusCode;
      },
      set statusCode(code: number) {
        statusCode = code;
      },
      get headersSent() {
        return headersSent;
      },
      locals: {},
      setHeader(name: string, value: string | number | readonly string[]) {
        responseHeaders[name.toLowerCase()] = Array.isArray(value) ? value.join(", ") : String(value);
        return res;
      },
      getHeader(name: string) {
        return responseHeaders[name.toLowerCase()];
      },
      status(code: number) {
        statusCode = code;
        return res;
      },
      json(payload: unknown) {
        if (!finished) {
          finished = true;
          headersSent = true;
          resolve({ status: statusCode, headers: responseHeaders, body: payload });
        }
        return res;
      },
      sendStatus(code: number) {
        if (!finished) {
          finished = true;
          statusCode = code;
          headersSent = true;
          resolve({ status: code, headers: responseHeaders, body: null });
        }
        return res;
      },
    } as unknown as express.Response;

    app(req, res, (err?: unknown) => {
      if (err) reject(err);
      else if (!finished) resolve({ status: res.statusCode, headers: responseHeaders, body: null });
    });
  });
}

describe("POST /events API hardening", () => {
  let app: express.Express;
  const rateLimitMock = vi.fn(async () => ({
    allowed: true,
    remaining: 999,
    resetSeconds: 60,
    limit: 1_000,
  }));

  beforeEach(async () => {
    vi.resetModules();
    process.env.API_KEY = "test-secret-api-key";
    process.env.MEMORY_MODE = "true";

    vi.doMock("../security/rate-limit.js", () => ({
      checkIpRateLimit: rateLimitMock,
    }));

    const { eventsRouter } = await import("./events.js");
    app = express();
    app.use("/events", eventsRouter);
  });

  afterEach(() => {
    rateLimitMock.mockReset();
    rateLimitMock.mockResolvedValue({ allowed: true, remaining: 999, resetSeconds: 60, limit: 1_000 });
    delete process.env.API_KEY;
    delete process.env.MEMORY_MODE;
  });

  it("rejects missing or invalid x-api-key with 401", async () => {
    const missing = await invokePostEvents(app, { body: validBody });
    expect(missing.status).toBe(401);

    const wrong = await invokePostEvents(app, {
      headers: { "x-api-key": "wrong" },
      body: validBody,
    });
    expect(wrong.status).toBe(401);
  });

  it("rejects invalid event payloads with 400 and structured issues", async () => {
    const res = await invokePostEvents(app, {
      headers: { "x-api-key": "test-secret-api-key" },
      body: { ...validBody, amount: 0, currency: "USD" },
    });
    expect(res.status).toBe(400);
    const body = res.body as { error: string; issues: Array<{ field: string; message: string }> };
    expect(body.error).toBe("invalid event payload");
    expect(body.issues.map((issue) => issue.field)).toEqual(expect.arrayContaining(["amount", "currency"]));
  });

  it("returns 429 when Redis rate limit is exceeded", async () => {
    rateLimitMock.mockResolvedValueOnce({ allowed: false, remaining: 0, resetSeconds: 60, limit: 1_000 });
    const res = await invokePostEvents(app, {
      headers: { "x-api-key": "test-secret-api-key" },
      body: validBody,
    });
    expect(res.status).toBe(429);
    expect(res.headers["retry-after"]).toBe("60");
  });

  it("accepts valid authenticated requests with 202", async () => {
    const res = await invokePostEvents(app, {
      headers: { "x-api-key": "test-secret-api-key" },
      body: validBody,
    });
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ accepted: true, id: validBody.id });
  });
});
