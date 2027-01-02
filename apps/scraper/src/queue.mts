import { Queue, Worker, UnrecoverableError, type ConnectionOptions } from "bullmq";
import { normalizeObservation, observationKey, observationFingerprint, persistObservation, PermanentIngestionError, type Observation } from "./ingestion.mjs";

export const QUEUE_NAME = "cap-metric-ingestion";
export function redisConnection(url: string, worker = false): ConnectionOptions {
  const parsed = new URL(url);
  if (!["redis:", "rediss:"].includes(parsed.protocol) || !parsed.hostname || !/^\/(?:\d+)?$|^$/.test(parsed.pathname) || parsed.search || parsed.hash) {
    throw new Error("REDIS_URL must be a Redis connection URL");
  }
  const db = Number(parsed.pathname.slice(1) || "0");
  const port = Number(parsed.port || 6379);
  if (!Number.isSafeInteger(db) || db < 0 || port < 1 || port > 65535) throw new Error("Invalid Redis connection");
  return {
    host: parsed.hostname.replace(/^\[|\]$/g, ""),
    port, db,
    ...(parsed.username ? { username: decodeURIComponent(parsed.username) } : {}),
    ...(parsed.password ? { password: decodeURIComponent(parsed.password) } : {}),
    ...(parsed.protocol === "rediss:" ? { tls: {} } : {}),
    maxRetriesPerRequest: worker ? null : 1,
    ...(!worker ? { enableOfflineQueue: false } : {}),
  };
}
export function createQueue(url: string, name = QUEUE_NAME) {
  return new Queue<Observation>(name, { connection: redisConnection(url), defaultJobOptions: {
    attempts: 3, backoff: { type: "exponential", delay: 1000 },
    removeOnComplete: { age: 7 * 86400, count: 10000 },
    removeOnFail: { age: 30 * 86400, count: 10000 },
  } });
}
export async function enqueueObservation(queue: ReturnType<typeof createQueue>, input: unknown) {
  const observation = normalizeObservation(input);
  const jobId = observationKey(observation);
  await queue.add("capture-metrics", observation, { jobId });
  const stored = await queue.getJob(jobId);
  if (!stored || observationFingerprint(stored.data) !== observationFingerprint(observation)) {
    throw new PermanentIngestionError("Observation identity conflicts with queued data");
  }
  return jobId;
}
export function createWorker(url: string, name = QUEUE_NAME) {
  return new Worker<Observation>(name, async job => {
    try {
      return await persistObservation(job.data);
    } catch (error) {
      if (error instanceof PermanentIngestionError) throw new UnrecoverableError(error.message);
      throw error;
    }
  }, { connection: redisConnection(url, true), concurrency: 4 });
}
