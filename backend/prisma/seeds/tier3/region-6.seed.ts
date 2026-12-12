import { prisma } from '../../../src/config/prisma';
import { seedTier3ByRegion } from './seed-tier3-region.helper';

seedTier3ByRegion(6)
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
