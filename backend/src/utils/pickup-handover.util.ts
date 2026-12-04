import { OrderStatus, RouteStopStatus } from '@prisma/client';

/**
 * Shared constants and pure helpers for Last-Mile PICKUP & DELIVERY warehouse handover reconciliation.
 * Explicitly isolated from LINEHAUL (facilityId != null) routes.
 */
export const PICKUP_HANDED_OVER_STATUSES: readonly OrderStatus[] = [
  OrderStatus.ARRIVED_ORIGIN_FACILITY,
  OrderStatus.AT_HUB,
  OrderStatus.READY_FOR_DISPATCH,
  OrderStatus.IN_TRANSIT,
  OrderStatus.OUT_FOR_DELIVERY,
  OrderStatus.DELIVERED,
  OrderStatus.COMPLETED,
];

export const PICKUP_EXEMPT_STATUSES: readonly OrderStatus[] = [
  OrderStatus.PICK_FAILED,
  OrderStatus.CANCELLED,
];

export const UNPICKED_BLOCKED_STATUSES: readonly OrderStatus[] = [
  OrderStatus.PICKUP_ASSIGNED,
  OrderStatus.PICKING,
  OrderStatus.PICK_FAILED,
  OrderStatus.CANCELLED,
];

export const PICKUP_WAITING_INITIAL_STATUSES: readonly OrderStatus[] = [
  OrderStatus.CREATED,
  OrderStatus.READY_FOR_PICKUP,
];

export interface StopOrderSnapshot {
  id: string;
  orderCode: string;
  status: OrderStatus;
}

export interface PickupStopSnapshot {
  id: string;
  stopType: string;
  status?: RouteStopStatus | string | null;
  orderId: string | null;
  facilityId: string | null;
  order?: StopOrderSnapshot | null;
  shipment?: {
    shipmentPackages?: Array<{
      package?: {
        order?: StopOrderSnapshot | null;
      } | null;
    }>;
  } | null;
}

export function resolveStopOrderSnapshot(stop: PickupStopSnapshot): StopOrderSnapshot | null {
  if (stop.order) return stop.order;
  const firstPkgOrder = stop.shipment?.shipmentPackages?.[0]?.package?.order;
  return firstPkgOrder ?? null;
}

export function isLastMilePickupStop(stop: {
  stopType: string;
  orderId?: string | null;
  facilityId?: string | null;
}): boolean {
  return stop.stopType === 'PICKUP' && Boolean(stop.orderId) && !stop.facilityId;
}

export function isLastMileDeliveryStop(stop: {
  stopType: string;
  orderId?: string | null;
  facilityId?: string | null;
  order?: StopOrderSnapshot | null;
  shipment?: PickupStopSnapshot['shipment'];
}): boolean {
  if (stop.stopType !== 'DELIVERY' || Boolean(stop.facilityId)) return false;
  if (stop.orderId) return true;
  return Boolean(stop.order?.id || stop.shipment?.shipmentPackages?.[0]?.package?.order?.id);
}

export function isOrderHandedOverToWarehouse(status?: OrderStatus | string | null): boolean {
  if (!status) return false;
  return (PICKUP_HANDED_OVER_STATUSES as readonly string[]).includes(status);
}

/**
 * Một điểm dừng PICKUP được miễn bàn giao về kho khi:
 * - Bản thân điểm dừng trên chuyến này đã báo thất bại (`stop.status === 'FAILED'`) — bảo vệ
 *   trường hợp đơn sau đó được điều phối gán sang chuyến mới (`PICKUP_ASSIGNED`), HOẶC
 * - Trạng thái đơn hiện tại là `PICK_FAILED` / `CANCELLED`.
 */
export function isPickupStopExemptFromHandover(stop: PickupStopSnapshot): boolean {
  const stopStatus = String(stop.status || '').trim().toUpperCase();
  if (stopStatus === 'FAILED') return true;
  const ord = resolveStopOrderSnapshot(stop);
  if (!ord) return false;
  return (PICKUP_EXEMPT_STATUSES as readonly string[]).includes(ord.status);
}

export function evaluatePickupRouteHandover(stops: PickupStopSnapshot[]) {
  const pickupStops = stops.filter(isLastMilePickupStop);
  const exemptStops = pickupStops.filter(isPickupStopExemptFromHandover);
  const requiredStops = pickupStops.filter((s) => !isPickupStopExemptFromHandover(s));

  const unfinishedStops = requiredStops.filter((s) => {
    const stopStatus = String(s.status || '').trim().toUpperCase();
    const ord = resolveStopOrderSnapshot(s);
    const orderStatus = String(ord?.status || '').trim().toUpperCase();
    const pickedOrHandedOver =
      stopStatus === 'COMPLETED' ||
      stopStatus === 'DEPARTED' ||
      orderStatus === 'PICKED_UP' ||
      isOrderHandedOverToWarehouse(orderStatus);
    return !pickedOrHandedOver;
  });

  const unfinishedOrderCodes = unfinishedStops.map((s) => {
    const ord = resolveStopOrderSnapshot(s);
    return ord?.orderCode || s.orderId || s.id;
  });

  const handedOverStops = requiredStops.filter((s) => {
    const ord = resolveStopOrderSnapshot(s);
    return isOrderHandedOverToWarehouse(ord?.status);
  });

  const missingOrderCodes = requiredStops
    .filter((s) => {
      const ord = resolveStopOrderSnapshot(s);
      return !isOrderHandedOverToWarehouse(ord?.status);
    })
    .map((s) => {
      const ord = resolveStopOrderSnapshot(s);
      return ord?.orderCode || s.orderId || s.id;
    });

  return {
    pickupStops,
    exemptStops,
    requiredStops,
    unfinishedStops,
    unfinishedOrderCodes,
    handedOverStops,
    missingOrderCodes,
    // Khi tất cả các điểm lấy đều thất bại/hủy (requiredStops = 0), không cần kho kiểm đếm (allHandedOver = true nếu pickupStops > 0)
    allHandedOver:
      pickupStops.length > 0 && unfinishedStops.length === 0 && missingOrderCodes.length === 0,
  };
}

/**
 * Đánh giá bàn giao hoàn kho đối với chuyến GIAO HÀNG chặng cuối (`DELIVERY`):
 * - Đơn `DELIVERED` / `COMPLETED` / `CANCELLED`: đã giao khách hoặc hủy -> KHÔNG cần hoàn kho.
 * - Đơn giao thất bại:
 *   + Đang ở trên xe chưa trả kho: `stop.status === 'FAILED'` (hoặc `order.status` là `DELIVERY_FAILED`/`RETURNING` mà `stop.status !== 'DEPARTED'`).
 *   + Đã được kho quét nhận lại: `stop.status === 'DEPARTED'` (hoặc `order.status === 'RETURNED'`).
 * - Đơn chưa xử lý ngoài hiện trường (`unfinishedStops`): còn `PENDING` / `ARRIVED` / `IN_PROGRESS` mà chưa giao xong và chưa báo thất bại.
 */
export function evaluateDeliveryReturnHandover(stops: PickupStopSnapshot[]) {
  const deliveryStops = stops.filter(isLastMileDeliveryStop);
  const unfinishedStops: PickupStopSnapshot[] = [];
  const requiredReturnStops: PickupStopSnapshot[] = [];
  const returnedStops: PickupStopSnapshot[] = [];
  const missingReturnStops: PickupStopSnapshot[] = [];

  for (const stop of deliveryStops) {
    const stopStatus = String(stop.status || '').trim().toUpperCase();
    const ord = resolveStopOrderSnapshot(stop);
    const orderStatus = String(ord?.status || '').trim().toUpperCase();

    const isDeliveredOrCancelled =
      orderStatus === OrderStatus.DELIVERED ||
      orderStatus === OrderStatus.COMPLETED ||
      orderStatus === OrderStatus.CANCELLED ||
      ((stopStatus === 'COMPLETED' || stopStatus === 'DEPARTED') &&
        orderStatus !== OrderStatus.DELIVERY_FAILED &&
        orderStatus !== OrderStatus.RETURNING &&
        orderStatus !== OrderStatus.RETURNED);

    if (isDeliveredOrCancelled) {
      continue;
    }

    const isReturnedToWarehouse =
      orderStatus === OrderStatus.RETURNED ||
      ((orderStatus === OrderStatus.DELIVERY_FAILED || orderStatus === OrderStatus.RETURNING) &&
        stopStatus === 'DEPARTED');

    if (isReturnedToWarehouse) {
      requiredReturnStops.push(stop);
      returnedStops.push(stop);
      continue;
    }

    const isFailedAwaitingReturn =
      stopStatus === 'FAILED' ||
      orderStatus === OrderStatus.DELIVERY_FAILED ||
      orderStatus === OrderStatus.RETURNING;

    if (isFailedAwaitingReturn) {
      requiredReturnStops.push(stop);
      missingReturnStops.push(stop);
      continue;
    }

    unfinishedStops.push(stop);
  }

  const getCode = (s: PickupStopSnapshot) => {
    const ord = resolveStopOrderSnapshot(s);
    return ord?.orderCode || s.orderId || s.id;
  };

  const unfinishedOrderCodes = unfinishedStops.map(getCode);
  const missingReturnOrderCodes = missingReturnStops.map(getCode);

  return {
    deliveryStops,
    unfinishedStops,
    unfinishedOrderCodes,
    requiredReturnStops,
    returnedStops,
    missingReturnOrderCodes,
    allFieldDone: deliveryStops.length > 0 && unfinishedStops.length === 0,
    allReturned:
      deliveryStops.length > 0 &&
      unfinishedStops.length === 0 &&
      missingReturnOrderCodes.length === 0,
  };
}
