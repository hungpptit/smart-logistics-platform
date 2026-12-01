import { prisma } from '../../config/prisma';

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
