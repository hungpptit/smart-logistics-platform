-- AlterTable
ALTER TABLE "customer_bank_accounts" ALTER COLUMN "id" DROP DEFAULT,
ALTER COLUMN "updated_at" DROP DEFAULT;

-- AlterTable
ALTER TABLE "shop_settlement_items" ALTER COLUMN "id" DROP DEFAULT;

-- AlterTable
ALTER TABLE "shop_settlements" ALTER COLUMN "id" DROP DEFAULT,
ALTER COLUMN "updated_at" DROP DEFAULT;

-- AlterTable
ALTER TABLE "traffic_cameras" ADD COLUMN     "camera_type" VARCHAR(30) NOT NULL DEFAULT 'COMBINED',
ADD COLUMN     "description" VARCHAR(500),
ADD COLUMN     "speed_limit_kmh" INTEGER NOT NULL DEFAULT 50;

-- CreateTable
CREATE TABLE "driver_violations" (
    "id" UUID NOT NULL,
    "route_id" UUID NOT NULL,
    "driver_id" UUID,
    "camera_id" UUID,
    "violation_type" VARCHAR(40) NOT NULL,
    "severity" VARCHAR(20) NOT NULL DEFAULT 'WARNING',
    "recorded_speed_kmh" DOUBLE PRECISION,
    "speed_limit_kmh" INTEGER,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "address_text" VARCHAR(500),
    "description" VARCHAR(500),
    "is_simulated" BOOLEAN NOT NULL DEFAULT false,
    "occurred_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "driver_violations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "idx_driver_violations_route" ON "driver_violations"("route_id", "occurred_at" DESC);

-- CreateIndex
CREATE INDEX "idx_driver_violations_driver" ON "driver_violations"("driver_id", "occurred_at" DESC);

-- CreateIndex
CREATE INDEX "idx_driver_violations_camera" ON "driver_violations"("camera_id", "occurred_at" DESC);

-- AddForeignKey
ALTER TABLE "driver_violations" ADD CONSTRAINT "driver_violations_route_id_fkey" FOREIGN KEY ("route_id") REFERENCES "routes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_violations" ADD CONSTRAINT "driver_violations_driver_id_fkey" FOREIGN KEY ("driver_id") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_violations" ADD CONSTRAINT "driver_violations_camera_id_fkey" FOREIGN KEY ("camera_id") REFERENCES "traffic_cameras"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- RenameIndex
ALTER INDEX "uq_customer_bank_account" RENAME TO "customer_bank_accounts_customer_id_bank_code_account_number_key";
