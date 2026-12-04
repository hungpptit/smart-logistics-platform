import dotenv from 'dotenv';
import {
  BankAccountVerificationStatus,
  CodCollectionStatus,
  CodShopSettlementStatus,
  CustomerType,
  FeePayer,
  GatewayProvider,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  PickupType,
  Prisma,
  RefundReason,
  RefundStatus,
  RemittanceStatus,
  ShippingPaymentTiming,
  ShopSettlementStatus,
  TransactionStatus,
  TransactionType,
} from '@prisma/client';
import { prisma } from '../src/config/prisma';
import { shopSettlementService } from '../src/services/payment/shop-settlement.service';
import { zalopayService } from '../src/services/zalopay.service';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '../src/middlewares/error.middleware';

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
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
}

async function expectThrows(
  fn: () => Promise<any>,
  ErrorClass: new (...args: any[]) => Error,
  label: string
): Promise<void> {
  try {
    await fn();
    throw new Error(`Kỳ vọng ném ${ErrorClass.name} cho [${label}] nhưng lại thành công`);
  } catch (err: any) {
    if (!(err instanceof ErrorClass)) {
      throw new Error(
        `[${label}] Kỳ vọng ${ErrorClass.name}, nhận được ${err?.constructor?.name || err?.name}: ${err?.message}`
      );
    }
  }
}

async function main() {
  const { host, dbName } = assertSafeTestDatabaseUrl();
  console.log(`🧪 [Phase C Shop Settlement Real DB Suite] host=${host}, db=${dbName}`);

  const runTag = `PHC_${Date.now().toString().slice(-6)}`;

  const createdIds = {
    facilityIds: [] as string[],
    addressIds: [] as string[],
    userIds: [] as string[],
    staffIds: [] as string[],
    customerIds: [] as string[],
    bankAccountIds: [] as string[],
    remittanceIds: [] as string[],
    settlementIds: [] as string[],
    orderIds: [] as string[],
    orderPaymentIds: [] as string[],
    txIds: [] as string[],
    refundIds: [] as string[],
  };

  try {
    const [adminRole, shipperRole, custRole, serviceRow, facType] = await Promise.all([
      prisma.role.findFirstOrThrow({ where: { roleCode: 'ADMIN' } }),
      prisma.role.findFirstOrThrow({ where: { roleCode: 'SHIPPER' } }),
      prisma.role.findFirstOrThrow({ where: { roleCode: 'CUSTOMER' } }),
      prisma.service.findFirstOrThrow({ where: { serviceCode: 'STANDARD' } }),
      prisma.facilityType.findFirstOrThrow(),
    ]);

    const addr = await prisma.address.create({
      data: { addressLine1: `Addr ${runTag}`, latitude: 10.84, longitude: 106.78 },
    });
    createdIds.addressIds.push(addr.id);

    const facility = await prisma.facility.create({
      data: {
        facilityCode: `FAC-${runTag}`,
        facilityName: `Bưu cục Test ${runTag}`,
        facilityTypeId: facType.id,
        addressId: addr.id,
        operatingStatus: 'ACTIVE',
        openedAt: new Date(),
      },
    });
    createdIds.facilityIds.push(facility.id);

    const makeUser = async (suffix: string, roleId: string) => {
      const u = await prisma.user.create({
        data: {
          username: `u_${runTag}_${suffix}`.toLowerCase(),
          passwordHash: 'test-hash',
          status: 'ACTIVE',
          roleId,
        },
      });
      createdIds.userIds.push(u.id);
      return u;
    };

    const adminUser = await makeUser('adm', adminRole.id);
    const shipperUser = await makeUser('shp', shipperRole.id);
    const shipperStaff = await prisma.staff.create({
      data: {
        userId: shipperUser.id,
        employeeCode: `DRV-${runTag}`,
        fullName: 'Tài xế Test',
        phone: '0900001122',
        assignedFacilityId: facility.id,
        position: 'DRIVER',
      },
    });
    createdIds.staffIds.push(shipperStaff.id);

    const custUserA = await makeUser('shopA', custRole.id);
    const shopA = await prisma.customer.create({
      data: {
        userId: custUserA.id,
        customerCode: `CUS-${runTag}-A`,
        customerType: CustomerType.INDIVIDUAL,
        fullName: 'Nguyễn Văn Bảo',
      },
    });
    createdIds.customerIds.push(shopA.id);

    const custUserB = await makeUser('shopB', custRole.id);
    const shopB = await prisma.customer.create({
      data: {
        userId: custUserB.id,
        customerCode: `CUS-${runTag}-B`,
        customerType: CustomerType.BUSINESS,
        fullName: 'Trần Thị Mai',
        companyName: 'Công Ty TNHH Hoa Mai',
      },
    });
    createdIds.customerIds.push(shopB.id);

    const remittanceConfirmed = await prisma.codRemittance.create({
      data: {
        code: `NT-${runTag}-OK`,
        shipperId: shipperStaff.id,
        facilityId: facility.id,
        expectedAmount: 350000,
        actualAmount: 340000, // Quầy lệch thiếu 10k -> vẫn phải trả Shop đủ 350k
        difference: -10000,
        status: RemittanceStatus.CONFIRMED,
        confirmedAt: new Date(),
      },
    });
    createdIds.remittanceIds.push(remittanceConfirmed.id);

    const createDeliveredCodOrder = async (opts: {
      suffix: string;
      customerId: string;
      codAmount: number;
      feePayer: FeePayer;
      shippingPaymentStatus: PaymentStatus;
      shippingFee: number;
      insuranceFee?: number;
      deliveredAt: Date;
      mode: 'CASH_REMITTED' | 'ZALOPAY_ONLINE' | 'NEED_REFUND' | 'REFUNDED_ZALOPAY_COD';
    }) => {
      const order = await prisma.order.create({
        data: {
          orderCode: `ORD-${runTag}-${opts.suffix}`,
          customerId: opts.customerId,
          serviceId: serviceRow.id,
          originFacilityId: facility.id,
          destinationFacilityId: facility.id,
          pickupAddressId: addr.id,
          deliveryAddressId: addr.id,
          pickupAddressText: 'Điểm gửi',
          pickupLatitude: 10.84,
          pickupLongitude: 106.78,
          deliveryLatitude: 10.77,
          deliveryLongitude: 106.7,
          receiverName: `Người nhận ${opts.suffix}`,
          receiverPhone: '0901234567',
          deliveryAddressText: 'Điểm nhận',
          pickupType: PickupType.PICKUP,
          estimatedCodAmount: opts.codAmount,
          estimatedShippingFee: opts.shippingFee,
          estimatedInsuranceFee: opts.insuranceFee || 0,
          status: OrderStatus.DELIVERED,
          statusHistory: {
            create: {
              status: OrderStatus.DELIVERED,
              reason: 'Giao thành công',
              createdAt: opts.deliveredAt,
            },
          },
        },
      });
      createdIds.orderIds.push(order.id);

      const isCashRemitted = opts.mode === 'CASH_REMITTED' || opts.mode === 'NEED_REFUND';
      const op = await prisma.orderPayment.create({
        data: {
          orderId: order.id,
          feePayer: opts.feePayer,
          shippingPaymentTiming:
            opts.feePayer === FeePayer.RECEIVER
              ? ShippingPaymentTiming.ON_DELIVERY
              : opts.shippingPaymentStatus === PaymentStatus.PAID
              ? ShippingPaymentTiming.PREPAID
              : ShippingPaymentTiming.ON_PICKUP,
          paymentMethod: isCashRemitted ? PaymentMethod.CASH : PaymentMethod.ZALOPAY,
          paymentStatus: PaymentStatus.PAID,
          shippingPaymentStatus: opts.shippingPaymentStatus,
          finalShippingFee: opts.shippingFee,
          finalInsuranceFee: opts.insuranceFee || 0,
          finalCodAmount: opts.codAmount,
          actualCodCollected: opts.codAmount,
          codCollectionStatus: CodCollectionStatus.REMITTED,
          remittanceId: isCashRemitted ? remittanceConfirmed.id : null,
        },
      });
      createdIds.orderPaymentIds.push(op.id);

      let txRow: any = null;
      if (opts.mode === 'ZALOPAY_ONLINE' || opts.mode === 'NEED_REFUND' || opts.mode === 'REFUNDED_ZALOPAY_COD') {
        txRow = await prisma.paymentTransaction.create({
          data: {
            orderPaymentId: op.id,
            gatewayProvider: GatewayProvider.ZALOPAY,
            merchantTransCode: `ZP_${runTag}_${opts.suffix}`,
            gatewayTransCode: `ZPT_${runTag}_${opts.suffix}`,
            amount: opts.codAmount,
            codAmount: opts.codAmount,
            currency: 'VND',
            transactionType: TransactionType.COD_COLLECTION,
            transactionStatus: TransactionStatus.SUCCESS,
            paidAt: opts.deliveredAt,
            failureCode: opts.mode === 'NEED_REFUND' ? 'NEED_REFUND' : null,
          },
        });
        createdIds.txIds.push(txRow.id);

        if (opts.mode === 'REFUNDED_ZALOPAY_COD') {
          const rf = await prisma.refundTransaction.create({
            data: {
              paymentTransactionId: txRow.id,
              merchantRefundCode: `RF_${runTag}_${opts.suffix}`,
              amount: opts.codAmount,
              reasonCode: RefundReason.CUSTOMER_CANCEL,
              refundStatus: RefundStatus.SUCCESS,
              refundedAt: new Date(),
            },
          });
          createdIds.refundIds.push(rf.id);
        }
      }

      return { order, op, txRow };
    };

    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000);

    // Shop A (INDIVIDUAL):
    // A1: PREPAID (PAID), COD 200k (CASH_REMITTED, quầy thiếu 10k nhưng trả Shop đủ 200k, trừ 0đ cước)
    const ordA1 = await createDeliveredCodOrder({
      suffix: 'A1',
      customerId: shopA.id,
      codAmount: 200000,
      feePayer: FeePayer.SENDER,
      shippingPaymentStatus: PaymentStatus.PAID,
      shippingFee: 30000,
      deliveredAt: twoDaysAgo,
      mode: 'CASH_REMITTED',
    });
    // A2: SENDER + UNPAID, COD 150k, shipping 25k (ZALOPAY_ONLINE) -> trừ 25k còn 125k
    const ordA2 = await createDeliveredCodOrder({
      suffix: 'A2',
      customerId: shopA.id,
      codAmount: 150000,
      feePayer: FeePayer.SENDER,
      shippingPaymentStatus: PaymentStatus.UNPAID,
      shippingFee: 25000,
      deliveredAt: twoDaysAgo,
      mode: 'ZALOPAY_ONLINE',
    });
    // A_BAD1: Dính NEED_REFUND -> BẮT BUỘC loại khỏi READY_TO_SETTLE
    await createDeliveredCodOrder({
      suffix: 'ABAD1',
      customerId: shopA.id,
      codAmount: 100000,
      feePayer: FeePayer.RECEIVER,
      shippingPaymentStatus: PaymentStatus.PAID,
      shippingFee: 20000,
      deliveredAt: twoDaysAgo,
      mode: 'NEED_REFUND',
    });
    // A_BAD2: COD ZaloPay đã bị Refund SUCCESS -> BẮT BUỘC loại (tránh trả double)
    await createDeliveredCodOrder({
      suffix: 'ABAD2',
      customerId: shopA.id,
      codAmount: 120000,
      feePayer: FeePayer.RECEIVER,
      shippingPaymentStatus: PaymentStatus.PAID,
      shippingFee: 20000,
      deliveredAt: twoDaysAgo,
      mode: 'REFUNDED_ZALOPAY_COD',
    });

    // Shop B (BUSINESS):
    // B1: COD 20k, SENDER UNPAID cước 30k -> net âm -10k -> trả 0đ, carryForwardOut = 10k!
    const ordB1 = await createDeliveredCodOrder({
      suffix: 'B1',
      customerId: shopB.id,
      codAmount: 20000,
      feePayer: FeePayer.SENDER,
      shippingPaymentStatus: PaymentStatus.UNPAID,
      shippingFee: 30000,
      deliveredAt: twoDaysAgo,
      mode: 'ZALOPAY_ONLINE',
    });
    // B2: giao mới 5 phút trước -> khi holdingDays=1 phải bị giữ lại, holdingDays=0 được lấy
    const ordB2 = await createDeliveredCodOrder({
      suffix: 'B2',
      customerId: shopB.id,
      codAmount: 80000,
      feePayer: FeePayer.RECEIVER,
      shippingPaymentStatus: PaymentStatus.PAID,
      shippingFee: 20000,
      deliveredAt: fiveMinutesAgo,
      mode: 'ZALOPAY_ONLINE',
    });

    // CASE 1: Ready-to-settle cho cả INDIVIDUAL & BUSINESS + holdingDays filter
    const readyDays1 = await shopSettlementService.getReadyToSettleByShops({ holdingDays: 1 });
    const readyA = readyDays1.shops.find((s) => s.customer.id === shopA.id);
    const readyB_1day = readyDays1.shops.find((s) => s.customer.id === shopB.id);
    assert(readyA && readyA.ordersCount === 2, 'Shop A (INDIVIDUAL) chỉ có đúng 2 đơn hợp lệ (loại NEED_REFUND & REFUNDED)');
    assert(
      Number(readyA.grossCodAmount) === 350000 &&
        Number(readyA.deductedShippingAmount) === 25000 &&
        Number(readyA.netPayoutAmount) === 325000,
      'Shop A net phải bằng 200k + (150k - 25k) = 325.000đ (không trừ trùng PREPAID, không giảm theo thiếu quầy 10k)'
    );
    assert(readyB_1day && readyB_1day.ordersCount === 1, 'Với holdingDays=1, Shop B chưa lấy đơn B2 mới giao 5 phút');

    const readyDays0 = await shopSettlementService.getReadyToSettleByShops({ holdingDays: 0 });
    const readyB_0day = readyDays0.shops.find((s) => s.customer.id === shopB.id);
    assert(readyB_0day && readyB_0day.ordersCount === 2, 'Với holdingDays=0, Shop B (BUSINESS) có đủ 2 đơn B1+B2');
    console.log('✅ [CASE 1] READY_TO_SETTLE cho cả INDIVIDUAL & BUSINESS + lọc NEED_REFUND/Refunded/holdingDays đạt 100%!');

    // CASE 2: Bank account mismatch + Cross-shop isolation + Snapshot + Double-payout block + ZaloPay refund block
    const bankMatchA = await shopSettlementService.upsertMyBankAccount(custUserA.id, {
      bankCode: 'VCB',
      bankName: 'Vietcombank',
      accountNumber: '0123456789',
      accountHolder: 'NGUYEN VAN BAO',
      isDefault: true,
    });
    createdIds.bankAccountIds.push(bankMatchA.id);
    assert(bankMatchA.verificationStatus === BankAccountVerificationStatus.VERIFIED, 'Trùng tên chủ Shop -> tự động VERIFIED');

    const bankMismatchA = await shopSettlementService.upsertMyBankAccount(custUserA.id, {
      bankCode: 'TCB',
      bankName: 'Techcombank',
      accountNumber: '9988776655',
      accountHolder: 'Tran Nguoi Khac',
      isDefault: false,
    });
    createdIds.bankAccountIds.push(bankMismatchA.id);
    assert(bankMismatchA.verificationStatus === BankAccountVerificationStatus.PENDING_REVIEW, 'Lệch tên -> PENDING_REVIEW');

    // Chặn chốt với TK chưa duyệt
    await expectThrows(
      () =>
        shopSettlementService.createSettlement(adminUser.id, {
          customerId: shopA.id,
          bankAccountId: bankMismatchA.id,
          orderPaymentIds: [ordA1.op.id, ordA2.op.id],
        }),
      BadRequestException,
      'Chặn tạo đợt bằng TK chưa VERIFIED'
    );

    // Chặn lẫn đơn của Shop B vào đợt của Shop A
    await expectThrows(
      () =>
        shopSettlementService.createSettlement(adminUser.id, {
          customerId: shopA.id,
          bankAccountId: bankMatchA.id,
          orderPaymentIds: [ordA1.op.id, ordB1.op.id],
        }),
      BadRequestException,
      'Chặn lẫn đơn của Shop B vào đợt Shop A'
    );

    // Chốt đợt hợp lệ cho Shop A
    const settleA = await shopSettlementService.createSettlement(adminUser.id, {
      customerId: shopA.id,
      bankAccountId: bankMatchA.id,
      orderPaymentIds: [ordA1.op.id, ordA2.op.id],
      note: 'Đợt trả Shop A',
    });
    createdIds.settlementIds.push(settleA.id);
    assert(Number(settleA.netPayoutAmount) === 325000, 'Đợt Shop A phải là 325.000đ');

    // Chặn tạo 2 đợt PENDING song song cho Shop A (và partial index chống double payout)
    await expectThrows(
      () =>
        shopSettlementService.createSettlement(adminUser.id, {
          customerId: shopA.id,
          bankAccountId: bankMatchA.id,
          orderPaymentIds: [ordA1.op.id],
        }),
      ConflictException,
      'Chặn tạo đợt thứ 2 khi đang có đợt PENDING cho Shop A'
    );

    // Trong lúc settleA đang PENDING, không cho phép sửa/xóa TK ngân hàng đang gắn
    await expectThrows(
      () =>
        shopSettlementService.upsertMyBankAccount(custUserA.id, {
          id: bankMatchA.id,
          bankCode: 'VCB',
          bankName: 'Vietcombank',
          accountNumber: '000011112222',
          accountHolder: 'NGUYEN VAN BAO',
          isDefault: true,
        }),
      BadRequestException,
      'Chặn sửa TK ngân hàng khi đang gắn với đợt PENDING'
    );

    // Xác nhận đã chuyển khoản -> SETTLED_TO_SHOP + Audit + Chặn refundPayment COD_COLLECTION
    await shopSettlementService.confirmSettlementPaid(adminUser.id, settleA.id, {
      bankTransferRef: `UNC_${runTag}_01`,
    });

    // Sau khi đợt đã PAID, Shop A đổi thông tin TK cũ sau khi Admin duyệt bankMismatchA -> Snapshot trên settleA vẫn giữ VCB cũ
    await shopSettlementService.verifyBankAccount(adminUser.id, bankMismatchA.id, {
      status: BankAccountVerificationStatus.VERIFIED,
    });
    await shopSettlementService.upsertMyBankAccount(custUserA.id, {
      id: bankMatchA.id,
      bankCode: 'VCB',
      bankName: 'Vietcombank',
      accountNumber: '000011112222',
      accountHolder: 'NGUYEN VAN BAO',
      isDefault: true,
    });
    const detailA = await shopSettlementService.getSettlementById(
      { id: adminUser.id, username: adminUser.username, email: '', roles: ['ADMIN'], permissions: [] },
      settleA.id
    );
    assert(detailA.accountNumberSnapshot === '0123456789', 'Snapshot TK ngân hàng phải giữ nguyên số TK cũ 0123456789');
    const opA2After = await prisma.orderPayment.findUniqueOrThrow({
      where: { id: ordA2.op.id },
      include: { audits: true },
    });
    assert(opA2After.shopSettlementStatus === CodShopSettlementStatus.SETTLED_TO_SHOP, 'A2 phải sang SETTLED_TO_SHOP');
    assert(
      opA2After.audits.some((a) => a.field === 'shopSettlement' && a.newValue === 'SETTLED_TO_SHOP'),
      'Phải ghi OrderPaymentAudit cho SETTLED_TO_SHOP'
    );

    await expectThrows(
      () =>
        zalopayService.refundPayment({
          paymentTransactionId: ordA2.txRow.id,
          amount: 150000,
          reasonCode: RefundReason.CUSTOMER_CANCEL,
          reason: 'Thử hoàn sau khi đã trả Shop',
          requestedByUserId: adminUser.id,
        }),
      BadRequestException,
      'Chặn hoàn tiền COD_COLLECTION sau khi đã SETTLED_TO_SHOP'
    );

    // Kiểm tra DB partial unique index trực tiếp chặn chèn trùng active item cho ordA1
    let dbUniqueBlocked = false;
    try {
      await prisma.shopSettlementItem.create({
        data: {
          settlementId: settleA.id,
          orderPaymentId: ordA1.op.id,
          grossCodAmount: 200000,
          deductedShippingAmount: 0,
          netAmount: 200000,
          isActive: true,
        },
      });
    } catch (e: any) {
      if (e?.code === 'P2002') dbUniqueBlocked = true;
    }
    assert(dbUniqueBlocked, 'Partial unique index uq_active_shop_settlement_item_payment phải chặn double item ở tầng DB');

    console.log('✅ [CASE 2] Duyệt TK, chống lẫn Shop, snapshot TK, chống double-payout & chặn refund COD sau settle PASS!');

    // CASE 3: Cancel settlement -> isActive=false -> tạo lại + Carry-Forward âm + ABAC Customer
    const bankMatchB = await shopSettlementService.upsertMyBankAccount(custUserB.id, {
      bankCode: 'ACB',
      bankName: 'ACB Bank',
      accountNumber: '5566778899',
      accountHolder: 'CONG TY TNHH HOA MAI',
      isDefault: true,
    });
    createdIds.bankAccountIds.push(bankMatchB.id);
    assert(bankMatchB.verificationStatus === BankAccountVerificationStatus.VERIFIED, 'Khớp companyName -> tự động VERIFIED');

    // Chốt đợt cho B1 (net = -10k -> 0đ, carryForwardOut = 10k)
    const settleB1 = await shopSettlementService.createSettlement(adminUser.id, {
      customerId: shopB.id,
      bankAccountId: bankMatchB.id,
      orderPaymentIds: [ordB1.op.id],
      holdingDays: 0,
    });
    createdIds.settlementIds.push(settleB1.id);
    assert(
      Number(settleB1.netPayoutAmount) === 0 && Number(settleB1.carryForwardOutAmount) === 10000,
      'B1 âm 10k -> netPayout=0, carryForwardOut=10000'
    );

    // Hủy đợt B1 -> B1 về UNSETTLED -> chốt lại B1 vẫn hoạt động nhờ isActive=false
    await shopSettlementService.cancelSettlement(adminUser.id, settleB1.id, {
      reason: 'Test hủy đợt để chốt lại',
    });
    const opB1AfterCancel = await prisma.orderPayment.findUniqueOrThrow({ where: { id: ordB1.op.id } });
    assert(
      opB1AfterCancel.shopSettlementStatus === CodShopSettlementStatus.UNSETTLED &&
        opB1AfterCancel.shopSettlementId === null,
      'Hủy đợt phải trả đơn về UNSETTLED'
    );

    const settleB1Retry = await shopSettlementService.createSettlement(adminUser.id, {
      customerId: shopB.id,
      bankAccountId: bankMatchB.id,
      orderPaymentIds: [ordB1.op.id],
      holdingDays: 0,
    });
    createdIds.settlementIds.push(settleB1Retry.id);
    await shopSettlementService.confirmSettlementPaid(adminUser.id, settleB1Retry.id, {
      bankTransferRef: `ZERO_${runTag}`,
    });

    // Đợt B2 sau đó phải tự bù trừ nợ 10k từ đợt B1 (80k - 10k = 70k)
    const settleB2 = await shopSettlementService.createSettlement(adminUser.id, {
      customerId: shopB.id,
      bankAccountId: bankMatchB.id,
      orderPaymentIds: [ordB2.op.id],
      holdingDays: 0,
    });
    createdIds.settlementIds.push(settleB2.id);
    assert(
      Number(settleB2.carryForwardInAmount) === 10000 &&
        Number(settleB2.netPayoutAmount) === 70000 &&
        Number(settleB2.carryForwardOutAmount) === 0,
      'Đợt B2 phải trừ 10.000đ nợ kỳ trước (80k - 10k = 70k)'
    );

    // ABAC: Customer A không được xem đợt của Customer B
    await expectThrows(
      () =>
        shopSettlementService.getSettlementById(
          { id: custUserA.id, username: custUserA.username, email: '', roles: ['CUSTOMER'], permissions: [] },
          settleB2.id
        ),
      ForbiddenException,
      'Customer A bị chặn 403 khi xem đợt của Customer B'
    );

    console.log('✅ [CASE 3] Cancel + Re-settle, Carry-Forward âm, và ABAC 403 giữa các Shop PASS!');
    console.log('\n🎉 PHASE C SHOP SETTLEMENT REAL DB SUITE PASSED: 3/3 CASE 100%!');
  } finally {
    await prisma.$transaction(async (tx) => {
      if (createdIds.refundIds.length > 0) {
        await tx.refundTransaction.deleteMany({ where: { id: { in: createdIds.refundIds } } });
      }
      if (createdIds.txIds.length > 0) {
        await tx.paymentTransaction.deleteMany({ where: { id: { in: createdIds.txIds } } });
      }
      if (createdIds.orderPaymentIds.length > 0) {
        await tx.orderPaymentAudit.deleteMany({
          where: { orderPaymentId: { in: createdIds.orderPaymentIds } },
        });
        await tx.shopSettlementItem.deleteMany({
          where: { orderPaymentId: { in: createdIds.orderPaymentIds } },
        });
        await tx.orderPayment.deleteMany({ where: { id: { in: createdIds.orderPaymentIds } } });
      }
      if (createdIds.settlementIds.length > 0) {
        await tx.shopSettlement.deleteMany({ where: { id: { in: createdIds.settlementIds } } });
      }
      if (createdIds.remittanceIds.length > 0) {
        await tx.codRemittance.deleteMany({ where: { id: { in: createdIds.remittanceIds } } });
      }
      if (createdIds.bankAccountIds.length > 0) {
        await tx.customerBankAccount.deleteMany({ where: { id: { in: createdIds.bankAccountIds } } });
      }
      if (createdIds.orderIds.length > 0) {
        await tx.orderStatusHistory.deleteMany({ where: { orderId: { in: createdIds.orderIds } } });
        await tx.order.deleteMany({ where: { id: { in: createdIds.orderIds } } });
      }
      if (createdIds.staffIds.length > 0) {
        await tx.staff.deleteMany({ where: { id: { in: createdIds.staffIds } } });
      }
      if (createdIds.customerIds.length > 0) {
        await tx.customer.deleteMany({ where: { id: { in: createdIds.customerIds } } });
      }
      if (createdIds.facilityIds.length > 0) {
        await tx.facility.deleteMany({ where: { id: { in: createdIds.facilityIds } } });
      }
      if (createdIds.addressIds.length > 0) {
        await tx.address.deleteMany({ where: { id: { in: createdIds.addressIds } } });
      }
      if (createdIds.userIds.length > 0) {
        await tx.user.deleteMany({ where: { id: { in: createdIds.userIds } } });
      }
    });
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('❌ Test Phase C Shop Settlement thất bại:', err);
  process.exit(1);
});
