import dotenv from 'dotenv';
import {
  FeePayer,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  PickupType,
  ShippingPaymentTiming,
} from '@prisma/client';
import { prisma } from '../src/config/prisma';
import { OrderService } from '../src/services/order.service';
import { ForbiddenException } from '../src/middlewares/error.middleware';

dotenv.config();

function assertSafeTestDatabaseUrl(): void {
  const rawUrl = process.env.DATABASE_URL;
  if (!rawUrl) throw new Error('[SAFETY BLOCK] Thiếu DATABASE_URL');
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.toLowerCase();
  const dbName = parsed.pathname.replace(/^\//, '').toLowerCase();
  const forbidden = ['prod', 'production', 'staging', 'live', 'supabase', 'amazonaws', 'neon.tech', 'railway.app'];
  if (forbidden.some((kw) => rawUrl.toLowerCase().includes(kw))) {
    throw new Error(`[SAFETY BLOCK] Từ chối chạy trên môi trường ${host}/${dbName}`);
  }
  const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  const isTest = dbName.includes('test') || dbName.includes('local') || dbName.includes('dev');
  if (!isLocal && !isTest) {
    throw new Error(`[SAFETY BLOCK] Từ chối chạy trên DB ${host}/${dbName}`);
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`❌ ASSERTION FAILED: ${message}`);
  }
}

async function runRealDbSecurityTests() {
  assertSafeTestDatabaseUrl();

  const orderService = new OrderService();
  const runTag = `SEC_${Date.now().toString().slice(-6)}`;
  const createdUserIds: string[] = [];
  const createdOrderIds: string[] = [];
  const createdFacilityIds: string[] = [];
  let createdCustomerId: string | null = null;
  let createdAddressId: string | null = null;

  try {
    const [staffRole, customerRole, adminRole, serviceRow, facilityType] = await Promise.all([
      prisma.role.findFirstOrThrow({ where: { roleCode: 'STAFF' } }),
      prisma.role.findFirstOrThrow({ where: { roleCode: 'CUSTOMER' } }),
      prisma.role.findFirstOrThrow({ where: { roleCode: 'ADMIN' } }),
      prisma.service.findFirstOrThrow(),
      prisma.facilityType.findFirstOrThrow(),
    ]);

    const facA = await prisma.facility.create({
      data: {
        facilityCode: `FAC-${runTag}-A`,
        facilityName: `Kho A ${runTag}`,
        facilityTypeId: facilityType.id,
        operatingStatus: 'ACTIVE',
        openedAt: new Date(),
      },
    });
    const facB = await prisma.facility.create({
      data: {
        facilityCode: `FAC-${runTag}-B`,
        facilityName: `Kho B ${runTag}`,
        facilityTypeId: facilityType.id,
        operatingStatus: 'ACTIVE',
        openedAt: new Date(),
      },
    });
    const facC = await prisma.facility.create({
      data: {
        facilityCode: `FAC-${runTag}-C`,
        facilityName: `Kho C ${runTag}`,
        facilityTypeId: facilityType.id,
        operatingStatus: 'ACTIVE',
        openedAt: new Date(),
      },
    });
    createdFacilityIds.push(facA.id, facB.id, facC.id);

    const makeStaffUser = async (suffix: string, assignedFacilityId: string | null) => {
      const user = await prisma.user.create({
        data: {
          username: `u_stf_${suffix}_${runTag}`,
          passwordHash: 'test_hash',
          status: 'ACTIVE',
          roleId: staffRole.id,
        },
      });
      createdUserIds.push(user.id);
      await prisma.staff.create({
        data: {
          userId: user.id,
          employeeCode: `EMP_${suffix}_${runTag}`,
          fullName: `Staff ${suffix}`,
          phone: `0999${Math.floor(100000 + Math.random() * 899999)}`,
          position: 'WAREHOUSE_STAFF',
          assignedFacilityId,
        },
      });
      return user;
    };

    const staffAUser = await makeStaffUser('A', facA.id);
    const staffBUser = await makeStaffUser('B', facB.id);
    await prisma.facility.update({
      where: { id: facC.id },
      data: { managerUserId: staffAUser.id }, // Staff A kiêm nhiệm Kho C
    });

    const adminUser = await prisma.user.create({
      data: {
        username: `u_adm_${runTag}`,
        passwordHash: 'test_hash',
        status: 'ACTIVE',
        roleId: adminRole.id,
      },
    });
    createdUserIds.push(adminUser.id);

    const custUser = await prisma.user.create({
      data: {
        username: `u_cust_${runTag}`,
        passwordHash: 'test_hash',
        status: 'ACTIVE',
        roleId: customerRole.id,
      },
    });
    createdUserIds.push(custUser.id);

    const customer = await prisma.customer.create({
      data: {
        userId: custUser.id,
        customerCode: `CUS-${runTag}`,
        customerType: 'INDIVIDUAL',
        fullName: `Customer ${runTag}`,
      },
    });
    createdCustomerId = customer.id;

    const addr = await prisma.address.create({
      data: {
        addressLine1: '100 Test Street',
        latitude: 10.77,
        longitude: 106.7,
      },
    });
    createdAddressId = addr.id;

    const createdOrd = await orderService.createOrder(custUser.id, ['CUSTOMER'], {
      customerId: customer.id,
      serviceCode: serviceRow.serviceCode,
      pickupAddressId: addr.id,
      deliveryAddressId: addr.id,
      senderContact: { fullName: 'Sender SEC', phone: '0901111222' },
      receiverContact: { fullName: 'Receiver SEC', phone: '0900000001' },
      pickupType: PickupType.PICKUP,
      packages: [{ weight: 1, length: 10, width: 10, height: 10, description: `Pkg ${runTag}` }],
      feePayer: FeePayer.SENDER,
      shippingPaymentTiming: ShippingPaymentTiming.PREPAID,
      paymentMethod: PaymentMethod.COD,
      codAmount: 0,
    });
    createdOrderIds.push(createdOrd.id);

    const orderPickFailed = await prisma.order.update({
      where: { id: createdOrd.id },
      data: {
        status: OrderStatus.PICK_FAILED,
        originFacilityId: facA.id,
        destinationFacilityId: facB.id,
        payment: {
          update: {
            paymentStatus: PaymentStatus.PAID,
            shippingPaymentStatus: PaymentStatus.PAID,
          },
        },
        package: {
          update: {
            currentFacilityId: facB.id,
          },
        },
      },
    });

    // 1. Staff A cố truyền facilityId=facB -> 403
    let crossFacilityDenied = false;
    try {
      await orderService.getOrders(staffAUser.id, ['STAFF'], { facilityId: facB.id });
    } catch (err: any) {
      if (err instanceof ForbiddenException && err.errorCode === 'ORDER_FACILITY_ACCESS_DENIED') {
        crossFacilityDenied = true;
      }
    }
    assert(crossFacilityDenied, 'Staff Kho A truyền facilityId Kho B phải bị chặn 403 ORDER_FACILITY_ACCESS_DENIED');

    // 2. Staff A kiêm nhiệm Kho C -> truyền facilityId=facC được phép
    const facCRes = await orderService.getOrders(staffAUser.id, ['STAFF'], { facilityId: facC.id });
    assert(Array.isArray(facCRes.orders), 'Staff A xem được Kho C do kiêm nhiệm managerUserId');

    // 3. Cô lập PICK_FAILED theo originFacilityId
    const staffACurrent = await orderService.getOrders(staffAUser.id, ['STAFF'], { filterScope: 'CURRENT' } as any);
    assert(
      staffACurrent.orders.some((o: any) => o.id === orderPickFailed.id),
      'Staff Kho A (filterScope=CURRENT) phải thấy đơn PICK_FAILED xuất phát từ Kho A'
    );

    const staffBCurrent = await orderService.getOrders(staffBUser.id, ['STAFF'], { filterScope: 'CURRENT' } as any);
    assert(
      !staffBCurrent.orders.some((o: any) => o.id === orderPickFailed.id),
      'Staff Kho B (filterScope=CURRENT) KHÔNG được thấy đơn PICK_FAILED của Kho A'
    );

    const staffBAll = await orderService.getOrders(staffBUser.id, ['STAFF'], { filterScope: 'ALL' } as any);
    assert(
      !staffBAll.orders.some((o: any) => o.id === orderPickFailed.id),
      'Staff Kho B (filterScope=ALL) KHÔNG được thấy đơn PICK_FAILED của Kho A dù là kho đích'
    );

    const staffBStatusFilter = await orderService.getOrders(staffBUser.id, ['STAFF'], {
      status: OrderStatus.PICK_FAILED,
      filterScope: 'ALL',
    } as any);
    assert(
      staffBStatusFilter.orders.length === 0,
      'Staff Kho B lọc status=PICK_FAILED KHÔNG được thấy đơn của Kho A'
    );

    const adminAll = await orderService.getOrders(adminUser.id, ['ADMIN'], { status: OrderStatus.PICK_FAILED });
    assert(
      adminAll.orders.some((o: any) => o.id === orderPickFailed.id),
      'Admin xem toàn hệ thống phải thấy đơn PICK_FAILED'
    );

    // 4. PUT /orders/:id/status: PICK_FAILED -> READY_FOR_PICKUP
    let staffBUpdateDenied = false;
    try {
      await orderService.updateStatus(
        orderPickFailed.id,
        { status: OrderStatus.READY_FOR_PICKUP },
        staffBUser.id,
        ['STAFF']
      );
    } catch (err: any) {
      if (err instanceof ForbiddenException && err.errorCode === 'ORDER_ORIGIN_FACILITY_FORBIDDEN') {
        staffBUpdateDenied = true;
      }
    }
    assert(staffBUpdateDenied, 'Staff Kho B (destination) chuyển PICK_FAILED->READY_FOR_PICKUP phải bị chặn 403');

    const updated = await orderService.updateStatus(
      orderPickFailed.id,
      { status: OrderStatus.READY_FOR_PICKUP },
      staffAUser.id,
      ['STAFF']
    );
    assert(updated.status === OrderStatus.READY_FOR_PICKUP, 'Staff Kho A (origin) chuyển PICK_FAILED->READY_FOR_PICKUP thành công');

    // 5. Customer regression
    const custOrders = await orderService.getOrders(custUser.id, ['CUSTOMER'], {});
    assert(
      custOrders.orders.length === 1 && custOrders.orders[0].id === orderPickFailed.id,
      'Customer vẫn chỉ thấy đơn hàng của chính mình'
    );

    console.log('✅ COMMIT (a) FACILITY SCOPE SECURITY REAL-DB SUITE PASSED: 5/5!');
  } finally {
    if (createdOrderIds.length > 0) {
      await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: createdOrderIds } } });
      await prisma.orderPayment.deleteMany({ where: { orderId: { in: createdOrderIds } } });
      await prisma.package.deleteMany({ where: { orderId: { in: createdOrderIds } } });
      await prisma.order.deleteMany({ where: { id: { in: createdOrderIds } } });
    }
    if (createdAddressId) {
      await prisma.customerAddress.deleteMany({ where: { addressId: createdAddressId } });
      await prisma.address.deleteMany({ where: { id: createdAddressId } });
    }
    if (createdCustomerId) {
      await prisma.customerAddress.deleteMany({ where: { customerId: createdCustomerId } });
      await prisma.customer.deleteMany({ where: { id: createdCustomerId } });
    }
    if (createdFacilityIds.length > 0) {
      await prisma.staff.deleteMany({ where: { assignedFacilityId: { in: createdFacilityIds } } });
      await prisma.facility.deleteMany({ where: { id: { in: createdFacilityIds } } });
    }
    if (createdUserIds.length > 0) {
      await prisma.staff.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await prisma.$disconnect();
  }
}

runRealDbSecurityTests().catch((err) => {
  console.error('❌ FACILITY SCOPE REAL-DB TEST FAILED:', err);
  process.exit(1);
});
