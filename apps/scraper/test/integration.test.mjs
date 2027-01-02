import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const db = process.env.CAP_TEST_DATABASE_URL;
const redis = process.env.CAP_TEST_REDIS_URL;
if (!db || !redis) throw new Error("CAP_TEST_DATABASE_URL and CAP_TEST_REDIS_URL are required");
const local = url => ["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname);
if (!local(db) || new URL(db).pathname !== "/creator_analytics_test" || !local(redis)) {
  throw new Error("Tests require local isolated services");
}
process.env.DATABASE_URL = db;
const { prisma } = await import("@creator/database");
const { QueueEvents } = await import("bullmq");
const { redisConnection, createQueue, createWorker, enqueueObservation } = await import("../dist/queue.mjs");
const { persistObservation, PermanentIngestionError } = await import("../dist/ingestion.mjs");
const suffix = randomUUID();
const name = "cap-test-" + suffix;
let platform, creator, other, post, queue, worker, events;
before(async () => {
  platform = await prisma.platform.create({ data: { name: name, slug: name, baseUrl: "https://example.com" } });
  creator = await prisma.creator.create({ data: { platformId: platform.id, externalId: "test" } });
  other = await prisma.creator.create({ data: { platformId: platform.id, externalId: "other" } });
  post = await prisma.post.create({ data: { creatorId: other.id, externalId: "post" } });
  queue = createQueue(redis, name);
  worker = createWorker(redis, name);
  events = new QueueEvents(name, { connection: redisConnection(redis, true) });
  await Promise.all([queue.waitUntilReady(), worker.waitUntilReady(), events.waitUntilReady()]);
});
after(async () => {
  try {
    if (worker) await worker.close();
    if (events) await events.close();
    if (queue) {
      try { await queue.obliterate({ force: true }); } finally { await queue.close(); }
    }
    if (platform) {
      await prisma.creator.deleteMany({ where: { platformId: platform.id } });
      await prisma.platform.delete({ where: { id: platform.id } });
    }
  } finally { await prisma.$disconnect(); }
});
function observation(overrides = {}) {
  return { creatorId: creator.id, source: "authorized-test", eventId: randomUUID(),
    capturedAt: "2027-01-01T00:00:00Z", totalLikes: "9007199254740993", ...overrides };
}
async function finish(input) {
  const id = await enqueueObservation(queue, input);
  const job = await queue.getJob(id);
  const result = await job.waitUntilFinished(events, 15000);
  return { job, result };
}

test("worker persists bigint metrics and deduplicates replay after Redis job deletion", async () => {
  const input = observation();
  const first = await finish(input);
  const second = await finish(input);
  assert.equal(first.result.snapshotId, second.result.snapshotId);
  const snapshot = await prisma.metricSnapshot.findUniqueOrThrow({ where: { id: first.result.snapshotId } });
  assert.equal(snapshot.totalLikes, 9007199254740993n);
  await assert.rejects(enqueueObservation(queue, { ...input, totalLikes: "1" }), PermanentIngestionError);
  await first.job.remove();
  const replay = await finish(input);
  assert.deepEqual(replay.result, { snapshotId: snapshot.id, duplicate: true });
  assert.equal(await prisma.metricSnapshot.count({ where: { creatorId: creator.id } }), 1);
  await replay.job.remove();
  await assert.rejects(finish({ ...input, totalLikes: "2" }), /different metrics/);
});
test("racing identical observations create only one snapshot", async () => {
  const input = observation();
  const results = await Promise.all([persistObservation(input), persistObservation(input), persistObservation(input)]);
  assert.equal(new Set(results.map(result => result.snapshotId)).size, 1);
  assert.equal(results.filter(result => !result.duplicate).length, 1);
});
test("worker rejects mismatched post and inactive creator without retrying", async () => {
  const wrong = observation({ postId: post.id });
  const id = await enqueueObservation(queue, wrong);
  const job = await queue.getJob(id);
  await assert.rejects(job.waitUntilFinished(events, 15000), /does not belong/);
  assert.equal((await queue.getJob(id)).attemptsMade, 1);
  await prisma.creator.update({ where: { id: creator.id }, data: { isActive: false } });
  try { await assert.rejects(finish(observation()), /not active/); }
  finally { await prisma.creator.update({ where: { id: creator.id }, data: { isActive: true } }); }
  assert.equal(await prisma.metricSnapshot.count({ where: { creatorId: creator.id } }), 2);
});
