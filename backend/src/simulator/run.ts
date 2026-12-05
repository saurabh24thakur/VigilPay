import "dotenv/config";
import { generateEvent, TARGET_ANOMALY_RATE } from "./generate.js";

const TPS = Number(process.env.TPS || 1000);
const URL = process.env.API_URL || "http://localhost:8080/events";
const API_KEY = process.env.API_KEY || "dev-key";

async function main() {
  console.log(`VigilPay simulator: ${TPS} events/sec -> ${URL}; target synthetic anomaly rate ${(TARGET_ANOMALY_RATE * 100).toFixed(1)}%`);
  const delay = 1000 / TPS;
  for (;;) {
    await fetch(URL, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": API_KEY },
      body: JSON.stringify(generateEvent()),
    }).catch((e) => console.error("send failed:", e.message));
    await new Promise((r) => setTimeout(r, delay));
  }
}
main();
