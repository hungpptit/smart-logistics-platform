-- Warehouse Crate Classification, Lazy Tote Packing & Truck Load Warning (Step 1)

CREATE TYPE "StorageType" AS ENUM ('FROZEN', 'FRAGILE', 'NORMAL');

-- 1. Extend packages with storage classification & stacking flags
ALTER TABLE "packages"
    ADD COLUMN "storage_type" "StorageType",
    ADD COLUMN "keep_upright" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "place_on_top" BOOLEAN NOT NULL DEFAULT false;

-- 2. Extend tote_bags with storage_type, snapshot crate specs, opened_at, and live load tracking
ALTER TABLE "tote_bags"
    ADD COLUMN "storage_type" "StorageType" NOT NULL DEFAULT 'NORMAL',
    ADD COLUMN "inner_length_cm" DECIMAL(6,2),
    ADD COLUMN "inner_width_cm" DECIMAL(6,2),
    ADD COLUMN "inner_height_cm" DECIMAL(6,2),
    ADD COLUMN "max_weight_kg" DECIMAL(8,2),
    ADD COLUMN "tare_weight_kg" DECIMAL(8,2),
    ADD COLUMN "max_fill_ratio" DECIMAL(4,2),
    ADD COLUMN "current_weight_kg" DECIMAL(8,2) NOT NULL DEFAULT 0,
    ADD COLUMN "current_volume_cm3" DECIMAL(12,2) NOT NULL DEFAULT 0,
    ADD COLUMN "opened_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- Backfill opened_at for existing tote_bags from created_at
UPDATE "tote_bags" SET "opened_at" = "created_at";

CREATE INDEX "idx_tote_bags_fac_zone_type_status"
    ON "tote_bags"("facility_id", "zone_code", "storage_type", "status");

-- 3. Extend warehouse_scans with placement metadata
ALTER TABLE "warehouse_scans"
    ADD COLUMN "placement_order" INTEGER,
    ADD COLUMN "place_on_top" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "rotated_dims" JSONB;

-- 4. Atomic sequence counter table per (facility_id, zone_code, storage_type)
CREATE TABLE "tote_code_counters" (
    "id" UUID NOT NULL,
    "facility_id" UUID NOT NULL,
    "zone_code" VARCHAR(50) NOT NULL,
    "storage_type" "StorageType" NOT NULL,
    "last_seq" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "tote_code_counters_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "tote_code_counters_facility_id_zone_code_storage_type_key"
    ON "tote_code_counters"("facility_id", "zone_code", "storage_type");

ALTER TABLE "tote_code_counters"
    ADD CONSTRAINT "tote_code_counters_facility_id_fkey"
    FOREIGN KEY ("facility_id") REFERENCES "facilities"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

-- 5. Packing exceptions table for invalid / missing-spec / oversized / overweight scans
CREATE TABLE "packing_exceptions" (
    "id" UUID NOT NULL,
    "raw_code" VARCHAR(120) NOT NULL,
    "reason_code" VARCHAR(60) NOT NULL,
    "message" TEXT NOT NULL,
    "facility_id" UUID NOT NULL,
    "order_id" UUID,
    "package_id" UUID,
    "resolved" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "packing_exceptions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "idx_packing_exceptions_fac_res"
    ON "packing_exceptions"("facility_id", "resolved", "created_at" DESC);
CREATE INDEX "idx_packing_exceptions_order"
    ON "packing_exceptions"("order_id");
CREATE INDEX "idx_packing_exceptions_package"
    ON "packing_exceptions"("package_id");

ALTER TABLE "packing_exceptions"
    ADD CONSTRAINT "packing_exceptions_facility_id_fkey"
    FOREIGN KEY ("facility_id") REFERENCES "facilities"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "packing_exceptions"
    ADD CONSTRAINT "packing_exceptions_order_id_fkey"
    FOREIGN KEY ("order_id") REFERENCES "orders"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "packing_exceptions"
    ADD CONSTRAINT "packing_exceptions_package_id_fkey"
    FOREIGN KEY ("package_id") REFERENCES "packages"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
