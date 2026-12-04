import axios from 'axios';
import dotenv from 'dotenv';
import {
  CodCollectionStatus,
  FeePayer,
  GatewayProvider,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  PickupType,
  Prisma,
  RouteStatus,
  RouteStopStatus,
  RouteStopType,
  ShippingPaymentTiming,
  TransactionStatus,
  TransactionType,
} from '@prisma/client';
import { prisma } from '../src/config/prisma';
import { OrderService } from '../src/services/order.service';
import { codService } from '../src/services/cod.service';
import { zalopayService } from '../src/services/zalopay.service';
import {
  ZALOPAY_CRON_ADVISORY_LOCK_KEY,
  ZaloPayReconciliationWorker,
} from '../src/workers/zalopay-reconciliation.worker';
import { BadRequestException, ConflictException } from '../src/middlewares/error.middleware';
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

async function main() {
  const { host, dbName } = assertSafeTestDatabaseUrl();
  console.log(`🧪 [Phase A.3 Real DB Automated Suite] host=${host}, db=${dbName}`);

  const orderService = new OrderService();
  const worker = new ZaloPayReconciliationWorker();
  const runTag = `A3_${Date.now().toString().slice(-6)}`;

  const createdIds = {
    userIds: [] as string[],
    customerIds: [] as string[],
    staffIds: [] as string[],
    vehicleIds: [] as string[],
    assignmentIds: [] as string[],
    routeIds: [] as string[],
    routeStopIds: [] as string[],
    orderIds: [] as string[],
    addressIds: [] as string[],
  };

  // Stubs cho axios.post (/v2/create & /v2/query) và zalopayService.requestGatewayQuery
  const origAxiosPost = axios.post.bind(axios);
  const origRequestGatewayQuery = zalopayService.requestGatewayQuery.bind(zalopayService);

  const queryStubMap = new Map<string, (merchantTransCode: string) => any>();
  let defaultQueryResponse: any = {
    return_code: 3,
    return_message: 'Giao dịch đang xử lý',
    sub_return_code: -101,
    sub_return_message: 'Pending',
  };

  (axios as any).post = async (url: string, data?: any, config?: any) => {
    const urlStr = String(url);
    if (urlStr.includes('/v2/create')) {
      return {
        data: {
          return_code: 1,
          return_message: 'Stub ZaloPay Create OK',
          order_url: `https://qcgateway.zalopay.vn/pay?stub=${runTag}`,
          zp_trans_token: `zp_tok_${Date.now()}`,
        },
      };
    }
    if (urlStr.includes('/v2/query')) {
      const params = new URLSearchParams(typeof data === 'string' ? data : '');
      const appTransId = params.get('app_trans_id') || '';
      const handler = queryStubMap.get(appTransId);
      const res = handler ? await handler(appTransId) : defaultQueryResponse;
      return { data: res };
    }
    return origAxiosPost(url, data, config);
  };

  (zalopayService as any).requestGatewayQuery = async (merchantTransCode: string) => {
    const handler = queryStubMap.get(merchantTransCode);
    return handler ? await handler(merchantTransCode) : defaultQueryResponse;
  };

  const results: Array<{ id: string; name: string; status: 'PASS'; detail: string }> = [];
  const recordPass = (id: string, name: string, detail: string) => {
    console.log(`  ✅ [${id}] ${name}: ${detail}`);
    results.push({ id, name, status: 'PASS', detail });
  };

  try {
    const [custRole, shipperRole, adminRole, service, facility, vehicleType] = await Promise.all([
      prisma.role.findUniqueOrThrow({ where: { roleCode: 'CUSTOMER' } }),
      prisma.role.findUniqueOrThrow({ where: { roleCode: 'SHIPPER' } }),
      prisma.role.findUniqueOrThrow({ where: { roleCode: 'ADMIN' } }),
      prisma.service.findFirstOrThrow({ where: { serviceCode: 'STANDARD' } }),
      prisma.facility.findFirstOrThrow({ include: { address: true } }),
      prisma.vehicleType.findFirstOrThrow(),
    ]);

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

    const driverUser = await prisma.user.create({
      data: {
        username: `drv_${runTag}`,
        passwordHash: 'not_used',
        status: 'ACTIVE',
        roleId: shipperRole.id,
      },
    });
    createdIds.userIds.push(driverUser.id);

    const driverStaff = await prisma.staff.create({
      data: {
        userId: driverUser.id,
        employeeCode: `SHP-${runTag}`,
        fullName: `Driver ${runTag}`,
        phone: '0900000111',
        assignedFacilityId: facility.id,
        position: 'DRIVER',
      },
    });
    createdIds.staffIds.push(driverStaff.id);

    const adminUser = await prisma.user.create({
      data: {
        username: `adm_${runTag}`,
        passwordHash: 'not_used',
        status: 'ACTIVE',
        roleId: adminRole.id,
      },
    });
    createdIds.userIds.push(adminUser.id);

    const vehicle = await prisma.vehicle.create({
      data: {
        vehicleCode: `VEH-${runTag}`,
        plateNumber: `59A-${runTag.slice(-5)}`,
        vehicleTypeId: vehicleType.id,
        assignedFacilityId: facility.id,
        maxWeight: 500,
        maxVolume: 5,
        operatingStatus: 'ACTIVE',
      },
    });
    createdIds.vehicleIds.push(vehicle.id);

    const assignment = await prisma.driverVehicleAssignment.create({
      data: {
        driverId: driverStaff.id,
        vehicleId: vehicle.id,
        assignedFrom: new Date(),
        isActive: true,
      },
    });
    createdIds.assignmentIds.push(assignment.id);

    const route = await prisma.route.create({
      data: {
        routeCode: `RT-${runTag}`,
        startFacilityId: facility.id,
        driverVehicleAssignmentId: assignment.id,
        status: RouteStatus.IN_PROGRESS,
      },
    });
    createdIds.routeIds.push(route.id);

    const addrPickup = await prisma.address.create({
      data: {
        addressLine1: `Pickup ${runTag}`,
        latitude: facility.address?.latitude ?? 10.77,
        longitude: facility.address?.longitude ?? 106.7,
      },
    });
    createdIds.addressIds.push(addrPickup.id);

    const addrDelivery = await prisma.address.create({
      data: {
        addressLine1: `Delivery ${runTag}`,
        latitude: (facility.address?.latitude ?? 10.77) + 0.01,
        longitude: (facility.address?.longitude ?? 106.7) + 0.01,
      },
    });
    createdIds.addressIds.push(addrDelivery.id);

    const custPayload: UserPayload = {
      id: custUser.id,
      username: custUser.username,
      email: '',
      roles: ['CUSTOMER'],
      permissions: [],
    };
    const driverPayload: UserPayload = {
      id: driverUser.id,
      username: driverUser.username,
      email: '',
      roles: ['SHIPPER'],
      permissions: [],
    };
    const adminPayload: UserPayload = {
      id: adminUser.id,
      username: adminUser.username,
      email: '',
      roles: ['ADMIN'],
      permissions: [],
    };

    let stopSeq = 1;
    const attachStops = async (orderId: string, types: RouteStopType[]) => {
      for (const stopType of types) {
        const stop = await prisma.routeStop.create({
          data: {
            routeId: route.id,
            orderId,
            stopType,
            sequence: stopSeq++,
            addressSnapshot: `Stop ${stopType} ${runTag}`,
            latitude: 10.77,
            longitude: 106.7,
            status: RouteStopStatus.ARRIVED,
          },
        });
        createdIds.routeStopIds.push(stop.id);
      }
    };

    const createTestOrder = async (opts: {
      feePayer: FeePayer;
      shippingPaymentTiming: ShippingPaymentTiming;
      paymentMethod: PaymentMethod;
      codAmount: number;
      stops?: RouteStopType[];
    }) => {
      const ord = await orderService.createOrder(custUser.id, ['CUSTOMER'], {
        customerId: customer.id,
        serviceCode: service.serviceCode,
        pickupAddressId: addrPickup.id,
        deliveryAddressId: addrDelivery.id,
        senderContact: { fullName: 'Sender A3', phone: '0901111222' },
        receiverContact: { fullName: 'Receiver A3', phone: '0903333444' },
        pickupType: PickupType.PICKUP,
        packages: [{ weight: 1, length: 10, width: 10, height: 10, description: `Pkg ${runTag}` }],
        feePayer: opts.feePayer,
        shippingPaymentTiming: opts.shippingPaymentTiming,
        paymentMethod: opts.paymentMethod,
        codAmount: opts.codAmount,
      });
      createdIds.orderIds.push(ord.id);
      if (opts.stops && opts.stops.length > 0) {
        await attachStops(ord.id, opts.stops);
      }
      return ord;
    };

    // =========================================================================
    // TEST 1: Rút ngắn expiresAt COD_COLLECTION = 3 phút (180s), PREPAY_SHIPPING = 15 phút (900s)
    // =========================================================================
    {
      const ord1 = await createTestOrder({
        feePayer: FeePayer.SENDER,
        shippingPaymentTiming: ShippingPaymentTiming.PREPAID,
        paymentMethod: PaymentMethod.E_WALLET,
        codAmount: 120000,
        stops: [RouteStopType.PICKUP, RouteStopType.DELIVERY],
      });

      const prepayRes = await zalopayService.createPaymentOrder({
        orderId: ord1.id,
        transactionType: TransactionType.PREPAY_SHIPPING,
        user: custPayload,
      });
      const prepayTx = await prisma.paymentTransaction.findUniqueOrThrow({
        where: { id: prepayRes.paymentTransactionId },
      });
      assert(prepayTx.expiresAt !== null, 'PREPAY_SHIPPING phải có expiresAt');
      const prepayTtlSec = Math.round(
        (prepayTx.expiresAt!.getTime() - prepayTx.createdAt.getTime()) / 1000
      );
      assert(
        prepayTtlSec >= 885 && prepayTtlSec <= 915,
        `PREPAY_SHIPPING TTL phải ~900s (15p), thực tế=${prepayTtlSec}s`
      );

      await prisma.order.update({
        where: { id: ord1.id },
        data: { status: OrderStatus.OUT_FOR_DELIVERY },
      });
      const codRes = await zalopayService.createPaymentOrder({
        orderId: ord1.id,
        transactionType: TransactionType.COD_COLLECTION,
        user: driverPayload,
      });
      const codTx = await prisma.paymentTransaction.findUniqueOrThrow({
        where: { id: codRes.paymentTransactionId },
      });
      assert(codTx.expiresAt !== null, 'COD_COLLECTION phải có expiresAt');
      const codTtlSec = Math.round(
        (codTx.expiresAt!.getTime() - codTx.createdAt.getTime()) / 1000
      );
      assert(
        codTtlSec >= 165 && codTtlSec <= 195,
        `COD_COLLECTION TTL phải ~180s (3p), thực tế=${codTtlSec}s`
      );

      await prisma.paymentTransaction.updateMany({
        where: { orderPaymentId: ord1.payment!.id, transactionStatus: TransactionStatus.PENDING },
        data: { transactionStatus: TransactionStatus.CANCELLED },
      });

      recordPass(
        'A3-T1',
        'Thời hạn phiên ZaloPay (expiresAt)',
        `PREPAY_SHIPPING=${prepayTtlSec}s (~15p), COD_COLLECTION=${codTtlSec}s (~3p)`
      );
    }

    // =========================================================================
    // TEST 2: Chặn thu trùng chiều Tiền mặt -> Online & Webhook ZaloPay đến trễ
    // =========================================================================
    {
      const ord2 = await createTestOrder({
        feePayer: FeePayer.SENDER,
        shippingPaymentTiming: ShippingPaymentTiming.PREPAID,
        paymentMethod: PaymentMethod.E_WALLET,
        codAmount: 150000,
        stops: [RouteStopType.PICKUP, RouteStopType.DELIVERY],
      });
      const expectedShip2 = Number(ord2.payment!.finalShippingFee) + Number(ord2.payment!.finalInsuranceFee);

      const lateCandidateRes = await zalopayService.createPaymentOrder({
        orderId: ord2.id,
        transactionType: TransactionType.PREPAY_SHIPPING,
        user: custPayload,
      });
      await prisma.paymentTransaction.update({
        where: { id: lateCandidateRes.paymentTransactionId },
        data: { expiresAt: new Date(Date.now() - 10_000) },
      });
      queryStubMap.set(lateCandidateRes.merchantTransCode, () => ({
        return_code: 3,
        return_message: 'Still processing',
      }));

      await prisma.order.update({
        where: { id: ord2.id },
        data: { status: OrderStatus.PICKING },
      });
      await orderService.updateStatus(
        ord2.id,
        {
          status: OrderStatus.PICKED_UP,
          actualShippingCollected: expectedShip2,
          shippingCollectionNote: 'Khách đổi ý trả tiền mặt lúc lấy hàng',
        },
        driverUser.id,
        ['SHIPPER']
      );

      let blockedPrepayAfterCash = false;
      try {
        await zalopayService.createPaymentOrder({
          orderId: ord2.id,
          transactionType: TransactionType.PREPAY_SHIPPING,
          user: adminPayload,
        });
      } catch (err) {
        if (err instanceof BadRequestException) blockedPrepayAfterCash = true;
      }
      assert(blockedPrepayAfterCash, 'Phải chặn createPaymentOrder(PREPAY_SHIPPING) khi cước đã thu tiền mặt');

      const lateTxBefore = await prisma.paymentTransaction.findUniqueOrThrow({
        where: { id: lateCandidateRes.paymentTransactionId },
        include: { orderPayment: { include: { order: { include: { routeStops: true } } } } },
      });
      await zalopayService.processPaymentSuccess(
        lateTxBefore,
        `zp_late_${runTag}`,
        Date.now(),
        { zp_trans_id: `zp_late_${runTag}`, amount: Math.round(expectedShip2) }
      );

      const lateTxAfter = await prisma.paymentTransaction.findUniqueOrThrow({
        where: { id: lateCandidateRes.paymentTransactionId },
      });
      const opAfterLate = await prisma.orderPayment.findUniqueOrThrow({
        where: { id: ord2.payment!.id },
      });
      assert(
        lateTxAfter.transactionStatus === TransactionStatus.SUCCESS &&
          lateTxAfter.failureCode === 'NEED_REFUND',
        `Webhook trễ sau khi thu tiền mặt phải gắn SUCCESS + NEED_REFUND, nhận=${lateTxAfter.transactionStatus}/${lateTxAfter.failureCode}`
      );
      assert(
        opAfterLate.shippingCollectionStatus === CodCollectionStatus.COLLECTED &&
          Number(opAfterLate.actualShippingCollected) === expectedShip2,
        'Webhook trễ tuyệt đối không được ghi đè trạng thái COLLECTED tiền mặt trên OrderPayment'
      );

      await prisma.order.update({
        where: { id: ord2.id },
        data: { status: OrderStatus.DELIVERED },
      });
      await codService.collectCod(driverUser.id, ord2.id, {
        actualAmount: 150000,
        note: 'Thu COD tiền mặt đủ',
      });

      let blockedCodAfterCash = false;
      try {
        await zalopayService.createPaymentOrder({
          orderId: ord2.id,
          transactionType: TransactionType.COD_COLLECTION,
          user: driverPayload,
        });
      } catch (err) {
        if (err instanceof BadRequestException) blockedCodAfterCash = true;
      }
      assert(blockedCodAfterCash, 'Phải chặn createPaymentOrder(COD_COLLECTION) khi COD đã COLLECTED tiền mặt');

      recordPass(
        'A3-T2',
        'Chặn thu trùng chiều Tiền mặt -> Online & Webhook trễ',
        'Chặn 400 createPaymentOrder sau khi COLLECTED; webhook trễ tự gắn NEED_REFUND và giữ nguyên ví tài xế'
      );
    }

    // =========================================================================
    // TEST 3: Chặn thu trùng 3 nhánh Online -> Tiền mặt (/v2/query trước khi thu)
    // =========================================================================
    {
      const ord3A = await createTestOrder({
        feePayer: FeePayer.SENDER,
        shippingPaymentTiming: ShippingPaymentTiming.PREPAID,
        paymentMethod: PaymentMethod.E_WALLET,
        codAmount: 0,
        stops: [RouteStopType.PICKUP],
      });
      const ship3A = Number(ord3A.payment!.finalShippingFee) + Number(ord3A.payment!.finalInsuranceFee);
      await prisma.order.update({ where: { id: ord3A.id }, data: { status: OrderStatus.PICKING } });

      const zp3A = await zalopayService.createPaymentOrder({
        orderId: ord3A.id,
        transactionType: TransactionType.PREPAY_SHIPPING,
        user: custPayload,
      });

      queryStubMap.set(zp3A.merchantTransCode, () => ({
        return_code: 3,
        return_message: 'Đang chờ khách xác nhận trên app ZaloPay',
      }));

      let branch3PickupMsg = '';
      try {
        await orderService.updateStatus(
          ord3A.id,
          { status: OrderStatus.PICKED_UP, actualShippingCollected: ship3A },
          driverUser.id,
          ['SHIPPER']
        );
      } catch (err: any) {
        if (err instanceof ConflictException) branch3PickupMsg = err.message;
      }
      assert(
        branch3PickupMsg.includes('Khách đang thanh toán qua ZaloPay') &&
          branch3PickupMsg.includes('giây'),
        `Nhánh 3 ở PICKED_UP phải trả 409 kèm số giây còn lại, nhận="${branch3PickupMsg}"`
      );

      queryStubMap.set(zp3A.merchantTransCode, () => ({
        return_code: 2,
        return_message: 'Giao dịch thất bại',
        sub_return_code: -49,
        sub_return_message: 'Khách hủy giao dịch',
      }));

      await orderService.updateStatus(
        ord3A.id,
        {
          status: OrderStatus.PICKED_UP,
          actualShippingCollected: ship3A,
          shippingCollectionNote: 'ZaloPay hủy nên thu tiền mặt',
        },
        driverUser.id,
        ['SHIPPER']
      );
      const tx3AAfter = await prisma.paymentTransaction.findUniqueOrThrow({
        where: { id: zp3A.paymentTransactionId },
      });
      const op3AAfter = await prisma.orderPayment.findUniqueOrThrow({
        where: { id: ord3A.payment!.id },
      });
      assert(
        tx3AAfter.transactionStatus !== TransactionStatus.PENDING &&
          op3AAfter.shippingCollectionStatus === CodCollectionStatus.COLLECTED,
        'Nhánh 2a (return_code=2) phải đóng phiên PENDING và cho phép thu tiền mặt'
      );

      const ord3B = await createTestOrder({
        feePayer: FeePayer.SENDER,
        shippingPaymentTiming: ShippingPaymentTiming.PREPAID,
        paymentMethod: PaymentMethod.E_WALLET,
        codAmount: 0,
        stops: [RouteStopType.PICKUP],
      });
      const ship3B = Number(ord3B.payment!.finalShippingFee) + Number(ord3B.payment!.finalInsuranceFee);
      await prisma.order.update({ where: { id: ord3B.id }, data: { status: OrderStatus.PICKING } });

      const zp3B = await zalopayService.createPaymentOrder({
        orderId: ord3B.id,
        transactionType: TransactionType.PREPAY_SHIPPING,
        user: custPayload,
      });

      queryStubMap.set(zp3B.merchantTransCode, () => ({
        return_code: 1,
        return_message: 'Giao dịch thành công',
        zp_trans_id: `zp_ok_3b_${runTag}`,
        amount: Math.round(ship3B),
        server_time: Date.now(),
      }));

      let branch1PickupRejected = false;
      try {
        await orderService.updateStatus(
          ord3B.id,
          { status: OrderStatus.PICKED_UP, actualShippingCollected: ship3B },
          driverUser.id,
          ['SHIPPER']
        );
      } catch (err) {
        if (err instanceof BadRequestException) branch1PickupRejected = true;
      }
      assert(
        branch1PickupRejected,
        'Nhánh 1 (return_code=1) tại PICKED_UP phải đồng bộ PAID và TỪ CHỐI thu tiền mặt!'
      );

      const op3BSynced = await prisma.orderPayment.findUniqueOrThrow({
        where: { id: ord3B.payment!.id },
      });
      assert(
        op3BSynced.shippingPaymentStatus === PaymentStatus.PAID &&
          op3BSynced.actualShippingCollected === null,
        'Nhánh 1 phải đồng bộ OrderPayment sang PAID online và không ghi tiền mặt tài xế'
      );

      await orderService.updateStatus(
        ord3B.id,
        { status: OrderStatus.PICKED_UP },
        driverUser.id,
        ['SHIPPER']
      );

      const ord3C = await createTestOrder({
        feePayer: FeePayer.SENDER,
        shippingPaymentTiming: ShippingPaymentTiming.ON_PICKUP,
        paymentMethod: PaymentMethod.COD,
        codAmount: 200000,
        stops: [RouteStopType.PICKUP, RouteStopType.DELIVERY],
      });
      const ship3C = Number(ord3C.payment!.finalShippingFee) + Number(ord3C.payment!.finalInsuranceFee);
      await prisma.order.update({ where: { id: ord3C.id }, data: { status: OrderStatus.PICKING } });
      await orderService.updateStatus(
        ord3C.id,
        { status: OrderStatus.PICKED_UP, actualShippingCollected: ship3C },
        driverUser.id,
        ['SHIPPER']
      );
      await prisma.order.update({
        where: { id: ord3C.id },
        data: { status: OrderStatus.OUT_FOR_DELIVERY },
      });

      const zp3C = await zalopayService.createPaymentOrder({
        orderId: ord3C.id,
        transactionType: TransactionType.COD_COLLECTION,
        user: driverPayload,
      });
      queryStubMap.set(zp3C.merchantTransCode, () => ({
        return_code: 3,
        return_message: 'Khách đang mở QR ZaloPay',
      }));

      let branch3DeliveryMsg = '';
      try {
        await orderService.updateStatus(
          ord3C.id,
          { status: OrderStatus.DELIVERED, actualCodCollected: 200000 },
          driverUser.id,
          ['SHIPPER']
        );
      } catch (err: any) {
        if (err instanceof ConflictException) branch3DeliveryMsg = err.message;
      }
      assert(
        branch3DeliveryMsg.includes('Khách đang thanh toán qua ZaloPay'),
        `Nhánh 3 tại DELIVERED phải chặn 409, nhận="${branch3DeliveryMsg}"`
      );

      await prisma.order.update({ where: { id: ord3C.id }, data: { status: OrderStatus.DELIVERED } });
      await prisma.paymentTransaction.update({
        where: { id: zp3C.paymentTransactionId },
        data: { expiresAt: new Date(Date.now() - 5_000) },
      });

      await codService.collectCod(driverUser.id, ord3C.id, {
        actualAmount: 200000,
        note: 'Quá 3 phút khách không quét QR nên thu tiền mặt',
      });
      const tx3CAfter = await prisma.paymentTransaction.findUniqueOrThrow({
        where: { id: zp3C.paymentTransactionId },
      });
      const op3CAfter = await prisma.orderPayment.findUniqueOrThrow({
        where: { id: ord3C.payment!.id },
      });
      assert(
        tx3CAfter.transactionStatus === TransactionStatus.EXPIRED &&
          op3CAfter.codCollectionStatus === CodCollectionStatus.COLLECTED &&
          Number(op3CAfter.actualCodCollected) === 200000,
        'Nhánh 2b (expired) phải chuyển phiên sang EXPIRED và cho phép collectCod thu tiền mặt'
      );

      const ord3D = await createTestOrder({
        feePayer: FeePayer.SENDER,
        shippingPaymentTiming: ShippingPaymentTiming.ON_PICKUP,
        paymentMethod: PaymentMethod.COD,
        codAmount: 180000,
        stops: [RouteStopType.PICKUP, RouteStopType.DELIVERY],
      });
      const ship3D = Number(ord3D.payment!.finalShippingFee) + Number(ord3D.payment!.finalInsuranceFee);
      await prisma.order.update({ where: { id: ord3D.id }, data: { status: OrderStatus.PICKING } });
      await orderService.updateStatus(
        ord3D.id,
        { status: OrderStatus.PICKED_UP, actualShippingCollected: ship3D },
        driverUser.id,
        ['SHIPPER']
      );
      await prisma.order.update({ where: { id: ord3D.id }, data: { status: OrderStatus.DELIVERED } });

      const zp3D = await zalopayService.createPaymentOrder({
        orderId: ord3D.id,
        transactionType: TransactionType.COD_COLLECTION,
        user: driverPayload,
      });
      queryStubMap.set(zp3D.merchantTransCode, () => ({
        return_code: 1,
        return_message: 'Giao dịch COD ZaloPay thành công',
        zp_trans_id: `zp_cod_3d_${runTag}`,
        amount: 180000,
        server_time: Date.now(),
      }));

      let branch1CollectCodRejected = false;
      try {
        await codService.collectCod(driverUser.id, ord3D.id, {
          actualAmount: 180000,
        });
      } catch (err) {
        if (err instanceof BadRequestException) branch1CollectCodRejected = true;
      }
      assert(
        branch1CollectCodRejected,
        'Nhánh 1 trên collectCod phải đồng bộ online REMITTED và TỪ CHỐI thu tiền mặt!'
      );
      const op3DAfter = await prisma.orderPayment.findUniqueOrThrow({
        where: { id: ord3D.payment!.id },
      });
      assert(
        op3DAfter.codCollectionStatus === CodCollectionStatus.REMITTED &&
          op3DAfter.codCollectedByDriverId === null,
        'COD thanh toán online không được cộng vào ví tiền mặt tài xế'
      );

      recordPass(
        'A3-T3',
        'Đối soát 3 nhánh /v2/query trước khi thu tiền mặt (PICKED_UP, DELIVERED, collectCod)',
        'Nhánh 1 đồng bộ online & chặn 400; Nhánh 2 (failed/expired) cho thu tiền mặt; Nhánh 3 chặn 409 kèm countdown'
      );
    }

    // =========================================================================
    // TEST 4: Cron ZaloPayReconciliationWorker + pg_try_advisory_xact_lock(99887766) + giới hạn 5 queryAttempts + Admin NEED_REVIEW
    // =========================================================================
    {
      let releaseLock!: () => void;
      const lockHeldReady = new Promise<void>((resolve) => {
        prisma
          .$transaction(async (tx) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ZALOPAY_CRON_ADVISORY_LOCK_KEY})`;
            resolve();
            await new Promise<void>((r) => {
              releaseLock = r;
            });
          })
          .catch((e) => {
            throw e;
          });
      });

      await lockHeldReady;
      const lockedOutSummary = await worker.runSweepOnce(10);
      releaseLock();
      await new Promise((r) => setTimeout(r, 80));

      assert(
        lockedOutSummary.acquiredLock === false && lockedOutSummary.scanned === 0,
        `Khi instance khác đang giữ advisory lock, worker phải bỏ qua ngay (nhận=${JSON.stringify(lockedOutSummary)})`
      );

      const ordGrace = await createTestOrder({
        feePayer: FeePayer.SENDER,
        shippingPaymentTiming: ShippingPaymentTiming.PREPAID,
        paymentMethod: PaymentMethod.E_WALLET,
        codAmount: 0,
      });
      const zpGrace = await zalopayService.createPaymentOrder({
        orderId: ordGrace.id,
        transactionType: TransactionType.PREPAY_SHIPPING,
        user: custPayload,
      });
      await prisma.paymentTransaction.update({
        where: { id: zpGrace.paymentTransactionId },
        data: { expiresAt: new Date(Date.now() - 20_000) },
      });

      const ordCronSucc = await createTestOrder({
        feePayer: FeePayer.SENDER,
        shippingPaymentTiming: ShippingPaymentTiming.PREPAID,
        paymentMethod: PaymentMethod.E_WALLET,
        codAmount: 0,
      });
      const shipCronSucc =
        Number(ordCronSucc.payment!.finalShippingFee) +
        Number(ordCronSucc.payment!.finalInsuranceFee);
      const zpCronSucc = await zalopayService.createPaymentOrder({
        orderId: ordCronSucc.id,
        transactionType: TransactionType.PREPAY_SHIPPING,
        user: custPayload,
      });
      await prisma.paymentTransaction.update({
        where: { id: zpCronSucc.paymentTransactionId },
        data: { expiresAt: new Date(Date.now() - 90_000) },
      });
      queryStubMap.set(zpCronSucc.merchantTransCode, () => ({
        return_code: 1,
        return_message: 'Cron Query Success',
        zp_trans_id: `zp_cron_ok_${runTag}`,
        amount: Math.round(shipCronSucc),
        server_time: Date.now(),
      }));

      const ordCronFail = await createTestOrder({
        feePayer: FeePayer.SENDER,
        shippingPaymentTiming: ShippingPaymentTiming.PREPAID,
        paymentMethod: PaymentMethod.E_WALLET,
        codAmount: 0,
      });
      const zpCronFail = await zalopayService.createPaymentOrder({
        orderId: ordCronFail.id,
        transactionType: TransactionType.PREPAY_SHIPPING,
        user: custPayload,
      });
      await prisma.paymentTransaction.update({
        where: { id: zpCronFail.paymentTransactionId },
        data: { expiresAt: new Date(Date.now() - 90_000) },
      });
      queryStubMap.set(zpCronFail.merchantTransCode, () => ({
        return_code: 2,
        return_message: 'Cron Query Failed',
        sub_return_code: -54,
        sub_return_message: 'Hết hạn thanh toán',
      }));

      const ordCronStuck = await createTestOrder({
        feePayer: FeePayer.SENDER,
        shippingPaymentTiming: ShippingPaymentTiming.PREPAID,
        paymentMethod: PaymentMethod.E_WALLET,
        codAmount: 0,
      });
      const zpCronStuck = await zalopayService.createPaymentOrder({
        orderId: ordCronStuck.id,
        transactionType: TransactionType.PREPAY_SHIPPING,
        user: custPayload,
      });
      await prisma.paymentTransaction.update({
        where: { id: zpCronStuck.paymentTransactionId },
        data: { expiresAt: new Date(Date.now() - 90_000) },
      });
      let stuckQueryCalls = 0;
      queryStubMap.set(zpCronStuck.merchantTransCode, () => {
        stuckQueryCalls++;
        return {
          return_code: 3,
          return_message: 'Stuck processing',
        };
      });

      const sweep1 = await worker.runSweepOnce(25);
      assert(sweep1.acquiredLock === true, 'Sweep 1 phải lấy được advisory lock');

      const graceAfter1 = await prisma.paymentTransaction.findUniqueOrThrow({
        where: { id: zpGrace.paymentTransactionId },
      });
      const succAfter1 = await prisma.paymentTransaction.findUniqueOrThrow({
        where: { id: zpCronSucc.paymentTransactionId },
      });
      const failAfter1 = await prisma.paymentTransaction.findUniqueOrThrow({
        where: { id: zpCronFail.paymentTransactionId },
      });
      const stuckAfter1 = await prisma.paymentTransaction.findUniqueOrThrow({
        where: { id: zpCronStuck.paymentTransactionId },
      });

      assert(
        graceAfter1.transactionStatus === TransactionStatus.PENDING &&
          !(graceAfter1.providerMetadata as any)?.queryAttempts,
        'Giao dịch chưa qua expiresAt + 60s không được bị Cron quét sớm'
      );
      assert(
        succAfter1.transactionStatus === TransactionStatus.SUCCESS,
        'Cron phải đồng bộ giao dịch return_code=1 sang SUCCESS'
      );
      assert(
        failAfter1.transactionStatus !== TransactionStatus.PENDING,
        'Cron phải đóng giao dịch return_code=2 khỏi trạng thái PENDING'
      );
      assert(
        stuckAfter1.transactionStatus === TransactionStatus.PENDING &&
          (stuckAfter1.providerMetadata as any)?.queryAttempts === 1,
        'Lần 1 với return_code=3 phải tăng queryAttempts=1 và giữ PENDING'
      );

      for (const expectedAttempt of [2, 3, 4]) {
        await worker.runSweepOnce(25);
        const txCheck = await prisma.paymentTransaction.findUniqueOrThrow({
          where: { id: zpCronStuck.paymentTransactionId },
        });
        assert(
          txCheck.transactionStatus === TransactionStatus.PENDING &&
            (txCheck.providerMetadata as any)?.queryAttempts === expectedAttempt,
          `Sweep lần ${expectedAttempt} phải giữ PENDING và queryAttempts=${expectedAttempt}`
        );
      }

      const sweep5 = await worker.runSweepOnce(25);
      const stuckAfter5 = await prisma.paymentTransaction.findUniqueOrThrow({
        where: { id: zpCronStuck.paymentTransactionId },
      });
      assert(
        stuckAfter5.transactionStatus === TransactionStatus.EXPIRED &&
          stuckAfter5.failureCode === 'NEED_REVIEW' &&
          (stuckAfter5.providerMetadata as any)?.queryAttempts === 5 &&
          sweep5.flaggedNeedReview >= 1,
        `Sweep lần 5 phải gắn EXPIRED + NEED_REVIEW (nhận=${stuckAfter5.transactionStatus}/${stuckAfter5.failureCode})`
      );

      // Xác nhận Admin queue lấy được giao dịch NEED_REVIEW qua getNeedRefundTransactions('NEED_REVIEW') & ('ALL')
      const adminNeedReviewQueue = await zalopayService.getNeedRefundTransactions('NEED_REVIEW');
      assert(
        adminNeedReviewQueue.some((t) => t.id === zpCronStuck.paymentTransactionId),
        'Giao dịch gắn NEED_REVIEW phải hiển thị trong API hàng đợi Admin (getNeedRefundTransactions)'
      );

      await worker.runSweepOnce(25);
      assert(
        stuckQueryCalls === 5,
        `Sau khi gắn NEED_REVIEW không được retry vô hạn (stuckQueryCalls=${stuckQueryCalls}, kỳ vọng=5)`
      );

      await prisma.paymentTransaction.update({
        where: { id: zpGrace.paymentTransactionId },
        data: { transactionStatus: TransactionStatus.CANCELLED },
      });

      recordPass(
        'A3-T4',
        'Cron ZaloPayReconciliationWorker + Advisory Lock + Ngưỡng 5 lần NEED_REVIEW',
        'pg_try_advisory_xact_lock(99887766) chống chạy trùng; grace +60s; đồng bộ rc=1/rc=2; đúng 5 lần rc=3 gắn NEED_REVIEW & hiển thị cho Admin'
      );
    }

    // =========================================================================
    // TEST 5: Hàng đợi hoàn tiền sau CANCELLED / DELIVERY_FAILED / RETURNED (NEED_REFUND vs NEED_CASH_REFUND)
    // =========================================================================
    {
      const ord5A = await createTestOrder({
        feePayer: FeePayer.SENDER,
        shippingPaymentTiming: ShippingPaymentTiming.PREPAID,
        paymentMethod: PaymentMethod.E_WALLET,
        codAmount: 0,
      });
      const ship5A = Number(ord5A.payment!.finalShippingFee) + Number(ord5A.payment!.finalInsuranceFee);
      const zp5A = await zalopayService.createPaymentOrder({
        orderId: ord5A.id,
        transactionType: TransactionType.PREPAY_SHIPPING,
        user: custPayload,
      });
      queryStubMap.set(zp5A.merchantTransCode, () => ({
        return_code: 1,
        return_message: 'Paid online before cancel',
        zp_trans_id: `zp_5a_${runTag}`,
        amount: Math.round(ship5A),
        server_time: Date.now(),
      }));
      await zalopayService.queryOrderStatus(zp5A.merchantTransCode, custPayload);

      await orderService.cancelOrder(ord5A.id, custUser.id, ['CUSTOMER']);

      const ord5AAfter = await prisma.order.findUniqueOrThrow({
        where: { id: ord5A.id },
        include: { payment: { include: { audits: true, transactions: true } } },
      });
      const tx5A = ord5AAfter.payment!.transactions.find((t) => t.id === zp5A.paymentTransactionId)!;
      assert(ord5AAfter.status === OrderStatus.CANCELLED, 'Đơn 5A phải ở trạng thái CANCELLED');
      assert(
        ord5AAfter.payment!.paymentStatus !== PaymentStatus.REFUNDED,
        'Không được auto-refund giả tạo trên OrderPayment khi chưa hoàn tiền thật'
      );
      assert(
        tx5A.failureCode === 'NEED_REFUND' &&
          (tx5A.providerMetadata as any)?.refundChannel === 'ZALOPAY',
        'Giao dịch ZaloPay SUCCESS phải được gắn NEED_REFUND (refundChannel=ZALOPAY)'
      );
      assert(
        ord5AAfter.payment!.audits.some(
          (a) => a.field === 'refundQueue' && a.newValue === 'NEED_REFUND (ZALOPAY)'
        ),
        'Phải ghi OrderPaymentAudit cho NEED_REFUND (ZALOPAY)'
      );

      const ord5B = await createTestOrder({
        feePayer: FeePayer.SENDER,
        shippingPaymentTiming: ShippingPaymentTiming.ON_PICKUP,
        paymentMethod: PaymentMethod.CASH,
        codAmount: 0,
        stops: [RouteStopType.PICKUP, RouteStopType.DELIVERY],
      });
      const ship5B = Number(ord5B.payment!.finalShippingFee) + Number(ord5B.payment!.finalInsuranceFee);
      await prisma.order.update({ where: { id: ord5B.id }, data: { status: OrderStatus.PICKING } });
      await orderService.updateStatus(
        ord5B.id,
        { status: OrderStatus.PICKED_UP, actualShippingCollected: ship5B },
        driverUser.id,
        ['SHIPPER']
      );
      await prisma.order.update({
        where: { id: ord5B.id },
        data: { status: OrderStatus.OUT_FOR_DELIVERY, deliveryFailedCount: 2 },
      });

      await orderService.updateStatus(
        ord5B.id,
        { status: OrderStatus.DELIVERY_FAILED, reason: 'Người nhận không nghe máy (lần 3)' },
        driverUser.id,
        ['SHIPPER']
      );
      // Mô phỏng kho đã quét nhận lại kiện hoàn từ xe tài xế trước khi chuyển hoàn
      await prisma.routeStop.updateMany({
        where: { orderId: ord5B.id, stopType: RouteStopType.DELIVERY, status: RouteStopStatus.FAILED },
        data: { status: RouteStopStatus.DEPARTED },
      });
      await orderService.updateStatus(
        ord5B.id,
        { status: OrderStatus.RETURNED, reason: 'Hoàn trả về kho gửi' },
        adminUser.id,
        ['ADMIN']
      );

      const ord5BAfter = await prisma.order.findUniqueOrThrow({
        where: { id: ord5B.id },
        include: { payment: { include: { audits: true, transactions: true } } },
      });
      const cashRefundTxs = ord5BAfter.payment!.transactions.filter(
        (t) => t.failureCode === 'NEED_CASH_REFUND'
      );
      assert(
        cashRefundTxs.length === 1 &&
          cashRefundTxs[0].gatewayProvider === GatewayProvider.CASH &&
          (cashRefundTxs[0].providerMetadata as any)?.refundChannel === 'CASH' &&
          Number(cashRefundTxs[0].amount) === ship5B,
        `Phải có đúng 1 bản ghi NEED_CASH_REFUND idempotent, nhận count=${cashRefundTxs.length}`
      );
      assert(
        ord5BAfter.payment!.audits.filter(
          (a) => a.field === 'refundQueue' && a.newValue === 'NEED_CASH_REFUND (CASH)'
        ).length === 1,
        'OrderPaymentAudit cho NEED_CASH_REFUND phải idempotent (đúng 1 dòng)'
      );

      const queueZaloPay = await zalopayService.getNeedRefundTransactions('NEED_REFUND');
      const queueCash = await zalopayService.getNeedRefundTransactions('NEED_CASH_REFUND');
      const queueAll = await zalopayService.getNeedRefundTransactions('ALL');

      assert(
        queueZaloPay.some((t) => t.id === zp5A.paymentTransactionId),
        'getNeedRefundTransactions(NEED_REFUND) phải chứa giao dịch ZaloPay 5A'
      );
      assert(
        queueCash.some((t) => t.id === cashRefundTxs[0].id),
        'getNeedRefundTransactions(NEED_CASH_REFUND) phải chứa giao dịch tiền mặt 5B'
      );
      assert(
        queueAll.some((t) => t.id === zp5A.paymentTransactionId) &&
          queueAll.some((t) => t.id === cashRefundTxs[0].id),
        'getNeedRefundTransactions(ALL) phải chứa đầy đủ cả ZALOPAY và CASH'
      );

      recordPass(
        'A3-T5',
        'Hàng đợi hoàn tiền Admin (CANCELLED / DELIVERY_FAILED / RETURNED)',
        'Phân biệt chuẩn NEED_REFUND (ZALOPAY) vs NEED_CASH_REFUND (CASH), ghi Audit log & idempotent 100%'
      );
    }

    // =========================================================================
    // TEST 6: Kiểm chứng 2 bất biến tiền mặt thuần trên toàn bộ đơn test & ví tài xế
    // =========================================================================
    {
      const allPayments = await prisma.orderPayment.findMany({
        where: { orderId: { in: createdIds.orderIds } },
      });

      let expectedDriverPendingCash = new Prisma.Decimal(0);
      for (const op of allPayments) {
        if (op.shippingCollectionNote?.startsWith('ZALOPAY_ONLINE')) {
          assert(
            op.shippingCollectionStatus !== CodCollectionStatus.COLLECTED &&
              op.shippingCollectedByDriverId === null,
            `Vi phạm bất biến cước online trên OrderPayment ${op.id}`
          );
        }
        if (op.codCollectionNote?.startsWith('ZALOPAY_ONLINE')) {
          assert(
            op.codCollectionStatus !== CodCollectionStatus.COLLECTED &&
              op.codCollectedByDriverId === null,
            `Vi phạm bất biến COD online trên OrderPayment ${op.id}`
          );
        }

        if (
          op.codCollectionStatus === CodCollectionStatus.COLLECTED &&
          op.codCollectedByDriverId === driverStaff.id
        ) {
          expectedDriverPendingCash = expectedDriverPendingCash.plus(
            new Prisma.Decimal(op.actualCodCollected ?? op.finalCodAmount)
          );
        }
        if (
          op.shippingCollectionStatus === CodCollectionStatus.COLLECTED &&
          op.shippingCollectedByDriverId === driverStaff.id
        ) {
          const fallbackShip = new Prisma.Decimal(op.finalShippingFee).plus(
            new Prisma.Decimal(op.finalInsuranceFee)
          );
          expectedDriverPendingCash = expectedDriverPendingCash.plus(
            new Prisma.Decimal(op.actualShippingCollected ?? fallbackShip)
          );
        }
      }

      const wallet = await codService.getMyBalance(driverUser.id);
      assert(
        Math.round(Number(wallet.summary.totalHoldingAmount)) ===
          Math.round(expectedDriverPendingCash.toNumber()),
        `Ví tiền mặt tài xế (${wallet.summary.totalHoldingAmount}) phải khớp tuyệt đối tổng tiền mặt COLLECTED (${expectedDriverPendingCash.toNumber()})`
      );

      recordPass(
        'A3-T6',
        'Hai bất biến tiền mặt thuần & đối chiếu ví tài xế (/cod/my-balance)',
        `Ví tài xế khớp tuyệt đối ${Math.round(expectedDriverPendingCash.toNumber()).toLocaleString()} đ (0đ ZaloPay online lọt vào ví)`
      );
    }

    console.log('\n==============================================================');
    console.log(`🎉 TẤT CẢ ${results.length}/6 NHÓM KIỂM THỬ PHASE A.3 ĐỀU PASS 100%!`);
    console.log('==============================================================');
  } finally {
    (axios as any).post = origAxiosPost;
    (zalopayService as any).requestGatewayQuery = origRequestGatewayQuery;

    console.log(`\n🧹 Đang dọn dẹp dữ liệu test Phase A.3 (runTag=${runTag})...`);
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
          await prisma.refundTransaction.deleteMany({
            where: { paymentTransactionId: { in: txIds } },
          });
          await prisma.paymentTransaction.deleteMany({ where: { id: { in: txIds } } });
        }
        await prisma.orderPaymentAudit.deleteMany({ where: { orderPaymentId: { in: opIds } } });
        await prisma.codRemittanceItem.deleteMany({ where: { orderPaymentId: { in: opIds } } });
        await prisma.orderPayment.deleteMany({ where: { id: { in: opIds } } });
      }

      if (createdIds.routeStopIds.length > 0) {
        await prisma.deliveryProof.deleteMany({
          where: { routeStopId: { in: createdIds.routeStopIds } },
        });
        await prisma.routeStop.deleteMany({ where: { id: { in: createdIds.routeStopIds } } });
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
      await prisma.driverVehicleAssignment.deleteMany({
        where: { id: { in: createdIds.assignmentIds } },
      });
    }
    if (createdIds.vehicleIds.length > 0) {
      await prisma.vehicle.deleteMany({ where: { id: { in: createdIds.vehicleIds } } });
    }
    if (createdIds.customerIds.length > 0) {
      await prisma.customerAddress.deleteMany({
        where: { customerId: { in: createdIds.customerIds } },
      });
      await prisma.customer.deleteMany({ where: { id: { in: createdIds.customerIds } } });
    }
    if (createdIds.staffIds.length > 0) {
      await prisma.staff.deleteMany({ where: { id: { in: createdIds.staffIds } } });
    }
    if (createdIds.userIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: createdIds.userIds } } });
    }
    if (createdIds.addressIds.length > 0) {
      await prisma.address.deleteMany({ where: { id: { in: createdIds.addressIds } } });
    }

    await prisma.$disconnect();
    console.log('✅ Đã dọn sạch dữ liệu tạm của phiên chạy test.');
  }
}

main().catch((err) => {
  console.error('❌ Phase A.3 Real DB Test FAILED:', err);
  process.exit(1);
});
