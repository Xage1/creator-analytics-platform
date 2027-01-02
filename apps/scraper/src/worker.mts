import { prisma } from "@creator/database";
import { createWorker } from "./queue.mjs";

if (!process.env.REDIS_URL) throw new Error("REDIS_URL is required");
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
const worker = createWorker(process.env.REDIS_URL);
worker.on("error", () => console.error("Ingestion worker connection or processing error"));
worker.on("failed", job => console.error("Ingestion failed for job", job?.id));
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  try {
    await worker.close();
    await prisma.$disconnect();
  } catch {
    process.exitCode = 1;
  }
}
process.once("SIGINT", close);
process.once("SIGTERM", close);
await worker.waitUntilReady();
console.log("Metric ingestion worker ready");
