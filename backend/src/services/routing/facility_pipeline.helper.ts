import { prisma } from '../../config/prisma';
import { isStandardReturningOrder } from '../returns/standard-return.util';

export interface OrderFacilityPipelineResult {
  validPipeline: any[];
  wsOrigin: any;
  hubOrigin: any;
  scOrigin: any;
  wsDest: any;
  hubDest: any;
  scDest: any;
  senderProvCode: string | null | undefined;
  receiverProvCode: string | null | undefined;
  senderWardCode: string | null | undefined;
  receiverWardCode: string | null | undefined;
}

/**
 * Thuật toán phân giải chuỗi trạm dừng 4 kịch bản (3-2-1-1-2-3) dùng chung.
 * Được tách nguyên văn từ logic định tuyến trong ShipmentService để tái sử dụng cho lộ trình checklist.
 */
export async function resolveOrderFacilityPipeline(sampleOrder: any): Promise<OrderFacilityPipelineResult> {
  // 1. Phân tích địa chỉ Người Gửi và Người Nhận
  const senderWardCode = sampleOrder.pickupAddress?.wardCode || sampleOrder.originFacility?.address?.wardCode;
  const receiverWardCode = sampleOrder.deliveryAddress?.wardCode || sampleOrder.destinationFacility?.address?.wardCode;

  const senderWard = senderWardCode
    ? await prisma.ward.findUnique({ where: { code: senderWardCode }, include: { province: { include: { administrativeRegion: true } } } })
    : null;

  const receiverWard = receiverWardCode
    ? await prisma.ward.findUnique({ where: { code: receiverWardCode }, include: { province: { include: { administrativeRegion: true } } } })
    : null;

  const senderProvCode = senderWard?.provinceCode || sampleOrder.originFacility?.provinceCode;
  const receiverProvCode = receiverWard?.provinceCode || sampleOrder.destinationFacility?.provinceCode;

  // 2. Phân cấp cơ sở kho Xuất Phát (Origin Side)
  let wsOrigin: any = null;
  let hubOrigin: any = null;
  let scOrigin: any = null;

  const origFac = sampleOrder.originFacility;
  if (origFac) {
    const origType = origFac.facilityType?.typeCode;
    if (origType === 'WARD_STATION' || origType === 'LAST_MILE_STATION' || origType === 'MICRO_HUB') {
      wsOrigin = origFac;
      hubOrigin = origFac.parentFacility;
      scOrigin = origFac.parentFacility?.parentFacility;
    } else if (origType === 'PROVINCIAL_HUB') {
      hubOrigin = origFac;
      scOrigin = origFac.parentFacility;
    } else if (origType === 'SORTING_CENTER') {
      scOrigin = origFac;
    }
  }

  // Fallbacks if not linked via hierarchy
  if (!hubOrigin && senderProvCode) {
    hubOrigin = await prisma.facility.findFirst({
      where: { provinceCode: senderProvCode, facilityType: { typeCode: 'PROVINCIAL_HUB' }, operatingStatus: 'ACTIVE' },
      include: { facilityType: true, parentFacility: true },
    });
  }
  if (!scOrigin) {
    if (hubOrigin?.parentFacilityId) {
      scOrigin = await prisma.facility.findUnique({ where: { id: hubOrigin.parentFacilityId }, include: { facilityType: true } });
    } else if (senderProvCode) {
      scOrigin = await prisma.facility.findFirst({
        where: { provinceCode: senderProvCode, facilityType: { typeCode: 'SORTING_CENTER' }, operatingStatus: 'ACTIVE' },
        include: { facilityType: true },
      });
    }
  }

  // 3. Phân cấp cơ sở kho Đích Đến (Destination Side)
  let wsDest: any = null;
  let hubDest: any = null;
  let scDest: any = null;

  const destFac = sampleOrder.destinationFacility;
  if (destFac) {
    const destType = destFac.facilityType?.typeCode;
    if (destType === 'WARD_STATION' || destType === 'LAST_MILE_STATION' || destType === 'MICRO_HUB') {
      wsDest = destFac;
      hubDest = destFac.parentFacility;
      scDest = destFac.parentFacility?.parentFacility;
    } else if (destType === 'PROVINCIAL_HUB') {
      hubDest = destFac;
      scDest = destFac.parentFacility;
    } else if (destType === 'SORTING_CENTER') {
      scDest = destFac;
    }
  }

  // Fallbacks for Destination
  if (!hubDest && receiverProvCode) {
    hubDest = await prisma.facility.findFirst({
      where: { provinceCode: receiverProvCode, facilityType: { typeCode: 'PROVINCIAL_HUB' }, operatingStatus: 'ACTIVE' },
      include: { facilityType: true, parentFacility: true },
    });
  }
  if (!scDest) {
    if (hubDest?.parentFacilityId) {
      scDest = await prisma.facility.findUnique({ where: { id: hubDest.parentFacilityId }, include: { facilityType: true } });
    } else if (receiverProvCode) {
      scDest = await prisma.facility.findFirst({
        where: { provinceCode: receiverProvCode, facilityType: { typeCode: 'SORTING_CENTER' }, operatingStatus: 'ACTIVE' },
        include: { facilityType: true },
      });
    }
  }

  // 4. Xây dựng Chuỗi Trạm Dừng (Pipeline) linh hoạt theo đúng 4 Kịch Bản:
  const senderRegionId = senderWard?.province?.administrativeRegionId || sampleOrder.pickupAddress?.wardRelation?.province?.administrativeRegionId;
  const receiverRegionId = receiverWard?.province?.administrativeRegionId || sampleOrder.deliveryAddress?.wardRelation?.province?.administrativeRegionId;

  const isSameRegion = (senderRegionId && receiverRegionId && senderRegionId === receiverRegionId) ||
                       (scOrigin && scDest && scOrigin.id === scDest.id);

  let rawPipeline: (any | null)[] = [];

  // CASE 1: Cùng Phường/Xã (3 - 3) -> Giao nội bộ bưu cục
  if (senderWardCode && receiverWardCode && senderWardCode === receiverWardCode && (wsOrigin?.id === wsDest?.id)) {
    rawPipeline = [wsOrigin || wsDest];
  }
  // CASE 2: Khác Phường/Xã cùng Tỉnh/TP (3 - 2 - 3) -> Qua Kho Tổng Tỉnh
  else if (senderProvCode && receiverProvCode && senderProvCode === receiverProvCode) {
    rawPipeline = [wsOrigin, hubOrigin || hubDest, wsDest];
  }
  // CASE 3: Khác Tỉnh/TP cùng Miền (3 - 2 - 1 - 2 - 3) -> Qua 1 Tổng Kho Miền
  else if (isSameRegion) {
    rawPipeline = [wsOrigin, hubOrigin, scOrigin || scDest, hubDest, wsDest];
  }
  // CASE 4: Khác Miền (3 - 2 - 1 - 1 - 2 - 3) -> Qua 2 Tổng Kho Miền (Trục Bắc - Nam)
  else {
    rawPipeline = [wsOrigin, hubOrigin, scOrigin, scDest, hubDest, wsDest];
  }

  // Lọc bỏ null và các trạm trùng lặp liên tiếp trong pipeline
  const validPipeline: any[] = [];
  for (const node of rawPipeline) {
    if (node && (!validPipeline.length || validPipeline[validPipeline.length - 1].id !== node.id)) {
      validPipeline.push(node);
    }
  }

  return {
    validPipeline,
    wsOrigin,
    hubOrigin,
    scOrigin,
    wsDest,
    hubDest,
    scDest,
    senderProvCode,
    receiverProvCode,
    senderWardCode,
    receiverWardCode,
  };
}

export interface ResolveNextFacilityOptions {
  zoneCode?: string | null;
  facilityTypeCode?: string | null;
  facilityProvinceCode?: string | null;
  parentFacilityId?: string | null;
  dbClient?: { order: typeof prisma.order; facility: typeof prisma.facility };
}

export interface NextFacilityResolution {
  nextFacilityId: string | null;
  nextFacilityName: string | null;
  isLocalDelivery: boolean;
  isReturning: boolean;
  pipeline: any[];
}

const ORDER_ROUTING_INCLUDE = {
  service: { select: { serviceCode: true } },
  destinationFacility: {
    include: {
      address: true,
      facilityType: true,
      parentFacility: { include: { facilityType: true, parentFacility: true } },
    },
  },
  originFacility: {
    include: {
      address: true,
      facilityType: true,
      parentFacility: { include: { facilityType: true, parentFacility: true } },
    },
  },
  pickupAddress: {
    include: { wardRelation: { include: { province: { include: { administrativeRegion: true } } } } },
  },
  deliveryAddress: {
    include: { wardRelation: { include: { province: { include: { administrativeRegion: true } } } } },
  },
} as const;

/**
 * Resolves the SINGLE next-hop facility ID for an order currently at `currentFacilityId`.
 * Supports forward (3-2-1-1-2-3) and reverse RETURNING paths, and returns `nextFacilityId = null`
 * when the order is at its final delivery/return-to-shop station (or in a LOCAL zone).
 */
export async function resolveOrderNextFacilityId(
  orderInput: any,
  currentFacilityId: string | null | undefined,
  options: ResolveNextFacilityOptions = {}
): Promise<NextFacilityResolution> {
  const zCodeUpper = (options.zoneCode || '').toUpperCase();
  const isReturning = isStandardReturningOrder({
    status: orderInput?.status,
    serviceCode: orderInput?.service?.serviceCode ?? orderInput?.serviceCode ?? null,
  });

  if (zCodeUpper.includes('LOCAL')) {
    return {
      nextFacilityId: null,
      nextFacilityName: null,
      isLocalDelivery: true,
      isReturning,
      pipeline: [],
    };
  }

  let fullOrder = orderInput;
  const hasOriginDetails =
    !orderInput?.originFacilityId || Boolean(orderInput?.originFacility?.facilityType);
  const hasDestDetails =
    !orderInput?.destinationFacilityId || Boolean(orderInput?.destinationFacility?.facilityType);
  const hasRoutingRelations =
    Boolean(fullOrder) &&
    hasOriginDetails &&
    hasDestDetails &&
    ('pickupAddress' in (fullOrder || {})) &&
    ('deliveryAddress' in (fullOrder || {}));

  if (!hasRoutingRelations && orderInput?.id) {
    const db = options.dbClient ?? prisma;
    const loaded = await db.order.findUnique({
      where: { id: orderInput.id },
      include: ORDER_ROUTING_INCLUDE,
    });
    if (loaded) {
      fullOrder = orderInput?.status ? { ...loaded, status: orderInput.status } : loaded;
    }
  }

  if (!fullOrder || !currentFacilityId) {
    return {
      nextFacilityId: null,
      nextFacilityName: null,
      isLocalDelivery: false,
      isReturning,
      pipeline: [],
    };
  }

  const pipelineRes = await resolveOrderFacilityPipeline(fullOrder);
  const {
    validPipeline,
    wsOrigin,
    hubOrigin,
    scOrigin,
    wsDest,
    hubDest,
    scDest,
    senderProvCode,
    receiverProvCode,
  } = pipelineRes;

  const effectivePipeline = isReturning ? [...validPipeline].reverse() : validPipeline;

  if (effectivePipeline.length === 0) {
    return {
      nextFacilityId: null,
      nextFacilityName: null,
      isLocalDelivery: false,
      isReturning,
      pipeline: [],
    };
  }

  let currentIdx = effectivePipeline.findIndex((node) => node.id === currentFacilityId);

  // Fallback by facility tier & province when the exact facility ID is not in the nominal chain
  if (currentIdx === -1) {
    let facType = options.facilityTypeCode;
    let facProv = options.facilityProvinceCode;
    if (!facType) {
      const db = options.dbClient ?? prisma;
      const fac = await db.facility.findUnique({
        where: { id: currentFacilityId },
        include: { facilityType: true },
      });
      facType = fac?.facilityType?.typeCode;
      facProv = fac?.provinceCode;
    }

    if (facType === 'WARD_STATION' || facType === 'LAST_MILE_STATION' || facType === 'MICRO_HUB') {
      const targetWs = isReturning ? wsDest : wsOrigin;
      currentIdx = effectivePipeline.findIndex((p) => p.id === targetWs?.id);
    } else if (facType === 'PROVINCIAL_HUB') {
      const isAtOriginProv = facProv === senderProvCode;
      const isAtDestProv = facProv === receiverProvCode;
      const targetHub = isReturning
        ? isAtDestProv
          ? hubDest
          : hubOrigin
        : isAtOriginProv
          ? hubOrigin
          : hubDest;
      currentIdx = effectivePipeline.findIndex((p) => p.id === targetHub?.id);
    } else if (facType === 'SORTING_CENTER') {
      const targetSc = isReturning
        ? facProv === receiverProvCode
          ? scDest
          : scOrigin
        : facProv === receiverProvCode
          ? scDest
          : scOrigin;
      currentIdx = effectivePipeline.findIndex((p) => p.id === targetSc?.id);
    }
  }

  if (currentIdx === -1) {
    if (options.parentFacilityId && options.parentFacilityId !== currentFacilityId) {
      return {
        nextFacilityId: options.parentFacilityId,
        nextFacilityName: null,
        isLocalDelivery: false,
        isReturning,
        pipeline: effectivePipeline,
      };
    }
    return {
      nextFacilityId: null,
      nextFacilityName: null,
      isLocalDelivery: false,
      isReturning,
      pipeline: effectivePipeline,
    };
  }

  // Already at the final station in the pipeline (final ward delivery or return-to-shop origin station)
  if (currentIdx === effectivePipeline.length - 1) {
    return {
      nextFacilityId: null,
      nextFacilityName: null,
      isLocalDelivery: true,
      isReturning,
      pipeline: effectivePipeline,
    };
  }

  const nextNode = effectivePipeline[currentIdx + 1];
  if (!nextNode || nextNode.id === currentFacilityId) {
    return {
      nextFacilityId: null,
      nextFacilityName: null,
      isLocalDelivery: true,
      isReturning,
      pipeline: effectivePipeline,
    };
  }

  return {
    nextFacilityId: nextNode.id,
    nextFacilityName: nextNode.facilityName || null,
    isLocalDelivery: false,
    isReturning,
    pipeline: effectivePipeline,
  };
}
