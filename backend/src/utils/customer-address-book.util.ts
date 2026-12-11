import { GeocodingService } from '../services/geocoding.service';
import { CreateAddressDto, UpdateAddressDto } from '../dtos/customer.dto';
import { resolveAddressDetails } from './address-resolver';

export function hasValidCoordinates(lat?: number | null, lng?: number | null): boolean {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    (lat !== 0 || lng !== 0)
  );
}

function buildGeocodeQuery(parts: Array<string | undefined | null>): string {
  return parts
    .map((p) => (p ?? '').trim())
    .filter((p) => p.length > 0)
    .join(', ');
}

export interface AddAddressDeps {
  resolveAddress?: typeof resolveAddressDetails;
  geocode?: (address: string) => Promise<{ latitude: number; longitude: number; formattedAddress: string }>;
}

export async function prepareAddAddressData(
  dto: CreateAddressDto,
  deps: AddAddressDeps = {}
): Promise<{
  addressLine1: string;
  country: string;
  latitude: number;
  longitude: number;
  wardCode: string | null;
}> {
  const resolveFn = deps.resolveAddress ?? resolveAddressDetails;
  const geocodeFn = deps.geocode ?? ((addr: string) => new GeocodingService().geocode(addr));

  const resolved = await resolveFn(dto);
  const finalAddressLine1 = dto.addressLine2
    ? `${dto.addressLine2.trim()}, ${dto.addressLine1.trim()}`
    : dto.addressLine1.trim();

  let latitude = dto.latitude;
  let longitude = dto.longitude;
  if (!hasValidCoordinates(latitude, longitude)) {
    const query = buildGeocodeQuery([
      finalAddressLine1,
      resolved.ward,
      resolved.province,
      dto.country || 'Vietnam',
    ]);
    const geocoded = await geocodeFn(query);
    latitude = geocoded.latitude;
    longitude = geocoded.longitude;
  }

  return {
    addressLine1: finalAddressLine1,
    country: dto.country || 'Vietnam',
    latitude: latitude!,
    longitude: longitude!,
    wardCode: resolved.wardCode,
  };
}

export interface ExistingAddressSnapshot {
  addressLine1: string;
  wardCode: string | null;
  country: string;
  wardName: string;
  provinceName: string;
}

export async function prepareUpdateAddressData(
  existing: ExistingAddressSnapshot,
  dto: UpdateAddressDto,
  deps: AddAddressDeps = {}
): Promise<{
  addressLine1: string | undefined;
  country: string | undefined;
  latitude: number | undefined;
  longitude: number | undefined;
  wardCode: string | null | undefined;
}> {
  const resolveFn = deps.resolveAddress ?? resolveAddressDetails;
  const geocodeFn = deps.geocode ?? ((addr: string) => new GeocodingService().geocode(addr));

  const hasAdminMutation =
    dto.wardCode !== undefined ||
    dto.ward !== undefined ||
    dto.province !== undefined;
  const hasAddressTextMutation =
    dto.addressLine1 !== undefined ||
    dto.addressLine2 !== undefined ||
    hasAdminMutation;

  let nextWardCode: string | null | undefined = undefined;
  let effectiveWardName = dto.ward ?? existing.wardName;
  let effectiveProvinceName = dto.province ?? existing.provinceName;

  if (hasAdminMutation) {
    const resolved = await resolveFn({
      addressLine1: dto.addressLine1 ?? existing.addressLine1,
      ward: dto.ward ?? existing.wardName,
      province: dto.province ?? existing.provinceName,
      country: dto.country ?? existing.country,
      wardCode: dto.wardCode,
    });
    nextWardCode = resolved.wardCode;
    effectiveWardName = resolved.ward || effectiveWardName;
    effectiveProvinceName = resolved.province || effectiveProvinceName;
  }

  const finalAddressLine1 = dto.addressLine1 !== undefined
    ? (dto.addressLine2 ? `${dto.addressLine2.trim()}, ${dto.addressLine1.trim()}` : dto.addressLine1.trim())
    : undefined;

  let nextLat: number | undefined = undefined;
  let nextLng: number | undefined = undefined;
  if (hasValidCoordinates(dto.latitude, dto.longitude)) {
    nextLat = dto.latitude;
    nextLng = dto.longitude;
  } else if (hasAddressTextMutation) {
    const query = buildGeocodeQuery([
      finalAddressLine1 ?? existing.addressLine1,
      effectiveWardName,
      effectiveProvinceName,
      dto.country ?? existing.country ?? 'Vietnam',
    ]);
    const geocoded = await geocodeFn(query);
    nextLat = geocoded.latitude;
    nextLng = geocoded.longitude;
  }

  return {
    addressLine1: finalAddressLine1,
    country: dto.country !== undefined ? dto.country : undefined,
    latitude: nextLat,
    longitude: nextLng,
    wardCode: nextWardCode,
  };
}
