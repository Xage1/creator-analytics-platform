import { Router } from "express";
import { Prisma, prisma } from "@creator/database";
import { z } from "zod";

const router = Router();
const periodDays = { DAILY: 1, WEEKLY: 7, MONTHLY: 30 } as const;
const querySchema = z.object({
  period: z.enum(["DAILY", "WEEKLY", "MONTHLY"]).default("WEEKLY"),
  sortBy: z.enum(["growthRate", "followerGrowth"]).default("growthRate"),
  platformId: z.string().uuid().optional(),
  asOf: z.string().datetime({ offset: true }).optional(),
  maxSnapshotAgeHours: z.coerce.number().int().min(1).max(168).default(24),
  limit: z.coerce.number().int().min(1).max(100).default(20),
}).strict();

interface RankingRow {
  creatorId: string;
  username: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  platformId: string;
  platformName: string;
  platformSlug: string;
  baselineFollowers: string;
  currentFollowers: string;
  followerGrowth: string;
  growthPercent: string | null;
  baselineCapturedAt: Date;
  currentCapturedAt: Date;
}

router.get("/trending", async (req, res, next) => {
  try {
    const { period, sortBy, platformId, asOf, maxSnapshotAgeHours, limit } =
      querySchema.parse(req.query);
    const end = asOf ? new Date(asOf) : new Date();
    const start = new Date(end.getTime() - periodDays[period] * 86_400_000);
    const maxAge = maxSnapshotAgeHours * 3_600_000;
    const baselineFrom = new Date(start.getTime() - maxAge);
    const latestFrom = new Date(Math.max(start.getTime(), end.getTime() - maxAge));

    // PostgreSQL stores Prisma DateTime as TIMESTAMP without time zone.
    // Make UTC comparison explicit, regardless of database session time zone.
    const utc = (date: Date) =>
      Prisma.sql`(${date.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
    const platformFilter = platformId
      ? Prisma.sql`AND c."platformId" = ${platformId}::uuid`
      : Prisma.empty;
    const rankByRate = sortBy === "growthRate";
    const baselineFilter = rankByRate ? Prisma.sql`AND b."followerCount" > 0` : Prisma.empty;
    const order = rankByRate
      ? Prisma.sql`"growthPercent" DESC, "followerGrowth" DESC, "creatorId" ASC`
      : Prisma.sql`"followerGrowth" DESC, "growthPercent" DESC NULLS LAST, "creatorId" ASC`;

    // Select two observed account snapshots per creator. Missing, stale and
    // post-level metrics are deliberately not interpreted as follower counts.
    // Retain exact PostgreSQL numeric arithmetic until the final JSON cast.
    const rows = await prisma.$queryRaw<RankingRow[]>(Prisma.sql`
      WITH candidates AS (
        SELECT c.id AS "creatorId", c.username, c."displayName", c."avatarUrl",
               p.id AS "platformId", p.name AS "platformName", p.slug AS "platformSlug",
               b."followerCount" AS "baselineFollowers",
               l."followerCount" AS "currentFollowers",
               (l."followerCount"::numeric - b."followerCount"::numeric) AS "followerGrowth",
               ((l."followerCount"::numeric - b."followerCount"::numeric) * 100
                 / NULLIF(b."followerCount"::numeric, 0)) AS "growthPercent",
               b."capturedAt" AS "baselineCapturedAt",
               l."capturedAt" AS "currentCapturedAt"
        FROM "Creator" c
        JOIN "Platform" p ON c."platformId" = p.id
        JOIN LATERAL (
          SELECT m."followerCount", m."capturedAt"
          FROM "MetricSnapshot" m
          WHERE m."creatorId" = c.id AND m."postId" IS NULL
            AND m."followerCount" >= 0
            AND m."capturedAt" BETWEEN ${utc(baselineFrom)} AND ${utc(start)}
          ORDER BY m."capturedAt" DESC, m."createdAt" DESC, m.id ASC
          LIMIT 1
        ) b ON true
        JOIN LATERAL (
          SELECT m."followerCount", m."capturedAt"
          FROM "MetricSnapshot" m
          WHERE m."creatorId" = c.id AND m."postId" IS NULL
            AND m."followerCount" >= 0
            AND m."capturedAt" > ${utc(start)}
            AND m."capturedAt" BETWEEN ${utc(latestFrom)} AND ${utc(end)}
          ORDER BY m."capturedAt" DESC, m."createdAt" DESC, m.id ASC
          LIMIT 1
        ) l ON true
        WHERE c."isActive" AND p."isActive" AND p."supportsFollowers"
          AND l."followerCount" > b."followerCount"
          ${platformFilter}
          ${baselineFilter}
      ), ranked AS (
        SELECT *, row_number() OVER (ORDER BY ${order}) AS rank
        FROM candidates
        ORDER BY ${order}
        LIMIT ${limit}
      )
      SELECT "creatorId", username, "displayName", "avatarUrl",
             "platformId", "platformName", "platformSlug",
             "baselineFollowers"::text, "currentFollowers"::text,
             "followerGrowth"::text, "growthPercent"::text,
             "baselineCapturedAt", "currentCapturedAt"
      FROM ranked
      ORDER BY rank
    `);

    return res.json({
      success: true,
      data: rows.map((row, index) => ({ rank: index + 1, ...row })),
      window: {
        period,
        periodStart: start.toISOString(),
        periodEnd: end.toISOString(),
        maxSnapshotAgeHours,
        sortBy,
        limit,
      },
    });
  } catch (error) {
    return next(error);
  }
});

export default router;
