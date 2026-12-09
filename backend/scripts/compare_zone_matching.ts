/**
 * Script đối chiếu parity giữa logic chọn Zone cũ trên Frontend (`ZoneSortingTab.tsx`)
 * và logic chọn Zone mới trên Backend (`zone-matcher.util.ts`) trên toàn bộ Package trong DB local.
 *
 * Cách chạy:
 *   npx --no-install tsx -r dotenv/config scripts/compare_zone_matching.ts
 */
import { OrderStatus } from '@prisma/client';
import { prisma } from '../src/config/prisma';
import { matchFacilityZoneByAdminHierarchy as backendMatchZone } from '../src/services/warehouse/zone-matcher.util';

interface ZoneLite {
  id: string;
  facilityId: string;
  zoneCode: string;
  zoneName: string;
  zoneType: string;
}

/**
 * Bản sao NGUYÊN VĂN logic chọn zone cũ từ `frontend/src/features/dashboard/components/staff/ZoneSortingTab.tsx`
 * (bao gồm cả fallback `targetZoneType` tại dòng 753-757).
 */
function legacyFrontendMatchZone(
  zones: ZoneLite[],
  params: {
    destProvinceCode?: string;
    destProvinceCodeName?: string;
    destRegionId?: number;
    isIntraWard?: boolean;
    isIntraProvince?: boolean;
  }
): ZoneLite | undefined {
  const { destProvinceCode, destProvinceCodeName, destRegionId, isIntraWard, isIntraProvince } = params;

  const isProvincialHub = zones.some(
    (z) => z.zoneCode.includes('INTRA-PROVINCE') || z.zoneCode.includes('INTER-HUB')
  );
  if (isProvincialHub) {
    if (isIntraProvince && zones.some((z) => z.zoneCode.includes('INTRA-PROVINCE'))) {
      return zones.find((z) => z.zoneCode.includes('INTRA-PROVINCE'));
    }
    if (!isIntraProvince && zones.some((z) => z.zoneCode.includes('INTER-HUB'))) {
      return zones.find((z) => z.zoneCode.includes('INTER-HUB'));
    }
  }

  const isWardStation = zones.some(
    (z) => z.zoneCode.includes('LOCAL') || z.zoneCode.includes('PROVINCE-DISPATCH')
  );
  if (isWardStation) {
    if (isIntraWard && zones.some((z) => z.zoneCode.includes('LOCAL'))) {
      return zones.find((z) => z.zoneCode.includes('LOCAL'));
    }
    if (zones.some((z) => z.zoneCode.includes('PROVINCE-DISPATCH'))) {
      return zones.find((z) => z.zoneCode.includes('PROVINCE-DISPATCH'));
    }
  }

  if (destProvinceCode || destProvinceCodeName) {
    const pCode = (destProvinceCode || '').trim();
    const pCodeName = (destProvinceCodeName || '').replace(/_/g, '').toUpperCase();

    const provinceMatch = zones.find((z) => {
      const zCode = z.zoneCode.toUpperCase();
      if (pCode === '80' && zCode.includes('TAYNINH')) return true;
      if (pCode === '79' && (zCode.includes('DISPATCH-HCM') || zCode.includes('HCMC'))) return true;
      if (pCode === '75' && zCode.includes('DONGNAI')) return true;
      if (pCode === '74' && zCode.includes('BINHDUONG')) return true;
      if (pCode === '77' && zCode.includes('VUNGTAU')) return true;
      if (pCode === '01' && (zCode.includes('DISPATCH-HANOI') || zCode.includes('NORTH-DISPATCH'))) return true;
      if (pCode === '31' && zCode.includes('HAIPHONG')) return true;
      if (pCode === '22' && zCode.includes('QUANGNINH')) return true;
      if (pCode === '30' && zCode.includes('HAIDUONG')) return true;
      if (pCode === '24' && zCode.includes('BACNINH')) return true;
      if (pCodeName && zCode.includes(pCodeName)) return true;
      return false;
    });

    if (provinceMatch) return provinceMatch;
  }

  if (destRegionId) {
    const regionMatch = zones.find((z) => {
      const zCode = z.zoneCode.toUpperCase();
      if (destRegionId === 1 && (zCode.includes('REGION1') || zCode.includes('NORTH-WEST'))) return true;
      if (destRegionId === 2 && (zCode.includes('REGION2') || zCode.includes('NORTH-DISPATCH') || zCode.includes('NORTH'))) return true;
      if (destRegionId === 3 && (zCode.includes('REGION3') || zCode.includes('NORTH-CENTRAL'))) return true;
      if (destRegionId === 4 && (zCode.includes('REGION4') || zCode.includes('CENTRAL-DISPATCH') || zCode.includes('CENTRAL'))) return true;
      if (destRegionId === 5 && (zCode.includes('REGION5') || zCode.includes('SOUTH-DISPATCH') || zCode.includes('SOUTH'))) return true;
      if (destRegionId === 6 && (zCode.includes('REGION6') || zCode.includes('MEKONG'))) return true;
      return false;
    });

    if (regionMatch) return regionMatch;
  }

  // Fallback giống ZoneSortingTab.tsx dòng 753-757
  const targetZoneType = isIntraWard ? 'SORTING' : 'SHIPPING';
  return (
    zones.find((z) => z.zoneType === targetZoneType) ||
    zones.find((z) => z.zoneType === 'SHIPPING' || z.zoneType === 'SORTING') ||
    zones[0]
  );
}

async function main() {
  const packages = await prisma.package.findMany({
    include: {
      order: {
        include: {
          pickupAddress: { include: { wardRelation: { include: { province: true } } } },
          deliveryAddress: { include: { wardRelation: { include: { province: true } } } },
          originFacility: {
            include: {
              province: true,
              address: { include: { wardRelation: { include: { province: true } } } },
              facilityZones: true,
            },
          },
          destinationFacility: {
            include: {
              province: true,
              address: { include: { wardRelation: { include: { province: true } } } },
              facilityZones: true,
            },
          },
        },
      },
      currentFacility: {
        include: {
          province: true,
          address: { include: { wardRelation: { include: { province: true } } } },
          facilityZones: true,
        },
      },
    },
  });

  let totalEvaluated = 0;
  let skippedNoFacility = 0;
  let matchedCount = 0;
  const mismatches: Array<{
    packageCode: string;
    orderCode: string;
    orderStatus: string;
    facilityCode: string;
    legacyZone: string;
    backendZone: string;
    reason: string;
  }> = [];

  for (const pkg of packages) {
    const order = pkg.order;
    const currentFac = pkg.currentFacility || order.originFacility || order.destinationFacility;
    if (!currentFac || !currentFac.facilityZones || currentFac.facilityZones.length === 0) {
      skippedNoFacility++;
      continue;
    }

    totalEvaluated++;

    const currentFacilityProvinceCode =
      currentFac.provinceCode ||
      currentFac.province?.code ||
      currentFac.address?.wardRelation?.provinceCode ||
      '';
    const currentFacilityWardCode =
      currentFac.address?.wardCode || currentFac.address?.wardRelation?.code || '';

    const destWardCode =
      order.deliveryAddress?.wardCode ||
      order.deliveryAddress?.wardRelation?.code ||
      order.destinationFacility?.address?.wardCode ||
      order.destinationFacility?.address?.wardRelation?.code ||
      undefined;
    const originWardCode =
      order.pickupAddress?.wardCode ||
      order.pickupAddress?.wardRelation?.code ||
      order.originFacility?.address?.wardCode ||
      order.originFacility?.address?.wardRelation?.code ||
      undefined;

    const destProvinceCode =
      order.deliveryAddress?.wardRelation?.provinceCode ||
      order.destinationFacility?.provinceCode ||
      order.destinationFacility?.province?.code ||
      order.destinationFacility?.address?.wardRelation?.provinceCode ||
      undefined;
    const destProvinceCodeName =
      order.deliveryAddress?.wardRelation?.province?.codeName ||
      order.destinationFacility?.province?.codeName ||
      order.destinationFacility?.address?.wardRelation?.province?.codeName ||
      undefined;
    const destRegionId =
      order.deliveryAddress?.wardRelation?.province?.administrativeRegionId ||
      order.destinationFacility?.province?.administrativeRegionId ||
      order.destinationFacility?.address?.wardRelation?.province?.administrativeRegionId ||
      undefined;

    const isIntraWard = Boolean(
      (order.destinationFacilityId && order.destinationFacilityId === currentFac.id) ||
        (currentFacilityWardCode && destWardCode && currentFacilityWardCode === destWardCode) ||
        (originWardCode && destWardCode && originWardCode === destWardCode)
    );
    const isIntraProvince = Boolean(
      (currentFacilityProvinceCode && destProvinceCode && currentFacilityProvinceCode === destProvinceCode) ||
        (order.destinationFacility?.provinceCode &&
          currentFacilityProvinceCode &&
          order.destinationFacility.provinceCode === currentFacilityProvinceCode)
    );

    const legacyRes = legacyFrontendMatchZone(currentFac.facilityZones, {
      destProvinceCode,
      destProvinceCodeName,
      destRegionId,
      isIntraWard,
      isIntraProvince,
    });

    const backendRes = backendMatchZone(currentFac.facilityZones, {
      originWardCode,
      destWardCode,
      destProvinceCode,
      destProvinceCodeName,
      destRegionId,
      isIntraWard,
      isIntraProvince,
      isReturnOrder: order.status === OrderStatus.RETURNING,
    });

    if (legacyRes?.zoneCode === backendRes?.zoneCode) {
      matchedCount++;
    } else {
      mismatches.push({
        packageCode: pkg.packageCode,
        orderCode: order.orderCode,
        orderStatus: order.status,
        facilityCode: currentFac.facilityCode,
        legacyZone: legacyRes?.zoneCode || 'NONE',
        backendZone: backendRes?.zoneCode || 'NONE',
        reason:
          order.status === OrderStatus.RETURNING
            ? 'Đơn RETURNING: backend chủ động định tuyến về khu RETURN (đúng nghiệp vụ)'
            : 'Khác biệt bất ngờ — cần kiểm tra!',
      });
    }
  }

  console.log(
    `[compare_zone_matching] Tổng packages: ${packages.length} | Đã đối chiếu: ${totalEvaluated} | Bỏ qua (chưa có zone/facility): ${skippedNoFacility}`
  );
  console.log(
    `[compare_zone_matching] Khớp: ${matchedCount}/${totalEvaluated} | Lệch: ${mismatches.length}`
  );

  if (mismatches.length > 0) {
    console.table(mismatches);
    const unexpected = mismatches.filter((m) => m.orderStatus !== OrderStatus.RETURNING);
    if (unexpected.length > 0) {
      process.exitCode = 1;
    }
  } else {
    console.log('✅ 100% KHỚP GIỮA LOGIC FRONTEND CŨ VÀ BACKEND MỚI (0 ca lệch)!');
  }
}

main()
  .catch((err) => {
    console.error('❌ [compare_zone_matching] Lỗi:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
