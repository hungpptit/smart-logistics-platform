import dotenv from 'dotenv';
import {
  CodCollectionStatus,
  FeePayer,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  PickupType,
  RouteStatus,
  RouteStopStatus,
  RouteStopType,
  ShippingPaymentTiming,
  TransactionStatus,
  TransactionType,
} from '@prisma/client';
import { prisma } from '../src/config/prisma';
import { OrderService } from '../src/services/order.service';
import { RoutingService } from '../src/services/routing/routing.service';
import { BadRequestException } from '../src/middlewares/error.middleware';
import { UserPayload } from '../src/middlewares/auth.middleware';

dotenv.config();

function assertSafeTestDatabaseUrl(): { host: string; dbName: string } {
  const rawUrl = process.env.DATABASE_URL;
  if (!rawUrl) throw new Error('[SAFETY BLOCK] Thiếu DATABASE_URL');
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.toLowerCase();
  const dbName = parsed.pathname.replace(/^\//, '').toLowerCase();
  const fullLower = rawUrl.toLowerCase();
  const forbidden = [
    'prod',
    'production',
    'staging',
    'live',
    'supabase',
    'amazonaws',
    'neon.tech',
    'railway.app',
  ];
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
    throw new Error(`❌ ASSERTION FAILED: ${message}`);
  }
}

async function expectThrows(
  fn: () => Promise<any>,
  ErrorClass: new (...args: any[]) => Error,
  label: string
): Promise<Error> {
  try {
    await fn();
    throw new Error(`Kỳ vọng ném lỗi ${ErrorClass.name} cho [${label}] nhưng lại thành công`);
  } catch (err: any) {
    if (!(err instanceof ErrorClass)) {
      throw new Error(
        `[${label}] Kỳ vọng ${ErrorClass.name}, nhận được ${err?.constructor?.name || err?.name}: ${err?.message}`
      );
    }
    return err;
  }
}

async function main() {
  const { host, dbName } = assertSafeTestDatabaseUrl();
  console.log(`🧪 [Route Handover Both Ends Real DB Suite] host=${host}, db=${dbName}`);

  const orderService = new OrderService();
  const routingService = new RoutingService();
  const runTag = `RH2E_${Date.now().toString().slice(-6)}`;

  const createdIds = {
    facilityIds: [] as string[],
    zoneIds: [] as string[],
    userIds: [] as string[],
    staffIds: [] as string[],
    customerIds: [] as string[],
    addressIds: [] as string[],
    vehicleIds: [] as string[],
    assignmentIds: [] as string[],
    routeIds: [] as string[],
    routeStopIds: [] as string[],
    orderIds: [] as string[],
  };

  const results: Array<{ id: string; title: string; detail: string }> = [];
  const recordPass = (id: string, title: string, detail: string) => {
    results.push({ id, title, detail });
    console.log(`✅ [${id}] ${title}: ${detail}`);
  };

  try {
    const [shipperRole, staffRole, custRole, serviceRow, facType, vehicleTypes] = await Promise.all([
      prisma.role.findFirstOrThrow({ where: { roleCode: 'SHIPPER' } }),
      prisma.role.findFirstOrThrow({ where: { roleCode: 'STAFF' } }),
      prisma.role.findFirstOrThrow({ where: { roleCode: 'CUSTOMER' } }),
      prisma.service.findFirstOrThrow({ where: { serviceCode: 'STANDARD' } }),
      prisma.facilityType.findFirstOrThrow(),
      prisma.vehicleType.findMany({ take: 1 }),
    ]);
    const vehicleType = vehicleTypes[0];

    const facAddrA = await prisma.address.create({
      data: { addressLine1: `Fac A ${runTag}`, latitude: 10.84, longitude: 106.78 },
    });
    const facAddrB = await prisma.address.create({
      data: { addressLine1: `Fac B ${runTag}`, latitude: 10.77, longitude: 106.7 },
    });
    createdIds.addressIds.push(facAddrA.id, facAddrB.id);

    const facA = await prisma.facility.create({
      data: {
        facilityCode: `FAC-${runTag}-A`,
        facilityName: `Bưu cục A ${runTag}`,
        facilityTypeId: facType.id,
        addressId: facAddrA.id,
        operatingStatus: 'ACTIVE',
        openedAt: new Date(),
      },
    });
    const facB = await prisma.facility.create({
      data: {
        facilityCode: `FAC-${runTag}-B`,
        facilityName: `Bưu cục B ${runTag}`,
        facilityTypeId: facType.id,
        addressId: facAddrB.id,
        operatingStatus: 'ACTIVE',
        openedAt: new Date(),
      },
    });
    createdIds.facilityIds.push(facA.id, facB.id);

    const zoneA = await prisma.facilityZone.create({
      data: {
        facilityId: facA.id,
        zoneCode: `ZONE-${runTag}-A`,
        zoneName: `Phân khu A ${runTag}`,
        zoneType: 'SORTING',
        capacity: 500,
      },
    });
    const zoneB = await prisma.facilityZone.create({
      data: {
        facilityId: facB.id,
        zoneCode: `ZONE-${runTag}-B`,
        zoneName: `Phân khu B ${runTag}`,
        zoneType: 'SORTING',
        capacity: 500,
      },
    });
    createdIds.zoneIds.push(zoneA.id, zoneB.id);

    const staffUser = await prisma.user.create({
      data: {
        username: `stf_${runTag}`,
        passwordHash: 'not_used',
        status: 'ACTIVE',
        roleId: staffRole.id,
      },
    });
    createdIds.userIds.push(staffUser.id);
    const warehouseStaff = await prisma.staff.create({
      data: {
        userId: staffUser.id,
        employeeCode: `STF-${runTag}`,
        fullName: `Staff ${runTag}`,
        phone: '0900000111',
        assignedFacilityId: facA.id,
        position: 'WAREHOUSE_STAFF',
      },
    });
    createdIds.staffIds.push(warehouseStaff.id);
    const staffPayload: UserPayload = {
      id: staffUser.id,
      username: staffUser.username,
      email: '',
      roles: ['STAFF'],
      permissions: [],
    };

    const custUser = await prisma.user.create({
      data: {
        username: `cust_${runTag}`,
        passwordHash: 'not_used',
        status: 'ACTIVE',
        roleId: custRole.id,
      },
    });
    createdIds.userIds.push(custUser.id);
    const customer = await prisma.customer.create({
      data: {
        userId: custUser.id,
        customerCode: `CUS-${runTag}`,
        fullName: `Customer ${runTag}`,
        customerType: 'INDIVIDUAL',
      },
    });
    createdIds.customerIds.push(customer.id);

    const createDriverAndRoute = async (suffix: string, routeStatus: RouteStatus = RouteStatus.IN_PROGRESS) => {
      const drvUser = await prisma.user.create({
        data: {
          username: `drv_${suffix}_${runTag}`,
          passwordHash: 'not_used',
          status: 'ACTIVE',
          roleId: shipperRole.id,
        },
      });
      createdIds.userIds.push(drvUser.id);

      const drvStaff = await prisma.staff.create({
        data: {
          userId: drvUser.id,
          employeeCode: `SHP-${suffix}-${runTag}`,
          fullName: `Driver ${suffix} ${runTag}`,
          phone: '0900000333',
          assignedFacilityId: facA.id,
          position: 'DRIVER',
        },
      });
      createdIds.staffIds.push(drvStaff.id);

      const vehicle = await prisma.vehicle.create({
        data: {
          vehicleCode: `VEH-${suffix}-${runTag}`,
          plateNumber: `59X-${suffix}-${runTag.slice(-4)}`,
          vehicleTypeId: vehicleType.id,
          assignedFacilityId: facA.id,
          maxWeight: 500,
          maxVolume: 5,
          operatingStatus: 'ACTIVE',
        },
      });
      createdIds.vehicleIds.push(vehicle.id);

      const assignment = await prisma.driverVehicleAssignment.create({
        data: {
          driverId: drvStaff.id,
          vehicleId: vehicle.id,
          assignedFrom: new Date(),
          isActive: true,
        },
      });
      createdIds.assignmentIds.push(assignment.id);

      const route = await prisma.route.create({
        data: {
          routeCode: `RT-${suffix}-${runTag}`,
          startFacilityId: facA.id,
          driverVehicleAssignmentId: assignment.id,
          status: routeStatus,
        },
      });
      createdIds.routeIds.push(route.id);

      const payload: UserPayload = {
        id: drvUser.id,
        username: drvUser.username,
        email: '',
        roles: ['SHIPPER'],
        permissions: [],
      };
      return { user: drvUser, staff: drvStaff, route, assignment, payload };
    };

    const pickupAddr = await prisma.address.create({
      data: { addressLine1: `Pickup ${runTag}`, latitude: 10.841, longitude: 106.781 },
    });
    const deliveryAddr = await prisma.address.create({
      data: { addressLine1: `Delivery ${runTag}`, latitude: 10.845, longitude: 106.785 },
    });
    createdIds.addressIds.push(pickupAddr.id, deliveryAddr.id);

    const createTestOrder = async (opts: {
      suffix: string;
      status: OrderStatus;
      codAmount?: number;
      shippingFee?: number;
      shippingPaymentStatus?: PaymentStatus;
      withOnlineZaloPaySuccess?: boolean;
    }) => {
      const code = `ORD-${runTag}-${opts.suffix}`;
      const cod = opts.codAmount ?? 0;
      const ship = opts.shippingFee ?? 25000;
      const order = await prisma.order.create({
        data: {
          orderCode: code,
          customerId: customer.id,
          pickupAddressId: pickupAddr.id,
          pickupAddressText: pickupAddr.addressLine1,
          deliveryAddressId: deliveryAddr.id,
          deliveryAddressText: deliveryAddr.addressLine1,
          pickupLatitude: 10.841,
          pickupLongitude: 106.781,
          deliveryLatitude: 10.845,
          deliveryLongitude: 106.785,
          serviceId: serviceRow.id,
          originFacilityId: facA.id,
          destinationFacilityId: facA.id,
          pickupType: PickupType.PICKUP,
          estimatedCodAmount: cod,
          estimatedShippingFee: ship,
          estimatedInsuranceFee: 0,
          status: opts.status,
          receiverName: 'Receiver',
          receiverPhone: '0900000002',
          package: {
            create: {
              packageCode: `PKG-${runTag}-${opts.suffix}`,
              weight: 1.0,
              length: 10,
              width: 10,
              height: 10,
              volume: 0.001,
              currentFacilityId: facA.id,
            },
          },
          payment: {
            create: {
              paymentMethod: opts.withOnlineZaloPaySuccess
                ? PaymentMethod.ZALOPAY
                : PaymentMethod.COD,
              paymentStatus: opts.shippingPaymentStatus ?? PaymentStatus.UNPAID,
              feePayer: cod > 0 ? FeePayer.RECEIVER : FeePayer.SENDER,
              shippingPaymentTiming: opts.withOnlineZaloPaySuccess
                ? ShippingPaymentTiming.PREPAID
                : (cod > 0 ? ShippingPaymentTiming.ON_DELIVERY : ShippingPaymentTiming.PREPAID),
              shippingPaymentStatus: opts.shippingPaymentStatus ?? PaymentStatus.UNPAID,
              finalShippingFee: ship,
              finalInsuranceFee: 0,
              finalCodAmount: cod,
              codCollectionStatus:
                cod > 0 ? CodCollectionStatus.PENDING_COLLECTION : CodCollectionStatus.NOT_APPLICABLE,
              shippingCollectionStatus: (opts.withOnlineZaloPaySuccess || cod === 0)
                ? CodCollectionStatus.NOT_APPLICABLE
                : CodCollectionStatus.PENDING_COLLECTION,
            },
          },
        },
        include: { package: true, payment: true },
      });
      createdIds.orderIds.push(order.id);

      if (opts.withOnlineZaloPaySuccess && order.payment) {
        await prisma.paymentTransaction.create({
          data: {
            orderPaymentId: order.payment.id,
            transactionType: TransactionType.PREPAY_SHIPPING,
            gatewayProvider: 'ZALOPAY',
            merchantTransCode: `ZP_${runTag}_${opts.suffix}`,
            amount: ship,
            transactionStatus: TransactionStatus.SUCCESS,
            paidAt: new Date(),
          },
        });
      }

      return order;
    };

    const createStop = async (opts: {
      routeId: string;
      stopType: RouteStopType;
      sequence: number;
      orderId: string;
      status?: RouteStopStatus;
    }) => {
      const stop = await prisma.routeStop.create({
        data: {
          routeId: opts.routeId,
          stopType: opts.stopType,
          sequence: opts.sequence,
          orderId: opts.orderId,
          addressSnapshot: opts.stopType === RouteStopType.PICKUP ? pickupAddr.addressLine1 : deliveryAddr.addressLine1,
          latitude: opts.stopType === RouteStopType.PICKUP ? 10.841 : 10.845,
          longitude: opts.stopType === RouteStopType.PICKUP ? 106.781 : 106.785,
          status: opts.status ?? RouteStopStatus.PENDING,
        },
      });
      createdIds.routeStopIds.push(stop.id);
      return stop;
    };

    // =========================================================================
    // E2E 1: PICKUP 1 đơn -> PICK_FAILED trên RT-1 -> gán lại RT-2 (PICKUP_ASSIGNED) -> chốt RT-1 OK
    // =========================================================================
    {
      const d1 = await createDriverAndRoute('PU1A');
      const d2 = await createDriverAndRoute('PU1B', RouteStatus.ASSIGNED);
      const ord1 = await createTestOrder({ suffix: 'E1', status: OrderStatus.PICKUP_ASSIGNED });

      const stop1 = await createStop({
        routeId: d1.route.id,
        stopType: RouteStopType.PICKUP,
        sequence: 1,
        orderId: ord1.id,
      });

      await orderService.updateStatus(
        ord1.id,
        { status: OrderStatus.PICK_FAILED, reason: 'Khách hẹn hôm sau' },
        d1.user.id,
        ['SHIPPER']
      );

      // Staff chuyển đơn sang READY_FOR_PICKUP và gán cho RT-2 (PICKUP_ASSIGNED) trước khi RT-1 đóng
      await orderService.updateStatus(
        ord1.id,
        { status: OrderStatus.READY_FOR_PICKUP, reason: 'Điều phối giao lại' },
        staffUser.id,
        ['STAFF']
      );
      await prisma.order.update({
        where: { id: ord1.id },
        data: { status: OrderStatus.PICKUP_ASSIGNED },
      });
      const stop2 = await createStop({
        routeId: d2.route.id,
        stopType: RouteStopType.PICKUP,
        sequence: 1,
        orderId: ord1.id,
      });

      // Chốt RT-1 phải thành công ngay (stop1 đã FAILED -> miễn bàn giao, không bị kẹt bởi order.status=PICKUP_ASSIGNED)
      const completed = await routingService.confirmRouteComplete(d1.route.id, d1.user.id);
      assert(completed.status === RouteStatus.COMPLETED, 'RT-1 phải chốt COMPLETED');

      const [freshStop1, freshStop2, freshOrd1] = await Promise.all([
        prisma.routeStop.findUniqueOrThrow({ where: { id: stop1.id } }),
        prisma.routeStop.findUniqueOrThrow({ where: { id: stop2.id } }),
        prisma.order.findUniqueOrThrow({ where: { id: ord1.id } }),
      ]);
      assert(freshStop1.status === RouteStopStatus.FAILED, 'Stop trên RT-1 phải giữ nguyên FAILED');
      assert(freshStop2.status === RouteStopStatus.PENDING, 'Stop trên RT-2 KHÔNG được bị ghi đè');
      assert(freshOrd1.status === OrderStatus.PICKUP_ASSIGNED, 'Order vẫn PICKUP_ASSIGNED trên RT-2');

      recordPass('E2E-1', 'PICKUP cross-route regression (RT-1 vs RT-2)', 'Chốt RT-1 OK, giữ nguyên stop FAILED & RT-2');
    }

    // =========================================================================
    // E2E 2: PICKUP hỗn hợp 2 đơn (1 PICKED_UP + 1 PICK_FAILED)
    // =========================================================================
    {
      const d = await createDriverAndRoute('PU2');
      const ordOk = await createTestOrder({ suffix: 'E2OK', status: OrderStatus.PICKUP_ASSIGNED });
      const ordFail = await createTestOrder({ suffix: 'E2FL', status: OrderStatus.PICKUP_ASSIGNED });

      await createStop({
        routeId: d.route.id,
        stopType: RouteStopType.PICKUP,
        sequence: 1,
        orderId: ordOk.id,
      });
      const stopFail = await createStop({
        routeId: d.route.id,
        stopType: RouteStopType.PICKUP,
        sequence: 2,
        orderId: ordFail.id,
      });

      await orderService.updateStatus(
        ordOk.id,
        { status: OrderStatus.PICKED_UP, actualShippingCollected: 25000 },
        d.user.id,
        ['SHIPPER']
      );
      await orderService.updateStatus(
        ordFail.id,
        { status: OrderStatus.PICK_FAILED, reason: 'Không liên lạc được' },
        d.user.id,
        ['SHIPPER']
      );

      // Chưa quét kho đơn ordOk -> confirmRouteComplete phải bị chặn 400
      await expectThrows(
        () => routingService.confirmRouteComplete(d.route.id, d.user.id),
        BadRequestException,
        'E2E-2 chưa quét ordOk phải chặn confirmRouteComplete'
      );

      // Quét nhầm ordFail trong phiên đối soát PICKUP -> phải bị chặn 400
      await expectThrows(
        () => orderService.assignPackageToZone(ordFail.orderCode, zoneA.id, staffUser.id, undefined, d.route.routeCode),
        BadRequestException,
        'E2E-2 quét nhầm đơn PICK_FAILED phải bị chặn 400'
      );

      // Quét đúng ordOk -> chuyển AT_HUB & tự chốt chuyến COMPLETED trong khi stopFail giữ FAILED
      const scanRes = await orderService.assignPackageToZone(
        ordOk.orderCode,
        zoneA.id,
        staffUser.id,
        undefined,
        d.route.routeCode
      );
      assert(scanRes.pickupHandover?.routeCompleted === true, 'Quét đủ 1/1 đơn PICKED_UP phải tự chốt chuyến');
      assert(scanRes.pickupHandover?.requiredCount === 1, 'Chỉ yêu cầu đúng 1 đơn PICKED_UP');

      const [freshRoute, freshOrdOk, freshOrdFail, freshStopFail] = await Promise.all([
        prisma.route.findUniqueOrThrow({ where: { id: d.route.id } }),
        prisma.order.findUniqueOrThrow({ where: { id: ordOk.id } }),
        prisma.order.findUniqueOrThrow({ where: { id: ordFail.id } }),
        prisma.routeStop.findUniqueOrThrow({ where: { id: stopFail.id } }),
      ]);
      assert(freshRoute.status === RouteStatus.COMPLETED, 'Route hỗn hợp PICKUP tự chốt COMPLETED');
      assert(freshOrdOk.status === OrderStatus.AT_HUB, 'Đơn thành công lên AT_HUB');
      assert(freshOrdFail.status === OrderStatus.PICK_FAILED, 'Đơn thất bại giữ nguyên PICK_FAILED');
      assert(freshStopFail.status === RouteStopStatus.FAILED, 'Stop thất bại giữ nguyên FAILED');

      recordPass('E2E-2', 'PICKUP hỗn hợp 2 đơn (1 PICKED_UP + 1 PICK_FAILED)', 'Chặn khi thiếu đơn thành công & quét nhầm đơn fail; quét đơn OK tự chốt');
    }

    // =========================================================================
    // E2E 3: DELIVERY 1 đơn DELIVERY_FAILED -> bắt trả kho -> giữ DELIVERY_FAILED + NEED_REFUND
    // =========================================================================
    {
      const d = await createDriverAndRoute('DL3');
      const ord = await createTestOrder({
        suffix: 'E3',
        status: OrderStatus.OUT_FOR_DELIVERY,
        shippingFee: 30000,
        shippingPaymentStatus: PaymentStatus.PAID,
        withOnlineZaloPaySuccess: true,
      });

      const stop = await createStop({
        routeId: d.route.id,
        stopType: RouteStopType.DELIVERY,
        sequence: 1,
        orderId: ord.id,
      });

      await orderService.updateStatus(
        ord.id,
        { status: OrderStatus.DELIVERY_FAILED, reason: 'Khách từ chối nhận' },
        d.user.id,
        ['SHIPPER']
      );

      // Chưa trả kiện về kho -> confirmRouteComplete phải chặn 400
      await expectThrows(
        () => routingService.confirmRouteComplete(d.route.id, d.user.id),
        BadRequestException,
        'E2E-3 chưa trả kiện hoàn phải chặn confirmRouteComplete'
      );

      // Khi chưa quét trả kho (đang trên xe tài xế), tab Quản lý đơn hàng (filterScope=CURRENT) chưa liệt kê là hàng trong kho
      const beforeReturnList = await orderService.getOrders(staffUser.id, ['STAFF'], {
        filterScope: 'CURRENT',
        search: ord.orderCode,
      } as any);
      assert(
        !beforeReturnList.orders.some((o: any) => o.id === ord.id),
        'Trước khi kho quét nhận lại, đơn DELIVERY_FAILED trên xe CHƯA được tính vào Hàng đang ở trong kho'
      );

      // Quét tại bưu cục khác (zoneB) -> chặn 400
      await expectThrows(
        () => orderService.assignPackageToZone(ord.orderCode, zoneB.id, staffUser.id, undefined, d.route.routeCode),
        BadRequestException,
        'E2E-3 sai bưu cục phải chặn 400'
      );

      // Quét tại kho A nhưng không mở phiên QR chuyến -> chặn 400
      await expectThrows(
        () => orderService.assignPackageToZone(ord.orderCode, zoneA.id, staffUser.id),
        BadRequestException,
        'E2E-3 không quét QR chuyến phải chặn 400'
      );

      // Quét đúng kho A + đúng QR chuyến -> nhận hoàn kho
      const returnRes = await orderService.assignPackageToZone(
        ord.orderCode,
        zoneA.id,
        staffUser.id,
        undefined,
        d.route.routeCode
      );
      assert(returnRes.pickupHandover?.mode === 'DELIVERY_RETURN', 'Phải trả về mode DELIVERY_RETURN');
      assert(returnRes.pickupHandover?.routeCompleted === true, 'Nhận đủ 1/1 kiện hoàn phải tự chốt chuyến');

      const [freshOrder, freshStop, freshRoute, scanRow, txRow] = await Promise.all([
        prisma.order.findUniqueOrThrow({ where: { id: ord.id } }),
        prisma.routeStop.findUniqueOrThrow({ where: { id: stop.id } }),
        prisma.route.findUniqueOrThrow({ where: { id: d.route.id } }),
        prisma.warehouseScan.findFirst({ where: { packageId: ord.package!.id, facilityId: facA.id } }),
        prisma.paymentTransaction.findFirst({
          where: { orderPayment: { orderId: ord.id }, transactionType: TransactionType.PREPAY_SHIPPING },
        }),
      ]);
      assert(freshOrder.status === OrderStatus.DELIVERY_FAILED, 'order.status PHẢI giữ nguyên DELIVERY_FAILED (không ép AT_HUB)');
      assert(freshStop.status === RouteStopStatus.DEPARTED, 'Stop hoàn kho chuyển DEPARTED');
      assert(freshRoute.status === RouteStatus.COMPLETED, 'Chuyến DELIVERY tự chốt COMPLETED');
      assert(Boolean(scanRow), 'Phải tạo bản ghi WarehouseScan');
      assert(txRow?.failureCode === 'NEED_REFUND', `Hàng đợi hoàn tiền NEED_REFUND phải được giữ nguyên (got=${txRow?.failureCode})`);

      // Sau khi kho quét nhận lại vào Zone -> tab Quản lý đơn hàng (filterScope=CURRENT) PHẢI thấy ngay đơn DELIVERY_FAILED này
      const afterReturnList = await orderService.getOrders(staffUser.id, ['STAFF'], {
        filterScope: 'CURRENT',
        search: ord.orderCode,
      } as any);
      assert(
        afterReturnList.orders.some((o: any) => o.id === ord.id),
        'Sau khi kho quét nhận lại vào Zone, đơn DELIVERY_FAILED phải hiện trong Hàng đang ở trong kho (filterScope=CURRENT)'
      );

      recordPass('E2E-3', 'DELIVERY 1 đơn DELIVERY_FAILED', 'Chặn chốt/sai kho/thiếu QR; nhận lại kiện giữ DELIVERY_FAILED + hiện CURRENT + NEED_REFUND + tự chốt chuyến');
    }

    // =========================================================================
    // E2E 4: DELIVERY hỗn hợp 2 đơn (1 DELIVERED có COD + 1 DELIVERY_FAILED)
    // =========================================================================
    {
      const d = await createDriverAndRoute('DL4');
      const ordDelivered = await createTestOrder({
        suffix: 'E4OK',
        status: OrderStatus.OUT_FOR_DELIVERY,
        codAmount: 150000,
        shippingFee: 25000,
      });
      const ordFailed = await createTestOrder({
        suffix: 'E4FL',
        status: OrderStatus.OUT_FOR_DELIVERY,
        codAmount: 200000,
        shippingFee: 25000,
      });

      await createStop({
        routeId: d.route.id,
        stopType: RouteStopType.DELIVERY,
        sequence: 1,
        orderId: ordDelivered.id,
      });
      await createStop({
        routeId: d.route.id,
        stopType: RouteStopType.DELIVERY,
        sequence: 2,
        orderId: ordFailed.id,
      });

      await orderService.updateStatus(
        ordDelivered.id,
        {
          status: OrderStatus.DELIVERED,
          actualCodCollected: 150000,
          actualShippingCollected: 25000,
        },
        d.user.id,
        ['SHIPPER']
      );
      await orderService.updateStatus(
        ordFailed.id,
        { status: OrderStatus.DELIVERY_FAILED, reason: 'Không nghe máy' },
        d.user.id,
        ['SHIPPER']
      );

      // Quét nhầm ordDelivered vào phiên hoàn kho của RT-DL4 -> chặn 400
      await expectThrows(
        () => orderService.assignPackageToZone(ordDelivered.orderCode, zoneA.id, staffUser.id, undefined, d.route.routeCode),
        BadRequestException,
        'E2E-4 quét nhầm đơn DELIVERED vào phiên hoàn kho phải chặn 400'
      );

      // Quét đúng ordFailed -> chỉ yêu cầu 1 kiện & tự chốt chuyến, không đụng đơn DELIVERED
      const retRes = await orderService.assignPackageToZone(
        ordFailed.orderCode,
        zoneA.id,
        staffUser.id,
        undefined,
        d.route.routeCode
      );
      assert(retRes.pickupHandover?.requiredCount === 1, 'Chỉ yêu cầu đúng 1 đơn DELIVERY_FAILED');
      assert(retRes.pickupHandover?.routeCompleted === true, 'Nhận đủ kiện thất bại tự chốt chuyến');

      const [freshDeliveredPay, freshFailedPay, freshFailedOrder] = await Promise.all([
        prisma.orderPayment.findUniqueOrThrow({ where: { orderId: ordDelivered.id } }),
        prisma.orderPayment.findUniqueOrThrow({ where: { orderId: ordFailed.id } }),
        prisma.order.findUniqueOrThrow({ where: { id: ordFailed.id } }),
      ]);
      assert(
        freshDeliveredPay.codCollectionStatus === CodCollectionStatus.COLLECTED,
        'COD đơn DELIVERED giữ nguyên COLLECTED'
      );
      assert(
        freshFailedPay.codCollectionStatus === CodCollectionStatus.PENDING_COLLECTION,
        'Đơn DELIVERY_FAILED không bị cộng nợ COD'
      );
      assert(
        freshFailedOrder.status === OrderStatus.DELIVERY_FAILED,
        'Đơn DELIVERY_FAILED vẫn giữ trạng thái DELIVERY_FAILED'
      );

      recordPass('E2E-4', 'DELIVERY hỗn hợp 2 đơn (1 DELIVERED + 1 DELIVERY_FAILED)', 'Chặn quét nhầm đơn đã giao; hoàn kho đúng 1 kiện & bảo toàn COD');
    }

    // =========================================================================
    // E2E 5: DELIVERY 100% DELIVERED -> chốt COMPLETED ngay không cần quét kho
    // =========================================================================
    {
      const d = await createDriverAndRoute('DL5');
      const ord = await createTestOrder({
        suffix: 'E5',
        status: OrderStatus.OUT_FOR_DELIVERY,
        codAmount: 100000,
        shippingFee: 20000,
      });
      await createStop({
        routeId: d.route.id,
        stopType: RouteStopType.DELIVERY,
        sequence: 1,
        orderId: ord.id,
      });

      await orderService.updateStatus(
        ord.id,
        {
          status: OrderStatus.DELIVERED,
          actualCodCollected: 100000,
          actualShippingCollected: 20000,
        },
        d.user.id,
        ['SHIPPER']
      );

      const completed = await routingService.confirmRouteComplete(d.route.id, d.user.id);
      assert(completed.status === RouteStatus.COMPLETED, '100% DELIVERED phải chốt COMPLETED ngay');

      recordPass('E2E-5', 'DELIVERY 100% DELIVERED', 'Chốt COMPLETED ngay không yêu cầu quét kho');
    }

    console.log('\n==============================================================');
    console.log(`🎉 ROUTE HANDOVER BOTH ENDS REAL DB SUITE: ${results.length}/5 CA PASS 100%!`);
    console.log('==============================================================');
  } finally {
    console.log(`\n🧹 Đang dọn dữ liệu test (runTag=${runTag})...`);
    if (createdIds.orderIds.length > 0) {
      const ops = await prisma.orderPayment.findMany({
        where: { orderId: { in: createdIds.orderIds } },
        select: { id: true },
      });
      const opIds = ops.map((o) => o.id);
      if (opIds.length > 0) {
        const txs = await prisma.paymentTransaction.findMany({
          where: { orderPaymentId: { in: opIds } },
          select: { id: true },
        });
        const txIds = txs.map((t) => t.id);
        if (txIds.length > 0) {
          await prisma.refundTransaction.deleteMany({ where: { paymentTransactionId: { in: txIds } } });
          await prisma.paymentTransaction.deleteMany({ where: { id: { in: txIds } } });
        }
        await prisma.orderPaymentAudit.deleteMany({ where: { orderPaymentId: { in: opIds } } });
        await prisma.codRemittanceItem.deleteMany({ where: { orderPaymentId: { in: opIds } } });
        await prisma.orderPayment.deleteMany({ where: { id: { in: opIds } } });
      }
      await prisma.warehouseScan.deleteMany({
        where: {
          OR: [
            { package: { orderId: { in: createdIds.orderIds } } },
            ...(createdIds.facilityIds.length > 0 ? [{ facilityId: { in: createdIds.facilityIds } }] : []),
          ],
        },
      });
      if (createdIds.routeStopIds.length > 0) {
        await prisma.deliveryProof.deleteMany({ where: { routeStopId: { in: createdIds.routeStopIds } } });
        await prisma.trackingEvent.deleteMany({ where: { routeStopId: { in: createdIds.routeStopIds } } });
      }
      await prisma.routeStop.deleteMany({ where: { orderId: { in: createdIds.orderIds } } });
      await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: createdIds.orderIds } } });
      await prisma.package.deleteMany({ where: { orderId: { in: createdIds.orderIds } } });
      await prisma.order.deleteMany({ where: { id: { in: createdIds.orderIds } } });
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
    if (createdIds.facilityIds.length > 0) {
      await prisma.toteBag.deleteMany({ where: { facilityId: { in: createdIds.facilityIds } } });
    }
    if (createdIds.zoneIds.length > 0) {
      await prisma.facilityZone.deleteMany({ where: { id: { in: createdIds.zoneIds } } });
    }
    if (createdIds.customerIds.length > 0) {
      await prisma.customerAddress.deleteMany({ where: { customerId: { in: createdIds.customerIds } } });
      await prisma.customer.deleteMany({ where: { id: { in: createdIds.customerIds } } });
    }
    if (createdIds.staffIds.length > 0) {
      await prisma.staff.deleteMany({ where: { id: { in: createdIds.staffIds } } });
    }
    if (createdIds.facilityIds.length > 0) {
      await prisma.facility.deleteMany({ where: { id: { in: createdIds.facilityIds } } });
    }
    if (createdIds.userIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: createdIds.userIds } } });
    }
    if (createdIds.addressIds.length > 0) {
      await prisma.address.deleteMany({ where: { id: { in: createdIds.addressIds } } });
    }
    await prisma.$disconnect();
    console.log('✅ Đã dọn sạch dữ liệu tạm.');
  }
}

main().catch((err) => {
  console.error('❌ ROUTE HANDOVER BOTH ENDS REAL DB TEST FAILED:', err);
  process.exit(1);
});
