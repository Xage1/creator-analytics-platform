import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeObservation, observationFingerprint, observationKey, PermanentIngestionError } from "../dist/ingestion.mjs";
import { redisConnection } from "../dist/queue.mjs";
const fixture = {
  source: "authorized-export", creatorId: "35d23779-c6f0-4d48-9c34-661bee0d8068",
  eventId: "sample-1", capturedAt: "2027-01-02T10:00:00+03:00", followerCount: "9223372036854775807",
};
test("normalization preserves bigint precision, identity, and UTC timestamps", () => {
  const a = normalizeObservation(fixture);
  const b = normalizeObservation({ ...fixture, capturedAt: "2027-01-02T07:00:00.000Z", postId: null });
  assert.equal(a.followerCount, fixture.followerCount);
  assert.equal(a.capturedAt, b.capturedAt);
  assert.equal(observationFingerprint(a), observationFingerprint(b));
  assert.equal(observationKey(a), observationKey(normalizeObservation({ ...fixture, followerCount: "0" })));
  assert.notEqual(observationFingerprint(a), observationFingerprint(normalizeObservation({ ...fixture, followerCount: "0" })));
});
test("validation rejects unsafe counts, missing metrics, fields, and account counts on posts", () => {
  for (const input of [
    { ...fixture, followerCount: "abc" }, { ...fixture, followerCount: "9223372036854775808" },
    { ...fixture, followerCount: 12 }, { ...fixture, followerCount: "-1" },
    { ...fixture, followerCount: undefined }, { ...fixture, unknown: "x" },
    { ...fixture, postId: "e2099f8d-73f0-46ee-839d-45612e2e9113" },
  ]) assert.throws(() => normalizeObservation(input), PermanentIngestionError);
});
test("Redis connection validates scheme, TLS, and database", () => {
  assert.deepEqual(redisConnection("rediss://name:p%40ss@localhost:6380/2", true), {
    host: "localhost", port: 6380, db: 2, username: "name", password: "p@ss", tls: {}, maxRetriesPerRequest: null,
  });
  assert.throws(() => redisConnection("https://example.com"));
  assert.throws(() => redisConnection("redis://localhost/not-a-db"));
});
