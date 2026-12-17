import fs from 'node:fs';
import path from 'node:path';
import { prisma } from '../../../src/config/prisma';

const COORDS_FILE = path.resolve(__dirname, 'ward_coordinates.json');

interface WardCoordEntry {
  lat: number;
  lng: number;
  source?: 'osm-nominatim';
  formattedAddress?: string;
}

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function isValidInProvince(
  lat: number,
  lng: number,
  hubLat?: number | null,
  hubLng?: number | null
): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (lat < 8.0 || lat > 23.6 || lng < 102.0 || lng > 110.0) return false;
  if (hubLat != null && hubLng != null) {
    // Allow up to 300km from provincial hub (covers island wards like Con Dao and large merged provinces)
    if (haversineKm(lat, lng, hubLat, hubLng) > 300) return false;
  }
  return true;
}

async function fetchNominatim(
  query: string,
  hubLat?: number | null,
  hubLng?: number | null
): Promise<WardCoordEntry | null> {
  const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(
    query
  )}&format=json&limit=2&countrycodes=vn`;
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'SmartLogisticsPlatform/1.0 (ward-seed-geocoder)' },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    const rows = (await res.json()) as any[];
    for (const row of rows || []) {
      const lat = Number(row?.lat);
      const lng = Number(row?.lon);
      if (isValidInProvince(lat, lng, hubLat, hubLng)) {
        return {
          lat: Number(lat.toFixed(6)),
          lng: Number(lng.toFixed(6)),
          source: 'osm-nominatim',
          formattedAddress: row.display_name,
        };
      }
    }
  } catch {
    return null;
  }
  return null;
}

async function main() {
  const args = process.argv.slice(2);
  const syncOnly = args.includes('--sync-only');
  const allFlag = args.includes('--all') || !args.some((a) => a.startsWith('--provinces='));
  const provArg = args.find((a) => a.startsWith('--provinces='));
  const targetProvinces = allFlag
    ? null
    : provArg!
        .split('=')[1]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

  let existingMap: Record<string, WardCoordEntry> = {};
  if (fs.existsSync(COORDS_FILE)) {
    existingMap = JSON.parse(fs.readFileSync(COORDS_FILE, 'utf-8'));
  }

  const provHubs = await prisma.facility.findMany({
    where: { facilityType: { typeCode: 'PROVINCIAL_HUB' } },
    include: { address: { select: { latitude: true, longitude: true } } },
  });
  const hubCoordByProv = new Map(
    provHubs
      .filter((h) => h.provinceCode && h.address?.latitude != null && h.address?.longitude != null)
      .map((h) => [h.provinceCode!, { lat: Number(h.address!.latitude), lng: Number(h.address!.longitude) }])
  );

  const wards = await prisma.ward.findMany({
    where: targetProvinces ? { provinceCode: { in: targetProvinces } } : undefined,
    include: {
      province: {
        select: { code: true, fullName: true, name: true },
      },
    },
    orderBy: [{ provinceCode: 'asc' }, { code: 'asc' }],
  });

  const pending = syncOnly ? [] : wards.filter((w) => !existingMap[w.code]);
  console.log(
    `[OSM Nominatim Geocoder] Total target wards: ${wards.length} | Cached: ${
      wards.filter((w) => Boolean(existingMap[w.code])).length
    } | Remaining: ${pending.length}`
  );

  // Sequential 1 req / 1.1s to strictly respect OSM Nominatim Usage Policy (never throttled)
  let processed = 0;
  let geocodedCount = 0;
  const startedAt = Date.now();

  const saveCache = () => {
    fs.writeFileSync(COORDS_FILE, JSON.stringify(existingMap, null, 2), 'utf-8');
  };
  process.on('SIGINT', () => {
    console.log('\n[Geocoder] Interrupted — saving progress to ward_coordinates.json...');
    saveCache();
    process.exit(0);
  });

  for (const w of pending) {
    const wardName = w.fullName || w.name;
    const provName = w.province?.name || w.province?.fullName || '';
    const hubCoord = w.provinceCode ? hubCoordByProv.get(w.provinceCode) : undefined;
    const query = `${wardName}, ${provName}, Vietnam`;

    let coord = await fetchNominatim(query, hubCoord?.lat, hubCoord?.lng);
    if (!coord && wardName !== w.name) {
      await new Promise((r) => setTimeout(r, 1100));
      coord = await fetchNominatim(`${w.name}, ${provName}, Vietnam`, hubCoord?.lat, hubCoord?.lng);
    }
    if (coord) {
      existingMap[w.code] = coord;
      geocodedCount++;
    }
    processed++;

    const pct = ((processed / pending.length) * 100).toFixed(1);
    const elapsedSec = Math.max(1, (Date.now() - startedAt) / 1000);
    const remainingSec = Math.round(((pending.length - processed) * elapsedSec) / processed);
    const etaMin = Math.floor(remainingSec / 60);
    const etaSec = remainingSec % 60;
    const status = coord ? `OK (${coord.lat}, ${coord.lng})` : 'MISS';
    console.log(
      `[${processed}/${pending.length} | ${pct}% | ETA ${etaMin}m${String(etaSec).padStart(2, '0')}s] ${w.code} ${wardName} (${provName}) -> ${status}`
    );

    if (processed % 10 === 0 || processed === pending.length) {
      saveCache();
      console.log(`  ↳ Saved cache (${Object.keys(existingMap).length} total cached, +${geocodedCount} new this run)`);
    }
    if (processed < pending.length) {
      await new Promise((r) => setTimeout(r, 1100));
    }
  }

  saveCache();

  const tier3Facilities = await prisma.facility.findMany({
    where: {
      facilityType: { typeCode: 'WARD_STATION' },
      ...(targetProvinces ? { provinceCode: { in: targetProvinces } } : {}),
    },
    include: {
      address: true,
      staffMembers: {
        where: { driverTypes: { some: {} } },
        select: { id: true },
      },
    },
  });

  let updatedDb = 0;
  for (const fac of tier3Facilities) {
    const wardCode = fac.address?.wardCode;
    if (!wardCode) continue;
    const coord = existingMap[wardCode];
    if (!coord) continue;

    if (fac.addressId) {
      await prisma.address.update({
        where: { id: fac.addressId },
        data: {
          latitude: coord.lat,
          longitude: coord.lng,
        },
      });
    }
    const driverIds = fac.staffMembers.map((s) => s.id);
    if (driverIds.length > 0) {
      await prisma.driverLocation.updateMany({
        where: { driverId: { in: driverIds } },
        data: {
          latitude: coord.lat,
          longitude: coord.lng,
        },
      });
    }
    updatedDb++;
  }

  console.log(`Updated DB coordinates for ${updatedDb}/${tier3Facilities.length} Tier 3 facilities + driver locations.`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
