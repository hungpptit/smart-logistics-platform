import dotenv from 'dotenv';
import {
  CodCollectionStatus,
  FeePayer,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  RouteStatus,
  RouteStopStatus,
  RouteStopType,
  ShippingPaymentTiming,
} from '@prisma/client';
import { prisma } from '../src/config/prisma';
import { OrderService } from '../src/services/order.service';

dotenv.config();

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

async function main() {
  const { host, dbName } = assertSafeTestDatabaseUrl();
  console.log(`🧪 [Phase A.2.2 Real DB Test] host=${host}, db=${dbName}`);

  const orderService = new OrderService();
  const runTag = `A22_${Date.now().toString().slice(-6)}`;

  const createdIds = {
    userIds: [] as string[],
    customerIds: [] as string[],
    staffIds: [] as string[],
    vehicleIds: [] as string[],
    assignmentIds: [] as string[],
    routeIds: [] as string[],
    routeStopIds: [] as string[],
    orderIds: [] as string[],
    orderPaymentIds: [] as string[],
  };

  try {
    const [custRole, shipperRole, adminRole, service, facility, vehicleType] = await Promise.all([
      prisma.role.findUniqueOrThrow({ where: { roleCode: 'CUSTOMER' } }),
      prisma.role.findUniqueOrThrow({ where: { roleCode: 'SHIPPER' } }),
      prisma.role.findUniqueOrThrow({ where: { roleCode: 'ADMIN' } }),
      prisma.service.findFirstOrThrow({ where: { serviceCode: 'STANDARD' } }),
      prisma.facility.findFirstOrThrow(),
      prisma.vehicleType.findFirstOrThrow(),
    ]);

    const custUser = await prisma.user.create({
      data: { username: `cus_${runTag}`, passwordHash: 'x', status: 'ACTIVE', roleId: custRole.id },
    });
    createdIds.userIds.push(custUser.id);
    const customer = await prisma.customer.create({
      data: { userId: custUser.id, customerCode: `CUS-${runTag}`, fullName: `Customer ${runTag}`, customerType: 'INDIVIDUAL' },
    });
    createdIds.customerIds.push(customer.id);

    const adminUser = await prisma.user.create({
      data: { username: `adm_${runTag}`, passwordHash: 'x', status: 'ACTIVE', roleId: adminRole.id },
    });
    createdIds.userIds.push(adminUser.id);

    const driverUser = await prisma.user.create({
      data: { username: `drv_${runTag}`, passwordHash: 'x', status: 'ACTIVE', roleId: shipperRole.id },
    });
    createdIds.userIds.push(driverUser.id);
    const driverStaff = await prisma.staff.create({
      data: {
        userId: driverUser.id,
        employeeCode: `DRV-${runTag}`,
        fullName: `Driver ${runTag}`,
        position: 'SHIPPER',
        phone: `0905${runTag.slice(-6)}`,
        assignedFacilityId: facility.id,
      },
    });
    createdIds.staffIds.push(driverStaff.id);

    const vehicle = await prisma.vehicle.create({
      data: {
        vehicleCode: `VEH-${runTag}`,
        plateNumber: `T-${runTag}`,
        vehicleTypeId: vehicleType.id,
        assignedFacilityId: facility.id,
        maxWeight: 100,
        maxVolume: 1,
        operatingStatus: 'ACTIVE',
      },
    });
    createdIds.vehicleIds.push(vehicle.id);

    const assignment = await prisma.driverVehicleAssignment.create({
      data: { driverId: driverStaff.id, vehicleId: vehicle.id, assignedFrom: new Date(), isActive: true },
    });
    createdIds.assignmentIds.push(assignment.id);

    const route = await prisma.route.create({
      data: {
        routeCode: `RT-${runTag}`,
        driverVehicleAssignmentId: assignment.id,
        startFacilityId: facility.id,
        status: RouteStatus.IN_PROGRESS,
      },
    });
    createdIds.routeIds.push(route.id);

    const makeOrder = async (suffix: string) => {
      const ord = await prisma.order.create({
        data: {
          orderCode: `ORD-${suffix}-${runTag}`,
          customerId: customer.id,
          serviceId: service.id,
          status: OrderStatus.OUT_FOR_DELIVERY,
          pickupAddressText: '1 Lê Lợi',
          pickupLatitude: 10.77,
          pickupLongitude: 106.7,
          receiverName: `Rec ${suffix}`,
          receiverPhone: '0900000011',
          deliveryAddressText: '2 Nguyễn Huệ',
          deliveryLatitude: 10.775,
          deliveryLongitude: 106.705,
          estimatedShippingFee: 20000,
          estimatedInsuranceFee: 500,
          estimatedCodAmount: 150000,
          originFacilityId: facility.id,
          destinationFacilityId: facility.id,
          payment: {
            create: {
              finalShippingFee: 20000,
              finalInsuranceFee: 500,
              finalCodAmount: 150000,
              feePayer: FeePayer.SENDER,
              shippingPaymentTiming: ShippingPaymentTiming.PREPAID,
              paymentMethod: PaymentMethod.COD,
              paymentStatus: PaymentStatus.UNPAID,
              shippingPaymentStatus: PaymentStatus.PAID,
              codCollectionStatus: CodCollectionStatus.PENDING_COLLECTION,
            },
          },
        },
        include: { payment: true },
      });
      createdIds.orderIds.push(ord.id);
      createdIds.orderPaymentIds.push(ord.payment!.id);

      const stop = await prisma.routeStop.create({
        data: {
          routeId: route.id,
          orderId: ord.id,
          stopType: RouteStopType.DELIVERY,
          sequence: createdIds.routeStopIds.length + 1,
          addressSnapshot: '2 Nguyễn Huệ',
          latitude: 10.775,
          longitude: 106.705,
          status: RouteStopStatus.ARRIVED,
        },
      });
      createdIds.routeStopIds.push(stop.id);
      return ord;
    };

    // 1. Parallel concurrent DELIVERED requests with same requestId -> advisory lock serializes, only 1 history & 1 payment write
    const orderParallel = await makeOrder('PAR');
    const reqId1 = `req-par-${runTag}`;
    const [r1, r2] = await Promise.all([
      orderService.updateStatus(
        orderParallel.id,
        { status: OrderStatus.DELIVERED, actualCodCollected: 150000, requestId: reqId1 },
        driverUser.id,
        ['SHIPPER']
      ),
      orderService.updateStatus(
        orderParallel.id,
        { status: OrderStatus.DELIVERED, actualCodCollected: 150000, requestId: reqId1 },
        driverUser.id,
        ['SHIPPER']
      ),
    ]);

    if (r1.status !== OrderStatus.DELIVERED || r2.status !== OrderStatus.DELIVERED) {
      throw new Error('Parallel DELIVERED retry không trả về DELIVERED');
    }

    const [histParallel, payParallel] = await Promise.all([
      prisma.orderStatusHistory.findMany({ where: { orderId: orderParallel.id } }),
      prisma.orderPayment.findUniqueOrThrow({ where: { id: orderParallel.payment!.id } }),
    ]);

    if (histParallel.length !== 1) {
      throw new Error(`Kỳ vọng đúng 1 OrderStatusHistory cho parallel retry, thực tế=${histParallel.length}`);
    }
    if (payParallel.version !== 1 || Number(payParallel.actualCodCollected) !== 150000) {
      throw new Error(`OrderPayment bị ghi đè/tăng version sai: version=${payParallel.version}, actual=${payParallel.actualCodCollected}`);
    }

    // 2. Retry không kèm requestId (cùng status DELIVERED) nhưng truyền số tiền khác (200000) -> idempotent trả kết quả cũ, KHÔNG ghi đè tiền hay tạo history!
    const r3 = await orderService.updateStatus(
      orderParallel.id,
      { status: OrderStatus.DELIVERED, actualCodCollected: 200000 },
      driverUser.id,
      ['SHIPPER']
    );
    const [histAfterNoReq, payAfterNoReq] = await Promise.all([
      prisma.orderStatusHistory.findMany({ where: { orderId: orderParallel.id } }),
      prisma.orderPayment.findUniqueOrThrow({ where: { id: orderParallel.payment!.id } }),
    ]);
    if (r3.status !== OrderStatus.DELIVERED || histAfterNoReq.length !== 1 || Number(payAfterNoReq.actualCodCollected) !== 150000 || payAfterNoReq.version !== 1) {
      throw new Error('Retry cùng status không requestId đã tạo trùng history hoặc ghi đè tiền!');
    }

    // 3. Stale requestId retry sau khi đơn đã sang COMPLETED -> trả COMPLETED, không lùi trạng thái về DELIVERED!
    await orderService.updateStatus(
      orderParallel.id,
      { status: OrderStatus.COMPLETED, requestId: `req-comp-${runTag}` },
      adminUser.id,
      ['ADMIN']
    );
    const rStale = await orderService.updateStatus(
      orderParallel.id,
      { status: OrderStatus.DELIVERED, actualCodCollected: 99999, requestId: reqId1 },
      driverUser.id,
      ['SHIPPER']
    );
    const finalOrder = await prisma.order.findUniqueOrThrow({ where: { id: orderParallel.id } });
    if (rStale.status !== OrderStatus.COMPLETED || finalOrder.status !== OrderStatus.COMPLETED) {
      throw new Error(`Retry requestId cũ làm lùi trạng thái: ${finalOrder.status}`);
    }

    console.log('✅ [Phase A.2.2 Real DB Test] ĐẠT 100%:');
    console.log('   - Gọi song song PUT /orders/:id/status (pg_advisory_xact_lock): đúng 1 OrderStatusHistory, version=1');
    console.log('   - Retry cùng status không requestId: không tạo trùng history, không ghi đè actualCodCollected');
    console.log('   - Retry muộn với requestId cũ sau khi đơn đã sang COMPLETED: giữ nguyên COMPLETED, không rollback trạng thái.');
  } finally {
    console.log('🧹 [Phase A.2.2 Real DB Test] Đang dọn dữ liệu tạm...');
    if (createdIds.routeStopIds.length > 0) {
      await prisma.deliveryProof.deleteMany({ where: { routeStopId: { in: createdIds.routeStopIds } } });
      await prisma.routeStop.deleteMany({ where: { id: { in: createdIds.routeStopIds } } });
    }
    if (createdIds.routeIds.length > 0) {
      await prisma.route.deleteMany({ where: { id: { in: createdIds.routeIds } } });
    }
    if (createdIds.assignmentIds.length > 0) {
      await prisma.driverVehicleAssignment.deleteMany({ where: { id: { in: createdIds.assignmentIds } } });
    }
    if (createdIds.vehicleIds.length > 0) {
      await prisma.vehicle.deleteMany({ where: { id: { in: createdIds.vehicleIds } } });
    }
    if (createdIds.orderIds.length > 0) {
      await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: createdIds.orderIds } } });
    }
    if (createdIds.orderPaymentIds.length > 0) {
      await prisma.orderPayment.deleteMany({ where: { id: { in: createdIds.orderPaymentIds } } });
    }
    if (createdIds.orderIds.length > 0) {
      await prisma.order.deleteMany({ where: { id: { in: createdIds.orderIds } } });
    }
    if (createdIds.staffIds.length > 0) {
      await prisma.staff.deleteMany({ where: { id: { in: createdIds.staffIds } } });
    }
    if (createdIds.customerIds.length > 0) {
      await prisma.customer.deleteMany({ where: { id: { in: createdIds.customerIds } } });
    }
    if (createdIds.userIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: createdIds.userIds } } });
    }
    console.log('✅ [Phase A.2.2 Real DB Test] Đã dọn sạch dữ liệu tạm.');
  }
}

main()
  .catch((err) => {
    console.error('❌ [Phase A.2.2 Real DB Test] THẤT BẠI:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
