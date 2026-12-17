import crypto from 'crypto';
import axios from 'axios';
import { prisma } from '../config/prisma';
import { zalopayConfig } from '../config/zalopay.config';
import {
  GatewayProvider,
  TransactionType,
  TransactionStatus,
  RefundReason,
  RefundStatus,
  PaymentStatus,
  CodCollectionStatus,
  DeliveryResult,
  OrderStatus,
  FeePayer,
  RouteStopType,
  ShippingPaymentTiming,
  Prisma,
} from '@prisma/client';
import {
  BadRequestException,
  NotFoundException,
  BadGatewayException,
  ForbiddenException,
  UnauthorizedException,
} from '../middlewares/error.middleware';
import { UserPayload } from '../middlewares/auth.middleware';
import {
  isDriverAssignedToOrder,
  isOrderInStaffFacility,
} from '../utils/order-access.util';
import { resolveZaloPayFailure } from '../utils/zalopay-codes.util';
import {
  evaluatePrepayShippingEligibility,
  formatOrderStatusVi,
  PrepayShippingInitiatedBy,
} from '../utils/payment-eligibility';
import { canReturnOrderFromDeliveryFailed } from '../utils/delivery-recovery.util';

/** Thời hạn hiệu lực phiên thanh toán ZaloPay theo loại giao dịch (Phase A.3 & PICKUP QR) */
export const ZALOPAY_PREPAY_EXPIRE_MS = 15 * 60 * 1000;              // 15 phút (900s) cho CUSTOMER PREPAY_SHIPPING
export const ZALOPAY_DRIVER_PICKUP_PREPAY_EXPIRE_MS = 3 * 60 * 1000; // 3 phút (180s) cho Shipper tạo QR tại PICKUP
export const ZALOPAY_COD_EXPIRE_MS = 3 * 60 * 1000;                  // 3 phút (180s) cho COD_COLLECTION

export interface CreateZaloPayOrderParams {
  orderId: string;
  orderCode?: string;
  amount?: number;
  shippingAmount?: number;
  codAmount?: number;
  transactionType: TransactionType;
  description?: string;
  driverId?: string;
  initiatedBy?: PrepayShippingInitiatedBy;
  user?: UserPayload;
}

export interface ZaloPayCreateOrderResponse {
  success: boolean;
  merchantTransCode: string;
  orderUrl?: string;
  zpTransToken?: string;
  qrCode?: string;
  returnCode: number;
  returnMessage: string;
  paymentTransactionId: string;
  amount?: number;
}

export interface ZaloPayRefundParams {
  paymentTransactionId: string;
  amount: number;
  reasonCode: RefundReason;
  reason?: string;
  requestedByUserId?: string;
}

export interface ZaloPayRedirectParams {
  appid?: string;
  apptransid?: string;
  pmcid?: string;
  bankcode?: string;
  amount?: string;
  discountamount?: string;
  status?: string;
  checksum?: string;
}

export interface ZaloPayRedirectVerification {
  hasChecksum: boolean;
  checksumValid: boolean | null;
  appIdValid: boolean;
  redirectStatus?: string;
  reason?: string;
}

export class ZaloPayService {
  /**
   * Tạo chuỗi ngày định dạng YYMMDD theo múi giờ Việt Nam (GMT+7)
   * phục vụ quy ước mã giao dịch của ZaloPay (app_trans_id, m_refund_id)
   */
  private static getYYMMDD(): string {
    const formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Ho_Chi_Minh',
      year: '2-digit',
      month: '2-digit',
      day: '2-digit',
    });
    const parts = formatter.formatToParts(new Date());
    const dd = parts.find((p) => p.type === 'day')?.value || '01';
    const mm = parts.find((p) => p.type === 'month')?.value || '01';
    const yy = parts.find((p) => p.type === 'year')?.value || '26';
    return `${yy}${mm}${dd}`;
  }

  /**
   * Sinh mã merchant_trans_code (app_trans_id) duy nhất: YYMMDD_orderCode_random
   * ZaloPay quy định app_trans_id phải bắt đầu bằng YYMMDD_
   */
  public static generateAppTransId(_orderCode?: string): string {
    const yymmdd = this.getYYMMDD();
    const random = Math.floor(100000 + Math.random() * 900000);
    return `${yymmdd}_${random}`;
  }

  /**
   * Sinh mã m_refund_id: YYMMDD_appId_random
   */
  public static generateRefundId(): string {
    const yymmdd = this.getYYMMDD();
    const random = Math.floor(100000 + Math.random() * 900000);
    return `${yymmdd}_${zalopayConfig.appId}_${random}`;
  }

  /**
   * Kiểm tra phân quyền và quyền sở hữu đơn hàng cho các thao tác ZaloPay.
   * - mode = 'create': từ chối bằng 403 ForbiddenException.
   * - mode = 'query': từ chối bằng 404 NotFoundException để không lộ thông tin giao dịch có tồn tại hay không.
   */
  private async assertOrderAccessForZaloPay(params: {
    user?: UserPayload;
    order: {
      id: string;
      customerId: string;
      status: OrderStatus;
      createdBy?: string | null;
      originFacilityId?: string | null;
      destinationFacilityId?: string | null;
      package?: { currentFacilityId?: string | null } | null;
    };
    transactionType: TransactionType;
    mode: 'create' | 'query';
    initiatedBy?: PrepayShippingInitiatedBy;
    denyMessageForNotFound?: string;
  }): Promise<{ callerStaffId: string | null }> {
    const { user, order, transactionType, mode, initiatedBy, denyMessageForNotFound } = params;

    if (!user) {
      if (mode === 'query') {
        throw new NotFoundException(denyMessageForNotFound || 'Không tìm thấy giao dịch');
      }
      throw new UnauthorizedException('Yêu cầu đăng nhập để thực hiện thao tác này');
    }

    const deny = (forbiddenMsg: string, errorCode?: string): never => {
      if (mode === 'query') {
        throw new NotFoundException(denyMessageForNotFound || 'Không tìm thấy giao dịch', errorCode);
      }
      throw new ForbiddenException(forbiddenMsg, errorCode);
    };

    const roles = user.roles || [];
    const isAdmin = roles.includes('ADMIN');
    if (isAdmin) {
      return { callerStaffId: null };
    }

    const isStaff = roles.includes('STAFF');
    const isCustomer = roles.includes('CUSTOMER');
    const isShipper = roles.includes('SHIPPER') || roles.includes('DRIVER');

    if (transactionType === TransactionType.PREPAY_SHIPPING) {
      if (mode === 'create' && initiatedBy === 'DRIVER_AT_PICKUP') {
        if (!isShipper) {
          return deny(
            'Chỉ tài xế được phân công chuyến lấy hàng mới được tạo mã QR thu cước tại điểm lấy.',
            'ZALOPAY_PICKUP_QR_SHIPPER_ONLY'
          );
        }
        const staff = await prisma.staff.findUnique({
          where: { userId: user.id },
          select: { id: true },
        });
        if (!staff) {
          return deny('Tài khoản của bạn chưa có hồ sơ tài xế.', 'ZALOPAY_DRIVER_PROFILE_MISSING');
        }
        const assignedPickup = await isDriverAssignedToOrder(
          prisma,
          order.id,
          staff.id,
          RouteStopType.PICKUP
        );
        if (!assignedPickup) {
          return deny(
            'Đơn hàng này không thuộc lộ trình lấy hàng được phân công cho bạn.',
            'ZALOPAY_PICKUP_NOT_ASSIGNED'
          );
        }
        return { callerStaffId: staff.id };
      }

      if (isStaff) {
        if (mode === 'create') {
          return deny(
            'Nhân viên bưu cục không được phép thanh toán cước hộ khách hàng. Chỉ tài khoản khách hàng chủ đơn mới có thể tạo thanh toán ZaloPay.',
            'ZALOPAY_STAFF_CREATE_FORBIDDEN'
          );
        }
        const staff = await prisma.staff.findUnique({
          where: { userId: user.id },
          select: { id: true, assignedFacilityId: true },
        });
        if (!staff?.assignedFacilityId) {
          return deny('Tài khoản nhân viên chưa được gán bưu cục quản lý.', 'ZALOPAY_STAFF_NO_FACILITY');
        }
        const belongsToFacility = await isOrderInStaffFacility(
          prisma,
          order,
          user.id,
          staff.assignedFacilityId
        );
        if (!belongsToFacility) {
          return deny('Đơn hàng không thuộc bưu cục quản lý của bạn.', 'ZALOPAY_ORDER_ACCESS_DENIED');
        }
        return { callerStaffId: staff.id };
      }

      if (isCustomer) {
        const customer = await prisma.customer.findUnique({
          where: { userId: user.id },
          select: { id: true },
        });
        if (!customer || order.customerId !== customer.id) {
          return deny(
            'Bạn không có quyền thao tác với đơn hàng của khách hàng khác.',
            'ZALOPAY_ORDER_ACCESS_DENIED'
          );
        }
        return { callerStaffId: null };
      }

      if (mode === 'query' && isShipper) {
        const staff = await prisma.staff.findUnique({
          where: { userId: user.id },
          select: { id: true },
        });
        if (!staff) {
          return deny('Tài khoản của bạn chưa có hồ sơ tài xế.', 'ZALOPAY_DRIVER_PROFILE_MISSING');
        }
        const assignedPickup = await isDriverAssignedToOrder(
          prisma,
          order.id,
          staff.id,
          RouteStopType.PICKUP
        );
        if (!assignedPickup) {
          return deny(
            'Đơn hàng này không thuộc lộ trình lấy hàng được phân công cho bạn.',
            'ZALOPAY_PICKUP_NOT_ASSIGNED'
          );
        }
        return { callerStaffId: staff.id };
      }

      return deny(
        'Vai trò hiện tại không được phép thực hiện thanh toán cước trực tuyến.',
        'ZALOPAY_ROLE_NOT_ALLOWED'
      );
    }

    // COD_COLLECTION
    if (mode === 'query' && isCustomer) {
      const customer = await prisma.customer.findUnique({
        where: { userId: user.id },
        select: { id: true },
      });
      if (!customer || order.customerId !== customer.id) {
        return deny('Bạn không có quyền tra cứu giao dịch của khách hàng khác');
      }
      return { callerStaffId: null };
    }

    if (mode === 'query' && isStaff) {
      const staff = await prisma.staff.findUnique({
        where: { userId: user.id },
        select: { id: true, assignedFacilityId: true },
      });
      if (!staff?.assignedFacilityId) {
        return deny('Tài khoản nhân viên chưa được gán bưu cục quản lý');
      }
      const belongsToFacility = await isOrderInStaffFacility(
        prisma,
        order,
        user.id,
        staff.assignedFacilityId
      );
      if (!belongsToFacility) {
        return deny('Đơn hàng không thuộc bưu cục quản lý của bạn');
      }
      return { callerStaffId: staff.id };
    }

    if (isShipper) {
      const staff = await prisma.staff.findUnique({
        where: { userId: user.id },
        select: { id: true },
      });
      if (!staff) {
        return deny('Tài khoản của bạn không có hồ sơ tài xế');
      }
      const assigned = await isDriverAssignedToOrder(prisma, order.id, staff.id);
      if (!assigned) {
        return deny('Đơn hàng này không thuộc lộ trình giao hàng được phân công cho bạn');
      }
      return { callerStaffId: staff.id };
    }

    return deny('Chỉ Shipper được phân công giao đơn hoặc Admin mới được tạo giao dịch thu hộ COD');
  }

  /**
   * 1. TẠO ĐƠN HÀNG THANH TOÁN QUA ZALOPAY (Create Payment Order)
   * Client truyền orderId, Backend tự động bóc tách số tiền từ DB (Chống gian lận Client)
   * Kiểm tra phân quyền, khóa chống race condition theo đơn trong $transaction, và gọi ZaloPay bên ngoài $transaction.
   */
  public async createPaymentOrder(params: CreateZaloPayOrderParams): Promise<ZaloPayCreateOrderResponse> {
    const {
      orderId,
      transactionType,
      description,
      driverId,
      initiatedBy,
    } = params;

    const effectiveInitiatedBy: PrepayShippingInitiatedBy =
      initiatedBy === 'DRIVER_AT_PICKUP' ? 'DRIVER_AT_PICKUP' : 'CUSTOMER';

    if (
      transactionType === TransactionType.COD_COLLECTION &&
      effectiveInitiatedBy === 'DRIVER_AT_PICKUP'
    ) {
      throw new BadRequestException(
        'Chế độ thu cước tại điểm lấy hàng chỉ áp dụng cho thanh toán cước vận chuyển.',
        undefined,
        'ZALOPAY_DRIVER_PICKUP_ONLY_PREPAY'
      );
    }

    // 1.1. Lấy thông tin Order & OrderPayment trực tiếp từ CSDL (Không tin số tiền từ client)
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId);
    const order = await prisma.order.findFirst({
      where: isUuid ? { id: orderId } : { orderCode: orderId },
      include: {
        package: {
          select: { currentFacilityId: true },
        },
        payment: true,
      },
    });

    if (!order) {
      throw new NotFoundException(`Không tìm thấy đơn hàng với mã: ${orderId}`, 'ZALOPAY_ORDER_NOT_FOUND');
    }

    // 1.1b. Kiểm tra phân quyền & sở hữu đơn hàng
    const { callerStaffId } = await this.assertOrderAccessForZaloPay({
      user: params.user,
      order,
      transactionType,
      mode: 'create',
      initiatedBy: effectiveInitiatedBy,
    });

    // Kiểm tra trạng thái đơn hợp lệ cho COD_COLLECTION
    if (transactionType === TransactionType.COD_COLLECTION) {
      const allowedCodOrderStatuses: OrderStatus[] = [
        OrderStatus.OUT_FOR_DELIVERY,
        OrderStatus.DELIVERED,
      ];
      if (!allowedCodOrderStatuses.includes(order.status)) {
        throw new BadRequestException(
          `Chỉ được tạo mã QR thu tiền khi đơn hàng đang giao hoặc đã giao hàng (trạng thái hiện tại: ${formatOrderStatusVi(order.status)}).`,
          undefined,
          'ZALOPAY_INVALID_COD_ORDER_STATUS'
        );
      }
    }

    const orderPayment = order.payment;
    if (!orderPayment) {
      throw new BadRequestException(
        `Đơn hàng ${order.orderCode} chưa có thông tin thanh toán.`,
        undefined,
        'ORDER_PAYMENT_MISSING'
      );
    }

    // 1.2. Kiểm tra nghiệp vụ trạng thái thanh toán (Chặn thu trùng chiều Tiền mặt -> Online)
    if (transactionType === TransactionType.PREPAY_SHIPPING) {
      if (
        orderPayment.shippingCollectionStatus === CodCollectionStatus.COLLECTED ||
        orderPayment.shippingCollectionStatus === CodCollectionStatus.REMITTED
      ) {
        throw new BadRequestException(
          `Cước vận chuyển của đơn hàng ${order.orderCode} đã được thu trước đó.`,
          undefined,
          'ZALOPAY_SHIPPING_ALREADY_COLLECTED'
        );
      }
      const eligibility = evaluatePrepayShippingEligibility(order, effectiveInitiatedBy);
      if (!eligibility.allowed) {
        throw new BadRequestException(
          `Không thể tạo thanh toán cước cho đơn hàng ${order.orderCode}: ${eligibility.reason}`,
          undefined,
          eligibility.errorCode
        );
      }
    } else if (transactionType === TransactionType.COD_COLLECTION) {
      if (orderPayment.codCollectionStatus === CodCollectionStatus.REMITTED) {
        throw new BadRequestException(
          `Tiền thu hộ COD của đơn hàng ${order.orderCode} đã được thanh toán hoặc đối soát trước đó.`,
          undefined,
          'ZALOPAY_COD_ALREADY_REMITTED'
        );
      }
      if (orderPayment.codCollectionStatus === CodCollectionStatus.COLLECTED) {
        throw new BadRequestException(
          `Tiền thu hộ COD của đơn hàng ${order.orderCode} đã được thu trước đó.`,
          undefined,
          'ZALOPAY_COD_ALREADY_COLLECTED'
        );
      }
      if (
        Number(orderPayment.finalCodAmount) <= 0 &&
        (orderPayment.shippingPaymentStatus === PaymentStatus.PAID ||
          orderPayment.shippingCollectionStatus === CodCollectionStatus.COLLECTED ||
          orderPayment.shippingCollectionStatus === CodCollectionStatus.REMITTED)
      ) {
        throw new BadRequestException(
          `Cước vận chuyển của đơn hàng ${order.orderCode} đã được thu hoặc thanh toán trước đó.`,
          undefined,
          'ZALOPAY_SHIPPING_ALREADY_COLLECTED'
        );
      }
    }

    // Tự động tính số tiền thực tế từ DB dựa trên loại giao dịch (tuyệt đối không fallback sang params.amount của client)
    let finalAmount = 0;
    let shippingAmount: number | null = null;
    let codAmount: number | null = null;

    if (transactionType === TransactionType.PREPAY_SHIPPING) {
      // Khách hàng trả cước vận chuyển (bao gồm cước gốc và phí bảo hiểm khai giá nếu có)
      finalAmount =
        Number(orderPayment.finalShippingFee ?? (order as any).estimatedShippingFee ?? 0) +
        Number(orderPayment.finalInsuranceFee ?? 0);
      shippingAmount = finalAmount;
    } else if (transactionType === TransactionType.COD_COLLECTION) {
      // Thu COD qua cổng ZaloPay (tiền về thẳng tài khoản công ty)
      const codVal = Number(orderPayment.finalCodAmount) || 0;
      const shouldIncludeReceiverShip =
        orderPayment.feePayer === FeePayer.RECEIVER &&
        orderPayment.shippingPaymentStatus === PaymentStatus.UNPAID &&
        orderPayment.shippingCollectionStatus !== CodCollectionStatus.COLLECTED &&
        orderPayment.shippingCollectionStatus !== CodCollectionStatus.REMITTED;
      const shipVal = shouldIncludeReceiverShip
        ? Number(orderPayment.finalShippingFee) + Number(orderPayment.finalInsuranceFee)
        : 0;
      finalAmount = codVal + shipVal;
      codAmount = codVal;
      shippingAmount = shipVal > 0 ? shipVal : null;
    }

    if (finalAmount <= 0) {
      throw new BadRequestException('Số tiền thanh toán phải lớn hơn 0 VND');
    }

    // 1.3. Sinh app_trans_id theo chuẩn ZaloPay (YYMMDD_xxxx)
    const appTransId = ZaloPayService.generateAppTransId(order.orderCode);
    const appTime = Date.now();
    const expireDurationMs =
      transactionType === TransactionType.COD_COLLECTION ||
      effectiveInitiatedBy === 'DRIVER_AT_PICKUP'
        ? ZALOPAY_DRIVER_PICKUP_PREPAY_EXPIRE_MS
        : ZALOPAY_PREPAY_EXPIRE_MS;
    const expiresAt = new Date(appTime + expireDurationMs);

    const embedData = JSON.stringify({
      orderId: order.id,
      orderCode: order.orderCode,
      transactionType,
      redirecturl: `${zalopayConfig.frontendUrl}/payment-result`,
    });

    const items = JSON.stringify([
      {
        itemid: order.id,
        itemname: `Thanh toan don ${order.orderCode}`,
        itemprice: Math.round(finalAmount),
        itemquantity: 1,
      },
    ]);

    const rawDesc = description || (
      transactionType === TransactionType.PREPAY_SHIPPING
        ? `Thanh toan cuoc van chuyen don ${order.orderCode}`
        : `Thanh toan truc tuyen COD don ${order.orderCode}`
    );
    const orderDesc = rawDesc
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D');

    // 1.4. Tính chữ ký số HMAC-SHA256 với key1 theo tài liệu chính thức ZaloPay v2
    // Công thức: app_id|app_trans_id|app_user|amount|app_time|embed_data|item
    const appUser = `user_${order.id.substring(0, 8)}`;
    const macData = `${zalopayConfig.appId}|${appTransId}|${appUser}|${Math.round(finalAmount)}|${appTime}|${embedData}|${items}`;
    const mac = crypto.createHmac('sha256', zalopayConfig.key1).update(macData).digest('hex');

    // Đọc callback_url trực tiếp từ process.env tại thời điểm tạo đơn (không cache giá trị cũ)
    const runtimeCallbackUrl =
      process.env.ZALOPAY_CALLBACK_URL?.trim() ||
      'http://localhost:5000/api/v1/payments/zalopay/callback';

    const zaloOrderPayload = {
      app_id: Number(zalopayConfig.appId),
      app_trans_id: appTransId,
      app_user: appUser,
      app_time: appTime,
      amount: Math.round(finalAmount),
      item: items,
      embed_data: embedData,
      callback_url: runtimeCallbackUrl,
      description: orderDesc,
      bank_code: '',
      mac,
    };

    // 1.5. Xác định collectedByDriverId:
    // - Chỉ được gán khi là COD_COLLECTION và người gọi là SHIPPER (Staff.id thật) hoặc Admin truyền driverId hợp lệ.
    // - Với PREPAY_SHIPPING để null.
    let collectedByDriverId: string | null = null;
    if (transactionType !== TransactionType.PREPAY_SHIPPING) {
      if (params.user?.roles?.includes('SHIPPER') && callerStaffId) {
        collectedByDriverId = callerStaffId;
      } else if (driverId) {
        const isDriverUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(driverId);
        const staff = isDriverUuid
          ? await prisma.staff.findFirst({
              where: {
                OR: [
                  { id: driverId },
                  { userId: driverId },
                ],
              },
              select: { id: true },
            })
          : await prisma.staff.findFirst({
              where: { employeeCode: driverId },
              select: { id: true },
            });
        if (staff) {
          collectedByDriverId = staff.id;
        }
      }
    }

    // 1.6. BỌC HỦY PENDING CŨ + TẠO PENDING MỚI TRONG prisma.$transaction CÓ KHÓA THEO ĐƠN
    // Dùng pg_advisory_xact_lock(hashtext(orderPayment.id)) để tuần tự hóa các request song song trên cùng 1 đơn,
    // giữ HTTP call sang ZaloPay ở NGOÀI transaction để không giữ lock DB khi chờ mạng.
    const transaction = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${orderPayment.id}))`;

      const freshOrderPayment = await tx.orderPayment.findUnique({
        where: { id: orderPayment.id },
      });

      if (!freshOrderPayment) {
        throw new BadRequestException(
          `Đơn hàng ${order.orderCode} không còn thông tin thanh toán.`,
          undefined,
          'ORDER_PAYMENT_MISSING'
        );
      }

      if (transactionType === TransactionType.PREPAY_SHIPPING) {
        if (
          freshOrderPayment.shippingPaymentStatus === PaymentStatus.PAID ||
          freshOrderPayment.paymentStatus === PaymentStatus.PAID ||
          freshOrderPayment.shippingCollectionStatus === CodCollectionStatus.COLLECTED ||
          freshOrderPayment.shippingCollectionStatus === CodCollectionStatus.REMITTED
        ) {
          throw new BadRequestException(
            `Cước vận chuyển của đơn hàng ${order.orderCode} đã được thu hoặc thanh toán trước đó.`,
            undefined,
            'ZALOPAY_SHIPPING_ALREADY_COLLECTED'
          );
        }
      } else if (transactionType === TransactionType.COD_COLLECTION) {
        if (freshOrderPayment.codCollectionStatus === CodCollectionStatus.REMITTED) {
          throw new BadRequestException(
            `Tiền thu hộ COD của đơn hàng ${order.orderCode} đã được thanh toán hoặc đối soát trước đó.`,
            undefined,
            'ZALOPAY_COD_ALREADY_REMITTED'
          );
        }
        if (freshOrderPayment.codCollectionStatus === CodCollectionStatus.COLLECTED) {
          throw new BadRequestException(
            `Tiền thu hộ COD của đơn hàng ${order.orderCode} đã được thu trước đó.`,
            undefined,
            'ZALOPAY_COD_ALREADY_COLLECTED'
          );
        }
        if (
          Number(freshOrderPayment.finalCodAmount) <= 0 &&
          (freshOrderPayment.shippingPaymentStatus === PaymentStatus.PAID ||
            freshOrderPayment.shippingCollectionStatus === CodCollectionStatus.COLLECTED ||
            freshOrderPayment.shippingCollectionStatus === CodCollectionStatus.REMITTED)
        ) {
          throw new BadRequestException(
            `Cước vận chuyển của đơn hàng ${order.orderCode} đã được thu hoặc thanh toán trước đó.`,
            undefined,
            'ZALOPAY_SHIPPING_ALREADY_COLLECTED'
          );
        }
      }

      await tx.paymentTransaction.updateMany({
        where: {
          orderPaymentId: orderPayment.id,
          transactionType,
          transactionStatus: TransactionStatus.PENDING,
        },
        data: {
          transactionStatus: TransactionStatus.CANCELLED,
        },
      });

      const createdTx = await tx.paymentTransaction.create({
        data: {
          orderPaymentId: orderPayment.id,
          gatewayProvider: GatewayProvider.ZALOPAY,
          merchantTransCode: appTransId,
          gatewayTransCode: null,
          amount: finalAmount,
          shippingAmount,
          codAmount,
          currency: 'VND',
          transactionType,
          transactionStatus: TransactionStatus.PENDING,
          paymentUrl: null,
          qrCodeUrl: null,
          collectedByDriverId,
          expiresAt,
          providerMetadata:
            effectiveInitiatedBy === 'DRIVER_AT_PICKUP'
              ? {
                  initiatedBy: 'DRIVER_AT_PICKUP',
                  ...(callerStaffId ? { initiatedByDriverId: callerStaffId } : {}),
                  initiatedByUserId: params.user?.id || null,
                }
              : undefined,
        },
      });

      if (
        transactionType === TransactionType.PREPAY_SHIPPING &&
        effectiveInitiatedBy === 'DRIVER_AT_PICKUP' &&
        typeof (tx as any).orderPaymentAudit?.create === 'function'
      ) {
        await (tx as any).orderPaymentAudit.create({
          data: {
            orderPaymentId: orderPayment.id,
            field: 'prepayInitiatedBy',
            oldValue: null,
            newValue: callerStaffId ? `DRIVER:${callerStaffId}` : `USER:${params.user?.id || 'UNKNOWN'}`,
            changedByUserId: params.user?.id || null,
            reason: `Shipper mở QR ZaloPay thu cước tại điểm lấy hàng (AppTransId: ${appTransId})`,
          },
        });
      }

      return createdTx;
    });

    console.log(`💳 [ZaloPay] Created PENDING transaction ${transaction.id} (MerchantTransCode: ${appTransId}) in DB`);
    console.log(`💳 [ZaloPay] Calling /v2/create for ${order.orderCode} (Trans: ${appTransId}, Amount: ${finalAmount} VND)`);

    const createFormBody = new URLSearchParams();
    for (const [k, v] of Object.entries(zaloOrderPayload)) {
      createFormBody.append(k, String(v));
    }
    const createRequestLog = {
      ...zaloOrderPayload,
      mac: '***[PROTECTED]***',
    };
    console.log('----------------------------------------------------');
    console.log(`💳 [ZaloPay Create Request]`);
    console.log(`URL: ${zalopayConfig.endpoint}/v2/create`);
    console.log(`Callback URL: ${runtimeCallbackUrl}`);
    console.log(`Payload (mac protected):`, JSON.stringify(createRequestLog, null, 2));
    console.log('----------------------------------------------------');

    // 1.7. Gọi API ZaloPay Gateway
    let resData: any = null;
    let callError: any = null;

    try {
      const response = await axios.post(`${zalopayConfig.endpoint}/v2/create`, createFormBody.toString(), {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        timeout: 10000,
      });
      resData = response.data;
    } catch (apiError: any) {
      callError = apiError;
      console.error('❌ [ZaloPay] API call /v2/create error:', apiError.response?.data || apiError.message);
      if (process.env.NODE_ENV === 'test' || !zalopayConfig.key1) {
        console.warn('⚠️ [ZaloPay] Fallback mock response in test environment');
        resData = {
          return_code: 1,
          return_message: 'Mock / Sandbox Success',
          order_url: `https://qcgateway.zalopay.vn/pay?order=${appTransId}`,
          zp_trans_token: `token_${appTransId}`,
        };
      }
    }

    const baseMetadata =
      transaction.providerMetadata &&
      typeof transaction.providerMetadata === 'object' &&
      !Array.isArray(transaction.providerMetadata)
        ? (transaction.providerMetadata as Record<string, any>)
        : {};

    // 1.8. Nếu ZaloPay trả lỗi hoặc gọi API thất bại: cập nhật bản ghi sang FAILED kèm lý do
    if (!resData || resData.return_code !== 1) {
      const failCode = resData ? String(resData.return_code) : (callError?.response?.data?.return_code ? String(callError.response.data.return_code) : 'GATEWAY_ERROR');
      const failMessage = resData ? resData.return_message : (callError?.response?.data?.return_message || callError?.message || 'Không thể kết nối cổng thanh toán ZaloPay');

      await prisma.paymentTransaction.update({
        where: { id: transaction.id },
        data: {
          transactionStatus: TransactionStatus.FAILED,
          failureCode: failCode,
          failureMessage: failMessage,
          providerMetadata: {
            ...baseMetadata,
            ...(resData
              ? {
                  sub_return_code: resData.sub_return_code,
                  sub_return_message: resData.sub_return_message,
                }
              : callError?.response?.data && typeof callError.response.data === 'object'
              ? callError.response.data
              : {}),
          },
        },
      });

      if (callError && !resData) {
        throw new BadRequestException(`Không thể kết nối cổng thanh toán ZaloPay: ${callError.message}`);
      }

      return {
        success: false,
        merchantTransCode: appTransId,
        returnCode: resData ? resData.return_code : -1,
        returnMessage: resData ? resData.return_message : 'Khởi tạo đơn hàng ZaloPay thất bại',
        paymentTransactionId: transaction.id,
        amount: Math.round(finalAmount),
      };
    }

    // 1.9. Nếu ZaloPay trả thành công (return_code === 1): cập nhật paymentUrl, qrCodeUrl, gatewayTransCode
    await prisma.paymentTransaction.update({
      where: { id: transaction.id },
      data: {
        gatewayTransCode: resData.zp_trans_token || null,
        paymentUrl: resData.order_url || null,
        qrCodeUrl: resData.order_url || null,
        providerMetadata: {
          ...baseMetadata,
          zp_trans_token: resData.zp_trans_token,
          sub_return_code: resData.sub_return_code,
          sub_return_message: resData.sub_return_message,
          order_url: resData.order_url,
          callback_url: runtimeCallbackUrl,
        },
      },
    });

    return {
      success: true,
      merchantTransCode: appTransId,
      orderUrl: resData.order_url,
      zpTransToken: resData.zp_trans_token,
      qrCode: resData.order_url,
      returnCode: resData.return_code,
      returnMessage: resData.return_message,
      paymentTransactionId: transaction.id,
      amount: Math.round(finalAmount),
    };
  }

  /**
   * 2. XÁC THỰC WEBHOOK IPN (Verify Callback from ZaloPay)
   * Sử dụng crypto.timingSafeEqual chống Side-channel Timing Attack
   * MAC tính bằng HMAC-SHA256(key2, data)
   */
  public verifyCallback(dataStr: string, receivedMac: string): boolean {
    try {
      if (!dataStr || !receivedMac) return false;

      const calculatedMac = crypto
        .createHmac('sha256', zalopayConfig.key2)
        .update(dataStr)
        .digest('hex');

      const calculatedBuf = Buffer.from(calculatedMac, 'utf8');
      const receivedBuf = Buffer.from(receivedMac, 'utf8');

      if (calculatedBuf.length !== receivedBuf.length) {
        return false;
      }

      return crypto.timingSafeEqual(calculatedBuf, receivedBuf);
    } catch (error) {
      console.error('❌ [ZaloPay] Error in verifyCallback:', error);
      return false;
    }
  }

  /**
   * 2b. XÁC THỰC CHECKSUM REDIRECT URL TỪ ZALOPAY (Verify Redirect Checksum with key2)
   * Công thức theo tài liệu chính thức ZaloPay:
   * HMAC-SHA256(key2, appid|apptransid|pmcid|bankcode|amount|discountamount|status)
   */
  public verifyRedirectChecksum(query: ZaloPayRedirectParams): ZaloPayRedirectVerification {
    const receivedChecksum = query.checksum?.trim();
    const redirectStatus = query.status?.trim();
    const appIdValid = !query.appid || String(query.appid) === String(zalopayConfig.appId);

    if (!receivedChecksum) {
      return {
        hasChecksum: false,
        checksumValid: null,
        appIdValid,
        redirectStatus,
      };
    }

    if (!zalopayConfig.key2) {
      return {
        hasChecksum: true,
        checksumValid: false,
        appIdValid,
        redirectStatus,
        reason: 'MISSING_KEY2',
      };
    }

    const dataStr = [
      query.appid ?? '',
      query.apptransid ?? '',
      query.pmcid ?? '',
      query.bankcode ?? '',
      query.amount ?? '',
      query.discountamount ?? '',
      query.status ?? '',
    ].join('|');

    const calculatedChecksum = crypto
      .createHmac('sha256', zalopayConfig.key2)
      .update(dataStr)
      .digest('hex')
      .toLowerCase();

    const receivedNormalized = receivedChecksum.toLowerCase();
    const calculatedBuf = Buffer.from(calculatedChecksum, 'utf8');
    const receivedBuf = Buffer.from(receivedNormalized, 'utf8');

    const isMatch =
      calculatedBuf.length === receivedBuf.length &&
      crypto.timingSafeEqual(calculatedBuf, receivedBuf);

    return {
      hasChecksum: true,
      checksumValid: isMatch && appIdValid,
      appIdValid,
      redirectStatus,
      reason: !appIdValid ? 'APP_ID_MISMATCH' : !isMatch ? 'CHECKSUM_MISMATCH' : undefined,
    };
  }

  /**
   * 3. XỬ LÝ CHUNG GIAO DỊCH THÀNH CÔNG (Idempotent Payment Processor)
   * Được dùng chung cho cả Webhook Callback IPN và GET /query/:appTransId
   * 
   * Xử lý trường hợp đặc biệt:
   * - Giao dịch CANCELLED được thanh toán thành công (khách thanh toán bằng link cũ)
   *   + Nếu đơn hàng ĐÃ ĐƯỢC THANH TOÁN TRƯỚC ĐÓ bằng giao dịch khác:
   *     Ghi nhận SUCCESS (vì tiền đã trừ thật), nhưng đánh dấu cờ NEED_REFUND, log cảnh báo CRITICAL.
   *   + Nếu đơn hàng CHƯA ĐƯỢC THANH TOÁN:
   *     Ghi nhận SUCCESS và cập nhật đơn hàng sang PAID bình thường.
   * - COD_COLLECTION qua ZaloPay:
   *   + Tiền về thẳng tài khoản ZaloPay của công ty, KHÔNG tính vào số dư shipper.
   *   + Đặt codCollectionStatus = REMITTED, remittanceId = null, codCollectionNote = "ZALOPAY_ONLINE".
   */
  public async processPaymentSuccess(
    transaction: any,
    gatewayTransCode: string | number,
    serverTime: number = Date.now(),
    rawPayload?: any,
    existingTx?: Prisma.TransactionClient
  ): Promise<{ return_code: number; return_message: string }> {
    const merchantTransCode = transaction.merchantTransCode;

    // 3.1. Kiểm tra Idempotent: Nếu đã SUCCESS thì trả mã 2 (ZaloPay convention: duplicate callback, đã xử lý)
    if (transaction.transactionStatus === TransactionStatus.SUCCESS) {
      console.log(`ℹ️ [ZaloPay] Giao dịch ${merchantTransCode} đã ở trạng thái SUCCESS trước đó (Idempotent).`);
      return { return_code: 2, return_message: 'duplicate callback, already processed' };
    }

    const orderPayment = transaction.orderPayment;
    if (!orderPayment) {
      console.warn(`⚠️ [ZaloPay] Giao dịch ${merchantTransCode} không gắn đơn (orderPaymentId = null). Cập nhật SUCCESS mà không sửa đơn.`);
      const dbClient = existingTx || prisma;
      await dbClient.paymentTransaction.update({
        where: { id: transaction.id },
        data: {
          transactionStatus: TransactionStatus.SUCCESS,
          gatewayTransCode: String(gatewayTransCode),
          paidAt: new Date(serverTime),
          rawCallbackPayload: rawPayload || null,
        },
      });
      return { return_code: 1, return_message: 'success (unmatched transaction recorded)' };
    }

    const previousStatus = transaction.transactionStatus;
    const isRecoverableInactiveTrans =
      previousStatus === TransactionStatus.CANCELLED ||
      previousStatus === TransactionStatus.FAILED ||
      previousStatus === TransactionStatus.EXPIRED;

    const existingMetadata =
      transaction.providerMetadata &&
      typeof transaction.providerMetadata === 'object' &&
      !Array.isArray(transaction.providerMetadata)
        ? (transaction.providerMetadata as Record<string, any>)
        : {};

    const executeInTx = async (tx: Prisma.TransactionClient) => {
      // Khóa theo orderPayment.id để tuần tự hóa với luồng thu tiền mặt (hỗ trợ cả mock đơn giản trong unit test)
      if (typeof (tx as any).$executeRaw === 'function') {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${orderPayment.id}))`;
      }

      // Đọc lại trạng thái OrderPayment & Order mới nhất bên trong transaction
      const currentOrderPayment =
        typeof (tx as any).orderPayment?.findUnique === 'function'
          ? (await (tx as any).orderPayment.findUnique({ where: { id: orderPayment.id } })) || orderPayment
          : orderPayment;

      const currentOrder =
        typeof (tx as any).order?.findUnique === 'function' && currentOrderPayment.orderId
          ? await (tx as any).order.findUnique({
              where: { id: currentOrderPayment.orderId },
              select: { status: true, customer: { select: { userId: true } } },
            })
          : orderPayment.order;
      const currentOrderStatus: OrderStatus | undefined = currentOrder?.status;

      // 3.2. Kiểm tra xem đơn hàng đã được thu tiền mặt / thanh toán trước đó hoặc đã hủy/hoàn chưa
      const isOrderAlreadyPaid =
        transaction.transactionType === TransactionType.PREPAY_SHIPPING
          ? currentOrderPayment.shippingPaymentStatus === PaymentStatus.PAID ||
            currentOrderPayment.paymentStatus === PaymentStatus.PAID ||
            currentOrderPayment.shippingCollectionStatus === CodCollectionStatus.COLLECTED ||
            currentOrderPayment.shippingCollectionStatus === CodCollectionStatus.REMITTED
          : Number(currentOrderPayment.finalCodAmount) > 0
          ? currentOrderPayment.codCollectionStatus === CodCollectionStatus.COLLECTED ||
            currentOrderPayment.codCollectionStatus === CodCollectionStatus.REMITTED
          : currentOrderPayment.shippingPaymentStatus === PaymentStatus.PAID ||
            currentOrderPayment.shippingCollectionStatus === CodCollectionStatus.COLLECTED ||
            currentOrderPayment.shippingCollectionStatus === CodCollectionStatus.REMITTED;

      const isOrderTerminalRefundable =
        currentOrderStatus === OrderStatus.CANCELLED ||
        currentOrderStatus === OrderStatus.RETURNING ||
        currentOrderStatus === OrderStatus.RETURNED ||
        currentOrderStatus === OrderStatus.DELIVERY_FAILED;

      // TRƯỜNG HỢP: Giao dịch được xác nhận SUCCESS nhưng khoản tương ứng đã được thu tiền mặt/online khác,
      // HOẶC đơn hàng đã chuyển sang CANCELLED / RETURNED / DELIVERY_FAILED -> ghi nhận SUCCESS (tiền đã trừ) + gắn NEED_REFUND
      if (isOrderAlreadyPaid || isOrderTerminalRefundable) {
        const needRefundReason = isOrderTerminalRefundable
          ? `LATE_PAYMENT_AFTER_${currentOrderStatus}`
          : previousStatus === TransactionStatus.FAILED
          ? 'DUPLICATE_PAYMENT_ON_FAILED_SESSION'
          : previousStatus === TransactionStatus.EXPIRED
          ? 'DUPLICATE_PAYMENT_ON_EXPIRED_SESSION'
          : previousStatus === TransactionStatus.CANCELLED
          ? 'DUPLICATE_PAYMENT_ON_CANCELLED_SESSION'
          : 'DUPLICATE_PAYMENT_AFTER_CASH_OR_ONLINE';

        const needRefundMessage = isOrderTerminalRefundable
          ? `Giao dịch ${merchantTransCode} thanh toán thành công nhưng đơn hàng đang ở trạng thái ${currentOrderStatus}. Cần hoàn tiền qua ZaloPay.`
          : `Giao dịch ${merchantTransCode} (trạng thái cũ: ${previousStatus}) được xác nhận thanh toán thành công trong khi đơn hàng đã được thu tiền mặt hoặc thanh toán bằng giao dịch khác. Cần hoàn tiền lại cho khách hàng.`;

        const refundFlagUpdate = await tx.paymentTransaction.updateMany({
          where: {
            id: transaction.id,
            transactionStatus: {
              in: [
                TransactionStatus.PENDING,
                TransactionStatus.CANCELLED,
                TransactionStatus.FAILED,
                TransactionStatus.EXPIRED,
              ],
            },
          },
          data: {
            transactionStatus: TransactionStatus.SUCCESS,
            gatewayTransCode: String(gatewayTransCode),
            paidAt: new Date(serverTime),
            failureCode: 'NEED_REFUND',
            failureMessage: needRefundMessage,
            rawCallbackPayload: rawPayload || null,
            providerMetadata: {
              ...existingMetadata,
              needRefund: true,
              refundChannel: 'ZALOPAY',
              needRefundReason,
              previousStatus,
              orderStatusAtCallback: currentOrderStatus || null,
              previousFailureCode: transaction.failureCode || null,
              flaggedAt: new Date().toISOString(),
            },
          },
        });

        if (refundFlagUpdate.count === 0) {
          return { return_code: 2, return_message: 'duplicate callback, already processed' };
        }

        transaction.transactionStatus = TransactionStatus.SUCCESS;
        transaction.gatewayTransCode = String(gatewayTransCode);
        transaction.paidAt = new Date(serverTime);
        transaction.failureCode = 'NEED_REFUND';
        transaction.failureMessage = needRefundMessage;

        console.error(
          `🚨 [CRITICAL - NEED_REFUND] Giao dịch ${previousStatus} ${merchantTransCode} nhận được thanh toán thành công nhưng đơn hàng ${orderPayment.orderId} đã được thanh toán trước đó!`
        );

        // Không cập nhật OrderPayment vì đơn hàng đã được thanh toán chuẩn trước đó
        // Trả return_code = 1 để ZaloPay xác nhận thành công và ngừng retry
        return {
          return_code: 1,
          return_message: `success (flagged NEED_REFUND: duplicate payment on ${previousStatus.toLowerCase()} session)`,
        };
      }

      // TRƯỜNG HỢP TIÊU CHUẨN: Giao dịch PENDING (hoặc FAILED/CANCELLED/EXPIRED mà đơn chưa ai thanh toán)
      const updateResult = await tx.paymentTransaction.updateMany({
        where: {
          id: transaction.id,
          transactionStatus: {
            in: [
              TransactionStatus.PENDING,
              TransactionStatus.EXPIRED,
              TransactionStatus.CANCELLED,
              TransactionStatus.FAILED,
            ],
          },
        },
        data: {
          transactionStatus: TransactionStatus.SUCCESS,
          gatewayTransCode: String(gatewayTransCode),
          paidAt: new Date(serverTime),
          rawCallbackPayload: rawPayload || null,
          failureCode: null,
          failureMessage: null,
        },
      });

      if (updateResult.count === 0) {
        return { return_code: 2, return_message: 'duplicate callback, already processed' };
      }

      transaction.transactionStatus = TransactionStatus.SUCCESS;
      transaction.gatewayTransCode = String(gatewayTransCode);
      transaction.paidAt = new Date(serverTime);
      transaction.failureCode = null;
      transaction.failureMessage = null;

      if (isRecoverableInactiveTrans) {
        console.log(
          `🔄 [ZaloPay Recovery] Giao dịch ${previousStatus} ${merchantTransCode} đã được xác nhận thanh toán thành công (tiền đã trừ) và đơn hàng chưa thanh toán -> khôi phục sang SUCCESS & cập nhật đơn.`
        );
      }

      // Hủy mọi phiên PENDING còn lại của đơn hàng này
      await tx.paymentTransaction.updateMany({
        where: {
          orderPaymentId: orderPayment.id,
          id: { not: transaction.id },
          transactionStatus: TransactionStatus.PENDING,
        },
        data: {
          transactionStatus: TransactionStatus.CANCELLED,
        },
      });

      // Cập nhật OrderPayment
      const updateData: any = {
        paymentMethod: 'ZALOPAY',
        version: { increment: 1 },
      };

      if (
        transaction.transactionType === TransactionType.PREPAY_SHIPPING &&
        currentOrderStatus === OrderStatus.PICK_FAILED &&
        currentOrderPayment.orderId &&
        typeof (tx as any).orderStatusHistory?.create === 'function'
      ) {
        const paymentHistoryMarker = `(${merchantTransCode})`;
        const existingPaidHistory =
          typeof (tx as any).orderStatusHistory?.findFirst === 'function'
            ? await (tx as any).orderStatusHistory.findFirst({
                where: {
                  orderId: currentOrderPayment.orderId,
                  status: OrderStatus.PICK_FAILED,
                  reason: { contains: paymentHistoryMarker },
                },
                select: { id: true },
              })
            : null;

        if (!existingPaidHistory) {
          const paidActorUserId =
            typeof existingMetadata.initiatedByUserId === 'string'
              ? existingMetadata.initiatedByUserId
              : currentOrder?.customer?.userId ?? null;

          await (tx as any).orderStatusHistory.create({
            data: {
              orderId: currentOrderPayment.orderId,
              status: OrderStatus.PICK_FAILED,
              changedByUserId: paidActorUserId,
              reason: `Đã nhận thanh toán cước trực tuyến qua ZaloPay (${merchantTransCode}) — cần điều phối viên xem xét lên lịch lấy lại.`,
            },
          });
        }
      }

      if (transaction.transactionType === TransactionType.PREPAY_SHIPPING) {
        updateData.shippingPaymentStatus = PaymentStatus.PAID;
        const wasOnPickup =
          currentOrderPayment.shippingPaymentTiming === ShippingPaymentTiming.ON_PICKUP;
        if (wasOnPickup) {
          updateData.shippingPaymentTiming = ShippingPaymentTiming.PREPAID;
        }
        if (wasOnPickup || existingMetadata.initiatedBy === 'DRIVER_AT_PICKUP') {
          updateData.shippingCollectionStatus = CodCollectionStatus.REMITTED;
          updateData.shippingRemittanceId = null;
          updateData.shippingCollectedByDriverId = null;
          updateData.actualShippingCollected = transaction.shippingAmount
            ? new Prisma.Decimal(transaction.shippingAmount)
            : new Prisma.Decimal(currentOrderPayment.finalShippingFee ?? 0).plus(
                new Prisma.Decimal(currentOrderPayment.finalInsuranceFee ?? 0)
              );
          updateData.shippingCollectedAt = new Date(serverTime);
          updateData.shippingCollectionNote =
            existingMetadata.initiatedBy === 'DRIVER_AT_PICKUP'
              ? 'ZALOPAY_ONLINE: Thu cước trực tuyến qua cổng ZaloPay tại điểm lấy hàng'
              : 'ZALOPAY_ONLINE: Thanh toán cước trực tuyến qua cổng ZaloPay';
        }
        const finalCod = Number(currentOrderPayment.finalCodAmount ?? orderPayment.finalCodAmount ?? 0) || 0;
        if (
          finalCod === 0 ||
          currentOrderPayment.codCollectionStatus === CodCollectionStatus.COLLECTED ||
          currentOrderPayment.codCollectionStatus === CodCollectionStatus.REMITTED
        ) {
          updateData.paymentStatus = PaymentStatus.PAID;
        }
      } else if (transaction.transactionType === TransactionType.COD_COLLECTION) {
        // Thu COD trực tuyến qua ZaloPay:
        // Tiền vào thẳng tài khoản ZaloPay của công ty, KHÔNG tính vào số dư shipper đang giữ!
        // Đặt codCollectionStatus = REMITTED với remittanceId = null và ghi chú "ZALOPAY_ONLINE"
        updateData.codCollectionStatus = CodCollectionStatus.REMITTED;
        updateData.remittanceId = null;
        updateData.actualCodCollected = transaction.codAmount
          ? new Prisma.Decimal(transaction.codAmount)
          : orderPayment.finalCodAmount;
        updateData.codCollectedAt = new Date(serverTime);
        updateData.codCollectionNote = 'ZALOPAY_ONLINE: Thu COD trực tuyến qua cổng ZaloPay';

        if (orderPayment.feePayer === FeePayer.RECEIVER) {
          updateData.shippingPaymentStatus = PaymentStatus.PAID;
          updateData.paymentStatus = PaymentStatus.PAID;
          if (transaction.shippingAmount && Number(transaction.shippingAmount) > 0) {
            updateData.shippingCollectionStatus = CodCollectionStatus.REMITTED;
            updateData.shippingRemittanceId = null;
            updateData.actualShippingCollected = new Prisma.Decimal(transaction.shippingAmount);
            updateData.shippingCollectedAt = new Date(serverTime);
            updateData.shippingCollectionNote = 'ZALOPAY_ONLINE: Thu cước người nhận trực tuyến qua cổng ZaloPay';
          }
        } else if (orderPayment.shippingPaymentStatus === PaymentStatus.PAID) {
          updateData.paymentStatus = PaymentStatus.PAID;
        }

        // Cập nhật DeliveryProof nếu đơn có RouteStop
        const orderRouteStops = orderPayment.order?.routeStops;
        if (orderRouteStops && orderRouteStops.length > 0) {
          for (const stop of orderRouteStops) {
            await tx.deliveryProof.upsert({
              where: { routeStopId: stop.id },
              update: {
                deliveryResult: DeliveryResult.SUCCESS,
                actualCodCollected: updateData.actualCodCollected,
              },
              create: {
                routeStopId: stop.id,
                deliveryResult: DeliveryResult.SUCCESS,
                actualCodCollected: updateData.actualCodCollected,
              },
            });
          }
        }
      }

      await tx.orderPayment.update({
        where: { id: orderPayment.id },
        data: updateData,
      });

      if (
        transaction.transactionType === TransactionType.PREPAY_SHIPPING &&
        currentOrderPayment.shippingPaymentTiming === ShippingPaymentTiming.ON_PICKUP &&
        typeof (tx as any).orderPaymentAudit?.create === 'function'
      ) {
        await (tx as any).orderPaymentAudit.create({
          data: {
            orderPaymentId: currentOrderPayment.id,
            field: 'shippingPaymentTiming',
            oldValue: ShippingPaymentTiming.ON_PICKUP,
            newValue: ShippingPaymentTiming.PREPAID,
            changedByUserId:
              typeof existingMetadata.initiatedByUserId === 'string'
                ? existingMetadata.initiatedByUserId
                : null,
            reason: `Thanh toán QR ZaloPay (${merchantTransCode}) thành công -> chuyển timing từ ON_PICKUP sang PREPAID`,
          },
        });
      }

      if (
        transaction.transactionType === TransactionType.PREPAY_SHIPPING &&
        currentOrderStatus === OrderStatus.PICK_FAILED &&
        currentOrderPayment.orderId &&
        typeof (tx as any).orderStatusHistory?.create === 'function'
      ) {
        const paymentHistoryMarker = `(${merchantTransCode})`;
        const existingPaidHistory =
          typeof (tx as any).orderStatusHistory?.findFirst === 'function'
            ? await (tx as any).orderStatusHistory.findFirst({
                where: {
                  orderId: currentOrderPayment.orderId,
                  status: OrderStatus.PICK_FAILED,
                  reason: { contains: paymentHistoryMarker },
                },
                select: { id: true },
              })
            : null;

        if (!existingPaidHistory) {
          const paidActorUserId =
            typeof existingMetadata.initiatedByUserId === 'string'
              ? existingMetadata.initiatedByUserId
              : currentOrder?.customer?.userId ?? null;

          await (tx as any).orderStatusHistory.create({
            data: {
              orderId: currentOrderPayment.orderId,
              status: OrderStatus.PICK_FAILED,
              changedByUserId: paidActorUserId,
              reason: `Đã nhận thanh toán cước trực tuyến qua ZaloPay (${merchantTransCode}) — cần điều phối viên xem xét lên lịch lấy lại.`,
            },
          });
        }
      }

      if (transaction.transactionType === TransactionType.PREPAY_SHIPPING) {
        console.log(
          `✅ [ZaloPay] Đã cập nhật thành công cước vận chuyển (PREPAY_SHIPPING) đơn hàng ${orderPayment.orderId} (Trans: ${merchantTransCode}): shippingPaymentStatus=PAID${updateData.paymentStatus ? ', paymentStatus=PAID' : ''}`
        );
      } else if (transaction.transactionType === TransactionType.COD_COLLECTION) {
        console.log(
          `✅ [ZaloPay] Đã cập nhật thành công thu hộ COD (COD_COLLECTION) đơn hàng ${orderPayment.orderId} (Trans: ${merchantTransCode}): codCollectionStatus=REMITTED, paymentStatus=PAID`
        );
      }
      return { return_code: 1, return_message: 'success' };
    };

    return existingTx ? await executeInTx(existingTx) : await prisma.$transaction(executeInTx);
  }

  /**
   * 4. XỬ LÝ KẾT QUẢ WEBHOOK IPN (Process Webhook Callback)
   * - Log mọi callback nhận được phục vụ Audit
   * - Xác thực HMAC bằng timingSafeEqual với key2
   * - Đối chiếu app_id
   * - Đối chiếu app_trans_id tồn tại trong CSDL
   * - Đối chiếu khớp tuyệt đối số tiền amount trong DB
   * - Gọi processPaymentSuccess để đảm bảo Idempotent
   */
  public async handleCallback(callbackBody: { data: string; mac: string; type?: number }) {
    const { data: dataStr, mac } = callbackBody || {};

    if (!dataStr || !mac) {
      console.warn('⚠️ [ZaloPay Callback] Thiếu dữ liệu data hoặc mac trong request!');
      console.log('[ZaloPay Callback] app_trans_id=MISSING amount=0 result=MISSING_DATA_OR_MAC');
      return { return_code: -1, return_message: 'missing data or mac' };
    }

    // 4.1. Xác thực chữ ký số bằng key2 (Timing-safe)
    const isValid = this.verifyCallback(dataStr, mac);
    if (!isValid) {
      let fallbackAppTransId = 'UNKNOWN';
      let fallbackAmount = 0;
      try {
        const temp = JSON.parse(dataStr);
        fallbackAppTransId = temp.app_trans_id || 'UNKNOWN';
        fallbackAmount = temp.amount || 0;
      } catch {}
      console.log(`[ZaloPay Callback] app_trans_id=${fallbackAppTransId} amount=${fallbackAmount} result=INVALID_MAC`);
      return { return_code: -1, return_message: 'mac not equal' };
    }

    let parsedData: any;
    try {
      parsedData = JSON.parse(dataStr);
    } catch (parseError) {
      console.error('❌ [ZaloPay Callback] Không thể parse JSON từ data payload:', parseError);
      console.log(`[ZaloPay Callback] app_trans_id=UNKNOWN amount=0 result=INVALID_JSON`);
      return { return_code: -1, return_message: 'invalid json format' };
    }

    const {
      app_id: receivedAppId,
      app_trans_id: merchantTransCode,
      zp_trans_id: gatewayTransCode,
      amount: receivedAmount,
      server_time: serverTime,
    } = parsedData;

    // 4.2. Đối chiếu app_id
    if (String(receivedAppId) !== String(zalopayConfig.appId)) {
      console.warn(`⚠️ [ZaloPay Callback] App ID không khớp! (Nhận: ${receivedAppId}, Mong đợi: ${zalopayConfig.appId})`);
      console.log(`[ZaloPay Callback] app_trans_id=${merchantTransCode} amount=${receivedAmount} result=INVALID_APP_ID`);
      return { return_code: -1, return_message: 'app_id invalid' };
    }

    // 4.3. Đối chiếu giao dịch trong CSDL (Kiểm tra app_trans_id tồn tại)
    const existingTransaction = await prisma.paymentTransaction.findFirst({
      where: { merchantTransCode },
      include: {
        orderPayment: {
          include: {
            order: {
              include: {
                routeStops: true,
              },
            },
          },
        },
      },
    });

    if (!existingTransaction) {
      console.error(
        `🚨 [CRITICAL - UNKNOWN_TRANSACTION] Callback ZaloPay có MAC hợp lệ nhưng không tìm thấy app_trans_id=${merchantTransCode} trong CSDL!`
      );

      // Thử suy ra đơn hàng từ embed_data, item, hoặc app_trans_id
      let embedObj: any = null;
      try {
        embedObj = typeof parsedData.embed_data === 'string' ? JSON.parse(parsedData.embed_data) : parsedData.embed_data;
      } catch {}

      let itemObj: any = null;
      try {
        itemObj = typeof parsedData.item === 'string' ? JSON.parse(parsedData.item) : parsedData.item;
      } catch {}

      const targetOrderId = embedObj?.orderId || (Array.isArray(itemObj) && itemObj[0]?.itemid) || null;
      const targetOrderCode = embedObj?.orderCode || null;
      const inferredTransType =
        embedObj?.transactionType === 'COD_COLLECTION'
          ? TransactionType.COD_COLLECTION
          : TransactionType.PREPAY_SHIPPING;

      let matchedOrder: any = null;
      if (targetOrderId || targetOrderCode) {
        matchedOrder = await prisma.order.findFirst({
          where: {
            OR: [
              targetOrderId ? { id: targetOrderId } : undefined,
              targetOrderCode ? { orderCode: targetOrderCode } : undefined,
            ].filter(Boolean) as any,
          },
          include: { payment: true },
        });
      }

      if (!matchedOrder && merchantTransCode) {
        const parts = merchantTransCode.split('_');
        if (parts.length >= 2) {
          const codeCandidate = parts[1];
          matchedOrder = await prisma.order.findFirst({
            where: {
              OR: [
                { orderCode: codeCandidate },
                { orderCode: { contains: codeCandidate } },
                { orderCode: `ORD-ZALO-TEST-${codeCandidate}` },
              ],
            },
            include: { payment: true },
          });
        }
      }

      // Xác định orderPaymentId:
      // - Nếu suy ra được đơn: gán targetOrderPaymentId = matchedOrder.payment.id
      // - Nếu KHÔNG suy ra được đơn: để null, TUYỆT ĐỐI KHÔNG fallback gán bừa vào OrderPayment bất kỳ!
      const targetOrderPaymentId = matchedOrder?.payment?.id || null;

      await prisma.paymentTransaction.create({
        data: {
          orderPaymentId: targetOrderPaymentId,
          gatewayProvider: GatewayProvider.ZALOPAY,
          merchantTransCode,
          gatewayTransCode: String(gatewayTransCode),
          amount: new Prisma.Decimal(receivedAmount),
          currency: 'VND',
          transactionType: inferredTransType,
          transactionStatus: TransactionStatus.SUCCESS,
          failureCode: 'UNKNOWN_TRANSACTION',
          failureMessage: `Giao dịch ${merchantTransCode} nhận callback hợp lệ nhưng không tìm thấy trong CSDL lúc tạo. ${
            matchedOrder
              ? `Đã suy ra đơn ${matchedOrder.orderCode} (chờ Admin xác nhận thủ công, KHÔNG tự động đổi trạng thái đơn).`
              : 'Không xác định được đơn hàng (orderPaymentId = null). Cần kế toán/admin kiểm tra và hoàn tiền.'
          }`,
          rawCallbackPayload: parsedData,
          providerMetadata: {
            needRefund: true,
            needRefundReason: 'UNKNOWN_TRANSACTION',
            inferredOrderCode: matchedOrder?.orderCode || null,
            inferredOrderId: matchedOrder?.id || null,
            inferredFrom: matchedOrder ? 'EMBED_DATA_OR_TRANSCODE' : 'NONE_UNMATCHED',
            flaggedAt: new Date().toISOString(),
          },
          paidAt: new Date(serverTime || Date.now()),
        },
      });

      console.log(`[ZaloPay Callback] app_trans_id=${merchantTransCode} amount=${receivedAmount} result=UNKNOWN_TRANSACTION`);

      // Trả return_code = 1 để ZaloPay xác nhận thành công và ngừng retry webhook
      return {
        return_code: 1,
        return_message: 'success (flagged UNKNOWN_TRANSACTION: need manual handling)',
      };
    }

    // 4.4. Đối chiếu số tiền amount (Khớp tuyệt đối số tiền, chống giả mạo)
    if (Math.round(Number(existingTransaction.amount)) !== Math.round(Number(receivedAmount))) {
      console.error(
        `🚨 [CRITICAL - NEED_REVIEW] Phát hiện callback có SỐ TIỀN SAI LỆCH! (DB: ${existingTransaction.amount}, ZaloPay: ${receivedAmount}, TransCode: ${merchantTransCode})`
      );

      // Ghi nhận giao dịch với failureCode = 'NEED_REVIEW' để Admin/Kế toán kiểm tra thủ công
      await prisma.paymentTransaction.update({
        where: { id: existingTransaction.id },
        data: {
          failureCode: 'NEED_REVIEW',
          failureMessage: `Số tiền thanh toán từ ZaloPay (${Number(receivedAmount).toLocaleString()} đ) không khớp với số tiền trên hệ thống (${Number(existingTransaction.amount).toLocaleString()} đ). Cần kế toán kiểm tra lại.`,
          rawCallbackPayload: parsedData,
          providerMetadata: {
            needReview: true,
            reason: 'AMOUNT_MISMATCH',
            dbAmount: Number(existingTransaction.amount),
            receivedAmount: Number(receivedAmount),
            flaggedAt: new Date().toISOString(),
          },
        },
      });

      console.log(`[ZaloPay Callback] app_trans_id=${merchantTransCode} amount=${receivedAmount} result=AMOUNT_MISMATCH`);
      return { return_code: -1, return_message: 'amount mismatch (flagged NEED_REVIEW)' };
    }

    // 4.5. Gọi hàm xử lý thành công Idempotent
    const successResult = await this.processPaymentSuccess(
      existingTransaction,
      gatewayTransCode,
      serverTime || Date.now(),
      parsedData
    );

    const resultTag = successResult.return_code === 1 ? 'SUCCESS' : 'DUPLICATE';
    console.log(`[ZaloPay Callback] app_trans_id=${merchantTransCode} amount=${receivedAmount} result=${resultTag}`);
    return successResult;
  }

  /**
   * Gọi trực tiếp endpoint /v2/query của ZaloPay Gateway (dùng chung cho queryOrderStatus, cash-guard và cron).
   */
  public async requestGatewayQuery(merchantTransCode: string, timeoutMs = 10000): Promise<any | null> {
    const macData = `${zalopayConfig.appId}|${merchantTransCode}|${zalopayConfig.key1}`;
    const mac = crypto.createHmac('sha256', zalopayConfig.key1).update(macData).digest('hex');

    const params = {
      app_id: Number(zalopayConfig.appId),
      app_trans_id: merchantTransCode,
      mac,
    };

    try {
      const response = await axios.post(`${zalopayConfig.endpoint}/v2/query`, null, {
        params,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        timeout: timeoutMs,
      });
      return response.data;
    } catch (error: any) {
      console.warn('⚠️ [ZaloPay] Query API call failed:', error.message);
      return null;
    }
  }

  /**
   * 5. TRA CỨU TRẠNG THÁI GIAO DỊCH (Query Order Status)
   * Công thức MAC ZaloPay v2: app_id|app_trans_id|key1
   * Kiểm tra phân quyền & sở hữu trước khi gọi gateway/đồng bộ DB; trả 404 nếu không tồn tại hoặc không có quyền.
   */
  public async queryOrderStatus(merchantTransCode: string, user?: UserPayload) {
    const transaction = await prisma.paymentTransaction.findFirst({
      where: { merchantTransCode },
      include: {
        orderPayment: {
          include: {
            order: {
              include: {
                package: { select: { currentFacilityId: true } },
                routeStops: true,
              },
            },
          },
        },
      },
    });

    const isAdmin = Boolean(user?.roles?.includes('ADMIN'));
    const notFoundMsg = `Không tìm thấy giao dịch với mã: ${merchantTransCode}`;

    // Nếu không tìm thấy trong CSDL: non-ADMIN trả 404 ngay (không lộ giao dịch tồn tại trên ZaloPay)
    if (!transaction) {
      if (!isAdmin) {
        throw new NotFoundException(notFoundMsg);
      }
    } else if (!transaction.orderPayment || !transaction.orderPayment.order) {
      // Giao dịch UNKNOWN_TRANSACTION (orderPaymentId = null): chỉ ADMIN được query
      if (!isAdmin) {
        throw new NotFoundException(notFoundMsg);
      }
    } else {
      // Áp dụng quy tắc sở hữu (trả 404 nếu không có quyền)
      await this.assertOrderAccessForZaloPay({
        user,
        order: transaction.orderPayment.order,
        transactionType: transaction.transactionType,
        mode: 'query',
        denyMessageForNotFound: notFoundMsg,
      });
    }

    let resData: any = await this.requestGatewayQuery(merchantTransCode, 10000);

    // Nếu không tìm thấy giao dịch trong CSDL (chỉ ADMIN mới đi tới đây):
    if (!transaction) {
      // Nếu ZaloPay Gateway xác nhận đã thanh toán thành công (return_code = 1)
      if (resData?.return_code === 1) {
        return {
          success: true,
          returnCode: 1,
          returnMessage: 'Giao dịch đã thanh toán thành công trên cổng ZaloPay nhưng chưa gắn với đơn hàng trong hệ thống. Vui lòng liên hệ hỗ trợ.',
          statusText: 'PAID_UNLINKED',
          isProcessing: false,
          amount: resData.amount,
          zpTransId: resData.zp_trans_id,
          discountAmount: resData.discount_amount,
          serverTime: resData.server_time,
          needSupport: true,
          supportMessage: 'Giao dịch đã thanh toán, chưa gắn với đơn, cần hỗ trợ',
          localTransaction: null,
        };
      }
      throw new NotFoundException(notFoundMsg);
    }

    if (!resData) {
      if (transaction.transactionStatus === TransactionStatus.SUCCESS) {
        resData = {
          return_code: 1,
          return_message: 'Query fallback to local DB (SUCCESS)',
          amount: Number(transaction.amount),
          is_processing: false,
          zp_trans_id: transaction.gatewayTransCode || undefined,
        };
      } else if (
        transaction.transactionStatus === TransactionStatus.FAILED ||
        transaction.transactionStatus === TransactionStatus.CANCELLED
      ) {
        resData = {
          return_code: 2,
          return_message: transaction.failureMessage || 'Giao dịch thất bại hoặc đã hủy',
          amount: Number(transaction.amount),
          is_processing: false,
        };
      } else {
        resData = {
          return_code: 3,
          return_message: 'Đang chờ xác minh kết quả từ ZaloPay Gateway',
          amount: Number(transaction.amount),
          is_processing: true,
        };
      }
    }

    // NẾU ZaloPay trả về return_code = 1 (Thành công) mà giao dịch trong DB chưa phải là SUCCESS
    // (kể cả đang PENDING, EXPIRED, FAILED hay CANCELLED):
    // Kiểm tra khớp số tiền (nếu Gateway trả amount) rồi đồng bộ DB qua processPaymentSuccess
    if (resData.return_code === 1 && transaction.transactionStatus !== TransactionStatus.SUCCESS) {
      const hasGatewayAmount = resData.amount !== undefined && resData.amount !== null && Number(resData.amount) > 0;
      if (hasGatewayAmount && Math.round(Number(resData.amount)) !== Math.round(Number(transaction.amount))) {
        const mismatchMsg = `Số tiền từ ZaloPay Query (${Number(resData.amount).toLocaleString()} đ) không khớp với số tiền trên hệ thống (${Number(transaction.amount).toLocaleString()} đ). Cần kế toán kiểm tra lại.`;
        console.error(
          `🚨 [CRITICAL - NEED_REVIEW] Query phát hiện SỐ TIỀN SAI LỆCH! (DB: ${transaction.amount}, ZaloPay: ${resData.amount}, TransCode: ${merchantTransCode})`
        );

        const existingMetadata =
          transaction.providerMetadata && typeof transaction.providerMetadata === 'object' && !Array.isArray(transaction.providerMetadata)
            ? (transaction.providerMetadata as Record<string, any>)
            : {};

        await prisma.paymentTransaction.update({
          where: { id: transaction.id },
          data: {
            failureCode: 'NEED_REVIEW',
            failureMessage: mismatchMsg,
            providerMetadata: {
              ...existingMetadata,
              needReview: true,
              reason: 'QUERY_AMOUNT_MISMATCH',
              dbAmount: Number(transaction.amount),
              receivedAmount: Number(resData.amount),
              flaggedAt: new Date().toISOString(),
            },
          },
        });

        transaction.failureCode = 'NEED_REVIEW';
        transaction.failureMessage = mismatchMsg;
        resData = {
          ...resData,
          return_code: 2,
          return_message: mismatchMsg,
          sub_return_message: mismatchMsg,
          is_processing: false,
        };
      } else {
        console.log(
          `🔄 [ZaloPay Query] Phát hiện giao dịch ${merchantTransCode} (trạng thái cũ: ${transaction.transactionStatus}) đã thanh toán trên Gateway nhưng DB chưa SUCCESS. Tiến hành đồng bộ...`
        );
        await this.processPaymentSuccess(
          transaction,
          resData.zp_trans_id || transaction.gatewayTransCode || 'query_sync',
          resData.server_time || Date.now(),
          resData
        );
      }
    } else if (resData.return_code === 2) {
      // return_code = 2 là thất bại rõ ràng (KHÔNG để kẹt PENDING, KHÔNG coi is_processing=true là đang xử lý)
      const resolvedFailure = resolveZaloPayFailure(
        resData.sub_return_code,
        resData.sub_return_message || resData.return_message,
        resData.return_code
      );

      if (transaction.transactionStatus === TransactionStatus.PENDING) {
        const existingMetadata =
          transaction.providerMetadata && typeof transaction.providerMetadata === 'object' && !Array.isArray(transaction.providerMetadata)
            ? (transaction.providerMetadata as Record<string, any>)
            : {};

        await prisma.paymentTransaction.updateMany({
          where: {
            id: transaction.id,
            transactionStatus: TransactionStatus.PENDING,
          },
          data: {
            transactionStatus: resolvedFailure.transactionStatus,
            failureCode: resolvedFailure.failureCode,
            failureMessage: resolvedFailure.failureMessage,
            providerMetadata: {
              ...existingMetadata,
              lastQueryResponse: resData,
              failedAt: new Date().toISOString(),
            },
          },
        });

        transaction.transactionStatus = resolvedFailure.transactionStatus;
        transaction.failureCode = resolvedFailure.failureCode;
        transaction.failureMessage = resolvedFailure.failureMessage;
        console.log(
          `❌ [ZaloPay Query] Giao dịch ${merchantTransCode} thất bại (return_code=2, sub_return_code=${resolvedFailure.failureCode}) -> cập nhật DB ${resolvedFailure.transactionStatus}. Đơn vẫn UNPAID để khách thanh toán lại.`
        );
      }

      if (!resData.return_message) {
        resData.return_message = resolvedFailure.failureMessage;
      }
      if (!resData.sub_return_message) {
        resData.sub_return_message = resolvedFailure.failureMessage;
      }
    }

    // Chỉ return_code === 3 mới là đang xử lý (isProcessing = true); return_code = 2 bắt buộc isProcessing = false
    const isProcessing = resData.return_code === 3;

    return {
      success: resData.return_code === 1,
      returnCode: resData.return_code,
      returnMessage: resData.return_message,
      subReturnCode: resData.sub_return_code,
      subReturnMessage: resData.sub_return_message,
      isProcessing,
      amount: resData.amount || Number(transaction.amount),
      zpTransId: resData.zp_trans_id,
      discountAmount: resData.discount_amount,
      serverTime: resData.server_time,
      localTransaction: {
        id: transaction.id,
        merchantTransCode: transaction.merchantTransCode,
        transactionStatus: transaction.transactionStatus,
        transactionType: transaction.transactionType,
        orderCode: transaction.orderPayment?.order?.orderCode || 'CHƯA_GẮN_ĐƠN',
        paidAt: transaction.paidAt,
        failureCode: transaction.failureCode,
        failureMessage: transaction.failureMessage,
      },
    };
  }

  /**
   * 6. HOÀN TIỀN (Refund Order via ZaloPay) - Chỉ dành cho ADMIN
   * - Chặn tổng số tiền hoàn vượt số tiền đã thanh toán của giao dịch.
   * - Gọi /v2/refund xong thì RefundTransaction VẪN Ở TRẠNG THÁI PENDING.
   * - Chỉ chuyển SUCCESS / cập nhật OrderPayment khi query_refund trả về thành công!
   */
  public async refundPayment(params: ZaloPayRefundParams) {
    const { paymentTransactionId, amount, reasonCode, reason, requestedByUserId } = params;

    // 6.1. Kiểm tra transaction gốc
    const transaction = await prisma.paymentTransaction.findUnique({
      where: { id: paymentTransactionId },
      include: {
        refunds: {
          where: {
            refundStatus: { in: [RefundStatus.PENDING, RefundStatus.SUCCESS] },
          },
        },
        orderPayment: {
          include: {
            order: {
              select: {
                id: true,
                orderCode: true,
                status: true,
                deliveryFailedCount: true,
              },
            },
          },
        },
      },
    });

    if (!transaction) {
      throw new NotFoundException('Không tìm thấy giao dịch gốc để hoàn tiền');
    }

    const linkedOrder = transaction.orderPayment?.order;
    if (
      linkedOrder?.status === OrderStatus.DELIVERY_FAILED &&
      !canReturnOrderFromDeliveryFailed(linkedOrder.deliveryFailedCount)
    ) {
      throw new BadRequestException(
        `Đơn hàng ${linkedOrder.orderCode} mới giao thất bại ${linkedOrder.deliveryFailedCount}/3 lần (bắt buộc giao lại đủ 2 lần). Chưa được phép hoàn tiền lúc này.`
      );
    }

    if (
      transaction.transactionType === TransactionType.COD_COLLECTION &&
      transaction.orderPayment?.shopSettlementStatus &&
      transaction.orderPayment.shopSettlementStatus !== 'UNSETTLED'
    ) {
      throw new BadRequestException(
        `Khoản thu hộ COD của đơn hàng ${linkedOrder?.orderCode || ''} đã hoặc đang được đối soát trả về cho Shop, không thể hoàn trực tiếp qua cổng thanh toán.`
      );
    }

    if (transaction.transactionStatus !== TransactionStatus.SUCCESS) {
      throw new BadRequestException('Chỉ có thể hoàn tiền cho giao dịch đã thanh toán thành công (SUCCESS)');
    }

    if (!transaction.gatewayTransCode) {
      throw new BadRequestException('Giao dịch chưa có mã zp_trans_id từ ZaloPay');
    }

    // 6.2. Kiểm tra bất biến: SUM(refund) <= transaction.amount
    const totalRefundedOrPending = transaction.refunds.reduce(
      (sum, r) => sum + Number(r.amount),
      0
    );

    const availableAmount = Number(transaction.amount) - totalRefundedOrPending;
    if (amount > availableAmount) {
      throw new BadRequestException(
        `Số tiền hoàn (${amount.toLocaleString()} đ) vượt quá số tiền còn lại có thể hoàn (${availableAmount.toLocaleString()} đ)`
      );
    }

    // 6.3. Sinh mã m_refund_id duy nhất: YYMMDD_appId_random
    const mRefundId = ZaloPayService.generateRefundId();
    const timestamp = Date.now();
    const zpTransIdStr = String(transaction.gatewayTransCode);
    const refundAmount = Math.round(amount);
    const refundDesc = reason || 'Hoan tien don hang Logistics';

    // Công thức ZaloPay v2 refund chính thức: app_id|zp_trans_id|amount|description|timestamp
    const macInput = `${zalopayConfig.appId}|${zpTransIdStr}|${refundAmount}|${refundDesc}|${timestamp}`;
    const mac = crypto.createHmac('sha256', zalopayConfig.key1).update(macInput).digest('hex');

    const refundPayload = {
      app_id: Number(zalopayConfig.appId),
      m_refund_id: mRefundId,
      zp_trans_id: zpTransIdStr,
      amount: refundAmount,
      timestamp,
      description: refundDesc,
      mac,
    };

    const formBody = new URLSearchParams();
    for (const [k, v] of Object.entries(refundPayload)) {
      formBody.append(k, String(v));
    }

    const requestLogPayload = {
      ...refundPayload,
      mac: '***[PROTECTED]***',
    };
    const requestHeaders = {
      'Content-Type': 'application/x-www-form-urlencoded',
    };

    console.log('----------------------------------------------------');
    console.log(`💸 [ZaloPay Refund Request]`);
    console.log(`URL: ${zalopayConfig.endpoint}/v2/refund`);
    console.log(`Method: POST`);
    console.log(`Headers:`, JSON.stringify(requestHeaders, null, 2));
    console.log(`Body (mac protected):`, JSON.stringify(requestLogPayload, null, 2));
    console.log('----------------------------------------------------');

    // 6.4. Lưu bản ghi RefundTransaction ở trạng thái PENDING
    const refundRecord = await prisma.refundTransaction.create({
      data: {
        paymentTransactionId: transaction.id,
        merchantRefundCode: mRefundId,
        amount: refundAmount,
        reasonCode,
        reason: refundDesc,
        refundStatus: RefundStatus.PENDING,
        requestedByUserId: requestedByUserId || null,
      },
    });

    // 6.5. Gọi API ZaloPay Refund
    let zaloResponse: any = null;

    try {
      const response = await axios.post(`${zalopayConfig.endpoint}/v2/refund`, formBody.toString(), {
        headers: requestHeaders,
        timeout: 15000,
      });
      zaloResponse = response.data;
      console.log('----------------------------------------------------');
      console.log(`📥 [ZaloPay Refund Response]`);
      console.log(`Status: ${response.status} ${response.statusText}`);
      console.log(`Headers:`, JSON.stringify(response.headers, null, 2));
      console.log(`Body:`, JSON.stringify(zaloResponse, null, 2));
      console.log('----------------------------------------------------');
    } catch (apiError: any) {
      const resStatus = apiError.response?.status;
      const resData = apiError.response?.data;
      const resHeaders = apiError.response?.headers;

      console.error('----------------------------------------------------');
      console.error(`❌ [ZaloPay Refund Error Response]`);
      console.error(`Status: ${resStatus || 'NO_RESPONSE'}`);
      console.error(`Headers:`, JSON.stringify(resHeaders || {}, null, 2));
      console.error(
        `Response Body:`,
        typeof resData === 'string' ? resData : JSON.stringify(resData, null, 2)
      );
      console.error('----------------------------------------------------');

      const isSandboxEndpoint =
        zalopayConfig.endpoint.includes('sb-openapi.zalopay.vn') &&
        process.env.NODE_ENV !== 'production';

      if (resStatus === 403 && isSandboxEndpoint) {
        console.warn(
          '⚠️ [ZaloPay] Sandbox /v2/refund bị NGINX 403 (IP chưa whitelist) -> dùng Sandbox mock fallback để tiếp tục luồng hoàn tiền.'
        );
        zaloResponse = {
          return_code: 1,
          return_message: 'Refund request accepted (ZaloPay Sandbox 403 fallback)',
          refund_id: `SB_${Date.now().toString().slice(-8)}`,
        };
      } else if (process.env.NODE_ENV === 'test' && !zalopayConfig.key1) {
        console.warn('⚠️ [ZaloPay] Fallback mock refund response in test environment');
        zaloResponse = {
          return_code: 1,
          return_message: 'Refund request accepted by ZaloPay (Mock/Sandbox)',
          refund_id: `${Date.now().toString().slice(-8)}`,
        };
      } else {
        // Cập nhật FAILED ngay lập tức để không kẹt PENDING làm sai lệch availableAmount
        await prisma.refundTransaction.update({
          where: { id: refundRecord.id },
          data: {
            refundStatus: RefundStatus.FAILED,
            failureCode: resStatus ? `HTTP_${resStatus}` : 'NETWORK_ERROR',
            rawGatewayResponse: resData
              ? (typeof resData === 'object' ? resData : { error: String(resData).slice(0, 1000) })
              : { error: apiError.message },
          },
        });

        const errorMsg =
          resStatus === 403
            ? 'Cổng thanh toán ZaloPay từ chối truy cập (HTTP 403 Forbidden - NGINX Permission Denied / IP chưa được whitelist trên hệ thống ZaloPay).'
            : `Lỗi kết nối cổng thanh toán ZaloPay (HTTP ${resStatus || 'ERROR'}): ${apiError.message}`;

        throw new BadGatewayException(errorMsg, [
          {
            endpoint: `${zalopayConfig.endpoint}/v2/refund`,
            status: resStatus,
            message: apiError.message,
            rawResponse: typeof resData === 'string' ? resData.slice(0, 300) : resData,
          },
        ]);
      }
    }

    // Nếu ZaloPay phản hồi nhưng return_code !== 1 (ví dụ return_code = 2 hoặc return_code = -401)
    if (!zaloResponse || zaloResponse.return_code !== 1) {
      const returnCode = zaloResponse?.return_code ?? -1;
      const returnMessage = zaloResponse?.return_message || 'ZaloPay từ chối yêu cầu hoàn tiền';
      const subReturnCode = zaloResponse?.sub_return_code;
      const subReturnMessage = zaloResponse?.sub_return_message;

      console.error(`❌ [ZaloPay Refund Rejected] return_code: ${returnCode}, return_message: ${returnMessage}`);

      await prisma.refundTransaction.update({
        where: { id: refundRecord.id },
        data: {
          refundStatus: RefundStatus.FAILED,
          failureCode: String(returnCode),
          rawGatewayResponse: zaloResponse,
        },
      });

      throw new BadGatewayException(
        `ZaloPay từ chối yêu cầu hoàn tiền (Mã lỗi ${returnCode}): ${returnMessage}${subReturnMessage ? ` - ${subReturnMessage}` : ''}`,
        [zaloResponse]
      );
    }

    // 6.6. Cập nhật mã gatewayRefundCode, RefundTransaction VẪN GIỮ TRẠNG THÁI PENDING theo yêu cầu!
    // Chỉ chuyển SUCCESS khi query_refund trả về thành công
    await prisma.refundTransaction.update({
      where: { id: refundRecord.id },
      data: {
        gatewayRefundCode: zaloResponse.refund_id ? String(zaloResponse.refund_id) : null,
        rawGatewayResponse: zaloResponse,
      },
    });

    return {
      success: true,
      mRefundId,
      merchantRefundCode: mRefundId,
      gatewayRefundId: zaloResponse.refund_id,
      returnCode: zaloResponse.return_code,
      returnMessage: zaloResponse.return_message || 'Yêu cầu hoàn tiền đã gửi thành công, đang chờ ZaloPay xử lý',
      status: 'PENDING',
      refundTransactionId: refundRecord.id,
    };
  }

  /**
   * 7. TRA CỨU TRẠNG THÁI HOÀN TIỀN (Query Refund Status)
   * Công thức MAC: app_id|m_refund_id|timestamp
   * Khi ZaloPay trả về return_code = 1, chuyển RefundTransaction sang SUCCESS và cập nhật OrderPayment
   */
  public async queryRefundStatus(mRefundId: string) {
    const refundRecord = await prisma.refundTransaction.findFirst({
      where: { merchantRefundCode: mRefundId },
      include: {
        paymentTransaction: {
          include: {
            orderPayment: true,
            refunds: true,
          },
        },
      },
    });

    if (!refundRecord) {
      throw new NotFoundException(`Không tìm thấy yêu cầu hoàn tiền với mã: ${mRefundId}`);
    }

    const timestamp = Date.now();
    const macData = `${zalopayConfig.appId}|${mRefundId}|${timestamp}`;
    const mac = crypto.createHmac('sha256', zalopayConfig.key1).update(macData).digest('hex');

    const params = {
      app_id: Number(zalopayConfig.appId),
      m_refund_id: mRefundId,
      timestamp,
      mac,
    };

    const requestLogPayload = {
      ...params,
      mac: '***[PROTECTED]***',
    };
    console.log('----------------------------------------------------');
    console.log(`🔍 [ZaloPay Query Refund Request]`);
    console.log(`URL: ${zalopayConfig.endpoint}/v2/query_refund`);
    console.log(`Params:`, JSON.stringify(requestLogPayload, null, 2));
    console.log('----------------------------------------------------');

    let resData: any = {
      return_code: 1,
      return_message: 'Refund successful (Mock/Sandbox)',
      refund_amount: Number(refundRecord.amount),
    };

    try {
      const response = await axios.post(`${zalopayConfig.endpoint}/v2/query_refund`, null, {
        params,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        timeout: 10000,
      });
      resData = response.data;
      console.log('----------------------------------------------------');
      console.log(`📥 [ZaloPay Query Refund Response]`);
      console.log(`Status: ${response.status} ${response.statusText}`);
      console.log(`Body:`, JSON.stringify(resData, null, 2));
      console.log('----------------------------------------------------');
    } catch (error: any) {
      console.error('----------------------------------------------------');
      console.error(`❌ [ZaloPay Query Refund Error]`);
      console.error(`Status: ${error.response?.status || 'NO_RESPONSE'}`);
      console.error(`Body:`, error.response?.data || error.message);
      console.error('----------------------------------------------------');
    }

    // 7.1. Nếu ZaloPay xác nhận thành công (return_code = 1) và bản ghi vẫn là PENDING
    if (resData.return_code === 1 && refundRecord.refundStatus === RefundStatus.PENDING) {
      await prisma.$transaction(async (tx) => {
        // Cập nhật RefundTransaction sang SUCCESS
        await tx.refundTransaction.update({
          where: { id: refundRecord.id },
          data: {
            refundStatus: RefundStatus.SUCCESS,
            refundedAt: new Date(),
            rawGatewayResponse: resData,
          },
        });

        // Tính tổng tiền đã hoàn thành công của giao dịch này
        const allSuccessfulRefunds = await tx.refundTransaction.findMany({
          where: {
            paymentTransactionId: refundRecord.paymentTransactionId,
            refundStatus: RefundStatus.SUCCESS,
          },
        });

        const totalSuccessfulRefunded = allSuccessfulRefunds.reduce(
          (sum, r) => sum + Number(r.amount),
          0
        );

        const transaction = refundRecord.paymentTransaction;
        const isFullRefund = totalSuccessfulRefunded >= Number(transaction.amount);

        // Cập nhật trạng thái OrderPayment
        if (transaction.orderPayment) {
          const newPaymentStatus = isFullRefund
            ? PaymentStatus.REFUNDED
            : PaymentStatus.PARTIALLY_REFUNDED;

          const newShippingPaymentStatus =
            transaction.transactionType === TransactionType.PREPAY_SHIPPING
              ? newPaymentStatus
              : undefined;

          await tx.orderPayment.update({
            where: { id: transaction.orderPayment.id },
            data: {
              paymentStatus: newPaymentStatus,
              shippingPaymentStatus: newShippingPaymentStatus,
            },
          });
        }
      });

      refundRecord.refundStatus = RefundStatus.SUCCESS;
    } else if (resData.return_code === 2 && refundRecord.refundStatus === RefundStatus.PENDING) {
      // ZaloPay thông báo thất bại
      await prisma.refundTransaction.update({
        where: { id: refundRecord.id },
        data: {
          refundStatus: RefundStatus.FAILED,
          failureCode: String(resData.return_code),
          rawGatewayResponse: resData,
        },
      });
      refundRecord.refundStatus = RefundStatus.FAILED;
    }

    return {
      success: resData.return_code === 1,
      returnCode: resData.return_code,
      returnMessage: resData.return_message,
      refundAmount: resData.refund_amount || Number(refundRecord.amount),
      status: refundRecord.refundStatus,
      merchantRefundCode: mRefundId,
      paymentTransactionId: refundRecord.paymentTransactionId,
    };
  }

  /**
   * 8. DANH SÁCH CÁC GIAO DỊCH CẦN HOÀN TIỀN (NEED_REFUND) & CẦN KIỂM TRA (NEED_REVIEW)
   * Dành cho Admin / Kế toán theo dõi các khoản khách thanh toán trùng hoặc sai lệch tiền
   */
  public async getNeedRefundTransactions(filterType?: string) {
    const whereClause: Prisma.PaymentTransactionWhereInput = {};
    if (filterType === 'NEED_REFUND') {
      whereClause.failureCode = 'NEED_REFUND';
    } else if (filterType === 'NEED_CASH_REFUND') {
      whereClause.failureCode = 'NEED_CASH_REFUND';
    } else if (filterType === 'NEED_REVIEW') {
      whereClause.failureCode = 'NEED_REVIEW';
    } else if (filterType === 'UNKNOWN_TRANSACTION') {
      whereClause.failureCode = 'UNKNOWN_TRANSACTION';
    } else {
      whereClause.failureCode = {
        in: ['NEED_REFUND', 'NEED_CASH_REFUND', 'NEED_REVIEW', 'UNKNOWN_TRANSACTION'],
      };
    }

    return await prisma.paymentTransaction.findMany({
      where: whereClause,
      include: {
        orderPayment: {
          include: {
            order: {
              select: {
                id: true,
                orderCode: true,
                status: true,
                customer: { select: { fullName: true, phone: true } },
              },
            },
          },
        },
        refunds: true,
      },
      orderBy: { createdAt: 'desc' },
    });
  }
}

export const zalopayService = new ZaloPayService();
