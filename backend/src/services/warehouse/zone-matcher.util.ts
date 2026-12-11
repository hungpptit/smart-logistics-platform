/**
 * Backend pure zone matcher — ported from Frontend `matchFacilityZoneByAdminHierarchy`
 * so zone selection is owned authoritatively by the backend.
 */

export interface FacilityZoneCandidate {
  id: string;
  facilityId: string;
  zoneCode: string;
  zoneName: string;
  zoneType: string;
}

export interface ZoneMatchingParams {
  originWardCode?: string | null;
  destWardCode?: string | null;
  originProvinceCode?: string | null;
  destProvinceCode?: string | null;
  destProvinceCodeName?: string | null;
  originRegionId?: number | null;
  destRegionId?: number | null;
  isIntraWard?: boolean;
  isIntraProvince?: boolean;
  isReturnOrder?: boolean;
  destFacilityName?: string | null;
  destProvinceName?: string | null;
}

export function matchFacilityZoneByAdminHierarchy<T extends FacilityZoneCandidate>(
  zones: T[],
  params: ZoneMatchingParams
): T | undefined {
  if (!zones || zones.length === 0) return undefined;

  const {
    destProvinceCode,
    destProvinceCodeName,
    destRegionId,
    isIntraWard,
    isIntraProvince,
    isReturnOrder,
  } = params;

  // 0. Return / Returning orders -> prefer RETURN zone
  if (isReturnOrder) {
    const returnZone =
      zones.find((z) => z.zoneType === 'RETURN') ||
      zones.find((z) => z.zoneCode.toUpperCase().includes('RETURN'));
    if (returnZone) return returnZone;
  }

  // 1. CẤP 2: Kho tổng Tỉnh / Thành phố (PROVINCIAL_HUB có INTRA-PROVINCE hoặc INTER-HUB)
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

  // 2. CẤP 3: Bưu cục phường / xã (WARD_STATION có LOCAL hoặc PROVINCE-DISPATCH)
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

  // 3. CẤP 1: Mega Sorter / Trung tâm phân loại miền (SORTING_CENTER)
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
      if (pCode === '01' && zCode.includes('DISPATCH-HANOI')) return true;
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
      if (
        destRegionId === 5 &&
        (zCode.includes('REGION5') ||
          zCode.includes('SOUTH-DISPATCH') ||
          (zCode.includes('SOUTH') && !zCode.includes('REGION4') && !zCode.includes('SOUTH-CENTRAL')))
      )
        return true;
      if (destRegionId === 6 && (zCode.includes('REGION6') || zCode.includes('MEKONG'))) return true;
      return false;
    });

    if (regionMatch) return regionMatch;
  }

  // Fallback by zoneType
  const targetZoneType = isIntraWard ? 'SORTING' : 'SHIPPING';
  return (
    zones.find((z) => z.zoneType === targetZoneType) ||
    zones.find((z) => z.zoneType === 'SHIPPING' || z.zoneType === 'SORTING') ||
    zones[0]
  );
}
