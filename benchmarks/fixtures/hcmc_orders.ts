import type { Order } from '../../backend/node_modules/@prisma/client';

export interface BenchOrder extends Order {
  package: {
    weightKg: number;
    weight: number;
    widthCm: number;
    heightCm: number;
    lengthCm: number;
    volumeM3: number;
    volume: number;
  };
}

export const BENCH_HUB_LOCATION = {
  lat: 10.8412,
  lng: 106.7942,
  name: 'Bưu cục Tăng Nhơn Phú (TP. Thủ Đức)',
};

// Seeded PRNG (Mulberry32) de moi lan benchmark dung chung bo toa do TP.HCM on dinh
export function createPrng(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const HCMC_ZONES = [
  { name: 'TP. Thu Duc - Tang Nhon Phu', lat: 10.844, lng: 106.789, spread: 0.022 },
  { name: 'TP. Thu Duc - Linh Trung', lat: 10.869, lng: 106.774, spread: 0.020 },
  { name: 'TP. Thu Duc - Thao Dien', lat: 10.804, lng: 106.733, spread: 0.018 },
  { name: 'Binh Thanh', lat: 10.807, lng: 106.706, spread: 0.018 },
  { name: 'Quan 1', lat: 10.776, lng: 106.698, spread: 0.016 },
  { name: 'Quan 3', lat: 10.784, lng: 106.684, spread: 0.015 },
  { name: 'Go Vap', lat: 10.838, lng: 106.665, spread: 0.020 },
  { name: 'Quan 7', lat: 10.737, lng: 106.721, spread: 0.022 },
  { name: 'Tan Binh', lat: 10.801, lng: 106.652, spread: 0.018 },
];

export function generateSyntheticHcmcOrders(
  count: number,
  seed: number = 20261211,
  baseStartTime: Date = new Date('2026-12-11T01:00:00.000Z')
): BenchOrder[] {
  const rand = createPrng(seed + count);
  const orders: BenchOrder[] = [];

  for (let i = 0; i < count; i++) {
    const zone = HCMC_ZONES[i % HCMC_ZONES.length];
    const lat = Number((zone.lat + (rand() - 0.5) * 2 * zone.spread).toFixed(6));
    const lng = Number((zone.lng + (rand() - 0.5) * 2 * zone.spread).toFixed(6));
    const weightKg = Number((0.5 + rand() * 3.5).toFixed(2));
    const lengthCm = Math.round(15 + rand() * 20);
    const widthCm = Math.round(12 + rand() * 15);
    const heightCm = Math.round(10 + rand() * 15);
    const volumeM3 = Number(((lengthCm * widthCm * heightCm) / 1_000_000).toFixed(5));
    const deadlineMinutes = 60 + Math.floor(rand() * 240);
    const estDate = new Date(baseStartTime.getTime() + deadlineMinutes * 60_000);

    orders.push({
      id: `bench-order-${count}-${String(i + 1).padStart(4, '0')}`,
      customerId: 'bench-customer',
      orderCode: `ORD-BENCH-${String(i + 1).padStart(4, '0')}`,
      status: 'AT_HUB',
      serviceId: 'bench-service-standard',
      scheduledPickupAt: null,
      pickupAddressId: null,
      pickupAddressText: BENCH_HUB_LOCATION.name,
      pickupLatitude: BENCH_HUB_LOCATION.lat,
      pickupLongitude: BENCH_HUB_LOCATION.lng,
      deliveryAddressId: null,
      receiverName: `Khach hang #${i + 1}`,
      receiverPhone: `090${String(1000000 + i).slice(-7)}`,
      deliveryAddressText: `So ${10 + i}, ${zone.name}, TP.HCM`,
      deliveryLatitude: lat,
      deliveryLongitude: lng,
      estimatedShippingFee: 25000 as any,
      estimatedInsuranceFee: 0 as any,
      estimatedCodAmount: 150000 as any,
      estimatedDistance: null,
      estimatedDuration: null,
      estimatedDeliveryDate: estDate,
      pickupType: 'PICKUP',
      originFacilityId: 'bench-hub-01',
      destinationFacilityId: 'bench-hub-01',
      deliveryFailedCount: 0,
      createdBy: null,
      updatedBy: null,
      createdAt: baseStartTime,
      updatedAt: baseStartTime,
      package: {
        weightKg,
        weight: weightKg,
        widthCm,
        heightCm,
        lengthCm,
        volumeM3,
        volume: volumeM3,
      },
    });
  }

  return orders;
}

export function computeRouteDistanceMeters(
  orderedList: BenchOrder[],
  indexMap: Map<string, number>,
  distanceMatrix: number[][],
  includeStartFromHub: boolean = true,
  returnToHub: boolean = false
): number {
  if (orderedList.length === 0) return 0;
  let total = 0;
  let prev = includeStartFromHub ? 0 : indexMap.get(orderedList[0].id)!;
  const startIdx = includeStartFromHub ? 0 : 1;

  for (let i = startIdx; i < orderedList.length; i++) {
    const curr = indexMap.get(orderedList[i].id)!;
    total += distanceMatrix[prev][curr];
    prev = curr;
  }

  if (returnToHub) {
    total += distanceMatrix[prev][0];
  }

  return total;
}
