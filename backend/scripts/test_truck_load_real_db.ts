/**
 * Real-DB Integration & Concurrency Test Suite for Step 3:
 * Truck Load Guards (OPEN tote block, FROZEN on non-refrigerated block, 79%/80%/101%,
 * legacy tote effective weight, underload dispatch confirmUnderload false/true/undefined,
 * GET load-summary, and 2 concurrent drivers loading onto the same truck without exceeding 100%).
 */
import assert from 'node:assert/strict';
import {
  CustomerType,
  DriverType,
  FacilityStatus,
  FacilityZoneType,
  FeePayer,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  PickupType,
  ShipmentStatus,
  StorageType,
  ToteStatus,
  VehicleOperatingStatus,
} from '@prisma/client';
import { prisma } from '../src/config/prisma';
import { ShipmentService } from '../src/services/shipment.service';
import { BadRequestException } from '../src/middlewares/error.middleware';

async function expectBadRequest(
  fn: () => Promise<any>,
  expectedErrorCode: string | null,
  label: string
) {
  try {
    await fn();
    throw new Error(`[${label}] Kỳ vọng ném BadRequestException nhưng thành công`);
  } catch (err: any) {
    if (!(err instanceof BadRequestException)) {
      throw new Error(
        `[${label}] Kỳ vọng BadRequestException, nhận ${err?.constructor?.name}: ${err?.message}`
      );
    }
    if (expectedErrorCode && err.errorCode !== expectedErrorCode) {
      throw new Error(
        `[${label}] Kỳ vọng errorCode=${expectedErrorCode}, nhận ${err.errorCode} (${err.message})`
      );
    }
  }
}

async function main() {
  const runTag = `TRK3_${Date.now().toString().slice(-6)}`;
  const shipmentService = new ShipmentService();

  const createdOrderIds: string[] = [];
  const createdShipmentIds: string[] = [];
  const createdRouteIds: string[] = [];
  const createdVehicleIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdAddressIds: string[] = [];
  const createdFacilityIds: string[] = [];

  try {
    const [wardType, truckType, standardService, driverRole, staffRole, customerRole] =
      await Promise.all([
        prisma.facilityType.findFirstOrThrow({ where: { typeCode: 'WARD_STATION' } }),
        prisma.vehicleType.findFirstOrThrow({ where: { typeCode: 'TRUCK_1T5' } }),
        prisma.service.findFirstOrThrow({ where: { serviceCode: 'STANDARD' } }),
        prisma.role.findFirstOrThrow({ where: { roleCode: 'SHIPPER' } }),
        prisma.role.findFirstOrThrow({ where: { roleCode: 'STAFF' } }),
        prisma.role.findFirstOrThrow({ where: { roleCode: 'CUSTOMER' } }),
      ]);

    const addrA = await prisma.address.create({
      data: { addressLine1: `Hub A ${runTag}`, latitude: 10.85, longitude: 106.78 },
    });
    const addrB = await prisma.address.create({
      data: { addressLine1: `Hub B ${runTag}`, latitude: 10.95, longitude: 106.85 },
    });
    createdAddressIds.push(addrA.id, addrB.id);

    const facA = await prisma.facility.create({
      data: {
        facilityCode: `TRK-A-${runTag}`,
        facilityName: `Kho A ${runTag}`,
        facilityTypeId: wardType.id,
        addressId: addrA.id,
        operatingStatus: FacilityStatus.ACTIVE,
        openedAt: new Date(),
      },
    });
    const facB = await prisma.facility.create({
      data: {
        facilityCode: `TRK-B-${runTag}`,
        facilityName: `Kho B ${runTag}`,
        facilityTypeId: wardType.id,
        addressId: addrB.id,
        operatingStatus: FacilityStatus.ACTIVE,
        openedAt: new Date(),
      },
    });
    createdFacilityIds.push(facA.id, facB.id);

    await prisma.facilityZone.create({
      data: {
        facilityId: facA.id,
        zoneCode: 'ZONE-W-PROVINCE-DISPATCH',
        zoneName: 'Xuất đi tỉnh',
        zoneType: FacilityZoneType.SHIPPING,
        capacity: 500,
      },
    });

    const staffUser = await prisma.user.create({
      data: {
        username: `staff_${runTag.toLowerCase()}`,
        passwordHash: 'hash',
        roleId: staffRole.id,
        staff: {
          create: {
            employeeCode: `STF_${runTag}`,
            fullName: 'NV Xuất Bến',
            phone: '0905000001',
            position: 'Kho',
            assignedFacilityId: facA.id,
          },
        },
      },
    });
    createdUserIds.push(staffUser.id);

    const custUser = await prisma.user.create({
      data: {
        username: `cust_${runTag.toLowerCase()}`,
        passwordHash: 'hash',
        roleId: customerRole.id,
        customer: {
          create: {
            customerCode: `CST_${runTag}`,
            fullName: 'Shop Truck Test',
            phone: '0905000002',
            customerType: CustomerType.BUSINESS,
          },
        },
      },
      include: { customer: true },
    });
    createdUserIds.push(custUser.id);
    const customerId = custUser.customer!.id;

    const createLinehaulDriver = async (suffix: string, vehicleId: string) => {
      const user = await prisma.user.create({
        data: {
          username: `drv_${suffix}_${runTag.toLowerCase()}`,
          passwordHash: 'hash',
          roleId: driverRole.id,
          staff: {
            create: {
              employeeCode: `DRV_${suffix}_${runTag}`,
              fullName: `Tài xế ${suffix}`,
              phone: `09060000${suffix.slice(0, 2).padEnd(2, '0')}`,
              position: 'Tài xế xe tải',
              assignedFacilityId: facA.id,
              driverLicenseClass: 'C',
              driverTypes: {
                create: { driverType: DriverType.LINEHAUL_TRANSFER },
              },
            },
          },
        },
        include: { staff: true },
      });
      createdUserIds.push(user.id);
      await prisma.driverVehicleAssignment.create({
        data: {
          driverId: user.staff!.id,
          vehicleId,
          assignedFrom: new Date(),
          isActive: true,
        },
      });
      return user;
    };

    const createVehicle = async (opts: {
      suffix: string;
      maxWeight: number;
      maxVolume: number;
      isRefrigerated: boolean;
    }) => {
      const v = await prisma.vehicle.create({
        data: {
          vehicleCode: `V-${opts.suffix}-${runTag}`,
          plateNumber: `51C-${opts.suffix}-${runTag.slice(-4)}`,
          vehicleTypeId: truckType.id,
          assignedFacilityId: facA.id,
          maxWeight: opts.maxWeight,
          maxVolume: opts.maxVolume,
          isRefrigerated: opts.isRefrigerated,
          operatingStatus: VehicleOperatingStatus.ACTIVE,
        },
      });
      createdVehicleIds.push(v.id);
      return v;
    };

    const createToteWithPackage = async (opts: {
      suffix: string;
      toteCode?: string;
      facilityId?: string;
      storageType: StorageType;
      status: ToteStatus;
      pkgWeightKg: number;
      pkgVolumeCm3?: number;
      legacyZeroDenorm?: boolean;
    }) => {
      const targetFacId = opts.facilityId || facA.id;
      const ordCode = `ORD-${runTag}-${opts.suffix}`;
      const order = await prisma.order.create({
        data: {
          orderCode: ordCode,
          customerId,
          serviceId: standardService.id,
          status: OrderStatus.AT_HUB,
          pickupType: PickupType.DROP_OFF,
          pickupAddressId: addrA.id,
          pickupAddressText: addrA.addressLine1,
          pickupLatitude: 10.85,
          pickupLongitude: 106.78,
          deliveryAddressId: addrB.id,
          deliveryAddressText: addrB.addressLine1,
          deliveryLatitude: 10.95,
          deliveryLongitude: 106.85,
          receiverName: 'Người nhận B',
          receiverPhone: '0907000001',
          originFacilityId: targetFacId,
          destinationFacilityId: targetFacId === facA.id ? facB.id : facA.id,
          package: {
            create: {
              packageCode: `${ordCode}-PKG-01`,
              weight: opts.pkgWeightKg,
              length: opts.pkgVolumeCm3 ? 10 : 40,
              width: opts.pkgVolumeCm3 ? 10 : 30,
              height: opts.pkgVolumeCm3 ? Math.max(1, opts.pkgVolumeCm3 / 100) : 20,
              volume: (opts.pkgVolumeCm3 ?? 24000) / 1_000_000,
              storageType: opts.storageType,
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
        },
        include: { package: true },
      });
      createdOrderIds.push(order.id);

      const prefix =
        opts.storageType === StorageType.FROZEN
          ? 'DL'
          : opts.storageType === StorageType.FRAGILE
            ? 'DV'
            : 'TH';
      const toteCode =
        opts.toteCode ||
        `TRK-A-${runTag}-ZONE-W-PROVINCE-DISPATCH-${prefix}-${opts.suffix.padStart(3, '0')}`;

      const tote = await prisma.toteBag.create({
        data: {
          toteCode,
          zoneCode: 'ZONE-W-PROVINCE-DISPATCH',
          facilityId: targetFacId,
          storageType: opts.storageType,
          status: opts.status,
          ...(opts.legacyZeroDenorm
            ? {
                currentWeightKg: 0,
                currentVolumeCm3: 0,
              }
            : {
                innerLengthCm: 60,
                innerWidthCm: 40,
                innerHeightCm: 35,
                outerLengthCm: 64,
                outerWidthCm: 44,
                outerHeightCm: 38,
                maxWeightKg: 100,
                tareWeightKg: 1.5,
                maxFillRatio: 0.9,
                currentWeightKg: opts.pkgWeightKg,
                currentVolumeCm3: opts.pkgVolumeCm3 ?? 24000,
              }),
          sealedAt: opts.status === ToteStatus.SEALED ? new Date() : null,
        },
      });

      await prisma.warehouseScan.create({
        data: {
          facilityId: targetFacId,
          packageId: order.package!.id,
          toteBagId: tote.id,
          scannedBy: staffUser.id,
        },
      });

      return tote;
    };

    // Idle smaller truck at facA (maxWeight = 85 kg) for smaller vehicle suggestions
    const smallerIdleTruck = await createVehicle({
      suffix: 'SM',
      maxWeight: 85,
      maxVolume: 5,
      isRefrigerated: false,
    });

    // Dry truck #1 (maxWeight = 100 kg, isRefrigerated = false)
    const dryTruck1 = await createVehicle({
      suffix: 'D1',
      maxWeight: 100,
      maxVolume: 10,
      isRefrigerated: false,
    });
    const drv1 = await createLinehaulDriver('01', dryTruck1.id);

    // 1. OPEN tote MUST be rejected ("Sọt chưa đóng")
    const openTote = await createToteWithPackage({
      suffix: '001',
      storageType: StorageType.NORMAL,
      status: ToteStatus.OPEN,
      pkgWeightKg: 10,
    });
    await expectBadRequest(
      () => shipmentService.loadToteIntoShipment(drv1.id, openTote.toteCode),
      'TOTE_NOT_SEALED',
      'Sọt OPEN không được phép bốc lên xe'
    );
    console.log('✅ [1] OPEN tote rejected with TOTE_NOT_SEALED.');

    // 2. FROZEN tote on non-refrigerated truck MUST be blocked
    const frozenTote = await createToteWithPackage({
      suffix: '002',
      storageType: StorageType.FROZEN,
      status: ToteStatus.SEALED,
      pkgWeightKg: 20,
    });
    await expectBadRequest(
      () => shipmentService.loadToteIntoShipment(drv1.id, frozenTote.toteCode),
      'REFRIGERATION_REQUIRED',
      'Sọt FROZEN lên xe không lạnh phải bị chặn'
    );
    const frozenAfterBlock = await prisma.toteBag.findUniqueOrThrow({ where: { id: frozenTote.id } });
    assert.equal(frozenAfterBlock.status, ToteStatus.SEALED, 'Sọt FROZEN bị chặn vẫn giữ trạng thái SEALED');
    console.log('✅ [2] FROZEN tote blocked on non-refrigerated truck.');

    // 3. 79% load (77.5 goods + 1.5 tare = 79 kg / 100 kg) -> warning + missing 1 kg + smaller vehicle suggestion
    const tote79 = await createToteWithPackage({
      suffix: '003',
      storageType: StorageType.NORMAL,
      status: ToteStatus.SEALED,
      pkgWeightKg: 77.5,
    });
    const load79Res = await shipmentService.loadToteIntoShipment(drv1.id, tote79.toteCode);
    createdShipmentIds.push(load79Res.shipmentId);
    createdRouteIds.push(load79Res.routeId);

    assert.equal(load79Res.loadMetrics.totalLoadedWeightKg, 79);
    assert.equal(load79Res.loadMetrics.weightRatio, 0.79);
    assert.equal(load79Res.loadMetrics.missingWeightToMinKg, 1);
    assert.equal(load79Res.loadMetrics.isUnderloaded, true);
    assert.ok(load79Res.warnings.some((w) => w.includes('79%') && w.includes('80%')));
    assert.equal(load79Res.suggestedSmallerVehicle?.vehicleId, smallerIdleTruck.id);

    // Check GET load-summary
    const summary79 = await shipmentService.getShipmentLoadSummary(load79Res.shipmentId);
    assert.equal(summary79.toteCount, 1);
    assert.equal(summary79.evaluation.weightRatio, 0.79);
    assert.equal(summary79.evaluation.suggestedSmallerVehicle?.vehicleId, smallerIdleTruck.id);
    assert.equal(summary79.evaluation.loadingOrder.length, 1);
    console.log('✅ [3] 79% load warning, missing kg, smaller idle vehicle suggestion & GET load-summary verified.');

    // 4. Underload dispatch:
    //    4a) confirmUnderload = false -> returns requiresUnderloadConfirm = true (controller sends HTTP 409)
    const dispatchReject: any = await shipmentService.updateShipmentStatus(
      load79Res.shipmentId,
      staffUser.id,
      { status: ShipmentStatus.IN_TRANSIT, confirmUnderload: false }
    );
    assert.equal(dispatchReject.requiresUnderloadConfirm, true);
    assert.equal(dispatchReject.loadSummary.evaluation.weightRatio, 0.79);
    const shpStillAssigned = await prisma.shipment.findUniqueOrThrow({ where: { id: load79Res.shipmentId } });
    assert.equal(shpStillAssigned.status, ShipmentStatus.ASSIGNED, 'Chưa xác nhận thiếu tải -> giữ ASSIGNED');

    //    4b) confirmUnderload = true -> dispatches cleanly & logs confirmer
    const dispatchConfirmed: any = await shipmentService.updateShipmentStatus(
      load79Res.shipmentId,
      staffUser.id,
      { status: ShipmentStatus.IN_TRANSIT, confirmUnderload: true }
    );
    assert.equal(dispatchConfirmed.requiresUnderloadConfirm, false);
    assert.equal(dispatchConfirmed.status, ShipmentStatus.IN_TRANSIT);
    assert.equal(dispatchConfirmed.underloadConfirmed, true);
    assert.equal(dispatchConfirmed.underloadConfirmedBy, staffUser.id);
    const confirmEvent = await prisma.trackingEvent.findFirst({
      where: {
        shipmentId: load79Res.shipmentId,
        description: { contains: 'XÁC NHẬN XUẤT XE THIẾU TẢI' },
      },
      orderBy: { createdAt: 'desc' },
    });
    assert.ok(confirmEvent, 'Phải có TrackingEvent ghi nhận XÁC NHẬN XUẤT XE THIẾU TẢI');
    const frozenStillSealed = await prisma.toteBag.findUniqueOrThrow({ where: { id: frozenTote.id } });
    assert.equal(frozenStillSealed.status, ToteStatus.SEALED, 'Sọt FROZEN ở kho A không được tự nạp vào xe thường');
    console.log('✅ [4] Underload dispatch confirmUnderload=false (409) & confirmUnderload=true (audit logged) verified.');

    // 5. Legacy client compatibility (confirmUnderload omitted) + Legacy tote effective load (currentWeightKg = 0)
    const dryTruck2 = await createVehicle({
      suffix: 'D2',
      maxWeight: 100,
      maxVolume: 10,
      isRefrigerated: false,
    });
    const drv2 = await createLinehaulDriver('02', dryTruck2.id);

    const legacyTote = await createToteWithPackage({
      suffix: '004',
      toteCode: `TOTE-${runTag}-LEGACY-001`,
      storageType: StorageType.NORMAL,
      status: ToteStatus.SEALED,
      pkgWeightKg: 15,
      legacyZeroDenorm: true, // currentWeightKg = 0 in DB -> getEffectiveToteLoad must compute 15 + 1.5 = 16.5 kg!
    });
    const loadLegacyRes = await shipmentService.loadToteIntoShipment(drv2.id, legacyTote.toteCode);
    createdShipmentIds.push(loadLegacyRes.shipmentId);
    createdRouteIds.push(loadLegacyRes.routeId);
    assert.equal(loadLegacyRes.loadMetrics.totalGoodsWeightKg, 15);
    assert.equal(loadLegacyRes.loadMetrics.totalTareWeightKg, 1.5);
    assert.equal(loadLegacyRes.loadMetrics.totalLoadedWeightKg, 16.5);

    // Legacy client dispatches without confirmUnderload -> allowed with warnings & audit log
    const legacyDispatch: any = await shipmentService.updateShipmentStatus(
      loadLegacyRes.shipmentId,
      staffUser.id,
      { status: ShipmentStatus.IN_TRANSIT }
    );
    assert.equal(legacyDispatch.status, ShipmentStatus.IN_TRANSIT);
    assert.equal(legacyDispatch.unconfirmedUnderload, true);
    assert.ok(Array.isArray(legacyDispatch.warnings) && legacyDispatch.warnings.length > 0);
    console.log('✅ [5] Legacy tote effective load (16.5 kg) & legacy client underload dispatch compatibility verified.');

    // 6. 80% OK (0 warnings) & 101% BLOCKED (OVERWEIGHT)
    const dryTruck3 = await createVehicle({
      suffix: 'D3',
      maxWeight: 100,
      maxVolume: 10,
      isRefrigerated: false,
    });
    const drv3 = await createLinehaulDriver('03', dryTruck3.id);

    const tote80 = await createToteWithPackage({
      suffix: '005',
      storageType: StorageType.NORMAL,
      status: ToteStatus.SEALED,
      pkgWeightKg: 78.5, // + 1.5 tare = 80.0 kg = 80%
    });
    const load80Res = await shipmentService.loadToteIntoShipment(drv3.id, tote80.toteCode);
    createdShipmentIds.push(load80Res.shipmentId);
    createdRouteIds.push(load80Res.routeId);
    assert.equal(load80Res.loadMetrics.status, 'OK');
    assert.equal(load80Res.loadMetrics.weightRatio, 0.8);
    assert.equal(load80Res.warnings.length, 0);

    const toteOver = await createToteWithPackage({
      suffix: '006',
      storageType: StorageType.NORMAL,
      status: ToteStatus.SEALED,
      pkgWeightKg: 19.5, // + 1.5 tare = 21 kg -> total 101 kg = 101% -> BLOCKED!
    });
    await expectBadRequest(
      () => shipmentService.loadToteIntoShipment(drv3.id, toteOver.toteCode),
      'OVERWEIGHT',
      'Tổng tải 101% phải bị chặn'
    );
    const overAfter = await prisma.toteBag.findUniqueOrThrow({ where: { id: toteOver.id } });
    assert.equal(overAfter.status, ToteStatus.SEALED, 'Sọt vượt 100% bị chặn vẫn giữ SEALED');
    console.log('✅ [6] 80% OK (no warnings) & 101% OVERWEIGHT block verified.');

    // 7. Concurrency test: 2 drivers assigned to the SAME 100 kg truck load two 60 kg totes in parallel!
    //    Exactly 1 MUST succeed (60 kg) and 1 MUST be blocked (120 kg > 100 kg -> OVERWEIGHT)!
    const sharedTruck = await createVehicle({
      suffix: 'SH',
      maxWeight: 100,
      maxVolume: 10,
      isRefrigerated: false,
    });
    const drvSharedA = await createLinehaulDriver('11', sharedTruck.id);
    const drvSharedB = await createLinehaulDriver('12', sharedTruck.id);

    const toteCon1 = await createToteWithPackage({
      suffix: '007',
      storageType: StorageType.NORMAL,
      status: ToteStatus.SEALED,
      pkgWeightKg: 58.5, // + 1.5 tare = 60 kg
    });
    const toteCon2 = await createToteWithPackage({
      suffix: '008',
      storageType: StorageType.NORMAL,
      status: ToteStatus.SEALED,
      pkgWeightKg: 58.5, // + 1.5 tare = 60 kg
    });

    const settled = await Promise.allSettled([
      shipmentService.loadToteIntoShipment(drvSharedA.id, toteCon1.toteCode),
      shipmentService.loadToteIntoShipment(drvSharedB.id, toteCon2.toteCode),
    ]);

    const fulfilled = settled.filter((r): r is PromiseFulfilledResult<any> => r.status === 'fulfilled');
    const rejected = settled.filter((r): r is PromiseRejectedResult => r.status === 'rejected');

    assert.equal(fulfilled.length, 1, `Kỳ vọng đúng 1 tài xế bốc thành công, thực tế=${fulfilled.length}`);
    assert.equal(rejected.length, 1, `Kỳ vọng đúng 1 tài xế bị chặn vượt tải, thực tế=${rejected.length}`);
    assert.equal((rejected[0].reason as any)?.errorCode, 'OVERWEIGHT');
    createdShipmentIds.push(fulfilled[0].value.shipmentId);
    createdRouteIds.push(fulfilled[0].value.routeId);

    const sharedSummary = await shipmentService.getShipmentLoadSummary(fulfilled[0].value.shipmentId);
    assert.equal(sharedSummary.evaluation.totalLoadedWeightKg, 60, 'Tải thực tế trên xe tuyệt đối không vượt 100 kg');
    console.log('✅ [7] Concurrency test (2 drivers loading onto same truck simultaneously) passed: 1 OK (60 kg), 1 BLOCKED (OVERWEIGHT).');

    // 8. (C1) Truck volume = OUTER crate volume (64x44x38 = 0.107008 m³), NOT goods volume!
    //    2 nearly-empty totes (0.2 kg, 1000 cm³ goods) on 0.22 m³ / 1000 kg truck -> 97.3% volume (bulky warning)
    //    3rd nearly-empty tote -> 145.9% volume -> BLOCKED OVERVOLUME even though weight < 1%!
    const smallVolTruck = await createVehicle({
      suffix: 'VOL',
      maxWeight: 1000,
      maxVolume: 0.22,
      isRefrigerated: false,
    });
    const drvVol = await createLinehaulDriver('21', smallVolTruck.id);

    const nearlyEmpty1 = await createToteWithPackage({
      suffix: '009',
      storageType: StorageType.NORMAL,
      status: ToteStatus.SEALED,
      pkgWeightKg: 0.2,
      pkgVolumeCm3: 1000,
    });
    const nearlyEmpty2 = await createToteWithPackage({
      suffix: '010',
      storageType: StorageType.NORMAL,
      status: ToteStatus.SEALED,
      pkgWeightKg: 0.2,
      pkgVolumeCm3: 1000,
    });
    const nearlyEmpty3 = await createToteWithPackage({
      suffix: '011',
      storageType: StorageType.NORMAL,
      status: ToteStatus.SEALED,
      pkgWeightKg: 0.2,
      pkgVolumeCm3: 1000,
    });

    const volRes1 = await shipmentService.loadToteIntoShipment(drvVol.id, nearlyEmpty1.toteCode);
    createdShipmentIds.push(volRes1.shipmentId);
    createdRouteIds.push(volRes1.routeId);
    const volRes2 = await shipmentService.loadToteIntoShipment(drvVol.id, nearlyEmpty2.toteCode);
    assert.equal(volRes2.loadMetrics.isBulkyFullVolume, true, '2 sọt gần rỗng chiếm 97.3% thể tích phủ bì phải cảnh báo cồng kềnh');
    assert.ok(volRes2.warnings.some((w) => w.includes('Hàng cồng kềnh')));

    await expectBadRequest(
      () => shipmentService.loadToteIntoShipment(drvVol.id, nearlyEmpty3.toteCode),
      'OVERVOLUME',
      'Sọt gần rỗng thứ 3 vượt 100% thể tích phủ bì xe phải bị chặn OVERVOLUME'
    );
    console.log('✅ [8] C1 outer crate volume verified: 2 nearly-empty totes trigger bulky warning, 3rd blocked with OVERVOLUME.');

    // 9. (C2) Mid-route auto-load in updateShipmentStatus(IN_TRANSIT) uses SAME guard:
    //    Dry 100 kg truck already carrying 50 kg arrives at intermediate hub facB where 3 SEALED totes wait:
    //    - FROZEN tote (10 kg) -> SKIPPED (REFRIGERATION_REQUIRED), stays SEALED
    //    - NORMAL tote #1 (38.5 + 1.5 = 40 kg) -> LOADED (total 90 kg <= 100 kg)
    //    - NORMAL tote #2 (38.5 + 1.5 = 40 kg) -> SKIPPED (OVERWEIGHT, would be 130 kg), stays SEALED
    //    Shipment still dispatches cleanly without failing!
    const midTruck = await createVehicle({
      suffix: 'MID',
      maxWeight: 100,
      maxVolume: 10,
      isRefrigerated: false,
    });
    const drvMid = await createLinehaulDriver('22', midTruck.id);
    const staffB = await prisma.user.create({
      data: {
        username: `staffb_${runTag}`,
        passwordHash: 'test_hash',
        roleId: staffRole.id,
        staff: {
          create: {
            employeeCode: `STFB_${runTag}`,
            fullName: 'NV Trạm Trung Chuyển B',
            phone: `098${runTag.slice(-7)}`,
            position: 'STAFF',
            assignedFacilityId: facB.id,
          },
        },
      },
    });
    createdUserIds.push(staffB.id);

    const midInitialTote = await createToteWithPackage({
      suffix: '012',
      facilityId: facA.id,
      storageType: StorageType.NORMAL,
      status: ToteStatus.SEALED,
      pkgWeightKg: 48.5, // + 1.5 tare = 50 kg
    });
    const midLoadInit = await shipmentService.loadToteIntoShipment(drvMid.id, midInitialTote.toteCode);
    createdShipmentIds.push(midLoadInit.shipmentId);
    createdRouteIds.push(midLoadInit.routeId);

    const hubBFrozen = await createToteWithPackage({
      suffix: '013',
      facilityId: facB.id,
      storageType: StorageType.FROZEN,
      status: ToteStatus.SEALED,
      pkgWeightKg: 10,
    });
    const hubBNormalOk = await createToteWithPackage({
      suffix: '014',
      facilityId: facB.id,
      storageType: StorageType.NORMAL,
      status: ToteStatus.SEALED,
      pkgWeightKg: 38.5, // + 1.5 tare = 40 kg -> total 90 kg <= 100 kg (OK)
    });
    const hubBNormalOver = await createToteWithPackage({
      suffix: '015',
      facilityId: facB.id,
      storageType: StorageType.NORMAL,
      status: ToteStatus.SEALED,
      pkgWeightKg: 38.5, // + 1.5 tare = 40 kg -> total 130 kg > 100 kg (SKIP)
    });

    const midDispatch: any = await shipmentService.updateShipmentStatus(
      midLoadInit.shipmentId,
      staffB.id,
      { status: ShipmentStatus.IN_TRANSIT, confirmUnderload: true }
    );
    assert.equal(midDispatch.status, ShipmentStatus.IN_TRANSIT, 'Chuyến hàng trung chuyển vẫn xuất thành công dù có sọt bị bỏ qua');
    assert.ok(midDispatch.autoLoadLoadedToteCodes.includes(hubBNormalOk.toteCode), 'Sọt NORMAL hợp lệ #1 phải được tự nạp');
    assert.equal(midDispatch.autoLoadSkippedTotes.length, 2, 'Phải bỏ qua đúng 2 sọt (1 FROZEN + 1 OVERWEIGHT)');
    const skippedReasons = new Set(midDispatch.autoLoadSkippedTotes.map((s: any) => s.reasonCode));
    assert.ok(skippedReasons.has('REFRIGERATION_REQUIRED'));
    assert.ok(skippedReasons.has('OVERWEIGHT'));
    assert.ok(
      midDispatch.warnings.some((w: string) => w.includes('2 sọt không được nạp thêm:') && !w.includes('OVERWEIGHT') && !w.includes('REFRIGERATION_REQUIRED')),
      `Kỳ vọng gom 2 sọt bỏ qua thành 1 dòng thân thiện, nhận: ${JSON.stringify(midDispatch.warnings)}`
    );

    const [frozAfterMid, okAfterMid, overAfterMid] = await Promise.all([
      prisma.toteBag.findUniqueOrThrow({ where: { id: hubBFrozen.id } }),
      prisma.toteBag.findUniqueOrThrow({ where: { id: hubBNormalOk.id } }),
      prisma.toteBag.findUniqueOrThrow({ where: { id: hubBNormalOver.id } }),
    ]);
    assert.equal(frozAfterMid.status, ToteStatus.SEALED, 'Sọt FROZEN trên xe thường phải giữ SEALED');
    assert.equal(okAfterMid.status, ToteStatus.LOADED, 'Sọt NORMAL #1 đủ tải phải chuyển LOADED');
    assert.equal(overAfterMid.status, ToteStatus.SEALED, 'Sọt NORMAL #2 vượt tải phải giữ SEALED');
    console.log('✅ [9] C2 mid-route auto-load guard verified: 1 NORMAL loaded (90 kg), FROZEN & OVERWEIGHT skipped with audit without failing shipment.');

    // 10. (C3) SystemSetting TRUCK_UNDERLOAD_ALLOW_LEGACY_CLIENT = false forces 409 even when confirmUnderload is omitted
    const prevLegacyRow = await prisma.systemSetting.findUnique({
      where: { settingKey: 'TRUCK_UNDERLOAD_ALLOW_LEGACY_CLIENT' },
    });
    try {
      await prisma.systemSetting.update({
        where: { settingKey: 'TRUCK_UNDERLOAD_ALLOW_LEGACY_CLIENT' },
        data: { settingValue: 'false' },
      });

      const strictTruck = await createVehicle({
        suffix: 'STR',
        maxWeight: 100,
        maxVolume: 10,
        isRefrigerated: false,
      });
      const drvStrict = await createLinehaulDriver('23', strictTruck.id);
      const toteStrict = await createToteWithPackage({
        suffix: '016',
        storageType: StorageType.NORMAL,
        status: ToteStatus.SEALED,
        pkgWeightKg: 20, // 21.5% < 80%
      });
      const strictLoad = await shipmentService.loadToteIntoShipment(drvStrict.id, toteStrict.toteCode);
      createdShipmentIds.push(strictLoad.shipmentId);
      createdRouteIds.push(strictLoad.routeId);

      // Omitting confirmUnderload when switch=false MUST return requiresUnderloadConfirm=true (HTTP 409)
      const strictResp: any = await shipmentService.updateShipmentStatus(
        strictLoad.shipmentId,
        staffUser.id,
        { status: ShipmentStatus.IN_TRANSIT }
      );
      assert.equal(
        strictResp.requiresUnderloadConfirm,
        true,
        'Khi TRUCK_UNDERLOAD_ALLOW_LEGACY_CLIENT=false, bỏ trống confirmUnderload phải bị chặn 409'
      );
    } finally {
      if (prevLegacyRow) {
        await prisma.systemSetting.update({
          where: { settingKey: 'TRUCK_UNDERLOAD_ALLOW_LEGACY_CLIENT' },
          data: { settingValue: prevLegacyRow.settingValue },
        });
      }
    }
    console.log('✅ [10] C3 TRUCK_UNDERLOAD_ALLOW_LEGACY_CLIENT=true (legacy allowed) & false (409 enforced) both verified.');

    console.log('\n🎉 ALL STEP 3 + PART C REAL-DB TRUCK LOAD & CONCURRENCY TESTS PASSED (10/10)!');
  } finally {
    if (createdShipmentIds.length > 0) {
      await prisma.trackingEvent.deleteMany({ where: { shipmentId: { in: createdShipmentIds } } });
      await prisma.shipmentTransfer.deleteMany({ where: { shipmentId: { in: createdShipmentIds } } });
      await prisma.shipmentPackage.deleteMany({ where: { shipmentId: { in: createdShipmentIds } } });
      await prisma.warehouseScan.deleteMany({ where: { shipmentId: { in: createdShipmentIds } } });
      await prisma.routeStop.deleteMany({ where: { shipmentId: { in: createdShipmentIds } } });
      await prisma.shipment.deleteMany({ where: { id: { in: createdShipmentIds } } });
    }
    if (createdRouteIds.length > 0) {
      await prisma.routeStop.deleteMany({ where: { routeId: { in: createdRouteIds } } });
      await prisma.route.deleteMany({ where: { id: { in: createdRouteIds } } });
    }
    if (createdOrderIds.length > 0) {
      await prisma.warehouseScan.deleteMany({ where: { package: { orderId: { in: createdOrderIds } } } });
      await prisma.orderPayment.deleteMany({ where: { orderId: { in: createdOrderIds } } });
      await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: createdOrderIds } } });
      await prisma.order.deleteMany({ where: { id: { in: createdOrderIds } } });
    }
    if (createdFacilityIds.length > 0) {
      await prisma.toteBag.deleteMany({ where: { facilityId: { in: createdFacilityIds } } });
      await prisma.packingException.deleteMany({ where: { facilityId: { in: createdFacilityIds } } });
      await prisma.toteCodeCounter.deleteMany({ where: { facilityId: { in: createdFacilityIds } } });
    }
    if (createdVehicleIds.length > 0) {
      await prisma.driverVehicleAssignment.deleteMany({ where: { vehicleId: { in: createdVehicleIds } } });
      await prisma.vehicle.deleteMany({ where: { id: { in: createdVehicleIds } } });
    }
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    if (createdFacilityIds.length > 0) {
      await prisma.facility.deleteMany({ where: { id: { in: createdFacilityIds } } });
    }
    if (createdAddressIds.length > 0) {
      await prisma.address.deleteMany({ where: { id: { in: createdAddressIds } } });
    }
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('❌ STEP 3 REAL-DB TEST FAILED:', err);
  process.exit(1);
});
