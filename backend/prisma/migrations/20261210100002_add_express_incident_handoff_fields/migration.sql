-- AlterTable
ALTER TABLE "route_adjustment_logs" ADD COLUMN     "latitude" DOUBLE PRECISION,
ADD COLUMN     "longitude" DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "routes" ADD COLUMN     "incident_fallback_deadline_at" TIMESTAMPTZ,
ADD COLUMN     "incident_handoff_from_route_id" UUID;
