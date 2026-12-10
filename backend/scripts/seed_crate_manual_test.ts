/**
 * Manual-test seed & cleanup script for Warehouse Crate Sorting (ZoneSortingTab).
 *
 * Usage:
 *   Seed 13 orders ready to scan at staff@velocity.vn's assigned facility:
 *     npx tsx scripts/seed_crate_manual_test.ts
 *
 *   Cleanup ALL batches created by this script (orders, packages, scans, exceptions, empty test totes, addresses):
 *     npx tsx scripts/seed_crate_manual_test.ts --cleanup
 *
 *   Cleanup a single batch by its timestamp tag (e.g. 1208103015):
 *     npx tsx scripts/seed_crate_manual_test.ts --cleanup=1208103015
 *
 * Safety:
 *   - Strictly restricted to local PostgreSQL (localhost / 127.0.0.1 / ::1).
 *   - Does NOT pre-create any ToteBag (preserves lazy crate creation).
 */
import dotenv from 'dotenv';
dotenv.config();

import {
  FeePayer,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  PickupType,
  StorageType,
} from '@prisma/client';
import { prisma } from '../src/config/prisma';
import { matchFacilityZoneByAdminHierarchy } from '../src/services/warehouse/zone-matcher.util';
import { cratePackingService } from '../src/services/warehouse/crate-packing.service';

const TAG_MARKER = '[MANUAL-TEST-CRATE]';
const ORDER_PREFIX = 'MT-';

interface TestOrderSpec {
  label: string;
  storageType: StorageType;
  weightKg: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  useColdChainService?: boolean;
  temperatureRequirement?: string | null;
  isFragile?: boolean;
  keepUpright?: boolean;
  placeOnTop?: boolean;
  useOtherZone?: boolean;
  note: string;
}

const TEST_SPECS: TestOrderSpec[] = [
  { label: 'T1', storageType: StorageType.NORMAL, weightKg: 5, lengthCm: 30, widthCm: 20, heightCm: 20, note: 'Thường 1 (tạo TH-001)' },
  { label: 'T2', storageType: StorageType.NORMAL, weightKg: 10, lengthCm: 30, widthCm: 30, heightCm: 20, note: 'Thường 2 (gộp TH-001 -> 15kg)' },
  { label: 'T3', storageType: StorageType.NORMAL, weightKg: 9, lengthCm: 20, widthCm: 20, heightCm: 20, note: 'Thường 3 (gộp TH-001 -> 24kg, auto-seal >=95%)' },
  { label: 'T4', storageType: StorageType.NORMAL, weightKg: 3, lengthCm: 20, widthCm: 20, heightCm: 10, note: 'Thường 4 (tạo TH-002 mới)' },
  { label: 'V1', storageType: StorageType.FRAGILE, weightKg: 2, lengthCm: 40, widthCm: 30, heightCm: 25, isFragile: true, note: 'Dễ vỡ 1 (tạo DV-001)' },
  { label: 'V2', storageType: StorageType.FRAGILE, weightKg: 1, lengthCm: 40, widthCm: 30, heightCm: 25, isFragile: true, note: 'Dễ vỡ 2 (vượt 70% thể tích -> DV-002)' },
  { label: 'L1', storageType: StorageType.FROZEN, weightKg: 3, lengthCm: 25, widthCm: 20, heightCm: 15, useColdChainService: true, temperatureRequirement: '-18°C', note: 'Đông lạnh COLD_CHAIN (tạo DL-001)' },
  { label: 'L2', storageType: StorageType.FROZEN, weightKg: 1, lengthCm: 20, widthCm: 15, heightCm: 10, useColdChainService: true, temperatureRequirement: '-18°C', isFragile: true, placeOnTop: true, note: 'Đông lạnh + dễ vỡ (placeOnTop)' },
  { label: 'X1', storageType: StorageType.NORMAL, weightKg: 4, lengthCm: 80, widthCm: 50, heightCm: 40, note: 'Quá khổ (80x50x40 -> 422 OVERSIZED)' },
  { label: 'X2', storageType: StorageType.NORMAL, weightKg: 30, lengthCm: 30, widthCm: 20, heightCm: 20, note: 'Quá nặng (30kg > 25kg -> 422 OVERWEIGHT)' },
  { label: 'U1', storageType: StorageType.NORMAL, weightKg: 2, lengthCm: 40, widthCm: 30, heightCm: 38, keepUpright: true, note: 'keepUpright=true, C=38>35 -> 422 OVERSIZED' },
  { label: 'U2', storageType: StorageType.NORMAL, weightKg: 2, lengthCm: 40, widthCm: 30, heightCm: 38, keepUpright: false, note: 'keepUpright=false -> xoay vừa sọt TH' },
  { label: 'Z1', storageType: StorageType.NORMAL, weightKg: 2, lengthCm: 20, widthCm: 20, heightCm: 10, useOtherZone: true, note: 'Địa chỉ giao ở zone KHÁC' },
];

function assertLocalDatabase(): { host: string; port: string; dbName: string } {
  const rawUrl = process.env.DATABASE_URL;
  if (!rawUrl) {
    console.error('❌ DATABASE_URL chưa được cấu hình trong .env');
    process.exit(1);
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    console.error('❌ DATABASE_URL không hợp lệ.');
    process.exit(1);
  }

  const host = parsed.hostname;
  const port = parsed.port || '5432';
  const dbName = parsed.pathname.replace(/^\//, '');
  console.log(`🔒 DATABASE_URL target: host=${host}, port=${port}, database=${dbName}`);

  const allowedHosts = new Set(['localhost', '127.0.0.1', '::1']);
  if (!allowedHosts.has(host.toLowerCase())) {
    console.error(
      `❌ TỪ CHỐI CHẠY: host "${host}" KHÔNG phải DB local (chỉ cho phép localhost / 127.0.0.1 / ::1).`
    );
    process.exit(1);
  }

  return { host, port, dbName };
}

function buildBatchTag(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  // Format: MMDDHHMMSS (10 chars) -> orderCode "MT-1208103015-T1" (16 chars <= 30)
  return (
    pad(now.getMonth() + 1) +
    pad(now.getDate()) +
    pad(now.getHours()) +
    pad(now.getMinutes()) +
    pad(now.getSeconds())
  );
}

interface ResolvedDeliveryTarget {
  zoneId: string;
  zoneCode: string;
  zoneName: string;
  wardCode: string | null;
  addressText: string;
  latitude: number;
  longitude: number;
  destinationFacilityId: string | null;
}

async function resolveTwoDistinctZoneTargets(
  currentFacility: {
    id: string;
    facilityCode: string;
    facilityName: string;
    provinceCode: string | null;
    province: { code: string; name: string; codeName: string | null; administrativeRegionId: number | null } | null;
    address: {
      wardCode: string | null;
      addressLine1: string;
      latitude: number;
      longitude: number;
      wardRelation: {
        code: string;
        name: string;
        provinceCode: string;
        province: { code: string; name: string; codeName: string | null; administrativeRegionId: number | null };
      } | null;
    } | null;
    facilityZones: Array<{
      id: string;
      facilityId: string;
      zoneCode: string;
      zoneName: string;
      zoneType: string;
    }>;
  }
): Promise<{
  pickupWardCode: string | null;
  pickupAddressText: string;
  pickupLat: number;
  pickupLng: number;
  zoneA: ResolvedDeliveryTarget;
  zoneB: ResolvedDeliveryTarget;
}> {
  const currentFacilityProvinceCode =
    currentFacility.provinceCode ||
    currentFacility.province?.code ||
    currentFacility.address?.wardRelation?.provinceCode ||
    '';
  const currentFacilityWardCode =
    currentFacility.address?.wardCode ||
    currentFacility.address?.wardRelation?.code ||
    '';

  const pickupLat = currentFacility.address?.latitude ?? 10.7769;
  const pickupLng = currentFacility.address?.longitude ?? 106.7009;
  const pickupAddressText =
    currentFacility.address?.addressLine1 || `Kho gửi ${currentFacility.facilityName}`;

  const evaluateCandidate = (opts: {
    wardCode: string | null;
    wardName: string;
    provinceCode: string | null;
    provinceName: string;
    provinceCodeName: string | null;
    regionId: number | null;
    destinationFacilityId: string | null;
    destinationFacilityProvinceCode?: string | null;
    lat: number;
    lng: number;
  }): ResolvedDeliveryTarget | null => {
    const destWardCode = opts.wardCode || undefined;
    const originWardCode = currentFacilityWardCode || undefined;
    const destProvinceCode = opts.provinceCode || opts.destinationFacilityProvinceCode || undefined;

    const isIntraWard = Boolean(
      (opts.destinationFacilityId && opts.destinationFacilityId === currentFacility.id) ||
        (currentFacilityWardCode && destWardCode && currentFacilityWardCode === destWardCode) ||
        (originWardCode && destWardCode && originWardCode === destWardCode)
    );
    const isIntraProvince = Boolean(
      (currentFacilityProvinceCode &&
        destProvinceCode &&
        currentFacilityProvinceCode === destProvinceCode) ||
        (opts.destinationFacilityProvinceCode &&
          currentFacilityProvinceCode &&
          opts.destinationFacilityProvinceCode === currentFacilityProvinceCode)
    );

    const matched = matchFacilityZoneByAdminHierarchy(currentFacility.facilityZones, {
      originWardCode,
      destWardCode,
      originProvinceCode: currentFacilityProvinceCode || undefined,
      destProvinceCode,
      destProvinceCodeName: opts.provinceCodeName || undefined,
      destRegionId: opts.regionId || undefined,
      isIntraWard,
      isIntraProvince,
      isReturnOrder: false,
      destProvinceName: opts.provinceName,
    });

    if (!matched) return null;

    return {
      zoneId: matched.id,
      zoneCode: matched.zoneCode,
      zoneName: matched.zoneName,
      wardCode: opts.wardCode,
      addressText: `${TAG_MARKER} ${opts.wardName}, ${opts.provinceName}`,
      latitude: opts.lat,
      longitude: opts.lng,
      destinationFacilityId: opts.destinationFacilityId,
    };
  };

  // Load sample wards across distinct provinces (plus current facility's ward if any)
  const wards = await prisma.ward.findMany({
    include: { province: true },
    orderBy: [{ provinceCode: 'asc' }, { code: 'asc' }],
    take: 400,
  });

  // Deduplicate by zoneId so we see every distinct zone reachable from real wards
  const byZoneId = new Map<string, ResolvedDeliveryTarget>();

  // Candidate 0: intra-ward / same facility
  if (currentFacility.address?.wardRelation) {
    const w = currentFacility.address.wardRelation;
    const c = evaluateCandidate({
      wardCode: w.code,
      wardName: w.name,
      provinceCode: w.province.code,
      provinceName: w.province.name,
      provinceCodeName: w.province.codeName,
      regionId: w.province.administrativeRegionId,
      destinationFacilityId: currentFacility.id,
      destinationFacilityProvinceCode: w.province.code,
      lat: pickupLat + 0.005,
      lng: pickupLng + 0.005,
    });
    if (c && !byZoneId.has(c.zoneId)) {
      byZoneId.set(c.zoneId, c);
    }
  } else {
    // Fallback same-facility candidate if facility address has no wardRelation
    const c = evaluateCandidate({
      wardCode: currentFacilityWardCode || null,
      wardName: 'Nội khu bưu cục',
      provinceCode: currentFacilityProvinceCode || null,
      provinceName: currentFacility.province?.name || 'TP. Hồ Chí Minh',
      provinceCodeName: currentFacility.province?.codeName || null,
      regionId: currentFacility.province?.administrativeRegionId || null,
      destinationFacilityId: currentFacility.id,
      destinationFacilityProvinceCode: currentFacilityProvinceCode || null,
      lat: pickupLat + 0.005,
      lng: pickupLng + 0.005,
    });
    if (c && !byZoneId.has(c.zoneId)) {
      byZoneId.set(c.zoneId, c);
    }
  }

  // Candidate 1..N: wards from same province (different ward) and other provinces
  const seenProvinceWithDiffWard = new Set<string>();
  for (const w of wards) {
    if (w.code === currentFacilityWardCode) continue;
    const key = w.provinceCode;
    if (seenProvinceWithDiffWard.has(key) && key !== currentFacilityProvinceCode) continue;
    seenProvinceWithDiffWard.add(key);

    const c = evaluateCandidate({
      wardCode: w.code,
      wardName: w.name,
      provinceCode: w.province.code,
      provinceName: w.province.name,
      provinceCodeName: w.province.codeName,
      regionId: w.province.administrativeRegionId,
      destinationFacilityId: null,
      lat: w.province.code === '01' ? 21.0285 : 10.78,
      lng: w.province.code === '01' ? 105.8542 : 106.71,
    });
    if (c && !byZoneId.has(c.zoneId)) {
      byZoneId.set(c.zoneId, c);
    }
  }

  // Filter out RETURN / RECEIVING zones if we have at least 2 operational shipping/sorting zones
  const allTargets = Array.from(byZoneId.values());
  const operationalTargets = allTargets.filter((t) => {
    const z = currentFacility.facilityZones.find((fz) => fz.id === t.zoneId);
    return z && z.zoneType !== 'RETURN' && z.zoneType !== 'RECEIVING';
  });

  const pool = operationalTargets.length >= 2 ? operationalTargets : allTargets;
  if (pool.length < 2) {
    throw new Error(
      `Kho "${currentFacility.facilityName}" (${currentFacility.facilityCode}) chỉ ánh xạ được ${pool.length} phân khu từ danh sách địa chỉ. Cần ít nhất 2 phân khu khác nhau để tạo đơn Z1.`
    );
  }

  // Prefer dispatch/shipping zone as Zone A (default tab in ZoneSortingTab) and local/second zone as Zone B
  const sortedPool = [...pool].sort((a, b) => {
    const score = (zCode: string) => {
      const u = zCode.toUpperCase();
      if (u.includes('PROVINCE-DISPATCH') || u.includes('INTER-HUB') || u.includes('DISPATCH')) return 0;
      if (u.includes('LOCAL') || u.includes('INTRA-PROVINCE')) return 1;
      return 2;
    };
    return score(a.zoneCode) - score(b.zoneCode) || a.zoneCode.localeCompare(b.zoneCode);
  });

  return {
    pickupWardCode: currentFacilityWardCode || null,
    pickupAddressText,
    pickupLat,
    pickupLng,
    zoneA: sortedPool[0],
    zoneB: sortedPool[1],
  };
}

async function runSeed() {
  const batchTag = buildBatchTag();

  // 1. Find staff@velocity.vn and assigned facility
  const staff = await prisma.staff.findFirst({
    where: {
      OR: [{ email: 'staff@velocity.vn' }, { user: { username: 'staff' } }],
    },
    include: {
      user: true,
      assignedFacility: {
        include: {
          province: true,
          address: {
            include: {
              wardRelation: { include: { province: true } },
            },
          },
          facilityZones: { orderBy: { zoneCode: 'asc' } },
        },
      },
    },
  });

  if (!staff || !staff.assignedFacility) {
    throw new Error(
      'Không tìm thấy tài khoản staff@velocity.vn hoặc tài khoản chưa được gán assignedFacilityId.'
    );
  }

  const facility = staff.assignedFacility;
  console.log(
    `🏢 Staff: ${staff.email} (username=${staff.user?.username}) → Kho: ${facility.facilityName} [${facility.facilityCode}]`
  );
  console.log(
    `   Phân khu hiện có: ${facility.facilityZones.map((z) => `${z.zoneCode} (${z.zoneType})`).join(', ')}`
  );

  // 2. Find default customer and services (STANDARD + COLD_CHAIN)
  const [customer, standardService, coldChainService] = await Promise.all([
    prisma.customer.findFirst({
      where: { OR: [{ email: 'customer@velocity.vn' }, { user: { username: 'customer' } }] },
    }),
    prisma.service.findFirst({ where: { serviceCode: 'STANDARD' } }),
    prisma.service.findFirst({ where: { serviceCode: 'COLD_CHAIN' } }),
  ]);

  const resolvedCustomer = customer || (await prisma.customer.findFirst());
  if (!resolvedCustomer) {
    throw new Error('Không tìm thấy Customer trong DB. Hãy chạy prisma db seed trước.');
  }
  if (!standardService || !coldChainService) {
    throw new Error(
      'Thiếu dịch vụ STANDARD hoặc COLD_CHAIN trong bảng services. Hãy chạy prisma db seed trước.'
    );
  }

  // 3. Resolve Zone A (for T1..U2) and Zone B (for Z1)
  const { pickupWardCode, pickupAddressText, pickupLat, pickupLng, zoneA, zoneB } =
    await resolveTwoDistinctZoneTargets(facility);

  console.log(`📦 Zone A (T1..U2): ${zoneA.zoneCode} — ${zoneA.zoneName} (${zoneA.addressText})`);
  console.log(`📦 Zone B (Z1)    : ${zoneB.zoneCode} — ${zoneB.zoneName} (${zoneB.addressText})`);

  // 4. Create dedicated test addresses (pickup + delivery Zone A + delivery Zone B)
  const [pickupAddr, deliveryAddrA, deliveryAddrB] = await Promise.all([
    prisma.address.create({
      data: {
        addressLine1: `${TAG_MARKER} [${batchTag}] Điểm gửi — ${pickupAddressText}`,
        wardCode: pickupWardCode,
        latitude: pickupLat,
        longitude: pickupLng,
      },
    }),
    prisma.address.create({
      data: {
        addressLine1: `${zoneA.addressText} [${batchTag}-ZA]`,
        wardCode: zoneA.wardCode,
        latitude: zoneA.latitude,
        longitude: zoneA.longitude,
      },
    }),
    prisma.address.create({
      data: {
        addressLine1: `${zoneB.addressText} [${batchTag}-ZB]`,
        wardCode: zoneB.wardCode,
        latitude: zoneB.latitude,
        longitude: zoneB.longitude,
      },
    }),
  ]);

  // 5. Create 13 orders ready for assign-zone (NO totes pre-created!)
  const rows: Array<{
    label: string;
    orderCode: string;
    storageType: string;
    weight: string;
    dims: string;
    expectedZone: string;
    note: string;
  }> = [];

  for (const spec of TEST_SPECS) {
    const orderCode = `${ORDER_PREFIX}${batchTag}-${spec.label}`;
    const packageCode = `PKG-${orderCode}`;
    const target = spec.useOtherZone ? zoneB : zoneA;
    const deliveryAddr = spec.useOtherZone ? deliveryAddrB : deliveryAddrA;
    const volumeM3 = Number(
      ((spec.lengthCm * spec.widthCm * spec.heightCm) / 1_000_000).toFixed(4)
    );

    await prisma.order.create({
      data: {
        orderCode,
        customerId: resolvedCustomer.id,
        serviceId: spec.useColdChainService ? coldChainService.id : standardService.id,
        status: OrderStatus.ARRIVED_ORIGIN_FACILITY,
        pickupType: PickupType.DROP_OFF,
        pickupAddressId: pickupAddr.id,
        pickupAddressText: pickupAddr.addressLine1,
        pickupLatitude: pickupLat,
        pickupLongitude: pickupLng,
        deliveryAddressId: deliveryAddr.id,
        deliveryAddressText: deliveryAddr.addressLine1,
        deliveryLatitude: target.latitude,
        deliveryLongitude: target.longitude,
        receiverName: `${TAG_MARKER} ${spec.label} (${batchTag})`,
        receiverPhone: '0909000111',
        originFacilityId: facility.id,
        destinationFacilityId: target.destinationFacilityId,
        estimatedShippingFee: 25000,
        estimatedInsuranceFee: 0,
        estimatedCodAmount: 0,
        createdBy: staff.userId,
        updatedBy: staff.userId,
        package: {
          create: {
            packageCode,
            description: `${TAG_MARKER} ${spec.label} — ${spec.note}`,
            weight: spec.weightKg,
            length: spec.lengthCm,
            width: spec.widthCm,
            height: spec.heightCm,
            volume: volumeM3,
            isFragile: spec.isFragile ?? false,
            temperatureRequirement: spec.temperatureRequirement ?? null,
            storageType: spec.storageType,
            keepUpright: spec.keepUpright ?? false,
            placeOnTop: spec.placeOnTop ?? false,
            currentFacilityId: facility.id,
            currentZoneId: null,
          },
        },
        payment: {
          create: {
            finalShippingFee: 25000,
            finalInsuranceFee: 0,
            finalCodAmount: 0,
            feePayer: FeePayer.SENDER,
            paymentMethod: PaymentMethod.CASH,
            paymentStatus: PaymentStatus.PAID,
          },
        },
        statusHistory: {
          create: [
            {
              status: OrderStatus.CREATED,
              changedByUserId: staff.userId,
              reason: `${TAG_MARKER} Tạo đơn test phân loại sọt (${spec.label})`,
            },
            {
              status: OrderStatus.ARRIVED_ORIGIN_FACILITY,
              changedByUserId: staff.userId,
              reason: `${TAG_MARKER} Đã về kho ${facility.facilityName} — sẵn sàng quét phân loại`,
            },
          ],
        },
      },
    });

    rows.push({
      label: spec.label,
      orderCode,
      storageType: spec.storageType + (spec.placeOnTop ? ' + top' : ''),
      weight: `${spec.weightKg}kg`,
      dims: `${spec.lengthCm}x${spec.widthCm}x${spec.heightCm}`,
      expectedZone: target.zoneCode,
      note: spec.note,
    });
  }

  console.log(`\n✅ Đã tạo thành công 13 đơn sẵn sàng quét phân loại (batch=${batchTag}, KHÔNG tạo sẵn sọt):\n`);
  const header = `${'Mã'.padEnd(4)} | ${'Mã đơn thật (gõ vào ô quét)'.padEnd(27)} | ${'Loại'.padEnd(13)} | ${'Nặng'.padEnd(5)} | ${'D×R×C (cm)'.padEnd(10)} | ${'Zone đích'.padEnd(25)} | Ghi chú`;
  console.log(header);
  console.log('-'.repeat(header.length + 18));
  for (const r of rows) {
    console.log(
      `${r.label.padEnd(4)} | ${r.orderCode.padEnd(27)} | ${r.storageType.padEnd(13)} | ${r.weight.padEnd(5)} | ${r.dims.padEnd(10)} | ${r.expectedZone.padEnd(25)} | ${r.note}`
    );
  }
  console.log(
    `\n🧹 Khi test xong, chạy dọn dẹp batch này:\n   npx tsx scripts/seed_crate_manual_test.ts --cleanup=${batchTag}`
  );
  console.log(`   Hoặc dọn toàn bộ các batch manual test:\n   npx tsx scripts/seed_crate_manual_test.ts --cleanup`);
}

async function runCleanup(batchTagFilter?: string) {
  const codePrefix = batchTagFilter ? `${ORDER_PREFIX}${batchTagFilter}-` : ORDER_PREFIX;
  console.log(
    `🧹 Bắt đầu dọn dẹp dữ liệu manual test (${batchTagFilter ? `batch=${batchTagFilter}` : 'TẤT CẢ các batch'})...`
  );

  // 1. Find all orders created by this script
  const orders = await prisma.order.findMany({
    where: {
      orderCode: { startsWith: codePrefix },
      receiverName: { startsWith: TAG_MARKER },
    },
    include: {
      package: { select: { id: true, packageCode: true } },
    },
  });

  const orderIds = orders.map((o) => o.id);
  const packageIds = orders.map((o) => o.package?.id).filter((id): id is string => Boolean(id));
  const addressIds = Array.from(
    new Set(
      orders
        .flatMap((o) => [o.pickupAddressId, o.deliveryAddressId])
        .filter((id): id is string => Boolean(id))
    )
  );

  // 2. Find all WarehouseScans linked to those packages to identify affected totes
  const scans = packageIds.length
    ? await prisma.warehouseScan.findMany({
        where: { packageId: { in: packageIds } },
        select: { id: true, toteBagId: true },
      })
    : [];

  const scanIds = scans.map((s) => s.id);
  const candidateToteIds = Array.from(
    new Set(scans.map((s) => s.toteBagId).filter((id): id is string => Boolean(id)))
  );

  // 3. Delete PackingExceptions related to these orders/packages/rawCodes
  const exceptionWhere: any[] = [];
  if (orderIds.length > 0) exceptionWhere.push({ orderId: { in: orderIds } });
  if (packageIds.length > 0) exceptionWhere.push({ packageId: { in: packageIds } });
  exceptionWhere.push({ rawCode: { startsWith: codePrefix } });
  exceptionWhere.push({ rawCode: { startsWith: `PKG-${codePrefix}` } });

  const deletedExceptions = await prisma.packingException.deleteMany({
    where: { OR: exceptionWhere },
  });

  // 4. Delete ShipmentPackages & WarehouseScans of test packages
  const deletedShipmentPkgs = packageIds.length
    ? await prisma.shipmentPackage.deleteMany({ where: { packageId: { in: packageIds } } })
    : { count: 0 };

  const deletedScans = scanIds.length
    ? await prisma.warehouseScan.deleteMany({ where: { id: { in: scanIds } } })
    : { count: 0 };

  // 5. Inspect each affected ToteBag:
  //    - If NO remaining WarehouseScans exist for that tote -> delete ToteBag (and reset counter if zone+type has 0 totes left)
  //    - If other real scans remain -> preserve ToteBag and recalculate its load accurately
  let deletedTotesCount = 0;
  let recalculatedTotesCount = 0;
  const affectedCounterKeys = new Map<string, { facilityId: string; zoneCode: string; storageType: StorageType }>();

  for (const toteId of candidateToteIds) {
    const tote = await prisma.toteBag.findUnique({ where: { id: toteId } });
    if (!tote) continue;

    const remainingScans = await prisma.warehouseScan.count({
      where: { toteBagId: toteId },
    });

    if (remainingScans === 0) {
      await prisma.toteBag.delete({ where: { id: toteId } });
      deletedTotesCount++;
      if (tote.facilityId) {
        affectedCounterKeys.set(
          `${tote.facilityId}|${tote.zoneCode}|${tote.storageType}`,
          { facilityId: tote.facilityId, zoneCode: tote.zoneCode, storageType: tote.storageType }
        );
      }
    } else {
      await cratePackingService.recalculateToteLoad(toteId, { apply: true });
      recalculatedTotesCount++;
    }
  }

  // Reset ToteCodeCounter ONLY if 0 totes remain for that (facilityId, zoneCode, storageType)
  let resetCountersCount = 0;
  for (const key of affectedCounterKeys.values()) {
    const remainingTotes = await prisma.toteBag.count({
      where: {
        facilityId: key.facilityId,
        zoneCode: key.zoneCode,
        storageType: key.storageType,
      },
    });
    if (remainingTotes === 0) {
      const res = await prisma.toteCodeCounter.deleteMany({
        where: {
          facilityId: key.facilityId,
          zoneCode: key.zoneCode,
          storageType: key.storageType,
        },
      });
      resetCountersCount += res.count;
    }
  }

  // 6. Explicitly delete child rows then Orders (OrderPayment does not cascade)
  if (orderIds.length > 0) {
    await prisma.orderPayment.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.routeStop.deleteMany({ where: { orderId: { in: orderIds } } });
  }
  if (packageIds.length > 0) {
    await prisma.package.deleteMany({ where: { id: { in: packageIds } } });
  }
  const deletedOrders = orderIds.length
    ? await prisma.order.deleteMany({ where: { id: { in: orderIds } } })
    : { count: 0 };

  // 7. Delete test Addresses created by this script (only if unused by any remaining order)
  const taggedAddresses = await prisma.address.findMany({
    where: {
      OR: [
        ...(addressIds.length > 0 ? [{ id: { in: addressIds } }] : []),
        {
          addressLine1: batchTagFilter
            ? { contains: `[${batchTagFilter}` }
            : { startsWith: TAG_MARKER },
        },
      ],
    },
    select: { id: true },
  });

  let deletedAddressesCount = 0;
  for (const addr of taggedAddresses) {
    const inUseCount = await prisma.order.count({
      where: { OR: [{ pickupAddressId: addr.id }, { deliveryAddressId: addr.id }] },
    });
    if (inUseCount === 0) {
      await prisma.address.delete({ where: { id: addr.id } });
      deletedAddressesCount++;
    }
  }

  // 8. Delete empty legacy OPEN totes (`TOTE-*`) that have zero warehouse scans (never touch totes with items)
  const deletedEmptyLegacyTotes = await prisma.toteBag.deleteMany({
    where: {
      toteCode: { startsWith: 'TOTE-' },
      status: 'OPEN',
      warehouseScans: { none: {} },
    },
  });

  console.log('✅ Dọn dẹp hoàn tất:');
  console.log(`   - Đơn hàng (Order + Package + Payment + History): ${deletedOrders.count}`);
  console.log(`   - Lượt quét kho (WarehouseScan): ${deletedScans.count}`);
  console.log(`   - Liên kết chuyến (ShipmentPackage): ${deletedShipmentPkgs.count}`);
  console.log(`   - Ngoại lệ đóng gói (PackingException): ${deletedExceptions.count}`);
  console.log(`   - Sọt rỗng do test tạo đã xóa (ToteBag): ${deletedTotesCount}`);
  if (recalculatedTotesCount > 0) {
    console.log(`   - Sọt dùng chung với đơn khác (đã tính lại tải): ${recalculatedTotesCount}`);
  }
  console.log(`   - Sọt legacy rỗng (TOTE-*, OPEN, 0 kiện) đã xóa: ${deletedEmptyLegacyTotes.count}`);
  console.log(`   - Bộ đếm mã sọt đặt lại (khi hết sọt): ${resetCountersCount}`);
  console.log(`   - Địa chỉ test đã xóa (Address): ${deletedAddressesCount}`);
}

async function main() {
  assertLocalDatabase();

  const cleanupArg = process.argv.find((a) => a === '--cleanup' || a.startsWith('--cleanup='));
  if (cleanupArg) {
    const batchTag = cleanupArg.includes('=') ? cleanupArg.split('=')[1].trim() : undefined;
    await runCleanup(batchTag || undefined);
  } else {
    await runSeed();
  }
}

main()
  .catch((err) => {
    console.error('❌ Lỗi khi chạy seed_crate_manual_test:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
