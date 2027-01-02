CREATE TABLE "IngestionReceipt" (
    "eventKey" VARCHAR(64) NOT NULL,
    "fingerprint" VARCHAR(64) NOT NULL,
    "snapshotId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "IngestionReceipt_pkey" PRIMARY KEY ("eventKey")
);
CREATE UNIQUE INDEX "IngestionReceipt_snapshotId_key" ON "IngestionReceipt"("snapshotId");
ALTER TABLE "IngestionReceipt" ADD CONSTRAINT "IngestionReceipt_snapshotId_fkey"
    FOREIGN KEY ("snapshotId") REFERENCES "MetricSnapshot"("id") ON DELETE CASCADE ON UPDATE CASCADE;
