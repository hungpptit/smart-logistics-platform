import dotenv from 'dotenv';
import {
  CodCollectionStatus,
  FeePayer,
  PaymentMethod,
  PickupType,
  ShippingPaymentTiming,
} from '@prisma/client';
import { prisma } from '../src/config/prisma';
import { OrderService } from '../src/services/order.service';
import { zalopayService } from '../src/services/zalopay.service';
import { BadRequestException } from '../src/middlewares/error.middleware';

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
  console.log(`🧪 [Phase A.1 Real DB Test] host=${host}, db=${dbName}`);

  const orderService = new OrderService();
  const runTag = `A1_${Date.now().toString().slice(-6)}`;

  const createdIds = {
    userIds: [] as string[],
    customerIds: [] as string[],
    orderIds: [] as string[],
    addressIds: [] as string[],
  };

  try {
    const [custRole, service, facility] = await Promise.all([
      prisma.role.findUniqueOrThrow({ where: { roleCode: 'CUSTOMER' } }),
      prisma.service.findFirstOrThrow({ where: { serviceCode: 'STANDARD' } }),
      prisma.facility.findFirstOrThrow({ include: { address: true } }),
    ]);

    const custUser = await prisma.user.create({
      data: {
        username: `test_${runTag}`,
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

    const baseDto = {
      customerId: customer.id,
      serviceCode: service.serviceCode,
      pickupAddressId: addrPickup.id,
      deliveryAddressId: addrDelivery.id,
      senderContact: { fullName: 'Sender', phone: '0900000001' },
      receiverContact: { fullName: 'Receiver', phone: '0900000002' },
      pickupType: PickupType.PICKUP,
      packages: [{ weight: 1, length: 10, width: 10, height: 10, description: `Pkg ${runTag}` }],
    };

    // 1. SENDER + PREPAID + COD > 0
    const ordSenderPrepaid = await orderService.createOrder(custUser.id, ['CUSTOMER'], {
      ...baseDto,
      feePayer: FeePayer.SENDER,
      shippingPaymentTiming: ShippingPaymentTiming.PREPAID,
      paymentMethod: PaymentMethod.E_WALLET,
      codAmount: 100000,
    });
    createdIds.orderIds.push(ordSenderPrepaid.id);
    if (
      ordSenderPrepaid.payment?.shippingPaymentTiming !== ShippingPaymentTiming.PREPAID ||
      ordSenderPrepaid.payment?.codCollectionStatus !== CodCollectionStatus.PENDING_COLLECTION ||
      ordSenderPrepaid.payment?.shippingCollectionStatus !== CodCollectionStatus.NOT_APPLICABLE ||
      ordSenderPrepaid.canPrepayShipping !== true
    ) {
      throw new Error(`SENDER+PREPAID+COD sai: ${JSON.stringify(ordSenderPrepaid.payment)}`);
    }

    // 2. SENDER + ON_PICKUP + COD = 0 -> canPrepayShipping = false & bị chặn ở createPaymentOrder
    const ordSenderOnPickup = await orderService.createOrder(custUser.id, ['CUSTOMER'], {
      ...baseDto,
      feePayer: FeePayer.SENDER,
      shippingPaymentTiming: ShippingPaymentTiming.ON_PICKUP,
      paymentMethod: PaymentMethod.CASH,
      codAmount: 0,
    });
    createdIds.orderIds.push(ordSenderOnPickup.id);
    if (
      ordSenderOnPickup.payment?.shippingPaymentTiming !== ShippingPaymentTiming.ON_PICKUP ||
      ordSenderOnPickup.payment?.codCollectionStatus !== CodCollectionStatus.NOT_APPLICABLE ||
      ordSenderOnPickup.payment?.shippingCollectionStatus !== CodCollectionStatus.PENDING_COLLECTION ||
      ordSenderOnPickup.canPrepayShipping !== false
    ) {
      throw new Error(`SENDER+ON_PICKUP sai: ${JSON.stringify(ordSenderOnPickup.payment)}`);
    }

    let blockedOnPickup = false;
    try {
      await zalopayService.createPaymentOrder({
        orderId: ordSenderOnPickup.id,
        transactionType: 'PREPAY_SHIPPING' as any,
        user: { id: custUser.id, username: custUser.username, email: '', roles: ['CUSTOMER'], permissions: [] },
      });
    } catch (err) {
      if (err instanceof BadRequestException) blockedOnPickup = true;
    }
    if (!blockedOnPickup) {
      throw new Error('Kỳ vọng zalopayService.createPaymentOrder(PREPAY_SHIPPING) chặn đơn SENDER + ON_PICKUP');
    }

    // 3. RECEIVER (bỏ trống timing -> tự resolve ON_DELIVERY) + COD > 0
    const ordReceiver = await orderService.createOrder(custUser.id, ['CUSTOMER'], {
      ...baseDto,
      feePayer: FeePayer.RECEIVER,
      paymentMethod: PaymentMethod.COD,
      codAmount: 50000,
    });
    createdIds.orderIds.push(ordReceiver.id);
    if (
      ordReceiver.payment?.shippingPaymentTiming !== ShippingPaymentTiming.ON_DELIVERY ||
      ordReceiver.payment?.codCollectionStatus !== CodCollectionStatus.PENDING_COLLECTION ||
      ordReceiver.payment?.shippingCollectionStatus !== CodCollectionStatus.PENDING_COLLECTION ||
      ordReceiver.canPrepayShipping !== false
    ) {
      throw new Error(`RECEIVER+ON_DELIVERY sai: ${JSON.stringify(ordReceiver.payment)}`);
    }

    // 4. Tổ hợp sai bị chặn ở Service trước khi ghi DB
    const invalidCombos: Array<{ feePayer: FeePayer; shippingPaymentTiming: ShippingPaymentTiming }> = [
      { feePayer: FeePayer.SENDER, shippingPaymentTiming: ShippingPaymentTiming.ON_DELIVERY },
      { feePayer: FeePayer.RECEIVER, shippingPaymentTiming: ShippingPaymentTiming.PREPAID },
      { feePayer: FeePayer.RECEIVER, shippingPaymentTiming: ShippingPaymentTiming.ON_PICKUP },
    ];
    for (const bad of invalidCombos) {
      let threw = false;
      try {
        await orderService.createOrder(custUser.id, ['CUSTOMER'], {
          ...baseDto,
          feePayer: bad.feePayer,
          shippingPaymentTiming: bad.shippingPaymentTiming,
          paymentMethod: PaymentMethod.COD,
          codAmount: 0,
        });
      } catch (err) {
        if (err instanceof BadRequestException) threw = true;
      }
      if (!threw) {
        throw new Error(`createOrder không chặn tổ hợp sai (${bad.feePayer}, ${bad.shippingPaymentTiming})`);
      }
    }

    // 5. Kiểm tra DB CHECK constraint `chk_order_payments_payer_timing` chặn ghi trực tiếp vào PostgreSQL
    let dbCheckBlocked = false;
    try {
      await prisma.$executeRawUnsafe(
        `UPDATE "order_payments" SET "shipping_payment_timing" = 'ON_DELIVERY' WHERE "id" = $1::uuid`,
        ordSenderPrepaid.payment!.id
      );
    } catch (err: any) {
      if (String(err?.message || '').includes('chk_order_payments_payer_timing')) {
        dbCheckBlocked = true;
      }
    }
    if (!dbCheckBlocked) {
      throw new Error('DB CHECK constraint chk_order_payments_payer_timing không chặn bản ghi sai!');
    }

    console.log('✅ [Phase A.1 Real DB Test] ĐẠT 100%:');
    console.log('   - createOrder gán chuẩn shippingPaymentTiming + codCollectionStatus=PENDING_COLLECTION + shippingCollectionStatus');
    console.log('   - Chặn SENDER+ON_PICKUP ở cả canPrepayShipping lẫn zalopayService.createPaymentOrder');
    console.log('   - Chặn 3 tổ hợp sai ở Service và khẳng định DB CHECK constraint chk_order_payments_payer_timing hoạt động thật.');
  } finally {
    if (createdIds.orderIds.length > 0) {
      await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: createdIds.orderIds } } });
      await prisma.package.deleteMany({ where: { orderId: { in: createdIds.orderIds } } });
      await prisma.orderPayment.deleteMany({ where: { orderId: { in: createdIds.orderIds } } });
      await prisma.order.deleteMany({ where: { id: { in: createdIds.orderIds } } });
    }
    if (createdIds.customerIds.length > 0) {
      await prisma.customerAddress.deleteMany({ where: { customerId: { in: createdIds.customerIds } } });
      await prisma.customer.deleteMany({ where: { id: { in: createdIds.customerIds } } });
    }
    if (createdIds.addressIds.length > 0) {
      await prisma.address.deleteMany({ where: { id: { in: createdIds.addressIds } } });
    }
    if (createdIds.userIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: createdIds.userIds } } });
    }
    console.log('🧹 [Phase A.1 Real DB Test] Đã dọn sạch dữ liệu tạm.');
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('❌ [Phase A.1 Real DB Test] THẤT BẠI:', err);
  process.exitCode = 1;
});
