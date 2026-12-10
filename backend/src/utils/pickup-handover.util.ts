import { OrderStatus, RouteStopStatus } from '@prisma/client';
import {
  isExpressDriverHandoffAddressSnapshot,
  isExpressReturnToSenderAddressSnapshot,
} from './delivery-recovery.util';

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
  addressSnapshot?: string | null;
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

export function resolveStopOrderId(stop: {
  orderId?: string | null;
  order?: { id?: string | null } | null;
  shipment?: PickupStopSnapshot['shipment'];
}): string | null {
  if (stop.orderId) return String(stop.orderId);
  if (stop.order?.id) return String(stop.order.id);
  const pkgOrderId = stop.shipment?.shipmentPackages?.[0]?.package?.order?.id;
  return pkgOrderId ? String(pkgOrderId) : null;
}

/**
 * Trả về tập orderId xuất hiện đồng thời ở CẢ điểm dừng PICKUP khách hàng lẫn điểm dừng DELIVERY khách hàng
 * trên cùng một chuyến (đặc trưng duy nhất của tuyến Giao Hỏa Tốc trực tiếp Point-to-Point).
 * Với mọi tuyến gom hàng theo ca, giao hàng từ kho, và trung chuyển Linehaul, tập này LUÔN RỖNG (size === 0),
 * đảm bảo cô lập 100% không chạm tới hành vi của các module cũ.
 */
export function extractDirectExpressOrderIds(stops: PickupStopSnapshot[]): Set<string> {
  const pickupOrderIds = new Set<string>();
  const directOrderIds = new Set<string>();

  for (const s of stops) {
    if (isLastMilePickupStop(s)) {
      const oid = resolveStopOrderId(s);
      if (oid) pickupOrderIds.add(oid);
    }
  }
  if (pickupOrderIds.size === 0) return directOrderIds;

  for (const s of stops) {
    if (isLastMileDeliveryStop(s)) {
      const oid = resolveStopOrderId(s);
      if (oid && pickupOrderIds.has(oid)) {
        directOrderIds.add(oid);
      }
    }
  }
  return directOrderIds;
}

export function isDirectExpressRoute(stops: PickupStopSnapshot[]): boolean {
  return extractDirectExpressOrderIds(stops).size > 0;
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

/**
 * Stop hoàn trả trực tiếp về Người gửi của đơn Hỏa tốc (`[HOÀN TRẢ NGƯỜI GỬI]`, `DELIVERY` với `facilityId === null`).
 */
export function isExpressReturnToSenderStop(stop: {
  stopType: string;
  facilityId?: string | null;
  addressSnapshot?: string | null;
}): boolean {
  return (
    stop.stopType === 'DELIVERY' &&
    !stop.facilityId &&
    isExpressReturnToSenderAddressSnapshot(stop.addressSnapshot)
  );
}

export function isExpressDriverHandoffStop(stop: {
  stopType: string;
  facilityId?: string | null;
  addressSnapshot?: string | null;
}): boolean {
  return (
    stop.stopType === 'PICKUP' &&
    !stop.facilityId &&
    isExpressDriverHandoffAddressSnapshot(stop.addressSnapshot)
  );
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

const DIRECT_EXPRESS_POST_PICKUP_STATUSES = new Set<string>([
  OrderStatus.PICKED_UP,
  OrderStatus.ARRIVED_ORIGIN_FACILITY,
  OrderStatus.AT_HUB,
  OrderStatus.READY_FOR_DISPATCH,
  OrderStatus.IN_TRANSIT,
  OrderStatus.OUT_FOR_DELIVERY,
  OrderStatus.DELIVERED,
  OrderStatus.COMPLETED,
  OrderStatus.DELIVERY_FAILED,
  OrderStatus.RETURNING,
  OrderStatus.RETURNED,
]);

const DIRECT_EXPRESS_UNPICKED_STATUSES = new Set<string>([
  OrderStatus.CREATED,
  OrderStatus.READY_FOR_PICKUP,
  OrderStatus.PICKUP_ASSIGNED,
  OrderStatus.PICKING,
  OrderStatus.PICK_FAILED,
  OrderStatus.CANCELLED,
]);

export function evaluatePickupRouteHandover(stops: PickupStopSnapshot[]) {
  const pickupStops = stops.filter(isLastMilePickupStop);
  const directExpressOrderIds = extractDirectExpressOrderIds(stops);

  // Cô lập 100%: với chặng PICKUP của đơn Hỏa tốc giao thẳng (có cặp stop DELIVERY cùng orderId trên cùng chuyến),
  // sau khi tài xế đã lấy hàng xong (DEPARTED/COMPLETED hoặc trạng thái đơn đã sang chặng sau lấy),
  // trách nhiệm bàn giao chuyển trực tiếp sang stop DELIVERY trên cùng chuyến (không bắt quét nhập kho gốc).
  const isDirectExpressPickedUp = (s: PickupStopSnapshot): boolean => {
    if (directExpressOrderIds.size === 0) return false;
    const oid = resolveStopOrderId(s);
    if (!oid || !directExpressOrderIds.has(oid)) return false;
    const stopStatus = String(s.status || '').trim().toUpperCase();
    if (isExpressDriverHandoffStop(s)) {
      return stopStatus === 'COMPLETED' || stopStatus === 'DEPARTED';
    }
    const ord = resolveStopOrderSnapshot(s);
    const orderStatus = String(ord?.status || '').trim().toUpperCase();
    return (
      stopStatus === 'COMPLETED' ||
      stopStatus === 'DEPARTED' ||
      DIRECT_EXPRESS_POST_PICKUP_STATUSES.has(orderStatus)
    );
  };

  const exemptStops = pickupStops.filter(
    (s) => isPickupStopExemptFromHandover(s) || isDirectExpressPickedUp(s)
  );
  const requiredStops = pickupStops.filter(
    (s) => !isPickupStopExemptFromHandover(s) && !isDirectExpressPickedUp(s)
  );

  const unfinishedStops = requiredStops.filter((s) => {
    const stopStatus = String(s.status || '').trim().toUpperCase();
    if (isExpressDriverHandoffStop(s)) {
      return stopStatus !== 'COMPLETED' && stopStatus !== 'DEPARTED';
    }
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
    // Khi tất cả các điểm lấy đều thất bại/hủy hoặc đã chuyển thẳng sang chặng giao Hỏa tốc (requiredStops = 0), không cần kho gốc kiểm đếm
    allHandedOver:
      pickupStops.length > 0 && unfinishedStops.length === 0 && missingOrderCodes.length === 0,
  };
}

/**
 * Đánh giá bàn giao hoàn kho đối với chuyến GIAO HÀNG chặng cuối (`DELIVERY`):
 * - Đơn `DELIVERED` / `COMPLETED` / `CANCELLED` (bao gồm `SKIPPED` + `CANCELLED` do khách hủy): KHÔNG cần hoàn kho.
 * - Với tuyến Hỏa tốc trực tiếp (`directExpressOrderIds`): nếu chặng lấy trước đó bị `PICK_FAILED` hoặc dừng sự cố
 *   TRƯỚC khi lấy hàng (tài xế chưa từng cầm kiện hàng trên xe), chặng giao `SKIPPED` tương ứng cũng được miễn trừ 100%.
 * - Đơn cần kho quét nhận lại trên xe:
 *   + Giao thất bại (`stop.status === 'FAILED'` hoặc `DELIVERY_FAILED`/`RETURNING` mà `stop.status !== 'DEPARTED'`).
 *   + Dừng do sự cố phương tiện/tài xế SAU khi đã có hàng trên xe (`isIncidentSkippedStop` trên xe vẫn `OUT_FOR_DELIVERY`/`READY_FOR_DISPATCH`/`PICKED_UP`).
 * - Đã được kho quét nhận lại: `isDeliveryStopReturnedToWarehouse` (`stop.status === 'DEPARTED'` + `DELIVERY_FAILED`/`RETURNING`/`AT_HUB`/`READY_FOR_DISPATCH`, hoặc `RETURNED`).
 * - Đơn chưa xử lý ngoài hiện trường (`unfinishedStops`): còn `PENDING` / `ARRIVED` / `IN_PROGRESS` mà chưa giao xong, chưa thất bại và chưa dừng sự cố.
 */
export function evaluateDeliveryReturnHandover(stops: PickupStopSnapshot[]) {
  const deliveryStops = stops.filter(isLastMileDeliveryStop);
  const directExpressOrderIds = extractDirectExpressOrderIds(stops);
  const unpickedExpressPickupOrderIds = new Set<string>();
  const directExpressReturnToSenderOrderIds = new Set<string>();

  if (directExpressOrderIds.size > 0) {
    for (const s of stops) {
      const oid = resolveStopOrderId(s);
      if (!oid || !directExpressOrderIds.has(oid)) continue;
      if (isExpressReturnToSenderStop(s)) {
        directExpressReturnToSenderOrderIds.add(oid);
        continue;
      }
      if (!isLastMilePickupStop(s)) continue;
      const pStopStatus = String(s.status || '').trim().toUpperCase();
      const pOrd = resolveStopOrderSnapshot(s);
      const pOrderStatus = String(pOrd?.status || '').trim().toUpperCase();
      if (
        pStopStatus === 'FAILED' ||
        (pStopStatus === 'SKIPPED' &&
          (DIRECT_EXPRESS_UNPICKED_STATUSES.has(pOrderStatus) || isExpressDriverHandoffStop(s))) ||
        pOrderStatus === OrderStatus.PICK_FAILED
      ) {
        unpickedExpressPickupOrderIds.add(oid);
      }
    }
  }

  const unfinishedStops: PickupStopSnapshot[] = [];
  const requiredReturnStops: PickupStopSnapshot[] = [];
  const returnedStops: PickupStopSnapshot[] = [];
  const missingReturnStops: PickupStopSnapshot[] = [];

  for (const stop of deliveryStops) {
    const stopStatus = String(stop.status || '').trim().toUpperCase();
    const ord = resolveStopOrderSnapshot(stop);
    const orderStatus = String(ord?.status || '').trim().toUpperCase();
    const oid = resolveStopOrderId(stop);

    // Cô lập Hỏa tốc: nếu kiện chưa từng được lấy ở Stop 1 (PICK_FAILED hoặc dừng sự cố trước khi lấy) -> miễn hoàn kho
    if (
      oid &&
      directExpressOrderIds.has(oid) &&
      (unpickedExpressPickupOrderIds.has(oid) ||
        orderStatus === OrderStatus.PICK_FAILED ||
        (stopStatus === 'SKIPPED' && DIRECT_EXPRESS_UNPICKED_STATUSES.has(orderStatus)))
    ) {
      continue;
    }

    // Cô lập Hỏa tốc (Point-to-Point Direct Return):
    // Khi đơn EXPRESS giao thất bại tại Stop 2 và đã mở Stop 3 [HOÀN TRẢ NGƯỜI GỬI]:
    // - Stop 2 cũ (FAILED) không còn bắt mang về Bưu cục nữa (chỉ Stop 3 chịu trách nhiệm).
    // - Stop 3 đang mở (PENDING/ARRIVED) -> chưa cho chốt chuyến (`unfinishedStops`).
    // - Stop 3 đã trả xong cho Người gửi (DEPARTED / COMPLETED hoặc order = RETURNED) -> 0 kiện cần về kho!
    // - Ngoại lệ: nếu Stop 3 bị INCIDENT_STOP (SKIPPED) khi đang giữ hàng -> vẫn bắt hoàn kho (`DELIVERY_RETURN`).
    if (oid && directExpressOrderIds.has(oid) && directExpressReturnToSenderOrderIds.has(oid)) {
      if (!isExpressReturnToSenderStop(stop)) {
        continue;
      }
      if (isIncidentSkippedStop(stopStatus, orderStatus)) {
        requiredReturnStops.push(stop);
        missingReturnStops.push(stop);
        continue;
      }
      if (isDeliveryStopReturnedToWarehouse(stopStatus, orderStatus)) {
        // Trường hợp hoàn kho từ sự cố đã được kho quét nhận (hoặc orderStatus === RETURNED)
        if (orderStatus === OrderStatus.RETURNED) {
          continue;
        }
        requiredReturnStops.push(stop);
        returnedStops.push(stop);
        continue;
      }
      if (stopStatus === 'DEPARTED' || stopStatus === 'COMPLETED' || orderStatus === OrderStatus.RETURNED) {
        continue;
      }
      unfinishedStops.push(stop);
      continue;
    }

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
