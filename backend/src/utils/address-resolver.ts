import { prisma } from '../config/prisma';
import {
  normalizeVietnameseText,
  ProvinceCandidate,
  resolveProvinceFromAddressText,
  resolveWardInProvinceFromAddressText,
  WardCandidate,
} from './facility-matcher.util';

interface AddressInput {
  addressLine1: string;
  addressLine2?: string;
  ward: string;
  province: string;
  country?: string;
  wardCode?: string;
}

export interface WardMatchInput {
  ward?: string | null;
  province?: string | null;
  provinces: ProvinceCandidate[];
  wards: WardCandidate[];
}

/**
 * Strictly resolves a ward inside its matching province (preventing cross-province hits,
 * old/new tone mark mismatches like Hòa/Hoà, and prefix collisions like Phường X vs Xã X).
 */
export function matchWardDetailsStrictly(input: WardMatchInput): {
  matchedProvince: ProvinceCandidate | null;
  matchedWard: WardCandidate | null;
} {
  const rawWard = (input.ward || '').trim();
  const rawProvince = (input.province || '').trim();
  const normWard = normalizeVietnameseText(rawWard);
  const normProvince = normalizeVietnameseText(rawProvince);

  const matchedProvince = normProvince
    ? resolveProvinceFromAddressText(rawProvince, input.provinces)
    : null;

  if (!normWard) {
    return { matchedProvince, matchedWard: null };
  }

  // When province text was explicitly provided but cannot be matched to any valid province,
  // never fall back to searching across other provinces.
  if (normProvince && !matchedProvince) {
    return { matchedProvince: null, matchedWard: null };
  }

  if (matchedProvince) {
    const candidateWards = input.wards.filter((w) => w.provinceCode === matchedProvince.code);

    // Pass 1: Exact normalized full name WITH administrative prefix (e.g., "Phường X" vs "Xã X")
    const exactFullMatch = candidateWards.find((w) => {
      const wFull = normalizeVietnameseText(w.fullName);
      const wName = normalizeVietnameseText(w.name);
      return (wFull && normWard === wFull) || (!normWard.includes(' ') && normWard === wName);
    });
    if (exactFullMatch) {
      return { matchedProvince, matchedWard: exactFullMatch };
    }

    // Pass 2: Within a matched province, match exact stripped ward name (then legacy A/B suffix), NO substring contains
    const inProvinceMatch = resolveWardInProvinceFromAddressText(
      rawWard,
      matchedProvince.code,
      candidateWards
    );
    return { matchedProvince, matchedWard: inProvinceMatch };
  }

  // Pass 3 (no province supplied): allow exact normalized match ONLY when unambiguous across the country
  const nationwideExact = input.wards.filter((w) => {
    const wFull = normalizeVietnameseText(w.fullName);
    const wName = normalizeVietnameseText(w.name);
    return (wFull && normWard === wFull) || normWard === wName;
  });
  if (nationwideExact.length === 1) {
    const onlyWard = nationwideExact[0];
    const onlyProv = input.provinces.find((p) => p.code === onlyWard.provinceCode) || null;
    return { matchedProvince: onlyProv, matchedWard: onlyWard };
  }

  return { matchedProvince: null, matchedWard: null };
}

export async function resolveAddressDetails(dto: AddressInput) {
  let resolvedWard = dto.ward;
  let resolvedProvince = dto.province;
  let wardCodeVal: string | null = dto.wardCode || null;

  if (dto.wardCode) {
    const wardData = await prisma.ward.findUnique({
      where: { code: dto.wardCode },
      include: { province: true },
    });
    if (wardData) {
      resolvedWard = wardData.fullName || wardData.name;
      resolvedProvince = wardData.province
        ? wardData.province.fullName || wardData.province.name
        : dto.province;
      wardCodeVal = wardData.code;
      return {
        ward: resolvedWard,
        province: resolvedProvince,
        wardCode: wardCodeVal,
      };
    }
    wardCodeVal = null;
  }

  if (!wardCodeVal && dto.ward) {
    const provinces = await prisma.province.findMany({
      select: { code: true, name: true, fullName: true, codeName: true },
    });

    const matchedProvCandidate = dto.province
      ? resolveProvinceFromAddressText(dto.province, provinces)
      : null;

    // Fetch only wards of the matched province (or all wards only when province text is empty)
    const wards =
      dto.province && !matchedProvCandidate
        ? []
        : await prisma.ward.findMany({
            where: matchedProvCandidate ? { provinceCode: matchedProvCandidate.code } : undefined,
            select: { code: true, name: true, fullName: true, provinceCode: true },
          });

    const { matchedProvince, matchedWard } = matchWardDetailsStrictly({
      ward: dto.ward,
      province: dto.province,
      provinces,
      wards,
    });

    if (matchedWard) {
      resolvedWard = matchedWard.fullName || matchedWard.name;
      const prov =
        matchedProvince || provinces.find((p) => p.code === matchedWard.provinceCode) || null;
      resolvedProvince = prov ? prov.fullName || prov.name : dto.province;
      wardCodeVal = matchedWard.code;
    } else if (matchedProvince) {
      resolvedProvince = matchedProvince.fullName || matchedProvince.name;
    }
  }

  return {
    ward: resolvedWard,
    province: resolvedProvince,
    wardCode: wardCodeVal,
  };
}
