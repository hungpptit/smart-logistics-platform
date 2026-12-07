-- Phase C: CustomerBankAccount & ShopSettlement (SETTLED_TO_SHOP)

CREATE TYPE "BankAccountVerificationStatus" AS ENUM ('PENDING_REVIEW', 'VERIFIED', 'REJECTED');
CREATE TYPE "CodShopSettlementStatus" AS ENUM ('UNSETTLED', 'IN_SETTLEMENT', 'SETTLED_TO_SHOP');
CREATE TYPE "ShopSettlementStatus" AS ENUM ('PENDING', 'PAID', 'CANCELLED');

CREATE TABLE "customer_bank_accounts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "customer_id" UUID NOT NULL,
    "bank_code" VARCHAR(30) NOT NULL,
    "bank_name" VARCHAR(120) NOT NULL,
    "account_number" VARCHAR(40) NOT NULL,
    "account_holder" VARCHAR(150) NOT NULL,
    "branch_name" VARCHAR(120),
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "verification_status" "BankAccountVerificationStatus" NOT NULL DEFAULT 'PENDING_REVIEW',
    "name_matches_customer" BOOLEAN NOT NULL DEFAULT false,
    "verified_by_user_id" UUID,
    "verified_at" TIMESTAMPTZ,
    "reject_reason" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_bank_accounts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "shop_settlements" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" VARCHAR(50) NOT NULL,
    "customer_id" UUID NOT NULL,
    "bank_account_id" UUID,
    "bank_code_snapshot" VARCHAR(30) NOT NULL,
    "bank_name_snapshot" VARCHAR(120) NOT NULL,
    "account_number_snapshot" VARCHAR(40) NOT NULL,
    "account_holder_snapshot" VARCHAR(150) NOT NULL,
    "gross_cod_amount" DECIMAL(12,2) NOT NULL,
    "deducted_shipping_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "carry_forward_in_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "carry_forward_out_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "adjustment_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "net_payout_amount" DECIMAL(12,2) NOT NULL,
    "status" "ShopSettlementStatus" NOT NULL DEFAULT 'PENDING',
    "bank_transfer_ref" VARCHAR(100),
    "note" TEXT,
    "cancel_reason" TEXT,
    "created_by_user_id" UUID NOT NULL,
    "paid_by_user_id" UUID,
    "paid_at" TIMESTAMPTZ,
    "cancelled_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shop_settlements_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "shop_settlement_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "settlement_id" UUID NOT NULL,
    "order_payment_id" UUID NOT NULL,
    "gross_cod_amount" DECIMAL(12,2) NOT NULL,
    "deducted_shipping_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "net_amount" DECIMAL(12,2) NOT NULL,
    "delivered_at" TIMESTAMPTZ,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shop_settlement_items_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "order_payments"
    ADD COLUMN "shop_settlement_status" "CodShopSettlementStatus" NOT NULL DEFAULT 'UNSETTLED',
    ADD COLUMN "shop_settlement_id" UUID;

CREATE UNIQUE INDEX "uq_customer_bank_account" ON "customer_bank_accounts"("customer_id", "bank_code", "account_number");
CREATE INDEX "idx_customer_bank_status" ON "customer_bank_accounts"("customer_id", "verification_status");

CREATE UNIQUE INDEX "shop_settlements_code_key" ON "shop_settlements"("code");
CREATE INDEX "idx_shop_settlement_customer_status" ON "shop_settlements"("customer_id", "status");
CREATE INDEX "idx_shop_settlement_status_created" ON "shop_settlements"("status", "created_at");

CREATE INDEX "idx_shop_settlement_items_settlement" ON "shop_settlement_items"("settlement_id");
CREATE INDEX "idx_shop_settlement_items_payment" ON "shop_settlement_items"("order_payment_id", "is_active");
-- Partial unique index chặn tuyệt đối 1 đơn bị chốt đối soát Shop 2 lần (Double Payout)
CREATE UNIQUE INDEX "uq_active_shop_settlement_item_payment" ON "shop_settlement_items"("order_payment_id") WHERE "is_active" = true;
-- Partial unique index đảm bảo mỗi Shop tại 1 thời điểm chỉ có tối đa 1 đợt PENDING (chống trừ trùng carry-forward)
CREATE UNIQUE INDEX "uq_one_pending_settlement_per_customer" ON "shop_settlements"("customer_id") WHERE "status" = 'PENDING';

CREATE INDEX "idx_order_payments_shop_settlement" ON "order_payments"("shop_settlement_status", "shop_settlement_id");

ALTER TABLE "customer_bank_accounts" ADD CONSTRAINT "customer_bank_accounts_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "customer_bank_accounts" ADD CONSTRAINT "customer_bank_accounts_verified_by_user_id_fkey" FOREIGN KEY ("verified_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "shop_settlements" ADD CONSTRAINT "shop_settlements_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "shop_settlements" ADD CONSTRAINT "shop_settlements_bank_account_id_fkey" FOREIGN KEY ("bank_account_id") REFERENCES "customer_bank_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "shop_settlements" ADD CONSTRAINT "shop_settlements_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "shop_settlements" ADD CONSTRAINT "shop_settlements_paid_by_user_id_fkey" FOREIGN KEY ("paid_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "shop_settlement_items" ADD CONSTRAINT "shop_settlement_items_settlement_id_fkey" FOREIGN KEY ("settlement_id") REFERENCES "shop_settlements"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "shop_settlement_items" ADD CONSTRAINT "shop_settlement_items_order_payment_id_fkey" FOREIGN KEY ("order_payment_id") REFERENCES "order_payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "order_payments" ADD CONSTRAINT "order_payments_shop_settlement_id_fkey" FOREIGN KEY ("shop_settlement_id") REFERENCES "shop_settlements"("id") ON DELETE SET NULL ON UPDATE CASCADE;
