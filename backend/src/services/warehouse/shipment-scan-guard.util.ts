import { ShipmentStatus } from '@prisma/client';

export type ShipmentScanGuardErrorCode =
  | 'SHIPMENT_ALREADY_FINISHED'
  | 'WRONG_FACILITY_NOT_IN_ROUTE'
  | 'WRONG_MODE_USE_DISPATCH'
  | 'WRONG_MODE_USE_INBOUND'
  | 'ALREADY_IN_TRANSIT'
  | 'ALREADY_AT_HUB'
  | 'ALREADY_AT_DESTINATION'
  | 'ALREADY_ARRIVED_AT_HUB';

export interface ShipmentGuardRouteStop {
  facilityId: string | null;
  stopType: string;
  sequence: number;
  status: string;
}

export interface ShipmentScanGuardInput {
  targetStatus: ShipmentStatus;
  shipment: {
    shipmentCode: string;
    status: ShipmentStatus;
    originFacilityId: string | null;
    destinationFacilityId: string | null;
    originFacilityName?: string | null;
    destinationFacilityName?: string | null;
  };
  routeStops: ShipmentGuardRouteStop[];
  actorFacility: {
    id: string;
    facilityName?: string | null;
  } | null;
}

export type ShipmentScanGuardResult =
  | { allowed: true }
  | {
      allowed: false;
      errorCode: ShipmentScanGuardErrorCode;
      message: string;
      details?: string;
    };

/**
 * Validates warehouse Xuất kho (IN_TRANSIT) / Nhập kho (AT_HUB) scans against:
 * 1) Route facility membership (must belong to origin, destination, or an active route stop)
 * 2) Shipment lifecycle direction & intermediate multi-hub PICKUP stops
 */
export function evaluateShipmentScanGuard(input: ShipmentScanGuardInput): ShipmentScanGuardResult {
  const { targetStatus, shipment, routeStops, actorFacility } = input;
  if (targetStatus !== ShipmentStatus.IN_TRANSIT && targetStatus !== ShipmentStatus.AT_HUB) {
    return { allowed: true };
  }

  const code = shipment.shipmentCode;
  const originName = shipment.originFacilityName || 'Kho gửi';
  const destName = shipment.destinationFacilityName || 'Bưu cục đích';

  if (shipment.status === ShipmentStatus.DELIVERED || shipment.status === ShipmentStatus.CANCELLED) {
    return {
      allowed: false,
      errorCode: 'SHIPMENT_ALREADY_FINISHED',
      message: `Chuyến xe ${code} đã ${shipment.status === ShipmentStatus.CANCELLED ? 'bị hủy' : 'hoàn tất'}, không thể thao tác tiếp.`,
    };
  }

  const isOrigin = Boolean(actorFacility && shipment.originFacilityId === actorFacility.id);
  const isDestination = Boolean(actorFacility && shipment.destinationFacilityId === actorFacility.id);
  const matchingStops = actorFacility
    ? routeStops.filter((s) => s.facilityId === actorFacility.id)
    : [];
  const hasPendingIntermediatePickup = actorFacility
    ? matchingStops.some(
        (s) => s.stopType === 'PICKUP' && s.status !== 'DEPARTED' && !isOrigin && !isDestination
      )
    : routeStops.some((s) => s.stopType === 'PICKUP' && s.sequence >= 2 && s.status !== 'DEPARTED');

  if (actorFacility) {
    const isOnRoute = isOrigin || isDestination || matchingStops.length > 0;
    if (!isOnRoute) {
      const actorName = actorFacility.facilityName || 'kho hiện tại';
      return {
        allowed: false,
        errorCode: 'WRONG_FACILITY_NOT_IN_ROUTE',
        message: `Chuyến xe ${code} chạy tuyến ${originName} → ${destName}, không đi qua ${actorName}.`,
        details: 'Chỉ các bưu cục thuộc lộ trình chuyến xe (kho gửi, trạm ghé trung chuyển hoặc kho đích) mới được quét xuất/nhập chuyến này.',
      };
    }
  }

  if (targetStatus === ShipmentStatus.AT_HUB) {
    if (shipment.status === ShipmentStatus.CREATED || shipment.status === ShipmentStatus.ASSIGNED) {
      return {
        allowed: false,
        errorCode: 'WRONG_MODE_USE_DISPATCH',
        message: `Chuyến xe ${code} đang chờ xuất kho tại ${originName} (chưa rời bến). Vui lòng chuyển sang tab Xuất kho.`,
      };
    }

    if (
      actorFacility &&
      !isOrigin &&
      !isDestination &&
      shipment.status === ShipmentStatus.AT_HUB &&
      matchingStops.some((s) => s.status === 'ARRIVED')
    ) {
      return {
        allowed: false,
        errorCode: 'WRONG_MODE_USE_DISPATCH',
        message: `Chuyến xe ${code} đã nhập bến tại ${actorFacility.facilityName || 'kho hiện tại'}. Vui lòng chuyển sang tab Xuất kho để xuất bến đi tiếp.`,
      };
    }

    if (actorFacility && isDestination && shipment.status === ShipmentStatus.AT_HUB) {
      const hasPendingPriorIntermediate = routeStops.some(
        (s) =>
          s.facilityId !== actorFacility.id &&
          s.stopType === 'PICKUP' &&
          s.sequence >= 2 &&
          s.status !== 'DEPARTED'
      );
      if (hasPendingPriorIntermediate) {
        return {
          allowed: false,
          errorCode: 'ALREADY_AT_HUB',
          message: `Chuyến xe ${code} hiện đang dừng ở trạm trung chuyển trên lộ trình, chưa xuất bến về ${actorFacility.facilityName || destName}.`,
        };
      }
      return {
        allowed: false,
        errorCode: 'ALREADY_AT_DESTINATION',
        message: `Chuyến xe ${code} đã được nhập vào bưu cục đích trước đó rồi.`,
      };
    }

    if (
      actorFacility &&
      isOrigin &&
      !isDestination &&
      shipment.status === ShipmentStatus.AT_HUB &&
      !hasPendingIntermediatePickup
    ) {
      return {
        allowed: false,
        errorCode: 'ALREADY_AT_HUB',
        message: `Chuyến xe ${code} hiện đang ở trạng thái tại kho.`,
      };
    }

    return { allowed: true };
  }

  // targetStatus === ShipmentStatus.IN_TRANSIT (Tab Xuất kho)
  if (actorFacility && isDestination && !isOrigin) {
    return {
      allowed: false,
      errorCode: 'WRONG_MODE_USE_INBOUND',
      message: `Chuyến xe ${code} có đích đến là ${actorFacility.facilityName || destName}. Vui lòng chuyển sang tab Nhập kho để nhận hàng.`,
    };
  }

  if (shipment.status === ShipmentStatus.AT_HUB && !hasPendingIntermediatePickup) {
    return {
      allowed: false,
      errorCode: 'ALREADY_ARRIVED_AT_HUB',
      message: `Chuyến xe ${code} đã nhập kho đích trước đó, không thể xuất kho lại.`,
    };
  }

  if (shipment.status === ShipmentStatus.IN_TRANSIT && !hasPendingIntermediatePickup) {
    return {
      allowed: false,
      errorCode: 'ALREADY_IN_TRANSIT',
      message: `Chuyến xe ${code} đã xuất bến và đang trung chuyển trên đường rồi.`,
    };
  }

  return { allowed: true };
}
