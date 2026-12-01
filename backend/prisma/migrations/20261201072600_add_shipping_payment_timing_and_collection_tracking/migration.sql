-- CreateEnum
CREATE TYPE "ShippingPaymentTiming" AS ENUM ('PREPAID', 'ON_PICKUP', 'ON_DELIVERY');

-- AlterTable
ALTER TABLE "cod_remittance_items" ADD COLUMN     "cod_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "shipping_amount" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "order_payments" ADD COLUMN     "actual_shipping_collected" DECIMAL(12,2),
ADD COLUMN     "cod_collected_by_driver_id" UUID,
ADD COLUMN     "shipping_collected_at" TIMESTAMPTZ,
ADD COLUMN     "shipping_collected_by_driver_id" UUID,
ADD COLUMN     "shipping_collection_note" TEXT,
ADD COLUMN     "shipping_collection_status" "CodCollectionStatus" NOT NULL DEFAULT 'NOT_APPLICABLE',
ADD COLUMN     "shipping_payment_timing" "ShippingPaymentTiming" NOT NULL DEFAULT 'PREPAID',
ADD COLUMN     "shipping_remittance_id" UUID;

-- CreateIndex
CREATE INDEX "idx_order_payments_shipping_remittance" ON "order_payments"("shipping_collection_status", "shipping_remittance_id");

-- CreateIndex
CREATE INDEX "idx_order_payments_cod_driver" ON "order_payments"("cod_collected_by_driver_id");

-- CreateIndex
CREATE INDEX "idx_order_payments_ship_driver" ON "order_payments"("shipping_collected_by_driver_id");

-- AddForeignKey
ALTER TABLE "order_payments" ADD CONSTRAINT "order_payments_shipping_remittance_id_fkey" FOREIGN KEY ("shipping_remittance_id") REFERENCES "cod_remittances"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_payments" ADD CONSTRAINT "order_payments_cod_collected_by_driver_id_fkey" FOREIGN KEY ("cod_collected_by_driver_id") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_payments" ADD CONSTRAINT "order_payments_shipping_collected_by_driver_id_fkey" FOREIGN KEY ("shipping_collected_by_driver_id") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Phase A.1 DB CHECK constraints
ALTER TABLE "order_payments"
ADD CONSTRAINT "chk_order_payments_payer_timing"
CHECK (
  ("fee_payer" = 'SENDER' AND "shipping_payment_timing" IN ('PREPAID', 'ON_PICKUP'))
  OR
  ("fee_payer" = 'RECEIVER' AND "shipping_payment_timing" = 'ON_DELIVERY')
);

ALTER TABLE "cod_remittance_items"
ADD CONSTRAINT "chk_cod_remittance_items_non_negative"
CHECK ("cod_amount" >= 0 AND "shipping_amount" >= 0);
