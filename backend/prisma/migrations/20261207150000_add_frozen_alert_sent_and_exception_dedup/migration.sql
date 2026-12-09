-- Step 2 hardening: anti-spam frozenAlertSentAt on tote_bags + occurrence dedup on packing_exceptions

ALTER TABLE "tote_bags"
    ADD COLUMN "frozen_alert_sent_at" TIMESTAMPTZ;

ALTER TABLE "packing_exceptions"
    ADD COLUMN "occurrence_count" INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN "last_seen_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;

UPDATE "packing_exceptions" SET "last_seen_at" = "created_at";

CREATE INDEX "idx_packing_exceptions_dedup"
    ON "packing_exceptions"("facility_id", "raw_code", "reason_code", "resolved");
