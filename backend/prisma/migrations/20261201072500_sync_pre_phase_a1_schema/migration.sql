-- CreateEnum
CREATE TYPE "ChatRole" AS ENUM ('USER', 'ASSISTANT', 'TOOL');

-- CreateEnum
CREATE TYPE "CodCollectionStatus" AS ENUM ('NOT_APPLICABLE', 'PENDING_COLLECTION', 'COLLECTED', 'REMITTED');

-- CreateEnum
CREATE TYPE "DriverType" AS ENUM ('HUB_DELIVERY', 'LINEHAUL_TRANSFER', 'ON_DEMAND');

-- CreateEnum
CREATE TYPE "GatewayProvider" AS ENUM ('ZALOPAY', 'VNPAY', 'MOMO', 'CASH', 'BANK_TRANSFER');

-- CreateEnum
CREATE TYPE "PickupType" AS ENUM ('PICKUP', 'DROP_OFF');

-- CreateEnum
CREATE TYPE "RefundReason" AS ENUM ('CUSTOMER_CANCEL', 'DUPLICATE_PAYMENT', 'OVERPAID', 'LATE_PAYMENT_AFTER_CANCEL', 'DELIVERY_FAILED_REFUND', 'OTHER');

-- CreateEnum
CREATE TYPE "RefundStatus" AS ENUM ('PENDING', 'SUCCESS', 'FAILED');

-- CreateEnum
CREATE TYPE "RemittanceStatus" AS ENUM ('PENDING', 'CONFIRMED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ToteStatus" AS ENUM ('OPEN', 'SEALED', 'LOADED');

-- CreateEnum
CREATE TYPE "TransactionStatus" AS ENUM ('PENDING', 'SUCCESS', 'FAILED', 'EXPIRED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "TransactionType" AS ENUM ('PREPAY_SHIPPING', 'COD_COLLECTION');

-- AlterEnum
ALTER TYPE "DriverEmploymentStatus" ADD VALUE 'DISABLED';

-- AlterEnum
BEGIN;
CREATE TYPE "FacilityZoneType_new" AS ENUM ('RECEIVING', 'SORTING', 'SHIPPING', 'STORAGE', 'RETURN', 'QUARANTINE');
ALTER TABLE "facility_zones" ALTER COLUMN "zone_type" TYPE "FacilityZoneType_new" USING ("zone_type"::text::"FacilityZoneType_new");
ALTER TYPE "FacilityZoneType" RENAME TO "FacilityZoneType_old";
ALTER TYPE "FacilityZoneType_new" RENAME TO "FacilityZoneType";
DROP TYPE "FacilityZoneType_old";
COMMIT;

-- AlterEnum
BEGIN;
CREATE TYPE "OrderStatus_new" AS ENUM ('CREATED', 'READY_FOR_PICKUP', 'PICKUP_ASSIGNED', 'PICKING', 'PICK_FAILED', 'PICKED_UP', 'ARRIVED_ORIGIN_FACILITY', 'READY_FOR_DISPATCH', 'IN_TRANSIT', 'AT_HUB', 'OUT_FOR_DELIVERY', 'DELIVERED', 'DELIVERY_FAILED', 'RETURNING', 'RETURNED', 'COMPLETED', 'CANCELLED');
ALTER TABLE "order_status_history" ALTER COLUMN "status" TYPE "OrderStatus_new" USING ("status"::text::"OrderStatus_new");
ALTER TABLE "orders" ALTER COLUMN "status" TYPE "OrderStatus_new" USING ("status"::text::"OrderStatus_new");
ALTER TYPE "OrderStatus" RENAME TO "OrderStatus_old";
ALTER TYPE "OrderStatus_new" RENAME TO "OrderStatus";
DROP TYPE "OrderStatus_old";
COMMIT;

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "PaymentMethod" ADD VALUE 'ZALOPAY';
ALTER TYPE "PaymentMethod" ADD VALUE 'VNPAY';
ALTER TYPE "PaymentMethod" ADD VALUE 'MOMO';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "PaymentStatus" ADD VALUE 'PARTIALLY_PAID';
ALTER TYPE "PaymentStatus" ADD VALUE 'PARTIALLY_REFUNDED';

-- AlterEnum
BEGIN;
CREATE TYPE "ShipmentStatus_new" AS ENUM ('CREATED', 'ASSIGNED', 'IN_TRANSIT', 'AT_HUB', 'OUT_FOR_DELIVERY', 'DELIVERED', 'DELIVERY_FAILED', 'RETURNING', 'RETURNED', 'CANCELLED');
ALTER TABLE "shipments" ALTER COLUMN "status" TYPE "ShipmentStatus_new" USING ("status"::text::"ShipmentStatus_new");
ALTER TYPE "ShipmentStatus" RENAME TO "ShipmentStatus_old";
ALTER TYPE "ShipmentStatus_new" RENAME TO "ShipmentStatus";
DROP TYPE "ShipmentStatus_old";
COMMIT;

-- AlterEnum
BEGIN;
CREATE TYPE "TrackingEventType_new" AS ENUM ('CREATED', 'DRIVER_ASSIGNED', 'PICKED_UP', 'ARRIVED_FACILITY', 'DEPARTED_FACILITY', 'ARRIVED_HUB', 'DEPARTED_HUB', 'OUT_FOR_DELIVERY', 'DELIVERY_SUCCESS', 'DELIVERY_FAIL', 'RETURN_STARTED', 'EXCEPTION_OCCURRED', 'RETURNED', 'CANCELLED');
ALTER TABLE "tracking_events" ALTER COLUMN "event_type" TYPE "TrackingEventType_new" USING ("event_type"::text::"TrackingEventType_new");
ALTER TYPE "TrackingEventType" RENAME TO "TrackingEventType_old";
ALTER TYPE "TrackingEventType_new" RENAME TO "TrackingEventType";
DROP TYPE "TrackingEventType_old";
COMMIT;

-- DropForeignKey
ALTER TABLE "barcode_scans" DROP CONSTRAINT "barcode_scans_facility_id_fkey";

-- DropForeignKey
ALTER TABLE "barcode_scans" DROP CONSTRAINT "barcode_scans_package_id_fkey";

-- DropForeignKey
ALTER TABLE "barcode_scans" DROP CONSTRAINT "barcode_scans_route_stop_id_fkey";

-- DropForeignKey
ALTER TABLE "barcode_scans" DROP CONSTRAINT "barcode_scans_scanned_by_fkey";

-- DropForeignKey
ALTER TABLE "barcode_scans" DROP CONSTRAINT "barcode_scans_shipment_id_fkey";

-- DropForeignKey
ALTER TABLE "customer_contacts" DROP CONSTRAINT "customer_contacts_customer_id_fkey";

-- DropForeignKey
ALTER TABLE "customers" DROP CONSTRAINT "customers_user_id_fkey";

-- DropForeignKey
ALTER TABLE "dispatch_tasks" DROP CONSTRAINT "dispatch_tasks_assigned_to_fkey";

-- DropForeignKey
ALTER TABLE "driver_check_ins" DROP CONSTRAINT "driver_check_ins_driver_id_fkey";

-- DropForeignKey
ALTER TABLE "driver_check_ins" DROP CONSTRAINT "driver_check_ins_route_stop_id_fkey";

-- DropForeignKey
ALTER TABLE "driver_locations" DROP CONSTRAINT "driver_locations_driver_id_fkey";

-- DropForeignKey
ALTER TABLE "driver_vehicle_assignments" DROP CONSTRAINT "driver_vehicle_assignments_driver_id_fkey";

-- DropForeignKey
ALTER TABLE "drivers" DROP CONSTRAINT "drivers_home_facility_id_fkey";

-- DropForeignKey
ALTER TABLE "drivers" DROP CONSTRAINT "drivers_user_id_fkey";

-- DropForeignKey
ALTER TABLE "facility_addresses" DROP CONSTRAINT "facility_addresses_address_id_fkey";

-- DropForeignKey
ALTER TABLE "facility_addresses" DROP CONSTRAINT "facility_addresses_facility_id_fkey";

-- DropForeignKey
ALTER TABLE "order_payments" DROP CONSTRAINT "order_payments_order_id_fkey";

-- DropForeignKey
ALTER TABLE "orders" DROP CONSTRAINT "orders_receiver_contact_id_fkey";

-- DropForeignKey
ALTER TABLE "orders" DROP CONSTRAINT "orders_sender_contact_id_fkey";

-- DropForeignKey
ALTER TABLE "route_location_logs" DROP CONSTRAINT "route_location_logs_route_id_fkey";

-- DropForeignKey
ALTER TABLE "routes" DROP CONSTRAINT "routes_driver_vehicle_assignment_id_fkey";

-- DropForeignKey
ALTER TABLE "shipment_events" DROP CONSTRAINT "shipment_events_created_by_fkey";

-- DropForeignKey
ALTER TABLE "shipment_events" DROP CONSTRAINT "shipment_events_facility_id_fkey";

-- DropForeignKey
ALTER TABLE "shipment_events" DROP CONSTRAINT "shipment_events_shipment_id_fkey";

-- DropForeignKey
ALTER TABLE "tracking_attachments" DROP CONSTRAINT "tracking_attachments_delivery_proof_id_fkey";

-- DropForeignKey
ALTER TABLE "user_roles" DROP CONSTRAINT "user_roles_assigned_by_fkey";

-- DropForeignKey
ALTER TABLE "user_roles" DROP CONSTRAINT "user_roles_role_id_fkey";

-- DropForeignKey
ALTER TABLE "user_roles" DROP CONSTRAINT "user_roles_user_id_fkey";

-- DropForeignKey
ALTER TABLE "vehicles" DROP CONSTRAINT "vehicles_home_facility_id_fkey";

-- DropIndex
DROP INDEX "delivery_proofs_shipment_id_key";

-- DropIndex
DROP INDEX "idx_shp_pkg_package";

-- DropIndex
DROP INDEX "idx_track_events_shipment";

-- DropIndex
DROP INDEX "users_email_key";

-- DropIndex
DROP INDEX "vehicles_license_plate_key";

-- AlterTable
ALTER TABLE "addresses" DROP COLUMN "address_line_2",
DROP COLUMN "district",
DROP COLUMN "formatted_address",
DROP COLUMN "postal_code",
DROP COLUMN "province",
DROP COLUMN "updated_at",
DROP COLUMN "ward";

-- AlterTable
ALTER TABLE "customer_addresses" ADD COLUMN     "contact_name" VARCHAR(150),
ADD COLUMN     "contact_phone" VARCHAR(20);

-- AlterTable
ALTER TABLE "customers" DROP COLUMN "deleted_at",
DROP COLUMN "note",
DROP COLUMN "status",
DROP COLUMN "updated_at",
ADD COLUMN     "email" VARCHAR(255),
ADD COLUMN     "full_name" VARCHAR(150) NOT NULL,
ADD COLUMN     "phone" VARCHAR(20),
ALTER COLUMN "user_id" SET NOT NULL;

-- AlterTable
ALTER TABLE "delivery_proofs" DROP COLUMN "proof_type",
DROP COLUMN "receiver_name",
DROP COLUMN "receiver_phone",
ADD COLUMN     "actual_cod_collected" DECIMAL(12,2),
ADD COLUMN     "file_url" VARCHAR(500),
ALTER COLUMN "shipment_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "dispatch_tasks" DROP COLUMN "note";

-- AlterTable
ALTER TABLE "driver_locations" DROP COLUMN "accuracy",
DROP COLUMN "heading",
DROP COLUMN "speed";

-- AlterTable
ALTER TABLE "facilities" DROP COLUMN "deleted_at",
DROP COLUMN "note",
DROP COLUMN "updated_at",
ADD COLUMN     "address_id" UUID,
ADD COLUMN     "province_code" VARCHAR(20),
ADD COLUMN     "region_sequence" INTEGER;

-- AlterTable
ALTER TABLE "facility_types" DROP COLUMN "description";

-- AlterTable
ALTER TABLE "facility_zones" DROP COLUMN "updated_at";

-- AlterTable
ALTER TABLE "order_payments" DROP COLUMN "cod_amount",
DROP COLUMN "insurance_fee",
DROP COLUMN "shipping_fee",
ADD COLUMN     "actual_cod_collected" DECIMAL(12,2),
ADD COLUMN     "cod_collected_at" TIMESTAMPTZ(6),
ADD COLUMN     "cod_collection_note" TEXT,
ADD COLUMN     "cod_collection_status" "CodCollectionStatus" NOT NULL DEFAULT 'NOT_APPLICABLE',
ADD COLUMN     "final_cod_amount" DECIMAL(12,2) NOT NULL,
ADD COLUMN     "final_insurance_fee" DECIMAL(12,2) NOT NULL,
ADD COLUMN     "final_shipping_fee" DECIMAL(12,2) NOT NULL,
ADD COLUMN     "remittance_id" UUID,
ADD COLUMN     "shipping_payment_status" "PaymentStatus" NOT NULL DEFAULT 'UNPAID',
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 0,
ALTER COLUMN "payment_status" SET DEFAULT 'UNPAID';

-- AlterTable
ALTER TABLE "order_status_history" DROP COLUMN "change_source";

-- AlterTable
ALTER TABLE "orders" DROP COLUMN "cod_amount",
DROP COLUMN "deleted_at",
DROP COLUMN "insurance_fee",
DROP COLUMN "pricing_version",
DROP COLUMN "receiver_contact_id",
DROP COLUMN "sender_contact_id",
DROP COLUMN "sender_name",
DROP COLUMN "sender_phone",
DROP COLUMN "shipping_fee",
DROP COLUMN "total_amount",
ADD COLUMN     "destination_facility_id" UUID,
ADD COLUMN     "estimated_cod_amount" DECIMAL(12,2) NOT NULL DEFAULT 0.00,
ADD COLUMN     "estimated_insurance_fee" DECIMAL(12,2) NOT NULL DEFAULT 0.00,
ADD COLUMN     "estimated_shipping_fee" DECIMAL(12,2) NOT NULL DEFAULT 0.00,
ADD COLUMN     "origin_facility_id" UUID,
ADD COLUMN     "pickup_type" "PickupType" NOT NULL DEFAULT 'PICKUP',
ADD COLUMN     "scheduled_pickup_at" TIMESTAMPTZ(6);

-- AlterTable
ALTER TABLE "packages" ADD COLUMN     "current_facility_id" UUID,
ADD COLUMN     "current_zone_id" UUID,
ADD COLUMN     "declared_value" DECIMAL(12,2),
ADD COLUMN     "description" TEXT;

-- AlterTable
ALTER TABLE "permissions" DROP COLUMN "description",
DROP COLUMN "module";

-- AlterTable
ALTER TABLE "provinces" ADD COLUMN     "administrative_region_id" INTEGER;

-- AlterTable
ALTER TABLE "roles" DROP COLUMN "description";

-- AlterTable
ALTER TABLE "route_optimizations" DROP COLUMN "algorithm_version",
DROP COLUMN "estimated_duration_min",
DROP COLUMN "execution_time_ms",
DROP COLUMN "fitness_score",
DROP COLUMN "total_distance_km";

-- AlterTable
ALTER TABLE "route_stops" DROP COLUMN "actual_arrival_at",
DROP COLUMN "actual_departure_at",
DROP COLUMN "planned_arrival_at",
DROP COLUMN "planned_departure_at",
ADD COLUMN     "arrived_at" TIMESTAMPTZ(6),
ADD COLUMN     "departed_at" TIMESTAMPTZ(6),
ADD COLUMN     "order_id" UUID;

-- AlterTable
ALTER TABLE "routes" DROP COLUMN "actual_distance_km",
DROP COLUMN "actual_duration_min",
DROP COLUMN "planned_start_at",
ALTER COLUMN "driver_vehicle_assignment_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "services" DROP COLUMN "description",
DROP COLUMN "pricing_version",
DROP COLUMN "updated_at";

-- AlterTable
ALTER TABLE "shipments" DROP COLUMN "deleted_at",
ADD COLUMN     "destination_facility_id" UUID,
ADD COLUMN     "origin_facility_id" UUID;

-- AlterTable
ALTER TABLE "tracking_events" DROP COLUMN "event_source",
DROP COLUMN "occurred_at";

-- AlterTable
ALTER TABLE "users" DROP COLUMN "avatar_url",
DROP COLUMN "deleted_at",
DROP COLUMN "email",
DROP COLUMN "last_login_at",
DROP COLUMN "phone",
DROP COLUMN "updated_at",
ADD COLUMN     "role_id" UUID NOT NULL;

-- AlterTable
ALTER TABLE "vehicle_types" DROP COLUMN "description",
DROP COLUMN "max_default_weight";

-- AlterTable
ALTER TABLE "vehicles" DROP COLUMN "gps_device_id",
DROP COLUMN "home_facility_id",
DROP COLUMN "license_plate",
DROP COLUMN "refrigeration_supported",
DROP COLUMN "updated_at",
ADD COLUMN     "assigned_facility_id" UUID,
ADD COLUMN     "is_refrigerated" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "plate_number" VARCHAR(20) NOT NULL;

-- DropTable
DROP TABLE "barcode_scans";

-- DropTable
DROP TABLE "customer_contacts";

-- DropTable
DROP TABLE "driver_check_ins";

-- DropTable
DROP TABLE "drivers";

-- DropTable
DROP TABLE "facility_addresses";

-- DropTable
DROP TABLE "route_location_logs";

-- DropTable
DROP TABLE "shipment_events";

-- DropTable
DROP TABLE "tracking_attachments";

-- DropTable
DROP TABLE "user_roles";

-- DropEnum
DROP TYPE "AttachmentFileType";

-- DropEnum
DROP TYPE "CustomerStatus";

-- DropEnum
DROP TYPE "EventSource";

-- DropEnum
DROP TYPE "FacilityAddressType";

-- DropEnum
DROP TYPE "OrderChangeSource";

-- DropEnum
DROP TYPE "ProofType";

-- DropEnum
DROP TYPE "ShipmentEventType";

-- CreateTable
CREATE TABLE "chat_conversations" (
    "id" UUID NOT NULL,
    "title" VARCHAR(255),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "closed_at" TIMESTAMPTZ(6),
    "status" VARCHAR(30) NOT NULL DEFAULT 'ACTIVE',
    "user_id" UUID NOT NULL,

    CONSTRAINT "chat_conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chat_messages" (
    "id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "role" "ChatRole" NOT NULL,
    "content" TEXT,
    "image_url" TEXT,
    "tool_call_id" VARCHAR(100),
    "tool_name" VARCHAR(100),
    "tool_args" JSONB,
    "tool_result" JSONB,
    "status" VARCHAR(30) DEFAULT 'SENT',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chat_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cod_remittance_items" (
    "id" UUID NOT NULL,
    "remittance_id" UUID NOT NULL,
    "order_payment_id" UUID NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cod_remittance_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cod_remittances" (
    "id" UUID NOT NULL,
    "code" VARCHAR(50) NOT NULL,
    "shipper_id" UUID NOT NULL,
    "facility_id" UUID NOT NULL,
    "expected_amount" DECIMAL(12,2) NOT NULL,
    "actual_amount" DECIMAL(12,2),
    "difference" DECIMAL(12,2),
    "status" "RemittanceStatus" NOT NULL DEFAULT 'PENDING',
    "confirmed_by_id" UUID,
    "confirmed_at" TIMESTAMPTZ(6),
    "note" TEXT,
    "reject_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "cod_remittances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_transactions" (
    "id" UUID NOT NULL,
    "order_payment_id" UUID,
    "gateway_provider" "GatewayProvider" NOT NULL,
    "merchant_trans_code" VARCHAR(100) NOT NULL,
    "gateway_trans_code" VARCHAR(100),
    "amount" DECIMAL(12,2) NOT NULL,
    "shipping_amount" DECIMAL(12,2),
    "cod_amount" DECIMAL(12,2),
    "currency" VARCHAR(3) NOT NULL DEFAULT 'VND',
    "transaction_type" "TransactionType" NOT NULL,
    "transaction_status" "TransactionStatus" NOT NULL DEFAULT 'PENDING',
    "payment_url" TEXT,
    "qr_code_url" TEXT,
    "collected_by_driver_id" UUID,
    "expires_at" TIMESTAMPTZ(6),
    "gateway_transaction_date" TIMESTAMPTZ(6),
    "failure_code" VARCHAR(50),
    "failure_message" TEXT,
    "provider_metadata" JSONB,
    "raw_callback_payload" JSONB,
    "paid_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "payment_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refund_transactions" (
    "id" UUID NOT NULL,
    "payment_transaction_id" UUID NOT NULL,
    "merchant_refund_code" VARCHAR(100) NOT NULL,
    "gateway_refund_code" VARCHAR(100),
    "amount" DECIMAL(12,2) NOT NULL,
    "reason_code" "RefundReason" NOT NULL,
    "reason" TEXT,
    "refund_status" "RefundStatus" NOT NULL DEFAULT 'PENDING',
    "retry_count" INTEGER NOT NULL DEFAULT 0,
    "next_retry_at" TIMESTAMPTZ(6),
    "failure_code" VARCHAR(50),
    "requested_by_user_id" UUID,
    "raw_gateway_response" JSONB,
    "refunded_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "refund_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "route_adjustment_logs" (
    "id" UUID NOT NULL,
    "route_id" UUID NOT NULL,
    "adjusted_by_user_id" UUID NOT NULL,
    "old_driver_id" UUID,
    "new_driver_id" UUID,
    "adjustment_type" VARCHAR(50) NOT NULL,
    "reason" TEXT NOT NULL,
    "adjusted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "route_adjustment_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "employee_code" VARCHAR(30) NOT NULL,
    "full_name" VARCHAR(150) NOT NULL,
    "phone" VARCHAR(20) NOT NULL,
    "email" VARCHAR(255),
    "citizen_id" VARCHAR(20),
    "position" VARCHAR(100) NOT NULL,
    "assigned_facility_id" UUID,
    "driver_license_number" VARCHAR(50),
    "driver_license_class" VARCHAR(10),
    "employment_status" "DriverEmploymentStatus" DEFAULT 'ACTIVE',
    "hire_date" DATE,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "staff_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_driver_types" (
    "id" UUID NOT NULL,
    "staff_id" UUID NOT NULL,
    "driver_type" "DriverType" NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "staff_driver_types_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tote_bags" (
    "id" UUID NOT NULL,
    "tote_code" VARCHAR(100) NOT NULL,
    "zone_code" VARCHAR(50) NOT NULL,
    "facility_id" UUID,
    "status" "ToteStatus" NOT NULL DEFAULT 'OPEN',
    "sealed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "tote_bags_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "traffic_cameras" (
    "id" UUID NOT NULL,
    "code" VARCHAR(50) NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "address" VARCHAR(500),
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "warning_distance" INTEGER NOT NULL DEFAULT 350,
    "bearing" DOUBLE PRECISION,
    "district" VARCHAR(100),
    "city" VARCHAR(100) NOT NULL DEFAULT 'Hồ Chí Minh',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "traffic_cameras_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "warehouse_scans" (
    "id" UUID NOT NULL,
    "facility_id" UUID,
    "shipment_id" UUID,
    "package_id" UUID,
    "scanned_by" UUID NOT NULL,
    "scanned_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "tote_bag_id" UUID,

    CONSTRAINT "warehouse_scans_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "idx_chat_conversations_status" ON "chat_conversations"("user_id" ASC, "status" ASC);

-- CreateIndex
CREATE INDEX "idx_chat_conversations_user" ON "chat_conversations"("user_id" ASC, "updated_at" DESC);

-- CreateIndex
CREATE INDEX "idx_chat_messages_conversation" ON "chat_messages"("conversation_id" ASC, "created_at" ASC);

-- CreateIndex
CREATE INDEX "idx_remit_items_payment" ON "cod_remittance_items"("order_payment_id" ASC);

-- CreateIndex
CREATE INDEX "idx_remit_items_remittance" ON "cod_remittance_items"("remittance_id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "cod_remittances_code_key" ON "cod_remittances"("code" ASC);

-- CreateIndex
CREATE INDEX "idx_remittance_created_at" ON "cod_remittances"("created_at" ASC);

-- CreateIndex
CREATE INDEX "idx_remittance_facility_status" ON "cod_remittances"("facility_id" ASC, "status" ASC);

-- CreateIndex
CREATE INDEX "idx_remittance_shipper_status" ON "cod_remittances"("shipper_id" ASC, "status" ASC);

-- CreateIndex
CREATE INDEX "idx_pay_trans_audit" ON "payment_transactions"("gateway_provider" ASC, "transaction_status" ASC, "paid_at" ASC);

-- CreateIndex
CREATE INDEX "idx_pay_trans_order_status" ON "payment_transactions"("order_payment_id" ASC, "transaction_status" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "payment_transactions_gateway_provider_gateway_trans_code_key" ON "payment_transactions"("gateway_provider" ASC, "gateway_trans_code" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "payment_transactions_gateway_provider_merchant_trans_code_key" ON "payment_transactions"("gateway_provider" ASC, "merchant_trans_code" ASC);

-- CreateIndex
CREATE INDEX "idx_refund_pending_cron" ON "refund_transactions"("refund_status" ASC, "created_at" ASC);

-- CreateIndex
CREATE INDEX "idx_refund_requester" ON "refund_transactions"("requested_by_user_id" ASC);

-- CreateIndex
CREATE INDEX "idx_refund_trans_payment" ON "refund_transactions"("payment_transaction_id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "refund_transactions_merchant_refund_code_key" ON "refund_transactions"("merchant_refund_code" ASC);

-- CreateIndex
CREATE INDEX "idx_route_adj_route" ON "route_adjustment_logs"("route_id" ASC);

-- CreateIndex
CREATE INDEX "idx_staff_email" ON "staff"("email" ASC);

-- CreateIndex
CREATE INDEX "idx_staff_facility" ON "staff"("assigned_facility_id" ASC);

-- CreateIndex
CREATE INDEX "idx_staff_phone" ON "staff"("phone" ASC);

-- CreateIndex
CREATE INDEX "idx_staff_status" ON "staff"("employment_status" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "staff_citizen_id_key" ON "staff"("citizen_id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "staff_driver_license_number_key" ON "staff"("driver_license_number" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "staff_employee_code_key" ON "staff"("employee_code" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "staff_user_id_key" ON "staff"("user_id" ASC);

-- CreateIndex
CREATE INDEX "idx_staff_driver_types_staff" ON "staff_driver_types"("staff_id" ASC);

-- CreateIndex
CREATE INDEX "idx_staff_driver_types_type" ON "staff_driver_types"("driver_type" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "staff_driver_types_staff_id_driver_type_key" ON "staff_driver_types"("staff_id" ASC, "driver_type" ASC);

-- CreateIndex
CREATE INDEX "idx_tote_bags_code" ON "tote_bags"("tote_code" ASC);

-- CreateIndex
CREATE INDEX "idx_tote_bags_facility_zone" ON "tote_bags"("facility_id" ASC, "zone_code" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "tote_bags_tote_code_key" ON "tote_bags"("tote_code" ASC);

-- CreateIndex
CREATE INDEX "idx_traffic_cameras_active" ON "traffic_cameras"("is_active" ASC);

-- CreateIndex
CREATE INDEX "idx_traffic_cameras_coords" ON "traffic_cameras"("latitude" ASC, "longitude" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "traffic_cameras_code_key" ON "traffic_cameras"("code" ASC);

-- CreateIndex
CREATE INDEX "idx_warehouse_scans_shipment" ON "warehouse_scans"("shipment_id" ASC);

-- CreateIndex
CREATE INDEX "idx_warehouse_scans_tote" ON "warehouse_scans"("tote_bag_id" ASC);

-- CreateIndex
CREATE INDEX "idx_customer_email" ON "customers"("email" ASC);

-- CreateIndex
CREATE INDEX "idx_facilities_province" ON "facilities"("province_code" ASC);

-- CreateIndex
CREATE INDEX "idx_order_payments_cod_remittance" ON "order_payments"("cod_collection_status" ASC, "remittance_id" ASC);

-- CreateIndex
CREATE INDEX "idx_packages_location" ON "packages"("current_facility_id" ASC, "current_zone_id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "packages_order_id_key" ON "packages"("order_id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "shipment_packages_package_id_key" ON "shipment_packages"("package_id" ASC);

-- CreateIndex
CREATE INDEX "idx_track_events_shipment" ON "tracking_events"("shipment_id" ASC, "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "vehicles_plate_number_key" ON "vehicles"("plate_number" ASC);

-- AddForeignKey
ALTER TABLE "chat_conversations" ADD CONSTRAINT "chat_conversations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "chat_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cod_remittance_items" ADD CONSTRAINT "cod_remittance_items_order_payment_id_fkey" FOREIGN KEY ("order_payment_id") REFERENCES "order_payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cod_remittance_items" ADD CONSTRAINT "cod_remittance_items_remittance_id_fkey" FOREIGN KEY ("remittance_id") REFERENCES "cod_remittances"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cod_remittances" ADD CONSTRAINT "cod_remittances_confirmed_by_id_fkey" FOREIGN KEY ("confirmed_by_id") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cod_remittances" ADD CONSTRAINT "cod_remittances_facility_id_fkey" FOREIGN KEY ("facility_id") REFERENCES "facilities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cod_remittances" ADD CONSTRAINT "cod_remittances_shipper_id_fkey" FOREIGN KEY ("shipper_id") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customers" ADD CONSTRAINT "customers_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch_tasks" ADD CONSTRAINT "dispatch_tasks_assigned_to_fkey" FOREIGN KEY ("assigned_to") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_locations" ADD CONSTRAINT "driver_locations_driver_id_fkey" FOREIGN KEY ("driver_id") REFERENCES "staff"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_vehicle_assignments" ADD CONSTRAINT "driver_vehicle_assignments_driver_id_fkey" FOREIGN KEY ("driver_id") REFERENCES "staff"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "facilities" ADD CONSTRAINT "facilities_address_id_fkey" FOREIGN KEY ("address_id") REFERENCES "addresses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "facilities" ADD CONSTRAINT "facilities_province_code_fkey" FOREIGN KEY ("province_code") REFERENCES "provinces"("code") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_payments" ADD CONSTRAINT "order_payments_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_payments" ADD CONSTRAINT "order_payments_remittance_id_fkey" FOREIGN KEY ("remittance_id") REFERENCES "cod_remittances"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_destination_facility_id_fkey" FOREIGN KEY ("destination_facility_id") REFERENCES "facilities"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_origin_facility_id_fkey" FOREIGN KEY ("origin_facility_id") REFERENCES "facilities"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "packages" ADD CONSTRAINT "packages_current_facility_id_fkey" FOREIGN KEY ("current_facility_id") REFERENCES "facilities"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "packages" ADD CONSTRAINT "packages_current_zone_id_fkey" FOREIGN KEY ("current_zone_id") REFERENCES "facility_zones"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_collected_by_driver_id_fkey" FOREIGN KEY ("collected_by_driver_id") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_order_payment_id_fkey" FOREIGN KEY ("order_payment_id") REFERENCES "order_payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provinces" ADD CONSTRAINT "provinces_administrative_region_id_fkey" FOREIGN KEY ("administrative_region_id") REFERENCES "administrative_regions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refund_transactions" ADD CONSTRAINT "refund_transactions_payment_transaction_id_fkey" FOREIGN KEY ("payment_transaction_id") REFERENCES "payment_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refund_transactions" ADD CONSTRAINT "refund_transactions_requested_by_user_id_fkey" FOREIGN KEY ("requested_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "route_adjustment_logs" ADD CONSTRAINT "route_adjustment_logs_route_id_fkey" FOREIGN KEY ("route_id") REFERENCES "routes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "route_stops" ADD CONSTRAINT "route_stops_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "routes" ADD CONSTRAINT "routes_driver_vehicle_assignment_id_fkey" FOREIGN KEY ("driver_vehicle_assignment_id") REFERENCES "driver_vehicle_assignments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_destination_facility_id_fkey" FOREIGN KEY ("destination_facility_id") REFERENCES "facilities"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_origin_facility_id_fkey" FOREIGN KEY ("origin_facility_id") REFERENCES "facilities"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff" ADD CONSTRAINT "staff_assigned_facility_id_fkey" FOREIGN KEY ("assigned_facility_id") REFERENCES "facilities"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff" ADD CONSTRAINT "staff_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_driver_types" ADD CONSTRAINT "staff_driver_types_staff_id_fkey" FOREIGN KEY ("staff_id") REFERENCES "staff"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tote_bags" ADD CONSTRAINT "tote_bags_facility_id_fkey" FOREIGN KEY ("facility_id") REFERENCES "facilities"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_assigned_facility_id_fkey" FOREIGN KEY ("assigned_facility_id") REFERENCES "facilities"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warehouse_scans" ADD CONSTRAINT "warehouse_scans_facility_id_fkey" FOREIGN KEY ("facility_id") REFERENCES "facilities"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warehouse_scans" ADD CONSTRAINT "warehouse_scans_package_id_fkey" FOREIGN KEY ("package_id") REFERENCES "packages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warehouse_scans" ADD CONSTRAINT "warehouse_scans_scanned_by_fkey" FOREIGN KEY ("scanned_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warehouse_scans" ADD CONSTRAINT "warehouse_scans_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warehouse_scans" ADD CONSTRAINT "warehouse_scans_tote_bag_id_fkey" FOREIGN KEY ("tote_bag_id") REFERENCES "tote_bags"("id") ON DELETE SET NULL ON UPDATE CASCADE;

