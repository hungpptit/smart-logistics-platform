import assert from 'node:assert/strict';
import crypto from 'node:crypto';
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

const orderService = new OrderService();
const shipmentService = new ShipmentService();

describe('E2E (Local Docker DB): Tote Next-Hop Splitting & Linehaul Direction Guards', () => {
  const uniqueSuffix = Date.now().toString().slice(-6);

  // Real facilities from seeded DB
  let wsTangNhonPhu!: { id: string; facilityCode: string; provinceCode: string | null };
  let wsSaiGon!: { id: string; facilityCode: string; provinceCode: string | null };
  let wsVungTau!: { id: string; facilityCode: string; provinceCode: string | null };
  let wsTayNinh!: { id: string; facilityCode: string; provinceCode: string | null };
  let hubHcm!: { id: string; facilityCode: string; provinceCode: string | null };

  let staffTangNhonPhu!: { userId: string };
  let staffHubHcm!: { userId: string };
  let staffSaiGon!: { userId: string };
  let customer!: { id: string; userId: string };
  let standardService!: { id: string };

  // Ephemeral linehaul driver + vehicle at FAC-HUB-PROV-79 & FAC-W-26842 so real seed drivers are untouched
  let tempDriverUserIdHub: string | null = null;
  let tempDriverStaffIdHub: string | null = null;
  let tempVehicleIdHub: string | null = null;
  let tempDriverUserIdWs: string | null = null;
  let tempDriverStaffIdWs: string | null = null;
  let tempVehicleIdWs: string | null = null;

  const createdOrderIds: string[] = [];
  const createdAddressIds: string[] = [];
  const touchedToteIds = new Set<string>();
  const createdShipmentIds = new Set<string>();
  const createdRouteIds = new Set<string>();

  async function createTestOrder(params: {
    code: string;
    originFacilityId: string;
    destinationFacilityId: string;
    pickupWardCode: string;
    deliveryWardCode: string;
    status: OrderStatus;
  }) {
    const pickupAddr = await prisma.address.create({
      data: {
        addressLine1: `E2E Pickup ${params.code}`,
        wardCode: params.pickupWardCode,
        country: 'Vietnam',
        latitude: 10.84,
        longitude: 106.79,
      },
    });
    const deliveryAddr = await prisma.address.create({
      data: {
        addressLine1: `E2E Delivery ${params.code}`,
        wardCode: params.deliveryWardCode,
        country: 'Vietnam',
        latitude: 10.77,
        longitude: 106.7,
      },
    });
    createdAddressIds.push(pickupAddr.id, deliveryAddr.id);

    const ord = await prisma.order.create({
      data: {
        orderCode: params.code,
        customerId: customer.id,
        serviceId: standardService.id,
        originFacilityId: params.originFacilityId,
        destinationFacilityId: params.destinationFacilityId,
        pickupAddressId: pickupAddr.id,
        pickupAddressText: `E2E Pickup ${params.code}`,
        pickupLatitude: 10.84,
        pickupLongitude: 106.79,
        deliveryAddressId: deliveryAddr.id,
        deliveryAddressText: `E2E Delivery ${params.code}`,
        deliveryLatitude: 10.77,
        deliveryLongitude: 106.7,
        receiverName: 'Receiver E2E',
        receiverPhone: '0900000002',
        status: params.status,
        estimatedShippingFee: 30000,
        deliveryFailedCount: 0,
        createdBy: customer.userId,
      },
    });
    createdOrderIds.push(ord.id);

    await prisma.package.create({
      data: {
        orderId: ord.id,
        packageCode: `PKG-${params.code}`,
        weight: 1.2,
        length: 20,
        width: 15,
        height: 10,
        volume: 0.003,
        currentFacilityId: params.originFacilityId,
      },
    });

    return ord;
  }

  before(async () => {
    const [
      tnp,
      sg,
      vt,
      tn,
      hub79,
      sTnp,
      sHub79,
      sSg,
      cust,
      svc,
      shipperRole,
      truckType,
    ] = await Promise.all([
      prisma.facility.findUniqueOrThrow({
        where: { facilityCode: 'FAC-W-26842' },
        select: { id: true, facilityCode: true, provinceCode: true },
      }),
      prisma.facility.findUniqueOrThrow({
        where: { facilityCode: 'FAC-W-26740' },
        select: { id: true, facilityCode: true, provinceCode: true },
      }),
      prisma.facility.findUniqueOrThrow({
        where: { facilityCode: 'FAC-W-26506' },
        select: { id: true, facilityCode: true, provinceCode: true },
      }),
      prisma.facility.findUniqueOrThrow({
        where: { facilityCode: 'FAC-W-25552' },
        select: { id: true, facilityCode: true, provinceCode: true },
      }),
      prisma.facility.findUniqueOrThrow({
        where: { facilityCode: 'FAC-HUB-PROV-79' },
        select: { id: true, facilityCode: true, provinceCode: true },
      }),
      prisma.staff.findFirstOrThrow({
        where: { user: { username: 'stf_w_26842' } },
        select: { userId: true },
      }),
      prisma.staff.findFirstOrThrow({
        where: { user: { username: 'stf_hub_hcm_1' } },
        select: { userId: true },
      }),
      prisma.staff.findFirstOrThrow({
        where: { user: { username: 'stf_w_26740' } },
        select: { userId: true },
      }),
      prisma.customer.findFirstOrThrow({
        select: { id: true, userId: true },
      }),
      prisma.service.findFirstOrThrow({
        where: { serviceCode: 'STANDARD' },
        select: { id: true },
      }),
      prisma.role.findUniqueOrThrow({ where: { roleCode: 'SHIPPER' } }),
      prisma.vehicleType.findUniqueOrThrow({ where: { typeCode: 'TRUCK_1T5' } }),
    ]);

    wsTangNhonPhu = tnp;
    wsSaiGon = sg;
    wsVungTau = vt;
    wsTayNinh = tn;
    hubHcm = hub79;
    staffTangNhonPhu = sTnp;
    staffHubHcm = sHub79;
    staffSaiGon = sSg;
    customer = cust;
    standardService = svc;

    // Create ephemeral Linehaul driver + truck for Hub 79
    tempDriverUserIdHub = crypto.randomUUID();
    tempDriverStaffIdHub = crypto.randomUUID();
    tempVehicleIdHub = crypto.randomUUID();
    await prisma.user.create({
      data: {
        id: tempDriverUserIdHub,
        username: `e2e_lh_hub_${uniqueSuffix}`,
        passwordHash: 'noop',
        status: UserStatus.ACTIVE,
        roleId: shipperRole.id,
      },
    });
    await prisma.staff.create({
      data: {
        id: tempDriverStaffIdHub,
        userId: tempDriverUserIdHub,
        employeeCode: `E2E-LH-HUB-${uniqueSuffix}`,
        fullName: 'E2E Linehaul Hub 79',
        phone: `0988${uniqueSuffix}`,
        email: `e2e_lh_hub_${uniqueSuffix}@test.local`,
        citizenId: `079${uniqueSuffix}111`,
        position: 'Tài xế Test Trung Chuyển',
        assignedFacilityId: hubHcm.id,
        driverLicenseNumber: `E2E-GPLX-${uniqueSuffix}`,
        driverLicenseClass: 'C',
        employmentStatus: DriverEmploymentStatus.ACTIVE,
        hireDate: new Date(),
      },
    });
    await prisma.staffDriverType.create({
      data: { staffId: tempDriverStaffIdHub, driverType: DriverType.LINEHAUL_TRANSFER },
    });
    await prisma.vehicle.create({
      data: {
        id: tempVehicleIdHub,
        vehicleCode: `E2E-VEH-HUB-${uniqueSuffix}`,
        plateNumber: `51E-${uniqueSuffix}`,
        vehicleTypeId: truckType.id,
        assignedFacilityId: hubHcm.id,
        maxWeight: 5000,
        maxVolume: 20,
        isRefrigerated: false,
        operatingStatus: VehicleOperatingStatus.ACTIVE,
      },
    });
    await prisma.driverVehicleAssignment.create({
      data: {
        driverId: tempDriverStaffIdHub,
        vehicleId: tempVehicleIdHub,
        assignedFrom: new Date(),
        isActive: true,
      },
    });

    // Create ephemeral Linehaul driver + truck for Ward Station 26842
    tempDriverUserIdWs = crypto.randomUUID();
    tempDriverStaffIdWs = crypto.randomUUID();
    tempVehicleIdWs = crypto.randomUUID();
    await prisma.user.create({
      data: {
        id: tempDriverUserIdWs,
        username: `e2e_lh_ws_${uniqueSuffix}`,
        passwordHash: 'noop',
        status: UserStatus.ACTIVE,
        roleId: shipperRole.id,
      },
    });
    await prisma.staff.create({
      data: {
        id: tempDriverStaffIdWs,
        userId: tempDriverUserIdWs,
        employeeCode: `E2E-LH-WS-${uniqueSuffix}`,
        fullName: 'E2E Linehaul WS 26842',
        phone: `0987${uniqueSuffix}`,
        email: `e2e_lh_ws_${uniqueSuffix}@test.local`,
        citizenId: `079${uniqueSuffix}222`,
        position: 'Tài xế Test Trung Chuyển',
        assignedFacilityId: wsTangNhonPhu.id,
        driverLicenseNumber: `E2E-GPLX2-${uniqueSuffix}`,
        driverLicenseClass: 'C',
        employmentStatus: DriverEmploymentStatus.ACTIVE,
        hireDate: new Date(),
      },
    });
    await prisma.staffDriverType.create({
      data: { staffId: tempDriverStaffIdWs, driverType: DriverType.LINEHAUL_TRANSFER },
    });
    await prisma.vehicle.create({
      data: {
        id: tempVehicleIdWs,
        vehicleCode: `E2E-VEH-WS-${uniqueSuffix}`,
        plateNumber: `51F-${uniqueSuffix}`,
        vehicleTypeId: truckType.id,
        assignedFacilityId: wsTangNhonPhu.id,
        maxWeight: 5000,
        maxVolume: 20,
        isRefrigerated: false,
        operatingStatus: VehicleOperatingStatus.ACTIVE,
      },
    });
    await prisma.driverVehicleAssignment.create({
      data: {
        driverId: tempDriverStaffIdWs,
        vehicleId: tempVehicleIdWs,
        assignedFrom: new Date(),
        isActive: true,
      },
    });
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
        await prisma.trackingEvent.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
        await prisma.warehouseScan.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
        await prisma.shipmentTransfer.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
        await prisma.routeStop.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
        await prisma.shipment.deleteMany({ where: { id: { in: shipmentIds } } });
      }

      if (routeIds.length > 0) {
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

      const tempStaffIds = [tempDriverStaffIdHub, tempDriverStaffIdWs].filter(
        (v): v is string => Boolean(v)
      );
      const tempUserIds = [tempDriverUserIdHub, tempDriverUserIdWs].filter(
        (v): v is string => Boolean(v)
      );
      const tempVehIds = [tempVehicleIdHub, tempVehicleIdWs].filter(
        (v): v is string => Boolean(v)
      );

      if (tempStaffIds.length > 0) {
        await prisma.driverVehicleAssignment.deleteMany({
          where: { driverId: { in: tempStaffIds } },
        });
        await prisma.staffDriverType.deleteMany({ where: { staffId: { in: tempStaffIds } } });
        await prisma.staff.deleteMany({ where: { id: { in: tempStaffIds } } });
      }
      if (tempVehIds.length > 0) {
        await prisma.vehicle.deleteMany({ where: { id: { in: tempVehIds } } });
      }
      if (tempUserIds.length > 0) {
        await prisma.user.deleteMany({ where: { id: { in: tempUserIds } } });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  it('splits intra-province orders by next-hop ward at Provincial Hub, merges them upward at origin ward, and blocks cross-direction & LOCAL truck loads', async () => {
    const codeA = `ORD-E2E-SG-${uniqueSuffix}`;
    const codeB = `ORD-E2E-VT-${uniqueSuffix}`;
    const codeLocal = `ORD-E2E-LOC-${uniqueSuffix}`;
    const codeUp2 = `ORD-E2E-UP2-${uniqueSuffix}`;
    const codeRet = `ORD-E2E-RET-${uniqueSuffix}`;

    const [ordA, ordB, ordLocal, ordUp2, ordRet] = await Promise.all([
      // Tang Nhon Phu (26842) -> Phuong Sai Gon (26740)
      createTestOrder({
        code: codeA,
        originFacilityId: wsTangNhonPhu.id,
        destinationFacilityId: wsSaiGon.id,
        pickupWardCode: '26842',
        deliveryWardCode: '26740',
        status: OrderStatus.PICKED_UP,
      }),
      // Tang Nhon Phu (26842) -> Phuong Vung Tau (26506)
      createTestOrder({
        code: codeB,
        originFacilityId: wsTangNhonPhu.id,
        destinationFacilityId: wsVungTau.id,
        pickupWardCode: '26842',
        deliveryWardCode: '26506',
        status: OrderStatus.PICKED_UP,
      }),
      // Tang Nhon Phu -> Tang Nhon Phu (LOCAL)
      createTestOrder({
        code: codeLocal,
        originFacilityId: wsTangNhonPhu.id,
        destinationFacilityId: wsTangNhonPhu.id,
        pickupWardCode: '26842',
        deliveryWardCode: '26842',
        status: OrderStatus.PICKED_UP,
      }),
      // Second upward order from Tang Nhon Phu -> Vung Tau (for same-hop auto-load check at WS)
      createTestOrder({
        code: codeUp2,
        originFacilityId: wsTangNhonPhu.id,
        destinationFacilityId: wsVungTau.id,
        pickupWardCode: '26842',
        deliveryWardCode: '26506',
        status: OrderStatus.PICKED_UP,
      }),
      // Returning order: origin Tang Nhon Phu (HCM), dest Tay Ninh, currently at Hub 79
      createTestOrder({
        code: codeRet,
        originFacilityId: wsTangNhonPhu.id,
        destinationFacilityId: wsTayNinh.id,
        pickupWardCode: '26842',
        deliveryWardCode: '25552',
        status: OrderStatus.RETURNING,
      }),
    ]);

    // -----------------------------------------------------------------------
    // 1. At Origin Ward Station (FAC-W-26842):
    //    ordA (Sai Gon) & ordB (Vung Tau) both go next to FAC-HUB-PROV-79 -> MUST merge into SAME OPEN tote!
    //    ordLocal stays in ZONE-W-LOCAL -> destinationFacilityId === null
    // -----------------------------------------------------------------------
    const scanAOrigin = await orderService.assignPackageToZone(
      codeA,
      undefined,
      staffTangNhonPhu.userId,
      undefined,
      undefined,
      wsTangNhonPhu.id
    );
    const scanBOrigin = await orderService.assignPackageToZone(
      codeB,
      undefined,
      staffTangNhonPhu.userId,
      undefined,
      undefined,
      wsTangNhonPhu.id
    );
    const scanLocal = await orderService.assignPackageToZone(
      codeLocal,
      undefined,
      staffTangNhonPhu.userId,
      undefined,
      undefined,
      wsTangNhonPhu.id
    );

    if (scanAOrigin.toteId) touchedToteIds.add(scanAOrigin.toteId);
    if (scanBOrigin.toteId) touchedToteIds.add(scanBOrigin.toteId);
    if (scanLocal.toteId) touchedToteIds.add(scanLocal.toteId);

    assert.equal(scanAOrigin.zoneCode, 'ZONE-W-PROVINCE-DISPATCH');
    assert.equal(scanBOrigin.zoneCode, 'ZONE-W-PROVINCE-DISPATCH');
    assert.equal(
      scanAOrigin.toteId,
      scanBOrigin.toteId,
      'Same next-hop facility (FAC-HUB-PROV-79) at origin ward must share 1 tote'
    );

    const originDispatchTote = await prisma.toteBag.findUniqueOrThrow({
      where: { id: scanAOrigin.toteId! },
    });
    assert.equal(originDispatchTote.destinationFacilityId, hubHcm.id);

    assert.equal(scanLocal.zoneCode, 'ZONE-W-LOCAL');
    const localTote = await prisma.toteBag.findUniqueOrThrow({
      where: { id: scanLocal.toteId! },
    });
    assert.equal(localTote.destinationFacilityId, null);

    // Seal both totes at WS 26842, then create a second SEALED dispatch tote via ordUp2
    await orderService.sealToteBag(scanAOrigin.toteCode!);
    await orderService.sealToteBag(scanLocal.toteCode!);

    const scanUp2 = await orderService.assignPackageToZone(
      codeUp2,
      undefined,
      staffTangNhonPhu.userId,
      undefined,
      undefined,
      wsTangNhonPhu.id
    );
    if (scanUp2.toteId) touchedToteIds.add(scanUp2.toteId);
    assert.notEqual(scanUp2.toteId, scanAOrigin.toteId, 'New tote opened after first was SEALED');
    await orderService.sealToteBag(scanUp2.toteCode!);

    // Manual scan of ZONE-W-LOCAL onto linehaul truck MUST be blocked!
    await assert.rejects(
      () => shipmentService.loadToteIntoShipment(tempDriverUserIdWs!, scanLocal.toteCode!),
      (err: any) => err?.errorCode === 'TOTE_LOCAL_NOT_FOR_LINEHAUL'
    );

    // Driver loads first dispatch tote -> Shipment destined for FAC-HUB-PROV-79
    const wsLoadRes = await shipmentService.loadToteIntoShipment(
      tempDriverUserIdWs!,
      scanAOrigin.toteCode!
    );
    createdShipmentIds.add(wsLoadRes.shipmentId);
    if (wsLoadRes.routeId) createdRouteIds.add(wsLoadRes.routeId);
    const wsShipment = await prisma.shipment.findUniqueOrThrow({
      where: { id: wsLoadRes.shipmentId },
    });
    assert.equal(wsShipment.destinationFacilityId, hubHcm.id);

    // Gate Out (IN_TRANSIT) at WS 26842:
    // MUST auto-load scanUp2 (SEALED, same dest = hubHcm) and MUST SKIP localTote (ZONE-W-LOCAL)!
    await shipmentService.updateShipmentStatus(wsLoadRes.shipmentId, staffTangNhonPhu.userId, {
      status: ShipmentStatus.IN_TRANSIT,
      confirmUnderload: true,
    } as any);

    const [up2AfterDispatch, localAfterDispatch] = await Promise.all([
      prisma.toteBag.findUniqueOrThrow({ where: { id: scanUp2.toteId! } }),
      prisma.toteBag.findUniqueOrThrow({ where: { id: localTote.id } }),
    ]);
    assert.equal(up2AfterDispatch.status, 'LOADED', 'Matching SEALED dispatch tote must auto-load');
    assert.equal(localAfterDispatch.status, 'SEALED', 'LOCAL tote must NEVER auto-load onto linehaul truck');

    // Real Gate In (AT_HUB) at Hub 79 before sorting packages into Hub 79 zones
    await shipmentService.updateShipmentStatus(wsLoadRes.shipmentId, staffHubHcm.userId, {
      status: ShipmentStatus.AT_HUB,
    } as any);

    // -----------------------------------------------------------------------
    // 2. At Provincial Hub 79 (FAC-HUB-PROV-79):
    //    ordA (Sai Gon) & ordB (Vung Tau) both enter ZONE-P-INTRA-PROVINCE,
    //    but MUST split into 2 SEPARATE totes by destinationFacilityId!
    // -----------------------------------------------------------------------
    const scanAHub = await orderService.assignPackageToZone(
      codeA,
      undefined,
      staffHubHcm.userId,
      undefined,
      undefined,
      hubHcm.id
    );
    const scanBHub = await orderService.assignPackageToZone(
      codeB,
      undefined,
      staffHubHcm.userId,
      undefined,
      undefined,
      hubHcm.id
    );
    if (scanAHub.toteId) touchedToteIds.add(scanAHub.toteId);
    if (scanBHub.toteId) touchedToteIds.add(scanBHub.toteId);

    assert.equal(scanAHub.zoneCode, 'ZONE-P-INTRA-PROVINCE');
    assert.equal(scanBHub.zoneCode, 'ZONE-P-INTRA-PROVINCE');
    assert.notEqual(
      scanAHub.toteId,
      scanBHub.toteId,
      'Orders for Sai Gon and Vung Tau inside ZONE-P-INTRA-PROVINCE MUST split into separate totes'
    );

    const [toteHubA, toteHubB] = await Promise.all([
      prisma.toteBag.findUniqueOrThrow({ where: { id: scanAHub.toteId! } }),
      prisma.toteBag.findUniqueOrThrow({ where: { id: scanBHub.toteId! } }),
    ]);
    assert.equal(toteHubA.destinationFacilityId, wsSaiGon.id);
    assert.equal(toteHubB.destinationFacilityId, wsVungTau.id);

    // Check getZoneTotes exposes destination metadata for warehouse UI
    const zoneOverview = await orderService.getZoneTotes(hubHcm.id);
    const intraZone = zoneOverview.find((z: any) => z.zoneCode === 'ZONE-P-INTRA-PROVINCE');
    const apiToteA = intraZone?.totes.find((t: any) => t.id === toteHubA.id);
    const apiToteB = intraZone?.totes.find((t: any) => t.id === toteHubB.id);
    assert.equal(apiToteA?.destinationFacilityId, wsSaiGon.id);
    assert.equal(apiToteB?.destinationFacilityId, wsVungTau.id);

    // -----------------------------------------------------------------------
    // 3. Truck loading direction guard at Hub 79:
    //    Driver loads toteHubA (Sai Gon) -> tries to load toteHubB (Vung Tau) onto same truck -> MUST BLOCK!
    //    And shipment.destinationFacilityId + RouteStop MUST NOT be overwritten!
    // -----------------------------------------------------------------------
    await orderService.sealToteBag(scanAHub.toteCode!);
    await orderService.sealToteBag(scanBHub.toteCode!);

    const hubLoadA = await shipmentService.loadToteIntoShipment(
      tempDriverUserIdHub!,
      scanAHub.toteCode!
    );
    createdShipmentIds.add(hubLoadA.shipmentId);
    if (hubLoadA.routeId) createdRouteIds.add(hubLoadA.routeId);
    const hubShipmentA = await prisma.shipment.findUniqueOrThrow({
      where: { id: hubLoadA.shipmentId },
    });
    assert.equal(hubShipmentA.destinationFacilityId, wsSaiGon.id);

    await assert.rejects(
      () => shipmentService.loadToteIntoShipment(tempDriverUserIdHub!, scanBHub.toteCode!),
      (err: any) => err?.errorCode === 'TOTE_DESTINATION_MISMATCH'
    );

    const [shipAfterMismatch, stopsAfterMismatch, toteBAfterMismatch] = await Promise.all([
      prisma.shipment.findUniqueOrThrow({ where: { id: hubLoadA.shipmentId } }),
      prisma.routeStop.findMany({
        where: { routeId: hubLoadA.routeId! },
        orderBy: { sequence: 'asc' },
      }),
      prisma.toteBag.findUniqueOrThrow({ where: { id: toteHubB.id } }),
    ]);
    assert.equal(
      shipAfterMismatch.destinationFacilityId,
      wsSaiGon.id,
      'Shipment destinationFacilityId must NOT be overwritten'
    );
    assert.equal(
      stopsAfterMismatch[stopsAfterMismatch.length - 1]?.facilityId,
      wsSaiGon.id,
      'Last RouteStop must remain Sai Gon'
    );
    assert.equal(toteBAfterMismatch.status, 'SEALED', 'Rejected Vung Tau tote must stay SEALED');

    // Auto-load on Gate Out (IN_TRANSIT) for Sai Gon truck MUST NOT pick up Vung Tau tote!
    const gateOutHub = await shipmentService.updateShipmentStatus(
      hubLoadA.shipmentId,
      staffHubHcm.userId,
      { status: ShipmentStatus.IN_TRANSIT, confirmUnderload: true } as any
    );
    const toteBAfterGateOut = await prisma.toteBag.findUniqueOrThrow({ where: { id: toteHubB.id } });
    assert.equal(toteBAfterGateOut.status, 'SEALED', 'Vung Tau tote must NOT auto-load onto Sai Gon truck');
    assert.equal(
      gateOutHub.autoLoad?.skippedCount ?? 0,
      0,
      'Other-direction totes must be skipped silently without false alarm warnings'
    );

    // -----------------------------------------------------------------------
    // 4. RETURNING order at Hub 79:
    //    Origin = Tang Nhon Phu (HCM), Dest = Tay Ninh -> when scanned at Hub 79 in RETURNING status,
    //    tote destinationFacilityId MUST point back to Tang Nhon Phu (wsTangNhonPhu.id), NOT Tay Ninh!
    // -----------------------------------------------------------------------
    const scanRetHub = await orderService.assignPackageToZone(
      codeRet,
      undefined,
      staffHubHcm.userId,
      undefined,
      undefined,
      hubHcm.id
    );
    if (scanRetHub.toteId) touchedToteIds.add(scanRetHub.toteId);
    const toteRetHub = await prisma.toteBag.findUniqueOrThrow({
      where: { id: scanRetHub.toteId! },
    });
    assert.equal(
      toteRetHub.destinationFacilityId,
      wsTangNhonPhu.id,
      'RETURNING order at Hub 79 must pack into a tote heading back to origin ward (Tang Nhon Phu)'
    );

    // Close hubLoadA cleanly at Sai Gon so ephemeral Hub driver has no open shipment left
    await shipmentService.updateShipmentStatus(hubLoadA.shipmentId, staffSaiGon.userId, {
      status: ShipmentStatus.AT_HUB,
    } as any);
    await shipmentService.updateShipmentStatus(wsLoadRes.shipmentId, staffHubHcm.userId, {
      status: ShipmentStatus.COMPLETED,
    } as any);
    await shipmentService.updateShipmentStatus(hubLoadA.shipmentId, staffSaiGon.userId, {
      status: ShipmentStatus.COMPLETED,
    } as any);
  });

  it('creates real orders via OrderService.createOrder using new post-merger ward names (no wardCode/facilityIds) and runs full 3 -> 2 -> 3 automated flow', async () => {
    // Clean any leftover totes from test 1 in DB before testing auto-packing
    const resOrderSg = await orderService.createOrder(customer.userId, ['CUSTOMER'], {
      serviceCode: 'STANDARD',
      pickupType: PickupType.PICKUP,
      pickupAddress: {
        addressLine1: '97 Man Thiện',
        ward: 'Phường Tăng Nhơn Phú',
        province: 'Thành phố Hồ Chí Minh',
        latitude: 10.848,
        longitude: 106.787,
      },
      deliveryAddress: {
        addressLine1: '25 Lê Lợi',
        ward: 'Phường Sài Gòn',
        province: 'Thành phố Hồ Chí Minh',
        latitude: 10.773,
        longitude: 106.701,
      },
      senderContact: { fullName: 'Shop Tăng Nhơn Phú', phone: '0903000001' },
      receiverContact: { fullName: 'Khách Sài Gòn', phone: '0902000001' },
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
          description: 'Quần áo đóng thùng',
        },
      ],
    });

    const resOrderVt = await orderService.createOrder(customer.userId, ['CUSTOMER'], {
      serviceCode: 'STANDARD',
      pickupType: PickupType.PICKUP,
      pickupAddress: {
        addressLine1: '97 Man Thiện',
        ward: 'Phường Tăng Nhơn Phú',
        province: 'Thành phố Hồ Chí Minh',
        latitude: 10.848,
        longitude: 106.787,
      },
      deliveryAddress: {
        addressLine1: '10 Hoàng Hoa Thám',
        ward: 'Phường Vũng Tàu',
        province: 'Thành phố Hồ Chí Minh',
        latitude: 10.336,
        longitude: 107.078,
      },
      senderContact: { fullName: 'Shop Tăng Nhơn Phú', phone: '0903000001' },
      receiverContact: { fullName: 'Khách Vũng Tàu', phone: '0902000002' },
      feePayer: FeePayer.SENDER,
      shippingPaymentTiming: ShippingPaymentTiming.ON_PICKUP,
      paymentMethod: PaymentMethod.CASH,
      packages: [
        {
          weight: 2.0,
          length: 30,
          width: 20,
          height: 15,
          storageType: 'NORMAL',
          description: 'Hàng gia dụng',
        },
      ],
    });

    createdOrderIds.push(resOrderSg.id, resOrderVt.id);
    if (resOrderSg.pickupAddressId) createdAddressIds.push(resOrderSg.pickupAddressId);
    if (resOrderSg.deliveryAddressId) createdAddressIds.push(resOrderSg.deliveryAddressId);
    if (resOrderVt.pickupAddressId) createdAddressIds.push(resOrderVt.pickupAddressId);
    if (resOrderVt.deliveryAddressId) createdAddressIds.push(resOrderVt.deliveryAddressId);

    // 1. Verify automatic facility resolution for post-merger HCM wards
    assert.equal(resOrderSg.originFacilityId, wsTangNhonPhu.id, 'Must auto-match origin FAC-W-26842');
    assert.equal(resOrderSg.destinationFacilityId, wsSaiGon.id, 'Must auto-match dest FAC-W-26740 (Sai Gon)');
    assert.equal(resOrderVt.originFacilityId, wsTangNhonPhu.id, 'Must auto-match origin FAC-W-26842');
    assert.equal(resOrderVt.destinationFacilityId, wsVungTau.id, 'Must auto-match dest FAC-W-26506 (Vung Tau)');

    // Mark both orders PICKED_UP to start warehouse scanning
    await prisma.order.updateMany({
      where: { id: { in: [resOrderSg.id, resOrderVt.id] } },
      data: { status: OrderStatus.PICKED_UP },
    });

    // 2. Scan at Tang Nhon Phu -> both go into 1 tote destined for Hub 79
    const scan1 = await orderService.assignPackageToZone(
      resOrderSg.orderCode,
      undefined,
      staffTangNhonPhu.userId,
      undefined,
      undefined,
      wsTangNhonPhu.id
    );
    const scan2 = await orderService.assignPackageToZone(
      resOrderVt.orderCode,
      undefined,
      staffTangNhonPhu.userId,
      undefined,
      undefined,
      wsTangNhonPhu.id
    );
    if (scan1.toteId) touchedToteIds.add(scan1.toteId);
    if (scan2.toteId) touchedToteIds.add(scan2.toteId);
    assert.equal(scan1.toteId, scan2.toteId, 'Real created orders going to Hub 79 must merge at origin ward');

    await orderService.sealToteBag(scan1.toteCode!);
    const shipUp = await shipmentService.loadToteIntoShipment(tempDriverUserIdWs!, scan1.toteCode!);
    createdShipmentIds.add(shipUp.shipmentId);
    if (shipUp.routeId) createdRouteIds.add(shipUp.routeId);

    await shipmentService.updateShipmentStatus(shipUp.shipmentId, staffTangNhonPhu.userId, {
      status: ShipmentStatus.IN_TRANSIT,
      confirmUnderload: true,
    } as any);
    await shipmentService.updateShipmentStatus(shipUp.shipmentId, staffHubHcm.userId, {
      status: ShipmentStatus.AT_HUB,
    } as any);

    // 3. Scan at Hub 79 -> MUST split into 2 separate totes inside ZONE-P-INTRA-PROVINCE
    const hubScanSg = await orderService.assignPackageToZone(
      resOrderSg.orderCode,
      undefined,
      staffHubHcm.userId,
      undefined,
      undefined,
      hubHcm.id
    );
    const hubScanVt = await orderService.assignPackageToZone(
      resOrderVt.orderCode,
      undefined,
      staffHubHcm.userId,
      undefined,
      undefined,
      hubHcm.id
    );
    if (hubScanSg.toteId) touchedToteIds.add(hubScanSg.toteId);
    if (hubScanVt.toteId) touchedToteIds.add(hubScanVt.toteId);
    assert.equal(hubScanSg.zoneCode, 'ZONE-P-INTRA-PROVINCE');
    assert.equal(hubScanVt.zoneCode, 'ZONE-P-INTRA-PROVINCE');
    assert.notEqual(hubScanSg.toteId, hubScanVt.toteId, 'Real Sai Gon vs Vung Tau orders MUST split at Hub 79');

    await orderService.sealToteBag(hubScanSg.toteCode!);
    await orderService.sealToteBag(hubScanVt.toteCode!);

    // 4. Truck loads Sai Gon tote -> rejects Vung Tau tote -> arrives at Sai Gon WS -> scan lands in ZONE-W-LOCAL!
    const shipDownSg = await shipmentService.loadToteIntoShipment(
      tempDriverUserIdHub!,
      hubScanSg.toteCode!
    );
    createdShipmentIds.add(shipDownSg.shipmentId);
    if (shipDownSg.routeId) createdRouteIds.add(shipDownSg.routeId);

    await assert.rejects(
      () => shipmentService.loadToteIntoShipment(tempDriverUserIdHub!, hubScanVt.toteCode!),
      (err: any) => err?.errorCode === 'TOTE_DESTINATION_MISMATCH'
    );

    await shipmentService.updateShipmentStatus(shipDownSg.shipmentId, staffHubHcm.userId, {
      status: ShipmentStatus.IN_TRANSIT,
      confirmUnderload: true,
    } as any);
    await shipmentService.updateShipmentStatus(shipDownSg.shipmentId, staffSaiGon.userId, {
      status: ShipmentStatus.AT_HUB,
    } as any);

    const destScanSg = await orderService.assignPackageToZone(
      resOrderSg.orderCode,
      undefined,
      staffSaiGon.userId,
      undefined,
      undefined,
      wsSaiGon.id
    );
    if (destScanSg.toteId) touchedToteIds.add(destScanSg.toteId);
    assert.equal(destScanSg.zoneCode, 'ZONE-W-LOCAL', 'Sai Gon ward arrival must route into ZONE-W-LOCAL');

    const destToteSg = await prisma.toteBag.findUniqueOrThrow({ where: { id: destScanSg.toteId! } });
    assert.equal(destToteSg.destinationFacilityId, null, 'Destination ZONE-W-LOCAL tote must not carry linehaul dest');
  });

  it('Scenario 6: Unloads mistakenly scanned first tote (cancels empty SHP-LH) & blocks unload after dispatch', async () => {
    const ordSg1 = await createTestOrder({
      code: `E2E-UNL-SG1-${uniqueSuffix}`,
      originFacilityId: hubHcm.id,
      destinationFacilityId: wsSaiGon.id,
      pickupWardCode: '26842',
      deliveryWardCode: '26740',
      status: OrderStatus.AT_HUB,
    });
    const ordSg2 = await createTestOrder({
      code: `E2E-UNL-SG2-${uniqueSuffix}`,
      originFacilityId: hubHcm.id,
      destinationFacilityId: wsSaiGon.id,
      pickupWardCode: '26842',
      deliveryWardCode: '26740',
      status: OrderStatus.AT_HUB,
    });
    const ordVt = await createTestOrder({
      code: `E2E-UNL-VT-${uniqueSuffix}`,
      originFacilityId: hubHcm.id,
      destinationFacilityId: wsVungTau.id,
      pickupWardCode: '26842',
      deliveryWardCode: '26506',
      status: OrderStatus.AT_HUB,
    });

    const scanSg1 = await orderService.assignPackageToZone(
      ordSg1.orderCode,
      undefined,
      staffHubHcm.userId,
      undefined,
      undefined,
      hubHcm.id
    );
    const scanVt = await orderService.assignPackageToZone(
      ordVt.orderCode,
      undefined,
      staffHubHcm.userId,
      undefined,
      undefined,
      hubHcm.id
    );
    if (scanSg1.toteId) touchedToteIds.add(scanSg1.toteId);
    if (scanVt.toteId) touchedToteIds.add(scanVt.toteId);

    // Seal SG tote #1 before packing SG #2 so we have 2 separate SEALED SG totes
    await orderService.sealToteBag(scanSg1.toteCode!);
    const scanSg2 = await orderService.assignPackageToZone(
      ordSg2.orderCode,
      undefined,
      staffHubHcm.userId,
      undefined,
      undefined,
      hubHcm.id
    );
    if (scanSg2.toteId) touchedToteIds.add(scanSg2.toteId);
    await orderService.sealToteBag(scanSg2.toteCode!);
    await orderService.sealToteBag(scanVt.toteCode!);

    // 1. Driver accidentally scans Vung Tau tote FIRST -> shipment locks onto Vung Tau -> blocks SG tote
    const wrongLoad = await shipmentService.loadToteIntoShipment(tempDriverUserIdHub!, scanVt.toteCode!);
    createdShipmentIds.add(wrongLoad.shipmentId);
    if (wrongLoad.routeId) createdRouteIds.add(wrongLoad.routeId);

    await assert.rejects(
      () => shipmentService.loadToteIntoShipment(tempDriverUserIdHub!, scanSg1.toteCode!),
      (err: any) => err?.errorCode === 'TOTE_DESTINATION_MISMATCH'
    );

    // 2. Driver is strictly BLOCKED from self-unloading; only origin facility STAFF/ADMIN can unload
    await assert.rejects(
      () => shipmentService.unloadToteFromShipment(tempDriverUserIdHub!, scanVt.toteCode!),
      (err: any) => err?.errorCode === 'UNLOAD_UNAUTHORIZED'
    );

    const unloadFirst = await shipmentService.unloadToteFromShipment(
      staffHubHcm.userId,
      scanVt.toteCode!
    );
    assert.equal(unloadFirst.shipmentCancelled, true);
    assert.equal(unloadFirst.remainingToteCount, 0);

    const vtToteAfter = await prisma.toteBag.findUniqueOrThrow({ where: { id: scanVt.toteId! } });
    assert.equal(vtToteAfter.status, 'SEALED');

    const cancelledShipment = await prisma.shipment.findUniqueOrThrow({
      where: { id: wrongLoad.shipmentId },
    });
    assert.equal(cancelledShipment.status, ShipmentStatus.CANCELLED);

    // 3. Driver now scans both Sai Gon totes -> fresh SHP-LH created for Sai Gon with 2 RouteStops
    const loadSg1 = await shipmentService.loadToteIntoShipment(tempDriverUserIdHub!, scanSg1.toteCode!);
    createdShipmentIds.add(loadSg1.shipmentId);
    if (loadSg1.routeId) createdRouteIds.add(loadSg1.routeId);
    assert.notEqual(loadSg1.shipmentId, wrongLoad.shipmentId);

    const loadSg2 = await shipmentService.loadToteIntoShipment(tempDriverUserIdHub!, scanSg2.toteCode!);
    assert.equal(loadSg2.shipmentId, loadSg1.shipmentId);
    assert.equal(loadSg2.loadedTotesCount, 2);

    // 4. Staff unloads SG2 while still ASSIGNED -> shipment stays ASSIGNED with 1 remaining tote
    const unloadSecond = await shipmentService.unloadToteFromShipment(
      staffHubHcm.userId,
      scanSg2.toteCode!,
      loadSg1.shipmentId
    );
    assert.equal(unloadSecond.shipmentCancelled, false);
    assert.equal(unloadSecond.remainingToteCount, 1);

    const sg2After = await prisma.toteBag.findUniqueOrThrow({ where: { id: scanSg2.toteId! } });
    assert.equal(sg2After.status, 'SEALED');

    // 5. Dispatch (IN_TRANSIT) -> unloading SG1 by authorized staff is blocked
    await shipmentService.updateShipmentStatus(loadSg1.shipmentId, staffHubHcm.userId, {
      status: ShipmentStatus.IN_TRANSIT,
      confirmUnderload: true,
    } as any);

    await assert.rejects(
      () => shipmentService.unloadToteFromShipment(staffHubHcm.userId, scanSg1.toteCode!),
      (err: any) => err?.errorCode === 'UNLOAD_BLOCKED_AFTER_DISPATCH'
    );
  });
});
