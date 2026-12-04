import crypto from 'crypto';
import axios from 'axios';
import {
  CodCollectionStatus,
  FeePayer,
  GatewayProvider,
  OrderStatus,
  PaymentStatus,
  Prisma,
  RemittanceStatus,
  ShippingPaymentTiming,
  TransactionStatus,
  TransactionType,
} from '@prisma/client';
import { prisma } from '../src/config/prisma';
import { zalopayConfig } from '../src/config/zalopay.config';
import { zalopayService } from '../src/services/zalopay.service';
import { codService } from '../src/services/cod.service';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '../src/middlewares/error.middleware';
import {
  canPrepayShipping,
  DRIVER_AT_PICKUP_PREPAY_ALLOWED_STATUSES,
  evaluatePrepayShippingEligibility,
  PREPAY_SHIPPING_ALLOWED_STATUSES,
  resolveAndValidateShippingPaymentTiming,
} from '../src/utils/payment-eligibility';

async function expectError(
  fn: () => Promise<any>,
  ErrorClass: new (...args: any[]) => Error,
  label: string
) {
  try {
    await fn();
    throw new Error(`[${label}] Kỳ vọng ném lỗi ${ErrorClass.name} nhưng lại thành công`);
  } catch (err: any) {
    if (!(err instanceof ErrorClass)) {
      throw new Error(
        `[${label}] Kỳ vọng ${ErrorClass.name}, nhận được ${err?.constructor?.name || err?.name}: ${err?.message}`
      );
    }
  }
}

export async function runMockedPaymentAndCodUnitScenarios(): Promise<number> {
  let passed = 0;

  // Backup các method gốc trên prisma và axios để khôi phục trong finally
  const origOrderFindFirst = prisma.order.findFirst;
  const origCustomerFindUnique = prisma.customer.findUnique;
  const origStaffFindUnique = prisma.staff.findUnique;
  const origRouteStopFindFirst = prisma.routeStop.findFirst;
  const origWarehouseScanFindFirst = prisma.warehouseScan.findFirst;
  const origPaymentTxFindFirst = prisma.paymentTransaction.findFirst;
  const origPaymentTxUpdate = prisma.paymentTransaction.update;
  const origPaymentTxUpdateMany = prisma.paymentTransaction.updateMany;
  const origCodRemittanceFindUnique = prisma.codRemittance.findUnique;
  const origTransaction = prisma.$transaction;
  const origAxiosPost = axios.post;

  // Dữ liệu giả lập trong bộ nhớ
  const state = {
    customers: {
      'user-cust-a': { id: 'cust-a', userId: 'user-cust-a' },
      'user-cust-b': { id: 'cust-b', userId: 'user-cust-b' },
    } as Record<string, { id: string; userId: string }>,
    staffs: {
      'user-staff-1': { id: 'staff-1', userId: 'user-staff-1', fullName: 'Staff 1', employeeCode: 'ST01', assignedFacilityId: 'fac-1' },
      'user-fake-admin': { id: 'staff-2', userId: 'user-fake-admin', fullName: 'Fake Admin', employeeCode: 'ST02', assignedFacilityId: 'fac-2' },
      'user-shipper-assigned': { id: 'shipper-1', userId: 'user-shipper-assigned', fullName: 'Shipper 1', employeeCode: 'SH01', assignedFacilityId: 'fac-1' },
      'user-shipper-other': { id: 'shipper-2', userId: 'user-shipper-other', fullName: 'Shipper 2', employeeCode: 'SH02', assignedFacilityId: 'fac-1' },
    } as Record<string, any>,
    orderB: {
      id: 'bbbbbbbb-0000-4000-a000-000000000002',
      orderCode: 'ORD-CUST-B-001',
      customerId: 'cust-b',
      status: OrderStatus.OUT_FOR_DELIVERY as OrderStatus,
      createdBy: 'user-cust-b',
      originFacilityId: 'fac-1',
      destinationFacilityId: 'fac-1',
      estimatedShippingFee: new Prisma.Decimal(30000),
      package: { currentFacilityId: 'fac-1' },
      routeStops: [] as any[],
      payment: {
        id: 'bbbbbbbb-0000-4000-a000-000000000099',
        orderId: 'bbbbbbbb-0000-4000-a000-000000000002',
        finalShippingFee: new Prisma.Decimal(25000),
        finalInsuranceFee: new Prisma.Decimal(5000),
        finalCodAmount: new Prisma.Decimal(200000),
        feePayer: FeePayer.SENDER,
        paymentStatus: PaymentStatus.UNPAID,
        shippingPaymentStatus: PaymentStatus.UNPAID,
        codCollectionStatus: CodCollectionStatus.PENDING_COLLECTION,
      },
    },
    txRows: [] as Array<any>,
    auditRows: [] as Array<any>,
    lockChain: Promise.resolve(),
  };

  try {
    (prisma.customer as any).findUnique = async ({ where }: any) => {
      return state.customers[where.userId] || null;
    };

    (prisma.staff as any).findUnique = async ({ where }: any) => {
      return state.staffs[where.userId] || null;
    };

    (prisma.routeStop as any).findFirst = async ({ where }: any) => {
      const driverId = where?.route?.driverVehicleAssignment?.driverId;
      if (driverId === 'shipper-1') return { id: 'rs-assigned' };
      if (where?.facilityId === 'fac-1') return { id: 'rs-fac-1' };
      return null;
    };

    (prisma.warehouseScan as any).findFirst = async () => null;

    (prisma.order as any).findFirst = async ({ where }: any) => {
      if (where?.id === state.orderB.id || where?.orderCode === state.orderB.orderCode) {
        return { ...state.orderB, payment: { ...state.orderB.payment } };
      }
      return null;
    };

    (prisma.paymentTransaction as any).findFirst = async ({ where }: any) => {
      if (where?.merchantTransCode === 'TX_UNKNOWN_001') {
        return {
          id: 'tx-unknown-id',
          orderPaymentId: null,
          merchantTransCode: 'TX_UNKNOWN_001',
          gatewayProvider: GatewayProvider.ZALOPAY,
          transactionType: TransactionType.PREPAY_SHIPPING,
          transactionStatus: TransactionStatus.SUCCESS,
          amount: new Prisma.Decimal(50000),
          failureCode: 'UNKNOWN_TRANSACTION',
          failureMessage: 'Unknown',
          orderPayment: null,
        };
      }
      const found = state.txRows.find((t) => t.merchantTransCode === where?.merchantTransCode);
      if (found) {
        return {
          ...found,
          orderPayment: {
            ...state.orderB.payment,
            order: { ...state.orderB },
          },
        };
      }
      return null;
    };

    (prisma.paymentTransaction as any).update = async ({ where, data }: any) => {
      const idx = state.txRows.findIndex((t) => t.id === where.id);
      if (idx >= 0) {
        state.txRows[idx] = { ...state.txRows[idx], ...data };
        return state.txRows[idx];
      }
      return { id: where.id, ...data };
    };

    // Mock axios.post không gọi ZaloPay thật
    (axios as any).post = async (url: string) => {
      if (url.includes('/v2/create')) {
        return {
          data: {
            return_code: 1,
            return_message: 'Mock Create Success',
            order_url: 'https://mock.zalopay/pay',
            zp_trans_token: 'mock_zp_token',
          },
        };
      }
      if (url.includes('/v2/query')) {
        return {
          data: {
            return_code: 3,
            return_message: 'Đang xử lý (Mock)',
            is_processing: true,
          },
        };
      }
      throw new Error(`Unexpected external call in unit test: ${url}`);
    };

    // Mock $transaction tuần tự hóa bằng lockChain (mô phỏng pg_advisory_xact_lock)
    (prisma as any).$transaction = async (cb: (tx: any) => Promise<any>) => {
      const run = state.lockChain.then(async () => {
        const mockTx = {
          $executeRaw: async () => 1,
          orderPayment: {
            findUnique: async () => ({ ...state.orderB.payment }),
          },
          orderPaymentAudit: {
            create: async ({ data }: any) => {
              const row = { id: `audit-mem-${state.auditRows.length + 1}`, ...data };
              state.auditRows.push(row);
              return row;
            },
          },
          paymentTransaction: {
            updateMany: async ({ where, data }: any) => {
              let count = 0;
              for (const row of state.txRows) {
                if (
                  row.orderPaymentId === where.orderPaymentId &&
                  row.transactionType === where.transactionType &&
                  row.transactionStatus === where.transactionStatus
                ) {
                  Object.assign(row, data);
                  count++;
                }
              }
              return { count };
            },
            create: async ({ data }: any) => {
              // Độ trễ nhỏ giúp kiểm chứng 2 request song song vẫn tuần tự hóa đúng nhờ advisory lock
              await new Promise((r) => setTimeout(r, 15));
              const created = { id: `tx-mem-${state.txRows.length + 1}`, ...data };
              state.txRows.push(created);
              return created;
            },
          },
        };
        return await cb(mockTx);
      });
      state.lockChain = run.catch(() => undefined);
      return await run;
    };

    const custA = { id: 'user-cust-a', username: 'custA', email: '', roles: ['CUSTOMER'], permissions: [] };
    const custB = { id: 'user-cust-b', username: 'custB', email: '', roles: ['CUSTOMER'], permissions: [] };
    const staffUser = { id: 'user-staff-1', username: 'staff1', email: '', roles: ['STAFF'], permissions: [] };
    const shipperAssigned = { id: 'user-shipper-assigned', username: 'shipper1', email: '', roles: ['SHIPPER'], permissions: [] };
    const shipperOther = { id: 'user-shipper-other', username: 'shipper2', email: '', roles: ['SHIPPER'], permissions: [] };
    const adminNoStaff = { id: 'user-admin-no-staff', username: 'super_admin', email: '', roles: ['ADMIN'], permissions: [] };

    // ---------------------------------------------------------------------------------
    // KỊCH BẢN 15: Customer A tạo/query đơn Customer B bị từ chối; Customer B hợp lệ
    // ---------------------------------------------------------------------------------
    console.log('\n▶️ [Kịch bản 15] Kiểm thử phân quyền CUSTOMER (sở hữu đơn khi create & query)...');
    {
      await expectError(
        () =>
          zalopayService.createPaymentOrder({
            orderId: state.orderB.id,
            transactionType: TransactionType.PREPAY_SHIPPING,
            user: custA,
          }),
        ForbiddenException,
        'Customer A tạo phiên cho đơn Customer B'
      );

      // Customer B chủ đơn tạo thành công
      const createdByB = await zalopayService.createPaymentOrder({
        orderId: state.orderB.id,
        transactionType: TransactionType.PREPAY_SHIPPING,
        user: custB,
      });

      // Customer A query giao dịch của Customer B -> 404 (không lộ giao dịch tồn tại)
      await expectError(
        () => zalopayService.queryOrderStatus(createdByB.merchantTransCode, custA),
        NotFoundException,
        'Customer A query giao dịch đơn Customer B'
      );

      // Customer B chủ đơn query thành công (đảm bảo luồng PaymentResultPage)
      const queryByB = await zalopayService.queryOrderStatus(createdByB.merchantTransCode, custB);
      if (queryByB.localTransaction?.merchantTransCode !== createdByB.merchantTransCode) {
        throw new Error('Customer chủ đơn không query được giao dịch của chính mình');
      }

      console.log('   ✅ ĐẠT: Customer A bị từ chối (403 create / 404 query); Customer B chủ đơn tạo & query bình thường.');
      passed++;
    }

    // ---------------------------------------------------------------------------------
    // KỊCH BẢN 16: Phân quyền COD_COLLECTION (CUSTOMER, STAFF, SHIPPER lạ, trạng thái đơn)
    // ---------------------------------------------------------------------------------
    console.log('\n▶️ [Kịch bản 16] Kiểm thử phân quyền COD_COLLECTION & PREPAY_SHIPPING cho SHIPPER...');
    {
      await expectError(
        () =>
          zalopayService.createPaymentOrder({
            orderId: state.orderB.id,
            transactionType: TransactionType.COD_COLLECTION,
            user: custB,
          }),
        ForbiddenException,
        'CUSTOMER gọi COD_COLLECTION'
      );

      await expectError(
        () =>
          zalopayService.createPaymentOrder({
            orderId: state.orderB.id,
            transactionType: TransactionType.COD_COLLECTION,
            user: staffUser,
          }),
        ForbiddenException,
        'STAFF gọi COD_COLLECTION'
      );

      await expectError(
        () =>
          zalopayService.createPaymentOrder({
            orderId: state.orderB.id,
            transactionType: TransactionType.COD_COLLECTION,
            user: shipperOther,
          }),
        ForbiddenException,
        'SHIPPER không được giao đơn gọi COD_COLLECTION'
      );

      // SHIPPER gọi PREPAY_SHIPPING KHÔNG truyền DRIVER_AT_PICKUP -> vẫn chặn 403
      await expectError(
        () =>
          zalopayService.createPaymentOrder({
            orderId: state.orderB.id,
            transactionType: TransactionType.PREPAY_SHIPPING,
            user: shipperAssigned,
          }),
        ForbiddenException,
        'SHIPPER gọi PREPAY_SHIPPING mặc định không có DRIVER_AT_PICKUP'
      );

      // CUSTOMER hoặc SHIPPER lạ truyền DRIVER_AT_PICKUP -> chặn 403
      await expectError(
        () =>
          zalopayService.createPaymentOrder({
            orderId: state.orderB.id,
            transactionType: TransactionType.PREPAY_SHIPPING,
            initiatedBy: 'DRIVER_AT_PICKUP',
            user: custB,
          }),
        ForbiddenException,
        'CUSTOMER gọi DRIVER_AT_PICKUP'
      );

      await expectError(
        () =>
          zalopayService.createPaymentOrder({
            orderId: state.orderB.id,
            transactionType: TransactionType.PREPAY_SHIPPING,
            initiatedBy: 'DRIVER_AT_PICKUP',
            user: shipperOther,
          }),
        ForbiddenException,
        'SHIPPER lạ gọi DRIVER_AT_PICKUP'
      );

      // SHIPPER được gán chuyến gọi DRIVER_AT_PICKUP nhưng đơn đang OUT_FOR_DELIVERY (sai trạng thái lấy hàng) -> 400
      await expectError(
        () =>
          zalopayService.createPaymentOrder({
            orderId: state.orderB.id,
            transactionType: TransactionType.PREPAY_SHIPPING,
            initiatedBy: 'DRIVER_AT_PICKUP',
            user: shipperAssigned,
          }),
        BadRequestException,
        'SHIPPER gọi DRIVER_AT_PICKUP khi đơn đang OUT_FOR_DELIVERY'
      );

      // SHIPPER được gán chuyến gọi DRIVER_AT_PICKUP khi đơn đang PICKUP_ASSIGNED (cả ON_PICKUP) -> CHO PHÉP
      const origTiming = (state.orderB.payment as any).shippingPaymentTiming;
      state.orderB.status = OrderStatus.PICKUP_ASSIGNED;
      (state.orderB.payment as any).shippingPaymentTiming = ShippingPaymentTiming.ON_PICKUP;
      const beforeTxCount = state.txRows.length;
      const beforeAuditCount = state.auditRows.length;
      const pickupQrRes = await zalopayService.createPaymentOrder({
        orderId: state.orderB.id,
        transactionType: TransactionType.PREPAY_SHIPPING,
        initiatedBy: 'DRIVER_AT_PICKUP',
        user: shipperAssigned,
      });
      const createdPickupTx = state.txRows[beforeTxCount];
      const createdPickupAudit = state.auditRows[beforeAuditCount];
      if (
        !pickupQrRes.success ||
        !createdPickupTx ||
        createdPickupTx.collectedByDriverId !== null ||
        createdPickupTx.providerMetadata?.initiatedByDriverId !== 'shipper-1' ||
        createdPickupAudit?.field !== 'prepayInitiatedBy'
      ) {
        throw new Error('SHIPPER hợp lệ tạo PREPAY_SHIPPING với DRIVER_AT_PICKUP phải thành công và ghi audit');
      }
      const ttlMs = new Date(createdPickupTx.expiresAt).getTime() - Date.now();
      if (ttlMs < 150000 || ttlMs > 190000) {
        throw new Error(`TTL DRIVER_AT_PICKUP kỳ vọng ~180s, thực tế: ${ttlMs}ms`);
      }
      state.orderB.status = OrderStatus.OUT_FOR_DELIVERY;
      (state.orderB.payment as any).shippingPaymentTiming = origTiming;

      // SHIPPER được giao đơn nhưng đơn còn CREATED -> 400
      state.orderB.status = OrderStatus.CREATED;
      await expectError(
        () =>
          zalopayService.createPaymentOrder({
            orderId: state.orderB.id,
            transactionType: TransactionType.COD_COLLECTION,
            user: shipperAssigned,
          }),
        BadRequestException,
        'SHIPPER gọi COD_COLLECTION khi đơn còn CREATED'
      );
      state.orderB.status = OrderStatus.OUT_FOR_DELIVERY;

      console.log('   ✅ ĐẠT: Chặn CUSTOMER/STAFF/SHIPPER lạ; cho phép DRIVER_AT_PICKUP đúng tuyến PICKUP (TTL 180s + audit).');
      passed++;
    }

    // ---------------------------------------------------------------------------------
    // KỊCH BẢN 17: Query UNKNOWN_TRANSACTION bởi non-admin bị từ chối (404)
    // ---------------------------------------------------------------------------------
    console.log('\n▶️ [Kịch bản 17] Kiểm thử query UNKNOWN_TRANSACTION (orderPaymentId = null)...');
    {
      await expectError(
        () => zalopayService.queryOrderStatus('TX_UNKNOWN_001', custB),
        NotFoundException,
        'CUSTOMER query UNKNOWN_TRANSACTION'
      );
      await expectError(
        () => zalopayService.queryOrderStatus('TX_UNKNOWN_001', staffUser),
        NotFoundException,
        'STAFF query UNKNOWN_TRANSACTION'
      );
      await expectError(
        () => zalopayService.queryOrderStatus('TX_UNKNOWN_001', shipperAssigned),
        NotFoundException,
        'SHIPPER query UNKNOWN_TRANSACTION'
      );

      const adminRes = await zalopayService.queryOrderStatus('TX_UNKNOWN_001', adminNoStaff);
      if (adminRes.localTransaction?.merchantTransCode !== 'TX_UNKNOWN_001') {
        throw new Error('ADMIN phải query được UNKNOWN_TRANSACTION');
      }

      console.log('   ✅ ĐẠT: Non-admin bị trả 404 với UNKNOWN_TRANSACTION; ADMIN tra cứu thành công.');
      passed++;
    }

    // ---------------------------------------------------------------------------------
    // KỊCH BẢN 18: Chống race condition khi gọi createPaymentOrder song song & chặn client amount fallback
    // ---------------------------------------------------------------------------------
    console.log('\n▶️ [Kịch bản 18] Kiểm thử gọi song song createPaymentOrder & không tin params.amount...');
    {
      state.txRows = [];
      const [r1, r2] = await Promise.all([
        zalopayService.createPaymentOrder({
          orderId: state.orderB.id,
          transactionType: TransactionType.PREPAY_SHIPPING,
          user: custB,
        }),
        zalopayService.createPaymentOrder({
          orderId: state.orderB.id,
          transactionType: TransactionType.PREPAY_SHIPPING,
          user: custB,
        }),
      ]);

      const activePending = state.txRows.filter(
        (t) =>
          t.orderPaymentId === state.orderB.payment.id &&
          t.transactionType === TransactionType.PREPAY_SHIPPING &&
          t.transactionStatus === TransactionStatus.PENDING
      );
      const cancelled = state.txRows.filter((t) => t.transactionStatus === TransactionStatus.CANCELLED);

      if (!r1.success || !r2.success || activePending.length !== 1 || cancelled.length !== 1) {
        throw new Error(
          `Race condition lock thất bại: activePending=${activePending.length}, cancelled=${cancelled.length}`
        );
      }

      // Kiểm tra DB tính ra 0đ dù client gửi params.amount = 50000 -> phải báo lỗi 400
      const origShip = state.orderB.payment.finalShippingFee;
      const origIns = state.orderB.payment.finalInsuranceFee;
      state.orderB.payment.finalShippingFee = new Prisma.Decimal(0);
      state.orderB.payment.finalInsuranceFee = new Prisma.Decimal(0);
      await expectError(
        () =>
          zalopayService.createPaymentOrder({
            orderId: state.orderB.id,
            transactionType: TransactionType.PREPAY_SHIPPING,
            amount: 50000,
            user: custB,
          }),
        BadRequestException,
        'Không tin params.amount khi DB = 0'
      );
      state.orderB.payment.finalShippingFee = origShip;
      state.orderB.payment.finalInsuranceFee = origIns;

      console.log('   ✅ ĐẠT: 2 request song song chỉ để lại đúng 1 PENDING (phiên cũ CANCELLED); chặn fallback params.amount.');
      passed++;
    }

    // ---------------------------------------------------------------------------------
    // KỊCH BẢN 19: confirmRemittance (Hotfix) — cập nhật đúng theo thành phần & phiếu PENDING tồn đọng
    // ---------------------------------------------------------------------------------
    console.log('\n▶️ [Kịch bản 19] Kiểm thử confirmRemittance() Hotfix (cước PAID vs UNPAID vs RECEIVER PENDING cũ)...');
    {
      const remittanceObj = {
        id: 'remit-1',
        code: 'NT-20261126-001',
        shipperId: 'shipper-1',
        facilityId: 'fac-1',
        expectedAmount: new Prisma.Decimal(800000),
        status: RemittanceStatus.PENDING,
        note: null,
      };

      const orderPaymentUpdates: Array<{ id: string; data: any }> = [];
      const orderPaymentsInRemit = [
        {
          id: 'op-sender-paid',
          orderId: 'ord-1',
          feePayer: FeePayer.SENDER,
          shippingPaymentStatus: PaymentStatus.PAID,
          paymentStatus: PaymentStatus.UNPAID,
          actualCodCollected: new Prisma.Decimal(200000),
          finalCodAmount: new Prisma.Decimal(200000),
        },
        {
          id: 'op-sender-unpaid',
          orderId: 'ord-2',
          feePayer: FeePayer.SENDER,
          shippingPaymentStatus: PaymentStatus.UNPAID,
          paymentStatus: PaymentStatus.UNPAID,
          actualCodCollected: new Prisma.Decimal(200000),
          finalCodAmount: new Prisma.Decimal(200000),
        },
        {
          // Phiếu PENDING tồn đọng từ trước hotfix: đơn RECEIVER chỉ mới nộp tiền COD, chưa nộp cước
          id: 'op-receiver-unpaid-pending',
          orderId: 'ord-3',
          feePayer: FeePayer.RECEIVER,
          shippingPaymentStatus: PaymentStatus.UNPAID,
          paymentStatus: PaymentStatus.UNPAID,
          actualCodCollected: new Prisma.Decimal(200000),
          finalCodAmount: new Prisma.Decimal(200000),
        },
        {
          // Phiếu PENDING tồn đọng: đơn RECEIVER đã trả cước trước đó (ví dụ online) -> xác nhận COD cho lên paymentStatus=PAID
          id: 'op-receiver-paid-pending',
          orderId: 'ord-4',
          feePayer: FeePayer.RECEIVER,
          shippingPaymentStatus: PaymentStatus.PAID,
          paymentStatus: PaymentStatus.UNPAID,
          actualCodCollected: new Prisma.Decimal(200000),
          finalCodAmount: new Prisma.Decimal(200000),
        },
      ];

      (prisma.codRemittance as any).findUnique = async ({ where }: any) => {
        return where?.id === remittanceObj.id ? { ...remittanceObj } : null;
      };

      (prisma as any).$transaction = async (cb: (tx: any) => Promise<any>) => {
        const mockTx = {
          codRemittance: {
            updateMany: async () => ({ count: 1 }),
          },
          orderPayment: {
            findMany: async () => orderPaymentsInRemit,
            update: async ({ where, data }: any) => {
              orderPaymentUpdates.push({ id: where.id, data });
              return { id: where.id, ...data };
            },
          },
          paymentTransaction: {
            create: async ({ data }: any) => ({ id: 'pt-cash-1', ...data }),
          },
        };
        return await cb(mockTx);
      };

      await codService.confirmRemittance(staffUser, remittanceObj.id, {
        actualAmount: 800000,
        note: 'Đủ tiền',
      });

      const uSenderPaid = orderPaymentUpdates.find((u) => u.id === 'op-sender-paid')?.data;
      const uSenderUnpaid = orderPaymentUpdates.find((u) => u.id === 'op-sender-unpaid')?.data;
      const uReceiverUnpaid = orderPaymentUpdates.find((u) => u.id === 'op-receiver-unpaid-pending')?.data;
      const uReceiverPaid = orderPaymentUpdates.find((u) => u.id === 'op-receiver-paid-pending')?.data;

      if (
        uSenderPaid?.codCollectionStatus !== CodCollectionStatus.REMITTED ||
        uSenderPaid?.paymentStatus !== PaymentStatus.PAID
      ) {
        throw new Error(`Đơn SENDER cước PAID cập nhật sai: ${JSON.stringify(uSenderPaid)}`);
      }
      if (
        uSenderUnpaid?.codCollectionStatus !== CodCollectionStatus.REMITTED ||
        uSenderUnpaid?.paymentStatus !== undefined
      ) {
        throw new Error(`Đơn SENDER cước UNPAID không được phép lên PAID: ${JSON.stringify(uSenderUnpaid)}`);
      }
      if (
        uReceiverUnpaid?.codCollectionStatus !== CodCollectionStatus.REMITTED ||
        uReceiverUnpaid?.shippingPaymentStatus !== undefined ||
        uReceiverUnpaid?.paymentStatus !== undefined
      ) {
        throw new Error(`Đơn RECEIVER cước UNPAID trong phiếu PENDING bị set nhầm PAID: ${JSON.stringify(uReceiverUnpaid)}`);
      }
      if (
        uReceiverPaid?.codCollectionStatus !== CodCollectionStatus.REMITTED ||
        uReceiverPaid?.paymentStatus !== PaymentStatus.PAID
      ) {
        throw new Error(`Đơn RECEIVER đã trả cước trước đó cập nhật paymentStatus sai: ${JSON.stringify(uReceiverPaid)}`);
      }

      console.log('   ✅ ĐẠT: Phiếu PENDING cũ có RECEIVER UNPAID chỉ chuyển COD->REMITTED, KHÔNG set nhầm shipping/paymentStatus=PAID.');
      passed++;
    }

    // ---------------------------------------------------------------------------------
    // KỊCH BẢN 20: ADMIN không có hồ sơ Staff vẫn duyệt/từ chối được; username='admin' role STAFF kho khác bị chặn
    // ---------------------------------------------------------------------------------
    console.log('\n▶️ [Kịch bản 20] Kiểm thử kiểm tra ADMIN theo role (không theo username, không bắt buộc Staff)...');
    {
      const remittanceObj = {
        id: 'remit-20',
        code: 'NT-20261126-020',
        shipperId: 'shipper-1',
        facilityId: 'fac-1',
        expectedAmount: new Prisma.Decimal(100000),
        status: RemittanceStatus.PENDING,
        note: null,
      };
      let capturedConfirmedById: any = 'NOT_SET';

      (prisma.codRemittance as any).findUnique = async () => ({ ...remittanceObj });
      (prisma as any).$transaction = async (cb: (tx: any) => Promise<any>) => {
        const mockTx = {
          codRemittance: {
            updateMany: async ({ data }: any) => {
              capturedConfirmedById = data.confirmedById;
              return { count: 1 };
            },
          },
          orderPayment: {
            findMany: async () => [],
            update: async () => ({}),
          },
          codRemittanceItem: {
            findMany: async () => [],
          },
          paymentTransaction: {
            create: async () => ({}),
          },
        };
        return await cb(mockTx);
      };

      // ADMIN không có Staff vẫn confirm được với confirmedById = null
      const resConfirm = await codService.confirmRemittance(adminNoStaff, remittanceObj.id, {
        actualAmount: 100000,
      });
      if (capturedConfirmedById !== null || resConfirm.confirmedBy?.id !== null) {
        throw new Error(`Expected confirmedById=null for ADMIN without Staff, got ${capturedConfirmedById}`);
      }

      // User có username='admin' nhưng role=['STAFF'] và thuộc fac-2 khác fac-1 -> bị chặn 403!
      const fakeAdminStaff = {
        id: 'user-fake-admin',
        username: 'admin',
        email: '',
        roles: ['STAFF'],
        permissions: [],
      };
      await expectError(
        () => codService.confirmRemittance(fakeAdminStaff, remittanceObj.id, { actualAmount: 100000 }),
        ForbiddenException,
        'username=admin nhưng không có role ADMIN (confirm)'
      );
      await expectError(
        () => codService.rejectRemittance(fakeAdminStaff, remittanceObj.id, { rejectReason: 'Test' }),
        ForbiddenException,
        'username=admin nhưng không có role ADMIN (reject)'
      );

      console.log('   ✅ ĐẠT: ADMIN không cần Staff vẫn duyệt/từ chối được; user username="admin" thiếu role ADMIN bị chặn 403.');
      passed++;
    }

    // ---------------------------------------------------------------------------------
    // KỊCH BẢN 21: rejectRemittance không gỡ remittanceId của đơn thuộc phiếu khác
    // ---------------------------------------------------------------------------------
    console.log('\n▶️ [Kịch bản 21] Kiểm thử rejectRemittance() giữ nguyên remittanceId của phiếu khác...');
    {
      const remittanceA = {
        id: 'remit-A',
        code: 'NT-20261126-00A',
        shipperId: 'shipper-1',
        facilityId: 'fac-1',
        expectedAmount: new Prisma.Decimal(300000),
        status: RemittanceStatus.PENDING,
        note: null,
      };

      const memOrderPayments = [
        { id: 'op-1', remittanceId: 'remit-A', version: 1 },
        { id: 'op-2', remittanceId: 'remit-B', version: 2 }, // Đã nằm ở phiếu B
      ];

      (prisma.codRemittance as any).findUnique = async () => ({ ...remittanceA });
      (prisma as any).$transaction = async (cb: (tx: any) => Promise<any>) => {
        const mockTx = {
          codRemittance: {
            updateMany: async () => ({ count: 1 }),
          },
          codRemittanceItem: {
            findMany: async () => [{ orderPaymentId: 'op-1' }, { orderPaymentId: 'op-2' }],
          },
          orderPayment: {
            updateMany: async ({ where, data }: any) => {
              if (!where.remittanceId || where.OR) {
                throw new Error(`Điều kiện updateMany sai: ${JSON.stringify(where)}`);
              }
              let count = 0;
              for (const op of memOrderPayments) {
                const matchRemit = op.remittanceId === where.remittanceId;
                const matchIn = !where.id?.in || where.id.in.includes(op.id);
                if (matchRemit && matchIn) {
                  op.remittanceId = data.remittanceId;
                  count++;
                }
              }
              return { count };
            },
          },
        };
        return await cb(mockTx);
      };

      await codService.rejectRemittance(staffUser, 'remit-A', {
        rejectReason: 'Thiếu tiền mặt',
      });

      if (memOrderPayments[0].remittanceId !== null || memOrderPayments[1].remittanceId !== 'remit-B') {
        throw new Error(`Gỡ nhầm remittanceId: ${JSON.stringify(memOrderPayments)}`);
      }

      console.log('   ✅ ĐẠT: Chỉ gỡ remittanceId cho đơn thuộc remit-A; đơn thuộc remit-B được giữ nguyên.');
      passed++;
    }

    // ---------------------------------------------------------------------------------
    // KỊCH BẢN 22: queryOrderStatus với return_code=2 (vd: -993, -54, mã lạ)
    // ---------------------------------------------------------------------------------
    console.log('\n▶️ [Kịch bản 22] Kiểm thử queryOrderStatus() xử lý return_code=2 (sub_return_code -993, -54, mã lạ)...');
    {
      const custBUser = { id: 'user-cust-b', roles: ['CUSTOMER'] } as any;

      const makeTx = (appTransId: string) => ({
        id: `tx-${appTransId}`,
        orderPaymentId: state.orderB.payment.id,
        merchantTransCode: appTransId,
        gatewayProvider: GatewayProvider.ZALOPAY,
        transactionType: TransactionType.PREPAY_SHIPPING,
        transactionStatus: TransactionStatus.PENDING as TransactionStatus,
        amount: new Prisma.Decimal(30000),
        failureCode: null as string | null,
        failureMessage: null as string | null,
        providerMetadata: {
          order_url: 'https://sb-openapi.zalopay.vn/mock-pay',
          callback_url: 'https://example.ngrok.dev/api/payments/zalopay/callback',
        } as Record<string, any>,
        orderPayment: {
          ...state.orderB.payment,
          order: { ...state.orderB },
        },
      });

      // Case A: return_code = 2, sub_return_code = -993, dù Sandbox trả is_processing = true
      let tx993 = makeTx('261128_OTEST001_9777');
      let lastUpdateManyArgs: any = null;

      (prisma.paymentTransaction as any).findFirst = async ({ where }: any) => {
        if (where?.merchantTransCode === tx993.merchantTransCode) {
          return {
            ...tx993,
            providerMetadata: { ...tx993.providerMetadata },
            orderPayment: {
              ...tx993.orderPayment,
              order: { ...state.orderB },
            },
          };
        }
        return null;
      };
      (prisma.paymentTransaction as any).updateMany = async (args: any) => {
        lastUpdateManyArgs = args;
        if (
          args?.where?.id === tx993.id &&
          args?.where?.transactionStatus === TransactionStatus.PENDING
        ) {
          tx993 = { ...tx993, ...args.data };
          return { count: 1 };
        }
        return { count: 0 };
      };
      (axios as any).post = async () => ({
        data: {
          return_code: 2,
          return_message: '',
          sub_return_code: -993,
          sub_return_message: '',
          is_processing: true,
          amount: 0,
          zp_trans_id: 0,
          discount_amount: 0,
        },
      });

      const res993 = await zalopayService.queryOrderStatus('261128_OTEST001_9777', custBUser);
      if (res993.isProcessing !== false) {
        throw new Error(`Kỳ vọng isProcessing=false khi returnCode=2 (-993), nhận: ${res993.isProcessing}`);
      }
      if (res993.success !== false || res993.returnCode !== 2 || res993.subReturnCode !== -993) {
        throw new Error(`Sai metadata phản hồi -993: ${JSON.stringify(res993)}`);
      }
      if (tx993.transactionStatus !== TransactionStatus.FAILED) {
        throw new Error(`Kỳ vọng DB transactionStatus=FAILED cho -993, nhận: ${tx993.transactionStatus}`);
      }
      if (
        tx993.failureCode !== '-993' ||
        !String(tx993.failureMessage).includes('Hệ thống đang có lỗi, vui lòng thử lại sau') ||
        !String(tx993.failureMessage).includes('-993')
      ) {
        throw new Error(`Sai failureCode/failureMessage: ${tx993.failureCode} / ${tx993.failureMessage}`);
      }
      if (tx993.providerMetadata?.order_url !== 'https://sb-openapi.zalopay.vn/mock-pay') {
        throw new Error('Bị mất providerMetadata.order_url khi cập nhật thất bại');
      }
      if (lastUpdateManyArgs?.where?.transactionStatus !== TransactionStatus.PENDING) {
        throw new Error('updateMany thiếu guard transactionStatus: PENDING');
      }
      if (
        res993.localTransaction?.transactionStatus !== TransactionStatus.FAILED ||
        res993.localTransaction?.failureCode !== '-993'
      ) {
        throw new Error(`localTransaction không phản ánh FAILED/-993: ${JSON.stringify(res993.localTransaction)}`);
      }
      if (
        state.orderB.payment.paymentStatus !== PaymentStatus.UNPAID ||
        state.orderB.payment.shippingPaymentStatus !== PaymentStatus.UNPAID
      ) {
        throw new Error('OrderPayment không được giữ UNPAID sau khi giao dịch thất bại');
      }

      // Case B: sub_return_code = -54 (hết hạn / hủy) -> CANCELLED
      let tx54 = makeTx('261128_TEST_EXP54');
      (prisma.paymentTransaction as any).findFirst = async () => ({
        ...tx54,
        providerMetadata: { ...tx54.providerMetadata },
        orderPayment: { ...tx54.orderPayment, order: { ...state.orderB } },
      });
      (prisma.paymentTransaction as any).updateMany = async (args: any) => {
        tx54 = { ...tx54, ...args.data };
        return { count: 1 };
      };
      (axios as any).post = async () => ({
        data: {
          return_code: 2,
          return_message: '',
          sub_return_code: -54,
          sub_return_message: '',
          is_processing: true,
        },
      });
      const res54 = await zalopayService.queryOrderStatus('261128_TEST_EXP54', custBUser);
      if (res54.isProcessing !== false || tx54.transactionStatus !== TransactionStatus.CANCELLED || tx54.failureCode !== '-54') {
        throw new Error(`Kỳ vọng -54 -> CANCELLED + isProcessing=false, nhận: ${tx54.transactionStatus}`);
      }

      // Case C: sub_return_code lạ (-8888) -> fallback message tiếng Việt
      let txUnknown = makeTx('261128_TEST_UNK8888');
      (prisma.paymentTransaction as any).findFirst = async () => ({
        ...txUnknown,
        providerMetadata: { ...txUnknown.providerMetadata },
        orderPayment: { ...txUnknown.orderPayment, order: { ...state.orderB } },
      });
      (prisma.paymentTransaction as any).updateMany = async (args: any) => {
        txUnknown = { ...txUnknown, ...args.data };
        return { count: 1 };
      };
      (axios as any).post = async () => ({
        data: {
          return_code: 2,
          return_message: '',
          sub_return_code: -8888,
          sub_return_message: '',
          is_processing: false,
        },
      });
      const resUnknown = await zalopayService.queryOrderStatus('261128_TEST_UNK8888', custBUser);
      if (
        resUnknown.isProcessing !== false ||
        txUnknown.transactionStatus !== TransactionStatus.FAILED ||
        txUnknown.failureMessage !== 'Thanh toán không thành công (mã -8888)'
      ) {
        throw new Error(`Sai fallback message cho -8888: ${txUnknown.failureMessage}`);
      }

      console.log('   ✅ ĐẠT: return_code=2 luôn trả isProcessing=false, cập nhật FAILED/CANCELLED, giữ OrderPayment UNPAID.');
      passed++;
    }

    // ---------------------------------------------------------------------------------
    // KỊCH BẢN 23: queryOrderStatus chỉ isProcessing=true khi return_code=3
    // ---------------------------------------------------------------------------------
    console.log('\n▶️ [Kịch bản 23] Kiểm thử queryOrderStatus() với return_code=3 giữ nguyên PENDING...');
    {
      const custBUser = { id: 'user-cust-b', roles: ['CUSTOMER'] } as any;
      let updateManyCalled = false;

      const txPending = {
        id: 'tx-pending-3',
        orderPaymentId: state.orderB.payment.id,
        merchantTransCode: '261128_TEST_PROC3',
        gatewayProvider: GatewayProvider.ZALOPAY,
        transactionType: TransactionType.PREPAY_SHIPPING,
        transactionStatus: TransactionStatus.PENDING as TransactionStatus,
        amount: new Prisma.Decimal(30000),
        failureCode: null,
        failureMessage: null,
        providerMetadata: {},
        orderPayment: {
          ...state.orderB.payment,
          order: { ...state.orderB },
        },
      };

      (prisma.paymentTransaction as any).findFirst = async () => txPending;
      (prisma.paymentTransaction as any).updateMany = async () => {
        updateManyCalled = true;
        return { count: 1 };
      };
      (axios as any).post = async () => ({
        data: {
          return_code: 3,
          return_message: 'Giao dịch đang xử lý',
          sub_return_code: 0,
          sub_return_message: '',
          is_processing: false,
        },
      });

      const res3 = await zalopayService.queryOrderStatus('261128_TEST_PROC3', custBUser);
      if (res3.isProcessing !== true || res3.success !== false) {
        throw new Error(`Kỳ vọng return_code=3 -> isProcessing=true, success=false; nhận: ${JSON.stringify(res3)}`);
      }
      if (updateManyCalled) {
        throw new Error('return_code=3 không được cập nhật transactionStatus sang FAILED/CANCELLED');
      }

      console.log('   ✅ ĐẠT: Chỉ return_code=3 trả isProcessing=true và giữ giao dịch PENDING.');
      passed++;
    }

    // ---------------------------------------------------------------------------------
    // KỊCH BẢN 24: Giao dịch đã FAILED/CANCELLED nhưng sau đó callback hợp lệ báo thành công
    // ---------------------------------------------------------------------------------
    console.log('\n▶️ [Kịch bản 24] Kiểm thử handleCallback() khôi phục giao dịch FAILED/CANCELLED & gắn NEED_REFUND nếu đơn đã PAID...');
    {
      const prevEnvKey2 = process.env.ZALOPAY_KEY2;
      const prevEnvAppId = process.env.ZALOPAY_APP_ID;
      try {
        if (!process.env.ZALOPAY_KEY2) process.env.ZALOPAY_KEY2 = 'mock_unit_key2_value';
        if (!process.env.ZALOPAY_APP_ID) process.env.ZALOPAY_APP_ID = '2554';

        const signCallback = (payloadObj: Record<string, any>) => {
          const dataStr = JSON.stringify(payloadObj);
          const mac = crypto
            .createHmac('sha256', zalopayConfig.key2)
            .update(dataStr)
            .digest('hex');
          return { data: dataStr, mac };
        };

        // Case A: Giao dịch FAILED (-993) + đơn VẪN UNPAID -> Callback hợp lệ ghi nhận SUCCESS & cập nhật đơn PAID
        let memOrderPaymentA: any = {
          id: 'op-rec-a',
          orderId: 'order-rec-a',
          finalCodAmount: new Prisma.Decimal(0),
          feePayer: FeePayer.SENDER,
          paymentStatus: PaymentStatus.UNPAID,
          shippingPaymentStatus: PaymentStatus.UNPAID,
          codCollectionStatus: CodCollectionStatus.NOT_APPLICABLE,
          paymentMethod: null,
          version: 1,
        };
        let memTxA: any = {
          id: 'tx-rec-a',
          orderPaymentId: memOrderPaymentA.id,
          merchantTransCode: '261128_FAILREC_1001',
          gatewayProvider: GatewayProvider.ZALOPAY,
          transactionType: TransactionType.PREPAY_SHIPPING,
          transactionStatus: TransactionStatus.FAILED,
          amount: new Prisma.Decimal(35000),
          failureCode: '-993',
          failureMessage: 'Hệ thống đang có lỗi, vui lòng thử lại sau (mã -993).',
          providerMetadata: { lastQueryReturnCode: 2 },
        };
        let siblingPendingTx: any = {
          id: 'tx-rec-sibling',
          orderPaymentId: memOrderPaymentA.id,
          transactionStatus: TransactionStatus.PENDING,
        };

        (prisma.paymentTransaction as any).findFirst = async ({ where }: any) => {
          if (where?.merchantTransCode === memTxA.merchantTransCode) {
            return {
              ...memTxA,
              orderPayment: { ...memOrderPaymentA, order: { id: 'order-rec-a', routeStops: [] } },
            };
          }
          return null;
        };

        (prisma as any).$transaction = async (cb: (tx: any) => Promise<any>) => {
          const mockTx = {
            orderPayment: {
              findUnique: async () => ({ ...memOrderPaymentA }),
              update: async ({ data }: any) => {
                const { version: _v, ...rest } = data;
                memOrderPaymentA = { ...memOrderPaymentA, ...rest, version: memOrderPaymentA.version + 1 };
                return memOrderPaymentA;
              },
            },
            paymentTransaction: {
              updateMany: async ({ where, data }: any) => {
                let count = 0;
                const statuses = where?.transactionStatus?.in || (where?.transactionStatus ? [where.transactionStatus] : null);
                if (where?.id === memTxA.id && (!statuses || statuses.includes(memTxA.transactionStatus))) {
                  memTxA = { ...memTxA, ...data };
                  count++;
                }
                if (
                  where?.orderPaymentId === memOrderPaymentA.id &&
                  where?.id?.not === memTxA.id &&
                  (!statuses || statuses.includes(siblingPendingTx.transactionStatus))
                ) {
                  siblingPendingTx = { ...siblingPendingTx, ...data };
                  count++;
                }
                return { count };
              },
            },
          };
          return await cb(mockTx);
        };

        const cbResA = await zalopayService.handleCallback(
          signCallback({
            app_id: Number(zalopayConfig.appId),
            app_trans_id: memTxA.merchantTransCode,
            zp_trans_id: '261128000001001',
            amount: 35000,
            server_time: 1795850000000,
          })
        );

        if (
          cbResA.return_code !== 1 ||
          memTxA.transactionStatus !== TransactionStatus.SUCCESS ||
          memTxA.failureCode !== null ||
          memTxA.failureMessage !== null ||
          memOrderPaymentA.shippingPaymentStatus !== PaymentStatus.PAID ||
          memOrderPaymentA.paymentStatus !== PaymentStatus.PAID ||
          siblingPendingTx.transactionStatus !== TransactionStatus.CANCELLED
        ) {
          throw new Error(
            `Case A callback recovery sai: cbRes=${JSON.stringify(cbResA)}, tx=${JSON.stringify(memTxA)}, op=${JSON.stringify(memOrderPaymentA)}`
          );
        }

        // Case B: Giao dịch từng FAILED (-993) nhưng đơn ĐÃ PAID bởi giao dịch khác -> ghi nhận SUCCESS + NEED_REFUND, không sửa OrderPayment
        let memOrderPaymentB: any = {
          id: 'op-rec-b',
          orderId: 'order-rec-b',
          finalCodAmount: new Prisma.Decimal(0),
          feePayer: FeePayer.SENDER,
          paymentStatus: PaymentStatus.PAID,
          shippingPaymentStatus: PaymentStatus.PAID,
          codCollectionStatus: CodCollectionStatus.NOT_APPLICABLE,
          paymentMethod: 'ZALOPAY',
          version: 2,
        };
        let memTxB: any = {
          id: 'tx-rec-b',
          orderPaymentId: memOrderPaymentB.id,
          merchantTransCode: '261128_FAILDUP_1002',
          gatewayProvider: GatewayProvider.ZALOPAY,
          transactionType: TransactionType.PREPAY_SHIPPING,
          transactionStatus: TransactionStatus.FAILED,
          amount: new Prisma.Decimal(42000),
          failureCode: '-993',
          failureMessage: 'Hệ thống đang có lỗi, vui lòng thử lại sau (mã -993).',
          providerMetadata: { previousNote: 'retained' },
        };

        (prisma.paymentTransaction as any).findFirst = async ({ where }: any) => {
          if (where?.merchantTransCode === memTxB.merchantTransCode) {
            return {
              ...memTxB,
              orderPayment: { ...memOrderPaymentB, order: { id: 'order-rec-b', routeStops: [] } },
            };
          }
          return null;
        };

        let orderUpdatedInCaseB = false;
        (prisma as any).$transaction = async (cb: (tx: any) => Promise<any>) => {
          const mockTx = {
            orderPayment: {
              findUnique: async () => ({ ...memOrderPaymentB }),
              update: async () => {
                orderUpdatedInCaseB = true;
                return memOrderPaymentB;
              },
            },
            paymentTransaction: {
              updateMany: async ({ where, data }: any) => {
                const statuses = where?.transactionStatus?.in || [];
                if (where?.id === memTxB.id && statuses.includes(memTxB.transactionStatus)) {
                  memTxB = { ...memTxB, ...data };
                  return { count: 1 };
                }
                return { count: 0 };
              },
            },
          };
          return await cb(mockTx);
        };

        const cbResB = await zalopayService.handleCallback(
          signCallback({
            app_id: Number(zalopayConfig.appId),
            app_trans_id: memTxB.merchantTransCode,
            zp_trans_id: '261128000001002',
            amount: 42000,
            server_time: 1795850001000,
          })
        );

        if (
          cbResB.return_code !== 1 ||
          memTxB.transactionStatus !== TransactionStatus.SUCCESS ||
          memTxB.failureCode !== 'NEED_REFUND' ||
          memTxB.providerMetadata?.needRefund !== true ||
          memTxB.providerMetadata?.previousStatus !== TransactionStatus.FAILED ||
          memTxB.providerMetadata?.previousNote !== 'retained' ||
          orderUpdatedInCaseB
        ) {
          throw new Error(
            `Case B NEED_REFUND trên FAILED sai: cbRes=${JSON.stringify(cbResB)}, tx=${JSON.stringify(memTxB)}`
          );
        }

        console.log('   ✅ ĐẠT: Callback hợp lệ khôi phục giao dịch FAILED->SUCCESS (đơn UNPAID->PAID; đơn đã PAID->gắn NEED_REFUND).');
        passed++;
      } finally {
        if (prevEnvKey2 === undefined) delete process.env.ZALOPAY_KEY2;
        else process.env.ZALOPAY_KEY2 = prevEnvKey2;
        if (prevEnvAppId === undefined) delete process.env.ZALOPAY_APP_ID;
        else process.env.ZALOPAY_APP_ID = prevEnvAppId;
      }
    }

    // ---------------------------------------------------------------------------------
    // KỊCH BẢN 25: Giao dịch đã FAILED/CANCELLED nhưng query trả return_code=1 -> đồng bộ & NEED_REFUND / NEED_REVIEW
    // ---------------------------------------------------------------------------------
    console.log('\n▶️ [Kịch bản 25] Kiểm thử queryOrderStatus() khôi phục FAILED/CANCELLED -> SUCCESS (và NEED_REFUND / lệch amount)...');
    {
      const custBUser = { id: 'user-cust-b', roles: ['CUSTOMER'] } as any;

      // Case A: Query báo return_code=1 đúng số tiền cho giao dịch FAILED (đơn chưa PAID) -> khôi phục SUCCESS + PAID
      let opQueryA: any = {
        ...state.orderB.payment,
        id: 'op-q-a',
        finalCodAmount: new Prisma.Decimal(0),
        paymentStatus: PaymentStatus.UNPAID,
        shippingPaymentStatus: PaymentStatus.UNPAID,
        codCollectionStatus: CodCollectionStatus.NOT_APPLICABLE,
        version: 1,
      };
      let txQueryA: any = {
        id: 'tx-q-a',
        orderPaymentId: opQueryA.id,
        merchantTransCode: '261128_QREC_2001',
        gatewayProvider: GatewayProvider.ZALOPAY,
        transactionType: TransactionType.PREPAY_SHIPPING,
        transactionStatus: TransactionStatus.FAILED,
        amount: new Prisma.Decimal(30000),
        failureCode: '-993',
        failureMessage: 'Hệ thống đang có lỗi, vui lòng thử lại sau (mã -993).',
        providerMetadata: {},
        orderPayment: { ...opQueryA, order: { ...state.orderB } },
      };

      (prisma.paymentTransaction as any).findFirst = async () => ({
        ...txQueryA,
        orderPayment: { ...opQueryA, order: { ...state.orderB } },
      });
      (prisma as any).$transaction = async (cb: (tx: any) => Promise<any>) => {
        const mockTx = {
          orderPayment: {
            findUnique: async () => ({ ...opQueryA }),
            update: async ({ data }: any) => {
              const { version: _v, ...rest } = data;
              opQueryA = { ...opQueryA, ...rest, version: opQueryA.version + 1 };
              return opQueryA;
            },
          },
          paymentTransaction: {
            updateMany: async ({ where, data }: any) => {
              const statuses = where?.transactionStatus?.in || [];
              if (where?.id === txQueryA.id && statuses.includes(txQueryA.transactionStatus)) {
                txQueryA = { ...txQueryA, ...data };
                return { count: 1 };
              }
              return { count: 0 };
            },
          },
        };
        return await cb(mockTx);
      };
      (axios as any).post = async () => ({
        data: {
          return_code: 1,
          return_message: 'Giao dịch thành công',
          is_processing: false,
          amount: 30000,
          zp_trans_id: '261128000002001',
          server_time: 1795851000000,
        },
      });

      const qResA = await zalopayService.queryOrderStatus('261128_QREC_2001', custBUser);
      if (
        qResA.success !== true ||
        qResA.localTransaction?.transactionStatus !== TransactionStatus.SUCCESS ||
        qResA.localTransaction?.failureCode !== null ||
        opQueryA.shippingPaymentStatus !== PaymentStatus.PAID ||
        opQueryA.paymentStatus !== PaymentStatus.PAID
      ) {
        throw new Error(`Case A query recovery FAILED->SUCCESS sai: ${JSON.stringify(qResA)}`);
      }

      // Case B: Query báo return_code=1 cho giao dịch FAILED khi đơn ĐÃ PAID -> NEED_REFUND
      let opQueryB: any = {
        ...state.orderB.payment,
        id: 'op-q-b',
        finalCodAmount: new Prisma.Decimal(0),
        paymentStatus: PaymentStatus.PAID,
        shippingPaymentStatus: PaymentStatus.PAID,
        codCollectionStatus: CodCollectionStatus.NOT_APPLICABLE,
        version: 2,
      };
      let txQueryB: any = {
        id: 'tx-q-b',
        orderPaymentId: opQueryB.id,
        merchantTransCode: '261128_QDUP_2002',
        gatewayProvider: GatewayProvider.ZALOPAY,
        transactionType: TransactionType.PREPAY_SHIPPING,
        transactionStatus: TransactionStatus.FAILED,
        amount: new Prisma.Decimal(30000),
        failureCode: '-993',
        failureMessage: 'Hệ thống đang có lỗi, vui lòng thử lại sau (mã -993).',
        providerMetadata: {},
        orderPayment: { ...opQueryB, order: { ...state.orderB } },
      };

      (prisma.paymentTransaction as any).findFirst = async () => ({
        ...txQueryB,
        orderPayment: { ...opQueryB, order: { ...state.orderB } },
      });
      (prisma as any).$transaction = async (cb: (tx: any) => Promise<any>) => {
        const mockTx = {
          orderPayment: {
            findUnique: async () => ({ ...opQueryB }),
            update: async () => {
              throw new Error('Không được sửa OrderPayment khi đơn đã PAID');
            },
          },
          paymentTransaction: {
            updateMany: async ({ where, data }: any) => {
              const statuses = where?.transactionStatus?.in || [];
              if (where?.id === txQueryB.id && statuses.includes(txQueryB.transactionStatus)) {
                txQueryB = { ...txQueryB, ...data };
                return { count: 1 };
              }
              return { count: 0 };
            },
          },
        };
        return await cb(mockTx);
      };
      (axios as any).post = async () => ({
        data: {
          return_code: 1,
          return_message: 'Giao dịch thành công',
          is_processing: false,
          amount: 30000,
          zp_trans_id: '261128000002002',
        },
      });

      const qResB = await zalopayService.queryOrderStatus('261128_QDUP_2002', custBUser);
      if (
        qResB.localTransaction?.transactionStatus !== TransactionStatus.SUCCESS ||
        qResB.localTransaction?.failureCode !== 'NEED_REFUND' ||
        txQueryB.providerMetadata?.needRefund !== true
      ) {
        throw new Error(`Case B query NEED_REFUND sai: ${JSON.stringify(qResB)}`);
      }

      // Case C: Query báo return_code=1 nhưng SAI SỐ TIỀN -> gắn NEED_REVIEW, KHÔNG đổi sang SUCCESS
      let txMismatch: any = {
        id: 'tx-q-c',
        orderPaymentId: opQueryA.id,
        merchantTransCode: '261128_QMISMATCH_2003',
        gatewayProvider: GatewayProvider.ZALOPAY,
        transactionType: TransactionType.PREPAY_SHIPPING,
        transactionStatus: TransactionStatus.CANCELLED,
        amount: new Prisma.Decimal(30000),
        failureCode: '-54',
        failureMessage: 'Expired',
        providerMetadata: {},
        orderPayment: { ...opQueryA, paymentStatus: PaymentStatus.UNPAID, shippingPaymentStatus: PaymentStatus.UNPAID, order: { ...state.orderB } },
      };
      (prisma.paymentTransaction as any).findFirst = async () => ({ ...txMismatch });
      (prisma.paymentTransaction as any).update = async ({ data }: any) => {
        txMismatch = { ...txMismatch, ...data };
        return txMismatch;
      };
      (axios as any).post = async () => ({
        data: {
          return_code: 1,
          return_message: 'Success',
          amount: 1000,
        },
      });

      const qResC = await zalopayService.queryOrderStatus('261128_QMISMATCH_2003', custBUser);
      if (
        qResC.success !== false ||
        txMismatch.transactionStatus !== TransactionStatus.CANCELLED ||
        txMismatch.failureCode !== 'NEED_REVIEW'
      ) {
        throw new Error(`Case C query lệch số tiền không chặn đúng: ${JSON.stringify(qResC)} / ${JSON.stringify(txMismatch)}`);
      }

      console.log('   ✅ ĐẠT: Query return_code=1 khôi phục FAILED->SUCCESS (hoặc gắn NEED_REFUND), và chặn sai số tiền (NEED_REVIEW).');
      passed++;
    }

    // ---------------------------------------------------------------------------------
    // KỊCH BẢN 26: Ma trận điều kiện PREPAY_SHIPPING (feePayer × status × shippingPaymentStatus × ON_PICKUP)
    // ---------------------------------------------------------------------------------
    console.log('\n▶️ [Kịch bản 26] Kiểm thử ma trận canPrepayShipping & chặn createPaymentOrder(PREPAY_SHIPPING)...');
    {
      const allOrderStatuses = Object.values(OrderStatus);
      const feePayers = [FeePayer.SENDER, FeePayer.RECEIVER];
      const shipStatuses = [PaymentStatus.UNPAID, PaymentStatus.PAID, PaymentStatus.REFUNDED];

      let matrixChecks = 0;
      for (const fp of feePayers) {
        for (const st of allOrderStatuses) {
          for (const sp of shipStatuses) {
            const mockOrder = {
              status: st,
              payment: {
                feePayer: fp,
                shippingPaymentStatus: sp,
                paymentStatus: sp === PaymentStatus.PAID ? PaymentStatus.PAID : PaymentStatus.UNPAID,
              },
            };
            const expectedAllowed =
              fp === FeePayer.SENDER &&
              sp === PaymentStatus.UNPAID &&
              PREPAY_SHIPPING_ALLOWED_STATUSES.includes(st);

            const actualAllowed = canPrepayShipping(mockOrder);
            if (actualAllowed !== expectedAllowed) {
              throw new Error(
                `[Ma trận PREPAY_SHIPPING sai] feePayer=${fp}, status=${st}, shippingPaymentStatus=${sp}: kỳ vọng ${expectedAllowed}, nhận ${actualAllowed}`
              );
            }
            matrixChecks++;
          }
        }
      }

      // Kiểm tra thêm tổ hợp SENDER + ON_PICKUP: CUSTOMER luôn bị chặn, nhưng DRIVER_AT_PICKUP được phép ở trạng thái lấy hàng
      const onPickupOrder = {
        status: OrderStatus.PICKUP_ASSIGNED,
        payment: {
          feePayer: FeePayer.SENDER,
          shippingPaymentStatus: PaymentStatus.UNPAID,
          paymentStatus: PaymentStatus.UNPAID,
          shippingPaymentTiming: 'ON_PICKUP',
        },
      };
      if (canPrepayShipping(onPickupOrder)) {
        throw new Error('CUSTOMER không được phép PREPAY_SHIPPING cho đơn SENDER + ON_PICKUP');
      }
      if (!evaluatePrepayShippingEligibility(onPickupOrder, 'DRIVER_AT_PICKUP').allowed) {
        throw new Error('DRIVER_AT_PICKUP phải được phép tạo QR cho đơn SENDER + ON_PICKUP đang PICKUP_ASSIGNED');
      }
      for (const st of Object.values(OrderStatus)) {
        const expectedDriverAllowed = DRIVER_AT_PICKUP_PREPAY_ALLOWED_STATUSES.includes(st);
        const actualDriverAllowed = evaluatePrepayShippingEligibility(
          { ...onPickupOrder, status: st },
          'DRIVER_AT_PICKUP'
        ).allowed;
        if (actualDriverAllowed !== expectedDriverAllowed) {
          throw new Error(
            `[DRIVER_AT_PICKUP eligibility sai] status=${st}: kỳ vọng ${expectedDriverAllowed}, nhận ${actualDriverAllowed}`
          );
        }
      }

      // Kiểm tra end-to-end qua zalopayService.createPaymentOrder:
      // 1) Đơn RECEIVER (kể cả chưa giao hay đã DELIVERED) -> BadRequestException
      // 2) Đơn SENDER ở trạng thái không nằm trong allowlist (DELIVERED, CANCELLED, COMPLETED, RETURNED) -> BadRequestException
      const blockedCases: Array<{ label: string; order: any }> = [
        {
          label: 'RECEIVER đang OUT_FOR_DELIVERY',
          order: {
            ...state.orderB,
            status: OrderStatus.OUT_FOR_DELIVERY,
            payment: { ...state.orderB.payment, feePayer: FeePayer.RECEIVER, shippingPaymentStatus: PaymentStatus.UNPAID },
          },
        },
        {
          label: 'RECEIVER đã DELIVERED',
          order: {
            ...state.orderB,
            status: OrderStatus.DELIVERED,
            payment: { ...state.orderB.payment, feePayer: FeePayer.RECEIVER, shippingPaymentStatus: PaymentStatus.UNPAID },
          },
        },
        {
          label: 'SENDER đã DELIVERED',
          order: {
            ...state.orderB,
            status: OrderStatus.DELIVERED,
            payment: { ...state.orderB.payment, feePayer: FeePayer.SENDER, shippingPaymentStatus: PaymentStatus.UNPAID },
          },
        },
        {
          label: 'SENDER đã CANCELLED',
          order: {
            ...state.orderB,
            status: OrderStatus.CANCELLED,
            payment: { ...state.orderB.payment, feePayer: FeePayer.SENDER, shippingPaymentStatus: PaymentStatus.UNPAID },
          },
        },
        {
          label: 'SENDER đã RETURNED',
          order: {
            ...state.orderB,
            status: OrderStatus.RETURNED,
            payment: { ...state.orderB.payment, feePayer: FeePayer.SENDER, shippingPaymentStatus: PaymentStatus.UNPAID },
          },
        },
      ];

      for (const tc of blockedCases) {
        (prisma.order as any).findFirst = async () => tc.order;
        await expectError(
          () =>
            zalopayService.createPaymentOrder({
              orderId: tc.order.id,
              transactionType: TransactionType.PREPAY_SHIPPING,
              user: custB,
            }),
          BadRequestException,
          `createPaymentOrder PREPAY_SHIPPING chặn ${tc.label}`
        );
      }

      console.log(`   ✅ ĐẠT: Khẳng định đủ ${matrixChecks} tổ hợp (feePayer × status × shippingPaymentStatus) + ON_PICKUP + chặn API createPaymentOrder.`);
      passed++;
    }

    // ---------------------------------------------------------------------------------
    // KỊCH BẢN 27: Phase A.1 — Ma trận resolveAndValidateShippingPaymentTiming & enum ShippingPaymentTiming
    // ---------------------------------------------------------------------------------
    console.log('\n▶️ [Kịch bản 27] Kiểm thử ma trận (feePayer × shippingPaymentTiming) & enum ShippingPaymentTiming...');
    {
      const timingMatrix: Array<{
        feePayer: FeePayer;
        requested: ShippingPaymentTiming | undefined;
        expected?: ShippingPaymentTiming;
        shouldThrow?: boolean;
      }> = [
        { feePayer: FeePayer.SENDER, requested: undefined, expected: ShippingPaymentTiming.PREPAID },
        { feePayer: FeePayer.RECEIVER, requested: undefined, expected: ShippingPaymentTiming.ON_DELIVERY },
        { feePayer: FeePayer.SENDER, requested: ShippingPaymentTiming.PREPAID, expected: ShippingPaymentTiming.PREPAID },
        { feePayer: FeePayer.SENDER, requested: ShippingPaymentTiming.ON_PICKUP, expected: ShippingPaymentTiming.ON_PICKUP },
        { feePayer: FeePayer.SENDER, requested: ShippingPaymentTiming.ON_DELIVERY, shouldThrow: true },
        { feePayer: FeePayer.RECEIVER, requested: ShippingPaymentTiming.ON_DELIVERY, expected: ShippingPaymentTiming.ON_DELIVERY },
        { feePayer: FeePayer.RECEIVER, requested: ShippingPaymentTiming.PREPAID, shouldThrow: true },
        { feePayer: FeePayer.RECEIVER, requested: ShippingPaymentTiming.ON_PICKUP, shouldThrow: true },
      ];

      for (const tc of timingMatrix) {
        if (tc.shouldThrow) {
          let threw = false;
          try {
            resolveAndValidateShippingPaymentTiming(tc.feePayer, tc.requested);
          } catch (err) {
            if (err instanceof BadRequestException) threw = true;
          }
          if (!threw) {
            throw new Error(`Kỳ vọng BadRequestException cho (${tc.feePayer}, ${tc.requested})`);
          }
        } else {
          const actual = resolveAndValidateShippingPaymentTiming(tc.feePayer, tc.requested);
          if (actual !== tc.expected) {
            throw new Error(`Sai timing cho (${tc.feePayer}, ${tc.requested}): kỳ vọng ${tc.expected}, nhận ${actual}`);
          }
        }
      }

      if (
        !canPrepayShipping({
          status: OrderStatus.CREATED,
          payment: {
            feePayer: FeePayer.SENDER,
            shippingPaymentTiming: ShippingPaymentTiming.PREPAID,
            shippingPaymentStatus: PaymentStatus.UNPAID,
            paymentStatus: PaymentStatus.UNPAID,
          },
        }) ||
        canPrepayShipping({
          status: OrderStatus.CREATED,
          payment: {
            feePayer: FeePayer.SENDER,
            shippingPaymentTiming: ShippingPaymentTiming.ON_PICKUP,
            shippingPaymentStatus: PaymentStatus.UNPAID,
            paymentStatus: PaymentStatus.UNPAID,
          },
        }) ||
        canPrepayShipping({
          status: OrderStatus.CREATED,
          payment: {
            feePayer: FeePayer.RECEIVER,
            shippingPaymentTiming: ShippingPaymentTiming.ON_DELIVERY,
            shippingPaymentStatus: PaymentStatus.UNPAID,
            paymentStatus: PaymentStatus.UNPAID,
          },
        })
      ) {
        throw new Error('canPrepayShipping xử lý sai enum ShippingPaymentTiming');
      }

      console.log('   ✅ ĐẠT: Đủ 8 tổ hợp (feePayer × shippingPaymentTiming) & canPrepayShipping theo enum thật.');
      passed++;
    }

    // =========================================================================
    // Kịch bản 28: Chuẩn hóa errorCode & thông báo lỗi tiếng Việt tự nhiên
    // =========================================================================
    {
      console.log('▶ Kịch bản 28: Kiểm tra errorCode chuẩn và message không lộ tên biến/trạng thái kỹ thuật...');
      const forbiddenTechTokens = [
        'PREPAY_SHIPPING',
        'OrderPayment',
        'shippingPaymentStatus=',
        'paymentStatus=',
        'ON_PICKUP',
        'RECEIVER',
        'DELIVERED',
        'DRIVER_AT_PICKUP',
      ];
      const assertNoTechTokens = (msg: string, label: string) => {
        for (const token of forbiddenTechTokens) {
          if (msg.includes(token)) {
            throw new Error(`[${label}] Thông báo vẫn chứa chuỗi kỹ thuật "${token}": ${msg}`);
          }
        }
      };

      const cases = [
        {
          label: 'missing_payment',
          res: evaluatePrepayShippingEligibility({ status: OrderStatus.CREATED, payment: null }),
          expectedCode: 'ORDER_PAYMENT_MISSING',
        },
        {
          label: 'already_paid',
          res: evaluatePrepayShippingEligibility({
            status: OrderStatus.CREATED,
            payment: {
              feePayer: FeePayer.SENDER,
              shippingPaymentTiming: ShippingPaymentTiming.PREPAID,
              shippingPaymentStatus: PaymentStatus.PAID,
              paymentStatus: PaymentStatus.PAID,
            },
          }),
          expectedCode: 'SHIPPING_NOT_UNPAID',
        },
        {
          label: 'receiver_pays',
          res: evaluatePrepayShippingEligibility({
            status: OrderStatus.CREATED,
            payment: {
              feePayer: FeePayer.RECEIVER,
              shippingPaymentTiming: ShippingPaymentTiming.ON_DELIVERY,
              shippingPaymentStatus: PaymentStatus.UNPAID,
              paymentStatus: PaymentStatus.UNPAID,
            },
          }),
          expectedCode: 'RECEIVER_PAYS_SHIPPING',
        },
        {
          label: 'on_pickup_customer',
          res: evaluatePrepayShippingEligibility({
            status: OrderStatus.CREATED,
            payment: {
              feePayer: FeePayer.SENDER,
              shippingPaymentTiming: ShippingPaymentTiming.ON_PICKUP,
              shippingPaymentStatus: PaymentStatus.UNPAID,
              paymentStatus: PaymentStatus.UNPAID,
            },
          }),
          expectedCode: 'SHIPPING_PAY_ON_PICKUP_ONLY',
        },
        {
          label: 'invalid_status_customer',
          res: evaluatePrepayShippingEligibility({
            status: OrderStatus.DELIVERED,
            payment: {
              feePayer: FeePayer.SENDER,
              shippingPaymentTiming: ShippingPaymentTiming.PREPAID,
              shippingPaymentStatus: PaymentStatus.UNPAID,
              paymentStatus: PaymentStatus.UNPAID,
            },
          }),
          expectedCode: 'INVALID_ORDER_STATUS_FOR_PREPAY',
        },
        {
          label: 'invalid_pickup_status_driver',
          res: evaluatePrepayShippingEligibility(
            {
              status: OrderStatus.DELIVERED,
              payment: {
                feePayer: FeePayer.SENDER,
                shippingPaymentTiming: ShippingPaymentTiming.ON_PICKUP,
                shippingPaymentStatus: PaymentStatus.UNPAID,
                paymentStatus: PaymentStatus.UNPAID,
              },
            },
            'DRIVER_AT_PICKUP'
          ),
          expectedCode: 'INVALID_PICKUP_STATUS_FOR_QR',
        },
      ];

      for (const c of cases) {
        if (c.res.allowed || c.res.errorCode !== c.expectedCode || !c.res.reason) {
          throw new Error(
            `[${c.label}] Sai errorCode: kỳ vọng ${c.expectedCode}, nhận ${c.res.errorCode} (${c.res.reason})`
          );
        }
        assertNoTechTokens(c.res.reason, c.label);
      }

      // Kiểm tra resolveAndValidateShippingPaymentTiming gắn errorCode và không lộ token kỹ thuật
      try {
        resolveAndValidateShippingPaymentTiming(FeePayer.RECEIVER, ShippingPaymentTiming.PREPAID);
        throw new Error('Kỳ vọng BadRequestException cho RECEIVER + PREPAID');
      } catch (err: any) {
        if (!(err instanceof BadRequestException) || err.errorCode !== 'INVALID_SHIPPING_PAYMENT_TIMING') {
          throw new Error(`Sai errorCode cho timing matrix: ${err?.errorCode}`);
        }
        assertNoTechTokens(err.message, 'timing_matrix');
      }

      console.log('   ✅ ĐẠT: 7/7 trường hợp trả đúng errorCode và thông báo tiếng Việt thân thiện.');
      passed++;
    }
  } finally {
    prisma.order.findFirst = origOrderFindFirst;
    prisma.customer.findUnique = origCustomerFindUnique;
    prisma.staff.findUnique = origStaffFindUnique;
    prisma.routeStop.findFirst = origRouteStopFindFirst;
    prisma.warehouseScan.findFirst = origWarehouseScanFindFirst;
    prisma.paymentTransaction.findFirst = origPaymentTxFindFirst;
    prisma.paymentTransaction.update = origPaymentTxUpdate;
    prisma.paymentTransaction.updateMany = origPaymentTxUpdateMany;
    prisma.codRemittance.findUnique = origCodRemittanceFindUnique;
    (prisma as any).$transaction = origTransaction;
    (axios as any).post = origAxiosPost;
  }

  return passed;
}

if (require.main === module) {
  runMockedPaymentAndCodUnitScenarios()
    .then((count) => {
      console.log(`\n🎉 UNIT TEST MOCKED SCENARIOS PASSED: ${count}/14`);
      process.exit(0);
    })
    .catch((err) => {
      console.error('❌ UNIT TEST FAILED:', err);
      process.exit(1);
    });
}
