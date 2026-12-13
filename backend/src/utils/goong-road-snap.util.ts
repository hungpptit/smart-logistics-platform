import { getGoongApiKeys } from './goong-key-pool.util';

export interface LatLngPoint {
  lat: number;
  lng: number;
}

export interface RoadSnapResult {
  rawLat: number;
  rawLng: number;
  snappedLat: number;
  snappedLng: number;
  snappedDistanceMeters: number;
  roadBearing: number | null;
  roadSnapped: boolean;
  farFromRoadWarning: boolean;
  warningMessage: string | null;
  roadName: string | null;
  formattedAddress: string | null;
  district: string | null;
  city: string | null;
}

export interface GoongPlaceSearchItem {
  placeId: string;
  description: string;
  mainText: string;
  secondaryText: string;
  latitude?: number;
  longitude?: number;
}

const EARTH_RADIUS_METERS = 6371000;

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

function toDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

export function haversineDistanceMeters(a: LatLngPoint, b: LatLngPoint): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h =
    sinLat * sinLat +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLng * sinLng;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function computeBearingDegrees(from: LatLngPoint, to: LatLngPoint): number {
  const lat1 = toRad(from.lat);
  const lat2 = toRad(to.lat);
  const dLng = toRad(to.lng - from.lng);
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return ((toDeg(Math.atan2(y, x)) % 360) + 360) % 360;
}

/**
 * Giải mã chuỗi polyline chuẩn Google/Goong thành danh sách tọa độ {lat, lng}.
 */
export function decodeGoongPolyline(encoded: string): LatLngPoint[] {
  if (!encoded) return [];
  const points: LatLngPoint[] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;

  while (index < encoded.length) {
    let shift = 0;
    let result = 0;
    let b: number;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20 && index < encoded.length);
    const dLat = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
    lat += dLat;

    shift = 0;
    result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20 && index < encoded.length);
    const dLng = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
    lng += dLng;

    points.push({ lat: lat / 1e5, lng: lng / 1e5 });
  }
  return points;
}

/**
 * Chiếu vuông góc điểm P lên đoạn thẳng [A, B] trong mặt phẳng tiếp tuyến cục bộ (mét).
 */
export function projectPointOntoRoadPolyline(
  point: LatLngPoint,
  polyline: LatLngPoint[]
): { closest: LatLngPoint; distanceMeters: number; bearing: number | null } | null {
  if (polyline.length === 0) return null;
  if (polyline.length === 1) {
    return {
      closest: polyline[0],
      distanceMeters: haversineDistanceMeters(point, polyline[0]),
      bearing: null,
    };
  }

  const cosLat = Math.cos(toRad(point.lat));
  const metersPerLat = 111320;
  const metersPerLng = 111320 * Math.max(0.1, cosLat);

  let bestClosest: LatLngPoint = polyline[0];
  let bestDistSq = Number.POSITIVE_INFINITY;
  let bestBearing: number | null = null;

  for (let i = 0; i < polyline.length - 1; i++) {
    const a = polyline[i];
    const b = polyline[i + 1];

    const ax = (a.lng - point.lng) * metersPerLng;
    const ay = (a.lat - point.lat) * metersPerLat;
    const bx = (b.lng - point.lng) * metersPerLng;
    const by = (b.lat - point.lat) * metersPerLat;

    const abx = bx - ax;
    const aby = by - ay;
    const lenSq = abx * abx + aby * aby;

    let t = 0;
    if (lenSq > 1e-6) {
      t = Math.max(0, Math.min(1, -(ax * abx + ay * aby) / lenSq));
    }

    const px = ax + abx * t;
    const py = ay + aby * t;
    const distSq = px * px + py * py;

    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestClosest = {
        lat: Number((a.lat + (b.lat - a.lat) * t).toFixed(6)),
        lng: Number((a.lng + (b.lng - a.lng) * t).toFixed(6)),
      };
      if (lenSq > 0.25) {
        bestBearing = Number(computeBearingDegrees(a, b).toFixed(1));
      }
    }
  }

  return {
    closest: bestClosest,
    distanceMeters: Number(Math.sqrt(bestDistSq).toFixed(1)),
    bearing: bestBearing,
  };
}

async function fetchGoongDirectionPolylines(
  origin: LatLngPoint,
  destination: LatLngPoint,
  apiKey: string,
  timeoutMs: number
): Promise<LatLngPoint[][]> {
  const url =
    `https://rsapi.goong.io/Direction?origin=${origin.lat},${origin.lng}` +
    `&destination=${destination.lat},${destination.lng}&vehicle=car&api_key=${apiKey}`;

  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) return [];

  const data = (await res.json()) as any;
  const routes = Array.isArray(data?.routes) ? data.routes : [];
  if (routes.length === 0) return [];

  const polylines: LatLngPoint[][] = [];
  for (const route of routes) {
    const encoded = route?.overview_polyline?.points;
    if (typeof encoded === 'string' && encoded.length > 0) {
      const pts = decodeGoongPolyline(encoded);
      if (pts.length > 0) polylines.push(pts);
    }
    const legs = Array.isArray(route?.legs) ? route.legs : [];
    for (const leg of legs) {
      const steps = Array.isArray(leg?.steps) ? leg.steps : [];
      for (const step of steps) {
        const sEnc = step?.polyline?.points;
        if (typeof sEnc === 'string' && sEnc.length > 0) {
          const pts = decodeGoongPolyline(sEnc);
          if (pts.length > 0) polylines.push(pts);
        }
      }
    }
  }
  return polylines;
}

async function fetchGoongReverseGeocode(
  lat: number,
  lng: number,
  apiKey: string,
  timeoutMs: number
): Promise<{
  formattedAddress: string | null;
  roadName: string | null;
  district: string | null;
  city: string | null;
}> {
  const url = `https://rsapi.goong.io/Geocode?latlng=${lat},${lng}&api_key=${apiKey}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) {
    return { formattedAddress: null, roadName: null, district: null, city: null };
  }

  const data = (await res.json()) as any;
  const first = Array.isArray(data?.results) ? data.results[0] : null;
  if (!first) {
    return { formattedAddress: null, roadName: null, district: null, city: null };
  }

  const formattedAddress =
    typeof first.address === 'string' && first.address.trim()
      ? first.address.trim()
      : typeof first.formatted_address === 'string'
        ? first.formatted_address
        : null;
  const district =
    typeof first.compound?.district === 'string' ? first.compound.district : null;
  const city =
    typeof first.compound?.province === 'string' ? first.compound.province : null;

  let roadName: string | null = null;
  if (formattedAddress) {
    const firstPart = formattedAddress.split(',')[0]?.trim() || '';
    roadName = firstPart.replace(/^\d+[A-Za-z0-9/-]*\s+/, '').trim() || firstPart || null;
  } else if (typeof first.name === 'string' && first.name.trim()) {
    roadName = first.name.trim();
  }

  return { formattedAddress, roadName, district, city };
}

/**
 * Dùng Goong Direction (`vehicle=car`) + Reverse Geocode để kéo tọa độ bất kỳ
 * về đúng mặt đường ô tô gần nhất, tránh đặt camera nhầm vào nhà dân hoặc xuống sông.
 */
export async function snapCoordinateToRoadViaGoong(
  lat: number,
  lng: number,
  options?: { apiKey?: string; timeoutMs?: number; maxSafeDistanceMeters?: number }
): Promise<RoadSnapResult> {
  const apiKey = options?.apiKey ?? getGoongApiKeys()[0];
  const timeoutMs = options?.timeoutMs ?? 4000;
  const maxSafeDistanceMeters = options?.maxSafeDistanceMeters ?? 80;

  if (!apiKey) {
    return {
      rawLat: lat,
      rawLng: lng,
      snappedLat: Number(lat.toFixed(6)),
      snappedLng: Number(lng.toFixed(6)),
      snappedDistanceMeters: 0,
      roadBearing: null,
      roadSnapped: false,
      farFromRoadWarning: false,
      warningMessage: 'Chưa cấu hình GOONG_API_KEY trên máy chủ, giữ nguyên tọa độ gốc.',
      roadName: null,
      formattedAddress: null,
      district: null,
      city: null,
    };
  }

  const probeOffset = 0.0007; // ~75m về hai hướng đối xứng từ đúng tọa độ click/giao lộ
  const originPoint: LatLngPoint = { lat, lng };
  const probes: Array<[LatLngPoint, LatLngPoint]> = [
    [originPoint, { lat: lat + probeOffset, lng: lng + probeOffset }],
    [originPoint, { lat: lat - probeOffset, lng: lng - probeOffset }],
  ];

  try {
    const [probeResultsA, probeResultsB, reverseMeta] = await Promise.all([
      fetchGoongDirectionPolylines(probes[0][0], probes[0][1], apiKey, timeoutMs),
      fetchGoongDirectionPolylines(probes[1][0], probes[1][1], apiKey, timeoutMs),
      fetchGoongReverseGeocode(lat, lng, apiKey, timeoutMs),
    ]);

    const allPolylines = [...probeResultsA, ...probeResultsB];
    if (allPolylines.length === 0) {
      // Fallback thăm dò rộng hơn (~220m) cho nút giao vòng xoay lớn / đại lộ nhiều làn
      const wideOffset = 0.002;
      const [wideA, wideB] = await Promise.all([
        fetchGoongDirectionPolylines(originPoint, { lat: lat + wideOffset, lng: lng - wideOffset }, apiKey, timeoutMs),
        fetchGoongDirectionPolylines(originPoint, { lat: lat - wideOffset, lng: lng + wideOffset }, apiKey, timeoutMs),
      ]);
      allPolylines.push(...wideA, ...wideB);
    }

    let bestSnap: {
      closest: LatLngPoint;
      distanceMeters: number;
      bearing: number | null;
    } | null = null;

    for (const poly of allPolylines) {
      const candidate = projectPointOntoRoadPolyline({ lat, lng }, poly);
      if (candidate && (!bestSnap || candidate.distanceMeters < bestSnap.distanceMeters)) {
        bestSnap = candidate;
      }
    }

    if (!bestSnap) {
      return {
        rawLat: lat,
        rawLng: lng,
        snappedLat: Number(lat.toFixed(6)),
        snappedLng: Number(lng.toFixed(6)),
        snappedDistanceMeters: 0,
        roadBearing: null,
        roadSnapped: false,
        farFromRoadWarning: false,
        warningMessage: 'Goong Direction không tìm thấy tim đường quanh điểm này, giữ tọa độ gốc.',
        roadName: reverseMeta.roadName,
        formattedAddress: reverseMeta.formattedAddress,
        district: reverseMeta.district,
        city: reverseMeta.city,
      };
    }

    const snappedMeta =
      bestSnap.distanceMeters > 12
        ? await fetchGoongReverseGeocode(
            bestSnap.closest.lat,
            bestSnap.closest.lng,
            apiKey,
            timeoutMs
          ).catch(() => reverseMeta)
        : reverseMeta;

    const farWarning = bestSnap.distanceMeters > maxSafeDistanceMeters;

    return {
      rawLat: lat,
      rawLng: lng,
      snappedLat: bestSnap.closest.lat,
      snappedLng: bestSnap.closest.lng,
      snappedDistanceMeters: bestSnap.distanceMeters,
      roadBearing: bestSnap.bearing,
      roadSnapped: true,
      farFromRoadWarning: farWarning,
      warningMessage: farWarning
        ? `Điểm chọn cách mặt đường gần nhất ${bestSnap.distanceMeters}m (có thể rơi vào sông hoặc sâu trong khu nhà ở) — đã kéo về tim đường gần nhất, vui lòng kiểm tra lại.`
        : null,
      roadName: snappedMeta.roadName || reverseMeta.roadName,
      formattedAddress: snappedMeta.formattedAddress || reverseMeta.formattedAddress,
      district: snappedMeta.district || reverseMeta.district,
      city: snappedMeta.city || reverseMeta.city,
    };
  } catch (err: any) {
    return {
      rawLat: lat,
      rawLng: lng,
      snappedLat: Number(lat.toFixed(6)),
      snappedLng: Number(lng.toFixed(6)),
      snappedDistanceMeters: 0,
      roadBearing: null,
      roadSnapped: false,
      farFromRoadWarning: false,
      warningMessage: `Không thể gọi Goong API (${err?.message || 'timeout'}), giữ tọa độ gốc.`,
      roadName: null,
      formattedAddress: null,
      district: null,
      city: null,
    };
  }
}

export async function searchIntersectionPlacesViaGoong(
  input: string,
  options?: { apiKey?: string; timeoutMs?: number; limit?: number }
): Promise<GoongPlaceSearchItem[]> {
  const apiKey = options?.apiKey ?? getGoongApiKeys()[0];
  const timeoutMs = options?.timeoutMs ?? 4000;
  const limit = Math.min(8, Math.max(1, options?.limit ?? 5));
  const trimmed = input.trim();

  if (!apiKey || !trimmed) return [];

  try {
    const autoUrl =
      `https://rsapi.goong.io/Place/Autocomplete?api_key=${apiKey}` +
      `&input=${encodeURIComponent(trimmed)}&location=10.7769,106.7009&radius=45000&limit=${limit}`;
    const res = await fetch(autoUrl, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return [];

    const data = (await res.json()) as any;
    const predictions: any[] = Array.isArray(data?.predictions) ? data.predictions : [];

    const items = await Promise.all(
      predictions.slice(0, limit).map(async (pred): Promise<GoongPlaceSearchItem> => {
        const item: GoongPlaceSearchItem = {
          placeId: String(pred.place_id || ''),
          description: String(pred.description || ''),
          mainText: String(pred.structured_formatting?.main_text || pred.description || ''),
          secondaryText: String(pred.structured_formatting?.secondary_text || ''),
        };
        if (item.placeId) {
          try {
            const detailUrl = `https://rsapi.goong.io/Place/Detail?place_id=${encodeURIComponent(item.placeId)}&api_key=${apiKey}`;
            const dRes = await fetch(detailUrl, { signal: AbortSignal.timeout(timeoutMs) });
            if (dRes.ok) {
              const dJson = (await dRes.json()) as any;
              const loc = dJson?.result?.geometry?.location;
              if (loc && typeof loc.lat === 'number' && typeof loc.lng === 'number') {
                item.latitude = loc.lat;
                item.longitude = loc.lng;
              }
            }
          } catch {
            // Bỏ qua nếu 1 place detail bị timeout
          }
        }
        return item;
      })
    );

    return items;
  } catch {
    return [];
  }
}
