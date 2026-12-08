/**
 * Real-DB Integration & Concurrency Test Suite for Step 2:
 * Warehouse Crate Packing, Lazy Tote Creation, Concurrency Locking, Exceptions, Re-scan Transfer,
 * Frozen Overdue Alert, and Tote Load Reconciliation.
 */
import assert from 'node:assert/strict';
import {
  CustomerType,
  FacilityStatus,
  FacilityZoneType,
  FeePayer,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  PickupType,
  StorageType,
  ToteStatus,
} from '@prisma/client';
import { prisma } from '../src/config/prisma';
import { OrderService } from '../src/services/order.service';
import { cratePackingService } from '../src/services/warehouse/crate-packing.service';
import { BadRequestException, NotFoundException } from '../src/middlewares/error.middleware';

async function expectThrows(
  fn: () => Promise<any>,
  ErrorClass: new (...args: any[]) => Error,
  label: string
) {
  try {
    await fn();
    throw new Error(`[${label}] Kỳ vọng ném lỗi ${ErrorClass.name} nhưng thành công`);
  } catch (err: any) {
    if (!(err instanceof ErrorClass)) {
      throw new Error(
        `[${label}] Kỳ vọng ${ErrorClass.name}, nhận ${err?.constructor?.name}: ${err?.message}`
      );
    }
  }
}

async function main() {
  const runTag = `WH2_${Date.now().toString().slice(-6)}`;
  const orderService = new OrderService();

  const createdOrderIds: string[] = [];
  const createdAddressIds: string[] = [];
  let testFacilityId = '';
  let testFacilityBId = '';
  let testCustomerId = '';
  let testCustomerUserId = '';
  let testStaffUserId = '';

  try {
    const [wardType, standardService, coldService, staffRole, customerRole] = await Promise.all([
      prisma.facilityType.findFirstOrThrow({ where: { typeCode: 'WARD_STATION' } }),
      prisma.service.findFirstOrThrow({ where: { serviceCode: 'STANDARD' } }),
      prisma.service.findFirstOrThrow({ where: { serviceCode: 'COLD_CHAIN' } }),
      prisma.role.findFirstOrThrow({ where: { roleCode: 'STAFF' } }),
      prisma.role.findFirstOrThrow({ where: { roleCode: 'CUSTOMER' } }),
    ]);

    const addr = await prisma.address.create({
      data: { addressLine1: `100 Test ${runTag}`, latitude: 10.85, longitude: 106.78 },
    });
    createdAddressIds.push(addr.id);

    const fac = await prisma.facility.create({
      data: {
        facilityCode: `HCM-TD-${runTag}`,
        facilityName: `Bưu cục Test Thủ Đức ${runTag}`,
        facilityTypeId: wardType.id,
        addressId: addr.id,
        operatingStatus: FacilityStatus.ACTIVE,
        openedAt: new Date(),
      },
    });
    testFacilityId = fac.id;

    const [zoneRec, zoneLocal, zoneDispatch, zoneReturn] = await Promise.all([
      prisma.facilityZone.create({
        data: { facilityId: fac.id, zoneCode: 'ZONE-W-REC', zoneName: 'Tiếp nhận', zoneType: FacilityZoneType.RECEIVING, capacity: 500 },
      }),
      prisma.facilityZone.create({
        data: { facilityId: fac.id, zoneCode: 'ZONE-W-LOCAL', zoneName: 'Nội phường', zoneType: FacilityZoneType.SORTING, capacity: 500 },
      }),
      prisma.facilityZone.create({
        data: { facilityId: fac.id, zoneCode: 'ZONE-W-PROVINCE-DISPATCH', zoneName: 'Đi kho tỉnh', zoneType: FacilityZoneType.SHIPPING, capacity: 500 },
      }),
      prisma.facilityZone.create({
        data: { facilityId: fac.id, zoneCode: 'ZONE-W-RETURN', zoneName: 'Chuyển hoàn', zoneType: FacilityZoneType.RETURN, capacity: 300 },
      }),
    ]);

    const staffUser = await prisma.user.create({
      data: {
        username: `staff_${runTag.toLowerCase()}`,
        passwordHash: 'hash',
        roleId: staffRole.id,
        staff: {
          create: {
            employeeCode: `EMP_${runTag}`,
            fullName: 'NV Kho Test',
            phone: '0901000001',
            position: 'Kho',
            assignedFacilityId: fac.id,
          },
        },
      },
    });
    testStaffUserId = staffUser.id;

    const custUser = await prisma.user.create({
      data: {
        username: `cust_${runTag.toLowerCase()}`,
        passwordHash: 'hash',
        roleId: customerRole.id,
        customer: {
          create: {
            customerCode: `CUS_${runTag}`,
            fullName: 'Khách Test',
            phone: '0902000002',
            customerType: CustomerType.INDIVIDUAL,
          },
        },
      },
      include: { customer: true },
    });
    testCustomerUserId = custUser.id;
    testCustomerId = custUser.customer!.id;

    const createOrderWithPkg = async (opts: {
      suffix: string;
      weight: number;
      length: number;
      width: number;
      height: number;
      storageType?: StorageType | null;
      isFragile?: boolean;
      keepUpright?: boolean;
      temperatureRequirement?: string | null;
      isColdService?: boolean;
      isIntraWard?: boolean;
    }) => {
      const code = `ORD-${runTag}-${opts.suffix}`;
      const order = await prisma.order.create({
        data: {
          orderCode: code,
          customerId: testCustomerId,
          serviceId: opts.isColdService ? coldService.id : standardService.id,
          status: OrderStatus.PICKED_UP,
          pickupType: PickupType.DROP_OFF,
          pickupAddressId: addr.id,
          pickupAddressText: addr.addressLine1,
          pickupLatitude: 10.85,
          pickupLongitude: 106.78,
          deliveryAddressId: addr.id,
          deliveryAddressText: addr.addressLine1,
          deliveryLatitude: 10.85,
          deliveryLongitude: 106.78,
          receiverName: 'Người nhận',
          receiverPhone: '0903000003',
          originFacilityId: fac.id,
          destinationFacilityId: opts.isIntraWard === false ? null : fac.id,
          package: {
            create: {
              packageCode: `${code}-PKG-01`,
              weight: opts.weight,
              length: opts.length,
              width: opts.width,
              height: opts.height,
              volume: (opts.length * opts.width * opts.height) / 1_000_000,
              isFragile: opts.isFragile ?? false,
              temperatureRequirement: opts.temperatureRequirement ?? null,
              storageType: opts.storageType === undefined ? null : opts.storageType,
              keepUpright: opts.keepUpright ?? false,
            },
          },
          payment: {
            create: {
              finalShippingFee: 20000,
              finalInsuranceFee: 0,
              finalCodAmount: 0,
              feePayer: FeePayer.SENDER,
              paymentMethod: PaymentMethod.CASH,
              paymentStatus: PaymentStatus.PAID,
            },
          },
        },
        include: { package: true },
      });
      createdOrderIds.push(order.id);
      return order;
    };

    // 1. Lazy creation: getZoneTotes MUST return 0 totes initially (no auto-created OPEN totes)
    const initialZoneTotes = await orderService.getZoneTotes(fac.id);
    assert.equal(initialZoneTotes.length, 4);
    for (const z of initialZoneTotes) {
      assert.equal(z.totes.length, 0, `Zone ${z.zoneCode} phải chưa có sọt trước khi quét`);
    }
    console.log('✅ [1] Lazy creation verified: getZoneTotes does NOT pre-create totes.');

    // 2. Backwards compatibility: client sends fake legacy toteCode & wrong zoneId -> backend ignores both!
    const ordNorm = await createOrderWithPkg({
      suffix: 'NORM1',
      weight: 5,
      length: 30,
      width: 20,
      height: 15,
      storageType: StorageType.NORMAL,
      isIntraWard: true,
    });
    const resNorm: any = await orderService.assignPackageToZone(
      ordNorm.orderCode,
      zoneRec.id, // client passed RECEIVING zone by mistake; backend MUST pick ZONE-W-LOCAL!
      staffUser.id,
      'TOTE-FAKE-LEGACY-999' // client passed fake legacy toteCode; backend MUST ignore!
    );
    assert.equal(resNorm.isException, false);
    assert.equal(resNorm.zoneCode, 'ZONE-W-LOCAL');
    assert.equal(resNorm.storageType, 'NORMAL');
    assert.equal(resNorm.shortCode, 'TH-001');
    assert.equal(resNorm.instruction, 'Bỏ vào sọt TH-001.');
    assert.ok(resNorm.toteCode.endsWith('-ZONE-W-LOCAL-TH-001'), `Got toteCode=${resNorm.toteCode}`);
    assert.equal(resNorm.crateLoad.currentWeightKg, 5);
    console.log('✅ [2] Backwards compatibility & backend authoritative zone/crate selection verified.');

    // 3. Frozen + Fragile -> DL-001 with placeOnTop=true; Fragile -> DV-001
    const ordFrozFrag = await createOrderWithPkg({
      suffix: 'DL1',
      weight: 4,
      length: 25,
      width: 20,
      height: 15,
      isFragile: true,
      isColdService: true,
    });
    const ordFrag = await createOrderWithPkg({
      suffix: 'DV1',
      weight: 3,
      length: 25,
      width: 20,
      height: 15,
      isFragile: true,
    });
    const resDL: any = await orderService.assignPackageToZone(ordFrozFrag.orderCode, undefined, staffUser.id, undefined, undefined, fac.id);
    const resDV: any = await orderService.assignPackageToZone(ordFrag.orderCode, undefined, staffUser.id, undefined, undefined, fac.id);
    assert.equal(resDL.shortCode, 'DL-001');
    assert.equal(resDL.storageType, 'FROZEN');
    assert.equal(resDL.placeOnTop, true);
    assert.equal(resDV.shortCode, 'DV-001');
    assert.equal(resDV.storageType, 'FRAGILE');
    console.log('✅ [3] 3-type crate separation (TH/DV/DL) & FROZEN+FRAGILE placeOnTop verified.');

    // 4. Concurrency test (parallel scans into SAME facility + zone + storageType):
    //    4a) 2 parallel scans of 10 kg into ZONE-W-PROVINCE-DISPATCH (0 existing totes) -> ONLY 1 tote TH-001 (20 kg)!
    const ordC1 = await createOrderWithPkg({ suffix: 'C1', weight: 10, length: 20, width: 20, height: 15, storageType: StorageType.NORMAL, isIntraWard: false });
    const ordC2 = await createOrderWithPkg({ suffix: 'C2', weight: 10, length: 20, width: 20, height: 15, storageType: StorageType.NORMAL, isIntraWard: false });
    // Ensure inter-ward (originWard != destWard or destFacilityId != fac.id): note createOrderWithPkg sets same addr, so give delivery a different address
    const farAddr = await prisma.address.create({ data: { addressLine1: `Far ${runTag}`, latitude: 21.02, longitude: 105.85 } });
    createdAddressIds.push(farAddr.id);
    // For concurrency test, use FRAGILE in ZONE-W-LOCAL with 0 open totes? DV-001 exists, so let's seal DV-001 first (also tests sealToteBag does NOT create DV-002!)
    const sealDV = await orderService.sealToteBag(resDV.toteCode);
    assert.equal(sealDV.nextToteCode, null, 'sealToteBag KHÔNG được tự tạo sọt OPEN mới');
    const dvOpenAfterSeal = await prisma.toteBag.count({
      where: { facilityId: fac.id, zoneCode: 'ZONE-W-LOCAL', storageType: StorageType.FRAGILE, status: ToteStatus.OPEN },
    });
    assert.equal(dvOpenAfterSeal, 0, 'Sau khi seal DV-001 phải còn 0 sọt FRAGILE OPEN');

    // Now scan 3 FRAGILE packages (12 kg each, max 25 kg/crate) in PARALLEL with 0 open FRAGILE totes!
    // Expected: 2 packages pack into DV-002 (24 kg >= 95%*25=23.75 -> auto SEALED!), 3rd creates DV-003 (12 kg OPEN)!
    const ordPar1 = await createOrderWithPkg({ suffix: 'P1', weight: 12, length: 20, width: 20, height: 15, storageType: StorageType.FRAGILE });
    const ordPar2 = await createOrderWithPkg({ suffix: 'P2', weight: 12, length: 20, width: 20, height: 15, storageType: StorageType.FRAGILE });
    const ordPar3 = await createOrderWithPkg({ suffix: 'P3', weight: 12, length: 20, width: 20, height: 15, storageType: StorageType.FRAGILE });

    const parallelResults = await Promise.all([
      orderService.assignPackageToZone(ordPar1.orderCode, undefined, staffUser.id, undefined, undefined, fac.id),
      orderService.assignPackageToZone(ordPar2.orderCode, undefined, staffUser.id, undefined, undefined, fac.id),
      orderService.assignPackageToZone(ordPar3.orderCode, undefined, staffUser.id, undefined, undefined, fac.id),
    ]);

    assert.equal(parallelResults.every((r: any) => !r.isException), true);
    const fragileTotes = await prisma.toteBag.findMany({
      where: { facilityId: fac.id, zoneCode: 'ZONE-W-LOCAL', storageType: StorageType.FRAGILE },
      orderBy: { toteCode: 'asc' },
    });
    // DV-001 (sealed earlier, 3kg), DV-002 (24kg auto-sealed), DV-003 (12kg OPEN)
    assert.equal(fragileTotes.length, 3, `Expected 3 FRAGILE totes (DV-001..003), got ${fragileTotes.map((t) => t.toteCode)}`);
    const dv2 = fragileTotes.find((t) => t.toteCode.endsWith('-DV-002'))!;
    const dv3 = fragileTotes.find((t) => t.toteCode.endsWith('-DV-003'))!;
    assert.equal(Number(dv2.currentWeightKg), 24, 'DV-002 phải có đúng 24 kg (không vượt 25 kg)');
    assert.equal(dv2.status, ToteStatus.SEALED, 'DV-002 đạt 24/25 = 96% >= 95% phải tự SEALED');
    assert.equal(Number(dv3.currentWeightKg), 12, 'DV-003 phải có đúng 12 kg');
    assert.equal(dv3.status, ToteStatus.OPEN, 'DV-003 phải đang OPEN');
    console.log('✅ [4] Concurrency test (3 parallel scans with 0 open totes) passed: zero duplicate totes, no overflow, exact auto-seal.');

    // 5. Re-scan into SEALED tote MUST be blocked; re-scan moving from OPEN legacy tote subtracts old load & adds new load!
    await expectThrows(
      () => orderService.assignPackageToZone(ordFrag.orderCode, undefined, staffUser.id, undefined, undefined, fac.id),
      BadRequestException,
      'Quét lại kiện trong sọt đã SEALED phải bị chặn'
    );

    // Put ordC1 into a legacy OPEN tote, then scan via new flow -> must move cleanly & subtract old tote weight to 0!
    const legacyTote = await prisma.toteBag.create({
      data: {
        toteCode: `TOTE-${runTag}-ZONE-W-REC-001`,
        zoneCode: zoneRec.zoneCode,
        facilityId: fac.id,
        storageType: StorageType.NORMAL,
        status: ToteStatus.OPEN,
        currentWeightKg: 10,
        currentVolumeCm3: 6000,
      },
    });
    await prisma.warehouseScan.create({
      data: {
        facilityId: fac.id,
        packageId: ordC1.package!.id,
        toteBagId: legacyTote.id,
        scannedBy: staffUser.id,
      },
    });
    await orderService.assignPackageToZone(ordC1.orderCode, undefined, staffUser.id, undefined, undefined, fac.id);
    const refreshedLegacy = await prisma.toteBag.findUniqueOrThrow({ where: { id: legacyTote.id } });
    assert.equal(Number(refreshedLegacy.currentWeightKg), 0, 'Sọt cũ phải bị trừ tải về 0 kg sau khi chuyển');
    assert.equal(Number(refreshedLegacy.currentVolumeCm3), 0, 'Sọt cũ phải bị trừ thể tích về 0 cm³ sau khi chuyển');
    console.log('✅ [5] Sealed-tote block & atomic transfer load subtraction verified.');

    // 6. Exception handling + Deduplication (A4): oversized package scanned twice -> 1 row with occurrenceCount = 2!
    const ordBig = await createOrderWithPkg({
      suffix: 'BIG',
      weight: 8,
      length: 75,
      width: 50,
      height: 45,
      storageType: StorageType.NORMAL,
    });
    const bigRes1: any = await orderService.assignPackageToZone(ordBig.orderCode, undefined, staffUser.id, undefined, undefined, fac.id);
    assert.equal(bigRes1.isException, true);
    assert.equal(bigRes1.exception.reasonCode, 'OVERSIZED');
    assert.equal(bigRes1.exception.occurrenceCount, 1);
    const bigOrderAfter = await prisma.order.findUniqueOrThrow({ where: { id: ordBig.id }, include: { package: true } });
    assert.equal(bigOrderAfter.status, OrderStatus.PICKED_UP, 'Đơn ngoại lệ KHÔNG được đổi status sang AT_HUB');
    assert.equal(bigOrderAfter.package?.currentZoneId, null, 'Kiện ngoại lệ KHÔNG được đổi currentZoneId');

    // Scan same oversized package a 2nd time -> MUST update existing unresolved row (occurrenceCount = 2), NOT create duplicate
    const bigRes2: any = await orderService.assignPackageToZone(ordBig.orderCode, undefined, staffUser.id, undefined, undefined, fac.id);
    assert.equal(bigRes2.isException, true);
    assert.equal(bigRes2.exception.id, bigRes1.exception.id, 'Quét trùng ngoại lệ phải cập nhật bản ghi cũ, không tạo mới');
    assert.equal(bigRes2.exception.occurrenceCount, 2, 'occurrenceCount phải tăng lên 2');

    // Non-existent code -> records NOT_FOUND exception & throws NotFoundException
    await expectThrows(
      () => orderService.assignPackageToZone(`ORD-NO-EXIST-${runTag}`, undefined, staffUser.id, undefined, undefined, fac.id),
      NotFoundException,
      'Mã không tồn tại phải báo 404'
    );
    const exceptionsList = await cratePackingService.getPackingExceptions(fac.id, false);
    const bigRows = exceptionsList.filter((e) => e.reasonCode === 'OVERSIZED' && e.orderId === ordBig.id);
    assert.equal(bigRows.length, 1, 'Chỉ có đúng 1 bản ghi ngoại lệ chưa resolved cho cùng rawCode + reasonCode');
    assert.equal(bigRows[0].occurrenceCount, 2);
    assert.ok(exceptionsList.some((e) => e.reasonCode === 'NOT_FOUND' && e.rawCode === `ORD-NO-EXIST-${runTag}`));
    console.log('✅ [6] Packing exceptions (OVERSIZED + NOT_FOUND + dedup occurrenceCount=2) & immutability verified.');

    // 7. Frozen crate overdue alert (> 15 min) + Anti-spam frozenAlertSentAt (A2)
    await prisma.toteBag.update({
      where: { id: resDL.toteId },
      data: { openedAt: new Date(Date.now() - 20 * 60 * 1000), frozenAlertSentAt: null },
    });
    const frozenAlerts1 = await cratePackingService.getFrozenCrateAlerts(fac.id, false);
    assert.equal(frozenAlerts1.alerts.length, 1);
    assert.equal(frozenAlerts1.newlyEmittedCount, 1, 'Lần đầu vượt ngưỡng phải claim & phát 1 lần');
    assert.equal(frozenAlerts1.alerts[0].shortCode, 'DL-001');
    assert.ok(frozenAlerts1.alerts[0].openMinutes >= 20);

    // 2nd call MUST still return overdue alert in payload, but newlyEmittedCount = 0 (anti-spam!)
    const frozenAlerts2 = await cratePackingService.getFrozenCrateAlerts(fac.id, false);
    assert.equal(frozenAlerts2.alerts.length, 1, 'API vẫn trả cảnh báo quá hạn');
    assert.equal(frozenAlerts2.newlyEmittedCount, 0, 'KHÔNG phát Socket.IO lần 2 khi frozenAlertSentAt đã có');
    const dlAfterAlert = await prisma.toteBag.findUniqueOrThrow({ where: { id: resDL.toteId } });
    assert.ok(dlAfterAlert.frozenAlertSentAt !== null, 'frozenAlertSentAt phải được lưu');
    console.log('✅ [7] Frozen crate overdue alert + anti-spam frozenAlertSentAt verified.');

    // 8. recalculateToteLoad drift detection & fix
    await prisma.toteBag.update({
      where: { id: dv3.id },
      data: { currentWeightKg: 99.99 },
    });
    const reportOnly = await cratePackingService.recalculateToteLoad(dv3.id, { apply: false });
    assert.equal(reportOnly.hasDrift, true);
    assert.equal(reportOnly.storedWeightKg, 99.99);
    assert.equal(reportOnly.actualWeightKg, 12);
    assert.equal(reportOnly.applied, false);

    const fixed = await cratePackingService.recalculateToteLoad(dv3.id, { apply: true });
    assert.equal(fixed.hasDrift, true);
    assert.equal(fixed.applied, true);
    const afterFix = await cratePackingService.recalculateToteLoad(dv3.id, { apply: false });
    assert.equal(afterFix.hasDrift, false);
    console.log('✅ [8] recalculateToteLoad report-only & fix modes verified.');

    // 9. Idempotent re-scan into SAME OPEN crate (A3): no double weight, same placementOrder, clear message
    const resNormBefore = await prisma.toteBag.findUniqueOrThrow({ where: { id: resNorm.toteId } });
    const scanNormBefore = await prisma.warehouseScan.findFirstOrThrow({
      where: { toteBagId: resNorm.toteId, packageId: ordNorm.package!.id },
    });
    const resNormDup: any = await orderService.assignPackageToZone(
      ordNorm.orderCode,
      undefined,
      staffUser.id,
      undefined,
      undefined,
      fac.id
    );
    assert.equal(resNormDup.isException, false);
    assert.equal(resNormDup.alreadyInCrate, true);
    assert.equal(resNormDup.toteId, resNorm.toteId);
    assert.equal(resNormDup.instruction, `Kiện này đã nằm trong sọt ${resNorm.shortCode}.`);
    assert.equal(resNormDup.placementOrder, scanNormBefore.placementOrder);
    const resNormAfter = await prisma.toteBag.findUniqueOrThrow({ where: { id: resNorm.toteId } });
    assert.equal(
      Number(resNormAfter.currentWeightKg),
      Number(resNormBefore.currentWeightKg),
      'Quét trùng kiện vào cùng sọt KHÔNG được cộng tải lần 2'
    );
    console.log('✅ [9] Idempotent re-scan verified (no double load, unchanged placementOrder, "Kiện đã ở sọt ...").');

    // 10. Multi-facility transfer (A3): package in SEALED/LOADED tote at Kho A, scanned at Kho B -> packs into Kho B, Kho A untouched!
    const facB = await prisma.facility.create({
      data: {
        facilityCode: `HN-CG-${runTag}`,
        facilityName: `Bưu cục Test Cầu Giấy ${runTag}`,
        facilityTypeId: wardType.id,
        addressId: addr.id,
        operatingStatus: FacilityStatus.ACTIVE,
        openedAt: new Date(),
      },
    });
    testFacilityBId = facB.id;
    await prisma.facilityZone.create({
      data: { facilityId: facB.id, zoneCode: 'ZONE-W-LOCAL', zoneName: 'Nội phường B', zoneType: FacilityZoneType.SORTING, capacity: 500 },
    });

    // ordFrag is currently in SEALED tote DV-001 at Kho A (3 kg)
    const toteABefore = await prisma.toteBag.findUniqueOrThrow({ where: { id: resDV.toteId } });
    assert.equal(toteABefore.status, ToteStatus.SEALED);
    const resAtFacB: any = await orderService.assignPackageToZone(
      ordFrag.orderCode,
      undefined,
      staffUser.id,
      undefined,
      undefined,
      facB.id
    );
    assert.equal(resAtFacB.isException, false);
    assert.equal(resAtFacB.shortCode, 'DV-001');
    assert.ok(resAtFacB.toteCode.startsWith(`HN-CG-${runTag}-`), `Expected Kho B tote, got ${resAtFacB.toteCode}`);
    const toteAAfter = await prisma.toteBag.findUniqueOrThrow({ where: { id: resDV.toteId } });
    assert.equal(toteAAfter.status, ToteStatus.SEALED, 'Sọt ở Kho A giữ nguyên SEALED');
    assert.equal(Number(toteAAfter.currentWeightKg), Number(toteABefore.currentWeightKg), 'Sọt ở Kho A giữ nguyên tải');
    console.log('✅ [10] Multi-facility scan verified (SEALED tote at Kho A untouched, new crate created at Kho B).');

    // 11. getEffectiveToteLoad on legacy tote with currentWeightKg = 0 (A6)
    const legacyZeroTote = await prisma.toteBag.create({
      data: {
        toteCode: `TOTE-${runTag}-LEGACY-ZERO-001`,
        zoneCode: zoneRec.zoneCode,
        facilityId: fac.id,
        storageType: StorageType.NORMAL,
        status: ToteStatus.SEALED,
        // Snapshot null + denormalized currentWeightKg = 0!
        currentWeightKg: 0,
        currentVolumeCm3: 0,
      },
    });
    await prisma.warehouseScan.create({
      data: {
        facilityId: fac.id,
        packageId: ordC2.package!.id, // 10 kg
        toteBagId: legacyZeroTote.id,
        scannedBy: staffUser.id,
      },
    });
    const effLegacy = await cratePackingService.getEffectiveToteLoad(legacyZeroTote);
    assert.equal(effLegacy.isLegacy, true);
    assert.equal(effLegacy.goodsWeightKg, 10, 'Sọt legacy currentWeightKg=0 phải tính ra đúng 10 kg từ Package');
    assert.equal(effLegacy.tareWeightKg, 1.5, 'Vỏ sọt legacy phải lấy CRATE_TARE_WEIGHT_KG hiện hành (1.5 kg)');
    assert.equal(effLegacy.grossWeightKg, 11.5, 'Tổng tải sọt legacy = 10 + 1.5 = 11.5 kg');
    console.log('✅ [11] getEffectiveToteLoad on legacy tote (currentWeightKg=0) verified.');

    // Unused variable check cleanup
    assert.ok(zoneDispatch.id && zoneReturn.id);

    console.log('\n🎉 ALL STEP 2 REAL-DB & CONCURRENCY TESTS PASSED (11/11)!');
  } finally {
    if (createdOrderIds.length > 0) {
      await prisma.warehouseScan.deleteMany({ where: { package: { orderId: { in: createdOrderIds } } } });
      await prisma.orderPayment.deleteMany({ where: { orderId: { in: createdOrderIds } } });
      await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: createdOrderIds } } });
      await prisma.order.deleteMany({ where: { id: { in: createdOrderIds } } });
    }
    const facIdsToClean = [testFacilityId, testFacilityBId].filter(Boolean);
    if (facIdsToClean.length > 0) {
      await prisma.toteBag.deleteMany({ where: { facilityId: { in: facIdsToClean } } });
      await prisma.packingException.deleteMany({ where: { facilityId: { in: facIdsToClean } } });
      await prisma.toteCodeCounter.deleteMany({ where: { facilityId: { in: facIdsToClean } } });
    }
    if (testStaffUserId) {
      await prisma.user.deleteMany({ where: { id: testStaffUserId } });
    }
    if (testCustomerUserId) {
      await prisma.user.deleteMany({ where: { id: testCustomerUserId } });
    }
    if (facIdsToClean.length > 0) {
      await prisma.facility.deleteMany({ where: { id: { in: facIdsToClean } } });
    }
    if (createdAddressIds.length > 0) {
      await prisma.address.deleteMany({ where: { id: { in: createdAddressIds } } });
    }
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('❌ STEP 2 REAL-DB TEST FAILED:', err);
  process.exit(1);
});
