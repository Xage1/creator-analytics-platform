# Creator Analytics API

## Trending creators

`GET /api/rankings/trending`

Ranks active creator accounts on active platforms using actual follower snapshots. No
estimated, post-level, negative or missing counts are used.

| Query parameter | Values | Default |
| --- | --- | --- |
| `period` | DAILY (24 hours), WEEKLY (7 days), MONTHLY (30 days) | WEEKLY |
| `sortBy` | growthRate, followerGrowth | growthRate |
| `platformId` | platform UUID | All active platforms |
| `asOf` | ISO 8601 datetime with zone | Current time |
| `maxSnapshotAgeHours` | 1–168 | 24 |
| `limit` | 1–100 | 20 |

The baseline is the latest known non-negative account follower count at or before
the period's start, no older than the configured age. The current count is the
latest known account follower count at or before the period's end, strictly after
the start, and within the configured age of the end. Each result includes both
observation timestamps. Only strictly positive growth is ranked.

Percentage growth is `(latest - baseline) * 100 / baseline`. A zero baseline
has no mathematically meaningful percentage, so it is excluded from percentage
rankings but included in absolute rankings with a null percentage. Sorting uses
PostgreSQL numeric precision, then the other growth measure and creator UUID as
stable tie-breakers. Counts, growth and percentages are returned as strings to
preserve precision across JavaScript clients.

```http
GET /api/rankings/trending?period=WEEKLY&sortBy=followerGrowth&limit=10
```

The response contains `success`, a ranked `data` array, and a `window` object
with the effective period boundaries, sort, age tolerance and limit. A valid
query with no qualified accounts returns an empty array, not a fabricated zero.

## Anomaly detection

`POST /api/anomalies/detect` compares the latest two distinct observed
timestamps for each requested metric and account/post within the lookback.
Future-dated, null, and negative measurements are ignored; a zero baseline
has no meaningful percentage and is skipped. Same-timestamp samples are
ordered deterministically but never compared against each other.

The detector uses decimal arithmetic for the full signed BIGINT count range.
Concurrent replays serialize on a PostgreSQL advisory transaction lock for
the event identity (creator, post, metric, direction, observation timestamp),
preserving existing event IDs and acknowledgement state. This protects the
detector endpoint's writers; pre-existing duplicate rows are not deleted.
