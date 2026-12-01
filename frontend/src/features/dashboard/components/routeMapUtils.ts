export interface RouteStopOrderItem {
  stopId: string;
  sequence: number;
  orderCode: string;
  stopType: string;
  stopTypeLabel: string;
  customerName?: string;
  status: string;
  isCompleted: boolean;
}

export interface StopLocationGroup {
  key: string;
  pointIndex: number;
  latitude: number;
  longitude: number;
  address: string;
  shortAddress: string;
  stops: RouteStopOrderItem[];
  completedCount: number;
  clusterStatus: 'COMPLETED' | 'PARTIAL' | 'PENDING';
}

export interface RouteLegNode {
  kind: 'DEPOT' | 'STOP' | 'RETURN';
  label: string;
  sublabel?: string;
  pointIndex?: number;
  orderCount?: number;
  isCompleted?: boolean;
}

export interface RoutePathPlan {
  depotCoords: [number, number];
  depotName: string;
  depotCode: string;
  endDepotCoords: [number, number] | null;
  endDepotName: string | null;
  isPurePickup: boolean;
  outboundWaypoints: [number, number][];
  returnWaypoints: [number, number][];
  legNodes: RouteLegNode[];
}

const SAME_POINT_RADIUS_METERS = 15;

export function distanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const r = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  return 2 * r * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function isSameCoordinate(
  a: [number, number],
  b: [number, number],
  thresholdMeters = SAME_POINT_RADIUS_METERS
): boolean {
  return distanceMeters(a[1], a[0], b[1], b[0]) <= thresholdMeters;
}

export function dedupeConsecutiveCoords(
  coords: [number, number][]
): [number, number][] {
  const result: [number, number][] = [];
  for (const coord of coords) {
    if (
      !Number.isFinite(coord[0]) ||
      !Number.isFinite(coord[1])
    ) {
      continue;
    }
    if (
      result.length === 0 ||
      !isSameCoordinate(result[result.length - 1], coord)
    ) {
      result.push(coord);
    }
  }
  return result;
}

function getStopTypeLabel(stop: any): string {
  if (stop?.facility || stop?.facilityId) return 'Trung chuyển';
  return stop?.stopType === 'PICKUP' ? 'Lấy hàng' : 'Giao hàng';
}

function getStopOrderCode(stop: any): string {
  if (stop?.order?.orderCode) return String(stop.order.orderCode);
  const pkgs = stop?.shipment?.shipmentPackages;
  if (Array.isArray(pkgs) && pkgs.length > 0 && pkgs[0]?.package?.order?.orderCode) {
    return String(pkgs[0].package.order.orderCode);
  }
  if (stop?.shipment?.trackingNumber) return String(stop.shipment.trackingNumber);
  if (stop?.facility?.facilityCode) return String(stop.facility.facilityCode);
  return `Chặng #${stop?.sequence ?? '?'}`;
}

function getStopCustomerName(stop: any): string | undefined {
  const order =
    stop?.order ||
    stop?.shipment?.shipmentPackages?.[0]?.package?.order ||
    null;
  if (stop?.facility?.facilityName) return String(stop.facility.facilityName);
  if (order?.receiverName) return String(order.receiverName);
  return undefined;
}

export function isRouteStopCompleted(stop: any): boolean {
  const raw = String(stop?.status || '').toUpperCase();
  if (raw === 'COMPLETED' || raw === 'DEPARTED') return true;
  const orderStatus = String(
    stop?.order?.status ||
      stop?.shipment?.shipmentPackages?.[0]?.package?.order?.status ||
      ''
  ).toUpperCase();
  if (stop?.stopType === 'PICKUP') {
    return [
      'PICKED_UP',
      'ARRIVED_ORIGIN_FACILITY',
      'AT_HUB',
      'READY_FOR_DISPATCH',
      'IN_TRANSIT',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
      'COMPLETED',
    ].includes(orderStatus);
  }
  return ['DELIVERED', 'COMPLETED'].includes(orderStatus);
}

export function shortenAddress(address?: string | null, maxLen = 34): string {
  const cleaned = String(address || '').trim();
  if (!cleaned) return 'Điểm giao/nhận';
  const firstSegment = cleaned.split(',')[0]?.trim() || cleaned;
  if (firstSegment.length <= maxLen) return firstSegment;
  return `${firstSegment.slice(0, maxLen - 1)}…`;
}

/**
 * Group route stops sharing the same/nearby coordinate into numbered map pins
 * so overlapping stops (e.g. 3 orders at 1 address) show "Điểm 1 • 3 đơn"
 * instead of stacking circle "3" over "1" and "2".
 */
export function groupRouteStopsByLocation(stops: any[] = []): StopLocationGroup[] {
  const sorted = [...stops].sort(
    (a, b) => Number(a?.sequence ?? 0) - Number(b?.sequence ?? 0)
  );
  const groups: StopLocationGroup[] = [];

  for (const stop of sorted) {
    const lat = Number(stop?.latitude ?? stop?.facility?.address?.latitude);
    const lng = Number(stop?.longitude ?? stop?.facility?.address?.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

    const item: RouteStopOrderItem = {
      stopId: String(stop?.id || `${stop?.sequence}-${lat}-${lng}`),
      sequence: Number(stop?.sequence ?? 0),
      orderCode: getStopOrderCode(stop),
      stopType: String(stop?.stopType || 'DELIVERY'),
      stopTypeLabel: getStopTypeLabel(stop),
      customerName: getStopCustomerName(stop),
      status: String(stop?.status || 'PENDING'),
      isCompleted: isRouteStopCompleted(stop),
    };

    const existing = groups.find((g) =>
      isSameCoordinate([g.longitude, g.latitude], [lng, lat])
    );

    if (existing) {
      existing.stops.push(item);
      if (item.isCompleted) existing.completedCount += 1;
      existing.clusterStatus =
        existing.completedCount === existing.stops.length
          ? 'COMPLETED'
          : existing.completedCount > 0
            ? 'PARTIAL'
            : 'PENDING';
    } else {
      const address = String(
        stop?.addressSnapshot ||
          stop?.facility?.facilityName ||
          'Điểm giao/nhận'
      );
      groups.push({
        key: `${lat.toFixed(5)}:${lng.toFixed(5)}:${groups.length + 1}`,
        pointIndex: groups.length + 1,
        latitude: lat,
        longitude: lng,
        address,
        shortAddress: shortenAddress(address),
        stops: [item],
        completedCount: item.isCompleted ? 1 : 0,
        clusterStatus: item.isCompleted ? 'COMPLETED' : 'PENDING',
      });
    }
  }

  return groups;
}

export function resolveFacilityAddressCoords(
  facility: any,
  fallback: [number, number] = [106.7625, 10.8495]
): [number, number] {
  const addr =
    facility?.address ||
    facility?.facilityAddresses?.find((fa: any) => fa?.isPrimary)?.address ||
    facility?.facilityAddresses?.[0]?.address;
  const lat = Number(addr?.latitude);
  const lng = Number(addr?.longitude);
  if (Number.isFinite(lat) && Number.isFinite(lng)) {
    return [lng, lat];
  }
  return fallback;
}

export function buildRoutePathPlan(
  route: any,
  groupedStops: StopLocationGroup[]
): RoutePathPlan {
  const depotCoords = resolveFacilityAddressCoords(route?.startFacility);
  const depotName = String(
    route?.startFacility?.facilityName || 'Bưu cục xuất phát'
  );
  const depotCode = String(route?.startFacility?.facilityCode || 'KHO');

  const rawStops = Array.isArray(route?.stops) ? route.stops : [];
  const isPurePickup =
    rawStops.length > 0 && rawStops.every((s: any) => s?.stopType === 'PICKUP');

  const endFacility = route?.endFacility;
  const hasDistinctEndFacility =
    endFacility &&
    endFacility.id &&
    endFacility.id !== route?.startFacility?.id &&
    endFacility.address;

  let endDepotCoords: [number, number] | null = null;
  let endDepotName: string | null = null;

  if (hasDistinctEndFacility) {
    endDepotCoords = resolveFacilityAddressCoords(endFacility, depotCoords);
    endDepotName = String(endFacility.facilityName || 'Bưu cục đích');
  } else if (isPurePickup && groupedStops.length > 0) {
    endDepotCoords = depotCoords;
    endDepotName = `Về ${depotName}`;
  }

  const outboundWaypoints = dedupeConsecutiveCoords([
    depotCoords,
    ...groupedStops.map((g) => [g.longitude, g.latitude] as [number, number]),
  ]);

  let returnWaypoints: [number, number][] = [];
  if (endDepotCoords && groupedStops.length > 0) {
    const lastStop = groupedStops[groupedStops.length - 1];
    const lastCoords: [number, number] = [lastStop.longitude, lastStop.latitude];
    if (!isSameCoordinate(lastCoords, endDepotCoords)) {
      returnWaypoints = [lastCoords, endDepotCoords];
    }
  }

  const legNodes: RouteLegNode[] = [
    {
      kind: 'DEPOT',
      label: depotCode ? `Kho ${depotCode}` : depotName,
      sublabel: depotName,
    },
    ...groupedStops.map((g) => ({
      kind: 'STOP' as const,
      pointIndex: g.pointIndex,
      orderCount: g.stops.length,
      isCompleted: g.clusterStatus === 'COMPLETED',
      label:
        g.stops.length > 1
          ? `Điểm ${g.pointIndex} (${g.stops.length} đơn)`
          : `Điểm ${g.pointIndex}`,
      sublabel: g.shortAddress,
    })),
  ];

  if (endDepotName) {
    legNodes.push({
      kind: 'RETURN',
      label: endDepotName,
    });
  }

  return {
    depotCoords,
    depotName,
    depotCode,
    endDepotCoords,
    endDepotName,
    isPurePickup,
    outboundWaypoints,
    returnWaypoints,
    legNodes,
  };
}
