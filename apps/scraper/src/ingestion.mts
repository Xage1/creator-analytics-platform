import { createHash } from "node:crypto";
import { Prisma, prisma } from "@creator/database";
import { z } from "zod";

const count = z.string().regex(/^(0|[1-9][0-9]{0,18})$/)
  .refine(value => /^(0|[1-9][0-9]{0,18})$/.test(value) && BigInt(value) <= 9223372036854775807n, "Count exceeds PostgreSQL bigint");
const metricFields = {
  followerCount: count.optional(),
  followingCount: count.optional(),
  postCount: count.optional(),
  totalLikes: count.optional(),
  totalComments: count.optional(),
  totalViews: count.optional(),
  totalShares: count.optional(),
};
const schema = z.object({
  source: z.string().trim().min(1).max(100),
  eventId: z.string().trim().min(1).max(191),
  creatorId: z.string().uuid().transform(value => value.toLowerCase()),
  postId: z.string().uuid().transform(value => value.toLowerCase()).nullish().transform(value => value ?? null),
  capturedAt: z.string().datetime({ offset: true }).transform(value => new Date(value).toISOString()),
  ...metricFields,
}).strict().superRefine((value, ctx) => {
  if (!Object.keys(metricFields).some(key => value[key as keyof typeof metricFields] !== undefined)) {
    ctx.addIssue({ code: "custom", message: "At least one count is required" });
  }
  if (value.postId && (value.followerCount !== undefined || value.followingCount !== undefined || value.postCount !== undefined)) {
    ctx.addIssue({ code: "custom", message: "Account counts cannot be assigned to a post" });
  }
});

export type Observation = z.output<typeof schema>;
export class PermanentIngestionError extends Error {}
export function normalizeObservation(input: unknown): Observation {
  const result = schema.safeParse(input);
  if (!result.success) throw new PermanentIngestionError("Invalid observation: " + result.error.issues.map(issue => issue.message).join("; "));
  return result.data;
}
function hash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
export function observationKey(observation: Observation): string {
  return hash([observation.source, observation.creatorId, observation.postId, observation.eventId]);
}
export function observationFingerprint(observation: Observation): string {
  return hash(normalizeObservation(observation));
}
export async function persistObservation(input: unknown): Promise<{ snapshotId: string; duplicate: boolean }> {
  const observation = normalizeObservation(input);
  const eventKey = observationKey(observation);
  const fingerprint = observationFingerprint(observation);
  function existing(receipt: { fingerprint: string; snapshotId: string }) {
    if (receipt.fingerprint !== fingerprint) throw new PermanentIngestionError("Observation identity already exists with different metrics");
    return { snapshotId: receipt.snapshotId, duplicate: true };
  }

  try {
    return await prisma.$transaction(async tx => {
      const receipt = await tx.ingestionReceipt.findUnique({ where: { eventKey } });
      if (receipt) return existing(receipt);
      const creator = await tx.creator.findFirst({
        where: { id: observation.creatorId, isActive: true, platform: { isActive: true } },
        select: { id: true },
      });
      if (!creator) throw new PermanentIngestionError("Creator or platform is not active");
      if (observation.postId && !await tx.post.findFirst({
        where: { id: observation.postId, creatorId: observation.creatorId }, select: { id: true },
      })) throw new PermanentIngestionError("Post does not belong to creator");
      const metrics = Object.fromEntries(Object.keys(metricFields)
        .filter(key => observation[key as keyof typeof metricFields] !== undefined)
        .map(key => [key, BigInt(observation[key as keyof typeof metricFields]!) ]));
      const snapshot = await tx.metricSnapshot.create({
        data: { creatorId: observation.creatorId, postId: observation.postId, capturedAt: new Date(observation.capturedAt), source: observation.source, ...metrics },
        select: { id: true },
      });
      await tx.ingestionReceipt.create({ data: { eventKey, fingerprint, snapshotId: snapshot.id } });
      return { snapshotId: snapshot.id, duplicate: false };
    });
  } catch (error) {
    // Competing insert rolls back its snapshot; resolve against the winning receipt.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const receipt = await prisma.ingestionReceipt.findUnique({ where: { eventKey } });
      if (receipt) return existing(receipt);
    }
    throw error;
  }
}
