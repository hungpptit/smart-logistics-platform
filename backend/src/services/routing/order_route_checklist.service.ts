import { resolveOrderFacilityPipeline } from './facility_pipeline.helper';

export type RouteChecklistState = 'completed' | 'current' | 'upcoming';

export interface RouteChecklistStep {
  key: string;
  title: string;
  subtitle?: string | null;
  state: RouteChecklistState;
  isDone: boolean;
  timestamp?: string | null;
  actor?: string | null;
  facilityId?: string | null;
  facilityName?: string | null;
  isBranchStep?: boolean;
  proofImageUrl?: string | null;
}

const WAREHOUSE_ACTIVE_STATUSES = new Set([
  'ARRIVED_ORIGIN_FACILITY',
  'AT_HUB',
  'READY_FOR_DISPATCH',
]);

const POST_WAREHOUSE_STATUSES = new Set([
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'COMPLETED',
  'DELIVERY_FAILED',
  'RETURNING',
  'RETURNED',
]);

const PICKUP_STAGE_STATUSES = new Set([
  'READY_FOR_PICKUP',
  'PICKUP_ASSIGNED',
  'PICKING',
  'PICKED_UP',
]);

function getLatestHistory(histories: any[], statuses: string[]): any | null {
  for (let i = histories.length - 1; i >= 0; i--) {
    if (statuses.includes(String(histories[i]?.status || '').toUpperCase())) {
      return histories[i];
    }
  }
  return null;
}

function getActorDisplayName(changedBy: any): string | null {
  const fullName =
    changedBy?.staff?.fullName?.trim() ||
    changedBy?.customer?.fullName?.trim();
  return fullName || null;
}

function getAssignedDriverName(order: any, stopType: 'PICKUP' | 'DELIVERY'): string | null {
  const stops = Array.isArray(order?.routeStops) ? order.routeStops : [];
  for (let i = stops.length - 1; i >= 0; i--) {
    const st = stops[i];
    const stStatus = String(st?.status || '').toUpperCase();
    if (stStatus === 'FAILED' || stStatus === 'SKIPPED') continue;
    if (String(st?.stopType || '').toUpperCase() === stopType) {
      const driverName = st?.route?.driverVehicleAssignment?.driver?.fullName?.trim();
      if (driverName) return driverName;
    }
  }
  return null;
}

function getProofImageUrl(order: any, stopType: 'PICKUP' | 'DELIVERY'): string | null {
  const stops = Array.isArray(order?.routeStops) ? order.routeStops : [];
  for (let i = stops.length - 1; i >= 0; i--) {
    const st = stops[i];
    if (String(st?.stopType || '').toUpperCase() === stopType) {
      const fileUrl = st?.deliveryProof?.fileUrl?.trim();
      if (fileUrl) return fileUrl;
    }
  }
  return null;
}

/**
 * Chuẩn hóa thông báo lịch sử từ DB sang văn phong thân thiện cho khách hàng:
 * - Tách đúng ngữ cảnh Lấy hàng (PICKUP_ASSIGNED) vs Giao hàng (READY_FOR_DISPATCH) kể cả với log cũ trong DB
 * - Ẩn thuật ngữ kỹ thuật nội bộ ("AI", "sọt hàng", "quét QR mã Sọt", mã ZONE)
 */
export function sanitizeChecklistText(raw?: string | null, status?: string): string | null {
  if (!raw || !raw.trim()) return null;
  let text = raw.trim();
  const upperStatus = String(status || '').toUpperCase();

  // Log cũ trong DB từng dùng chung câu "AI phân bổ vào sọt hàng ... Sẵn sàng giao hàng" cho cả đơn lấy lẫn đơn giao
  if (
    text.includes('phân bổ vào sọt hàng') ||
    text.includes('quét QR mã Sọt') ||
    text.includes('Sẵn sàng giao hàng, chờ Tài xế')
  ) {
    if (upperStatus === 'PICKUP_ASSIGNED' || upperStatus === 'PICKING' || upperStatus === 'READY_FOR_PICKUP') {
      return 'Đơn hàng đã được bưu cục tiếp nhận và phân công Shipper đến lấy hàng';
    }
    return 'Đơn hàng đã được bưu cục phân loại xong và sẵn sàng xuất kho đi giao';
  }

  // Loại bỏ chi tiết nội bộ quét mã bưu kiện / mã ZONE kỹ thuật / từ khóa "AI" / tag cảnh báo GPS & idempotency [req:...]
  text = text.replace(/\s*\[Cảnh báo GPS:[^\]]*\]/gi, '');
  text = text.replace(/\s*\[req:[^\]]*\]/gi, '');
  text = text.replace(/đã quét mã bưu kiện và xác nhận lấy hàng/gi, 'đã xác nhận lấy hàng');
  text = text.replace(/\s*\([A-Z0-9_-]*(?:ZONE|DISPATCH|INTER|INTRA|PROV|HUB|STATION)[A-Z0-9_-]*\)/gi, '');
  text = text.replace(/hệ thống AI phân tuyến/gi, 'bưu cục phân công');
  text = text.replace(/được AI phân bổ/gi, 'được bưu cục điều phối');
  text = text.replace(/được AI/gi, 'được bưu cục');
  text = text.replace(/\bAI\b/g, 'bưu cục');
  text = text.replace(/\s{2,}/g, ' ').replace(/\s+([.,;:])/g, '$1').trim();

  return text || null;
}

function getFacilityLabel(facility: any): string {
  if (!facility) return 'Bưu cục xử lý';
  const typeCode = facility.facilityType?.typeCode;
  const name = facility.facilityName || 'Bưu cục xử lý';
  if (typeCode === 'PROVINCIAL_HUB' && !name.toLowerCase().includes('hub') && !name.toLowerCase().includes('kho')) {
    return `Kho Tổng Tỉnh - ${name}`;
  }
  if (typeCode === 'SORTING_CENTER' && !name.toLowerCase().includes('trung tâm') && !name.toLowerCase().includes('kho')) {
    return `Trung tâm phân loại - ${name}`;
  }
  return name;
}

function buildFacilityLookupAddress(facility: any, fallbackAddress: any) {
  if (facility?.address?.wardCode) {
    return facility.address;
  }
  return fallbackAddress || null;
}

/**
 * Xây dựng mảng checklist lộ trình động (read-only) cho một đơn hàng.
 * Kết hợp dữ liệu lịch sử/quét kho thực tế với chuỗi trạm dự kiến từ resolveOrderFacilityPipeline.
 */
export async function buildOrderRouteChecklist(order: any): Promise<RouteChecklistStep[]> {
  if (!order) return [];

  const status = String(order.status || 'CREATED').toUpperCase();
  const pickupType = String(order.pickupType || 'PICKUP').toUpperCase();
  const histories: any[] = Array.isArray(order.statusHistory) ? order.statusHistory : [];
  const rawScans: any[] = Array.isArray(order.package?.warehouseScans)
    ? [...order.package.warehouseScans].sort(
        (a, b) => new Date(a.scannedAt).getTime() - new Date(b.scannedAt).getTime()
      )
    : [];

  // Rút danh sách trạm thực tế đã quét (khử trùng liên tiếp)
  const visitedFacilities: any[] = [];
  const scanByFacilityId = new Map<string, any>();
  for (const scan of rawScans) {
    const fac = scan.facility;
    if (!fac?.id) continue;
    scanByFacilityId.set(fac.id, scan);
    if (!visitedFacilities.length || visitedFacilities[visitedFacilities.length - 1].id !== fac.id) {
      visitedFacilities.push(fac);
    }
  }

  const currentFacility = order.package?.currentFacility || null;
  if (
    currentFacility?.id &&
    (WAREHOUSE_ACTIVE_STATUSES.has(status) || status === 'IN_TRANSIT') &&
    (!visitedFacilities.length || visitedFacilities[visitedFacilities.length - 1].id !== currentFacility.id)
  ) {
    visitedFacilities.push(currentFacility);
  }

  const isDirectExpressOrder =
    String(order?.service?.serviceCode || '').trim().toUpperCase() === 'EXPRESS';

  // Tính chuỗi trạm dự kiến ban đầu & phần đuôi cập nhật động theo vị trí hiện tại
  // Cô lập Hỏa tốc: đơn EXPRESS giao thẳng không qua kho (visitedFacilities rỗng và không đang lưu kho) -> không vẽ trạm kho ảo
  const skipVirtualFacilitiesForDirectExpress =
    isDirectExpressOrder &&
    visitedFacilities.length === 0 &&
    !WAREHOUSE_ACTIVE_STATUSES.has(status) &&
    status !== 'IN_TRANSIT';

  const basePipelineRes = skipVirtualFacilitiesForDirectExpress
    ? { validPipeline: [] }
    : await resolveOrderFacilityPipeline(order);
  let facilityNodes: any[] = [];

  if (skipVirtualFacilitiesForDirectExpress) {
    facilityNodes = [];
  } else if (visitedFacilities.length === 0) {
    facilityNodes = [...basePipelineRes.validPipeline];
    if (facilityNodes.length === 0) {
      if (order.originFacility) facilityNodes.push(order.originFacility);
      if (
        order.destinationFacility &&
        order.destinationFacility.id !== order.originFacility?.id
      ) {
        facilityNodes.push(order.destinationFacility);
      }
    }
  } else {
    const visitedIds = new Set(visitedFacilities.map((f) => f.id));
    const tailAnchor = currentFacility || visitedFacilities[visitedFacilities.length - 1];
    const tailPipelineRes = await resolveOrderFacilityPipeline({
      ...order,
      originFacilityId: tailAnchor.id,
      originFacility: tailAnchor,
      pickupAddress: buildFacilityLookupAddress(tailAnchor, order.pickupAddress),
    });

    const remainingTail = tailPipelineRes.validPipeline.filter((node) => node?.id && !visitedIds.has(node.id));
    if (
      remainingTail.length === 0 &&
      order.destinationFacility?.id &&
      !visitedIds.has(order.destinationFacility.id)
    ) {
      remainingTail.push(order.destinationFacility);
    }

    facilityNodes = [...visitedFacilities, ...remainingTail];
  }

  const steps: RouteChecklistStep[] = [];
  const createdHist = getLatestHistory(histories, ['CREATED']);
  const pickupHist = getLatestHistory(histories, ['PICKED_UP', 'PICKING', 'PICKUP_ASSIGNED', 'READY_FOR_PICKUP']);
  const pickFailedHist = getLatestHistory(histories, ['PICK_FAILED']);
  const deliveryHist = getLatestHistory(histories, ['OUT_FOR_DELIVERY']);
  const deliveredHist = getLatestHistory(histories, ['DELIVERED', 'COMPLETED']);
  const deliveryFailedHist = getLatestHistory(histories, ['DELIVERY_FAILED']);
  const returningHist = getLatestHistory(histories, ['RETURNING']);
  const returnedHist = getLatestHistory(histories, ['RETURNED']);
  const cancelledHist = getLatestHistory(histories, ['CANCELLED']);

  const assignedPickupDriverName = getAssignedDriverName(order, 'PICKUP');
  const assignedDeliveryDriverName = getAssignedDriverName(order, 'DELIVERY');

  // 1. Khởi tạo đơn
  steps.push({
    key: 'CREATED',
    title: 'Đã tạo đơn hàng',
    subtitle: sanitizeChecklistText(createdHist?.reason, 'CREATED') || 'Đơn hàng được khởi tạo thành công trên hệ thống',
    state: status === 'CREATED' ? 'current' : 'completed',
    isDone: true,
    timestamp: createdHist?.createdAt || order.createdAt || null,
    actor: getActorDisplayName(createdHist?.changedBy),
  });

  // Trường hợp đơn đã hủy sớm hoặc hủy sau một vài bước
  if (status === 'CANCELLED') {
    if (pickupHist && histories.some((h) => h.status === 'PICKED_UP')) {
      const pickedHist = getLatestHistory(histories, ['PICKED_UP']);
      steps.push({
        key: pickupType === 'DROP_OFF' ? 'DROP_OFF' : 'PICKUP',
        title: pickupType === 'DROP_OFF' ? 'Gửi hàng tại bưu cục' : 'Lấy hàng tận nơi',
        subtitle: sanitizeChecklistText(pickedHist?.reason, 'PICKED_UP') || 'Đã tiếp nhận kiện hàng',
        state: 'completed',
        isDone: true,
        timestamp: pickedHist?.createdAt || null,
        actor: assignedPickupDriverName || getActorDisplayName(pickedHist?.changedBy),
      });
    }
    for (const fac of visitedFacilities) {
      const scan = scanByFacilityId.get(fac.id);
      steps.push({
        key: `FACILITY_${fac.id}`,
        title: getFacilityLabel(fac),
        subtitle: 'Đã tiếp nhận tại kho trước khi hủy',
        state: 'completed',
        isDone: true,
        timestamp: scan?.scannedAt || null,
        facilityId: fac.id,
        facilityName: fac.facilityName,
      });
    }
    steps.push({
      key: 'CANCELLED',
      title: 'Đơn hàng đã hủy',
      subtitle: sanitizeChecklistText(cancelledHist?.reason, 'CANCELLED') || 'Đơn hàng đã được hủy theo yêu cầu',
      state: 'current',
      isDone: true,
      timestamp: cancelledHist?.createdAt || order.updatedAt || null,
      actor: getActorDisplayName(cancelledHist?.changedBy),
      isBranchStep: true,
    });
    return steps;
  }

  // 2. Bước lấy hàng / gửi bưu cục
  const hasReachedWarehouse =
    WAREHOUSE_ACTIVE_STATUSES.has(status) ||
    status === 'IN_TRANSIT' ||
    POST_WAREHOUSE_STATUSES.has(status) ||
    visitedFacilities.length > 0;

  if (status === 'PICK_FAILED') {
    steps.push({
      key: 'PICK_FAILED',
      title: 'Lấy hàng chưa thành công',
      subtitle: sanitizeChecklistText(pickFailedHist?.reason, 'PICK_FAILED') || 'Shipper chưa thể lấy hàng, đang chờ sắp xếp lấy lại',
      state: 'current',
      isDone: true,
      timestamp: pickFailedHist?.createdAt || order.updatedAt || null,
      actor: assignedPickupDriverName || getActorDisplayName(pickFailedHist?.changedBy),
      isBranchStep: true,
    });
  } else {
    let pickupState: RouteChecklistState = 'upcoming';
    if (hasReachedWarehouse) {
      pickupState = 'completed';
    } else if (PICKUP_STAGE_STATUSES.has(status)) {
      pickupState = 'current';
    }

    const pickupDefaultSubtitle =
      pickupType === 'DROP_OFF'
        ? pickupState === 'upcoming'
          ? 'Dự kiến người gửi mang hàng ra bưu cục tiếp nhận'
          : 'Đã tiếp nhận đơn gửi tại bưu cục'
        : pickupState === 'upcoming'
        ? 'Chờ xác nhận sẵn sàng & phân công Shipper đến lấy hàng'
        : 'Đang thực hiện lấy hàng từ điểm gửi';

    steps.push({
      key: pickupType === 'DROP_OFF' ? 'DROP_OFF' : 'PICKUP',
      title: pickupType === 'DROP_OFF' ? 'Gửi hàng tại bưu cục' : 'Lấy hàng tận nơi',
      subtitle:
        sanitizeChecklistText(pickupHist?.reason, pickupHist?.status || status) ||
        pickupDefaultSubtitle,
      state: pickupState,
      isDone: pickupState !== 'upcoming',
      timestamp: pickupState === 'upcoming' ? null : pickupHist?.createdAt || null,
      actor:
        pickupState === 'upcoming'
          ? null
          : pickupType === 'PICKUP'
          ? assignedPickupDriverName || getActorDisplayName(pickupHist?.changedBy)
          : getActorDisplayName(pickupHist?.changedBy),
      proofImageUrl:
        pickupState === 'upcoming' || pickupType !== 'PICKUP'
          ? null
          : getProofImageUrl(order, 'PICKUP'),
    });
  }

  // 3. Chuỗi các trạm kho dự kiến / thực tế đã cập nhật động
  const activeFacId =
    currentFacility?.id ||
    visitedFacilities[visitedFacilities.length - 1]?.id ||
    order.originFacilityId ||
    facilityNodes[0]?.id;

  const isInWarehouse = WAREHOUSE_ACTIVE_STATUSES.has(status);
  const isInTransit = status === 'IN_TRANSIT';
  const isPastWarehouse = POST_WAREHOUSE_STATUSES.has(status);
  const activeFacIndex = facilityNodes.findIndex((f) => f.id === activeFacId);
  const resolvedActiveIdx = activeFacIndex >= 0 ? activeFacIndex : 0;

  const warehouseActiveHist = getLatestHistory(histories, [
    'ARRIVED_ORIGIN_FACILITY',
    'AT_HUB',
    'READY_FOR_DISPATCH',
  ]);
  const inTransitHist = getLatestHistory(histories, ['IN_TRANSIT']);

  facilityNodes.forEach((fac, idx) => {
    const scan = scanByFacilityId.get(fac.id);
    let facState: RouteChecklistState = 'upcoming';

    if (isPastWarehouse) {
      facState = 'completed';
    } else if (isInTransit) {
      facState = idx <= resolvedActiveIdx ? 'completed' : 'upcoming';
    } else if (isInWarehouse) {
      if (idx < resolvedActiveIdx) facState = 'completed';
      else if (idx === resolvedActiveIdx) facState = 'current';
      else facState = 'upcoming';
    }

    let facSubtitle = 'Dự kiến trung chuyển qua bưu cục này';
    let facTime: string | null = null;
    let facActor: string | null = null;

    if (facState === 'completed') {
      facSubtitle = scan
        ? 'Đã tiếp nhận và xử lý phân loại tại kho'
        : 'Đã hoàn tất chặng xử lý tại kho';
      facTime = scan?.scannedAt || null;
    } else if (facState === 'current') {
      facSubtitle =
        sanitizeChecklistText(warehouseActiveHist?.reason, warehouseActiveHist?.status || status) ||
        (status === 'READY_FOR_DISPATCH'
          ? 'Đơn hàng đã phân loại xong tại bưu cục, sẵn sàng xuất kho đi giao'
          : 'Kiện hàng đang được xử lý tại bưu cục này');
      facTime = warehouseActiveHist?.createdAt || scan?.scannedAt || null;
      facActor = getActorDisplayName(warehouseActiveHist?.changedBy);
    }

    steps.push({
      key: `FACILITY_${fac.id}`,
      title: getFacilityLabel(fac),
      subtitle: facSubtitle,
      state: facState,
      isDone: facState !== 'upcoming',
      timestamp: facTime,
      actor: facActor,
      facilityId: fac.id,
      facilityName: fac.facilityName,
    });

    // Nếu đang vận chuyển liên kho (IN_TRANSIT), chèn bước trung chuyển hiện tại ngay sau kho vừa rời đi
    if (isInTransit && idx === resolvedActiveIdx && idx < facilityNodes.length - 1) {
      const nextFac = facilityNodes[idx + 1];
      steps.push({
        key: 'IN_TRANSIT_LEG',
        title: `Đang trung chuyển tới ${getFacilityLabel(nextFac)}`,
        subtitle: sanitizeChecklistText(inTransitHist?.reason, 'IN_TRANSIT') || 'Xe tải đang vận chuyển kiện hàng giữa các kho',
        state: 'current',
        isDone: true,
        timestamp: inTransitHist?.createdAt || order.updatedAt || null,
        actor: getActorDisplayName(inTransitHist?.changedBy),
      });
    }
  });

  // Trường hợp hiếm: IN_TRANSIT nhưng chỉ có 1 kho trong node list
  if (isInTransit && facilityNodes.length <= 1) {
    steps.push({
      key: 'IN_TRANSIT_LEG',
      title: 'Đang vận chuyển giữa các kho',
      subtitle: sanitizeChecklistText(inTransitHist?.reason, 'IN_TRANSIT') || 'Xe tải đang trung chuyển đơn hàng',
      state: 'current',
      isDone: true,
      timestamp: inTransitHist?.createdAt || order.updatedAt || null,
      actor: getActorDisplayName(inTransitHist?.changedBy),
    });
  }

  // 4. Các nhánh ngoại lệ sau kho / lúc giao cuối
  if (status === 'RETURNING' || status === 'RETURNED') {
    if (deliveryFailedHist) {
      steps.push({
        key: 'DELIVERY_FAILED',
        title: 'Giao hàng chưa thành công',
        subtitle: sanitizeChecklistText(deliveryFailedHist.reason, 'DELIVERY_FAILED') || 'Không thể giao hàng cho người nhận',
        state: 'completed',
        isDone: true,
        timestamp: deliveryFailedHist.createdAt || null,
        actor: assignedDeliveryDriverName || getActorDisplayName(deliveryFailedHist.changedBy),
        isBranchStep: true,
      });
    }
    const isDirectExpressReturn = isDirectExpressOrder && visitedFacilities.length === 0;
    steps.push({
      key: 'RETURNING',
      title: isDirectExpressReturn
        ? 'Đang hoàn trả trực tiếp về Người gửi'
        : 'Đang chuyển hoàn về người gửi',
      subtitle:
        sanitizeChecklistText(returningHist?.reason, 'RETURNING') ||
        (isDirectExpressReturn
          ? 'Shipper Hỏa tốc đang mang kiện quay đầu trả trực tiếp cho Người gửi (không qua kho)'
          : 'Kiện hàng đang trên đường hoàn trả'),
      state: status === 'RETURNING' ? 'current' : 'completed',
      isDone: true,
      timestamp: returningHist?.createdAt || null,
      actor: isDirectExpressReturn
        ? assignedDeliveryDriverName || getActorDisplayName(returningHist?.changedBy)
        : getActorDisplayName(returningHist?.changedBy),
      isBranchStep: true,
    });
    steps.push({
      key: 'RETURNED',
      title: 'Đã hoàn trả thành công',
      subtitle:
        status === 'RETURNED'
          ? sanitizeChecklistText(returnedHist?.reason, 'RETURNED') || 'Đã trả lại kiện hàng cho người gửi'
          : 'Dự kiến bàn giao lại tận tay cho người gửi',
      state: status === 'RETURNED' ? 'current' : 'upcoming',
      isDone: status === 'RETURNED',
      timestamp: status === 'RETURNED' ? returnedHist?.createdAt || order.updatedAt || null : null,
      actor: status === 'RETURNED' ? getActorDisplayName(returnedHist?.changedBy) : null,
      proofImageUrl: status === 'RETURNED' ? getProofImageUrl(order, 'DELIVERY') : null,
      isBranchStep: true,
    });
    return steps;
  }

  if (status === 'DELIVERY_FAILED') {
    steps.push({
      key: 'OUT_FOR_DELIVERY',
      title: 'Đang giao hàng tới người nhận',
      subtitle: sanitizeChecklistText(deliveryHist?.reason, 'OUT_FOR_DELIVERY') || 'Shipper đã xuất phát đi giao hàng',
      state: 'completed',
      isDone: true,
      timestamp: deliveryHist?.createdAt || null,
      actor: assignedDeliveryDriverName || getActorDisplayName(deliveryHist?.changedBy),
    });
    steps.push({
      key: 'DELIVERY_FAILED',
      title: 'Giao hàng chưa thành công (Chờ giao lại)',
      subtitle: sanitizeChecklistText(deliveryFailedHist?.reason, 'DELIVERY_FAILED') || 'Chưa liên hệ được người nhận, bưu cục sẽ sắp xếp giao lại',
      state: 'current',
      isDone: true,
      timestamp: deliveryFailedHist?.createdAt || order.updatedAt || null,
      actor: assignedDeliveryDriverName || getActorDisplayName(deliveryFailedHist?.changedBy),
      isBranchStep: true,
    });
    steps.push({
      key: 'DELIVERED',
      title: 'Giao hàng thành công',
      subtitle: 'Dự kiến hoàn tất bàn giao cho người nhận',
      state: 'upcoming',
      isDone: false,
      timestamp: null,
    });
    return steps;
  }

  // 5. Giao hàng cuối & Hoàn thành chuẩn
  const isOutForDelivery = status === 'OUT_FOR_DELIVERY';
  const isDelivered = status === 'DELIVERED' || status === 'COMPLETED';

  steps.push({
    key: 'OUT_FOR_DELIVERY',
    title: 'Đang giao hàng tới người nhận',
    subtitle: isDelivered || isOutForDelivery
      ? sanitizeChecklistText(deliveryHist?.reason, 'OUT_FOR_DELIVERY') || 'Shipper đang giao kiện hàng tới địa chỉ người nhận'
      : 'Dự kiến phân công Shipper giao hàng chặng cuối',
    state: isOutForDelivery ? 'current' : isDelivered ? 'completed' : 'upcoming',
    isDone: isOutForDelivery || isDelivered,
    timestamp: isOutForDelivery || isDelivered ? deliveryHist?.createdAt || null : null,
    actor:
      isOutForDelivery || isDelivered
        ? assignedDeliveryDriverName || getActorDisplayName(deliveryHist?.changedBy)
        : null,
  });

  steps.push({
    key: 'DELIVERED',
    title: 'Giao hàng thành công',
    subtitle: isDelivered
      ? sanitizeChecklistText(deliveredHist?.reason, 'DELIVERED') || 'Đơn hàng đã được giao thành công tới người nhận'
      : 'Dự kiến hoàn tất bàn giao cho người nhận',
    state: isDelivered ? 'current' : 'upcoming',
    isDone: isDelivered,
    timestamp: isDelivered ? deliveredHist?.createdAt || order.updatedAt || null : null,
    actor: isDelivered ? assignedDeliveryDriverName || getActorDisplayName(deliveredHist?.changedBy) : null,
    proofImageUrl: isDelivered ? getProofImageUrl(order, 'DELIVERY') : null,
  });

  return steps;
}
