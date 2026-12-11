-- AlterTable
ALTER TABLE "cod_remittance_items" ADD COLUMN     "express_return_amount" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "order_payments" ADD COLUMN     "express_return_collected_at" TIMESTAMPTZ,
ADD COLUMN     "express_return_collected_by_driver_id" UUID,
ADD COLUMN     "express_return_collection_status" "CodCollectionStatus" NOT NULL DEFAULT 'NOT_APPLICABLE',
ADD COLUMN     "express_return_remittance_id" UUID,
ADD COLUMN     "express_return_shipping_collected" DECIMAL(12,2),
ADD COLUMN     "express_return_shipping_fee" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- AddForeignKey
ALTER TABLE "order_payments" ADD CONSTRAINT "order_payments_express_return_remittance_id_fkey" FOREIGN KEY ("express_return_remittance_id") REFERENCES "cod_remittances"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_payments" ADD CONSTRAINT "order_payments_express_return_collected_by_driver_id_fkey" FOREIGN KEY ("express_return_collected_by_driver_id") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;
