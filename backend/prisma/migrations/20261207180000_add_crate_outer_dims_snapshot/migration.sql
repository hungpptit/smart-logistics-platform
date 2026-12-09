-- AlterTable: Add nullable snapshot columns for crate outer dimensions (cm) used in truck volume calculation
ALTER TABLE "tote_bags" ADD COLUMN "outer_length_cm" DECIMAL(6,2),
ADD COLUMN "outer_width_cm" DECIMAL(6,2),
ADD COLUMN "outer_height_cm" DECIMAL(6,2);
