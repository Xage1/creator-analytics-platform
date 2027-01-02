-- Widen decimal columns to represent all nonnegative BIGINT metrics, plus
-- their percentage changes from a positive baseline. No data is removed.
ALTER TABLE "AnomalyEvent"
  ALTER COLUMN "expectedValue" TYPE DECIMAL(24,4),
  ALTER COLUMN "observedValue" TYPE DECIMAL(24,4),
  ALTER COLUMN "changePercent" TYPE DECIMAL(26,4);
