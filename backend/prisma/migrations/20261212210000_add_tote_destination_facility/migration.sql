-- Add destination_facility_id to tote_bags to separate crates by next-hop facility
ALTER TABLE "tote_bags" ADD COLUMN "destination_facility_id" UUID;

-- Foreign key to facilities
ALTER TABLE "tote_bags"
  ADD CONSTRAINT "tote_bags_destination_facility_id_fkey"
  FOREIGN KEY ("destination_facility_id") REFERENCES "facilities"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

-- Composite index for concurrent OPEN/SEALED tote lookup by next-hop facility
CREATE INDEX "idx_tote_bags_fac_zone_type_dest_status"
  ON "tote_bags"("facility_id", "zone_code", "storage_type", "destination_facility_id", "status");
