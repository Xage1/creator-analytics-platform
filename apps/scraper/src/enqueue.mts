import { readFile } from "node:fs/promises";
import { createQueue, enqueueObservation } from "./queue.mjs";

if (!process.env.REDIS_URL) throw new Error("REDIS_URL is required");
const args = process.argv.slice(2);
if (args.length !== 1) throw new Error("Usage: npm run scraper:enqueue -- /path/to/observation.json");
const input: unknown = JSON.parse(await readFile(args[0], "utf8"));
const queue = createQueue(process.env.REDIS_URL);
queue.on("error", () => console.error("Redis connection error"));
try {
  await queue.waitUntilReady();
  console.log(await enqueueObservation(queue, input));
} finally {
  await queue.close();
}
