-- Add delivery_failed_count column to track failed delivery attempts separately from warehouse return scan history
ALTER TABLE "orders"
ADD COLUMN IF NOT EXISTS "delivery_failed_count" INTEGER NOT NULL DEFAULT 0;

-- Backfill existing orders currently in DELIVERY_FAILED, RETURNING, or RETURNED status
UPDATE "orders"
SET "delivery_failed_count" = 1
WHERE "status" IN ('DELIVERY_FAILED', 'RETURNING', 'RETURNED')
  AND "delivery_failed_count" = 0;
