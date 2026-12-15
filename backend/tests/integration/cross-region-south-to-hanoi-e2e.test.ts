import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  DriverEmploymentStatus,
  DriverType,
  FeePayer,
  OrderStatus,
  PaymentMethod,
  PickupType,
  ShippingPaymentTiming,
  ShipmentStatus,
  UserStatus,
  VehicleOperatingStatus,
} from '@prisma/client';
import { prisma } from '../../src/config/prisma';
import { OrderService } from '../../src/services/order.service';
import { ShipmentService } from '../../src/services/shipment.service';
import { standardReturnService } from '../../src/services/returns/standard-return.service';

const orderService = new OrderService();
const shipmentService = new ShipmentService();

interface FacilityInfo {
  id: string;
  facilityCode: string;
  facilityName: string;
  provinceCode: string | null;
  wardCode: string | null;
  wardName: string;
  provinceName: string;
  latitude: number;
  longitude: number;
  staffUserId: string;
  staffUsername: string;
}

interface TempFleet {
  driverUserId: string;
  driverStaffId: string;
  vehicleId: string;
  facilityCode: string;
}

interface OrderPlan {
  alias: string;
  outcome: 'DELIVERED' | 'RETURNED';
  originCode: string;
  destCode: string;
  pickupStreet: string;
  deliveryStreet: string;
  expectedForwardHops: string[];
  expectedReturnHops: string[];
}

describe('E2E (Local Docker DB): Cross-Region South -> Hanoi (12 Facilities, Zone Splitting, Delivery Success + Return Flow)', () => {
  const uniqueSuffix = Date.now().toString().slice(-6);
  const logDir = path.resolve(__dirname, '../logs');
  const logFilePath = path.join(logDir, 'cross-region-south-to-hanoi-audit.log');
  const logLines: string[] = [];

  const log = (msg: string) => {
    const line = `[${new Date().toISOString()}] ${msg}`;
    logLines.push(line);
    console.log(msg);
  };

  const facilityMap = new Map<string, FacilityInfo>();
  const fleetByFacilityCode = new Map<string, TempFleet>();
  const distinctFacilitiesVisited = new Set<string>();

  let customer!: { id: string; userId: string };
  let shipperRole!: { id: string };
  let truckType!: { id: string };

  const createdOrderIds: string[] = [];
  const createdAddressIds: string[] = [];
  const touchedToteIds = new Set<string>();
  const createdShipmentIds = new Set<string>();
  const createdRouteIds = new Set<string>();
  const createdFleets: TempFleet[] = [];

  async function loadFacilityInfo(facilityCode: string): Promise<FacilityInfo> {
    const fac = await prisma.facility.findUniqueOrThrow({
      where: { facilityCode },
      include: {
        address: {
          include: {
            wardRelation: {
              include: { province: true },
            },
          },
        },
        staffMembers: {
          where: {
            user: {
              role: { roleCode: 'STAFF' },
              status: UserStatus.ACTIVE,
            },
          },
          include: { user: { select: { id: true, username: true } } },
          take: 1,
        },
      },
    });

    const staff = fac.staffMembers[0];
    assert.ok(staff, `Facility ${facilityCode} must have an active STAFF user`);

    const info: FacilityInfo = {
      id: fac.id,
      facilityCode: fac.facilityCode,
      facilityName: fac.facilityName,
      provinceCode: fac.address?.wardRelation?.provinceCode ?? null,
      wardCode: fac.address?.wardCode ?? null,
      wardName: fac.address?.wardRelation?.fullName || fac.address?.wardRelation?.name || '',
      provinceName:
        fac.address?.wardRelation?.province?.fullName ||
        fac.address?.wardRelation?.province?.name ||
        '',
      latitude: fac.address?.latitude ?? 10.8,
      longitude: fac.address?.longitude ?? 106.7,
      staffUserId: staff.user.id,
      staffUsername: staff.user.username,
    };
    facilityMap.set(facilityCode, info);
    return info;
  }

  async function createEphemeralFleet(facilityCode: string, tag: string): Promise<TempFleet> {
    const fac = facilityMap.get(facilityCode);
    assert.ok(fac, `Missing facility info for ${facilityCode}`);

    const driverUserId = crypto.randomUUID();
    const driverStaffId = crypto.randomUUID();
    const vehicleId = crypto.randomUUID();

    await prisma.user.create({
      data: {
        id: driverUserId,
        username: `e2e_cr_${tag}_${uniqueSuffix}`,
        passwordHash: 'noop',
        status: UserStatus.ACTIVE,
        roleId: shipperRole.id,
      },
    });

    await prisma.staff.create({
      data: {
        id: driverStaffId,
        userId: driverUserId,
        employeeCode: `E2E-CR-${tag.toUpperCase()}-${uniqueSuffix}`,
        fullName: `E2E Linehaul ${facilityCode}`,
        phone: `097${Math.floor(1000000 + Math.random() * 8999999)}`,
        email: `e2e_cr_${tag}_${uniqueSuffix}@test.local`,
        citizenId: `079${uniqueSuffix}${tag.slice(0, 3).padEnd(3, '0')}`,
        position: `Tài xế Test Trung Chuyển ${facilityCode}`,
        assignedFacilityId: fac.id,
        driverLicenseNumber: `E2E-GPLX-${tag}-${uniqueSuffix}`,
        driverLicenseClass: 'FC',
        employmentStatus: DriverEmploymentStatus.ACTIVE,
        hireDate: new Date(),
      },
    });

    await prisma.staffDriverType.create({
      data: { staffId: driverStaffId, driverType: DriverType.LINEHAUL_TRANSFER },
    });

    await prisma.vehicle.create({
      data: {
        id: vehicleId,
        vehicleCode: `E2E-VH-${tag.toUpperCase()}-${uniqueSuffix}`,
        plateNumber: `51C-${tag.slice(0, 3).toUpperCase()}${uniqueSuffix.slice(-3)}`,
        vehicleTypeId: truckType.id,
        assignedFacilityId: fac.id,
        maxWeight: 10000,
        maxVolume: 45,
        isRefrigerated: false,
        operatingStatus: VehicleOperatingStatus.ACTIVE,
      },
    });

    await prisma.driverVehicleAssignment.create({
      data: {
        driverId: driverStaffId,
        vehicleId,
        assignedFrom: new Date(),
        isActive: true,
      },
    });

    const fleet: TempFleet = { driverUserId, driverStaffId, vehicleId, facilityCode };
    createdFleets.push(fleet);
    fleetByFacilityCode.set(facilityCode, fleet);
    return fleet;
  }

  async function dispatchToteHop(params: {
    fromCode: string;
    toCode: string;
    toteCodes: string[];
    label: string;
  }) {
    const fromFac = facilityMap.get(params.fromCode)!;
    const toFac = facilityMap.get(params.toCode)!;
    const fleet = fleetByFacilityCode.get(params.fromCode)!;

    let shipmentId: string | null = null;
    for (const toteCode of params.toteCodes) {
      await orderService.sealToteBag(toteCode);
      const loadRes = await shipmentService.loadToteIntoShipment(fleet.driverUserId, toteCode);
      shipmentId = loadRes.shipmentId;
      createdShipmentIds.add(loadRes.shipmentId);
      if (loadRes.routeId) createdRouteIds.add(loadRes.routeId);
    }

    assert.ok(shipmentId, `Shipment must exist for ${params.label}`);
    const ship = await prisma.shipment.findUniqueOrThrow({ where: { id: shipmentId } });
    assert.equal(
      ship.destinationFacilityId,
      toFac.id,
      `[${params.label}] Shipment destination must equal ${params.toCode} (actual: ${ship.destinationFacilityId})`
    );

    await shipmentService.updateShipmentStatus(shipmentId, fromFac.staffUserId, {
      status: ShipmentStatus.IN_TRANSIT,
      confirmUnderload: true,
    } as any);

    await shipmentService.updateShipmentStatus(shipmentId, toFac.staffUserId, {
      status: ShipmentStatus.AT_HUB,
    } as any);

    log(
      `[SHIPMENT] ${params.label}: ${params.fromCode} -> ${params.toCode} | Shipment=${ship.shipmentCode} | Totes=[${params.toteCodes.join(', ')}] | IN_TRANSIT -> AT_HUB OK`
    );

    return ship;
  }

  before(async () => {
    const [cust, sRole, vType] = await Promise.all([
      prisma.customer.findFirstOrThrow({
        where: { user: { username: 'cust_thuduc_1' } },
        select: { id: true, userId: true },
      }),
      prisma.role.findUniqueOrThrow({ where: { roleCode: 'SHIPPER' } }),
      prisma.vehicleType.findUniqueOrThrow({ where: { typeCode: 'TRUCK_1T5' } }),
    ]);

    customer = cust;
    shipperRole = sRole;
    truckType = vType;

    const targetFacilityCodes = [
      // Origin Ward Stations (TP.HCM - 2 facilities)
      'FAC-W-26842', // P. Tăng Nhơn Phú
      'FAC-W-26824', // P. Thủ Đức
      // Origin Hubs / Sorting Center (2 facilities)
      'FAC-HUB-PROV-79', // Kho Tổng TP.HCM
      'FAC-SC-REGION5', // Tổng Kho Miền 5 (Miền Nam)
      // Destination Sorting Center / Hub (2 facilities)
      'FAC-SC-REGION2', // Tổng Kho Miền 2 (Miền Bắc)
      'FAC-HUB-PROV-01', // Kho Tổng TP. Hà Nội
      // Destination Ward Stations in Hà Nội (6 facilities -> total 12 facilities)
      'FAC-W-09556', // P. Hà Đông
      'FAC-W-00004', // P. Ba Đình
      'FAC-W-00008', // P. Ngọc Hà
      'FAC-W-00070', // P. Hoàn Kiếm
      'FAC-W-00103', // P. Tây Hồ
      'FAC-W-00145', // P. Long Biên
    ];

    for (const code of targetFacilityCodes) {
      await loadFacilityInfo(code);
    }

    // Create temporary linehaul fleets for all sending facilities (including Hà Đông for reverse return)
    const sendingCodes = [
      'FAC-W-26842',
      'FAC-W-26824',
      'FAC-HUB-PROV-79',
      'FAC-SC-REGION5',
      'FAC-SC-REGION2',
      'FAC-HUB-PROV-01',
      'FAC-W-09556',
    ];
    for (let i = 0; i < sendingCodes.length; i++) {
      await createEphemeralFleet(sendingCodes[i], `f${i}`);
    }
  });

  after(async () => {
    try {
      const toteIds = Array.from(touchedToteIds);
      const shipmentIds = Array.from(createdShipmentIds);
      const routeIds = Array.from(createdRouteIds);

      if (createdOrderIds.length > 0) {
        await prisma.orderPaymentAudit.deleteMany({
          where: { orderPayment: { orderId: { in: createdOrderIds } } },
        });
        await prisma.orderPayment.deleteMany({
          where: { orderId: { in: createdOrderIds } },
        });
        await prisma.warehouseScan.deleteMany({
          where: { package: { orderId: { in: createdOrderIds } } },
        });
        await prisma.shipmentPackage.deleteMany({
          where: { package: { orderId: { in: createdOrderIds } } },
        });
        await prisma.orderStatusHistory.deleteMany({
          where: { orderId: { in: createdOrderIds } },
        });
        await prisma.package.deleteMany({
          where: { orderId: { in: createdOrderIds } },
        });
        await prisma.order.deleteMany({
          where: { id: { in: createdOrderIds } },
        });
      }

      if (toteIds.length > 0) {
        await prisma.warehouseScan.deleteMany({ where: { toteBagId: { in: toteIds } } });
        await prisma.toteBag.deleteMany({ where: { id: { in: toteIds } } });
      }

      if (shipmentIds.length > 0) {
        await prisma.deliveryProof.deleteMany({
          where: {
            routeStop: {
              OR: [
                { shipmentId: { in: shipmentIds } },
                ...(routeIds.length > 0 ? [{ routeId: { in: routeIds } }] : []),
              ],
            },
          },
        });
        await prisma.trackingEvent.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
        await prisma.warehouseScan.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
        await prisma.shipmentTransfer.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
        await prisma.routeStop.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
        await prisma.shipment.deleteMany({ where: { id: { in: shipmentIds } } });
      }

      if (routeIds.length > 0) {
        await prisma.deliveryProof.deleteMany({
          where: { routeStop: { routeId: { in: routeIds } } },
        });
        await prisma.routeStop.deleteMany({ where: { routeId: { in: routeIds } } });
        await prisma.route.deleteMany({ where: { id: { in: routeIds } } });
      }

      if (createdAddressIds.length > 0) {
        await prisma.address.deleteMany({
          where: {
            id: { in: createdAddressIds },
            customerAddresses: { none: {} },
            facilities: { none: {} },
            pickupOrders: { none: {} },
            deliveryOrders: { none: {} },
          },
        });
      }

      const tempStaffIds = createdFleets.map((f) => f.driverStaffId);
      const tempUserIds = createdFleets.map((f) => f.driverUserId);
      const tempVehIds = createdFleets.map((f) => f.vehicleId);

      if (tempStaffIds.length > 0) {
        await prisma.driverVehicleAssignment.deleteMany({
          where: { driverId: { in: tempStaffIds } },
        });
        await prisma.staffDriverType.deleteMany({
          where: { staffId: { in: tempStaffIds } },
        });
        await prisma.staff.deleteMany({
          where: { id: { in: tempStaffIds } },
        });
      }
      if (tempVehIds.length > 0) {
        await prisma.vehicle.deleteMany({
          where: { id: { in: tempVehIds } },
        });
      }
      if (tempUserIds.length > 0) {
        await prisma.user.deleteMany({
          where: { id: { in: tempUserIds } },
        });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  it('executes 12-facility South -> Hanoi flow (6 DELIVERED + 1 fail-3x RETURNED to origin) and exports full audit log', async () => {
    log('================================================================================');
    log('CROSS-REGION E2E AUDIT TEST: MIỀN NAM (TP.HCM) -> MIỀN BẮC (HÀ NỘI)');
    log(`Run Suffix: ${uniqueSuffix} | Facilities Registered: ${facilityMap.size}`);
    log('================================================================================');

    for (const fac of facilityMap.values()) {
      log(
        `[FACILITY] ${fac.facilityCode} | ${fac.facilityName} | Province=${fac.provinceCode} | Ward=${fac.wardCode} | Staff=${fac.staffUsername}`
      );
    }

    const orderPlans: OrderPlan[] = [
      {
        alias: 'S1_HADONG_OK',
        outcome: 'DELIVERED',
        originCode: 'FAC-W-26842',
        destCode: 'FAC-W-09556',
        pickupStreet: '97 Đường Man Thiện',
        deliveryStreet: '96A Trần Phú',
        expectedForwardHops: ['FAC-W-26842', 'FAC-HUB-PROV-79', 'FAC-SC-REGION5', 'FAC-SC-REGION2', 'FAC-HUB-PROV-01', 'FAC-W-09556'],
        expectedReturnHops: [],
      },
      {
        alias: 'S2_BADINH_OK',
        outcome: 'DELIVERED',
        originCode: 'FAC-W-26824',
        destCode: 'FAC-W-00004',
        pickupStreet: '18 Hoàng Diệu 2',
        deliveryStreet: '37 Nguyễn Huệ',
        expectedForwardHops: ['FAC-W-26824', 'FAC-HUB-PROV-79', 'FAC-SC-REGION5', 'FAC-SC-REGION2', 'FAC-HUB-PROV-01', 'FAC-W-00004'],
        expectedReturnHops: [],
      },
      {
        alias: 'S3_NGOCHA_OK',
        outcome: 'DELIVERED',
        originCode: 'FAC-W-26842',
        destCode: 'FAC-W-00008',
        pickupStreet: '12 Lê Văn Việt',
        deliveryStreet: '52 Đội Cấn',
        expectedForwardHops: ['FAC-W-26842', 'FAC-HUB-PROV-79', 'FAC-SC-REGION5', 'FAC-SC-REGION2', 'FAC-HUB-PROV-01', 'FAC-W-00008'],
        expectedReturnHops: [],
      },
      {
        alias: 'S4_HOANKIEM_OK',
        outcome: 'DELIVERED',
        originCode: 'FAC-W-26842',
        destCode: 'FAC-W-00070',
        pickupStreet: '45 Đình Phong Phú',
        deliveryStreet: '25 Hàng Bạc',
        expectedForwardHops: ['FAC-W-26842', 'FAC-HUB-PROV-79', 'FAC-SC-REGION5', 'FAC-SC-REGION2', 'FAC-HUB-PROV-01', 'FAC-W-00070'],
        expectedReturnHops: [],
      },
      {
        alias: 'S5_TAYHO_OK',
        outcome: 'DELIVERED',
        originCode: 'FAC-W-26824',
        destCode: 'FAC-W-00103',
        pickupStreet: '180 Đặng Văn Bi',
        deliveryStreet: '108 Lạc Long Quân',
        expectedForwardHops: ['FAC-W-26824', 'FAC-HUB-PROV-79', 'FAC-SC-REGION5', 'FAC-SC-REGION2', 'FAC-HUB-PROV-01', 'FAC-W-00103'],
        expectedReturnHops: [],
      },
      {
        alias: 'S6_LONGBIEN_OK',
        outcome: 'DELIVERED',
        originCode: 'FAC-W-26842',
        destCode: 'FAC-W-00145',
        pickupStreet: '120 Đường Lò Lu',
        deliveryStreet: '88 Nguyễn Văn Cừ',
        expectedForwardHops: ['FAC-W-26842', 'FAC-HUB-PROV-79', 'FAC-SC-REGION5', 'FAC-SC-REGION2', 'FAC-HUB-PROV-01', 'FAC-W-00145'],
        expectedReturnHops: [],
      },
      {
        alias: 'R1_HADONG_FAIL_RETURN',
        outcome: 'RETURNED',
        originCode: 'FAC-W-26842',
        destCode: 'FAC-W-09556',
        pickupStreet: '97 Đường Man Thiện (Đơn hoàn)',
        deliveryStreet: '10 Quang Trung (Khách từ chối)',
        expectedForwardHops: ['FAC-W-26842', 'FAC-HUB-PROV-79', 'FAC-SC-REGION5', 'FAC-SC-REGION2', 'FAC-HUB-PROV-01', 'FAC-W-09556'],
        expectedReturnHops: ['FAC-HUB-PROV-01', 'FAC-SC-REGION2', 'FAC-SC-REGION5', 'FAC-HUB-PROV-79', 'FAC-W-26842'],
      },
    ];

    const createdOrders = new Map<string, { plan: OrderPlan; order: any }>();

    // =========================================================================
    // STEP 1: Create all 7 real orders via OrderService.createOrder & verify auto facility resolution
    // =========================================================================
    log('\n--- STEP 1: CREATE ORDERS & VERIFY ORIGIN / DESTINATION FACILITY MATCHING ---');
    for (const plan of orderPlans) {
      const originFac = facilityMap.get(plan.originCode)!;
      const destFac = facilityMap.get(plan.destCode)!;

      const created = await orderService.createOrder(customer.userId, ['CUSTOMER'], {
        serviceCode: 'STANDARD',
        pickupType: PickupType.PICKUP,
        pickupAddress: {
          addressLine1: plan.pickupStreet,
          ward: originFac.wardName,
          province: originFac.provinceName,
          wardCode: originFac.wardCode!,
          latitude: originFac.latitude,
          longitude: originFac.longitude,
        },
        deliveryAddress: {
          addressLine1: plan.deliveryStreet,
          ward: destFac.wardName,
          province: destFac.provinceName,
          wardCode: destFac.wardCode!,
          latitude: destFac.latitude,
          longitude: destFac.longitude,
        },
        senderContact: { fullName: `Shop ${plan.originCode}`, phone: '0903000001' },
        receiverContact: { fullName: `Khách ${plan.alias}`, phone: '0912000999' },
        feePayer: FeePayer.SENDER,
        shippingPaymentTiming: ShippingPaymentTiming.ON_PICKUP,
        paymentMethod: PaymentMethod.CASH,
        packages: [
          {
            weight: 1.5,
            length: 25,
            width: 20,
            height: 15,
            storageType: 'NORMAL',
            description: `Hàng test liên miền ${plan.alias}`,
          },
        ],
      });

      createdOrderIds.push(created.id);
      if (created.pickupAddressId) createdAddressIds.push(created.pickupAddressId);
      if (created.deliveryAddressId) createdAddressIds.push(created.deliveryAddressId);

      assert.equal(
        created.originFacilityId,
        originFac.id,
        `[${plan.alias}] Expected originFacility ${plan.originCode}`
      );
      assert.equal(
        created.destinationFacilityId,
        destFac.id,
        `[${plan.alias}] Expected destinationFacility ${plan.destCode}`
      );

      createdOrders.set(plan.alias, { plan, order: created });
      log(
        `[CREATE] ${plan.alias} (${created.orderCode}): ${originFac.facilityCode} (${originFac.wardName}) -> ${destFac.facilityCode} (${destFac.wardName}) | Fee=${created.estimatedShippingFee}`
      );
    }

    // Mark all 7 orders PICKED_UP (after driver pickup simulation)
    await prisma.order.updateMany({
      where: { id: { in: createdOrderIds } },
      data: { status: OrderStatus.PICKED_UP },
    });
    for (const id of createdOrderIds) {
      await prisma.orderStatusHistory.create({
        data: {
          orderId: id,
          status: OrderStatus.PICKED_UP,
          changedByUserId: customer.userId,
          reason: 'Shipper đã lấy hàng, đưa về bưu cục gửi (E2E)',
        },
      });
    }

    // =========================================================================
    // STEP 2: Scan at 2 Origin Ward Stations (FAC-W-26842 & FAC-W-26824) -> Dispatch to Hub HCM
    // =========================================================================
    log('\n--- STEP 2: ORIGIN WARD STATIONS (FAC-W-26842 & FAC-W-26824) -> FAC-HUB-PROV-79 ---');
    const hubHcm = facilityMap.get('FAC-HUB-PROV-79')!;
    const originTotesByStation = new Map<string, Set<string>>([
      ['FAC-W-26842', new Set()],
      ['FAC-W-26824', new Set()],
    ]);

    for (const { plan, order } of createdOrders.values()) {
      const originFac = facilityMap.get(plan.originCode)!;
      distinctFacilitiesVisited.add(originFac.facilityCode);

      const scan = await orderService.assignPackageToZone(
        order.orderCode,
        undefined,
        originFac.staffUserId,
        undefined,
        undefined,
        originFac.id
      );
      if (scan.toteId) touchedToteIds.add(scan.toteId);
      assert.equal(scan.zoneCode, 'ZONE-W-PROVINCE-DISPATCH');

      const tote = await prisma.toteBag.findUniqueOrThrow({ where: { id: scan.toteId! } });
      assert.equal(tote.destinationFacilityId, hubHcm.id);
      originTotesByStation.get(plan.originCode)!.add(scan.toteCode!);

      log(
        `[SCAN] ${order.orderCode} @ ${originFac.facilityCode} -> Zone=${scan.zoneCode} | Tote=${scan.toteCode} | NextHop=FAC-HUB-PROV-79`
      );
    }

    assert.equal(
      originTotesByStation.get('FAC-W-26842')!.size,
      1,
      'All orders at FAC-W-26842 going to FAC-HUB-PROV-79 must share 1 tote'
    );
    assert.equal(
      originTotesByStation.get('FAC-W-26824')!.size,
      1,
      'All orders at FAC-W-26824 going to FAC-HUB-PROV-79 must share 1 tote'
    );

    await dispatchToteHop({
      fromCode: 'FAC-W-26842',
      toCode: 'FAC-HUB-PROV-79',
      toteCodes: Array.from(originTotesByStation.get('FAC-W-26842')!),
      label: 'FWD-LEG1-TNP->HCM',
    });
    await dispatchToteHop({
      fromCode: 'FAC-W-26824',
      toCode: 'FAC-HUB-PROV-79',
      toteCodes: Array.from(originTotesByStation.get('FAC-W-26824')!),
      label: 'FWD-LEG1-TD->HCM',
    });

    // =========================================================================
    // STEP 3: Provincial Hub TP.HCM (FAC-HUB-PROV-79) -> ZONE-P-INTER-HUB -> FAC-SC-REGION5
    // =========================================================================
    log('\n--- STEP 3: HUB TP.HCM (FAC-HUB-PROV-79) -> ZONE-P-INTER-HUB -> FAC-SC-REGION5 ---');
    distinctFacilitiesVisited.add('FAC-HUB-PROV-79');
    const scSouth = facilityMap.get('FAC-SC-REGION5')!;
    const hub79Totes = new Set<string>();

    for (const { order } of createdOrders.values()) {
      const scan = await orderService.assignPackageToZone(
        order.orderCode,
        undefined,
        hubHcm.staffUserId,
        undefined,
        undefined,
        hubHcm.id
      );
      if (scan.toteId) touchedToteIds.add(scan.toteId);
      assert.equal(scan.zoneCode, 'ZONE-P-INTER-HUB');
      const tote = await prisma.toteBag.findUniqueOrThrow({ where: { id: scan.toteId! } });
      assert.equal(tote.destinationFacilityId, scSouth.id);
      hub79Totes.add(scan.toteCode!);
      log(
        `[SCAN] ${order.orderCode} @ FAC-HUB-PROV-79 -> Zone=${scan.zoneCode} | Tote=${scan.toteCode} | NextHop=FAC-SC-REGION5`
      );
    }

    await dispatchToteHop({
      fromCode: 'FAC-HUB-PROV-79',
      toCode: 'FAC-SC-REGION5',
      toteCodes: Array.from(hub79Totes),
      label: 'FWD-LEG2-HCM->SC5',
    });

    // =========================================================================
    // STEP 4: Sorting Center Miền 5 (FAC-SC-REGION5) -> ZONE-S-NORTH-DISPATCH -> FAC-SC-REGION2
    // =========================================================================
    log('\n--- STEP 4: SC MIỀN NAM (FAC-SC-REGION5) -> ZONE-S-NORTH-DISPATCH -> FAC-SC-REGION2 ---');
    distinctFacilitiesVisited.add('FAC-SC-REGION5');
    const scNorth = facilityMap.get('FAC-SC-REGION2')!;
    const sc5Totes = new Set<string>();

    for (const { order } of createdOrders.values()) {
      const scan = await orderService.assignPackageToZone(
        order.orderCode,
        undefined,
        scSouth.staffUserId,
        undefined,
        undefined,
        scSouth.id
      );
      if (scan.toteId) touchedToteIds.add(scan.toteId);
      assert.equal(scan.zoneCode, 'ZONE-S-NORTH-DISPATCH');
      const tote = await prisma.toteBag.findUniqueOrThrow({ where: { id: scan.toteId! } });
      assert.equal(tote.destinationFacilityId, scNorth.id);
      sc5Totes.add(scan.toteCode!);
      log(
        `[SCAN] ${order.orderCode} @ FAC-SC-REGION5 -> Zone=${scan.zoneCode} | Tote=${scan.toteCode} | NextHop=FAC-SC-REGION2`
      );
    }

    await dispatchToteHop({
      fromCode: 'FAC-SC-REGION5',
      toCode: 'FAC-SC-REGION2',
      toteCodes: Array.from(sc5Totes),
      label: 'FWD-LEG3-SC5->SC2',
    });

    // =========================================================================
    // STEP 5: Sorting Center Miền 2 (FAC-SC-REGION2) -> ZONE-N-DISPATCH-HANOI -> FAC-HUB-PROV-01
    // =========================================================================
    log('\n--- STEP 5: SC MIỀN BẮC (FAC-SC-REGION2) -> ZONE-N-DISPATCH-HANOI -> FAC-HUB-PROV-01 ---');
    distinctFacilitiesVisited.add('FAC-SC-REGION2');
    const hubHn = facilityMap.get('FAC-HUB-PROV-01')!;
    const sc2Totes = new Set<string>();

    for (const { order } of createdOrders.values()) {
      const scan = await orderService.assignPackageToZone(
        order.orderCode,
        undefined,
        scNorth.staffUserId,
        undefined,
        undefined,
        scNorth.id
      );
      if (scan.toteId) touchedToteIds.add(scan.toteId);
      assert.equal(scan.zoneCode, 'ZONE-N-DISPATCH-HANOI');
      const tote = await prisma.toteBag.findUniqueOrThrow({ where: { id: scan.toteId! } });
      assert.equal(tote.destinationFacilityId, hubHn.id);
      sc2Totes.add(scan.toteCode!);
      log(
        `[SCAN] ${order.orderCode} @ FAC-SC-REGION2 -> Zone=${scan.zoneCode} | Tote=${scan.toteCode} | NextHop=FAC-HUB-PROV-01`
      );
    }

    await dispatchToteHop({
      fromCode: 'FAC-SC-REGION2',
      toCode: 'FAC-HUB-PROV-01',
      toteCodes: Array.from(sc2Totes),
      label: 'FWD-LEG4-SC2->HN',
    });

    // =========================================================================
    // STEP 6: Provincial Hub Hà Nội (FAC-HUB-PROV-01) -> ZONE-P-INTRA-PROVINCE
    //         Must split into 6 SEPARATE totes (one per destination Hanoi ward!)
    // =========================================================================
    log('\n--- STEP 6: HUB HÀ NỘI (FAC-HUB-PROV-01) -> ZONE-P-INTRA-PROVINCE (SPLIT 6 WARDS) ---');
    distinctFacilitiesVisited.add('FAC-HUB-PROV-01');
    const hnTotesByDestCode = new Map<string, string>();
    const hnToteIdSet = new Set<string>();

    for (const { plan, order } of createdOrders.values()) {
      const destFac = facilityMap.get(plan.destCode)!;
      const scan = await orderService.assignPackageToZone(
        order.orderCode,
        undefined,
        hubHn.staffUserId,
        undefined,
        undefined,
        hubHn.id
      );
      if (scan.toteId) touchedToteIds.add(scan.toteId);
      assert.equal(scan.zoneCode, 'ZONE-P-INTRA-PROVINCE');
      const tote = await prisma.toteBag.findUniqueOrThrow({ where: { id: scan.toteId! } });
      assert.equal(tote.destinationFacilityId, destFac.id);

      const prevTote = hnTotesByDestCode.get(plan.destCode);
      if (prevTote) {
        assert.equal(
          scan.toteCode,
          prevTote,
          `Orders for same dest ${plan.destCode} (S1 & R1 at Hà Đông) must share 1 tote`
        );
      } else {
        hnTotesByDestCode.set(plan.destCode, scan.toteCode!);
      }
      hnToteIdSet.add(scan.toteId!);

      log(
        `[SCAN] ${order.orderCode} @ FAC-HUB-PROV-01 -> Zone=${scan.zoneCode} | Tote=${scan.toteCode} | NextHop=${plan.destCode} (${destFac.wardName})`
      );
    }

    assert.equal(
      hnToteIdSet.size,
      6,
      '7 orders across 6 distinct Hà Nội wards MUST split into exactly 6 separate totes at Hub Hà Nội'
    );
    log(`[ASSERT OK] Hub Hà Nội split 7 orders into ${hnToteIdSet.size} separate destination totes.`);

    // Verify truck direction guard: loading Hà Đông tote + Ba Đình tote onto same truck MUST BE BLOCKED!
    const haDongToteCode = hnTotesByDestCode.get('FAC-W-09556')!;
    const baDinhToteCode = hnTotesByDestCode.get('FAC-W-00004')!;
    await orderService.sealToteBag(haDongToteCode);
    await orderService.sealToteBag(baDinhToteCode);

    const hnFleet = fleetByFacilityCode.get('FAC-HUB-PROV-01')!;
    const guardLoad = await shipmentService.loadToteIntoShipment(hnFleet.driverUserId, haDongToteCode);
    createdShipmentIds.add(guardLoad.shipmentId);
    if (guardLoad.routeId) createdRouteIds.add(guardLoad.routeId);

    await assert.rejects(
      () => shipmentService.loadToteIntoShipment(hnFleet.driverUserId, baDinhToteCode),
      (err: any) => err?.errorCode === 'TOTE_DESTINATION_MISMATCH'
    );
    log(`[GUARD OK] Blocked loading Ba Đình tote (${baDinhToteCode}) onto Hà Đông truck (${haDongToteCode}) -> TOTE_DESTINATION_MISMATCH`);

    // Finish dispatching Hà Đông shipment first
    const haDongFac = facilityMap.get('FAC-W-09556')!;
    await shipmentService.updateShipmentStatus(guardLoad.shipmentId, hubHn.staffUserId, {
      status: ShipmentStatus.IN_TRANSIT,
      confirmUnderload: true,
    } as any);
    await shipmentService.updateShipmentStatus(guardLoad.shipmentId, haDongFac.staffUserId, {
      status: ShipmentStatus.AT_HUB,
    } as any);
    log(`[SHIPMENT] FWD-LEG5-HN->FAC-W-09556: FAC-HUB-PROV-01 -> FAC-W-09556 | IN_TRANSIT -> AT_HUB OK`);

    // Dispatch remaining 5 Hà Nội ward totes sequentially
    for (const [destCode, toteCode] of hnTotesByDestCode.entries()) {
      if (destCode === 'FAC-W-09556') continue;
      await dispatchToteHop({
        fromCode: 'FAC-HUB-PROV-01',
        toCode: destCode,
        toteCodes: [toteCode],
        label: `FWD-LEG5-HN->${destCode}`,
      });
    }

    // =========================================================================
    // STEP 7: At 6 Hà Nội Ward Stations -> Scan into ZONE-W-LOCAL -> Deliver S1..S6 & Fail R1 x3
    // =========================================================================
    log('\n--- STEP 7: 6 HÀ NỘI WARD STATIONS -> ZONE-W-LOCAL -> DELIVERY SUCCESS (S1..S6) & FAIL-3X (R1) ---');

    for (const { plan, order } of createdOrders.values()) {
      const destFac = facilityMap.get(plan.destCode)!;
      distinctFacilitiesVisited.add(destFac.facilityCode);

      const scanLocal = await orderService.assignPackageToZone(
        order.orderCode,
        undefined,
        destFac.staffUserId,
        undefined,
        undefined,
        destFac.id
      );
      if (scanLocal.toteId) touchedToteIds.add(scanLocal.toteId);
      assert.equal(scanLocal.zoneCode, 'ZONE-W-LOCAL', `[${plan.alias}] Arrival at ${plan.destCode} must enter ZONE-W-LOCAL`);
      const localTote = await prisma.toteBag.findUniqueOrThrow({ where: { id: scanLocal.toteId! } });
      assert.equal(localTote.destinationFacilityId, null);

      log(
        `[SCAN] ${order.orderCode} @ ${destFac.facilityCode} (${destFac.wardName}) -> Zone=${scanLocal.zoneCode} | Tote=${scanLocal.toteCode} | NextHop=LOCAL_DELIVERY`
      );

      if (plan.outcome === 'DELIVERED') {
        await orderService.updateStatus(order.id, { status: OrderStatus.OUT_FOR_DELIVERY, reason: 'Shipper xuất phát giao hàng (E2E)' }, destFac.staffUserId, ['STAFF']);
        await orderService.updateStatus(order.id, { status: OrderStatus.DELIVERED, reason: 'Giao thành công tới người nhận tại Hà Nội (E2E)' }, destFac.staffUserId, ['STAFF']);
        await orderService.updateStatus(order.id, { status: OrderStatus.COMPLETED, reason: 'Hoàn tất đơn hàng (E2E)' }, destFac.staffUserId, ['STAFF']);
        log(`[DELIVERED] ${plan.alias} (${order.orderCode}) @ ${destFac.facilityCode} -> OUT_FOR_DELIVERY -> DELIVERED -> COMPLETED`);
      } else {
        // R1: Fail 3 times (1 initial + 2 mandatory redelivery attempts)
        for (let attempt = 1; attempt <= 3; attempt++) {
          await orderService.updateStatus(
            order.id,
            { status: OrderStatus.OUT_FOR_DELIVERY, reason: `Giao hàng lần ${attempt} (E2E)` },
            destFac.staffUserId,
            ['STAFF']
          );
          await orderService.updateStatus(
            order.id,
            { status: OrderStatus.DELIVERY_FAILED, reason: `Người nhận không nghe máy / từ chối nhận lần ${attempt} (E2E)` },
            destFac.staffUserId,
            ['STAFF']
          );
          log(`[FAIL #${attempt}] ${plan.alias} (${order.orderCode}) @ ${destFac.facilityCode} -> DELIVERY_FAILED`);

          if (attempt < 3) {
            await assert.rejects(
              () =>
                orderService.updateStatus(
                  order.id,
                  { status: OrderStatus.RETURNING, reason: 'Thử chuyển hoàn sớm' },
                  destFac.staffUserId,
                  ['STAFF']
                ),
              (err: any) => String(err?.message || '').includes('Bắt buộc cho đi giao lại đủ 2 lần')
            );
            log(`[GUARD OK] Blocked premature RETURNING at failure attempt #${attempt}/3`);

            await orderService.updateStatus(
              order.id,
              { status: OrderStatus.AT_HUB, reason: `Đưa lại vào kho để giao lại lần ${attempt + 1} (E2E)` },
              destFac.staffUserId,
              ['STAFF']
            );
          }
        }

        // After 3 failures -> transition to RETURNING
        await orderService.updateStatus(
          order.id,
          { status: OrderStatus.RETURNING, reason: 'Giao thất bại 3/3 lần -> Kích hoạt chuyển hoàn về TP.HCM (E2E)' },
          destFac.staffUserId,
          ['STAFF']
        );
        log(`[RETURN STARTED] ${plan.alias} (${order.orderCode}) @ ${destFac.facilityCode} -> RETURNING`);
      }
    }

    // =========================================================================
    // STEP 8: REVERSE RETURN JOURNEY OF R1
    //         FAC-W-09556 -> FAC-HUB-PROV-01 -> FAC-SC-REGION2 -> FAC-SC-REGION5 -> FAC-HUB-PROV-79 -> FAC-W-26842
    // =========================================================================
    log('\n--- STEP 8: REVERSE RETURN PIPELINE FOR R1 (HÀ ĐÔNG -> HÀ NỘI -> MIỀN 2 -> MIỀN 5 -> TP.HCM -> TĂNG NHƠN PHÚ) ---');
    const r1 = createdOrders.get('R1_HADONG_FAIL_RETURN')!.order;

    const returnLegs: Array<{
      fromCode: string;
      toCode: string;
      expectedZone: string;
      label: string;
    }> = [
      { fromCode: 'FAC-W-09556', toCode: 'FAC-HUB-PROV-01', expectedZone: 'ZONE-W-RETURN', label: 'RET-LEG1-HADONG->HN' },
      { fromCode: 'FAC-HUB-PROV-01', toCode: 'FAC-SC-REGION2', expectedZone: 'ZONE-P-INTER-HUB', label: 'RET-LEG2-HN->SC2' },
      { fromCode: 'FAC-SC-REGION2', toCode: 'FAC-SC-REGION5', expectedZone: 'ZONE-N-SOUTH-DISPATCH', label: 'RET-LEG3-SC2->SC5' },
      { fromCode: 'FAC-SC-REGION5', toCode: 'FAC-HUB-PROV-79', expectedZone: 'ZONE-S-DISPATCH-HCM', label: 'RET-LEG4-SC5->HCM' },
      { fromCode: 'FAC-HUB-PROV-79', toCode: 'FAC-W-26842', expectedZone: 'ZONE-P-INTRA-PROVINCE', label: 'RET-LEG5-HCM->TNP' },
    ];

    for (const leg of returnLegs) {
      const fromFac = facilityMap.get(leg.fromCode)!;
      const toFac = facilityMap.get(leg.toCode)!;

      const scanRet = await orderService.assignPackageToZone(
        r1.orderCode,
        undefined,
        fromFac.staffUserId,
        undefined,
        undefined,
        fromFac.id
      );
      if (scanRet.toteId) touchedToteIds.add(scanRet.toteId);

      assert.equal(
        scanRet.zoneCode,
        leg.expectedZone,
        `[RETURN ${leg.label}] Expected zone ${leg.expectedZone} at ${leg.fromCode}, got ${scanRet.zoneCode}`
      );

      const retTote = await prisma.toteBag.findUniqueOrThrow({ where: { id: scanRet.toteId! } });
      assert.equal(
        retTote.destinationFacilityId,
        toFac.id,
        `[RETURN ${leg.label}] Tote next-hop must point to ${leg.toCode}`
      );

      // Guard: ensure status remained RETURNING (never flipped back to AT_HUB!)
      const r1Check = await prisma.order.findUniqueOrThrow({ where: { id: r1.id } });
      assert.equal(r1Check.status, OrderStatus.RETURNING, `[RETURN ${leg.label}] Order status must stay RETURNING`);

      log(
        `[RETURN SCAN] ${r1.orderCode} @ ${leg.fromCode} -> Zone=${scanRet.zoneCode} | Tote=${scanRet.toteCode} | NextHop=${leg.toCode}`
      );

      await dispatchToteHop({
        fromCode: leg.fromCode,
        toCode: leg.toCode,
        toteCodes: [scanRet.toteCode!],
        label: leg.label,
      });
    }

    // Final arrival at origin station FAC-W-26842 (P. Tăng Nhơn Phú)
    const tnpFac = facilityMap.get('FAC-W-26842')!;
    const finalOriginScan = await orderService.assignPackageToZone(
      r1.orderCode,
      undefined,
      tnpFac.staffUserId,
      undefined,
      undefined,
      tnpFac.id
    );
    if (finalOriginScan.toteId) touchedToteIds.add(finalOriginScan.toteId);
    assert.equal(finalOriginScan.zoneCode, 'ZONE-W-RETURN');
    const finalOriginTote = await prisma.toteBag.findUniqueOrThrow({ where: { id: finalOriginScan.toteId! } });
    assert.equal(
      finalOriginTote.destinationFacilityId,
      null,
      'Returning package arrived at origin FAC-W-26842 must have next-hop = null'
    );
    log(
      `[RETURN ARRIVED ORIGIN] ${r1.orderCode} @ FAC-W-26842 -> Zone=${finalOriginScan.zoneCode} | Tote=${finalOriginScan.toteCode} | NextHop=null (Ready to return to sender)`
    );

    // Finalize RETURNING -> RETURNED at origin station
    const returnRes = await standardReturnService.confirmStandardReturnToSender({
      orderId: r1.id,
      userId: tnpFac.staffUserId,
      userRoles: ['STAFF'],
      reason: 'Shop đã nhận lại hàng hoàn sau 3 lần giao thất bại tại Hà Đông (E2E)',
    });
    assert.equal(returnRes.order.status, OrderStatus.RETURNED);
    assert.equal(returnRes.forwardShippingRefunded, false);
    assert.ok(returnRes.returnShippingFee > 0);
    log(
      `[RETURN FINALIZED] ${r1.orderCode} -> Status=${returnRes.order.status} | ReturnFee(70%)=${returnRes.returnShippingFee} đ`
    );

    // =========================================================================
    // STEP 9: FULL DB AUDIT & RECONCILIATION (VERIFY NO WRONG FACILITY / WRONG RETURN)
    // =========================================================================
    log('\n================================================================================');
    log('FINAL DB RECONCILIATION & FACILITY PATH AUDIT');
    log('================================================================================');
    assert.ok(
      distinctFacilitiesVisited.size >= 10,
      `Expected >= 10 distinct facilities visited, got ${distinctFacilitiesVisited.size}`
    );
    log(`Total distinct facilities covered: ${distinctFacilitiesVisited.size} (${Array.from(distinctFacilitiesVisited).join(', ')})`);

    for (const { plan, order } of createdOrders.values()) {
      const dbOrder = await prisma.order.findUniqueOrThrow({
        where: { id: order.id },
        include: {
          package: {
            include: {
              warehouseScans: {
                include: {
                  facility: { select: { facilityCode: true, facilityName: true } },
                  toteBag: {
                    include: {
                      destinationFacility: { select: { facilityCode: true } },
                    },
                  },
                },
                orderBy: { scannedAt: 'asc' },
              },
              shipmentPackages: {
                include: {
                  shipment: {
                    include: {
                      originFacility: { select: { facilityCode: true } },
                      destinationFacility: { select: { facilityCode: true } },
                    },
                  },
                },
              },
            },
          },
          statusHistory: {
            orderBy: { createdAt: 'asc' },
          },
        },
      });

      const scanPath = (dbOrder.package?.warehouseScans || [])
        .filter((s) => s.toteBagId !== null)
        .map((s) => s.facility.facilityCode);
      const expectedTotalPath = [...plan.expectedForwardHops, ...plan.expectedReturnHops];

      assert.deepEqual(
        scanPath,
        expectedTotalPath,
        `[${plan.alias}] Facility scan path mismatch!\nExpected: ${expectedTotalPath.join(' -> ')}\nActual:   ${scanPath.join(' -> ')}`
      );

      log(`\n--- ORDER AUDIT: ${plan.alias} (${dbOrder.orderCode}) | FinalStatus=${dbOrder.status} ---`);
      log(`  Expected Path: ${expectedTotalPath.join(' -> ')}`);
      log(`  Actual Path  : ${scanPath.join(' -> ')}  [MATCH 100%]`);
      log(`  Warehouse Scans (${dbOrder.package?.warehouseScans.length}):`);
      for (const sc of dbOrder.package?.warehouseScans || []) {
        log(
          `    - @ ${sc.facility.facilityCode} (${sc.facility.facilityName}) | Type=${sc.toteBagId ? 'ZONE_PACK' : 'GATE_IN'} | Zone=${sc.toteBag?.zoneCode ?? 'RECEIVING'} | Tote=${sc.toteBag?.toteCode ?? '-'} | ToteDest=${sc.toteBag?.destinationFacility?.facilityCode ?? 'LOCAL/ORIGIN'}`
        );
      }
      log(`  Shipments (${dbOrder.package?.shipmentPackages.length}):`);
      for (const sp of dbOrder.package?.shipmentPackages || []) {
        log(
          `    - ${sp.shipment.shipmentCode}: ${sp.shipment.originFacility?.facilityCode} -> ${sp.shipment.destinationFacility?.facilityCode} [${sp.shipment.status}]`
        );
      }
      log(`  Status History (${dbOrder.statusHistory.length}):`);
      for (const hist of dbOrder.statusHistory) {
        log(`    - [${hist.createdAt.toISOString()}] ${hist.status}: ${hist.reason || ''}`);
      }
    }

    fs.mkdirSync(logDir, { recursive: true });
    fs.writeFileSync(logFilePath, logLines.join('\n') + '\n', 'utf8');
    console.log(`\nAudit log written to: ${logFilePath}`);
  });
});
