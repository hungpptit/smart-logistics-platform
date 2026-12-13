import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import {
  DriverEmploymentStatus,
  DriverType,
  OrderStatus,
  PickupType,
  UserStatus,
  VehicleOperatingStatus,
} from '@prisma/client';
import { prisma } from '../../src/config/prisma';
import { RoutingService } from '../../src/services/routing/routing.service';

const routingService = new RoutingService();

describe('E2E (Local Docker DB): KMeans + Hungarian + VRP Bad Cases via RoutingService', () => {
  const uniqueSuffix = Date.now().toString().slice(-6);

  let adminUser!: { id: string };
  let customer!: { id: string; userId: string };
  let standardService!: { id: string };
  let wardStationType!: { id: string };
  let shipperRole!: { id: string };
  let motorbikeType!: { id: string };

  let tempFacilityId: string | null = null;
  let tempFacilityAddrId: string | null = null;
  let tempExpressDriverStaffId: string | null = null;
  const tempDriverStaffIds: string[] = [];
  const tempDriverUserIds: string[] = [];
  const tempVehicleIds: string[] = [];

  const createdOrderIds: string[] = [];
  const createdAddressIds: string[] = [];

  async function clearScenarioOrders() {
    if (createdOrderIds.length > 0) {
      await prisma.package.deleteMany({ where: { orderId: { in: createdOrderIds } } });
      await prisma.order.deleteMany({ where: { id: { in: createdOrderIds } } });
      createdOrderIds.length = 0;
    }
    if (createdAddressIds.length > 0) {
      await prisma.address.deleteMany({ where: { id: { in: createdAddressIds } } });
      createdAddressIds.length = 0;
    }
  }

  async function seedOrder(params: {
    code: string;
    lat: number;
    lng: number;
    status: OrderStatus;
    weightKg: number;
    volumeM3?: number;
  }) {
    const isPickup = params.status !== OrderStatus.AT_HUB;
    const addr = await prisma.address.create({
      data: {
        addressLine1: `KMeans E2E ${params.code}`,
        wardCode: '26842',
        country: 'Vietnam',
        latitude: params.lat,
        longitude: params.lng,
      },
    });
    createdAddressIds.push(addr.id);

    const ord = await prisma.order.create({
      data: {
        orderCode: params.code,
        customerId: customer.id,
        serviceId: standardService.id,
        originFacilityId: tempFacilityId!,
        destinationFacilityId: tempFacilityId!,
        pickupAddressId: addr.id,
        pickupAddressText: `Pickup ${params.code}`,
        pickupLatitude: isPickup ? params.lat : 10.845,
        pickupLongitude: isPickup ? params.lng : 106.785,
        deliveryAddressId: addr.id,
        deliveryAddressText: `Delivery ${params.code}`,
        deliveryLatitude: isPickup ? 10.845 : params.lat,
        deliveryLongitude: isPickup ? 106.785 : params.lng,
        receiverName: `KH ${params.code}`,
        receiverPhone: '0900000099',
        pickupType: PickupType.PICKUP,
        scheduledPickupAt: isPickup ? new Date() : null,
        status: params.status,
        estimatedShippingFee: 25000,
        deliveryFailedCount: 0,
        createdBy: customer.userId,
      },
    });
    createdOrderIds.push(ord.id);

    await prisma.package.create({
      data: {
        orderId: ord.id,
        packageCode: `PKG-${params.code}`,
        weight: params.weightKg,
        length: 20,
        width: 20,
        height: 20,
        volume: params.volumeM3 ?? 0.004,
        currentFacilityId: tempFacilityId!,
      },
    });

    return ord;
  }

  before(async () => {
    const [adm, cust, svc, wsType, shpRole, motoType] = await Promise.all([
      prisma.user.findFirstOrThrow({ where: { role: { roleCode: 'ADMIN' } }, select: { id: true } }),
      prisma.customer.findFirstOrThrow({ select: { id: true, userId: true } }),
      prisma.service.findFirstOrThrow({ where: { serviceCode: 'STANDARD' }, select: { id: true } }),
      prisma.facilityType.findUniqueOrThrow({ where: { typeCode: 'WARD_STATION' }, select: { id: true } }),
      prisma.role.findUniqueOrThrow({ where: { roleCode: 'SHIPPER' }, select: { id: true } }),
      prisma.vehicleType.findUniqueOrThrow({ where: { typeCode: 'MOTORBIKE' }, select: { id: true } }),
    ]);

    adminUser = adm;
    customer = cust;
    standardService = svc;
    wardStationType = wsType;
    shipperRole = shpRole;
    motorbikeType = motoType;

    // Isolated ephemeral Ward Station with 10 active HUB_DELIVERY drivers + motorbikes
    const facAddr = await prisma.address.create({
      data: {
        addressLine1: `E2E KMeans Hub ${uniqueSuffix}`,
        wardCode: '26842',
        country: 'Vietnam',
        latitude: 10.845,
        longitude: 106.785,
      },
    });
    tempFacilityAddrId = facAddr.id;

    const fac = await prisma.facility.create({
      data: {
        facilityCode: `FAC-KM-E2E-${uniqueSuffix}`,
        facilityName: `Bưu cục Test KMeans ${uniqueSuffix}`,
        facilityTypeId: wardStationType.id,
        provinceCode: '79',
        addressId: facAddr.id,
        operatingStatus: 'ACTIVE',
        openedAt: new Date(),
      },
    });
    tempFacilityId = fac.id;

    for (let i = 0; i < 10; i++) {
      const userId = crypto.randomUUID();
      const staffId = crypto.randomUUID();
      const vehicleId = crypto.randomUUID();
      tempDriverUserIds.push(userId);
      tempDriverStaffIds.push(staffId);
      tempVehicleIds.push(vehicleId);

      await prisma.user.create({
        data: {
          id: userId,
          username: `km_e2e_drv_${uniqueSuffix}_${i}`,
          passwordHash: 'noop',
          status: UserStatus.ACTIVE,
          roleId: shipperRole.id,
        },
      });
      await prisma.staff.create({
        data: {
          id: staffId,
          userId,
          employeeCode: `KM-E2E-DRV-${uniqueSuffix}-${i}`,
          fullName: `Tài xế KMeans ${i + 1}`,
          phone: `097${uniqueSuffix}${i}`,
          email: `km_e2e_${uniqueSuffix}_${i}@test.local`,
          citizenId: `079${uniqueSuffix}30${i}`,
          position: i % 2 === 0 ? 'Shipper giao hàng thường' : 'DRIVER',
          assignedFacilityId: fac.id,
          driverLicenseNumber: `KM-GPLX-${uniqueSuffix}-${i}`,
          driverLicenseClass: 'A1',
          employmentStatus: DriverEmploymentStatus.ACTIVE,
          hireDate: new Date(),
        },
      });
      await prisma.staffDriverType.create({
        data: { staffId, driverType: DriverType.HUB_DELIVERY },
      });
      await prisma.vehicle.create({
        data: {
          id: vehicleId,
          vehicleCode: `KM-VEH-${uniqueSuffix}-${i}`,
          plateNumber: `59K-${uniqueSuffix.slice(-3)}${i}`,
          vehicleTypeId: motorbikeType.id,
          assignedFacilityId: fac.id,
          maxWeight: 50,
          maxVolume: 0.2,
          isRefrigerated: false,
          operatingStatus: VehicleOperatingStatus.ACTIVE,
        },
      });
      await prisma.driverVehicleAssignment.create({
        data: {
          driverId: staffId,
          vehicleId,
          assignedFrom: new Date(),
          isActive: true,
        },
      });
      await prisma.driverLocation.create({
        data: {
          driverId: staffId,
          latitude: 10.845 + (i % 3) * 0.001,
          longitude: 106.785 + Math.floor(i / 3) * 0.001,
          recordedAt: new Date(),
        },
      });
    }

    // Also create 1 ON_DEMAND (Express 2h) driver at the same facility to verify exclusion from batch routes
    const expUserId = crypto.randomUUID();
    const expStaffId = crypto.randomUUID();
    const expVehicleId = crypto.randomUUID();
    tempExpressDriverStaffId = expStaffId;
    tempDriverUserIds.push(expUserId);
    tempDriverStaffIds.push(expStaffId);
    tempVehicleIds.push(expVehicleId);

    await prisma.user.create({
      data: {
        id: expUserId,
        username: `km_e2e_exp_${uniqueSuffix}`,
        passwordHash: 'noop',
        status: UserStatus.ACTIVE,
        roleId: shipperRole.id,
      },
    });
    await prisma.staff.create({
      data: {
        id: expStaffId,
        userId: expUserId,
        employeeCode: `KM-E2E-EXP-${uniqueSuffix}`,
        fullName: 'Tài xế Hỏa tốc Test',
        phone: `096${uniqueSuffix}9`,
        email: `km_e2e_exp_${uniqueSuffix}@test.local`,
        citizenId: `079${uniqueSuffix}999`,
        position: 'Shipper Hỏa tốc 2h',
        assignedFacilityId: fac.id,
        driverLicenseNumber: `KM-GPLX-EXP-${uniqueSuffix}`,
        driverLicenseClass: 'A1',
        employmentStatus: DriverEmploymentStatus.ACTIVE,
        hireDate: new Date(),
      },
    });
    await prisma.staffDriverType.create({
      data: { staffId: expStaffId, driverType: DriverType.ON_DEMAND },
    });
    await prisma.vehicle.create({
      data: {
        id: expVehicleId,
        vehicleCode: `KM-VEH-EXP-${uniqueSuffix}`,
        plateNumber: `59E-${uniqueSuffix.slice(-3)}9`,
        vehicleTypeId: motorbikeType.id,
        assignedFacilityId: fac.id,
        maxWeight: 30,
        maxVolume: 0.15,
        isRefrigerated: false,
        operatingStatus: VehicleOperatingStatus.ACTIVE,
      },
    });
    await prisma.driverVehicleAssignment.create({
      data: {
        driverId: expStaffId,
        vehicleId: expVehicleId,
        assignedFrom: new Date(),
        isActive: true,
      },
    });
  });

  after(async () => {
    try {
      await clearScenarioOrders();

      if (tempDriverStaffIds.length > 0) {
        await prisma.driverLocation.deleteMany({
          where: { driverId: { in: tempDriverStaffIds } },
        });
        await prisma.driverVehicleAssignment.deleteMany({
          where: { driverId: { in: tempDriverStaffIds } },
        });
        await prisma.staffDriverType.deleteMany({
          where: { staffId: { in: tempDriverStaffIds } },
        });
        await prisma.staff.deleteMany({ where: { id: { in: tempDriverStaffIds } } });
      }
      if (tempVehicleIds.length > 0) {
        await prisma.vehicle.deleteMany({ where: { id: { in: tempVehicleIds } } });
      }
      if (tempDriverUserIds.length > 0) {
        await prisma.user.deleteMany({ where: { id: { in: tempDriverUserIds } } });
      }
      if (tempFacilityId) {
        await prisma.facility.deleteMany({ where: { id: tempFacilityId } });
      }
      if (tempFacilityAddrId) {
        await prisma.address.deleteMany({ where: { id: tempFacilityAddrId } });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  it('Scenario 1: 10 light DELIVERY orders along a 1.5km street with 10 DB drivers -> assigns ONLY 1 driver', async () => {
    await clearScenarioOrders();
    await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        seedOrder({
          code: `KM-STR-${uniqueSuffix}-${i}`,
          lat: 10.84 + i * 0.0015,
          lng: 106.78,
          status: OrderStatus.AT_HUB,
          weightKg: 1.5,
        })
      )
    );

    const preview = await routingService.optimizeRoutesForFacility(
      tempFacilityId!,
      adminUser.id,
      'DELIVERY',
      true
    );

    assert.equal(preview.routes.length, 1, '10 light orders on 1.5km street must assign 1 driver');
    assert.equal(preview.routes[0].totalStops, 10);
  });

  it('Scenario 2: 4 DELIVERY orders at 4 far corners (~8km apart) -> distributes across 4 drivers', async () => {
    await clearScenarioOrders();
    const corners = [
      { lat: 10.72, lng: 106.62 },
      { lat: 10.72, lng: 106.72 },
      { lat: 10.80, lng: 106.62 },
      { lat: 10.80, lng: 106.72 },
    ];
    await Promise.all(
      corners.map((c, i) =>
        seedOrder({
          code: `KM-CRN-${uniqueSuffix}-${i}`,
          lat: c.lat,
          lng: c.lng,
          status: OrderStatus.AT_HUB,
          weightKg: 1.5,
        })
      )
    );

    const preview = await routingService.optimizeRoutesForFacility(
      tempFacilityId!,
      adminUser.id,
      'DELIVERY',
      true
    );

    assert.equal(preview.routes.length, 4, '4 far-apart orders must distribute to 4 drivers');
  });

  it('Scenario 3: 1 shop with 30 light PICKUP orders (15kg) -> assigns 1 driver for the single stop', async () => {
    await clearScenarioOrders();
    await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        seedOrder({
          code: `KM-SHP-L-${uniqueSuffix}-${i}`,
          lat: 10.848,
          lng: 106.787,
          status: OrderStatus.CREATED,
          weightKg: 0.5,
          volumeM3: 0.003,
        })
      )
    );

    const preview = await routingService.optimizeRoutesForFacility(
      tempFacilityId!,
      adminUser.id,
      'PICKUP',
      true
    );

    assert.equal(preview.routes.length, 1, '30 light orders at 1 shop must assign 1 driver');
    assert.equal(preview.routes[0].totalStops, 30);
  });

  it('Scenario 4: 1 shop with 30 heavy PICKUP orders (80kg) -> splits evenly across 2 drivers (15 + 15)', async () => {
    await clearScenarioOrders();
    await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        seedOrder({
          code: `KM-SHP-H-${uniqueSuffix}-${i}`,
          lat: 10.848,
          lng: 106.787,
          status: OrderStatus.CREATED,
          weightKg: i < 20 ? 3.0 : 2.0,
          volumeM3: 0.004,
        })
      )
    );

    const preview = await routingService.optimizeRoutesForFacility(
      tempFacilityId!,
      adminUser.id,
      'PICKUP',
      true
    );

    assert.equal(preview.routes.length, 2, '80kg at 1 shop exceeds 50kg limit -> 2 drivers');
    const counts = preview.routes.map((r: any) => r.totalStops).sort((a: number, b: number) => a - b);
    assert.deepEqual(counts, [15, 15], `Expected balanced 15+15 split, got ${counts}`);
  });

  it('Scenario 5: 33 PICKUP orders at 1 shop (~90kg) with Shipper-position HUB_DELIVERY + ON_DEMAND -> splits [16, 17] and excludes ON_DEMAND', async () => {
    await clearScenarioOrders();
    await Promise.all(
      Array.from({ length: 33 }, (_, i) =>
        seedOrder({
          code: `KM-SHP-33-${uniqueSuffix}-${i}`,
          lat: 10.848,
          lng: 106.787,
          status: OrderStatus.CREATED,
          weightKg: 2.7,
          volumeM3: 0.005,
        })
      )
    );

    const preview = await routingService.optimizeRoutesForFacility(
      tempFacilityId!,
      adminUser.id,
      'PICKUP',
      true
    );

    assert.equal(preview.routes.length, 2, '33 orders (~89.1kg) at 1 shop -> 2 HUB_DELIVERY drivers');
    const counts = preview.routes.map((r: any) => r.totalStops).sort((a: number, b: number) => a - b);
    assert.deepEqual(counts, [16, 17], `Expected balanced 16+17 split, got ${counts}`);
    for (const r of preview.routes) {
      assert.notEqual(
        r.driver.id,
        tempExpressDriverStaffId,
        'ON_DEMAND (Express 2h) driver must NEVER be assigned to batch pickup routes'
      );
    }
  });
});
