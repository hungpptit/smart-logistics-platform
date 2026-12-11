import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  enrichRouteStopsWithContact,
  isRouteOwnerOrPrivileged,
  normalizeVietnamPhone,
  resolveStopContactInfo,
  shouldReturnEmptyRoutesForDriver,
  toRouteRequester,
} from '../../src/utils/route-stop-contact.util';
import { RoutingController } from '../../src/controllers/routing.controller';
import { EXPRESS_HANDOFF_STOP_PREFIX, EXPRESS_RETURN_STOP_PREFIX } from '../../src/utils/delivery-recovery.util';

test('normalizeVietnamPhone accepts 0xxxxxxxxx and +84xxxxxxxxx with separators and rejects invalid values', () => {
  assert.equal(normalizeVietnamPhone('0901234567'), '0901234567');
  assert.equal(normalizeVietnamPhone('0901 234 567'), '0901234567');
  assert.equal(normalizeVietnamPhone('0901-234.567'), '0901234567');
  assert.equal(normalizeVietnamPhone('+84901234567'), '0901234567');
  assert.equal(normalizeVietnamPhone('+84 918 600 001'), '0918600001');
  assert.equal(normalizeVietnamPhone('(+84) 388-111-222'), '0388111222');

  assert.equal(normalizeVietnamPhone(''), null);
  assert.equal(normalizeVietnamPhone(null), null);
  assert.equal(normalizeVietnamPhone(undefined), null);
  assert.equal(normalizeVietnamPhone('N/A'), null);
  assert.equal(normalizeVietnamPhone('0000000000'), null);
  assert.equal(normalizeVietnamPhone('0123456789'), null);
  assert.equal(normalizeVietnamPhone('090123456'), null);
  assert.equal(normalizeVietnamPhone('09012345678'), null);
  assert.equal(normalizeVietnamPhone('0901abc567'), null);
});

test('resolveStopContactInfo returns sender contact from matching customerAddress first for PICKUP stop', () => {
  const stop = {
    id: 'stop-1',
    stopType: 'PICKUP',
    facilityId: null,
    addressSnapshot: '29 Lê Văn Việt, Thủ Đức',
    order: {
      id: 'ord-1',
      customerId: 'cust-A',
      receiverName: 'Người Nhận A',
      receiverPhone: '0988111222',
      customer: {
        fullName: 'Khách Hàng Fallback',
        phone: '0903000001',
        companyName: 'Công Ty A',
      },
      pickupAddress: {
        customerAddresses: [
          {
            customerId: 'cust-OTHER',
            contactName: 'Shop Khác',
            contactPhone: '0909999999',
          },
          {
            customerId: 'cust-A',
            contactName: 'Shop Thời Trang A',
            contactPhone: '+84 901 234 567',
          },
        ],
      },
    },
  };

  const info = resolveStopContactInfo(stop);
  assert.equal(info.senderName, 'Shop Thời Trang A');
  assert.equal(info.senderPhone, '0901234567');
  assert.equal(info.contactName, 'Shop Thời Trang A');
  assert.equal(info.contactPhone, '0901234567');
});

test('resolveStopContactInfo falls back to customer.phone and fullName/companyName when customerAddress lacks valid phone', () => {
  const stop = {
    id: 'stop-2',
    stopType: 'PICKUP',
    facilityId: null,
    order: {
      id: 'ord-2',
      customerId: 'cust-B',
      receiverName: 'Người Nhận B',
      receiverPhone: '0918600002',
      customer: {
        fullName: 'Cửa Hàng Thiết Bị Số',
        phone: '0903 000 006',
        companyName: null,
      },
      pickupAddress: {
        customerAddresses: [
          {
            customerId: 'cust-B',
            contactName: null,
            contactPhone: '0000000000',
          },
        ],
      },
    },
  };

  const info = resolveStopContactInfo(stop);
  assert.equal(info.senderName, 'Cửa Hàng Thiết Bị Số');
  assert.equal(info.senderPhone, '0903000006');
  assert.equal(info.contactName, 'Cửa Hàng Thiết Bị Số');
  assert.equal(info.contactPhone, '0903000006');
});

test('resolveStopContactInfo returns receiverName and receiverPhone for DELIVERY stop', () => {
  const stop = {
    id: 'stop-3',
    stopType: 'DELIVERY',
    facilityId: null,
    addressSnapshot: '160 Man Thiện, Thủ Đức',
    order: {
      id: 'ord-3',
      customerId: 'cust-A',
      receiverName: 'Nguyễn Thị Lan Anh',
      receiverPhone: '+84 918 600 001',
      customer: {
        fullName: 'Shop A',
        phone: '0903000001',
      },
    },
  };

  const info = resolveStopContactInfo(stop);
  assert.equal(info.contactName, 'Nguyễn Thị Lan Anh');
  assert.equal(info.contactPhone, '0918600001');
  assert.equal(info.senderPhone, '0903000001');
});

test('resolveStopContactInfo returns sender contact for Express return-to-sender DELIVERY stop', () => {
  const stop = {
    id: 'stop-exp-ret',
    stopType: 'DELIVERY',
    facilityId: null,
    addressSnapshot: `${EXPRESS_RETURN_STOP_PREFIX} 29 Lê Văn Việt`,
    order: {
      id: 'ord-exp',
      customerId: 'cust-A',
      receiverName: 'Người Nhận Không Nghe Máy',
      receiverPhone: '0988777666',
      customer: {
        fullName: 'Shop Gửi Hỏa Tốc',
        phone: '0903000099',
      },
    },
  };

  const info = resolveStopContactInfo(stop);
  assert.equal(info.contactName, 'Shop Gửi Hỏa Tốc');
  assert.equal(info.contactPhone, '0903000099');
});

test('resolveStopContactInfo returns null contact for HUB/facility, handoff, and invalid phones', () => {
  const hubStop = {
    id: 'stop-hub',
    stopType: 'HUB',
    facilityId: 'fac-1',
    order: {
      receiverName: 'Người Nhận',
      receiverPhone: '0918600001',
    },
  };
  assert.equal(resolveStopContactInfo(hubStop).contactPhone, null);
  assert.equal(resolveStopContactInfo(hubStop).contactName, null);

  const handoffStop = {
    id: 'stop-handoff',
    stopType: 'PICKUP',
    facilityId: null,
    addressSnapshot: `${EXPRESS_HANDOFF_STOP_PREFIX} Tài xế A`,
    order: {
      customer: { fullName: 'Shop A', phone: '0903000001' },
    },
  };
  assert.equal(resolveStopContactInfo(handoffStop).contactPhone, null);

  const handoffWithDriver = resolveStopContactInfo(handoffStop, {
    name: 'Nguyễn Văn A',
    phone: '+84 912 345 678',
  });
  assert.equal(handoffWithDriver.contactName, 'Nguyễn Văn A');
  assert.equal(handoffWithDriver.contactPhone, '0912345678');

  const handoffWithInvalidDriverPhone = resolveStopContactInfo(handoffStop, {
    name: 'Nguyễn Văn A',
    phone: '02838123456',
  });
  assert.equal(handoffWithInvalidDriverPhone.contactName, 'Nguyễn Văn A');
  assert.equal(handoffWithInvalidDriverPhone.contactPhone, null);

  const invalidPhoneDelivery = {
    id: 'stop-bad-phone',
    stopType: 'DELIVERY',
    facilityId: null,
    order: {
      receiverName: 'Khách Thiếu SĐT',
      receiverPhone: 'N/A',
    },
  };
  const invalidInfo = resolveStopContactInfo(invalidPhoneDelivery);
  assert.equal(invalidInfo.contactName, 'Khách Thiếu SĐT');
  assert.equal(invalidInfo.contactPhone, null);
});

test('enrichRouteStopsWithContact populates contact fields and strips raw pickupAddress.customerAddresses', () => {
  const route = {
    id: 'route-1',
    stops: [
      {
        id: 'stop-1',
        stopType: 'PICKUP',
        facilityId: null,
        order: {
          id: 'ord-1',
          customerId: 'cust-1',
          receiverName: 'Người Nhận',
          receiverPhone: '0918600001',
          customer: { fullName: 'Shop Gốc', phone: '0903000001' },
          pickupAddress: {
            customerAddresses: [
              { customerId: 'cust-1', contactName: 'Kho Shop 1', contactPhone: '0901234567' },
            ],
          },
        },
        shipment: {
          id: 'shp-1',
          shipmentPackages: [
            {
              package: {
                order: {
                  id: 'ord-1',
                  customerId: 'cust-1',
                  customer: { fullName: 'Shop Gốc', phone: '0903000001' },
                  pickupAddress: {
                    customerAddresses: [
                      { customerId: 'cust-1', contactName: 'Kho Shop 1', contactPhone: '0901234567' },
                    ],
                  },
                },
              },
            },
          ],
        },
      },
    ],
  };

  const enriched = enrichRouteStopsWithContact(route);
  const stop = enriched.stops[0];
  assert.equal(stop.contactName, 'Kho Shop 1');
  assert.equal(stop.contactPhone, '0901234567');
  assert.equal(stop.order.senderName, 'Kho Shop 1');
  assert.equal(stop.order.senderPhone, '0901234567');
  assert.equal('pickupAddress' in stop.order, false);
  const nestedOrder = stop.shipment.shipmentPackages[0].package.order;
  assert.equal(nestedOrder.senderPhone, '0901234567');
  assert.equal('pickupAddress' in nestedOrder, false);
});

test('isRouteOwnerOrPrivileged allows assigned driver, ADMIN, and STAFF, and denies other drivers', () => {
  const route = {
    driverVehicleAssignment: {
      driver: { userId: 'user-driver-1' },
    },
  };

  assert.equal(isRouteOwnerOrPrivileged(route, { userId: 'user-driver-1', roles: ['SHIPPER'] }), true);
  assert.equal(isRouteOwnerOrPrivileged(route, { userId: 'user-driver-2', roles: ['SHIPPER'] }), false);
  assert.equal(isRouteOwnerOrPrivileged(route, { userId: 'user-driver-2', roles: ['DRIVER'] }), false);
  assert.equal(isRouteOwnerOrPrivileged(route, { userId: 'user-driver-2', roles: ['LINEHAUL_TRANSFER'] }), false);
  assert.equal(isRouteOwnerOrPrivileged(route, { userId: 'user-admin', roles: ['ADMIN'] }), true);
  assert.equal(isRouteOwnerOrPrivileged(route, { userId: 'user-staff', roles: ['STAFF'] }), true);

  const unassignedRoute = { driverVehicleAssignment: null };
  assert.equal(isRouteOwnerOrPrivileged(unassignedRoute, { userId: 'user-driver-1', roles: ['SHIPPER'] }), false);
  assert.equal(isRouteOwnerOrPrivileged(unassignedRoute, { userId: 'user-staff', roles: ['STAFF'] }), true);
});

test('shouldReturnEmptyRoutesForDriver returns true only for driver without staff profile', () => {
  assert.equal(shouldReturnEmptyRoutesForDriver({ userId: 'u-drv', roles: ['SHIPPER'] }, null), true);
  assert.equal(shouldReturnEmptyRoutesForDriver({ userId: '', roles: ['DRIVER'] }, { id: 'stf-1' }), true);
  assert.equal(shouldReturnEmptyRoutesForDriver({ userId: 'u-drv', roles: ['SHIPPER'] }, { id: 'stf-1' }), false);
  // authMiddleware attaches req.user with `id` (not `userId`)
  assert.equal(shouldReturnEmptyRoutesForDriver({ id: 'u-drv', roles: ['SHIPPER'] }, { id: 'stf-1' }), false);
  assert.equal(shouldReturnEmptyRoutesForDriver({ id: 'u-drv', roles: ['SHIPPER'] }, null), true);
  assert.equal(
    shouldReturnEmptyRoutesForDriver(
      toRouteRequester({ id: 'u-drv', roles: ['SHIPPER'] }),
      { id: 'stf-1' }
    ),
    false
  );
  assert.equal(shouldReturnEmptyRoutesForDriver({ userId: 'u-admin', roles: ['ADMIN'] }, null), false);
  assert.equal(shouldReturnEmptyRoutesForDriver({ userId: 'u-staff', roles: ['STAFF'] }, null), false);
});

test('RoutingController.getRoutes returns assigned routes for SHIPPER with authMiddleware req.user ({ id, roles })', async () => {
  const fakeRoutes = [{ id: 'rt-1', routeCode: 'RT-CALL-TEST-01', status: 'IN_PROGRESS' }];
  const capturedFilters: any[] = [];
  const controller = new RoutingController({
    findDriverStaffByUserId: async (userId) =>
      userId === 'user-shipper-1' ? { id: 'staff-shipper-1' } : null,
    routingService: {
      getAllRoutes: async (filters: any) => {
        capturedFilters.push(filters);
        return fakeRoutes;
      },
    } as any,
  });

  let statusCode = 0;
  let body: any = null;
  const req: any = {
    query: {},
    user: {
      id: 'user-shipper-1',
      username: 'shipper',
      email: 'driver@velocity.vn',
      roles: ['SHIPPER'],
      permissions: [],
    },
  };
  const res: any = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(payload: any) {
      body = payload;
      return this;
    },
  };
  let nextErr: unknown;

  await controller.getRoutes(req, res, (err?: unknown) => {
    nextErr = err;
  });

  assert.equal(nextErr, undefined);
  assert.equal(statusCode, 200);
  assert.deepEqual(capturedFilters, [
    { status: undefined, facilityId: undefined, driverId: 'staff-shipper-1' },
  ]);
  assert.deepEqual(body, { success: true, data: fakeRoutes });
});

test('RoutingController.getRoutes returns empty array without querying routes when driver has no Staff profile', async () => {
  let getAllCalled = false;
  const controller = new RoutingController({
    findDriverStaffByUserId: async () => null,
    routingService: {
      getAllRoutes: async () => {
        getAllCalled = true;
        return [{ id: 'should-not-leak' }];
      },
    } as any,
  });

  let statusCode = 0;
  let body: any = null;
  const req: any = {
    query: {},
    user: {
      id: 'user-orphan-driver',
      username: 'orphan_driver',
      email: '',
      roles: ['SHIPPER'],
      permissions: [],
    },
  };
  const res: any = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(payload: any) {
      body = payload;
      return this;
    },
  };

  await controller.getRoutes(req, res, () => {});

  assert.equal(getAllCalled, false);
  assert.equal(statusCode, 200);
  assert.deepEqual(body, { success: true, data: [] });
});
