export interface RouteStopOrderItem {
  stopId: string;
  sequence: number;
  orderCode: string;
  stopType: string;
  stopTypeLabel: string;
  customerName?: string;
  status: string;
  isCompleted: boolean;
  addressSnapshot?: string | null;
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
  isActive: boolean;
  clusterStatus: 'COMPLETED' | 'PARTIAL' | 'PENDING';
}

export interface RouteLegNode {
  kind: 'DRIVER' | 'DEPOT' | 'STOP' | 'RETURN';
  label: string;
  sublabel?: string;
  pointIndex?: number;
  orderCount?: number;
  isCompleted?: boolean;
  isActive?: boolean;
  coords?: [number, number] | null;
}

export interface RoutePathPlan {
  depotCoords: [number, number] | null;
  depotName: string;
  depotCode: string;
  depotAddressLine: string;
  endDepotCoords: [number, number] | null;
  endDepotName: string | null;
  endDepotCode: string | null;
  endDepotAddressLine: string | null;
  isPurePickup: boolean;
  isDirectExpress: boolean;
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
  if (raw === 'COMPLETED' || raw === 'DEPARTED' || raw === 'FAILED' || raw === 'SKIPPED') {
    return true;
  }
  const orderStatus = String(
    stop?.order?.status ||
      stop?.shipment?.shipmentPackages?.[0]?.package?.order?.status ||
      ''
  ).toUpperCase();
  if (stop?.stopType === 'PICKUP') {
    return [
      'PICKED_UP',
      'PICK_FAILED',
      'ARRIVED_ORIGIN_FACILITY',
      'AT_HUB',
      'READY_FOR_DISPATCH',
      'IN_TRANSIT',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
      'COMPLETED',
      'CANCELLED',
    ].includes(orderStatus);
  }
  return ['DELIVERED', 'DELIVERY_FAILED', 'RETURNING', 'RETURNED', 'COMPLETED', 'CANCELLED'].includes(orderStatus);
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
export function groupRouteStopsByLocation(
  stops: any[] = [],
  options: { highlightActive?: boolean } = {}
): StopLocationGroup[] {
  const sorted = [...stops].sort(
    (a, b) => Number(a?.sequence ?? 0) - Number(b?.sequence ?? 0)
  );
  const groups: StopLocationGroup[] = [];

  for (const stop of sorted) {
    const lat = Number(stop?.latitude ?? stop?.facility?.address?.latitude);
    const lng = Number(stop?.longitude ?? stop?.facility?.address?.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat === 0 || lng === 0) continue;

    const item: RouteStopOrderItem = {
      stopId: String(stop?.id || `${stop?.sequence}-${lat}-${lng}`),
      sequence: Number(stop?.sequence ?? 0),
      orderCode: getStopOrderCode(stop),
      stopType: String(stop?.stopType || 'DELIVERY'),
      stopTypeLabel: getStopTypeLabel(stop),
      customerName: getStopCustomerName(stop),
      status: String(stop?.status || 'PENDING'),
      isCompleted: isRouteStopCompleted(stop),
      addressSnapshot: stop?.addressSnapshot ?? null,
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
        isActive: false,
        clusterStatus: item.isCompleted ? 'COMPLETED' : 'PENDING',
      });
    }
  }

  if (options.highlightActive !== false) {
    const activeGroup = groups.find((g) => g.clusterStatus !== 'COMPLETED');
    if (activeGroup) {
      activeGroup.isActive = true;
    }
  }

  return groups;
}

export function resolveFacilityAddressObj(facility: any): any | null {
  return (
    facility?.address ||
    facility?.facilityAddresses?.find((fa: any) => fa?.isPrimary)?.address ||
    facility?.facilityAddresses?.[0]?.address ||
    null
  );
}

export function resolveFacilityAddressCoords(facility: any): [number, number] | null {
  const addr = resolveFacilityAddressObj(facility);
  if (!addr) return null;
  const lat = Number(addr?.latitude);
  const lng = Number(addr?.longitude);
  if (Number.isFinite(lat) && Number.isFinite(lng) && lat !== 0 && lng !== 0) {
    return [lng, lat];
  }
  return null;
}

export function resolveFacilityAddressLine(facility: any): string {
  const addr = resolveFacilityAddressObj(facility);
  return String(addr?.addressLine1 || '').trim();
}

function resolveManagingFacility(
  route: any,
  rawStops: any[],
  isPurePickup: boolean
): any | null {
  const candidates: any[] = [];
  if (isPurePickup) {
    for (const s of rawStops) {
      const orderFac =
        s?.order?.originFacility ||
        s?.shipment?.shipmentPackages?.[0]?.package?.order?.originFacility;
      if (orderFac) candidates.push(orderFac);
    }
    if (route?.endFacility) candidates.push(route.endFacility);
    if (route?.startFacility) candidates.push(route.startFacility);
  } else {
    if (route?.startFacility) candidates.push(route.startFacility);
    for (const s of rawStops) {
      const orderFac =
        s?.order?.destinationFacility ||
        s?.shipment?.shipmentPackages?.[0]?.package?.order?.destinationFacility;
      if (orderFac) candidates.push(orderFac);
    }
    if (route?.endFacility) candidates.push(route.endFacility);
  }

  const withCoords = candidates.find((fac) => resolveFacilityAddressCoords(fac) !== null);
  return withCoords || candidates[0] || null;
}

export function isDirectExpressWebRoute(rawStops: any[] = []): boolean {
  const pickupOrderIds = new Set<string>();
  for (const s of rawStops) {
    if (s?.stopType === 'PICKUP' && !s?.facilityId) {
      const oid =
        s?.orderId ||
        s?.order?.id ||
        s?.shipment?.shipmentPackages?.[0]?.package?.order?.id;
      if (oid) pickupOrderIds.add(String(oid));
    }
  }
  if (pickupOrderIds.size === 0) return false;
  for (const s of rawStops) {
    if (s?.stopType === 'DELIVERY' && !s?.facilityId) {
      const oid =
        s?.orderId ||
        s?.order?.id ||
        s?.shipment?.shipmentPackages?.[0]?.package?.order?.id;
      if (oid && pickupOrderIds.has(String(oid))) return true;
    }
  }
  return false;
}

export function buildRoutePathPlan(
  route: any,
  groupedStops: StopLocationGroup[]
): RoutePathPlan {
  const rawStops = Array.isArray(route?.stops) ? route.stops : [];
  const isDirectExpress = isDirectExpressWebRoute(rawStops);
  const isPurePickup =
    !isDirectExpress &&
    rawStops.length > 0 &&
    rawStops.every((s: any) => s?.stopType === 'PICKUP');
  const hasFailedDeliveryReturn =
    !isPurePickup &&
    rawStops.some((s: any) => {
      if (s?.stopType !== 'DELIVERY' || Boolean(s?.facilityId)) return false;
      const stStatus = String(s?.status || '').toUpperCase();
      const ordStatus = String(s?.order?.status || '').toUpperCase();
      if (isDirectExpress) {
        const oid = String(
          s?.orderId || s?.order?.id || s?.shipment?.shipmentPackages?.[0]?.package?.order?.id || ''
        );
        const hasReturnToSenderStop =
          oid &&
          rawStops.some(
            (rs: any) =>
              String(rs?.orderId || rs?.order?.id || '') === oid &&
              String(rs?.addressSnapshot || '').trim().startsWith('[HOÀN TRẢ NGƯỜI GỬI]')
          );
        if (hasReturnToSenderStop) {
          return stStatus === 'SKIPPED' && ordStatus !== 'CANCELLED';
        }
      }
      return stStatus === 'FAILED' || ordStatus === 'DELIVERY_FAILED';
    });

  const primaryFacility = resolveManagingFacility(route, rawStops, isPurePickup);
  const depotCoords = resolveFacilityAddressCoords(primaryFacility);
  const depotName = String(
    primaryFacility?.facilityName || (isPurePickup ? 'Bưu cục quản lý' : 'Bưu cục xuất phát')
  );
  const depotCode = String(primaryFacility?.facilityCode || '');
  const depotAddressLine = resolveFacilityAddressLine(primaryFacility);

  const endFacility = route?.endFacility;
  const endCoords = resolveFacilityAddressCoords(endFacility);
  const hasDistinctEndFacility = Boolean(
    !isDirectExpress &&
      endFacility &&
      endCoords &&
      primaryFacility?.id &&
      endFacility.id &&
      endFacility.id !== primaryFacility.id
  );

  const stopWaypoints = groupedStops.map(
    (g) => [g.longitude, g.latitude] as [number, number]
  );

  const driverAnchor: [number, number] | null =
    Array.isArray(route?.driverStartAnchorCoords) &&
    route.driverStartAnchorCoords.length >= 2 &&
    Number.isFinite(route.driverStartAnchorCoords[0]) &&
    Number.isFinite(route.driverStartAnchorCoords[1])
      ? [route.driverStartAnchorCoords[0], route.driverStartAnchorCoords[1]]
      : null;

  let endDepotCoords: [number, number] | null = null;
  let endDepotName: string | null = null;
  let endDepotCode: string | null = null;
  let endDepotAddressLine: string | null = null;

  let outboundWaypoints: [number, number][] = [];
  let returnWaypoints: [number, number][] = [];

  if (isPurePickup) {
    // Tuyến LẤY HÀNG: Vị trí hiện tại tài xế -> Điểm lấy 1 -> 2 -> 3 -> Kho đích (bưu cục quản lý)
    outboundWaypoints = dedupeConsecutiveCoords([
      ...(driverAnchor ? [driverAnchor] : []),
      ...stopWaypoints,
    ]);
    if (depotCoords && stopWaypoints.length > 0) {
      endDepotCoords = depotCoords;
      endDepotName = depotName;
      endDepotCode = depotCode || null;
      endDepotAddressLine = depotAddressLine || null;
      const lastStop = stopWaypoints[stopWaypoints.length - 1];
      if (!isSameCoordinate(lastStop, depotCoords)) {
        returnWaypoints = [lastStop, depotCoords];
      }
    }
  } else if (isDirectExpress) {
    // Tuyến HỎA TỐC TRỰC TIẾP: Tài xế -> Điểm lấy (#1) -> Điểm giao (#2), không vòng về kho trừ khi có kiện giao thất bại hoàn kho
    outboundWaypoints = dedupeConsecutiveCoords([
      ...(driverAnchor ? [driverAnchor] : []),
      ...stopWaypoints,
    ]);
    if (hasFailedDeliveryReturn && depotCoords && stopWaypoints.length > 0) {
      endDepotCoords = depotCoords;
      endDepotName = `Hoàn hàng về ${depotName}`;
      endDepotCode = depotCode || null;
      endDepotAddressLine = depotAddressLine || null;
      const lastStop = stopWaypoints[stopWaypoints.length - 1];
      if (!isSameCoordinate(lastStop, depotCoords)) {
        returnWaypoints = [lastStop, depotCoords];
      }
    }
  } else {
    // Tuyến GIAO HÀNG / TRUNG CHUYỂN: Kho -> Điểm giao 1 -> 2 -> 3
    outboundWaypoints = dedupeConsecutiveCoords([
      ...(depotCoords ? [depotCoords] : []),
      ...stopWaypoints,
    ]);
    if (hasDistinctEndFacility && endCoords && stopWaypoints.length > 0) {
      endDepotCoords = endCoords;
      endDepotName = String(endFacility.facilityName || 'Bưu cục đích');
      endDepotCode = String(endFacility.facilityCode || '') || null;
      endDepotAddressLine = resolveFacilityAddressLine(endFacility) || null;
      const lastStop = stopWaypoints[stopWaypoints.length - 1];
      if (!isSameCoordinate(lastStop, endCoords)) {
        returnWaypoints = [lastStop, endCoords];
      }
    } else if (hasFailedDeliveryReturn && depotCoords && stopWaypoints.length > 0) {
      endDepotCoords = depotCoords;
      endDepotName = `Hoàn hàng về ${depotName}`;
      endDepotCode = depotCode || null;
      endDepotAddressLine = depotAddressLine || null;
      const lastStop = stopWaypoints[stopWaypoints.length - 1];
      if (!isSameCoordinate(lastStop, depotCoords)) {
        returnWaypoints = [lastStop, depotCoords];
      }
    }
  }

  const allStopsCompleted =
    groupedStops.length > 0 &&
    groupedStops.every((g) => g.clusterStatus === 'COMPLETED');

  const legNodes: RouteLegNode[] = isPurePickup
    ? [
        {
          kind: 'DRIVER',
          label: 'Vị trí tài xế',
          sublabel: driverAnchor ? 'Xuất phát đi lấy hàng' : 'Điểm xuất phát',
          coords: driverAnchor || stopWaypoints[0] || null,
          isCompleted: groupedStops.some((g) => g.completedCount > 0),
          isActive: false,
        },
        ...groupedStops.map((g) => ({
          kind: 'STOP' as const,
          pointIndex: g.pointIndex,
          orderCount: g.stops.length,
          isCompleted: g.clusterStatus === 'COMPLETED',
          isActive: g.isActive,
          label:
            g.stops.length > 1
              ? `Lấy #${g.pointIndex} (${g.stops.length} đơn)`
              : `Lấy #${g.pointIndex}`,
          sublabel: g.shortAddress,
          coords: [g.longitude, g.latitude] as [number, number],
        })),
        {
          kind: 'RETURN',
          label: `Kho đích: ${depotCode ? `${depotCode} · ` : ''}${depotName}`,
          sublabel: depotAddressLine || 'Bàn giao hàng về bưu cục quản lý',
          coords: depotCoords,
          isCompleted: String(route?.status || '').toUpperCase() === 'COMPLETED',
          isActive: allStopsCompleted && String(route?.status || '').toUpperCase() !== 'COMPLETED',
        },
      ]
    : isDirectExpress
      ? [
          {
            kind: 'DRIVER',
            label: 'Tài xế Hỏa tốc',
            sublabel: driverAnchor ? 'Di chuyển tới điểm lấy' : 'Xuất phát trực tiếp',
            coords: driverAnchor || stopWaypoints[0] || null,
            isCompleted: groupedStops.some((g) => g.completedCount > 0),
            isActive: false,
          },
          ...groupedStops.map((g) => {
            const hasPickupStop = g.stops.some((s) => s.stopType === 'PICKUP');
            const hasDeliveryStop = g.stops.some((s) => s.stopType === 'DELIVERY');
            const hasReturnToSender = g.stops.some((s) =>
              String(s?.addressSnapshot || '').trim().startsWith('[HOÀN TRẢ NGƯỜI GỬI]')
            );
            const hasDriverHandoff = g.stops.some((s) =>
              String(s?.addressSnapshot || '').trim().startsWith('[NHẬN BÀN GIAO TÀI XẾ]')
            );
            const prefix =
              hasDriverHandoff && !hasReturnToSender
                ? 'Nhận bàn giao'
                : hasReturnToSender && !hasPickupStop
                  ? 'Hoàn'
                  : hasPickupStop && !hasDeliveryStop
                    ? 'Lấy'
                    : !hasPickupStop && hasDeliveryStop
                      ? 'Giao'
                      : 'Điểm';
            return {
              kind: 'STOP' as const,
              pointIndex: g.pointIndex,
              orderCount: g.stops.length,
              isCompleted: g.clusterStatus === 'COMPLETED',
              isActive: g.isActive,
              label:
                g.stops.length > 1
                  ? `${prefix} #${g.pointIndex} (${g.stops.length} đơn)`
                  : `${prefix} #${g.pointIndex}`,
              sublabel: g.shortAddress,
              coords: [g.longitude, g.latitude] as [number, number],
            };
          }),
          ...(endDepotName
            ? [
                {
                  kind: 'RETURN' as const,
                  label: endDepotName,
                  sublabel: endDepotAddressLine || undefined,
                  coords: endDepotCoords,
                  isCompleted: String(route?.status || '').toUpperCase() === 'COMPLETED',
                  isActive: allStopsCompleted && String(route?.status || '').toUpperCase() !== 'COMPLETED',
                },
              ]
            : []),
        ]
      : [
        {
          kind: 'DEPOT',
          label: depotCode ? `Kho ${depotCode}` : depotName,
          sublabel: depotName,
          coords: depotCoords,
          isCompleted: groupedStops.some((g) => g.completedCount > 0) || String(route?.status || '').toUpperCase() === 'IN_PROGRESS',
          isActive: false,
        },
        ...groupedStops.map((g) => ({
          kind: 'STOP' as const,
          pointIndex: g.pointIndex,
          orderCount: g.stops.length,
          isCompleted: g.clusterStatus === 'COMPLETED',
          isActive: g.isActive,
          label:
            g.stops.length > 1
              ? `Giao #${g.pointIndex} (${g.stops.length} đơn)`
              : `Giao #${g.pointIndex}`,
          sublabel: g.shortAddress,
          coords: [g.longitude, g.latitude] as [number, number],
        })),
        ...(endDepotName
          ? [
              {
                kind: 'RETURN' as const,
                label: endDepotName,
                sublabel: endDepotAddressLine || undefined,
                coords: endDepotCoords,
                isCompleted: String(route?.status || '').toUpperCase() === 'COMPLETED',
                isActive: allStopsCompleted && String(route?.status || '').toUpperCase() !== 'COMPLETED',
              },
            ]
          : []),
      ];

  return {
    depotCoords: isDirectExpress ? null : depotCoords,
    depotName,
    depotCode,
    depotAddressLine,
    endDepotCoords,
    endDepotName,
    endDepotCode,
    endDepotAddressLine,
    isPurePickup,
    isDirectExpress,
    outboundWaypoints,
    returnWaypoints,
    legNodes,
  };
}
