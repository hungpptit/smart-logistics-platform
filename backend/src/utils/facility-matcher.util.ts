export interface ProvinceCandidate {
  code: string;
  name: string;
  fullName?: string | null;
  codeName?: string | null;
}

export interface WardCandidate {
  code: string;
  name: string;
  fullName?: string | null;
  provinceCode?: string | null;
}

export interface FacilityCandidate {
  id: string;
  provinceCode?: string | null;
  address?: {
    wardCode?: string | null;
    latitude?: number | null;
    longitude?: number | null;
    wardRelation?: {
      provinceCode?: string | null;
    } | null;
  } | null;
}

export function normalizeVietnameseText(input?: string | null): string {
  if (!input) return '';
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .toLowerCase()
    .replace(/[.,;()\-_/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripProvincePrefix(norm: string): string {
  return norm.replace(/^(thanh pho|tp|tinh)\s+/i, '').trim();
}

function stripWardPrefix(norm: string): string {
  return norm.replace(/^(phuong|xa|thi tran|p|x|tt)\s+/i, '').trim();
}

/**
 * Matches province from Vietnamese address text (scanning comma segments right-to-left).
 */
export function resolveProvinceFromAddressText(
  addressText: string | null | undefined,
  provinces: ProvinceCandidate[]
): ProvinceCandidate | null {
  if (!addressText || provinces.length === 0) return null;

  const rawSegments = addressText
    .split(',')
    .map((s) => normalizeVietnameseText(s))
    .filter(Boolean)
    .reverse();

  const fullNorm = normalizeVietnameseText(addressText);
  const candidatesToCheck = rawSegments.length > 0 ? [...rawSegments, fullNorm] : [fullNorm];

  for (const seg of candidatesToCheck) {
    const cleanSeg = stripProvincePrefix(seg);
    // Common abbreviations for major cities
    if (
      cleanSeg === 'hcm' ||
      cleanSeg === 'tphcm' ||
      cleanSeg === 'tp hcm' ||
      cleanSeg === 'sai gon' ||
      /\btp\s*hcm\b|\btphcm\b/.test(seg)
    ) {
      const hcm = provinces.find((p) => p.code === '79');
      if (hcm) return hcm;
    }
    if (cleanSeg === 'hn' || cleanSeg === 'tphn') {
      const hn = provinces.find((p) => p.code === '01');
      if (hn) return hn;
    }

    for (const prov of provinces) {
      const pName = normalizeVietnameseText(prov.name);
      const pFull = normalizeVietnameseText(prov.fullName);
      const pNoPrefix = stripProvincePrefix(pFull || pName);
      if (!pName) continue;
      if (
        cleanSeg === pName ||
        cleanSeg === pNoPrefix ||
        seg === pFull ||
        (seg === fullNorm && (seg.endsWith(pName) || seg.includes(` ${pName}`)))
      ) {
        return prov;
      }
    }
  }

  return null;
}

/**
 * Matches ward within a known province from address text, handling old suffixes like "A"/"B".
 */
export function resolveWardInProvinceFromAddressText(
  addressText: string | null | undefined,
  provinceCode: string,
  wards: WardCandidate[]
): WardCandidate | null {
  if (!addressText || !provinceCode || wards.length === 0) return null;

  const provinceWards = wards.filter((w) => w.provinceCode === provinceCode);
  if (provinceWards.length === 0) return null;

  const segments = addressText
    .split(',')
    .map((s) => normalizeVietnameseText(s))
    .filter(Boolean);

  // Build normalized ward keys per segment (exact stripped, and stripped without trailing A/B/1/2)
  const segmentKeys: Array<{ exact: string; noUnit: string }> = [];
  for (const seg of segments) {
    const exact = stripWardPrefix(seg);
    const noUnit = exact.replace(/\s+[a-z0-9]$/i, '').trim();
    if (exact) {
      segmentKeys.push({ exact, noUnit });
    }
  }

  // Pass 1: Exact ward name match
  for (const { exact } of segmentKeys) {
    const match = provinceWards.find((w) => {
      const wName = stripWardPrefix(normalizeVietnameseText(w.name));
      const wFull = stripWardPrefix(normalizeVietnameseText(w.fullName));
      return exact === wName || (wFull && exact === wFull);
    });
    if (match) return match;
  }

  // Pass 2: Match after stripping trailing old unit letter/digit (e.g., "Tăng Nhơn Phú A" -> "Tăng Nhơn Phú")
  for (const { exact, noUnit } of segmentKeys) {
    if (!noUnit || noUnit === exact) continue;
    const match = provinceWards.find((w) => {
      const wName = stripWardPrefix(normalizeVietnameseText(w.name));
      const wFull = stripWardPrefix(normalizeVietnameseText(w.fullName));
      return noUnit === wName || (wFull && noUnit === wFull);
    });
    if (match) return match;
  }

  return null;
}

/**
 * Strict 3-tier facility matcher (NO nationwide Tier-4 fallback):
 *  - Tier 1: Exact `wardCode` match.
 *  - Tier 2: When `wardCode` is missing/unmatched, parse Province + Ward name from `addressText`.
 *  - Tier 3: When Province is matched but Ward name is unmatched, pick closest GPS strictly inside that Province.
 */
export function matchFacilityByThreeTiers<T extends FacilityCandidate>(params: {
  lat: number;
  lon: number;
  wardCode?: string | null;
  addressText?: string | null;
  facilities: T[];
  provinces: ProvinceCandidate[];
  wards: WardCandidate[];
  calculateDistance: (lat1: number, lon1: number, lat2: number, lon2: number) => number;
}): { facilityId: string | null; matchedTier: 1 | 2 | 3 | null; resolvedWardCode: string | null } {
  const { lat, lon, wardCode, addressText, facilities, provinces, wards, calculateDistance } = params;
  if (facilities.length === 0) {
    return { facilityId: null, matchedTier: null, resolvedWardCode: null };
  }

  const pickClosest = (candidates: T[]): string | null => {
    let nearestId: string | null = null;
    let minDistance = Infinity;
    for (const fac of candidates) {
      if (
        fac.address &&
        fac.address.latitude !== null &&
        fac.address.latitude !== undefined &&
        fac.address.longitude !== null &&
        fac.address.longitude !== undefined
      ) {
        const dist = calculateDistance(lat, lon, fac.address.latitude, fac.address.longitude);
        if (dist < minDistance) {
          minDistance = dist;
          nearestId = fac.id;
        }
      }
    }
    return nearestId || candidates[0]?.id || null;
  };

  // Tier 1: Exact wardCode
  if (wardCode) {
    const tier1Matches = facilities.filter((f) => f.address?.wardCode === wardCode);
    if (tier1Matches.length > 0) {
      return {
        facilityId: pickClosest(tier1Matches),
        matchedTier: 1,
        resolvedWardCode: wardCode,
      };
    }
  }

  // Tier 2 & 3 require recognizing Province from addressText
  const matchedProvince = resolveProvinceFromAddressText(addressText, provinces);
  if (!matchedProvince) {
    return { facilityId: null, matchedTier: null, resolvedWardCode: null };
  }

  // Tier 2: Province + Ward name from addressText
  const matchedWard = resolveWardInProvinceFromAddressText(
    addressText,
    matchedProvince.code,
    wards
  );
  if (matchedWard) {
    const tier2Matches = facilities.filter((f) => f.address?.wardCode === matchedWard.code);
    if (tier2Matches.length > 0) {
      return {
        facilityId: pickClosest(tier2Matches),
        matchedTier: 2,
        resolvedWardCode: matchedWard.code,
      };
    }
  }

  // Tier 3: Closest GPS strictly within matched Province (no cross-province fallback!)
  const provinceFacilities = facilities.filter(
    (f) =>
      f.provinceCode === matchedProvince.code ||
      f.address?.wardRelation?.provinceCode === matchedProvince.code
  );
  if (provinceFacilities.length > 0) {
    return {
      facilityId: pickClosest(provinceFacilities),
      matchedTier: 3,
      resolvedWardCode: matchedWard?.code ?? null,
    };
  }

  return { facilityId: null, matchedTier: null, resolvedWardCode: null };
}
