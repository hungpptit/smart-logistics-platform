-- CreateEnum
CREATE TYPE "CashCollectionSource" AS ENUM ('DRIVER_INPUT', 'AUTO_FALLBACK');

-- AlterTable
ALTER TABLE "order_payments" ADD COLUMN     "cod_collection_source" "CashCollectionSource" NOT NULL DEFAULT 'DRIVER_INPUT',
ADD COLUMN     "shipping_collection_source" "CashCollectionSource" NOT NULL DEFAULT 'DRIVER_INPUT';

-- CreateTable
CREATE TABLE "order_payment_audits" (
    "id" UUID NOT NULL,
    "order_payment_id" UUID NOT NULL,
    "field" VARCHAR(80) NOT NULL,
    "old_value" TEXT,
    "new_value" TEXT,
    "changed_by_user_id" UUID,
    "reason" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_payment_audits_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "idx_order_payment_audits_payment" ON "order_payment_audits"("order_payment_id", "created_at");

-- CreateIndex
CREATE INDEX "idx_order_payment_audits_user" ON "order_payment_audits"("changed_by_user_id");

-- AddForeignKey
ALTER TABLE "order_payment_audits" ADD CONSTRAINT "order_payment_audits_order_payment_id_fkey" FOREIGN KEY ("order_payment_id") REFERENCES "order_payments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_payment_audits" ADD CONSTRAINT "order_payment_audits_changed_by_user_id_fkey" FOREIGN KEY ("changed_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
