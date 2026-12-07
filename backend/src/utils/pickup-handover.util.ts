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
 * Kiểm tra điểm dừng có phải bị bỏ qua do sự cố tài xế/xe giữa tuyến (`SKIPPED` nhưng đơn không phải `CANCELLED`).
 *
 * Lưu ý đồng bộ 3 tầng — Mọi thay đổi quy tắc phải cập nhật đồng bộ cùng bảng test truth-table tại:
 * - Frontend: `frontend/src/features/dashboard/components/staff/zone-sorting/PickupHandoverPanel.tsx` (`isIncidentSkippedStop`)
 * - Mobile:   `mobile/lib/screens/driver/mappers/driver_route_mapper.dart` (`isIncidentSkippedStop`)
 */
export function isIncidentSkippedStop(
  stopStatus?: RouteStopStatus | string | null,
  orderStatus?: OrderStatus | string | null
): boolean {
  const normalizedStop = String(stopStatus || '').trim().toUpperCase();
  if (normalizedStop !== 'SKIPPED') return false;
  const normalizedOrder = String(orderStatus || '').trim().toUpperCase();
  return normalizedOrder !== OrderStatus.CANCELLED;
}

/**
 * Kiểm tra đơn giao hàng thuộc kiện giao thất bại hoặc dừng sự cố đã được kho quét nhận lại.
 */
export function isDeliveryStopReturnedToWarehouse(
  stopStatus?: RouteStopStatus | string | null,
  orderStatus?: OrderStatus | string | null
): boolean {
  const normalizedStop = String(stopStatus || '').trim().toUpperCase();
  const normalizedOrder = String(orderStatus || '').trim().toUpperCase();

  if (normalizedOrder === OrderStatus.RETURNED) return true;
  if (normalizedStop !== 'DEPARTED') return false;

  return (
    normalizedOrder === OrderStatus.DELIVERY_FAILED ||
    normalizedOrder === OrderStatus.RETURNING ||
    normalizedOrder === OrderStatus.AT_HUB ||
    normalizedOrder === OrderStatus.READY_FOR_DISPATCH
  );
}

/**
 * Một điểm dừng PICKUP được miễn bàn giao về kho khi:
 * - Bản thân điểm dừng trên chuyến này đã báo thất bại (`stop.status === 'FAILED'`) — bảo vệ
 *   trường hợp đơn sau đó được điều phối gán sang chuyến mới (`PICKUP_ASSIGNED`), HOẶC
 * - Điểm dừng bị bỏ qua do sự cố tài xế (`isIncidentSkippedStop`), bảo vệ kể cả khi đơn đã quay
 *   về `READY_FOR_PICKUP` hoặc được gán/lấy ở chuyến mới, HOẶC
 * - Trạng thái đơn hiện tại là `PICK_FAILED` / `CANCELLED`.
 */
export function isPickupStopExemptFromHandover(stop: PickupStopSnapshot): boolean {
  const stopStatus = String(stop.status || '').trim().toUpperCase();
  const ord = resolveStopOrderSnapshot(stop);
  if (stopStatus === 'FAILED') return true;
  if (isIncidentSkippedStop(stopStatus, ord?.status)) return true;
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
 * - Đơn `DELIVERED` / `COMPLETED` / `CANCELLED` (bao gồm `SKIPPED` + `CANCELLED` do khách hủy): KHÔNG cần hoàn kho.
 * - Đơn cần kho quét nhận lại trên xe:
 *   + Giao thất bại (`stop.status === 'FAILED'` hoặc `DELIVERY_FAILED`/`RETURNING` mà `stop.status !== 'DEPARTED'`).
 *   + Dừng do sự cố phương tiện/tài xế (`isIncidentSkippedStop` trên xe vẫn `OUT_FOR_DELIVERY`/`READY_FOR_DISPATCH`).
 * - Đã được kho quét nhận lại: `isDeliveryStopReturnedToWarehouse` (`stop.status === 'DEPARTED'` + `DELIVERY_FAILED`/`RETURNING`/`AT_HUB`/`READY_FOR_DISPATCH`, hoặc `RETURNED`).
 * - Đơn chưa xử lý ngoài hiện trường (`unfinishedStops`): còn `PENDING` / `ARRIVED` / `IN_PROGRESS` mà chưa giao xong, chưa thất bại và chưa dừng sự cố.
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

    const isReturnedToWarehouse = isDeliveryStopReturnedToWarehouse(stopStatus, orderStatus);
    if (isReturnedToWarehouse) {
      requiredReturnStops.push(stop);
      returnedStops.push(stop);
      continue;
    }

    const isDeliveredOrCancelled =
      orderStatus === OrderStatus.DELIVERED ||
      orderStatus === OrderStatus.COMPLETED ||
      orderStatus === OrderStatus.CANCELLED ||
      ((stopStatus === 'COMPLETED' || stopStatus === 'DEPARTED') &&
        orderStatus !== OrderStatus.DELIVERY_FAILED &&
        orderStatus !== OrderStatus.RETURNING &&
        orderStatus !== OrderStatus.RETURNED &&
        orderStatus !== OrderStatus.AT_HUB &&
        orderStatus !== OrderStatus.READY_FOR_DISPATCH);

    if (isDeliveredOrCancelled) {
      continue;
    }

    const isFailedOrIncidentAwaitingReturn =
      stopStatus === 'FAILED' ||
      isIncidentSkippedStop(stopStatus, orderStatus) ||
      orderStatus === OrderStatus.DELIVERY_FAILED ||
      orderStatus === OrderStatus.RETURNING;

    if (isFailedOrIncidentAwaitingReturn) {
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
