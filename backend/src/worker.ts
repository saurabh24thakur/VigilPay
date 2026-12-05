import "dotenv/config";
import { runConsumer } from "./queue/consumer.js";

runConsumer().catch((error: unknown) => {
  console.error("VigilPay worker stopped:", error);
  process.exitCode = 1;
});
