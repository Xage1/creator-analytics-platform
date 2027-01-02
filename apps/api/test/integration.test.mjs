import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { after, before, test } from "node:test";

const databaseUrl = process.env.CAP_TEST_DATABASE_URL;
if (!databaseUrl) throw new Error("CAP_TEST_DATABASE_URL is required for integration tests.");
const target = new URL(databaseUrl);
if (!["localhost", "127.0.0.1", "[::1]"].includes(target.hostname) ||
    target.pathname !== "/creator_analytics_test") {
  throw new Error("Integration tests require a local, dedicated creator_analytics_test database.");
}
process.env.DATABASE_URL = databaseUrl;
const { Prisma, prisma } = await import("@creator/database");
const { default: app } = await import("../dist/app.js");
const suffix = randomUUID();
let server;
let baseUrl;
let platformId;
let creatorId;
let otherCreatorId;
let postId;
let secondPostId;

async function request(method, path, body, expectedStatus = 200) {
  const response = await fetch(baseUrl + path, {
    method,
    ...(body === undefined ? {} : {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  const json = await response.json();
  assert.equal(response.status, expectedStatus, `${method} ${path}: ${JSON.stringify(json)}`);
  assert.equal(json.success, expectedStatus < 400);
  return json;
}
before(async () => {
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  try {
    if (platformId) {
      await prisma.creator.deleteMany({ where: { platformId } });
      await prisma.platform.delete({ where: { id: platformId } });
    }
  } finally {
    if (server) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await prisma.$disconnect();
  }
});

test("PostgreSQL-backed creator, post, metric and engagement lifecycle", async (t) => {
  await t.test("API health and platform creation", async () => {
    const health = await request("GET", "/api/health");
    assert.equal(health.services.database, "connected");
    const input = { name: `Test ${suffix}`, slug: `test-${suffix}`, baseUrl: "https://example.com" };
    platformId = (await request("POST", "/api/platforms", input, 201)).data.id;
    await request("POST", "/api/platforms", input, 409);
  });
  await t.test("creator uniqueness and platform filtering", async () => {
    const input = { platformId, externalId: `creator-${suffix}`, username: `creator-${suffix}` };
    creatorId = (await request("POST", "/api/creators", input, 201)).data.id;
    otherCreatorId = (await request("POST", "/api/creators", {
      platformId, externalId: `other-${suffix}`,
    }, 201)).data.id;
    await request("POST", "/api/creators", input, 409);
    const listing = await request("GET", `/api/creators?platformId=${platformId}`);
    assert.equal(listing.pagination.total, 2);
  });
  await t.test("create posts and reject metrics attached to another creator", async () => {
    const input = { creatorId, externalId: "video-1", type: "VIDEO", publishedAt: "2026-01-02T00:00:00.000Z" };
    postId = (await request("POST", "/api/posts", input, 201)).data.id;
    secondPostId = (await request("POST", "/api/posts", {
      ...input, externalId: "video-2", publishedAt: "2026-01-03T00:00:00.000Z",
    }, 201)).data.id;
    await request("POST", "/api/posts", input, 409);
    await request("POST", "/api/metrics", { creatorId: otherCreatorId, postId, totalLikes: 1 }, 400);
  });
  await t.test("reject out-of-range BigInt and preserve exact account metrics", async () => {
    await request("POST", "/api/metrics", { creatorId, followerCount: "9223372036854775808" }, 400);
    const account = await request("POST", "/api/metrics", {
      creatorId, followerCount: "9223372036854775807", capturedAt: "2026-01-05T00:00:00.000Z",
    }, 201);
    assert.equal(account.data.followerCount, "9223372036854775807");
    const history = await request("GET", `/api/metrics/creator/${creatorId}`);
    assert.equal(history.pagination.total, 1);
  });
  await t.test("engagement uses latest in-window snapshot and idempotent upsert", async () => {
    for (const [id, capturedAt, totalLikes, totalViews, engagementRate] of [
      [postId, "2026-01-03T00:00:00.000Z", 10, 100, 2],
      [postId, "2026-01-05T00:00:00.000Z", 30, 200, 4],
      [postId, "2026-01-10T00:00:00.000Z", 999, 999, 99],
      [secondPostId, "2026-01-05T00:00:00.000Z", 20, 100, 6],
    ]) {
      await request("POST", "/api/metrics", { creatorId, postId: id, capturedAt, totalLikes, totalViews, engagementRate }, 201);
    }
    const window = { creatorId, periodType: "WEEKLY", periodStart: "2026-01-01T00:00:00.000Z", periodEnd: "2026-01-07T23:59:59.999Z" };
    const first = await request("POST", "/api/engagement/calculate", window);
    assert.equal(first.data.totalPosts, 2);
    assert.equal(first.data.totalLikes, "50");
    assert.equal(first.data.totalViews, "300");
    assert.equal(Number(first.data.averageEngagementRate), 5);
    assert.equal(first.aggregation.postsWithMetricSnapshots, 2);
    const repeat = await request("POST", "/api/engagement/calculate", window);
    assert.equal(repeat.data.id, first.data.id);
    const listing = await request("GET", `/api/engagement/creator/${creatorId}`);
    assert.equal(listing.pagination.total, 1);
    const accountHistory = await request("GET", `/api/metrics/creator/${creatorId}`);
    assert.equal(accountHistory.pagination.total, 1);
  });
  await t.test("trending ranks fresh account snapshots using exact follower growth", async () => {
    const start = "2026-01-08T12:00:00.000Z";
    const end = "2026-01-15T12:00:00.000Z";
    const createRankCreator = async (name, isActive = true) =>
      prisma.creator.create({ data: { platformId, externalId: name, username: name, isActive } });
    const metric = async (id, followers, capturedAt, post = null) =>
      prisma.metricSnapshot.create({
        data: { creatorId: id, postId: post, followerCount: BigInt(followers), capturedAt: new Date(capturedAt) },
      });
    const b = await createRankCreator("rank-b");
    const zero = await createRankCreator("rank-zero");
    const large = await createRankCreator("rank-large");
    const stale = await createRankCreator("rank-stale");
    const staleLatest = await createRankCreator("rank-stale-latest");
    const inactive = await createRankCreator("rank-inactive", false);
    const declining = await createRankCreator("rank-declining");
    const tied = await createRankCreator("rank-tied");
    const tiedAgain = await createRankCreator("rank-tied-again");
    for (const [id, baseline, latest] of [
      [creatorId, "100", "150"],
      [b.id, "200", "250"],
      [zero.id, "0", "70"],
      [large.id, "9007199254740993", "9007199254740994"],
      [inactive.id, "1", "10000"],
      [declining.id, "100", "90"],
      [tied.id, "200", "300"],
      [tiedAgain.id, "200", "300"],
    ]) {
      await metric(id, baseline, start);
      await metric(id, latest, end);
    }
    await metric(stale.id, 1, "2026-01-06T12:00:00.000Z");
    await metric(stale.id, 10000, end);
    await metric(staleLatest.id, 1, start);
    await metric(staleLatest.id, 10000, "2026-01-13T12:00:00.000Z");
    await metric(creatorId, 9999, end, postId);
    await metric(creatorId, 9999, "2026-01-16T12:00:00.000Z");
    await prisma.metricSnapshot.create({
      data: { creatorId, followerCount: null, capturedAt: new Date(end), totalLikes: 9999n },
    });

    const params = new URLSearchParams({ platformId, asOf: end, period: "WEEKLY" });
    const rankingUrl = `/api/rankings/trending?${params}`;
    const rate = await request("GET", rankingUrl);
    const tiedIds = [tied.id, tiedAgain.id].sort();
    assert.deepEqual(rate.data.map(row => row.creatorId), [...tiedIds, creatorId, b.id, large.id]);
    assert.deepEqual(rate.data.map(row => row.rank), [1, 2, 3, 4, 5]);
    assert.equal(rate.window.periodStart, start);
    assert.equal(rate.data[2].currentFollowers, "150");
    assert.equal(rate.data[2].followerGrowth, "50");
    assert.equal(Number(rate.data[2].growthPercent), 50);
    assert.equal(rate.data[4].currentFollowers, "9007199254740994");
    assert.equal(rate.data[4].followerGrowth, "1");
    assert.ok(Number(rate.data[4].growthPercent) > 0);
    assert.equal(rate.data[2].baselineCapturedAt, start);
    assert.equal(rate.data[2].currentCapturedAt, end);

    const absolute = await request("GET", rankingUrl + "&sortBy=followerGrowth");
    assert.deepEqual(absolute.data.map(row => row.creatorId), [...tiedIds, zero.id, creatorId, b.id, large.id]);
    assert.equal(absolute.data[2].growthPercent, null);
    const limited = await request("GET", rankingUrl + "&limit=2");
    assert.deepEqual(limited.data.map(row => row.creatorId), tiedIds);
    const filtered = await request("GET", `/api/rankings/trending?platformId=${randomUUID()}&asOf=${encodeURIComponent(end)}`);
    assert.deepEqual(filtered.data, []);
  });
  await t.test("trending validates window parameters and returns empty results for missing snapshots", async () => {
    await request("GET", "/api/rankings/trending?period=YEARLY", undefined, 400);
    await request("GET", "/api/rankings/trending?sortBy=unknown", undefined, 400);
    await request("GET", "/api/rankings/trending?limit=101", undefined, 400);
    await request("GET", "/api/rankings/trending?asOf=not-a-date", undefined, 400);
    await request("GET", "/api/rankings/trending?maxSnapshotAgeHours=0", undefined, 400);
    const daily = await request("GET", `/api/rankings/trending?platformId=${platformId}&period=DAILY&asOf=2026-02-01T12%3A00%3A00Z`);
    assert.equal(daily.window.periodStart, "2026-01-31T12:00:00.000Z");
    assert.deepEqual(daily.data, []);
    const monthly = await request("GET", `/api/rankings/trending?platformId=${platformId}&period=MONTHLY&asOf=2026-02-01T12%3A00%3A00Z`);
    assert.equal(monthly.window.periodStart, "2026-01-02T12:00:00.000Z");
  });
  await t.test("anomaly detection preserves large metrics and concurrent retries create one event", async () => {
    const c = await prisma.creator.create({ data: { platformId, externalId: "anomaly-concurrent" } });
    const now = Date.now();
    const baseline = new Date(now - 2 * 3_600_000);
    const latest = new Date(now - 3_600_000);
    const max = 9223372036854775807n;
    await prisma.metricSnapshot.createMany({
      data: [
        { creatorId: c.id, followerCount: 1n, capturedAt: baseline },
        // Duplicate timestamp; this must not be treated as a distinct earlier measurement.
        { creatorId: c.id, followerCount: 10n, capturedAt: latest, createdAt: baseline },
        { creatorId: c.id, followerCount: max, capturedAt: latest, createdAt: latest },
        { creatorId: c.id, followerCount: 1n, capturedAt: new Date(now + 3_600_000) },
      ],
    });
    const params = { creatorId: c.id, lookbackDays: 1, thresholdPercent: 30, metrics: ["followerCount", "followerCount"] };
    const runs = await Promise.all(Array.from({ length: 6 }, () =>
      request("POST", "/api/anomalies/detect", params)
    ));
    assert.equal(runs.reduce((sum, result) => sum + result.detection.newEvents, 0), 1);
    assert.equal(runs.reduce((sum, result) => sum + result.detection.existingEvents, 0), 5);
    assert.ok(runs.every(result => result.detection.anomaliesDetected === 1 && result.detection.snapshotsExamined === 3));
    const event = runs[0].data[0];
    assert.equal(event.eventType, "METRIC_INCREASE");
    assert.equal(event.severity, "CRITICAL");
    assert.equal(event.expectedValue, "1");
    assert.equal(event.observedValue, max.toString());
    assert.ok(new Prisma.Decimal(event.changePercent).equals((max - 1n).toString() + "00"));
    assert.ok(runs.every(result => result.data[0].id === event.id));
    assert.equal(await prisma.anomalyEvent.count({ where: { creatorId: c.id } }), 1);
    const acknowledged = await request("PATCH", `/api/anomalies/${event.id}/status`, { status: "ACKNOWLEDGED" });
    assert.equal(acknowledged.data.status, "ACKNOWLEDGED");
    const repeat = await request("POST", "/api/anomalies/detect", params);
    assert.equal(repeat.data[0].status, "ACKNOWLEDGED");
  });
  await t.test("anomaly detector ignores unmeasured and same-time samples and correctly detects drops", async () => {
    const c = await prisma.creator.create({ data: { platformId, externalId: "anomaly-drop" } });
    const now = Date.now();
    const latest = new Date(now - 30 * 60_000);
    await prisma.metricSnapshot.createMany({
      data: [
        { creatorId: c.id, followerCount: 100n, totalLikes: 1n, capturedAt: new Date(now - 2 * 3_600_000) },
        { creatorId: c.id, followerCount: 50n, totalViews: 500n, capturedAt: latest, createdAt: new Date(now - 60 * 60_000) },
        { creatorId: c.id, followerCount: 50n, totalViews: 5n, capturedAt: latest, createdAt: latest },
        { creatorId: c.id, followerCount: null, capturedAt: new Date(now - 60_000) },
      ],
    });
    const result = await request("POST", "/api/anomalies/detect", {
      creatorId: c.id, lookbackDays: 1, thresholdPercent: 30, metrics: ["followerCount", "totalLikes", "totalViews"],
    });
    assert.equal(result.detection.comparisonsMade, 1);
    assert.equal(result.data.length, 1);
    assert.equal(result.data[0].eventType, "METRIC_DECREASE");
    assert.equal(result.data[0].severity, "MEDIUM");
    assert.equal(result.data[0].changePercent, "-50");
  });
});
