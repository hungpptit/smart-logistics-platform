import { FacilityZoneType } from '@prisma/client';
import { prisma } from '../../src/config/prisma';

const INTER_REGION_LANE: Record<
  number,
  { zoneCode: string; zoneName: string; matchToken: string }
> = {
  1: {
    zoneCode: 'ZONE-S-REGION1-NORTH-WEST',
    zoneName: 'Làn Xuất Miền 1 (Trung du & Miền núi phía Bắc)',
    matchToken: 'REGION1',
  },
  2: {
    zoneCode: 'ZONE-S-NORTH-DISPATCH',
    zoneName: 'Làn Xuất Miền 2 (Đồng bằng sông Hồng - Hà Nội)',
    matchToken: 'NORTH-DISPATCH',
  },
  3: {
    zoneCode: 'ZONE-S-REGION3-NORTH-CENTRAL',
    zoneName: 'Làn Xuất Miền 3 (Bắc Trung Bộ - Huế)',
    matchToken: 'REGION3',
  },
  4: {
    zoneCode: 'ZONE-S-CENTRAL-DISPATCH',
    zoneName: 'Làn Xuất Miền 4 (Nam Trung Bộ & Tây Nguyên - Đà Nẵng)',
    matchToken: 'CENTRAL-DISPATCH',
  },
  5: {
    zoneCode: 'ZONE-S-SOUTH-DISPATCH',
    zoneName: 'Làn Xuất Miền 5 (Đông Nam Bộ - TP.HCM)',
    matchToken: 'SOUTH-DISPATCH',
  },
  6: {
    zoneCode: 'ZONE-S-REGION6-MEKONG',
    zoneName: 'Làn Xuất Miền 6 (Đồng bằng sông Cửu Long - Cần Thơ)',
    matchToken: 'REGION6',
  },
};

function toProvinceToken(codeName: string | null, code: string): string {
  if (code === '79') return 'HCM';
  if (code === '01') return 'HANOI';
  return (codeName || code).replace(/_/g, '').toUpperCase();
}

async function main() {
  const tier1Hubs = await prisma.facility.findMany({
    where: { facilityType: { typeCode: 'SORTING_CENTER' } },
    include: {
      province: true,
      facilityZones: true,
    },
    orderBy: { facilityCode: 'asc' },
  });

  const provinces = await prisma.province.findMany({
    orderBy: [{ administrativeRegionId: 'asc' }, { code: 'asc' }],
  });

  let createdCount = 0;

  for (const hub of tier1Hubs) {
    const hubRegionId = hub.province?.administrativeRegionId;
    if (!hubRegionId) continue;

    const existingZones = hub.facilityZones;
    const isNorthPrefix = hub.facilityCode === 'FAC-SC-REGION2';
    const prefix = isNorthPrefix ? 'ZONE-N' : 'ZONE-S';
    const toCreate: Array<{
      facilityId: string;
      zoneCode: string;
      zoneName: string;
      zoneType: FacilityZoneType;
      capacity: number;
    }> = [];

    // 1) Các tỉnh thuộc đúng miền của Tổng Kho Miền này -> làn chia thẳng về Kho Tổng Tỉnh
    const regionProvinces = provinces.filter((p) => p.administrativeRegionId === hubRegionId);
    for (const prov of regionProvinces) {
      const token = toProvinceToken(prov.codeName, prov.code);
      const alreadyHasProvinceLane = existingZones.some((z) => {
        const zUpper = z.zoneCode.toUpperCase();
        if (prov.code === '79') return zUpper.includes('DISPATCH-HCM') || zUpper.includes('HCMC');
        if (prov.code === '01') return zUpper.includes('DISPATCH-HANOI');
        return zUpper.includes(token);
      });

      if (!alreadyHasProvinceLane) {
        toCreate.push({
          facilityId: hub.id,
          zoneCode: `${prefix}-DISPATCH-${token}`,
          zoneName: `Làn Xuất Đi Kho Tổng ${prov.name}`,
          zoneType: FacilityZoneType.SHIPPING,
          capacity: 500,
        });
      }
    }

    // 2) Các miền còn lại (5 miền khác) -> làn xuất liên miền
    for (const targetRegId of [1, 2, 3, 4, 5, 6]) {
      if (targetRegId === hubRegionId) continue;
      const lane = INTER_REGION_LANE[targetRegId];
      const alreadyHasRegionLane = existingZones.some((z) => {
        const zUpper = z.zoneCode.toUpperCase();
        if (targetRegId === 2) {
          return zUpper.includes('REGION2') || zUpper.includes('NORTH-DISPATCH');
        }
        if (targetRegId === 4) {
          return zUpper.includes('REGION4') || zUpper.includes('CENTRAL-DISPATCH') || zUpper.includes('SOUTH-CENTRAL');
        }
        if (targetRegId === 5) {
          return zUpper.includes('REGION5') || zUpper.includes('SOUTH-DISPATCH');
        }
        return zUpper.includes(lane.matchToken);
      });

      if (!alreadyHasRegionLane) {
        toCreate.push({
          facilityId: hub.id,
          zoneCode: lane.zoneCode,
          zoneName: lane.zoneName,
          zoneType: FacilityZoneType.SHIPPING,
          capacity: 600,
        });
      }
    }

    if (toCreate.length > 0) {
      await prisma.facilityZone.createMany({ data: toCreate, skipDuplicates: true });
      createdCount += toCreate.length;
    }

    console.log(
      `${hub.facilityCode} (Miền ${hubRegionId}): sẵn có ${existingZones.length} zone -> bổ sung ${toCreate.length} zone (${toCreate.map((z) => z.zoneCode).join(', ') || 'không thiếu'})`
    );
  }

  console.log(`\nTỔNG ZONE CẤP 1 ĐÃ BỔ SUNG: ${createdCount}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
