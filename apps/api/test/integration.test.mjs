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
const { prisma } = await import("@creator/database");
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
});
