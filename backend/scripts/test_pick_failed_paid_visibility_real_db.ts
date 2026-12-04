import crypto from 'crypto';
import axios from 'axios';
import dotenv from 'dotenv';
import {
  FeePayer,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  PickupType,
  ShippingPaymentTiming,
  TransactionType,
} from '@prisma/client';
import { prisma } from '../src/config/prisma';
import { zalopayConfig } from '../src/config/zalopay.config';
import { OrderService } from '../src/services/order.service';
import { zalopayService } from '../src/services/zalopay.service';
import { ZaloPayReconciliationWorker } from '../src/workers/zalopay-reconciliation.worker';
import { buildOrderRouteChecklist } from '../src/services/routing/order_route_checklist.service';
import { getOrderDeliveredAt } from '../src/utils/cod-settlement.util';
import { BadRequestException } from '../src/middlewares/error.middleware';
import { UserPayload } from '../src/middlewares/auth.middleware';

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

function signCallbackData(dataStr: string): string {
  return crypto.createHmac('sha256', zalopayConfig.key2).update(dataStr).digest('hex');
}

async function runTests() {
  assertSafeTestDatabaseUrl();

  const orderService = new OrderService();
  const worker = new ZaloPayReconciliationWorker();
  const runTag = `PFPD_${Date.now().toString().slice(-6)}`;

  const createdIds = {
    facilityIds: [] as string[],
    userIds: [] as string[],
    staffIds: [] as string[],
    customerIds: [] as string[],
    addressIds: [] as string[],
    orderIds: [] as string[],
  };

  const origAxiosPost = axios.post.bind(axios);
  const origRequestGatewayQuery = zalopayService.requestGatewayQuery.bind(zalopayService);
  const queryStubMap = new Map<string, (merchantTransCode: string) => any>();

  (axios as any).post = async (url: string, data?: any, config?: any) => {
    const urlStr = String(url);
    if (urlStr.includes('/v2/create')) {
      return {
        data: {
          return_code: 1,
          return_message: 'Stub Create OK',
          order_url: `https://qcgateway.zalopay.vn/pay?stub=${runTag}`,
          zp_trans_token: `zp_tok_${Date.now()}`,
        },
      };
    }
    if (urlStr.includes('/v2/query')) {
      const params = new URLSearchParams(typeof data === 'string' ? data : '');
      const appTransId = params.get('app_trans_id') || '';
      const handler = queryStubMap.get(appTransId);
      return {
        data: handler
          ? await handler(appTransId)
          : { return_code: 3, return_message: 'Pending', sub_return_code: -101 },
      };
    }
    return origAxiosPost(url, data, config);
  };

  (zalopayService as any).requestGatewayQuery = async (merchantTransCode: string) => {
    const handler = queryStubMap.get(merchantTransCode);
    return handler
      ? await handler(merchantTransCode)
      : { return_code: 3, return_message: 'Pending', sub_return_code: -101 };
  };

  try {
    const [staffRole, custRole, serviceRow, facType] = await Promise.all([
      prisma.role.findFirstOrThrow({ where: { roleCode: 'STAFF' } }),
      prisma.role.findFirstOrThrow({ where: { roleCode: 'CUSTOMER' } }),
      prisma.service.findFirstOrThrow({ where: { serviceCode: 'STANDARD' } }),
      prisma.facilityType.findFirstOrThrow(),
    ]);

    const facA = await prisma.facility.create({
      data: {
        facilityCode: `FAC-${runTag}-A`,
        facilityName: `Kho A ${runTag}`,
        facilityTypeId: facType.id,
        operatingStatus: 'ACTIVE',
        openedAt: new Date(),
      },
    });
    const facB = await prisma.facility.create({
      data: {
        facilityCode: `FAC-${runTag}-B`,
        facilityName: `Kho B ${runTag}`,
        facilityTypeId: facType.id,
        operatingStatus: 'ACTIVE',
        openedAt: new Date(),
      },
    });
    createdIds.facilityIds.push(facA.id, facB.id);

    const makeStaff = async (suffix: string, facilityId: string) => {
      const user = await prisma.user.create({
        data: {
          username: `stf_${suffix}_${runTag}`,
          passwordHash: 'not_used',
          status: 'ACTIVE',
          roleId: staffRole.id,
        },
      });
      createdIds.userIds.push(user.id);
      const staff = await prisma.staff.create({
        data: {
          userId: user.id,
          employeeCode: `EMP_${suffix}_${runTag}`,
          fullName: `Staff ${suffix}`,
          phone: `0977${Math.floor(100000 + Math.random() * 899999)}`,
          position: 'WAREHOUSE_STAFF',
          assignedFacilityId: facilityId,
        },
      });
      createdIds.staffIds.push(staff.id);
      return user;
    };

    const staffA = await makeStaff('A', facA.id);
    const staffB = await makeStaff('B', facB.id);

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
        customerType: 'INDIVIDUAL',
        fullName: `Customer ${runTag}`,
      },
    });
    createdIds.customerIds.push(customer.id);

    const custPayload: UserPayload = {
      id: custUser.id,
      username: custUser.username,
      email: '',
      roles: ['CUSTOMER'],
      permissions: [],
    };

    const addr = await prisma.address.create({
      data: {
        addressLine1: `Addr ${runTag}`,
        latitude: 10.77,
        longitude: 106.7,
      },
    });
    createdIds.addressIds.push(addr.id);

    const createOrderWithStatus = async (status: OrderStatus, originFacilityId: string, destinationFacilityId: string) => {
      const created = await orderService.createOrder(custUser.id, ['CUSTOMER'], {
        customerId: customer.id,
        serviceCode: serviceRow.serviceCode,
        pickupAddressId: addr.id,
        deliveryAddressId: addr.id,
        senderContact: { fullName: 'Sender Test', phone: '0901111222' },
        receiverContact: { fullName: 'Receiver Test', phone: '0903333444' },
        pickupType: PickupType.PICKUP,
        packages: [{ weight: 1, length: 10, width: 10, height: 10, description: `Pkg ${runTag}` }],
        feePayer: FeePayer.SENDER,
        shippingPaymentTiming: ShippingPaymentTiming.PREPAID,
        paymentMethod: PaymentMethod.COD,
        codAmount: 0,
      });
      createdIds.orderIds.push(created.id);

      return await prisma.order.update({
        where: { id: created.id },
        data: { status, originFacilityId, destinationFacilityId },
        include: { payment: true },
      });
    };

    // 1. Validate shippingPaymentStatus invalid value -> 400
    let invalidFilterRejected = false;
    try {
      await orderService.getOrders(staffA.id, ['STAFF'], {
        shippingPaymentStatus: 'INVALID_XYZ',
      });
    } catch (err: any) {
      if (err instanceof BadRequestException && err.errorCode === 'INVALID_SHIPPING_PAYMENT_STATUS_FILTER') {
        invalidFilterRejected = true;
      }
    }
    assert(invalidFilterRejected, 'Truyền shippingPaymentStatus sai phải trả 400 INVALID_SHIPPING_PAYMENT_STATUS_FILTER');

    // 2. Callback on PICK_FAILED -> keeps PICK_FAILED, sets PAID, creates exactly 1 OrderStatusHistory (idempotent)
    const ordCb = await createOrderWithStatus(OrderStatus.PICK_FAILED, facA.id, facB.id);
    await prisma.orderStatusHistory.create({
      data: {
        orderId: ordCb.id,
        status: OrderStatus.PICK_FAILED,
        changedByUserId: staffA.id,
        reason: 'Người gửi hẹn lấy lại sau',
      },
    });

    const qrCb = await zalopayService.createPaymentOrder({
      orderId: ordCb.id,
      transactionType: TransactionType.PREPAY_SHIPPING,
      user: custPayload,
    });
    const cbPayloadObj = {
      app_id: zalopayConfig.appId,
      app_trans_id: qrCb.merchantTransCode,
      app_time: Date.now(),
      app_user: 'test_user',
      amount: Math.round(qrCb.amount || 0),
      embed_data: '{}',
      item: '[]',
      zp_trans_id: Number(`9901${Date.now().toString().slice(-6)}`),
      server_time: Date.now(),
      channel: 38,
      merchant_user_id: 'm_u',
      user_fee_amount: 0,
      discount_amount: 0,
    };
    const cbDataStr = JSON.stringify(cbPayloadObj);
    const cbRes1 = await zalopayService.handleCallback({ data: cbDataStr, mac: signCallbackData(cbDataStr) });
    assert(cbRes1.return_code === 1, 'Callback lần 1 phải return_code=1');
    const cbRes2 = await zalopayService.handleCallback({ data: cbDataStr, mac: signCallbackData(cbDataStr) });
    assert(cbRes2.return_code === 2, 'Callback lần 2 phải idempotent return_code=2');

    const freshCbOrder = await prisma.order.findUniqueOrThrow({
      where: { id: ordCb.id },
      include: { payment: true, statusHistory: { orderBy: { createdAt: 'asc' } }, package: true },
    });
    assert(freshCbOrder.status === OrderStatus.PICK_FAILED, 'Callback KHÔNG được tự đổi status khỏi PICK_FAILED');
    assert(freshCbOrder.payment?.shippingPaymentStatus === PaymentStatus.PAID, 'shippingPaymentStatus phải = PAID');

    const cbPaidHistRows = freshCbOrder.statusHistory.filter(
      (h) => h.status === OrderStatus.PICK_FAILED && h.reason?.includes(qrCb.merchantTransCode)
    );
    assert(cbPaidHistRows.length === 1, `Callback 2 lần chỉ được tạo đúng 1 dòng lịch sử thanh toán (thực tế: ${cbPaidHistRows.length})`);
    assert(cbPaidHistRows[0].changedByUserId === custUser.id, 'changedByUserId phải ghi rõ người thực hiện thanh toán');

    // Checklist & getOrderDeliveredAt regression checks
    const checklist = await buildOrderRouteChecklist(freshCbOrder);
    const pickFailedStep = checklist.find((s) => s.key === 'PICK_FAILED');
    assert(
      Boolean(pickFailedStep?.subtitle?.includes(qrCb.merchantTransCode)),
      'Checklist step PICK_FAILED hiển thị được mốc thanh toán mới nhất'
    );
    assert((await getOrderDeliveredAt(ordCb.id)) === null, 'getOrderDeliveredAt không bị ảnh hưởng bởi dòng PICK_FAILED');

    // 3. /query & Cron on PICK_FAILED
    const ordQuery = await createOrderWithStatus(OrderStatus.PICK_FAILED, facA.id, facB.id);
    const qrQ = await zalopayService.createPaymentOrder({
      orderId: ordQuery.id,
      transactionType: TransactionType.PREPAY_SHIPPING,
      user: custPayload,
    });
    queryStubMap.set(qrQ.merchantTransCode, () => ({
      return_code: 1,
      return_message: 'Success from query',
      zp_trans_id: `zp_q_${Date.now()}`,
      amount: Math.round(qrQ.amount || 0),
      server_time: Date.now(),
    }));
    const qRes = await zalopayService.queryOrderStatus(qrQ.merchantTransCode, custPayload);
    assert(qRes.returnCode === 1, '/query phải đồng bộ thành công');

    const freshQ = await prisma.order.findUniqueOrThrow({
      where: { id: ordQuery.id },
      include: { payment: true, statusHistory: true },
    });
    assert(freshQ.status === OrderStatus.PICK_FAILED, '/query giữ nguyên status PICK_FAILED');
    assert(freshQ.payment?.shippingPaymentStatus === PaymentStatus.PAID, '/query cập nhật PAID');
    assert(
      freshQ.statusHistory.filter((h) => h.status === OrderStatus.PICK_FAILED && h.reason?.includes(qrQ.merchantTransCode)).length === 1,
      '/query phải ghi đúng 1 dòng lịch sử PICK_FAILED đã trả cước'
    );

    const ordCron = await createOrderWithStatus(OrderStatus.PICK_FAILED, facA.id, facB.id);
    const qrCron = await zalopayService.createPaymentOrder({
      orderId: ordCron.id,
      transactionType: TransactionType.PREPAY_SHIPPING,
      user: custPayload,
    });
    await prisma.paymentTransaction.update({
      where: { id: qrCron.paymentTransactionId },
      data: { expiresAt: new Date(Date.now() - 120 * 1000) },
    });
    queryStubMap.set(qrCron.merchantTransCode, () => ({
      return_code: 1,
      return_message: 'Success from cron',
      zp_trans_id: `zp_c_${Date.now()}`,
      amount: Math.round(qrCron.amount || 0),
      server_time: Date.now(),
    }));
    const sweep = await worker.runSweepOnce(20);
    assert(sweep.acquiredLock && sweep.succeeded >= 1, 'Cron phải quét thành công');

    const freshCron = await prisma.order.findUniqueOrThrow({
      where: { id: ordCron.id },
      include: { payment: true, statusHistory: true },
    });
    assert(freshCron.status === OrderStatus.PICK_FAILED, 'Cron giữ nguyên status PICK_FAILED');
    assert(
      freshCron.statusHistory.filter((h) => h.status === OrderStatus.PICK_FAILED && h.reason?.includes(qrCron.merchantTransCode)).length === 1,
      'Cron phải ghi đúng 1 dòng lịch sử PICK_FAILED đã trả cước'
    );

    // 4. Non-PICK_FAILED order (CREATED) paid via Callback -> must NOT add PICK_FAILED or payment OrderStatusHistory
    const ordCreated = await createOrderWithStatus(OrderStatus.CREATED, facA.id, facB.id);
    const histCountBefore = await prisma.orderStatusHistory.count({ where: { orderId: ordCreated.id } });
    const qrCreated = await zalopayService.createPaymentOrder({
      orderId: ordCreated.id,
      transactionType: TransactionType.PREPAY_SHIPPING,
      user: custPayload,
    });
    const cbCreatedStr = JSON.stringify({
      ...cbPayloadObj,
      app_trans_id: qrCreated.merchantTransCode,
      amount: Math.round(qrCreated.amount || 0),
      zp_trans_id: Number(`9902${Date.now().toString().slice(-6)}`),
    });
    await zalopayService.handleCallback({ data: cbCreatedStr, mac: signCallbackData(cbCreatedStr) });
    const histCountAfter = await prisma.orderStatusHistory.count({ where: { orderId: ordCreated.id } });
    assert(
      histCountAfter === histCountBefore,
      `Đơn CREATED thanh toán thành công KHÔNG được tạo thêm dòng OrderStatusHistory (before=${histCountBefore}, after=${histCountAfter})`
    );

    // 5. Filter GET /orders?status=PICK_FAILED&shippingPaymentStatus=PAID scoped to Kho A (and unseen at Kho B)
    const ordPickFailedUnpaid = await createOrderWithStatus(OrderStatus.PICK_FAILED, facA.id, facB.id);

    const staffAFiltered = await orderService.getOrders(staffA.id, ['STAFF'], {
      status: OrderStatus.PICK_FAILED,
      shippingPaymentStatus: PaymentStatus.PAID,
      filterScope: 'CURRENT',
    } as any);
    const foundIdsA = staffAFiltered.orders.map((o: any) => o.id);
    assert(foundIdsA.includes(ordCb.id) && foundIdsA.includes(ordQuery.id) && foundIdsA.includes(ordCron.id), 'Staff Kho A thấy đủ 3 đơn PICK_FAILED + PAID');
    assert(!foundIdsA.includes(ordPickFailedUnpaid.id), 'Bộ lọc shippingPaymentStatus=PAID KHÔNG được lẫn đơn PICK_FAILED còn UNPAID');
    assert(!foundIdsA.includes(ordCreated.id), 'Bộ lọc status=PICK_FAILED KHÔNG được lẫn đơn CREATED đã PAID');

    const staffBFiltered = await orderService.getOrders(staffB.id, ['STAFF'], {
      status: OrderStatus.PICK_FAILED,
      shippingPaymentStatus: PaymentStatus.PAID,
    });
    assert(staffBFiltered.orders.length === 0, 'Staff Kho B (destinationFacilityId) KHÔNG được thấy đơn PICK_FAILED + PAID của Kho A');

    console.log('✅ COMMIT (b) PICK_FAILED PAID VISIBILITY & HISTORY SUITE PASSED: 5/5!');
  } finally {
    (axios as any).post = origAxiosPost;
    (zalopayService as any).requestGatewayQuery = origRequestGatewayQuery;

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
        await prisma.orderPayment.deleteMany({ where: { id: { in: opIds } } });
      }
      await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: createdIds.orderIds } } });
      await prisma.package.deleteMany({ where: { orderId: { in: createdIds.orderIds } } });
      await prisma.order.deleteMany({ where: { id: { in: createdIds.orderIds } } });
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
  }
}

runTests().catch((err) => {
  console.error('❌ PICK_FAILED PAID VISIBILITY TEST FAILED:', err);
  process.exit(1);
});
