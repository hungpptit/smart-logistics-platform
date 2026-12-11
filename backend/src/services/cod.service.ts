import {
  PrismaClient,
  Prisma,
  CodCollectionStatus,
  CashCollectionSource,
  RemittanceStatus,
  GatewayProvider,
  TransactionType,
  TransactionStatus,
  DeliveryResult,
  PaymentStatus,
  FeePayer,
  RouteStopType,
  RouteStatus,
} from '@prisma/client';
import { prisma } from '../config/prisma';
import {
  BadRequestException,
  NotFoundException,
  ForbiddenException,
  ConflictException,
} from '../middlewares/error.middleware';
import { UserPayload } from '../middlewares/auth.middleware';
import {
  assertImmutableCollectorDriverId,
  isDriverAssignedToOrder,
} from '../utils/order-access.util';
import { resolveCashCollectionInput } from '../utils/payment-collection.util';
import {
  isCodSettleable,
  resolveRemittanceItemBreakdown,
  summarizeRemittanceItems,
} from '../utils/cod-settlement.util';
import {
  assertSafeForCashCollectionInTx,
  reconcilePendingZaloPayBeforeCash,
} from './payment/cash-guard.service';
import {
  CollectCodDto,
  CreateRemittanceDto,
  ConfirmRemittanceDto,
  RejectRemittanceDto,
  GetRemittancesQueryDto,
  CodReportQueryDto,
} from '../dtos/cod.dto';

export class CodService {
  /**
   * Sinh mã phiếu nộp tiền định dạng NT-YYYYMMDD-xxx theo múi giờ Việt Nam (Asia/Ho_Chi_Minh)
   */
  private static getVietnamDateString(): string {
    const now = new Date();
    // Chuyển đổi sang múi giờ Asia/Ho_Chi_Minh
    const vnDateStr = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }); // Format: YYYY-MM-DD
    return vnDateStr.replace(/-/g, ''); // Format: YYYYMMDD
  }

  /**
   * Sinh mã phiếu duy nhất có retry nếu phát hiện xung đột số thứ tự
   */
  public static async generateRemittanceCode(tx: Prisma.TransactionClient): Promise<string> {
    const yyyymmdd = this.getVietnamDateString();
    const prefix = `NT-${yyyymmdd}`;

    // Tìm mã lớn nhất trong ngày hôm nay
    const latest = await tx.codRemittance.findFirst({
      where: { code: { startsWith: prefix } },
      orderBy: { code: 'desc' },
      select: { code: true },
    });

    let nextSeq = 1;
    if (latest && latest.code) {
      const parts = latest.code.split('-');
      if (parts.length >= 3) {
        const currentSeq = parseInt(parts[2], 10);
        if (!isNaN(currentSeq)) {
          nextSeq = currentSeq + 1;
        }
      }
    }

    const seqStr = String(nextSeq).padStart(3, '0');
    return `${prefix}-${seqStr}`;
  }

  /**
   * 1. SHIPPER GHI NHẬN THU TIỀN COD KHI GIAO THÀNH CÔNG (POST /cod/collect/:orderId)
   * Cập nhật đồng thời OrderPayment và DeliveryProof trong cùng 1 transaction.
   */
  public async collectCod(userId: string, orderId: string, dto: CollectCodDto) {
    // 1.1. Lấy hồ sơ tài xế từ userId
    const staff = await prisma.staff.findUnique({
      where: { userId },
      include: { user: true },
    });

    if (!staff) {
      throw new ForbiddenException('Tài khoản của bạn không có hồ sơ tài xế / nhân viên');
    }

    // 1.2. Tìm đơn hàng kèm thông tin thanh toán và các điểm dừng (RouteStops)
    // Hỗ trợ cả UUID hoặc orderCode để tiện lợi cho mobile / web / script test
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId);
    const order = await prisma.order.findFirst({
      where: isUuid ? { id: orderId } : { orderCode: orderId },
      include: {
        payment: true,
        routeStops: {
          include: {
            route: {
              include: {
                driverVehicleAssignment: true,
              },
            },
            deliveryProof: true,
          },
        },
      },
    });

    if (!order) {
      throw new NotFoundException(`Không tìm thấy đơn hàng với mã ID hoặc orderCode: ${orderId}`);
    }

    if (!order.payment) {
      throw new BadRequestException('Đơn hàng không có thông tin thanh toán (OrderPayment)');
    }

    // 1.3. Kiểm tra đơn hàng phải thuộc lộ trình DELIVERY còn hiệu lực được phân công cho chính tài xế này tại thời điểm thu
    const isAssignedToDriver =
      order.routeStops.some(
        (rs) =>
          rs.stopType === RouteStopType.DELIVERY &&
          rs.route?.status !== RouteStatus.CANCELLED &&
          rs.route?.driverVehicleAssignment?.driverId === staff.id
      ) || (await isDriverAssignedToOrder(prisma, order.id, staff.id, RouteStopType.DELIVERY));

    if (!isAssignedToDriver) {
      throw new ForbiddenException('Đơn hàng này không thuộc lộ trình giao hàng được phân công cho bạn');
    }

    // 1.4. Kiểm tra trạng thái đơn: Phải là DELIVERED
    if (order.status !== 'DELIVERED') {
      throw new BadRequestException('Chỉ được thu COD khi đơn hàng đã được giao thành công (DELIVERED)');
    }

    // 1.5. Kiểm tra giá trị COD trên đơn
    const finalCod = new Prisma.Decimal(order.payment.finalCodAmount);
    if (finalCod.lte(0)) {
      throw new BadRequestException('Đơn hàng này không có tiền thu hộ COD (finalCodAmount = 0)');
    }

    // Quy tắc bất biến: không ghi đè tài xế thu nếu đã ghi nhận trước đó
    assertImmutableCollectorDriverId(order.payment.codCollectedByDriverId, staff.id, 'tiền thu hộ COD');

    // Kiểm tra trạng thái COD hiện tại
    if (
      order.payment.codCollectionStatus === CodCollectionStatus.COLLECTED ||
      order.payment.codCollectionStatus === CodCollectionStatus.REMITTED
    ) {
      throw new BadRequestException(
        `Tiền COD của đơn hàng đã được ghi nhận trước đó (Trạng thái hiện tại: ${order.payment.codCollectionStatus})`
      );
    }

    // 1.6. Xác định số tiền thực thu & nguồn thu theo Feature Flag
    const resolved = resolveCashCollectionInput({
      orderCode: order.orderCode,
      orderId: order.id,
      componentLabel: 'COD',
      expectedAmount: finalCod,
      actualAmount: dto.actualAmount,
      note: dto.note,
    });
    const actualAmount = resolved.actualAmount;

    // 1.7. Tìm routeStop giao hàng tương ứng
    const targetStop = order.routeStops.find(
      (rs) =>
        rs.stopType === RouteStopType.DELIVERY &&
        rs.route?.status !== RouteStatus.CANCELLED &&
        rs.route?.driverVehicleAssignment?.driverId === staff.id
    ) || order.routeStops.find((rs) => rs.orderId === order.id);

    // 1.7b. Đối soát trước 3 nhánh với ZaloPay nếu có phiên COD_COLLECTION PENDING (ngoài transaction để không giữ lock khi gọi HTTP)
    const preReconcile = await reconcilePendingZaloPayBeforeCash({
      orderPaymentId: order.payment.id,
      transactionType: TransactionType.COD_COLLECTION,
    });
    if (preReconcile.syncedToOnlineSuccess) {
      throw new BadRequestException(
        `Khách hàng đã hoàn tất thanh toán COD trực tuyến qua ZaloPay cho đơn ${order.orderCode}. Tuyệt đối không thu thêm tiền mặt!`
      );
    }

    // 1.8. Cập nhật trong CÙNG một prisma.$transaction (có pg_advisory_xact_lock chống race 2 chiều)
    return await prisma.$transaction(async (tx) => {
      await assertSafeForCashCollectionInTx(tx, {
        orderCode: order.orderCode,
        orderPaymentId: order.payment!.id,
        transactionType: TransactionType.COD_COLLECTION,
      });

      const freshPayment = await tx.orderPayment.findUniqueOrThrow({
        where: { id: order.payment!.id },
      });

      if (
        freshPayment.codCollectionStatus === CodCollectionStatus.COLLECTED ||
        freshPayment.codCollectionStatus === CodCollectionStatus.REMITTED
      ) {
        throw new BadRequestException(
          `Tiền COD của đơn hàng đã được ghi nhận trước đó (Trạng thái hiện tại: ${freshPayment.codCollectionStatus})`
        );
      }

      // a. Cập nhật OrderPayment (Optimistic locking + ghi codCollectedByDriverId đúng 1 lần)
      const updatePayment = await tx.orderPayment.updateMany({
        where: {
          id: freshPayment.id,
          version: freshPayment.version,
          OR: [
            { codCollectedByDriverId: null },
            { codCollectedByDriverId: staff.id },
          ],
        },
        data: {
          actualCodCollected: actualAmount,
          codCollectedAt: new Date(),
          codCollectionNote: resolved.note,
          codCollectionSource: resolved.source,
          codCollectionStatus: CodCollectionStatus.COLLECTED,
          ...(freshPayment.codCollectedByDriverId ? {} : { codCollectedByDriverId: staff.id }),
          version: { increment: 1 },
        },
      });

      if (updatePayment.count !== 1) {
        throw new ConflictException(
          'Xung đột dữ liệu khi cập nhật tiền COD (Concurrent update). Vui lòng thử lại.'
        );
      }

      // b. Cập nhật / Upsert DeliveryProof tương ứng (Đảm bảo 2 bảng luôn khớp: DeliveryProof.actualCodCollected = tổng tiền đã thu tại điểm dừng)
      if (targetStop) {
        // Tính tổng actualCodCollected của các đơn hàng tại điểm dừng này
        const ordersAtStop = await tx.order.findMany({
          where: {
            OR: [
              { routeStops: { some: { id: targetStop.id } } },
              { id: order.id },
            ],
          },
          include: { payment: true },
        });

        let totalStopCod = new Prisma.Decimal(0);
        for (const ord of ordersAtStop) {
          if (ord.id === order.id) {
            totalStopCod = totalStopCod.add(actualAmount);
          } else if (ord.payment?.actualCodCollected) {
            totalStopCod = totalStopCod.add(ord.payment.actualCodCollected);
          }
        }

        await tx.deliveryProof.upsert({
          where: { routeStopId: targetStop.id },
          update: {
            actualCodCollected: totalStopCod,
            deliveryResult: DeliveryResult.SUCCESS,
            fileUrl: dto.fileUrl || undefined,
            verifiedLatitude: dto.verifiedLatitude || undefined,
            verifiedLongitude: dto.verifiedLongitude || undefined,
          },
          create: {
            routeStopId: targetStop.id,
            shipmentId: targetStop.shipmentId || null,
            deliveryResult: DeliveryResult.SUCCESS,
            actualCodCollected: totalStopCod,
            fileUrl: dto.fileUrl || null,
            verifiedLatitude: dto.verifiedLatitude || null,
            verifiedLongitude: dto.verifiedLongitude || null,
          },
        });
      }

      // Lấy bản ghi OrderPayment mới nhất sau cập nhật
      const updatedPayment = await tx.orderPayment.findUnique({
        where: { id: order.payment!.id },
      });

      return {
        orderId: order.id,
        orderCode: order.orderCode,
        finalCodAmount: finalCod,
        actualCodCollected: actualAmount,
        difference: actualAmount.minus(finalCod),
        codCollectionStatus: CodCollectionStatus.COLLECTED,
        codCollectedAt: updatedPayment?.codCollectedAt,
        note: dto.note?.trim() || null,
        routeStopId: targetStop?.id || null,
      };
    });
  }

  /**
   * 2. SHIPPER XEM SỐ DƯ TIỀN MẶT ĐANG CẦM TRÊN TAY (COD + Cước thu hộ) (GET /cod/my-balance)
   * Chỉ đọc trực tiếp từ codCollectedByDriverId & shippingCollectedByDriverId (không suy đoán qua routeStops).
   */
  public async getMyBalance(userId: string) {
    const staff = await prisma.staff.findUnique({
      where: { userId },
      include: { assignedFacility: true },
    });

    if (!staff) {
      throw new ForbiddenException('Tài khoản của bạn không có hồ sơ tài xế');
    }

    // 2.1. Tìm tất cả khoản tiền mặt COD hoặc CƯỚC đang do đúng tài xế này giữ
    // (trạng thái COLLECTED và chưa nằm trong phiếu PENDING cho thành phần tương ứng)
    const holdingPayments = await prisma.orderPayment.findMany({
      where: {
        OR: [
          {
            codCollectionStatus: CodCollectionStatus.COLLECTED,
            codCollectedByDriverId: staff.id,
            OR: [
              { remittanceId: null },
              { remittance: { status: { not: RemittanceStatus.PENDING } } },
            ],
          },
          {
            shippingCollectionStatus: CodCollectionStatus.COLLECTED,
            shippingCollectedByDriverId: staff.id,
            OR: [
              { shippingRemittanceId: null },
              { shippingRemittance: { status: { not: RemittanceStatus.PENDING } } },
            ],
          },
          {
            expressReturnCollectionStatus: CodCollectionStatus.COLLECTED,
            expressReturnCollectedByDriverId: staff.id,
            OR: [
              { expressReturnRemittanceId: null },
              { expressReturnRemittance: { status: { not: RemittanceStatus.PENDING } } },
            ],
          },
        ],
      },
      include: {
        remittance: { select: { id: true, status: true } },
        shippingRemittance: { select: { id: true, status: true } },
        expressReturnRemittance: { select: { id: true, status: true } },
        order: {
          select: {
            id: true,
            orderCode: true,
            receiverName: true,
            receiverPhone: true,
            deliveryAddressText: true,
            status: true,
            createdAt: true,
          },
        },
      },
      orderBy: [{ codCollectedAt: 'desc' }, { shippingCollectedAt: 'desc' }],
    });

    let totalHoldingCod = new Prisma.Decimal(0);
    let totalHoldingShipping = new Prisma.Decimal(0);
    let totalHoldingExpressReturn = new Prisma.Decimal(0);

    const holdingOrders = holdingPayments.map((p) => {
      const isHoldingCod =
        p.codCollectionStatus === CodCollectionStatus.COLLECTED &&
        p.codCollectedByDriverId === staff.id &&
        (!p.remittance || p.remittance.status !== RemittanceStatus.PENDING);

      const isHoldingShipping =
        p.shippingCollectionStatus === CodCollectionStatus.COLLECTED &&
        p.shippingCollectedByDriverId === staff.id &&
        (!p.shippingRemittance || p.shippingRemittance.status !== RemittanceStatus.PENDING);

      const isHoldingExpressReturn =
        p.expressReturnCollectionStatus === CodCollectionStatus.COLLECTED &&
        p.expressReturnCollectedByDriverId === staff.id &&
        (!p.expressReturnRemittance ||
          p.expressReturnRemittance.status !== RemittanceStatus.PENDING);

      const codAmount = isHoldingCod
        ? new Prisma.Decimal(p.actualCodCollected ?? p.finalCodAmount)
        : new Prisma.Decimal(0);
      const shippingAmount = isHoldingShipping
        ? new Prisma.Decimal(
            p.actualShippingCollected ??
              new Prisma.Decimal(p.finalShippingFee).plus(p.finalInsuranceFee)
          )
        : new Prisma.Decimal(0);
      const expressReturnAmount = isHoldingExpressReturn
        ? new Prisma.Decimal(
            p.expressReturnShippingCollected ?? p.expressReturnShippingFee ?? 0
          )
        : new Prisma.Decimal(0);

      totalHoldingCod = totalHoldingCod.plus(codAmount);
      totalHoldingExpressReturn = totalHoldingExpressReturn.plus(expressReturnAmount);
      totalHoldingShipping = totalHoldingShipping.plus(shippingAmount).plus(expressReturnAmount);

      const holdingComponents: Array<'COD' | 'SHIPPING' | 'EXPRESS_RETURN'> = [];
      if (isHoldingCod) holdingComponents.push('COD');
      if (isHoldingShipping) holdingComponents.push('SHIPPING');
      if (isHoldingExpressReturn) holdingComponents.push('EXPRESS_RETURN');

      return {
        orderId: p.orderId,
        orderCode: p.order.orderCode,
        receiverName: p.order.receiverName,
        receiverPhone: p.order.receiverPhone,
        deliveryAddressText: p.order.deliveryAddressText,
        finalCodAmount: p.finalCodAmount,
        actualCodCollected: p.actualCodCollected,
        codCollectedAt: p.codCollectedAt,
        finalShippingFee: p.finalShippingFee,
        finalInsuranceFee: p.finalInsuranceFee,
        actualShippingCollected: p.actualShippingCollected,
        shippingCollectedAt: p.shippingCollectedAt,
        shippingCollectionNote: p.shippingCollectionNote,
        expressReturnShippingFee: p.expressReturnShippingFee,
        expressReturnShippingCollected: p.expressReturnShippingCollected,
        expressReturnCollectedAt: p.expressReturnCollectedAt,
        codAmount,
        shippingAmount: shippingAmount.plus(expressReturnAmount),
        outboundShippingAmount: shippingAmount,
        expressReturnAmount,
        totalAmount: codAmount.plus(shippingAmount).plus(expressReturnAmount),
        holdingComponents,
        note: p.codCollectionNote || p.shippingCollectionNote || null,
      };
    });

    const totalHoldingAmount = totalHoldingCod.plus(totalHoldingShipping);

    // 2.2. Tìm số tiền đang nằm trong các phiếu PENDING chờ duyệt
    const pendingRemittances = await prisma.codRemittance.findMany({
      where: {
        shipperId: staff.id,
        status: RemittanceStatus.PENDING,
      },
      select: {
        id: true,
        code: true,
        expectedAmount: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    let pendingRemittanceAmount = new Prisma.Decimal(0);
    for (const r of pendingRemittances) {
      pendingRemittanceAmount = pendingRemittanceAmount.plus(r.expectedAmount);
    }

    return {
      shipper: {
        id: staff.id,
        fullName: staff.fullName,
        employeeCode: staff.employeeCode,
        assignedFacility: staff.assignedFacility
          ? {
              id: staff.assignedFacility.id,
              code: staff.assignedFacility.facilityCode,
              name: staff.assignedFacility.facilityName,
            }
          : null,
      },
      summary: {
        totalHoldingCod,
        totalHoldingShipping,
        totalHoldingExpressReturn,
        totalHoldingAmount,
        holdingOrdersCount: holdingOrders.length,
        pendingRemittanceAmount,
        pendingRemittancesCount: pendingRemittances.length,
      },
      holdingOrders,
      pendingRemittances,
    };
  }

  /**
   * 3. SHIPPER TẠO PHIẾU NỘP TIỀN COD (POST /cod/remittances)
   * Không truyền facilityId; server tự lấy từ Staff.assignedFacilityId.
   * Chống gom đơn trùng bằng updateMany atomic transaction.
   */
  public async createRemittance(userId: string, dto: CreateRemittanceDto) {
    const staff = await prisma.staff.findUnique({
      where: { userId },
      include: { assignedFacility: true },
    });

    if (!staff) {
      throw new ForbiddenException('Tài khoản của bạn không có hồ sơ tài xế');
    }

    if (!staff.assignedFacilityId) {
      throw new BadRequestException('Tài xế chưa được gán bưu cục làm việc, không thể tạo phiếu nộp tiền');
    }

    // Thực hiện trong Transaction có retry mã phiếu nếu trùng unique code
    let retries = 3;
    while (retries > 0) {
      try {
        return await prisma.$transaction(async (tx) => {
          // 3.1. Xác định danh sách OrderPayment cần nộp theo từng thành phần (COD vs SHIPPING)
          // Quy tắc ví: nếu đã có ...CollectedByDriverId thì BẮT BUỘC khớp đúng staff.id (không chuyển ví khi đổi tài xế);
          // chỉ fallback sang routeStops cho fixture/dữ liệu cũ chưa ghi ...CollectedByDriverId (null).
          const legacyRouteFilter: Prisma.OrderPaymentWhereInput = {
            order: {
              routeStops: {
                some: {
                  route: {
                    driverVehicleAssignment: {
                      driverId: staff.id,
                    },
                  },
                },
              },
            },
          };

          const orderIdFilter =
            dto.orderIds && dto.orderIds.length > 0 ? { orderId: { in: dto.orderIds } } : {};

          const [eligibleCodPayments, eligibleShippingPayments, eligibleExpressReturnPayments] =
            await Promise.all([
            tx.orderPayment.findMany({
              where: {
                ...orderIdFilter,
                codCollectionStatus: CodCollectionStatus.COLLECTED,
                AND: [
                  {
                    OR: [
                      { remittanceId: null },
                      { remittance: { status: { not: RemittanceStatus.PENDING } } },
                    ],
                  },
                  {
                    OR: [
                      { codCollectedByDriverId: staff.id },
                      { AND: [{ codCollectedByDriverId: null }, legacyRouteFilter] },
                    ],
                  },
                ],
              },
              include: { order: true },
            }),
            tx.orderPayment.findMany({
              where: {
                ...orderIdFilter,
                shippingCollectionStatus: CodCollectionStatus.COLLECTED,
                AND: [
                  {
                    OR: [
                      { shippingRemittanceId: null },
                      { shippingRemittance: { status: { not: RemittanceStatus.PENDING } } },
                    ],
                  },
                  {
                    OR: [
                      { shippingCollectedByDriverId: staff.id },
                      { AND: [{ shippingCollectedByDriverId: null }, legacyRouteFilter] },
                    ],
                  },
                ],
              },
              include: { order: true },
            }),
            tx.orderPayment.findMany({
              where: {
                ...orderIdFilter,
                expressReturnCollectionStatus: CodCollectionStatus.COLLECTED,
                expressReturnCollectedByDriverId: staff.id,
                OR: [
                  { expressReturnRemittanceId: null },
                  { expressReturnRemittance: { status: { not: RemittanceStatus.PENDING } } },
                ],
              },
              include: { order: true },
            }),
          ]);

          const mergedByPaymentId = new Map<
            string,
            {
              payment: (typeof eligibleCodPayments)[number];
              includeCod: boolean;
              includeShipping: boolean;
              includeExpressReturn: boolean;
              codAmount: Prisma.Decimal;
              shippingAmount: Prisma.Decimal;
              expressReturnAmount: Prisma.Decimal;
            }
          >();

          for (const p of eligibleCodPayments) {
            const codAmt = new Prisma.Decimal(p.actualCodCollected ?? p.finalCodAmount ?? 0);
            mergedByPaymentId.set(p.id, {
              payment: p,
              includeCod: true,
              includeShipping: false,
              includeExpressReturn: false,
              codAmount: codAmt,
              shippingAmount: new Prisma.Decimal(0),
              expressReturnAmount: new Prisma.Decimal(0),
            });
          }

          for (const p of eligibleShippingPayments) {
            const shipAmt = new Prisma.Decimal(
              p.actualShippingCollected ??
                new Prisma.Decimal(p.finalShippingFee).plus(p.finalInsuranceFee)
            );
            const existing = mergedByPaymentId.get(p.id);
            if (existing) {
              existing.includeShipping = true;
              existing.shippingAmount = shipAmt;
            } else {
              mergedByPaymentId.set(p.id, {
                payment: p,
                includeCod: false,
                includeShipping: true,
                includeExpressReturn: false,
                codAmount: new Prisma.Decimal(0),
                shippingAmount: shipAmt,
                expressReturnAmount: new Prisma.Decimal(0),
              });
            }
          }

          for (const p of eligibleExpressReturnPayments) {
            const retAmt = new Prisma.Decimal(
              p.expressReturnShippingCollected ?? p.expressReturnShippingFee ?? 0
            );
            const existing = mergedByPaymentId.get(p.id);
            if (existing) {
              existing.includeExpressReturn = true;
              existing.expressReturnAmount = retAmt;
            } else {
              mergedByPaymentId.set(p.id, {
                payment: p,
                includeCod: false,
                includeShipping: false,
                includeExpressReturn: true,
                codAmount: new Prisma.Decimal(0),
                shippingAmount: new Prisma.Decimal(0),
                expressReturnAmount: retAmt,
              });
            }
          }

          const mergedEntries = Array.from(mergedByPaymentId.values());

          if (mergedEntries.length === 0) {
            throw new BadRequestException('Không tìm thấy đơn hàng (COD hoặc cước) nào hợp lệ để lập phiếu nộp tiền');
          }

          if (dto.orderIds && dto.orderIds.length > 0) {
            const uniqueRequestedIds = new Set(dto.orderIds);
            const matchedOrderIds = new Set(mergedEntries.map((e) => e.payment.orderId));
            if (matchedOrderIds.size !== uniqueRequestedIds.size) {
              throw new BadRequestException(
                `Yêu cầu nộp ${uniqueRequestedIds.size} đơn nhưng chỉ tìm thấy ${matchedOrderIds.size} đơn hợp lệ (đang giữ và chưa nộp)`
              );
            }
          }

          // 3.2. Tính tổng tiền expectedAmount bằng Prisma.Decimal (COD + Cước + Phí hoàn Hỏa tốc)
          let expectedAmount = new Prisma.Decimal(0);
          const codPaymentIds: string[] = [];
          const shippingPaymentIds: string[] = [];
          const expressReturnPaymentIds: string[] = [];

          for (const entry of mergedEntries) {
            if (entry.includeCod) codPaymentIds.push(entry.payment.id);
            if (entry.includeShipping) shippingPaymentIds.push(entry.payment.id);
            if (entry.includeExpressReturn) expressReturnPaymentIds.push(entry.payment.id);
            expectedAmount = expectedAmount
              .plus(entry.codAmount)
              .plus(entry.shippingAmount)
              .plus(entry.expressReturnAmount);
          }

          // 3.3. Sinh mã phiếu nộp tiền NT-YYYYMMDD-xxx
          const remittanceCode = await CodService.generateRemittanceCode(tx);

          // 3.4. Tạo bản ghi CodRemittance
          const remittance = await tx.codRemittance.create({
            data: {
              code: remittanceCode,
              shipperId: staff.id,
              facilityId: staff.assignedFacilityId!,
              expectedAmount,
              status: RemittanceStatus.PENDING,
              note: dto.note?.trim() || null,
            },
          });

          // 3.5. Chống nộp trùng theo từng thành phần bằng updateMany atomic check (Rule 3)
          if (codPaymentIds.length > 0) {
            const codUpdateCount = await tx.orderPayment.updateMany({
              where: {
                id: { in: codPaymentIds },
                codCollectionStatus: CodCollectionStatus.COLLECTED,
                OR: [
                  { remittanceId: null },
                  { remittance: { status: { not: RemittanceStatus.PENDING } } },
                ],
              },
              data: {
                remittanceId: remittance.id,
                version: { increment: 1 },
              },
            });

            if (codUpdateCount.count !== codPaymentIds.length) {
              throw new ConflictException(
                'Xung đột nộp trùng đơn (COD): Một hoặc nhiều đơn hàng đã được đưa vào phiếu nộp khác'
              );
            }
          }

          if (shippingPaymentIds.length > 0) {
            const shipUpdateCount = await tx.orderPayment.updateMany({
              where: {
                id: { in: shippingPaymentIds },
                shippingCollectionStatus: CodCollectionStatus.COLLECTED,
                OR: [
                  { shippingRemittanceId: null },
                  { shippingRemittance: { status: { not: RemittanceStatus.PENDING } } },
                ],
              },
              data: {
                shippingRemittanceId: remittance.id,
                version: { increment: 1 },
              },
            });

            if (shipUpdateCount.count !== shippingPaymentIds.length) {
              throw new ConflictException(
                'Xung đột nộp trùng đơn (Cước): Một hoặc nhiều đơn hàng đã được đưa vào phiếu nộp cước khác'
              );
            }
          }

          if (expressReturnPaymentIds.length > 0) {
            const retUpdateCount = await tx.orderPayment.updateMany({
              where: {
                id: { in: expressReturnPaymentIds },
                expressReturnCollectionStatus: CodCollectionStatus.COLLECTED,
                OR: [
                  { expressReturnRemittanceId: null },
                  { expressReturnRemittance: { status: { not: RemittanceStatus.PENDING } } },
                ],
              },
              data: {
                expressReturnRemittanceId: remittance.id,
                version: { increment: 1 },
              },
            });

            if (retUpdateCount.count !== expressReturnPaymentIds.length) {
              throw new ConflictException(
                'Xung đột nộp trùng đơn (Phí hoàn Hỏa tốc): Một hoặc nhiều đơn hàng đã được đưa vào phiếu nộp khác'
              );
            }
          }

          // 3.6. Tạo các bản ghi CodRemittanceItem lưu tách codAmount, shippingAmount & expressReturnAmount (Rule 4)
          const itemsData = mergedEntries.map((entry) => ({
            remittanceId: remittance.id,
            orderPaymentId: entry.payment.id,
            amount: entry.codAmount.plus(entry.shippingAmount).plus(entry.expressReturnAmount),
            codAmount: entry.codAmount,
            shippingAmount: entry.shippingAmount,
            expressReturnAmount: entry.expressReturnAmount,
          }));

          await tx.codRemittanceItem.createMany({
            data: itemsData,
          });

          return {
            remittance: {
              id: remittance.id,
              code: remittance.code,
              facilityId: remittance.facilityId,
              facilityName: staff.assignedFacility?.facilityName,
              expectedAmount: remittance.expectedAmount,
              status: remittance.status,
              createdAt: remittance.createdAt,
              note: remittance.note,
            },
            ordersCount: mergedEntries.length,
            orders: mergedEntries.map((entry) => ({
              orderId: entry.payment.orderId,
              orderCode: entry.payment.order.orderCode,
              receiverName: entry.payment.order.receiverName,
              codAmount: entry.codAmount,
              shippingAmount: entry.shippingAmount,
              amount: entry.codAmount.plus(entry.shippingAmount),
            })),
          };
        });
      } catch (err: any) {
        if (err.code === 'P2002' && err.meta?.target?.includes('code')) {
          retries--;
          if (retries === 0) {
            throw new BadRequestException('Mã phiếu nộp tiền bị xung đột ghi đồng thời. Vui lòng thử lại sau giây lát.');
          }
          continue;
        }
        throw err;
      }
    }
  }

  /**
   * 4. TRA CỨU DANH SÁCH PHIẾU NỘP TIỀN COD (GET /cod/remittances)
   * ABAC: Staff chỉ xem bưu cục mình, Shipper chỉ xem phiếu mình, Admin xem toàn bộ.
   */
  public async getRemittances(user: UserPayload, query: GetRemittancesQueryDto) {
    const page = Number(query.page) || 1;
    const limit = Number(query.limit) || 20;
    const skip = (page - 1) * limit;

    const where: Prisma.CodRemittanceWhereInput = {};

    // 4.1. Phân quyền theo dữ liệu (ABAC)
    if (user.roles.includes('ADMIN')) {
      if (query.facilityId) where.facilityId = query.facilityId;
      if (query.shipperId) where.shipperId = query.shipperId;
    } else if (user.roles.includes('STAFF')) {
      const staff = await prisma.staff.findUnique({ where: { userId: user.id } });
      if (!staff?.assignedFacilityId) {
        throw new ForbiddenException('Tài khoản nhân viên chưa được gán bưu cục làm việc');
      }
      where.facilityId = staff.assignedFacilityId;
      if (query.shipperId) where.shipperId = query.shipperId;
    } else if (user.roles.includes('SHIPPER')) {
      const staff = await prisma.staff.findUnique({ where: { userId: user.id } });
      if (!staff) {
        throw new ForbiddenException('Không tìm thấy thông tin tài xế của bạn');
      }
      where.shipperId = staff.id;
    } else {
      throw new ForbiddenException('Bạn không có quyền truy cập danh sách phiếu nộp tiền');
    }

    // 4.2. Bộ lọc trạng thái & thời gian
    if (query.status) {
      where.status = query.status;
    }

    if (query.fromDate || query.toDate) {
      where.createdAt = {};
      if (query.fromDate) where.createdAt.gte = new Date(query.fromDate);
      if (query.toDate) where.createdAt.lte = new Date(query.toDate);
    }

    const [total, remittances] = await Promise.all([
      prisma.codRemittance.count({ where }),
      prisma.codRemittance.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          shipper: {
            select: {
              id: true,
              fullName: true,
              employeeCode: true,
              phone: true,
            },
          },
          facility: {
            select: {
              id: true,
              facilityCode: true,
              facilityName: true,
            },
          },
          confirmedBy: {
            select: {
              id: true,
              fullName: true,
              employeeCode: true,
            },
          },
          items: {
            select: {
              codAmount: true,
              shippingAmount: true,
              amount: true,
            },
          },
          _count: {
            select: {
              orderPayments: true,
              shippingOrderPayments: true,
              items: true,
            },
          },
        },
      }),
    ]);

    return {
      remittances: remittances.map((r) => {
        const summary = summarizeRemittanceItems(r.items);
        return {
          id: r.id,
          code: r.code,
          expectedAmount: r.expectedAmount,
          codAmount: summary.codAmount,
          shippingAmount: summary.shippingAmount,
          actualAmount: r.actualAmount,
          difference: r.difference,
          status: r.status,
          note: r.note,
          rejectReason: r.rejectReason,
          createdAt: r.createdAt,
          confirmedAt: r.confirmedAt,
          shipper: r.shipper,
          facility: r.facility,
          confirmedBy: r.confirmedBy,
          ordersCount:
            r.status === RemittanceStatus.REJECTED
              ? r._count.items
              : Math.max(r._count.items, r._count.orderPayments, r._count.shippingOrderPayments),
        };
      }),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  /**
   * 5. XEM CHI TIẾT 1 PHIẾU NỘP TIỀN COD (GET /cod/remittances/:id)
   */
  public async getRemittanceById(user: UserPayload, id: string) {
    const remittance = await prisma.codRemittance.findUnique({
      where: { id },
      include: {
        shipper: {
          select: {
            id: true,
            fullName: true,
            employeeCode: true,
            phone: true,
          },
        },
        facility: {
          select: {
            id: true,
            facilityCode: true,
            facilityName: true,
          },
        },
        confirmedBy: {
          select: {
            id: true,
            fullName: true,
            employeeCode: true,
          },
        },
        orderPayments: {
          include: {
            order: {
              select: {
                id: true,
                orderCode: true,
                receiverName: true,
                receiverPhone: true,
                deliveryAddressText: true,
                status: true,
                createdAt: true,
              },
            },
          },
        },
        items: {
          include: {
            orderPayment: {
              include: {
                order: {
                  select: {
                    id: true,
                    orderCode: true,
                    receiverName: true,
                    receiverPhone: true,
                    deliveryAddressText: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!remittance) {
      throw new NotFoundException(`Không tìm thấy phiếu nộp tiền với ID: ${id}`);
    }

    // Kiểm tra quyền truy cập (ABAC)
    if (!user.roles.includes('ADMIN')) {
      const staff = await prisma.staff.findUnique({ where: { userId: user.id } });
      if (user.roles.includes('STAFF')) {
        if (remittance.facilityId !== staff?.assignedFacilityId) {
          throw new ForbiddenException('Bạn chỉ có quyền xem phiếu nộp tiền thuộc bưu cục của mình');
        }
      } else if (user.roles.includes('SHIPPER')) {
        if (remittance.shipperId !== staff?.id) {
          throw new ForbiddenException('Bạn chỉ có quyền xem phiếu nộp tiền do chính mình tạo');
        }
      }
    }

    // Nếu phiếu đã bị REJECTED, danh sách đơn trong orderPayments có thể rỗng do đã gỡ remittanceId,
    // lúc này lấy từ bảng CodRemittanceItem để đảm bảo luôn xem lại được chi tiết lịch sử.
    // Luôn cô lập theo từng thành phần thực nộp của phiếu để không lộ/lẫn khoản thu của tài xế khác.
    const summary = summarizeRemittanceItems(remittance.items);
    const orders = remittance.items.map((item) => {
      const breakdown = resolveRemittanceItemBreakdown(item);
      const expectedCodAmount = breakdown.includesCod
        ? new Prisma.Decimal(item.orderPayment.finalCodAmount ?? 0)
        : new Prisma.Decimal(0);
      const expectedShippingAmount = breakdown.includesShipping
        ? new Prisma.Decimal(item.orderPayment.finalShippingFee ?? 0).plus(
            item.orderPayment.finalInsuranceFee ?? 0
          )
        : new Prisma.Decimal(0);
      const expectedExpressReturnAmount = breakdown.includesExpressReturn
        ? new Prisma.Decimal(item.orderPayment.expressReturnShippingFee ?? 0)
        : new Prisma.Decimal(0);

      return {
        orderId: item.orderPayment.order.id,
        orderCode: item.orderPayment.order.orderCode,
        receiverName: item.orderPayment.order.receiverName,
        receiverPhone: item.orderPayment.order.receiverPhone,
        deliveryAddressText: item.orderPayment.order.deliveryAddressText,
        amount: breakdown.totalAmount,
        codAmount: breakdown.codAmount,
        shippingAmount: breakdown.shippingAmount,
        expressReturnAmount: breakdown.expressReturnAmount,
        includesCod: breakdown.includesCod,
        includesShipping: breakdown.includesShipping,
        includesExpressReturn: breakdown.includesExpressReturn,
        isLegacyItem: breakdown.isLegacyItem,
        expectedCodAmount,
        expectedShippingAmount,
        expectedExpressReturnAmount,
        feePayer: item.orderPayment.feePayer,
        shippingPaymentTiming: item.orderPayment.shippingPaymentTiming,
        finalCodAmount: expectedCodAmount,
        actualCodCollected: breakdown.includesCod ? breakdown.codAmount : null,
        codCollectionNote: breakdown.includesCod ? item.orderPayment.codCollectionNote : null,
        codCollectionStatus: breakdown.includesCod ? item.orderPayment.codCollectionStatus : null,
        codCollectedAt: breakdown.includesCod ? item.orderPayment.codCollectedAt : null,
        finalShippingFee: breakdown.includesShipping
          ? item.orderPayment.finalShippingFee
          : new Prisma.Decimal(0),
        finalInsuranceFee: breakdown.includesShipping
          ? item.orderPayment.finalInsuranceFee
          : new Prisma.Decimal(0),
        actualShippingCollected: breakdown.includesShipping ? breakdown.shippingAmount : null,
        shippingCollectionNote: breakdown.includesShipping
          ? item.orderPayment.shippingCollectionNote
          : null,
        shippingCollectionStatus: breakdown.includesShipping
          ? item.orderPayment.shippingCollectionStatus
          : null,
        shippingCollectedAt: breakdown.includesShipping
          ? item.orderPayment.shippingCollectedAt
          : null,
      };
    });

    return {
      id: remittance.id,
      code: remittance.code,
      expectedAmount: remittance.expectedAmount,
      codAmount: summary.codAmount,
      shippingAmount: summary.shippingAmount,
      expressReturnAmount: summary.expressReturnAmount,
      ordersCount: orders.length,
      actualAmount: remittance.actualAmount,
      difference: remittance.difference,
      status: remittance.status,
      note: remittance.note,
      rejectReason: remittance.rejectReason,
      createdAt: remittance.createdAt,
      confirmedAt: remittance.confirmedAt,
      shipper: remittance.shipper,
      facility: remittance.facility,
      confirmedBy: remittance.confirmedBy,
      orders,
      items: remittance.items,
    };
  }

  /**
   * Kiểm tra quyền duyệt / từ chối phiếu nộp tiền theo role (ADMIN không bắt buộc có hồ sơ Staff).
   */
  private async resolveRemittanceReviewer(user: UserPayload, facilityId: string) {
    const isAdmin = Boolean(user?.roles?.includes('ADMIN'));
    const staff = await prisma.staff.findUnique({
      where: { userId: user.id },
      select: {
        id: true,
        fullName: true,
        employeeCode: true,
        assignedFacilityId: true,
      },
    });

    if (!isAdmin) {
      if (!staff) {
        throw new ForbiddenException('Tài khoản không có hồ sơ nhân viên để xử lý phiếu nộp tiền');
      }
      if (staff.assignedFacilityId !== facilityId) {
        throw new ForbiddenException('Bạn chỉ có quyền xử lý phiếu nộp tiền thuộc bưu cục quản lý của mình');
      }
    }

    return {
      isAdmin,
      staff,
    };
  }

  /**
   * 6. STAFF BƯU CỤC / ADMIN XÁC NHẬN NHẬN TIỀN COD (PATCH /cod/remittances/:id/confirm)
   * Chống xử lý trùng bằng updateMany { id, status: PENDING }.
   * Chuyển đơn sang REMITTED và cập nhật paymentStatus = PAID nếu cước đã thanh toán (hoặc feePayer === RECEIVER).
   */
  public async confirmRemittance(user: UserPayload, id: string, dto: ConfirmRemittanceDto) {
    const remittance = await prisma.codRemittance.findUnique({
      where: { id },
    });

    if (!remittance) {
      throw new NotFoundException(`Không tìm thấy phiếu nộp tiền với ID: ${id}`);
    }

    const { staff } = await this.resolveRemittanceReviewer(user, remittance.facilityId);

    const actualAmount = new Prisma.Decimal(dto.actualAmount);
    const difference = actualAmount.minus(remittance.expectedAmount);

    // Bắt buộc có note nếu lệch tiền
    if (!difference.isZero()) {
      if (!dto.note || !dto.note.trim()) {
        throw new BadRequestException(
          `Số tiền thực nhận (${actualAmount.toString()}đ) khác với số tiền dự kiến (${remittance.expectedAmount.toString()}đ). Chênh lệch: ${difference.toString()}đ. Bắt buộc phải nhập ghi chú (note) giải trình.`
        );
      }
    }

    return await prisma.$transaction(async (tx) => {
      // 6.1. Chống xử lý trùng bằng updateMany { id, status: PENDING } (Rule 5)
      const updateRemit = await tx.codRemittance.updateMany({
        where: {
          id,
          status: RemittanceStatus.PENDING,
        },
        data: {
          status: RemittanceStatus.CONFIRMED,
          actualAmount,
          difference,
          confirmedById: staff?.id ?? null,
          confirmedAt: new Date(),
          note: dto.note?.trim() || remittance.note,
        },
      });

      if (updateRemit.count !== 1) {
        throw new ConflictException('Phiếu nộp tiền không tồn tại hoặc đã được xử lý trước đó');
      }

      // 6.2. Lấy các OrderPayment & CodRemittanceItem thuộc phiếu để cập nhật chuẩn xác theo từng thành phần
      const remittanceItems = tx.codRemittanceItem?.findMany
        ? await tx.codRemittanceItem.findMany({ where: { remittanceId: id } })
        : [];

      const orderPayments = await tx.orderPayment.findMany({
        where: {
          OR: [
            { remittanceId: id },
            { shippingRemittanceId: id },
            { expressReturnRemittanceId: id },
          ],
        },
      });

      const itemsByPaymentId = new Map<string, (typeof remittanceItems)[number]>();
      for (const it of remittanceItems) {
        itemsByPaymentId.set(it.orderPaymentId, it);
      }

      for (const op of orderPayments) {
        const item = itemsByPaymentId.get(op.id);
        const breakdown = resolveRemittanceItemBreakdown(item);

        const hasCodComponent = item
          ? (op.remittanceId === undefined || op.remittanceId === id) && breakdown.includesCod
          : op.remittanceId === undefined || op.remittanceId === id;
        const hasShippingComponent = item
          ? op.shippingRemittanceId === id && breakdown.includesShipping
          : op.shippingRemittanceId === id;
        const hasExpressReturnComponent = item
          ? op.expressReturnRemittanceId === id && breakdown.includesExpressReturn
          : op.expressReturnRemittanceId === id;

        const nextShippingPaid =
          hasShippingComponent || op.shippingPaymentStatus === PaymentStatus.PAID;
        const finalCodAmt = new Prisma.Decimal(op.finalCodAmount || 0);
        const nextCodSettled =
          hasCodComponent ||
          finalCodAmt.lte(0) ||
          op.codCollectionStatus === CodCollectionStatus.REMITTED;
        const expRetFeeAmt = new Prisma.Decimal(op.expressReturnShippingFee || 0);
        const nextExpressReturnSettled =
          hasExpressReturnComponent ||
          expRetFeeAmt.lte(0) ||
          op.expressReturnCollectionStatus === CodCollectionStatus.REMITTED ||
          op.expressReturnCollectionStatus === CodCollectionStatus.NOT_APPLICABLE;

        const updatePayload: Prisma.OrderPaymentUpdateInput = {
          version: { increment: 1 },
        };
        if (hasCodComponent) {
          updatePayload.codCollectionStatus = CodCollectionStatus.REMITTED;
        }
        if (hasShippingComponent) {
          updatePayload.shippingCollectionStatus = CodCollectionStatus.REMITTED;
          updatePayload.shippingPaymentStatus = PaymentStatus.PAID;
        }
        if (hasExpressReturnComponent) {
          updatePayload.expressReturnCollectionStatus = CodCollectionStatus.REMITTED;
          updatePayload.shippingPaymentStatus = PaymentStatus.PAID;
        }
        if (nextShippingPaid && nextCodSettled && nextExpressReturnSettled) {
          updatePayload.paymentStatus = PaymentStatus.PAID;
        }

        await tx.orderPayment.update({
          where: { id: op.id },
          data: updatePayload,
        });

        const now = new Date();
        if (hasCodComponent) {
          const codTransAmount = !breakdown.codAmount.isZero()
            ? breakdown.codAmount
            : new Prisma.Decimal(op.actualCodCollected || op.finalCodAmount);
          await tx.paymentTransaction.create({
            data: {
              orderPaymentId: op.id,
              gatewayProvider: GatewayProvider.CASH,
              merchantTransCode: `${remittance.code}_${op.orderId.substring(0, 8)}`,
              amount: codTransAmount,
              codAmount: codTransAmount,
              currency: 'VND',
              transactionType: TransactionType.COD_COLLECTION,
              transactionStatus: TransactionStatus.SUCCESS,
              collectedByDriverId: remittance.shipperId,
              paidAt: now,
              providerMetadata: {
                remittanceId: remittance.id,
                remittanceCode: remittance.code,
                component: 'COD',
                confirmedByStaffId: staff?.id ?? null,
                confirmedByUserId: user.id,
              },
            },
          });
        }

        if (hasShippingComponent) {
          const shipTransAmount = !breakdown.shippingAmount.isZero()
            ? breakdown.shippingAmount
            : new Prisma.Decimal(
                op.actualShippingCollected ??
                  new Prisma.Decimal(op.finalShippingFee).plus(op.finalInsuranceFee)
              );
          await tx.paymentTransaction.create({
            data: {
              orderPaymentId: op.id,
              gatewayProvider: GatewayProvider.CASH,
              merchantTransCode: `${remittance.code}_SHIP_${op.orderId.substring(0, 8)}`,
              amount: shipTransAmount,
              shippingAmount: shipTransAmount,
              codAmount: new Prisma.Decimal(0),
              currency: 'VND',
              transactionType: TransactionType.PREPAY_SHIPPING,
              transactionStatus: TransactionStatus.SUCCESS,
              collectedByDriverId: remittance.shipperId,
              paidAt: now,
              providerMetadata: {
                remittanceId: remittance.id,
                remittanceCode: remittance.code,
                component: 'SHIPPING',
                confirmedByStaffId: staff?.id ?? null,
                confirmedByUserId: user.id,
              },
            },
          });
        }

        if (hasExpressReturnComponent) {
          const retTransAmount = !breakdown.expressReturnAmount.isZero()
            ? breakdown.expressReturnAmount
            : new Prisma.Decimal(
                op.expressReturnShippingCollected ?? op.expressReturnShippingFee ?? 0
              );
          await tx.paymentTransaction.create({
            data: {
              orderPaymentId: op.id,
              gatewayProvider: GatewayProvider.CASH,
              merchantTransCode: `${remittance.code}_EXPRET_${op.orderId.substring(0, 8)}`,
              amount: retTransAmount,
              shippingAmount: retTransAmount,
              codAmount: new Prisma.Decimal(0),
              currency: 'VND',
              transactionType: TransactionType.PREPAY_SHIPPING,
              transactionStatus: TransactionStatus.SUCCESS,
              collectedByDriverId: remittance.shipperId,
              paidAt: now,
              providerMetadata: {
                remittanceId: remittance.id,
                remittanceCode: remittance.code,
                component: 'EXPRESS_RETURN_SHIPPING',
                confirmedByStaffId: staff?.id ?? null,
                confirmedByUserId: user.id,
              },
            },
          });
        }
      }

      return {
        id: remittance.id,
        code: remittance.code,
        status: RemittanceStatus.CONFIRMED,
        expectedAmount: remittance.expectedAmount,
        actualAmount,
        difference,
        confirmedAt: new Date(),
        confirmedBy: staff
          ? {
              id: staff.id,
              fullName: staff.fullName,
              employeeCode: staff.employeeCode,
            }
          : {
              id: null,
              fullName: user.username,
              employeeCode: 'ADMIN',
            },
        note: dto.note?.trim() || remittance.note,
        ordersCount: orderPayments.length,
      };
    });
  }

  /**
   * 7. BƯU CỤC / ADMIN TỪ CHỐI PHIẾU NỘP TIỀN COD (PATCH /cod/remittances/:id/reject)
   * Chống xử lý trùng bằng updateMany { id, status: PENDING }.
   * Bắt buộc có rejectReason. Chỉ gỡ remittanceId cho các đơn đang gắn đúng remittanceId = id.
   */
  public async rejectRemittance(user: UserPayload, id: string, dto: RejectRemittanceDto) {
    const remittance = await prisma.codRemittance.findUnique({
      where: { id },
    });

    if (!remittance) {
      throw new NotFoundException(`Không tìm thấy phiếu nộp tiền với ID: ${id}`);
    }

    const { staff } = await this.resolveRemittanceReviewer(user, remittance.facilityId);

    return await prisma.$transaction(async (tx) => {
      // 7.1. Chống xử lý trùng bằng updateMany (Rule 5)
      const updateRemit = await tx.codRemittance.updateMany({
        where: {
          id,
          status: RemittanceStatus.PENDING,
        },
        data: {
          status: RemittanceStatus.REJECTED,
          rejectReason: dto.rejectReason.trim(),
          confirmedById: staff?.id ?? null,
          confirmedAt: new Date(),
        },
      });

      if (updateRemit.count !== 1) {
        throw new ConflictException('Phiếu nộp tiền không tồn tại hoặc đã được xử lý trước đó');
      }

      // 7.2. Chỉ gỡ remittanceId / shippingRemittanceId / expressReturnRemittanceId khỏi các OrderPayment thực sự đang gắn với phiếu này
      const items = await tx.codRemittanceItem.findMany({
        where: { remittanceId: id },
        select: { orderPaymentId: true, shippingAmount: true, expressReturnAmount: true },
      });
      const paymentIds = items.map((it) => it.orderPaymentId);
      const hasShippingItems = items.some((it: any) => Number(it.shippingAmount || 0) > 0);
      const hasExpressReturnItems = items.some(
        (it: any) => Number(it.expressReturnAmount || 0) > 0
      );

      await tx.orderPayment.updateMany({
        where: {
          remittanceId: id,
          ...(paymentIds.length > 0 ? { id: { in: paymentIds } } : {}),
        },
        data: {
          remittanceId: null,
          version: { increment: 1 },
        },
      });

      if (hasShippingItems) {
        await tx.orderPayment.updateMany({
          where: {
            shippingRemittanceId: id,
            ...(paymentIds.length > 0 ? { id: { in: paymentIds } } : {}),
          },
          data: {
            shippingRemittanceId: null,
            version: { increment: 1 },
          },
        });
      }

      if (hasExpressReturnItems) {
        await tx.orderPayment.updateMany({
          where: {
            expressReturnRemittanceId: id,
            ...(paymentIds.length > 0 ? { id: { in: paymentIds } } : {}),
          },
          data: {
            expressReturnRemittanceId: null,
            version: { increment: 1 },
          },
        });
      }

      return {
        id: remittance.id,
        code: remittance.code,
        status: RemittanceStatus.REJECTED,
        rejectReason: dto.rejectReason.trim(),
        confirmedAt: new Date(),
        confirmedBy: staff
          ? {
              id: staff.id,
              fullName: staff.fullName,
              employeeCode: staff.employeeCode,
            }
          : {
              id: null,
              fullName: user.username,
              employeeCode: 'ADMIN',
            },
      };
    });
  }

  /**
   * Helper khởi tạo entry trong shipperMap cho getCodReport
   */
  private static ensureShipperReportEntry(
    shipperMap: Record<string, any>,
    driver: { id: string; fullName: string; employeeCode: string; phone: string }
  ) {
    if (!shipperMap[driver.id]) {
      shipperMap[driver.id] = {
        shipperId: driver.id,
        fullName: driver.fullName,
        employeeCode: driver.employeeCode,
        phone: driver.phone,
        holdingAmount: new Prisma.Decimal(0),
        inRemittanceAmount: new Prisma.Decimal(0),
        remittedAmount: new Prisma.Decimal(0),
        shippingHoldingAmount: new Prisma.Decimal(0),
        shippingInRemittanceAmount: new Prisma.Decimal(0),
        shippingRemittedAmount: new Prisma.Decimal(0),
        difference: new Prisma.Decimal(0),
        ordersCount: 0,
        autoFallbackCount: 0,
      };
    }
    return shipperMap[driver.id];
  }

  /**
   * 8. BÁO CÁO CÔNG NỢ COD TOÀN HỆ THỐNG (GET /cod/report) - Dành cho ADMIN
   * Báo cáo COD CHỈ ĐỌC TỪ BẢNG OrderPayment.
   */
  public async getCodReport(query: CodReportQueryDto) {
    const paymentWhere: Prisma.OrderPaymentWhereInput = {
      OR: [
        { finalCodAmount: { gt: 0 } },
        {
          shippingCollectionStatus: {
            in: [CodCollectionStatus.COLLECTED, CodCollectionStatus.REMITTED],
          },
        },
        {
          expressReturnCollectionStatus: {
            in: [CodCollectionStatus.COLLECTED, CodCollectionStatus.REMITTED],
          },
        },
        { codCollectionSource: CashCollectionSource.AUTO_FALLBACK },
        { shippingCollectionSource: CashCollectionSource.AUTO_FALLBACK },
      ],
    };

    if (query.facilityId) {
      paymentWhere.order = {
        destinationFacilityId: query.facilityId,
      };
    }

    if (query.fromDate || query.toDate) {
      paymentWhere.createdAt = {};
      if (query.fromDate) paymentWhere.createdAt.gte = new Date(query.fromDate);
      if (query.toDate) paymentWhere.createdAt.lte = new Date(query.toDate);
    }

    // Đọc toàn bộ OrderPayment đáp ứng điều kiện
    const allPayments = await prisma.orderPayment.findMany({
      where: paymentWhere,
      include: {
        transactions: true,
        codCollectedByDriver: {
          select: { id: true, fullName: true, employeeCode: true, phone: true },
        },
        shippingCollectedByDriver: {
          select: { id: true, fullName: true, employeeCode: true, phone: true },
        },
        expressReturnCollectedByDriver: {
          select: { id: true, fullName: true, employeeCode: true, phone: true },
        },
        remittance: {
          include: {
            facility: {
              select: { id: true, facilityCode: true, facilityName: true },
            },
          },
        },
        shippingRemittance: {
          include: {
            facility: {
              select: { id: true, facilityCode: true, facilityName: true },
            },
          },
        },
        expressReturnRemittance: {
          include: {
            facility: {
              select: { id: true, facilityCode: true, facilityName: true },
            },
          },
        },
        order: {
          include: {
            destinationFacility: {
              select: { id: true, facilityCode: true, facilityName: true },
            },
            routeStops: {
              include: {
                route: {
                  include: {
                    driverVehicleAssignment: {
                      include: {
                        driver: {
                          select: { id: true, fullName: true, employeeCode: true, phone: true },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    // Thống kê tổng quan COD
    let totalOrdersWithCod = 0;
    let totalPendingCollection = new Prisma.Decimal(0); // Chưa thu (PENDING_COLLECTION)
    let totalHolding = new Prisma.Decimal(0);           // Shipper đang giữ (COLLECTED và không PENDING)
    let totalInRemittance = new Prisma.Decimal(0);      // Chờ duyệt nộp (COLLECTED & remittance.status == PENDING)
    let remittedCash = new Prisma.Decimal(0);           // Đã nộp tiền mặt vào quỹ qua phiếu nộp
    let paidOnline = new Prisma.Decimal(0);             // Thanh toán trực tuyến qua ZaloPay (ZALOPAY_ONLINE)
    let totalOrderDifference = new Prisma.Decimal(0);   // Tổng (actualCodCollected - finalCodAmount)
    let autoFallbackCount = 0;                          // Số đơn thu tiền qua AUTO_FALLBACK cần kiểm tra
    let codSettleableCount = 0;                         // Số đơn COD đủ điều kiện đối soát trả Shop (Phase C)

    // Thống kê tổng quan tiền mặt CƯỚC vận chuyển
    let totalShippingHolding = new Prisma.Decimal(0);
    let totalShippingInRemittance = new Prisma.Decimal(0);
    let remittedShippingCash = new Prisma.Decimal(0);
    let shippingAutoFallbackCount = 0;

    // Nhóm theo Shipper và Bưu cục
    const shipperMap: Record<string, any> = {};
    const facilityMap: Record<string, any> = {};

    for (const p of allPayments) {
      const hasCod = new Prisma.Decimal(p.finalCodAmount).gt(0);
      if (hasCod) {
        totalOrdersWithCod++;
      }

      if (isCodSettleable(p)) {
        codSettleableCount++;
      }

      const isCodFallback =
        p.codCollectionSource === CashCollectionSource.AUTO_FALLBACK ||
        Boolean(p.codCollectionNote && p.codCollectionNote.includes('AUTO_FALLBACK'));
      const isShippingFallback =
        p.shippingCollectionSource === CashCollectionSource.AUTO_FALLBACK ||
        Boolean(p.shippingCollectionNote && p.shippingCollectionNote.includes('AUTO_FALLBACK'));

      if (isCodFallback || isShippingFallback) {
        autoFallbackCount++;
      }
      if (isShippingFallback) {
        shippingAutoFallbackCount++;
      }

      const legacyRouteDriver = p.order.routeStops.find(
        (rs) => rs.route?.driverVehicleAssignment?.driver
      )?.route?.driverVehicleAssignment?.driver;

      const codDriver =
        p.codCollectedByDriver ?? (p.codCollectedByDriverId === null ? legacyRouteDriver : undefined);
      const shippingDriver =
        p.shippingCollectedByDriver ??
        (p.shippingCollectedByDriverId === null ? legacyRouteDriver : undefined);

      const fallbackTrackedDrivers = new Set<string>();
      const countedOrderDrivers = new Set<string>();

      if (hasCod) {
        const amount = p.actualCodCollected || p.finalCodAmount;
        const isPendingRemittance = Boolean(
          p.remittance && p.remittance.status === RemittanceStatus.PENDING
        );

        if (p.codCollectionStatus === CodCollectionStatus.PENDING_COLLECTION) {
          totalPendingCollection = totalPendingCollection.plus(amount);
        } else if (p.codCollectionStatus === CodCollectionStatus.COLLECTED) {
          if (isPendingRemittance) {
            totalInRemittance = totalInRemittance.plus(amount);
          } else {
            totalHolding = totalHolding.plus(amount);
          }
        } else if (p.codCollectionStatus === CodCollectionStatus.REMITTED) {
          const isZaloPayOnlineCod = p.transactions?.some(
            (t) =>
              t.transactionType === TransactionType.COD_COLLECTION &&
              t.transactionStatus === TransactionStatus.SUCCESS &&
              t.gatewayProvider === GatewayProvider.ZALOPAY
          );

          if (isZaloPayOnlineCod) {
            paidOnline = paidOnline.plus(amount);
          } else {
            remittedCash = remittedCash.plus(amount);
          }
        }

        if (p.actualCodCollected !== null && p.actualCodCollected !== undefined) {
          const orderDiff = new Prisma.Decimal(p.actualCodCollected).minus(
            new Prisma.Decimal(p.finalCodAmount)
          );
          totalOrderDifference = totalOrderDifference.plus(orderDiff);
        }

        if (codDriver) {
          const sData = CodService.ensureShipperReportEntry(shipperMap, codDriver);
          if (!countedOrderDrivers.has(codDriver.id)) {
            sData.ordersCount++;
            countedOrderDrivers.add(codDriver.id);
          }
          if (isCodFallback && !fallbackTrackedDrivers.has(codDriver.id)) {
            sData.autoFallbackCount++;
            fallbackTrackedDrivers.add(codDriver.id);
          }

          if (p.codCollectionStatus === CodCollectionStatus.COLLECTED) {
            if (isPendingRemittance) {
              sData.inRemittanceAmount = sData.inRemittanceAmount.plus(amount);
            } else {
              sData.holdingAmount = sData.holdingAmount.plus(amount);
            }
          } else if (p.codCollectionStatus === CodCollectionStatus.REMITTED) {
            sData.remittedAmount = sData.remittedAmount.plus(amount);
          }
        }

        const fac = p.remittance?.facility || p.order.destinationFacility;
        if (fac) {
          if (!facilityMap[fac.id]) {
            facilityMap[fac.id] = {
              facilityId: fac.id,
              facilityCode: fac.facilityCode,
              facilityName: fac.facilityName,
              holdingAmount: new Prisma.Decimal(0),
              inRemittanceAmount: new Prisma.Decimal(0),
              remittedAmount: new Prisma.Decimal(0),
              ordersCount: 0,
            };
          }
          const fData = facilityMap[fac.id];
          fData.ordersCount++;
          if (p.codCollectionStatus === CodCollectionStatus.COLLECTED) {
            if (isPendingRemittance) {
              fData.inRemittanceAmount = fData.inRemittanceAmount.plus(amount);
            } else {
              fData.holdingAmount = fData.holdingAmount.plus(amount);
            }
          } else if (p.codCollectionStatus === CodCollectionStatus.REMITTED) {
            fData.remittedAmount = fData.remittedAmount.plus(amount);
          }
        }
      }

      // Tổng hợp thêm tiền mặt CƯỚC vận chuyển nếu có thu / fallback
      const hasShippingCash =
        p.shippingCollectionStatus === CodCollectionStatus.COLLECTED ||
        p.shippingCollectionStatus === CodCollectionStatus.REMITTED;

      if (hasShippingCash || isShippingFallback) {
        const shipAmount = new Prisma.Decimal(
          p.actualShippingCollected ??
            new Prisma.Decimal(p.finalShippingFee).plus(p.finalInsuranceFee)
        );
        const isPendingShipRemit = Boolean(
          p.shippingRemittance && p.shippingRemittance.status === RemittanceStatus.PENDING
        );

        if (p.shippingCollectionStatus === CodCollectionStatus.COLLECTED) {
          if (isPendingShipRemit) {
            totalShippingInRemittance = totalShippingInRemittance.plus(shipAmount);
          } else {
            totalShippingHolding = totalShippingHolding.plus(shipAmount);
          }
        } else if (p.shippingCollectionStatus === CodCollectionStatus.REMITTED) {
          const isZaloPayOnlineShip = p.transactions?.some(
            (t) =>
              t.transactionType === TransactionType.PREPAY_SHIPPING &&
              t.transactionStatus === TransactionStatus.SUCCESS &&
              t.gatewayProvider === GatewayProvider.ZALOPAY
          );
          if (!isZaloPayOnlineShip) {
            remittedShippingCash = remittedShippingCash.plus(shipAmount);
          }
        }

        if (shippingDriver) {
          const sData = CodService.ensureShipperReportEntry(shipperMap, shippingDriver);
          if (!countedOrderDrivers.has(shippingDriver.id)) {
            sData.ordersCount++;
            countedOrderDrivers.add(shippingDriver.id);
          }
          if (isShippingFallback && !fallbackTrackedDrivers.has(shippingDriver.id)) {
            sData.autoFallbackCount++;
            fallbackTrackedDrivers.add(shippingDriver.id);
          }

          if (p.shippingCollectionStatus === CodCollectionStatus.COLLECTED) {
            if (isPendingShipRemit) {
              sData.shippingInRemittanceAmount =
                sData.shippingInRemittanceAmount.plus(shipAmount);
            } else {
              sData.shippingHoldingAmount = sData.shippingHoldingAmount.plus(shipAmount);
            }
          } else if (p.shippingCollectionStatus === CodCollectionStatus.REMITTED) {
            sData.shippingRemittedAmount = sData.shippingRemittedAmount.plus(shipAmount);
          }
        }
      }

      // Tổng hợp riêng tiền mặt CƯỚC HOÀN HỎA TỐC (70%) nếu có thu
      const hasExpressReturnCash =
        p.expressReturnCollectionStatus === CodCollectionStatus.COLLECTED ||
        p.expressReturnCollectionStatus === CodCollectionStatus.REMITTED;

      if (hasExpressReturnCash) {
        const retAmount = new Prisma.Decimal(
          p.expressReturnShippingCollected ?? p.expressReturnShippingFee ?? 0
        );
        const isPendingRetRemit = Boolean(
          p.expressReturnRemittance && p.expressReturnRemittance.status === RemittanceStatus.PENDING
        );

        if (p.expressReturnCollectionStatus === CodCollectionStatus.COLLECTED) {
          if (isPendingRetRemit) {
            totalShippingInRemittance = totalShippingInRemittance.plus(retAmount);
          } else {
            totalShippingHolding = totalShippingHolding.plus(retAmount);
          }
        } else if (p.expressReturnCollectionStatus === CodCollectionStatus.REMITTED) {
          remittedShippingCash = remittedShippingCash.plus(retAmount);
        }

        const retDriver = p.expressReturnCollectedByDriver;
        if (retDriver) {
          const sData = CodService.ensureShipperReportEntry(shipperMap, retDriver);
          if (!countedOrderDrivers.has(retDriver.id)) {
            sData.ordersCount++;
            countedOrderDrivers.add(retDriver.id);
          }
          if (p.expressReturnCollectionStatus === CodCollectionStatus.COLLECTED) {
            if (isPendingRetRemit) {
              sData.shippingInRemittanceAmount =
                sData.shippingInRemittanceAmount.plus(retAmount);
            } else {
              sData.shippingHoldingAmount = sData.shippingHoldingAmount.plus(retAmount);
            }
          } else if (p.expressReturnCollectionStatus === CodCollectionStatus.REMITTED) {
            sData.shippingRemittedAmount = sData.shippingRemittedAmount.plus(retAmount);
          }
        }
      }
    }

    // Tính tổng difference của các phiếu CONFIRMED
    const remitWhere: Prisma.CodRemittanceWhereInput = {
      status: RemittanceStatus.CONFIRMED,
    };
    if (query.facilityId) {
      remitWhere.facilityId = query.facilityId;
    }
    if (query.fromDate || query.toDate) {
      remitWhere.createdAt = {};
      if (query.fromDate) remitWhere.createdAt.gte = new Date(query.fromDate);
      if (query.toDate) remitWhere.createdAt.lte = new Date(query.toDate);
    }

    const confirmedRemittances = await prisma.codRemittance.findMany({
      where: remitWhere,
      select: { difference: true, shipperId: true },
    });

    let totalRemittanceDifference = new Prisma.Decimal(0);
    for (const r of confirmedRemittances) {
      if (r.difference) {
        totalRemittanceDifference = totalRemittanceDifference.plus(r.difference);
        if (r.shipperId && shipperMap[r.shipperId]) {
          shipperMap[r.shipperId].difference = (
            shipperMap[r.shipperId].difference || new Prisma.Decimal(0)
          ).plus(r.difference);
        }
      }
    }

    const totalRemitted = remittedCash.plus(paidOnline);

    return {
      overview: {
        totalOrdersWithCod,
        autoFallbackCount,
        codSettleableCount,
        totalPendingCollection,
        totalHolding,
        totalInRemittance,
        totalRemitted,
        remittedCash,
        paidOnline,
        totalNetCollected: totalHolding.plus(totalInRemittance).plus(totalRemitted),
        shippingSummary: {
          totalHolding: totalShippingHolding,
          totalInRemittance: totalShippingInRemittance,
          remittedCash: remittedShippingCash,
          autoFallbackCount: shippingAutoFallbackCount,
        },
        totalDifference: {
          orderDifference: totalOrderDifference,
          remittanceDifference: totalRemittanceDifference,
        },
      },
      byShipper: Object.values(shipperMap),
      byFacility: Object.values(facilityMap),
    };
  }
}

export const codService = new CodService();
