# Authorized metric ingestion

The worker consumes normalized observations supplied by trusted internal producers.
It does not scrape any live platform or bypass authentication/access controls.
Use a permitted API, creator-authorized export or synthetic fixture.
Each source must provide a stable event ID for retries.

From the repository root, with the local PostgreSQL and Redis services running:
```sh
npm run db:migrate
npm run build
npm run scraper:worker
```

In another terminal, submit a JSON file using its **absolute path**:
```sh
npm run scraper:enqueue -- /absolute/path/observation.json
```

Example (replace the UUID with an existing active creator in the local database):
```json
{
  "source": "authorized-export",
  "eventId": "creator-export-2027-01-02-001",
  "creatorId": "35d23779-c6f0-4d48-9c34-661bee0d8068",
  "capturedAt": "2027-01-02T07:00:00Z",
  "followerCount": "15000",
  "totalLikes": "18000"
}
```

Counts are decimal strings to avoid precision loss. For post observations include
an existing owned `postId` and only engagement counts. Identical observations
are idempotent; reused identities with changed data fail. The PostgreSQL receipt
and snapshot are written in one transaction. Deleting a snapshot also deletes
its receipt, so deduplication lasts for the retained snapshot's lifetime.
Queue retention is bounded; no private credentials, captions or user data are
required in observations. Redis is trusted infrastructure and must not be
exposed publicly. Supply `REDIS_URL` and `DATABASE_URL` via the local environment.
