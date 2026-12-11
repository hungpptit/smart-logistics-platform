import dotenv from 'dotenv';
import {
  OrderStatus,
  PickupType,
  RouteStatus,
  RouteStopStatus,
  RouteStopType,
  ShipmentStatus,
  StorageType,
  ToteStatus,
  TransferStatus,
} from '@prisma/client';
import type { NextFunction, Request, Response } from 'express';
import { prisma } from '../src/config/prisma';
import { ShipmentService } from '../src/services/shipment.service';
import { ShipmentController } from '../src/controllers/shipment.controller';
import { BadRequestException, NotFoundException } from '../src/middlewares/error.middleware';

dotenv.config();

const EXPECTED_IDS = {
  facilities: {
    TANG_NHON_PHU: { code: 'FAC-TD-TANGNHONPHU', id: '62ffe964-051b-4488-aecd-77a57bdc2c6b' },
    HCM_HUB: { code: 'FAC-HUB-HCM', id: '8e39c463-f884-47f9-acce-b5642b3fc8df' },
    LINH_TRUNG: { code: 'FAC-TD-LINHTRUNG', id: 'beb169af-b029-41a9-8b58-b1e2eafa4e30' },
    DANG_VAN_BI: { code: 'FAC-TD-DANGBI', id: '799de30c-6943-4d9a-bdc3-8f38f70be7b4' },
  },
  staffUsers: {
    stf_tangnhonphu_1: '8bb64281-ea07-47b2-96c1-2b8248bc3a37',
    stf_hub_hcm_1: '28a26469-67f9-41e6-9e78-ebc1ada40dbe',
    stf_linhtrung_1: '734c537b-4cd4-4922-aaff-f5d4b3e43925',
    stf_dangvanbi_1: '07b321b8-011b-4ea1-9f2d-a1fedc3ed07a',
    admin: '2ed1efb4-c14a-4de0-a0ba-3fa29b949e1a',
  },
  linehaulDriver: {
    username: 'drv_linehaul_hcm',
    employeeCode: 'DRV-LH-01',
    staffId: '53eb0adb-de8e-409c-884b-98dbe8cf6da6',
    assignmentId: 'd4936a12-2672-4eeb-8b61-6432d347b9bb',
    vehicleCode: 'VEH-DRV-LH-01',
    plateNumber: '50H-888.01',
  },
};

function assertSafeTestDatabaseUrl(): { host: string; dbName: string } {
  const rawUrl = process.env.DATABASE_URL;
  if (!rawUrl) throw new Error('[SAFETY BLOCK] Thiếu DATABASE_URL');
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.toLowerCase();
  const dbName = parsed.pathname.replace(/^\//, '').toLowerCase();
  const fullLower = rawUrl.toLowerCase();
  const forbidden = ['prod', 'production', 'staging', 'live', 'supabase', 'amazonaws', 'neon.tech', 'railway.app'];
  if (forbidden.some((kw) => fullLower.includes(kw))) {
    throw new Error(`[SAFETY BLOCK] Từ chối chạy trên môi trường ${host}/${dbName}`);
  }
  const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  const isTest = dbName.includes('test') || dbName.includes('local') || dbName.includes('dev');
  if (!isLocal && !isTest) {
    throw new Error(`[SAFETY BLOCK] Từ chối chạy trên DB ${host}/${dbName}`);
  }
  return { host, dbName };
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
}

async function expectErrorWithCode(
  fn: () => Promise<any>,
  ErrorClass: new (...args: any[]) => any,
  expectedErrorCode: string,
  label: string
) {
  try {
    await fn();
    throw new Error(`[${label}] Kỳ vọng ném ${ErrorClass.name}(${expectedErrorCode}) nhưng lại thành công`);
  } catch (err: any) {
    if (!(err instanceof ErrorClass)) {
      throw new Error(
        `[${label}] Kỳ vọng ${ErrorClass.name}, nhận được ${err?.constructor?.name || err?.name}: ${err?.message}`
      );
    }
    if (err.errorCode !== expectedErrorCode) {
      throw new Error(
        `[${label}] Kỳ vọng errorCode=${expectedErrorCode}, nhận được errorCode=${err.errorCode} (${err.message})`
      );
    }
    return err;
  }
}

async function invokeControllerUpdateStatus(
  controller: ShipmentController,
  idOrCode: string,
  userId: string,
  body: Record<string, unknown>
): Promise<{ statusCode: number; payload: any }> {
  return await new Promise((resolve, reject) => {
    const req = {
      params: { id: idOrCode },
      body,
      user: { id: userId },
    } as unknown as Request;

    const res = {
      status(code: number) {
        return {
          json(data: any) {
            resolve({ statusCode: code, payload: data });
          },
        };
      },
    } as unknown as Response;

    const next: NextFunction = (err?: any) => {
      if (err) reject(err);
    };

    controller.updateStatus(req, res, next).catch(reject);
  });
}

async function main() {
  const { host, dbName } = assertSafeTestDatabaseUrl();
  const runTag = `LHG_${Date.now().toString().slice(-6)}`;
  console.log(`🧪 [Linehaul Scan Guard Real DB Suite] host=${host}, db=${dbName}, tag=${runTag}`);

  const shipmentService = new ShipmentService();
  const shipmentController = new ShipmentController();

  const created = {
    orderIds: [] as string[],
    addressIds: [] as string[],
    userIds: [] as string[],
    customerIds: [] as string[],
    toteIds: [] as string[],
    routeIds: [] as string[],
    shipmentIds: [] as string[],
  };

  const results: Array<{ id: string; title: string; detail: string }> = [];
  const recordPass = (id: string, title: string, detail: string) => {
    results.push({ id, title, detail });
    console.log(`✅ [${id}] ${title}: ${detail}`);
  };

  try {
    // =========================================================================
    // 0. Verify Real Local DB Facility / Staff / Linehaul Driver IDs
    // =========================================================================
    const [facTnp, facHcm, facLt, facDvb] = await Promise.all([
      prisma.facility.findUniqueOrThrow({ where: { facilityCode: EXPECTED_IDS.facilities.TANG_NHON_PHU.code } }),
      prisma.facility.findUniqueOrThrow({ where: { facilityCode: EXPECTED_IDS.facilities.HCM_HUB.code } }),
      prisma.facility.findUniqueOrThrow({ where: { facilityCode: EXPECTED_IDS.facilities.LINH_TRUNG.code } }),
      prisma.facility.findUniqueOrThrow({ where: { facilityCode: EXPECTED_IDS.facilities.DANG_VAN_BI.code } }),
    ]);
    assert(facTnp.id === EXPECTED_IDS.facilities.TANG_NHON_PHU.id, 'FAC-TD-TANGNHONPHU ID mismatch');
    assert(facHcm.id === EXPECTED_IDS.facilities.HCM_HUB.id, 'FAC-HUB-HCM ID mismatch');
    assert(facLt.id === EXPECTED_IDS.facilities.LINH_TRUNG.id, 'FAC-TD-LINHTRUNG ID mismatch');
    assert(facDvb.id === EXPECTED_IDS.facilities.DANG_VAN_BI.id, 'FAC-TD-DANGBI ID mismatch');

    const [stfTnp, stfHcm, stfLt, stfDvb, adminUser, drvLh, custRole, serviceRow] = await Promise.all([
      prisma.user.findUniqueOrThrow({ where: { username: 'stf_tangnhonphu_1' }, include: { staff: true } }),
      prisma.user.findUniqueOrThrow({ where: { username: 'stf_hub_hcm_1' }, include: { staff: true } }),
      prisma.user.findUniqueOrThrow({ where: { username: 'stf_linhtrung_1' }, include: { staff: true } }),
      prisma.user.findUniqueOrThrow({ where: { username: 'stf_dangvanbi_1' }, include: { staff: true } }),
      prisma.user.findUniqueOrThrow({ where: { username: 'admin' }, include: { staff: true } }),
      prisma.staff.findUniqueOrThrow({
        where: { employeeCode: EXPECTED_IDS.linehaulDriver.employeeCode },
        include: {
          assignments: { where: { isActive: true }, include: { vehicle: true } },
        },
      }),
      prisma.role.findFirstOrThrow({ where: { roleCode: 'CUSTOMER' } }),
      prisma.service.findFirstOrThrow({ where: { serviceCode: 'STANDARD' } }),
    ]);

    assert(stfTnp.id === EXPECTED_IDS.staffUsers.stf_tangnhonphu_1 && stfTnp.staff?.assignedFacilityId === facTnp.id, 'stf_tangnhonphu_1 mismatch');
    assert(stfHcm.id === EXPECTED_IDS.staffUsers.stf_hub_hcm_1 && stfHcm.staff?.assignedFacilityId === facHcm.id, 'stf_hub_hcm_1 mismatch');
    assert(stfLt.id === EXPECTED_IDS.staffUsers.stf_linhtrung_1 && stfLt.staff?.assignedFacilityId === facLt.id, 'stf_linhtrung_1 mismatch');
    assert(stfDvb.id === EXPECTED_IDS.staffUsers.stf_dangvanbi_1 && stfDvb.staff?.assignedFacilityId === facDvb.id, 'stf_dangvanbi_1 mismatch');
    assert(adminUser.id === EXPECTED_IDS.staffUsers.admin && !adminUser.staff?.assignedFacilityId, 'admin mismatch');

    const activeDva = drvLh.assignments[0];
    assert(
      drvLh.id === EXPECTED_IDS.linehaulDriver.staffId &&
        activeDva?.id === EXPECTED_IDS.linehaulDriver.assignmentId &&
        activeDva?.vehicle.vehicleCode === EXPECTED_IDS.linehaulDriver.vehicleCode,
      'DRV-LH-01 assignment mismatch'
    );

    // Ensure no leftover SEALED totes pollute mid-route auto-load at facHcm/facTnp during isolated run checks
    const preExistingSealedHcm = await prisma.toteBag.count({
      where: { facilityId: facHcm.id, status: ToteStatus.SEALED },
    });
    console.log(
      `📌 Verified real IDs: TNP=${facTnp.id}, HCM=${facHcm.id} (preExistingSealed=${preExistingSealedHcm}), LT=${facLt.id}, DVB=${facDvb.id}, DRV=${drvLh.employeeCode} (${activeDva.vehicle.plateNumber})`
    );
    recordPass('CASE-0', 'Xác minh ID Kho, Staff & Tài xế thật trong DB', 'Khớp 4 kho, 4 staff + 1 admin và tài xế DRV-LH-01 (50H-888.01)');

    // Create isolated customer & helper factories
    const custUser = await prisma.user.create({
      data: {
        username: `cus_${runTag.toLowerCase()}`,
        passwordHash: 'not_used',
        status: 'ACTIVE',
        roleId: custRole.id,
      },
    });
    created.userIds.push(custUser.id);
    const customer = await prisma.customer.create({
      data: {
        userId: custUser.id,
        customerCode: `CUS-${runTag}`,
        fullName: `Khách Test ${runTag}`,
        customerType: 'INDIVIDUAL',
      },
    });
    created.customerIds.push(customer.id);

    const createOrderInTote = async (
      idx: string,
      originFacId: string,
      destFacId: string,
      toteStatus: ToteStatus
    ) => {
      const pAddr = await prisma.address.create({
        data: { addressLine1: `Gửi ${idx} ${runTag}`, latitude: 10.846, longitude: 106.788 },
      });
      const dAddr = await prisma.address.create({
        data: { addressLine1: `Nhận ${idx} ${runTag}`, latitude: 10.858, longitude: 106.774 },
      });
      created.addressIds.push(pAddr.id, dAddr.id);

      const orderCode = `ORD-${runTag}-${idx}`;
      const order = await prisma.order.create({
        data: {
          orderCode,
          customerId: customer.id,
          serviceId: serviceRow.id,
          pickupAddressId: pAddr.id,
          deliveryAddressId: dAddr.id,
          originFacilityId: originFacId,
          destinationFacilityId: destFacId,
          pickupAddressText: pAddr.addressLine1,
          deliveryAddressText: dAddr.addressLine1,
          pickupLatitude: pAddr.latitude,
          pickupLongitude: pAddr.longitude,
          deliveryLatitude: dAddr.latitude,
          deliveryLongitude: dAddr.longitude,
          receiverName: `Người nhận ${idx}`,
          receiverPhone: '0911111222',
          status: OrderStatus.AT_HUB,
          pickupType: PickupType.PICKUP,
        },
      });
      created.orderIds.push(order.id);

      const pkg = await prisma.package.create({
        data: {
          orderId: order.id,
          packageCode: `${orderCode}-PKG`,
          weight: 5.0,
          length: 30,
          width: 20,
          height: 15,
          volume: 0.009,
          currentFacilityId: originFacId,
          storageType: StorageType.NORMAL,
        },
      });

      const toteCode = `FAC-${runTag}-TH-${idx}`;
      const tote = await prisma.toteBag.create({
        data: {
          toteCode,
          zoneCode: 'ZONE-W-PROVINCE-DISPATCH',
          facility: { connect: { id: originFacId } },
          status: toteStatus,
          storageType: StorageType.NORMAL,
          outerLengthCm: 60,
          outerWidthCm: 40,
          outerHeightCm: 35,
          tareWeightKg: 1.5,
          maxWeightKg: 25,
          maxFillRatio: 0.9,
          currentWeightKg: 5.0,
          currentVolumeCm3: 9000,
        },
      });
      created.toteIds.push(tote.id);

      await prisma.warehouseScan.create({
        data: {
          facilityId: originFacId,
          packageId: pkg.id,
          toteBagId: tote.id,
          scannedBy: stfTnp.id,
        },
      });

      return { order, pkg, tote };
    };

    const createLinehaulTrip = async (params: {
      suffix: string;
      originId: string;
      destId: string;
      stops: Array<{ facilityId: string; stopType: RouteStopType; sequence: number; addrText: string }>;
      loadedTotes?: Array<{ toteId: string; pkgId: string; orderId: string }>;
    }) => {
      const routeCode = `RT-LH-${runTag}-${params.suffix}`;
      const shipmentCode = `SHP-LH-${runTag}-${params.suffix}`;

      const route = await prisma.route.create({
        data: {
          routeCode,
          driverVehicleAssignmentId: activeDva.id,
          startFacilityId: params.originId,
          endFacilityId: params.destId,
          totalStops: params.stops.length,
          status: RouteStatus.ASSIGNED,
        },
      });
      created.routeIds.push(route.id);

      const shipment = await prisma.shipment.create({
        data: {
          shipmentCode,
          status: ShipmentStatus.ASSIGNED,
          routeId: route.id,
          originFacilityId: params.originId,
          destinationFacilityId: params.destId,
          createdBy: stfTnp.id,
        },
      });
      created.shipmentIds.push(shipment.id);

      for (const s of params.stops) {
        await prisma.routeStop.create({
          data: {
            routeId: route.id,
            shipmentId: shipment.id,
            facilityId: s.facilityId,
            stopType: s.stopType,
            sequence: s.sequence,
            addressSnapshot: s.addrText,
            latitude: 10.85,
            longitude: 106.78,
            status: RouteStopStatus.PENDING,
          },
        });
      }

      if (params.loadedTotes) {
        for (const lt of params.loadedTotes) {
          await prisma.warehouseScan.updateMany({
            where: { toteBagId: lt.toteId },
            data: { shipmentId: shipment.id },
          });
          await prisma.shipmentPackage.create({
            data: { shipmentId: shipment.id, packageId: lt.pkgId },
          });
        }
      }

      return { route, shipment };
    };

    // =========================================================================
    // CASE 1: Reject Order code & Tote code on updateShipmentStatus
    // =========================================================================
    const { order: ord1, pkg: pkg1, tote: tote1 } = await createOrderInTote('01', facTnp.id, facLt.id, ToteStatus.LOADED);
    await expectErrorWithCode(
      () => shipmentService.updateShipmentStatus(ord1.orderCode, stfTnp.id, { status: ShipmentStatus.AT_HUB }),
      NotFoundException,
      'SHIPMENT_NOT_FOUND',
      'Scan ORD code rejected'
    );
    await expectErrorWithCode(
      () => shipmentService.updateShipmentStatus(tote1.toteCode, stfTnp.id, { status: ShipmentStatus.IN_TRANSIT }),
      NotFoundException,
      'SHIPMENT_NOT_FOUND',
      'Scan Tote code rejected'
    );
    recordPass('CASE-1', 'Từ chối mã đơn hàng (ORD) và mã sọt (TOTE)', `Đã chặn ${ord1.orderCode} & ${tote1.toteCode} với SHIPMENT_NOT_FOUND`);

    // =========================================================================
    // CASE 2: 2-Hub Direct Route (Tăng Nhơn Phú -> Linh Trung) Guard + Controller 409 + State Sync
    // =========================================================================
    const trip1 = await createLinehaulTrip({
      suffix: 'T1',
      originId: facTnp.id,
      destId: facLt.id,
      stops: [
        { facilityId: facTnp.id, stopType: RouteStopType.PICKUP, sequence: 1, addrText: facTnp.facilityName },
        { facilityId: facLt.id, stopType: RouteStopType.DELIVERY, sequence: 2, addrText: facLt.facilityName },
      ],
      loadedTotes: [{ toteId: tote1.id, pkgId: pkg1.id, orderId: ord1.id }],
    });

    // 2a: Origin scans Nhập kho (AT_HUB) when ASSIGNED -> WRONG_MODE_USE_DISPATCH
    await expectErrorWithCode(
      () => shipmentService.updateShipmentStatus(trip1.shipment.shipmentCode, stfTnp.id, { status: ShipmentStatus.AT_HUB }),
      BadRequestException,
      'WRONG_MODE_USE_DISPATCH',
      'Origin Nhập kho when ASSIGNED'
    );

    // 2b: Unrelated facility (Đặng Văn Bi) tries Xuất kho & Nhập kho -> WRONG_FACILITY_NOT_IN_ROUTE
    await expectErrorWithCode(
      () => shipmentService.updateShipmentStatus(trip1.shipment.shipmentCode, stfDvb.id, { status: ShipmentStatus.IN_TRANSIT }),
      BadRequestException,
      'WRONG_FACILITY_NOT_IN_ROUTE',
      'Unrelated facility Xuất kho'
    );
    await expectErrorWithCode(
      () => shipmentService.updateShipmentStatus(trip1.shipment.shipmentCode, stfDvb.id, { status: ShipmentStatus.AT_HUB }),
      BadRequestException,
      'WRONG_FACILITY_NOT_IN_ROUTE',
      'Unrelated facility Nhập kho'
    );

    // 2c: Destination facility (Linh Trung) tries Xuất kho -> WRONG_MODE_USE_INBOUND
    await expectErrorWithCode(
      () => shipmentService.updateShipmentStatus(trip1.shipment.shipmentCode, stfLt.id, { status: ShipmentStatus.IN_TRANSIT }),
      BadRequestException,
      'WRONG_MODE_USE_INBOUND',
      'Destination Xuất kho when ASSIGNED'
    );

    // 2d: Controller returns HTTP 409 UNDERLOAD_CONFIRM_REQUIRED when confirmUnderload=false (<80% on 15T truck)
    const underloadCtrlRes = await invokeControllerUpdateStatus(
      shipmentController,
      trip1.shipment.shipmentCode,
      stfTnp.id,
      { status: ShipmentStatus.IN_TRANSIT, confirmUnderload: false }
    );
    assert(underloadCtrlRes.statusCode === 409, `Expected 409, got ${underloadCtrlRes.statusCode}`);
    assert(underloadCtrlRes.payload?.errorCode === 'UNDERLOAD_CONFIRM_REQUIRED', 'Expected UNDERLOAD_CONFIRM_REQUIRED');

    // 2e: Origin dispatches (confirmUnderload: true) via routeCode!
    const dispatch1 = await invokeControllerUpdateStatus(
      shipmentController,
      trip1.route.routeCode,
      stfTnp.id,
      { status: ShipmentStatus.IN_TRANSIT, confirmUnderload: true }
    );
    assert(dispatch1.statusCode === 200, `Dispatch should return 200, got ${dispatch1.statusCode}`);

    const [afterDispShp, afterDispOrd, afterDispStops] = await Promise.all([
      prisma.shipment.findUniqueOrThrow({ where: { id: trip1.shipment.id } }),
      prisma.order.findUniqueOrThrow({ where: { id: ord1.id } }),
      prisma.routeStop.findMany({ where: { routeId: trip1.route.id }, orderBy: { sequence: 'asc' } }),
    ]);
    assert(afterDispShp.status === ShipmentStatus.IN_TRANSIT, 'Shipment 1 must be IN_TRANSIT');
    assert(afterDispOrd.status === OrderStatus.IN_TRANSIT, 'Order 1 must be IN_TRANSIT');
    assert(afterDispStops[0].status === RouteStopStatus.DEPARTED, 'Origin stop must be DEPARTED');

    // 2f: Duplicate Xuất kho at Origin -> ALREADY_IN_TRANSIT; Destination scans Xuất kho -> WRONG_MODE_USE_INBOUND
    await expectErrorWithCode(
      () => shipmentService.updateShipmentStatus(trip1.shipment.shipmentCode, stfTnp.id, { status: ShipmentStatus.IN_TRANSIT }),
      BadRequestException,
      'ALREADY_IN_TRANSIT',
      'Duplicate Xuất kho'
    );
    await expectErrorWithCode(
      () => shipmentService.updateShipmentStatus(trip1.shipment.shipmentCode, stfLt.id, { status: ShipmentStatus.IN_TRANSIT }),
      BadRequestException,
      'WRONG_MODE_USE_INBOUND',
      'Destination Xuất kho when IN_TRANSIT'
    );

    // 2g: Destination receives Nhập kho (AT_HUB) via shipment UUID
    await shipmentService.updateShipmentStatus(trip1.shipment.id, stfLt.id, { status: ShipmentStatus.AT_HUB });
    const [afterInbShp, afterInbOrd, afterInbPkg, afterInbStops] = await Promise.all([
      prisma.shipment.findUniqueOrThrow({ where: { id: trip1.shipment.id } }),
      prisma.order.findUniqueOrThrow({ where: { id: ord1.id } }),
      prisma.package.findUniqueOrThrow({ where: { id: pkg1.id } }),
      prisma.routeStop.findMany({ where: { routeId: trip1.route.id }, orderBy: { sequence: 'asc' } }),
    ]);
    assert(afterInbShp.status === ShipmentStatus.AT_HUB, 'Shipment 1 must be AT_HUB');
    assert(afterInbOrd.status === OrderStatus.AT_HUB, 'Order 1 must be AT_HUB');
    assert(afterInbPkg.currentFacilityId === facLt.id, 'Pkg 1 must move into FAC-TD-LINHTRUNG');
    assert(afterInbStops[1].status === RouteStopStatus.DEPARTED, 'Destination stop must be DEPARTED');

    // 2h: Duplicate Nhập kho at Dest -> ALREADY_AT_DESTINATION; Xuất kho at Origin after AT_HUB -> ALREADY_ARRIVED_AT_HUB
    await expectErrorWithCode(
      () => shipmentService.updateShipmentStatus(trip1.shipment.shipmentCode, stfLt.id, { status: ShipmentStatus.AT_HUB }),
      BadRequestException,
      'ALREADY_AT_DESTINATION',
      'Duplicate Nhập kho at destination'
    );
    await expectErrorWithCode(
      () => shipmentService.updateShipmentStatus(trip1.shipment.shipmentCode, stfTnp.id, { status: ShipmentStatus.IN_TRANSIT }),
      BadRequestException,
      'ALREADY_ARRIVED_AT_HUB',
      'Xuất kho at origin after arrived destination'
    );
    recordPass('CASE-2', 'Tuyến 2 kho (Tăng Nhơn Phú → Linh Trung)', 'Chặn nhầm tab + kho ngoài tuyến + 409 thiếu tải + xuất/nhập kho đồng bộ Order/Package/RouteStop');

    // =========================================================================
    // CASE 3: Multi-Hub 3-Facility Route (Tăng Nhơn Phú -> Kho Tổng HCM -> Linh Trung) + Mid-Route Sealed Tote Auto-Load
    // =========================================================================
    const { order: ord2, pkg: pkg2, tote: tote2 } = await createOrderInTote('02', facTnp.id, facLt.id, ToteStatus.LOADED);
    const { order: ordMid, pkg: pkgMid, tote: toteMid } = await createOrderInTote('MID', facHcm.id, facLt.id, ToteStatus.SEALED);

    const trip2 = await createLinehaulTrip({
      suffix: 'T2',
      originId: facTnp.id,
      destId: facLt.id,
      stops: [
        { facilityId: facTnp.id, stopType: RouteStopType.PICKUP, sequence: 1, addrText: facTnp.facilityName },
        { facilityId: facHcm.id, stopType: RouteStopType.PICKUP, sequence: 2, addrText: facHcm.facilityName },
        { facilityId: facLt.id, stopType: RouteStopType.DELIVERY, sequence: 3, addrText: facLt.facilityName },
      ],
      loadedTotes: [{ toteId: tote2.id, pkgId: pkg2.id, orderId: ord2.id }],
    });

    // 3a: Origin dispatches -> IN_TRANSIT
    await shipmentService.updateShipmentStatus(trip2.shipment.shipmentCode, stfTnp.id, {
      status: ShipmentStatus.IN_TRANSIT,
      confirmUnderload: true,
    });

    // 3b: Intermediate hub (FAC-HUB-HCM) scans Nhập kho (AT_HUB) -> Stop 2 ARRIVED (NOT DEPARTED!), Stop 3 stays PENDING
    await shipmentService.updateShipmentStatus(trip2.shipment.shipmentCode, stfHcm.id, {
      status: ShipmentStatus.AT_HUB,
    });
    const stopsAfterMidArrival = await prisma.routeStop.findMany({
      where: { routeId: trip2.route.id },
      orderBy: { sequence: 'asc' },
    });
    assert(stopsAfterMidArrival[0].status === RouteStopStatus.DEPARTED, 'Stop 1 must be DEPARTED');
    assert(stopsAfterMidArrival[1].status === RouteStopStatus.ARRIVED, 'Intermediate Stop 2 must be ARRIVED (not DEPARTED)');
    assert(stopsAfterMidArrival[2].status === RouteStopStatus.PENDING, 'Dest Stop 3 must remain PENDING');

    // 3c: Duplicate Nhập kho at HCM -> WRONG_MODE_USE_DISPATCH; Premature Nhập kho at Dest -> ALREADY_AT_HUB
    await expectErrorWithCode(
      () => shipmentService.updateShipmentStatus(trip2.shipment.shipmentCode, stfHcm.id, { status: ShipmentStatus.AT_HUB }),
      BadRequestException,
      'WRONG_MODE_USE_DISPATCH',
      'Repeat Nhập kho at intermediate hub HCM'
    );
    await expectErrorWithCode(
      () => shipmentService.updateShipmentStatus(trip2.shipment.shipmentCode, stfLt.id, { status: ShipmentStatus.AT_HUB }),
      BadRequestException,
      'ALREADY_AT_HUB',
      'Premature Nhập kho at Dest while stopped at HCM'
    );

    // 3d: Intermediate hub (FAC-HUB-HCM) dispatches Xuất kho (IN_TRANSIT) -> Stop 2 DEPARTED & SEALED tote auto-loaded!
    const midDispatchRes: any = await shipmentService.updateShipmentStatus(trip2.shipment.shipmentCode, stfHcm.id, {
      status: ShipmentStatus.IN_TRANSIT,
      confirmUnderload: true,
    });
    const [stopsAfterMidDisp, midToteAfter, midOrdAfter, midTransfers] = await Promise.all([
      prisma.routeStop.findMany({ where: { routeId: trip2.route.id }, orderBy: { sequence: 'asc' } }),
      prisma.toteBag.findUniqueOrThrow({ where: { id: toteMid.id } }),
      prisma.order.findUniqueOrThrow({ where: { id: ordMid.id } }),
      prisma.shipmentTransfer.findMany({ where: { shipmentId: trip2.shipment.id } }),
    ]);
    assert(stopsAfterMidDisp[1].status === RouteStopStatus.DEPARTED, 'Intermediate Stop 2 must transition ARRIVED -> DEPARTED');
    assert(midToteAfter.status === ToteStatus.LOADED, 'Sealed tote at HCM must auto-load -> LOADED');
    assert(midOrdAfter.status === OrderStatus.IN_TRANSIT, 'Auto-loaded order at HCM must become IN_TRANSIT');
    assert((midDispatchRes.autoLoadLoadedToteCodes || []).includes(toteMid.toteCode), 'Response must report auto-loaded tote code');
    const hcmArrivalTransfer = midTransfers.find((t) => t.toFacilityId === facHcm.id);
    const hcmDispatchTransfer = midTransfers.find((t) => t.fromFacilityId === facHcm.id);
    assert(hcmArrivalTransfer?.status === TransferStatus.ARRIVED, 'Origin->HCM transfer must remain ARRIVED');
    assert(hcmDispatchTransfer?.status === TransferStatus.IN_TRANSIT, 'HCM->Dest transfer leg must be IN_TRANSIT');

    // 3e: Final Destination (Linh Trung) receives Nhập kho (AT_HUB) -> both orders AT_HUB inside FAC-TD-LINHTRUNG
    await shipmentService.updateShipmentStatus(trip2.shipment.shipmentCode, stfLt.id, { status: ShipmentStatus.AT_HUB });
    const [ord2Final, ordMidFinal, pkgMidFinal, stopsFinal] = await Promise.all([
      prisma.order.findUniqueOrThrow({ where: { id: ord2.id } }),
      prisma.order.findUniqueOrThrow({ where: { id: ordMid.id } }),
      prisma.package.findUniqueOrThrow({ where: { id: pkgMid.id } }),
      prisma.routeStop.findMany({ where: { routeId: trip2.route.id }, orderBy: { sequence: 'asc' } }),
    ]);
    assert(ord2Final.status === OrderStatus.AT_HUB && ordMidFinal.status === OrderStatus.AT_HUB, 'Both orders must be AT_HUB at final dest');
    assert(pkgMidFinal.currentFacilityId === facLt.id, 'Mid-route loaded package must arrive at FAC-TD-LINHTRUNG');
    assert(stopsFinal[2].status === RouteStopStatus.DEPARTED, 'Final stop must be DEPARTED');

    recordPass(
      'CASE-3',
      'Tuyến 3 kho (Tăng Nhơn Phú → Kho Tổng TP.HCM → Linh Trung)',
      `Trạm giữa nhận ARRIVED rồi xuất DEPARTED, tự bốc sọt ${toteMid.toteCode} và bảo toàn ShipmentTransfer từng chặng`
    );

    // =========================================================================
    // CASE 4: Unbound ADMIN dispatch/receive + Finished Shipment Lock + DELIVERY_FAILED Mobile Non-Interference
    // =========================================================================
    const { order: ord3, pkg: pkg3, tote: tote3 } = await createOrderInTote('03', facTnp.id, facLt.id, ToteStatus.LOADED);
    const trip3 = await createLinehaulTrip({
      suffix: 'T3',
      originId: facTnp.id,
      destId: facLt.id,
      stops: [
        { facilityId: facTnp.id, stopType: RouteStopType.PICKUP, sequence: 1, addrText: facTnp.facilityName },
        { facilityId: facLt.id, stopType: RouteStopType.DELIVERY, sequence: 2, addrText: facLt.facilityName },
      ],
      loadedTotes: [{ toteId: tote3.id, pkgId: pkg3.id, orderId: ord3.id }],
    });

    await shipmentService.updateShipmentStatus(trip3.shipment.shipmentCode, adminUser.id, {
      status: ShipmentStatus.IN_TRANSIT,
      confirmUnderload: true,
    });
    await shipmentService.updateShipmentStatus(trip3.shipment.shipmentCode, adminUser.id, {
      status: ShipmentStatus.AT_HUB,
    });
    const shp3AtHub = await prisma.shipment.findUniqueOrThrow({ where: { id: trip3.shipment.id } });
    assert(shp3AtHub.status === ShipmentStatus.AT_HUB, 'Admin AT_HUB failed');

    // Non-guard status DELIVERY_FAILED from mobile still works untouched
    await shipmentService.updateShipmentStatus(trip3.shipment.id, stfLt.id, {
      status: ShipmentStatus.DELIVERY_FAILED,
      notes: 'Mobile test',
    });
    const shp3Failed = await prisma.shipment.findUniqueOrThrow({ where: { id: trip3.shipment.id } });
    assert(shp3Failed.status === ShipmentStatus.DELIVERY_FAILED, 'DELIVERY_FAILED status must not be blocked');

    // Mark DELIVERED and verify scan guard locks finished shipment
    await prisma.shipment.update({ where: { id: trip3.shipment.id }, data: { status: ShipmentStatus.DELIVERED } });
    await expectErrorWithCode(
      () => shipmentService.updateShipmentStatus(trip3.shipment.shipmentCode, stfLt.id, { status: ShipmentStatus.AT_HUB }),
      BadRequestException,
      'SHIPMENT_ALREADY_FINISHED',
      'Scan DELIVERED shipment blocked'
    );

    recordPass(
      'CASE-4',
      'ADMIN không gắn kho, Mobile DELIVERY_FAILED & khóa chuyến đã hoàn tất',
      'Admin xuất/nhập không bị chặn nhầm; DELIVERY_FAILED không bị guard can thiệp; chuyến DELIVERED khóa SHIPMENT_ALREADY_FINISHED'
    );

    console.log(`\n🎉 TẤT CẢ ${results.length}/${results.length} TEST CASES REAL DB ĐỀU ĐẠT!`);
  } finally {
    console.log('\n🧹 Đang dọn dẹp dữ liệu test tạm trong local DB...');
    if (created.orderIds.length > 0) {
      await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: created.orderIds } } });
    }
    if (created.shipmentIds.length > 0) {
      await prisma.warehouseScan.deleteMany({ where: { shipmentId: { in: created.shipmentIds } } });
      await prisma.trackingEvent.deleteMany({ where: { shipmentId: { in: created.shipmentIds } } });
      await prisma.shipmentTransfer.deleteMany({ where: { shipmentId: { in: created.shipmentIds } } });
      await prisma.shipmentPackage.deleteMany({ where: { shipmentId: { in: created.shipmentIds } } });
      await prisma.shipment.deleteMany({ where: { id: { in: created.shipmentIds } } });
    }
    if (created.routeIds.length > 0) {
      await prisma.routeStop.deleteMany({ where: { routeId: { in: created.routeIds } } });
      await prisma.route.deleteMany({ where: { id: { in: created.routeIds } } });
    }
    if (created.toteIds.length > 0) {
      await prisma.warehouseScan.deleteMany({ where: { toteBagId: { in: created.toteIds } } });
      await prisma.toteBag.deleteMany({ where: { id: { in: created.toteIds } } });
    }
    if (created.orderIds.length > 0) {
      await prisma.package.deleteMany({ where: { orderId: { in: created.orderIds } } });
      await prisma.order.deleteMany({ where: { id: { in: created.orderIds } } });
    }
    if (created.customerIds.length > 0) {
      await prisma.customer.deleteMany({ where: { id: { in: created.customerIds } } });
    }
    if (created.userIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: created.userIds } } });
    }
    if (created.addressIds.length > 0) {
      await prisma.address.deleteMany({ where: { id: { in: created.addressIds } } });
    }
    await prisma.$disconnect();
    console.log('✅ Đã dọn sạch dữ liệu test tạm.');
  }
}

main().catch((err) => {
  console.error('❌ [LINEHAUL REAL DB TEST FAILED]', err);
  process.exit(1);
});
