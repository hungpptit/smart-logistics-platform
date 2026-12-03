import crypto from 'crypto';
import axios from 'axios';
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
import { zalopayConfig } from '../src/config/zalopay.config';
import { OrderService } from '../src/services/order.service';
import { codService } from '../src/services/cod.service';
import { zalopayService } from '../src/services/zalopay.service';
import { ZaloPayReconciliationWorker } from '../src/workers/zalopay-reconciliation.worker';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '../src/middlewares/error.middleware';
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
  console.log(`🧪 [PICKUP QR Real DB Suite] host=${host}, db=${dbName}`);

  const orderService = new OrderService();
  const worker = new ZaloPayReconciliationWorker();
  const runTag = `PUQR_${Date.now().toString().slice(-6)}`;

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

  const origAxiosPost = axios.post.bind(axios);
  const origRequestGatewayQuery = zalopayService.requestGatewayQuery.bind(zalopayService);

  const queryStubMap = new Map<string, (merchantTransCode: string) => any>();
  const defaultQueryResponse = {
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

  const results: Array<{ id: string; name: string; detail: string }> = [];
  const recordPass = (id: string, name: string, detail: string) => {
    console.log(`  ✅ [${id}] ${name}: ${detail}`);
    results.push({ id, name, detail });
  };

  try {
    const [custRole, shipperRole, service, facility, vehicleTypes] = await Promise.all([
      prisma.role.findUniqueOrThrow({ where: { roleCode: 'CUSTOMER' } }),
      prisma.role.findUniqueOrThrow({ where: { roleCode: 'SHIPPER' } }),
      prisma.service.findFirstOrThrow({ where: { serviceCode: 'STANDARD' } }),
      prisma.facility.findFirstOrThrow({ include: { address: true } }),
      prisma.vehicleType.findMany({ take: 1 }),
    ]);
    const vehicleType = vehicleTypes[0];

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

    const createDriver = async (suffix: string) => {
      const user = await prisma.user.create({
        data: {
          username: `drv_${suffix}_${runTag}`,
          passwordHash: 'not_used',
          status: 'ACTIVE',
          roleId: shipperRole.id,
        },
      });
      createdIds.userIds.push(user.id);

      const staff = await prisma.staff.create({
        data: {
          userId: user.id,
          employeeCode: `SHP-${suffix}-${runTag}`,
          fullName: `Driver ${suffix} ${runTag}`,
          phone: '0900000222',
          assignedFacilityId: facility.id,
          position: 'DRIVER',
        },
      });
      createdIds.staffIds.push(staff.id);

      const vehicle = await prisma.vehicle.create({
        data: {
          vehicleCode: `VEH-${suffix}-${runTag}`,
          plateNumber: `59P-${suffix}-${runTag.slice(-4)}`,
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
          driverId: staff.id,
          vehicleId: vehicle.id,
          assignedFrom: new Date(),
          isActive: true,
        },
      });
      createdIds.assignmentIds.push(assignment.id);

      const route = await prisma.route.create({
        data: {
          routeCode: `RT-${suffix}-${runTag}`,
          startFacilityId: facility.id,
          driverVehicleAssignmentId: assignment.id,
          status: RouteStatus.IN_PROGRESS,
        },
      });
      createdIds.routeIds.push(route.id);

      const payload: UserPayload = {
        id: user.id,
        username: user.username,
        email: '',
        roles: ['SHIPPER'],
        permissions: [],
      };
      return { user, staff, route, payload };
    };

    const pickupDriver = await createDriver('A');
    const otherDriver = await createDriver('B');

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

    let stopSeq = 1;
    const createPickupOrder = async (opts: {
      timing: ShippingPaymentTiming;
      codAmount?: number;
      assignToPickupDriver?: boolean;
      attachDeliveryOnlyOtherDriver?: boolean;
    }) => {
      const ord = await orderService.createOrder(custUser.id, ['CUSTOMER'], {
        customerId: customer.id,
        serviceCode: service.serviceCode,
        pickupAddressId: addrPickup.id,
        deliveryAddressId: addrDelivery.id,
        senderContact: { fullName: 'Sender PUQR', phone: '0901111222' },
        receiverContact: { fullName: 'Receiver PUQR', phone: '0903333444' },
        pickupType: PickupType.PICKUP,
        packages: [{ weight: 1, length: 10, width: 10, height: 10, description: `Pkg ${runTag}` }],
        feePayer: FeePayer.SENDER,
        shippingPaymentTiming: opts.timing,
        paymentMethod: PaymentMethod.COD,
        codAmount: opts.codAmount ?? 120000,
      });
      createdIds.orderIds.push(ord.id);

      await prisma.order.update({
        where: { id: ord.id },
        data: { status: OrderStatus.PICKUP_ASSIGNED },
      });

      if (opts.assignToPickupDriver !== false) {
        const stopA = await prisma.routeStop.create({
          data: {
            routeId: pickupDriver.route.id,
            orderId: ord.id,
            stopType: RouteStopType.PICKUP,
            sequence: stopSeq++,
            addressSnapshot: `Pickup ${runTag}`,
            latitude: 10.77,
            longitude: 106.7,
            status: RouteStopStatus.ARRIVED,
          },
        });
        createdIds.routeStopIds.push(stopA.id);
      }

      if (opts.attachDeliveryOnlyOtherDriver) {
        const stopB = await prisma.routeStop.create({
          data: {
            routeId: otherDriver.route.id,
            orderId: ord.id,
            stopType: RouteStopType.DELIVERY,
            sequence: stopSeq++,
            addressSnapshot: `Delivery ${runTag}`,
            latitude: 10.78,
            longitude: 106.71,
            status: RouteStopStatus.PENDING,
          },
        });
        createdIds.routeStopIds.push(stopB.id);
      }

      return prisma.order.findUniqueOrThrow({
        where: { id: ord.id },
        include: { payment: true },
      });
    };

    // =========================================================================
    // TEST 1: Phân quyền chặt tại PICKUP & chặn đối nghịch QR PENDING -> Thu tiền mặt (409) & hết hạn 3 phút
    // =========================================================================
    {
      const ordGuard = await createPickupOrder({
        timing: ShippingPaymentTiming.ON_PICKUP,
        attachDeliveryOnlyOtherDriver: true,
      });

      // Bị chặn: tài xế B chỉ thuộc chặng DELIVERY -> 403
      await expectThrows(
        () =>
          zalopayService.createPaymentOrder({
            orderId: ordGuard.id,
            transactionType: TransactionType.PREPAY_SHIPPING,
            initiatedBy: 'DRIVER_AT_PICKUP',
            user: otherDriver.payload,
          }),
        ForbiddenException,
        'Tài xế chỉ gắn DELIVERY không được tạo QR tại PICKUP'
      );

      // Bị chặn: Customer cố truyền DRIVER_AT_PICKUP -> 403
      await expectThrows(
        () =>
          zalopayService.createPaymentOrder({
            orderId: ordGuard.id,
            transactionType: TransactionType.PREPAY_SHIPPING,
            initiatedBy: 'DRIVER_AT_PICKUP',
            user: custPayload,
          }),
        ForbiddenException,
        'Customer gọi DRIVER_AT_PICKUP'
      );

      // Shipper A đúng chuyến PICKUP tạo QR thành công (TTL 180s + audit)
      const qrRes = await zalopayService.createPaymentOrder({
        orderId: ordGuard.id,
        transactionType: TransactionType.PREPAY_SHIPPING,
        initiatedBy: 'DRIVER_AT_PICKUP',
        user: pickupDriver.payload,
      });

      const txRow = await prisma.paymentTransaction.findUniqueOrThrow({
        where: { id: qrRes.paymentTransactionId },
      });
      const ttlSec = Math.round((txRow.expiresAt!.getTime() - txRow.createdAt.getTime()) / 1000);
      assert(ttlSec >= 170 && ttlSec <= 190, `TTL QR PICKUP phải ~180s, thực tế=${ttlSec}s`);
      assert(txRow.collectedByDriverId === null, 'collectedByDriverId phải = null');
      assert(
        (txRow.providerMetadata as any)?.initiatedByDriverId === pickupDriver.staff.id,
        'providerMetadata.initiatedByDriverId phải là staff.id của pickupDriver'
      );

      const initAudit = await prisma.orderPaymentAudit.findFirst({
        where: { orderPaymentId: ordGuard.payment!.id, field: 'prepayInitiatedBy' },
      });
      assert(
        initAudit?.newValue === `DRIVER:${pickupDriver.staff.id}`,
        'Phải ghi OrderPaymentAudit prepayInitiatedBy'
      );

      // Bấm Thu tiền mặt trong lúc QR PENDING chưa hết 3 phút -> 409 Conflict kèm số giây
      const conflictErr = await expectThrows(
        () =>
          orderService.updateStatus(
            ordGuard.orderCode,
            {
              status: OrderStatus.PICKED_UP,
              actualShippingCollected: Number(ordGuard.payment!.finalShippingFee) + Number(ordGuard.payment!.finalInsuranceFee),
              shippingCollectionNote: 'Thử thu tiền mặt lúc QR còn hạn',
            },
            pickupDriver.user.id,
            ['SHIPPER']
          ),
        ConflictException,
        'Thu tiền mặt khi QR PICKUP còn hạn -> 409'
      );
      assert(
        conflictErr.message.includes('giây'),
        `Thông báo 409 phải chứa số giây còn lại, thực tế: ${conflictErr.message}`
      );

      // Cho hết hạn 3 phút -> Thu tiền mặt PICKED_UP phải thành công & đánh dấu QR EXPIRED
      await prisma.paymentTransaction.update({
        where: { id: txRow.id },
        data: { expiresAt: new Date(Date.now() - 5000) },
      });
      const expectedShip =
        Number(ordGuard.payment!.finalShippingFee) + Number(ordGuard.payment!.finalInsuranceFee);
      await orderService.updateStatus(
        ordGuard.orderCode,
        {
          status: OrderStatus.PICKED_UP,
          actualShippingCollected: expectedShip,
          shippingCollectionNote: 'Thu tiền mặt sau khi QR PICKUP hết hạn',
        },
        pickupDriver.user.id,
        ['SHIPPER']
      );

      const updatedOp = await prisma.orderPayment.findUniqueOrThrow({
        where: { id: ordGuard.payment!.id },
      });
      const updatedTx = await prisma.paymentTransaction.findUniqueOrThrow({
        where: { id: txRow.id },
      });
      assert(updatedTx.transactionStatus === TransactionStatus.EXPIRED, 'QR quá hạn phải chuyển EXPIRED');
      assert(updatedOp.shippingCollectionStatus === CodCollectionStatus.COLLECTED, 'Phải cho thu tiền mặt COLLECTED');
      assert(updatedOp.shippingCollectedByDriverId === pickupDriver.staff.id, 'Ghi nhận ví thu cước cho pickupDriver');

      recordPass(
        'PUQR-T1',
        'Phân quyền PICKUP QR + chặn 409 khi PENDING + cho thu tiền mặt sau 3 phút',
        `TTL=${ttlSec}s, audit=${initAudit!.newValue}, 409 ok, EXPIRED->COLLECTED ok`
      );
    }

    // Helper ký Callback MAC hợp lệ bằng key2
    const signCallbackData = (dataStr: string) =>
      crypto.createHmac('sha256', zalopayConfig.key2).update(dataStr).digest('hex');

    // =========================================================================
    // TEST 2: ON_PICKUP QR thành công qua CALLBACK -> đổi ON_PICKUP -> PREPAID + Audit + không nợ shipper
    // =========================================================================
    {
      const ordCb = await createPickupOrder({ timing: ShippingPaymentTiming.ON_PICKUP });
      const qrRes = await zalopayService.createPaymentOrder({
        orderId: ordCb.id,
        transactionType: TransactionType.PREPAY_SHIPPING,
        initiatedBy: 'DRIVER_AT_PICKUP',
        user: pickupDriver.payload,
      });

      // Shipper có quyền poll /query ở mode PICKUP
      const pollPending = await zalopayService.queryOrderStatus(
        qrRes.merchantTransCode,
        pickupDriver.payload
      );
      assert(pollPending.returnCode === 3, 'Shipper PICKUP poll được trạng thái PENDING');

      const dataStr = JSON.stringify({
        app_id: Number(zalopayConfig.appId),
        app_trans_id: qrRes.merchantTransCode,
        zp_trans_id: `zp_cb_${Date.now()}`,
        amount: Math.round(qrRes.amount || 0),
        server_time: Date.now(),
      });
      const cbRes = await zalopayService.handleCallback({
        data: dataStr,
        mac: signCallbackData(dataStr),
      });
      assert(cbRes.return_code === 1, 'Callback phải trả return_code=1');

      const freshOp = await prisma.orderPayment.findUniqueOrThrow({
        where: { id: ordCb.payment!.id },
      });
      assert(freshOp.shippingPaymentTiming === ShippingPaymentTiming.PREPAID, 'Callback phải đổi ON_PICKUP -> PREPAID');
      assert(freshOp.shippingPaymentStatus === PaymentStatus.PAID, 'shippingPaymentStatus=PAID');
      assert(freshOp.shippingCollectionStatus === CodCollectionStatus.REMITTED, 'shippingCollectionStatus=REMITTED');
      assert(freshOp.shippingCollectedByDriverId === null, 'shippingCollectedByDriverId phải = null');

      const timingAudit = await prisma.orderPaymentAudit.findFirst({
        where: {
          orderPaymentId: ordCb.payment!.id,
          field: 'shippingPaymentTiming',
        },
      });
      assert(
        timingAudit?.oldValue === 'ON_PICKUP' && timingAudit?.newValue === 'PREPAID',
        'Callback phải ghi OrderPaymentAudit ON_PICKUP -> PREPAID'
      );

      // Chốt PICKED_UP với QR (không truyền actualShippingCollected) -> thành công & không tính nợ ví shipper
      await orderService.updateStatus(
        ordCb.orderCode,
        {
          status: OrderStatus.PICKED_UP,
          reason: 'Đã thanh toán QR tại điểm lấy hàng',
        },
        pickupDriver.user.id,
        ['SHIPPER']
      );
      const balance = await codService.getMyBalance(pickupDriver.user.id);
      assert(
        !balance.holdingOrders.some((o) => o.orderId === ordCb.id),
        'Đơn trả QR tại PICKUP không được nằm trong ví tiền mặt của Shipper'
      );

      recordPass(
        'PUQR-T2',
        'Callback ON_PICKUP -> PREPAID + Audit + PICKED_UP không tính nợ shipper',
        `timing=${freshOp.shippingPaymentTiming}, driverId=null, wallet=0đ`
      );
    }

    // =========================================================================
    // TEST 3: ON_PICKUP QR thành công qua /v2/query + Chặn thu trùng tiền mặt Nhánh 1
    // =========================================================================
    {
      const ordQuery = await createPickupOrder({ timing: ShippingPaymentTiming.ON_PICKUP });
      const qrRes = await zalopayService.createPaymentOrder({
        orderId: ordQuery.id,
        transactionType: TransactionType.PREPAY_SHIPPING,
        initiatedBy: 'DRIVER_AT_PICKUP',
        user: pickupDriver.payload,
      });

      queryStubMap.set(qrRes.merchantTransCode, () => ({
        return_code: 1,
        return_message: 'Success from ZaloPay query',
        zp_trans_id: `zp_qry_${Date.now()}`,
        amount: Math.round(qrRes.amount || 0),
        server_time: Date.now(),
      }));

      // Giả lập shipper bấm Thu tiền mặt ngay khi khách vừa quét QR -> Nhánh 1 đồng bộ PAID + chặn thu tiền mặt
      await expectThrows(
        () =>
          orderService.updateStatus(
            ordQuery.orderCode,
            {
              status: OrderStatus.PICKED_UP,
              actualShippingCollected: Math.round(qrRes.amount || 0),
            },
            pickupDriver.user.id,
            ['SHIPPER']
          ),
        BadRequestException,
        'Nhánh 1: Khách đã trả QR qua /query -> từ chối thu tiền mặt'
      );

      const freshOp = await prisma.orderPayment.findUniqueOrThrow({
        where: { id: ordQuery.payment!.id },
      });
      const timingAudit = await prisma.orderPaymentAudit.findFirst({
        where: { orderPaymentId: ordQuery.payment!.id, field: 'shippingPaymentTiming' },
      });
      assert(freshOp.shippingPaymentTiming === ShippingPaymentTiming.PREPAID, '/query phải đổi ON_PICKUP -> PREPAID');
      assert(freshOp.shippingPaymentStatus === PaymentStatus.PAID, 'shippingPaymentStatus=PAID');
      assert(freshOp.shippingCollectedByDriverId === null, 'shippingCollectedByDriverId=null');
      assert(
        timingAudit?.oldValue === 'ON_PICKUP' && timingAudit?.newValue === 'PREPAID',
        '/query phải ghi OrderPaymentAudit ON_PICKUP -> PREPAID'
      );

      recordPass(
        'PUQR-T3',
        '/v2/query đồng bộ ON_PICKUP -> PREPAID + chặn thu trùng tiền mặt Nhánh 1',
        `timing=${freshOp.shippingPaymentTiming}, audit=${timingAudit!.oldValue}->${timingAudit!.newValue}`
      );
    }

    // =========================================================================
    // TEST 4: Cron ZaloPayReconciliationWorker đồng bộ ON_PICKUP -> PREPAID + Audit
    // =========================================================================
    {
      const ordCron = await createPickupOrder({ timing: ShippingPaymentTiming.ON_PICKUP });
      const qrRes = await zalopayService.createPaymentOrder({
        orderId: ordCron.id,
        transactionType: TransactionType.PREPAY_SHIPPING,
        initiatedBy: 'DRIVER_AT_PICKUP',
        user: pickupDriver.payload,
      });

      await prisma.paymentTransaction.update({
        where: { id: qrRes.paymentTransactionId },
        data: { expiresAt: new Date(Date.now() - 120 * 1000) },
      });
      queryStubMap.set(qrRes.merchantTransCode, () => ({
        return_code: 1,
        return_message: 'Success synced by Cron',
        zp_trans_id: `zp_cron_${Date.now()}`,
        amount: Math.round(qrRes.amount || 0),
        server_time: Date.now(),
      }));

      const sweep = await worker.runSweepOnce(20);
      assert(sweep.acquiredLock && sweep.succeeded >= 1, 'Cron phải quét và đồng bộ thành công');

      const freshOp = await prisma.orderPayment.findUniqueOrThrow({
        where: { id: ordCron.payment!.id },
      });
      const timingAudit = await prisma.orderPaymentAudit.findFirst({
        where: { orderPaymentId: ordCron.payment!.id, field: 'shippingPaymentTiming' },
      });
      assert(freshOp.shippingPaymentTiming === ShippingPaymentTiming.PREPAID, 'Cron phải đổi ON_PICKUP -> PREPAID');
      assert(freshOp.shippingPaymentStatus === PaymentStatus.PAID, 'shippingPaymentStatus=PAID');
      assert(freshOp.shippingCollectedByDriverId === null, 'shippingCollectedByDriverId=null');
      assert(
        timingAudit?.oldValue === 'ON_PICKUP' && timingAudit?.newValue === 'PREPAID',
        'Cron phải ghi OrderPaymentAudit ON_PICKUP -> PREPAID'
      );

      recordPass(
        'PUQR-T4',
        'Cron Reconciliation đồng bộ ON_PICKUP -> PREPAID + OrderPaymentAudit',
        `sweep.succeeded=${sweep.succeeded}, timing=${freshOp.shippingPaymentTiming}`
      );
    }

    console.log('\n==============================================================');
    console.log(`🎉 PICKUP QR REAL DB SUITE: ${results.length}/4 NHÓM PASS 100%!`);
    console.log('==============================================================');
  } finally {
    (axios as any).post = origAxiosPost;
    (zalopayService as any).requestGatewayQuery = origRequestGatewayQuery;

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
    console.log('✅ Đã dọn sạch dữ liệu tạm.');
  }
}

main().catch((err) => {
  console.error('❌ PICKUP QR Real DB Test FAILED:', err);
  process.exit(1);
});
