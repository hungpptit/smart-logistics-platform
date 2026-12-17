import {
  BankAccountVerificationStatus,
  CodCollectionStatus,
  CodShopSettlementStatus,
  OrderStatus,
  Prisma,
  ShopSettlementStatus,
} from '@prisma/client';
import { prisma } from '../../config/prisma';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '../../middlewares/error.middleware';
import { UserPayload } from '../../middlewares/auth.middleware';
import { isCodSettleable, SettlementDbClient } from '../../utils/cod-settlement.util';
import {
  computeOrderShopSettlementAmounts,
  isBankHolderMatchingCustomer,
  summarizeShopSettlementBatch,
} from '../../utils/shop-settlement.util';
import {
  CancelSettlementDto,
  ConfirmSettlementPaidDto,
  CreateShopSettlementDto,
  GetSettlementsQueryDto,
  ReadyToSettleQueryDto,
  UpsertBankAccountDto,
  VerifyBankAccountDto,
} from '../../dtos/settlement.dto';

export class ShopSettlementService {
  /**
   * Sinh mã đợt đối soát trả Shop: DS-YYYYMMDD-xxx (theo giờ VN).
   */
  private static async generateSettlementCode(tx: SettlementDbClient): Promise<string> {
    const now = new Date();
    const vnTime = new Date(now.getTime() + 7 * 60 * 60 * 1000);
    const yyyy = vnTime.getUTCFullYear();
    const mm = String(vnTime.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(vnTime.getUTCDate()).padStart(2, '0');
    const datePrefix = `DS-${yyyy}${mm}${dd}`;

    const last = await tx.shopSettlement.findFirst({
      where: { code: { startsWith: `${datePrefix}-` } },
      orderBy: { code: 'desc' },
      select: { code: true },
    });

    let seq = 1;
    if (last?.code) {
      const parsed = parseInt(last.code.split('-').pop() || '0', 10);
      if (!isNaN(parsed)) seq = parsed + 1;
    }

    return `${datePrefix}-${String(seq).padStart(3, '0')}`;
  }

  private async resolveHoldingDays(overrideDays?: number): Promise<number> {
    if (overrideDays !== undefined && overrideDays !== null && !Number.isNaN(Number(overrideDays))) {
      return Math.max(0, Math.floor(Number(overrideDays)));
    }
    const setting = await prisma.systemSetting.findUnique({
      where: { settingKey: 'COD_SETTLEMENT_HOLDING_DAYS' },
      select: { settingValue: true, isActive: true },
    });
    const parsed =
      setting?.isActive && setting?.settingValue ? parseInt(setting.settingValue, 10) : 0;
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  }

  private async requireCustomerByUserId(userId: string) {
    const customer = await prisma.customer.findUnique({
      where: { userId },
    });
    if (!customer) {
      throw new ForbiddenException('Tài khoản của bạn không có hồ sơ Shop / Khách hàng');
    }
    return customer;
  }

  private async getCarryForwardBalanceForCustomer(
    customerId: string,
    db: SettlementDbClient = prisma
  ): Promise<Prisma.Decimal> {
    const latestPaid = await db.shopSettlement.findFirst({
      where: {
        customerId,
        status: ShopSettlementStatus.PAID,
      },
      orderBy: [{ paidAt: 'desc' }, { createdAt: 'desc' }],
      select: { carryForwardOutAmount: true },
    });
    return new Prisma.Decimal(latestPaid?.carryForwardOutAmount ?? 0);
  }

  // =========================================================================
  // 1. QUẢN LÝ TÀI KHOẢN NGÂN HÀNG CỦA SHOP (CustomerBankAccount)
  // =========================================================================

  public async getMyBankAccounts(userId: string) {
    const customer = await this.requireCustomerByUserId(userId);
    const accounts = await prisma.customerBankAccount.findMany({
      where: { customerId: customer.id },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
    });
    return { customer, accounts };
  }

  public async upsertMyBankAccount(userId: string, dto: UpsertBankAccountDto) {
    const customer = await this.requireCustomerByUserId(userId);
    const bankCode = dto.bankCode.trim().toUpperCase();
    const bankName = dto.bankName.trim();
    const accountNumber = dto.accountNumber.replace(/\s+/g, '').trim();
    const accountHolder = dto.accountHolder.trim();
    const branchName = dto.branchName?.trim() || null;

    if (!bankCode || !bankName || !accountNumber || !accountHolder) {
      throw new BadRequestException('Vui lòng nhập đầy đủ thông tin tài khoản ngân hàng');
    }

    const nameMatches = isBankHolderMatchingCustomer(accountHolder, customer);
    const verificationStatus = nameMatches
      ? BankAccountVerificationStatus.VERIFIED
      : BankAccountVerificationStatus.PENDING_REVIEW;

    return await prisma.$transaction(async (tx) => {
      const existingCount = await tx.customerBankAccount.count({
        where: { customerId: customer.id },
      });
      const shouldSetDefault = Boolean(dto.isDefault) || existingCount === 0;

      if (dto.id) {
        const existing = await tx.customerBankAccount.findUnique({ where: { id: dto.id } });
        if (!existing || existing.customerId !== customer.id) {
          throw new NotFoundException('Không tìm thấy tài khoản ngân hàng của bạn');
        }
        const pendingUsing = await tx.shopSettlement.count({
          where: {
            bankAccountId: existing.id,
            status: ShopSettlementStatus.PENDING,
          },
        });
        if (pendingUsing > 0) {
          throw new BadRequestException(
            'Tài khoản này đang gắn với đợt đối soát chờ chuyển khoản, không thể chỉnh sửa lúc này'
          );
        }

        if (shouldSetDefault) {
          await tx.customerBankAccount.updateMany({
            where: { customerId: customer.id, id: { not: existing.id } },
            data: { isDefault: false },
          });
        }

        return await tx.customerBankAccount.update({
          where: { id: existing.id },
          data: {
            bankCode,
            bankName,
            accountNumber,
            accountHolder,
            branchName,
            isDefault: shouldSetDefault,
            nameMatchesCustomer: nameMatches,
            verificationStatus,
            verifiedByUserId: nameMatches ? userId : null,
            verifiedAt: nameMatches ? new Date() : null,
            rejectReason: null,
          },
        });
      }

      if (shouldSetDefault) {
        await tx.customerBankAccount.updateMany({
          where: { customerId: customer.id },
          data: { isDefault: false },
        });
      }

      const duplicate = await tx.customerBankAccount.findUnique({
        where: {
          uq_customer_bank_account: {
            customerId: customer.id,
            bankCode,
            accountNumber,
          },
        },
      });
      if (duplicate) {
        throw new ConflictException('Tài khoản ngân hàng này đã tồn tại trong hồ sơ của bạn');
      }

      return await tx.customerBankAccount.create({
        data: {
          customerId: customer.id,
          bankCode,
          bankName,
          accountNumber,
          accountHolder,
          branchName,
          isDefault: shouldSetDefault,
          nameMatchesCustomer: nameMatches,
          verificationStatus,
          verifiedByUserId: nameMatches ? userId : null,
          verifiedAt: nameMatches ? new Date() : null,
        },
      });
    });
  }

  public async deleteMyBankAccount(userId: string, accountId: string) {
    const customer = await this.requireCustomerByUserId(userId);
    const existing = await prisma.customerBankAccount.findUnique({ where: { id: accountId } });
    if (!existing || existing.customerId !== customer.id) {
      throw new NotFoundException('Không tìm thấy tài khoản ngân hàng của bạn');
    }

    const pendingCount = await prisma.shopSettlement.count({
      where: {
        bankAccountId: accountId,
        status: ShopSettlementStatus.PENDING,
      },
    });
    if (pendingCount > 0) {
      throw new BadRequestException(
        'Không thể xóa tài khoản đang được dùng cho đợt đối soát chờ chuyển khoản'
      );
    }

    await prisma.customerBankAccount.delete({ where: { id: accountId } });
    if (existing.isDefault) {
      const next = await prisma.customerBankAccount.findFirst({
        where: { customerId: customer.id },
        orderBy: { createdAt: 'desc' },
      });
      if (next) {
        await prisma.customerBankAccount.update({
          where: { id: next.id },
          data: { isDefault: true },
        });
      }
    }
    return { deletedId: accountId };
  }

  public async listBankAccountsForAdmin(status?: string) {
    const where: Prisma.CustomerBankAccountWhereInput = {};
    if (status && status !== 'ALL' && status in BankAccountVerificationStatus) {
      where.verificationStatus = status as BankAccountVerificationStatus;
    }

    return await prisma.customerBankAccount.findMany({
      where,
      include: {
        customer: {
          select: {
            id: true,
            customerCode: true,
            fullName: true,
            companyName: true,
            customerType: true,
            phone: true,
          },
        },
      },
      orderBy: [{ verificationStatus: 'asc' }, { createdAt: 'desc' }],
    });
  }

  public async verifyBankAccount(
    adminUserId: string,
    accountId: string,
    dto: VerifyBankAccountDto
  ) {
    if (
      dto.status !== BankAccountVerificationStatus.VERIFIED &&
      dto.status !== BankAccountVerificationStatus.REJECTED
    ) {
      throw new BadRequestException('Chỉ được duyệt (VERIFIED) hoặc từ chối (REJECTED)');
    }
    if (dto.status === BankAccountVerificationStatus.REJECTED && !dto.rejectReason?.trim()) {
      throw new BadRequestException('Bắt buộc nhập lý do khi từ chối tài khoản ngân hàng');
    }

    const account = await prisma.customerBankAccount.findUnique({ where: { id: accountId } });
    if (!account) {
      throw new NotFoundException('Không tìm thấy tài khoản ngân hàng');
    }

    return await prisma.customerBankAccount.update({
      where: { id: accountId },
      data: {
        verificationStatus: dto.status,
        verifiedByUserId: adminUserId,
        verifiedAt: new Date(),
        rejectReason:
          dto.status === BankAccountVerificationStatus.REJECTED ? dto.rejectReason?.trim() : null,
      },
    });
  }

  // =========================================================================
  // 2. TRA CỨU ĐƠN ĐỦ ĐIỀU KIỆN ĐỐI SOÁT TRẢ SHOP (READY_TO_SETTLE)
  // =========================================================================

  private async fetchEligibleOrderPayments(params: {
    customerId?: string;
    orderPaymentIds?: string[];
    holdingDays: number;
    db?: SettlementDbClient;
  }) {
    const db = params.db || prisma;
    const cutoffDate = new Date(Date.now() - params.holdingDays * 24 * 60 * 60 * 1000);

    const rows = await db.orderPayment.findMany({
      where: {
        ...(params.orderPaymentIds ? { id: { in: params.orderPaymentIds } } : {}),
        shopSettlementStatus: CodShopSettlementStatus.UNSETTLED,
        shopSettlementId: null,
        codCollectionStatus: CodCollectionStatus.REMITTED,
        finalCodAmount: { gt: 0 },
        order: {
          status: OrderStatus.DELIVERED,
          ...(params.customerId ? { customerId: params.customerId } : {}),
        },
      },
      include: {
        remittance: { select: { status: true } },
        transactions: {
          include: {
            refunds: { select: { refundStatus: true } },
          },
        },
        order: {
          select: {
            id: true,
            orderCode: true,
            status: true,
            customerId: true,
            receiverName: true,
            updatedAt: true,
            customer: {
              select: {
                id: true,
                customerCode: true,
                fullName: true,
                companyName: true,
                customerType: true,
                phone: true,
                bankAccounts: {
                  orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
                },
              },
            },
            statusHistory: {
              where: { status: OrderStatus.DELIVERED },
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: { createdAt: true },
            },
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    return rows
      .filter((op) => {
        if (!isCodSettleable(op)) return false;
        const deliveredAt = op.order.statusHistory[0]?.createdAt ?? op.order.updatedAt;
        return deliveredAt <= cutoffDate;
      })
      .map((op) => {
        const deliveredAt = op.order.statusHistory[0]?.createdAt ?? op.order.updatedAt;
        const amounts = computeOrderShopSettlementAmounts(op);
        return {
          payment: op,
          deliveredAt,
          ...amounts,
        };
      });
  }

  public async getReadyToSettleByShops(query: ReadyToSettleQueryDto) {
    const holdingDays = await this.resolveHoldingDays(query.holdingDays);
    const eligible = await this.fetchEligibleOrderPayments({
      customerId: query.customerId,
      holdingDays,
    });

    const customerIds = Array.from(new Set(eligible.map((e) => e.payment.order.customerId)));
    const [pendingSettlements, latestPaidSettlements] = await Promise.all([
      customerIds.length > 0
        ? prisma.shopSettlement.findMany({
            where: {
              customerId: { in: customerIds },
              status: ShopSettlementStatus.PENDING,
            },
            select: { id: true, code: true, customerId: true },
          })
        : Promise.resolve([]),
      customerIds.length > 0
        ? prisma.shopSettlement.findMany({
            where: {
              customerId: { in: customerIds },
              status: ShopSettlementStatus.PAID,
            },
            orderBy: [{ paidAt: 'desc' }, { createdAt: 'desc' }],
            select: { customerId: true, carryForwardOutAmount: true },
          })
        : Promise.resolve([]),
    ]);

    const pendingByCustomer = new Map(pendingSettlements.map((s) => [s.customerId, s]));
    const carryForwardByCustomer = new Map<string, Prisma.Decimal>();
    for (const s of latestPaidSettlements) {
      if (!carryForwardByCustomer.has(s.customerId)) {
        carryForwardByCustomer.set(s.customerId, new Prisma.Decimal(s.carryForwardOutAmount ?? 0));
      }
    }

    const grouped = new Map<
      string,
      {
        customer: any;
        verifiedBankAccount: any;
        allBankAccounts: any[];
        pendingSettlement: { id: string; code: string } | null;
        orders: any[];
      }
    >();

    for (const entry of eligible) {
      const cust = entry.payment.order.customer;
      if (!grouped.has(cust.id)) {
        const verifiedAccounts = cust.bankAccounts.filter(
          (b) => b.verificationStatus === BankAccountVerificationStatus.VERIFIED
        );
        const preferredBank =
          verifiedAccounts.find((b) => b.isDefault) || verifiedAccounts[0] || null;
        grouped.set(cust.id, {
          customer: {
            id: cust.id,
            customerCode: cust.customerCode,
            fullName: cust.fullName,
            companyName: cust.companyName,
            customerType: cust.customerType,
            phone: cust.phone,
          },
          verifiedBankAccount: preferredBank,
          allBankAccounts: cust.bankAccounts,
          pendingSettlement: pendingByCustomer.get(cust.id) || null,
          orders: [],
        });
      }

      grouped.get(cust.id)!.orders.push({
        orderPaymentId: entry.payment.id,
        orderId: entry.payment.orderId,
        orderCode: entry.payment.order.orderCode,
        receiverName: entry.payment.order.receiverName,
        feePayer: entry.payment.feePayer,
        shippingPaymentStatus: entry.payment.shippingPaymentStatus,
        shippingCollectionStatus: entry.payment.shippingCollectionStatus,
        deliveredAt: entry.deliveredAt,
        grossCodAmount: entry.grossCodAmount,
        deductedShippingAmount: entry.deductedShippingAmount,
        netAmount: entry.netAmount,
      });
    }

    const shops = Array.from(grouped.values()).map((g) => {
      const carryIn = carryForwardByCustomer.get(g.customer.id) ?? new Prisma.Decimal(0);
      const summary = summarizeShopSettlementBatch(
        g.orders.map((o) => ({
          grossCodAmount: new Prisma.Decimal(o.grossCodAmount),
          deductedShippingAmount: new Prisma.Decimal(o.deductedShippingAmount),
        })),
        carryIn,
        0
      );
      return {
        ...g,
        ordersCount: g.orders.length,
        ...summary,
      };
    });

    return { holdingDays, shops };
  }

  // =========================================================================
  // 3. CHỐT ĐỢT, XÁC NHẬN CHUYỂN KHOẢN & HỦY ĐỢT ĐỐI SOÁT SHOP
  // =========================================================================

  public async createSettlement(adminUserId: string, dto: CreateShopSettlementDto) {
    const holdingDays = await this.resolveHoldingDays(dto.holdingDays);
    const requestedPaymentIds = dto.orderPaymentIds?.length
      ? Array.from(new Set(dto.orderPaymentIds))
      : undefined;

    return await prisma.$transaction(async (tx) => {
      // Khóa theo customerId để chống tạo 2 đợt song song cho cùng 1 Shop
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'shop-settle:' + dto.customerId}))`;

      const customer = await tx.customer.findUnique({
        where: { id: dto.customerId },
        include: {
          bankAccounts: {
            orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
          },
        },
      });
      if (!customer) {
        throw new NotFoundException('Không tìm thấy Shop / Khách hàng');
      }

      const existingPending = await tx.shopSettlement.findFirst({
        where: {
          customerId: dto.customerId,
          status: ShopSettlementStatus.PENDING,
        },
        select: { id: true, code: true },
      });
      if (existingPending) {
        throw new ConflictException(
          `Shop đang có đợt đối soát ${existingPending.code} chờ chuyển khoản. Vui lòng hoàn tất hoặc hủy đợt cũ trước khi tạo đợt mới.`
        );
      }

      // Kiểm tra tài khoản ngân hàng thuộc đúng Shop & đã xác minh
      const bankAccount = dto.bankAccountId
        ? customer.bankAccounts.find((b) => b.id === dto.bankAccountId)
        : customer.bankAccounts.find(
            (b) => b.isDefault && b.verificationStatus === BankAccountVerificationStatus.VERIFIED
          ) ||
          customer.bankAccounts.find(
            (b) => b.verificationStatus === BankAccountVerificationStatus.VERIFIED
          );

      if (!bankAccount) {
        throw new BadRequestException(
          dto.bankAccountId
            ? 'Tài khoản ngân hàng được chọn không thuộc về Shop này'
            : 'Shop chưa có tài khoản ngân hàng đã được xác minh để đối soát'
        );
      }
      if (bankAccount.verificationStatus !== BankAccountVerificationStatus.VERIFIED) {
        throw new BadRequestException(
          'Tài khoản ngân hàng của Shop chưa được xác minh (VERIFIED), không thể chốt đợt trả tiền'
        );
      }

      // Nếu Admin truyền danh sách orderPaymentIds -> xác minh 100% đơn phải thuộc đúng customerId (chống lẫn đơn Shop khác)
      if (requestedPaymentIds && requestedPaymentIds.length > 0) {
        const rawPayments = await tx.orderPayment.findMany({
          where: { id: { in: requestedPaymentIds } },
          select: {
            id: true,
            order: { select: { customerId: true, orderCode: true } },
          },
        });
        if (rawPayments.length !== requestedPaymentIds.length) {
          throw new BadRequestException('Một hoặc nhiều đơn hàng không tồn tại trong hệ thống');
        }
        const foreignOrder = rawPayments.find((p) => p.order.customerId !== dto.customerId);
        if (foreignOrder) {
          throw new BadRequestException(
            `Đơn ${foreignOrder.order.orderCode} không thuộc Shop đang đối soát (chặn lẫn đơn chéo Shop)`
          );
        }
      }

      const eligible = await this.fetchEligibleOrderPayments({
        customerId: dto.customerId,
        orderPaymentIds: requestedPaymentIds,
        holdingDays,
        db: tx,
      });

      if (requestedPaymentIds && eligible.length !== requestedPaymentIds.length) {
        throw new BadRequestException(
          `Yêu cầu chốt ${requestedPaymentIds.length} đơn nhưng chỉ có ${eligible.length} đơn hợp lệ (đã giao đủ điều kiện, chưa đối soát, không dính hoàn tiền)`
        );
      }
      if (eligible.length === 0) {
        throw new BadRequestException('Không có đơn hàng COD nào đủ điều kiện đối soát cho Shop này');
      }

      const carryForwardIn = await this.getCarryForwardBalanceForCustomer(dto.customerId, tx);
      const summary = summarizeShopSettlementBatch(
        eligible,
        carryForwardIn,
        dto.adjustmentAmount ?? 0
      );

      const code = await ShopSettlementService.generateSettlementCode(tx);

      const settlement = await tx.shopSettlement.create({
        data: {
          code,
          customerId: dto.customerId,
          bankAccountId: bankAccount.id,
          bankCodeSnapshot: bankAccount.bankCode,
          bankNameSnapshot: bankAccount.bankName,
          accountNumberSnapshot: bankAccount.accountNumber,
          accountHolderSnapshot: bankAccount.accountHolder,
          grossCodAmount: summary.grossCodAmount,
          deductedShippingAmount: summary.deductedShippingAmount,
          carryForwardInAmount: summary.carryForwardInAmount,
          carryForwardOutAmount: summary.carryForwardOutAmount,
          adjustmentAmount: summary.adjustmentAmount,
          netPayoutAmount: summary.netPayoutAmount,
          status: ShopSettlementStatus.PENDING,
          note: dto.note?.trim() || null,
          createdByUserId: adminUserId,
        },
      });

      const claimedIds = eligible.map((e) => e.payment.id);
      const claimed = await tx.orderPayment.updateMany({
        where: {
          id: { in: claimedIds },
          shopSettlementStatus: CodShopSettlementStatus.UNSETTLED,
          shopSettlementId: null,
        },
        data: {
          shopSettlementStatus: CodShopSettlementStatus.IN_SETTLEMENT,
          shopSettlementId: settlement.id,
          version: { increment: 1 },
        },
      });

      if (claimed.count !== claimedIds.length) {
        throw new ConflictException(
          'Xung đột chốt trùng đợt đối soát: Một hoặc nhiều đơn đã được đưa vào đợt khác'
        );
      }

      await tx.shopSettlementItem.createMany({
        data: eligible.map((e) => ({
          settlementId: settlement.id,
          orderPaymentId: e.payment.id,
          grossCodAmount: e.grossCodAmount,
          deductedShippingAmount: e.deductedShippingAmount,
          netAmount: e.netAmount,
          deliveredAt: e.deliveredAt,
          isActive: true,
        })),
      });

      return {
        ...settlement,
        ordersCount: eligible.length,
      };
    });
  }

  public async confirmSettlementPaid(
    adminUserId: string,
    settlementId: string,
    dto: ConfirmSettlementPaidDto
  ) {
    const transferRef = dto.bankTransferRef?.trim();
    if (!transferRef) {
      throw new BadRequestException('Bắt buộc nhập mã giao dịch / UNC chuyển khoản');
    }

    return await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'settlement:' + settlementId}))`;

      const existing = await tx.shopSettlement.findUnique({ where: { id: settlementId } });
      if (!existing) {
        throw new NotFoundException('Không tìm thấy đợt đối soát trả Shop');
      }

      const now = new Date();
      const updated = await tx.shopSettlement.updateMany({
        where: {
          id: settlementId,
          status: ShopSettlementStatus.PENDING,
        },
        data: {
          status: ShopSettlementStatus.PAID,
          bankTransferRef: transferRef,
          paidByUserId: adminUserId,
          paidAt: now,
          note: dto.note?.trim() || existing.note,
        },
      });

      if (updated.count !== 1) {
        throw new ConflictException('Đợt đối soát đã được xử lý trước đó (PAID hoặc CANCELLED)');
      }

      const items = await tx.shopSettlementItem.findMany({
        where: { settlementId, isActive: true },
        select: { orderPaymentId: true, netAmount: true },
      });
      const paymentIds = items.map((it) => it.orderPaymentId);

      if (paymentIds.length > 0) {
        await tx.orderPayment.updateMany({
          where: {
            id: { in: paymentIds },
            shopSettlementId: settlementId,
          },
          data: {
            shopSettlementStatus: CodShopSettlementStatus.SETTLED_TO_SHOP,
            version: { increment: 1 },
          },
        });

        await tx.orderPaymentAudit.createMany({
          data: items.map((it) => ({
            orderPaymentId: it.orderPaymentId,
            field: 'shopSettlement',
            oldValue: 'IN_SETTLEMENT',
            newValue: 'SETTLED_TO_SHOP',
            changedByUserId: adminUserId,
            reason: `Đã chuyển khoản đợt ${existing.code} (Mã GD: ${transferRef}) - Thực trả đơn: ${it.netAmount.toString()}đ`,
          })),
        });
      }

      return await tx.shopSettlement.findUniqueOrThrow({ where: { id: settlementId } });
    });
  }

  public async cancelSettlement(
    adminUserId: string,
    settlementId: string,
    dto: CancelSettlementDto
  ) {
    const cancelReason = dto.reason?.trim();
    if (!cancelReason) {
      throw new BadRequestException('Bắt buộc nhập lý do hủy đợt đối soát');
    }

    return await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'settlement:' + settlementId}))`;

      const existing = await tx.shopSettlement.findUnique({ where: { id: settlementId } });
      if (!existing) {
        throw new NotFoundException('Không tìm thấy đợt đối soát trả Shop');
      }

      const now = new Date();
      const updated = await tx.shopSettlement.updateMany({
        where: {
          id: settlementId,
          status: ShopSettlementStatus.PENDING,
        },
        data: {
          status: ShopSettlementStatus.CANCELLED,
          cancelReason,
          cancelledAt: now,
        },
      });

      if (updated.count !== 1) {
        throw new ConflictException(
          'Chỉ có thể hủy đợt đối soát đang ở trạng thái chờ chuyển khoản (PENDING)'
        );
      }

      await tx.shopSettlementItem.updateMany({
        where: { settlementId, isActive: true },
        data: { isActive: false },
      });

      await tx.orderPayment.updateMany({
        where: { shopSettlementId: settlementId },
        data: {
          shopSettlementStatus: CodShopSettlementStatus.UNSETTLED,
          shopSettlementId: null,
          version: { increment: 1 },
        },
      });

      return await tx.shopSettlement.findUniqueOrThrow({ where: { id: settlementId } });
    });
  }

  public async getSettlements(user: UserPayload, query: GetSettlementsQueryDto) {
    const page = Number(query.page) || 1;
    const limit = Number(query.limit) || 20;
    const skip = (page - 1) * limit;

    const where: Prisma.ShopSettlementWhereInput = {};

    if (user.roles.includes('ADMIN')) {
      if (query.customerId) where.customerId = query.customerId;
    } else if (user.roles.includes('CUSTOMER')) {
      const customer = await this.requireCustomerByUserId(user.id);
      where.customerId = customer.id;
    } else {
      throw new ForbiddenException('Bạn không có quyền truy cập danh sách đối soát trả Shop');
    }

    if (query.status) {
      where.status = query.status;
    }

    const [total, items] = await Promise.all([
      prisma.shopSettlement.count({ where }),
      prisma.shopSettlement.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          customer: {
            select: {
              id: true,
              customerCode: true,
              fullName: true,
              companyName: true,
              customerType: true,
              phone: true,
            },
          },
          _count: {
            select: { items: true },
          },
        },
      }),
    ]);

    return {
      settlements: items.map((s) => ({
        ...s,
        ordersCount: s._count.items,
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  public async getSettlementById(user: UserPayload, settlementId: string) {
    const settlement = await prisma.shopSettlement.findUnique({
      where: { id: settlementId },
      include: {
        customer: {
          select: {
            id: true,
            customerCode: true,
            fullName: true,
            companyName: true,
            customerType: true,
            phone: true,
          },
        },
        items: {
          include: {
            orderPayment: {
              select: {
                id: true,
                feePayer: true,
                shippingPaymentStatus: true,
                shippingCollectionStatus: true,
                order: {
                  select: {
                    id: true,
                    orderCode: true,
                    receiverName: true,
                  },
                },
              },
            },
          },
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    if (!settlement) {
      throw new NotFoundException('Không tìm thấy đợt đối soát trả Shop');
    }

    if (!user.roles.includes('ADMIN')) {
      if (user.roles.includes('CUSTOMER')) {
        const customer = await this.requireCustomerByUserId(user.id);
        if (settlement.customerId !== customer.id) {
          throw new ForbiddenException('Bạn chỉ được phép xem đợt đối soát của chính Shop mình');
        }
      } else {
        throw new ForbiddenException('Bạn không có quyền xem chi tiết đợt đối soát này');
      }
    }

    return settlement;
  }

  public async getCustomerSettlementOverview(userId: string) {
    const customer = await this.requireCustomerByUserId(userId);
    const holdingDays = await this.resolveHoldingDays();

    const [readyOrders, allSettlements, carryForwardInAmount, bankAccounts] = await Promise.all([
      this.fetchEligibleOrderPayments({ customerId: customer.id, holdingDays }),
      prisma.shopSettlement.findMany({
        where: { customerId: customer.id },
        orderBy: { createdAt: 'desc' },
        include: {
          _count: { select: { items: true } },
        },
      }),
      this.getCarryForwardBalanceForCustomer(customer.id),
      prisma.customerBankAccount.findMany({
        where: { customerId: customer.id },
        orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
      }),
    ]);

    const readySummary = summarizeShopSettlementBatch(readyOrders, carryForwardInAmount, 0);
    const pendingAmount = allSettlements
      .filter((s) => s.status === ShopSettlementStatus.PENDING)
      .reduce((acc, s) => acc.plus(s.netPayoutAmount), new Prisma.Decimal(0));
    const settledAmount = allSettlements
      .filter((s) => s.status === ShopSettlementStatus.PAID)
      .reduce((acc, s) => acc.plus(s.netPayoutAmount), new Prisma.Decimal(0));

    return {
      customer: {
        id: customer.id,
        customerCode: customer.customerCode,
        fullName: customer.fullName,
        companyName: customer.companyName,
        customerType: customer.customerType,
      },
      holdingDays,
      summary: {
        readyOrdersCount: readyOrders.length,
        readyGrossCodAmount: readySummary.grossCodAmount,
        readyDeductedShippingAmount: readySummary.deductedShippingAmount,
        carryForwardInAmount,
        readyNetPayoutAmount: readySummary.netPayoutAmount,
        pendingAmount,
        settledAmount,
      },
      readyOrders: readyOrders.map((o) => ({
        orderPaymentId: o.payment.id,
        orderId: o.payment.orderId,
        orderCode: o.payment.order.orderCode,
        receiverName: o.payment.order.receiverName,
        feePayer: o.payment.feePayer,
        shippingPaymentStatus: o.payment.shippingPaymentStatus,
        shippingCollectionStatus: o.payment.shippingCollectionStatus,
        deliveredAt: o.deliveredAt,
        grossCodAmount: o.grossCodAmount,
        deductedShippingAmount: o.deductedShippingAmount,
        netAmount: o.netAmount,
      })),
      settlements: allSettlements.map((s) => ({
        ...s,
        ordersCount: s._count.items,
      })),
      bankAccounts,
    };
  }
}

export const shopSettlementService = new ShopSettlementService();
