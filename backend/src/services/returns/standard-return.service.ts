import crypto from 'crypto';
import { OrderStatus } from '@prisma/client';
import { prisma } from '../../config/prisma';
import { redis } from '../../config/redis';
import { BadRequestException, ForbiddenException, NotFoundException } from '../../middlewares/error.middleware';
import { getStaffFacilityScope } from '../../utils/facility-scope.util';
import {
  calculateStandardReturnFee,
  canTransitionStandardReturnToReturned,
} from './standard-return.util';

export class StandardReturnService {
  /**
   * Builds audit log note for finalizing a standard order return (no forward fee refund, +70% return fee).
   */
  public buildReturnedAuditReason(params: {
    originFacilityName?: string | null;
    finalShippingFee: number;
    customReason?: string | null;
  }): { returnShippingFee: number; reason: string } {
    const returnShippingFee = calculateStandardReturnFee(params.finalShippingFee);
    const feeLabel = returnShippingFee.toLocaleString('vi-VN');
    const hubLabel = params.originFacilityName ? ` tại ${params.originFacilityName}` : '';
    const base =
      `Đã hoàn trả hàng cho người gửi${hubLabel}. Không hoàn cước chiều đi; ` +
      `phí hoàn chiều về (70% cước gốc) cần thu người gửi: ${feeLabel} đ.`;
    const reason = params.customReason?.trim()
      ? `${base} Ghi chú: ${params.customReason.trim()}`
      : base;
    return { returnShippingFee, reason };
  }

  /**
   * Standalone helper for finalizing a standard RETURNING order to RETURNED at origin hub.
   * Keeps EXPRESS and forward delivery flows completely untouched.
   */
  public async confirmStandardReturnToSender(params: {
    orderId: string;
    userId: string;
    userRoles: string[];
    reason?: string;
  }) {
    const { orderId, userId, userRoles, reason } = params;
    const isAdmin = userRoles.includes('ADMIN');
    const isStaff = userRoles.includes('STAFF');

    if (!isAdmin && !isStaff) {
      throw new ForbiddenException(
        'Chỉ nhân viên bưu cục gốc hoặc Quản trị viên mới có quyền xác nhận hoàn trả đơn thường.'
      );
    }

    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: {
        service: true,
        package: true,
        payment: true,
        originFacility: { select: { id: true, facilityName: true } },
      },
    });

    if (!order) {
      throw new NotFoundException('Không tìm thấy đơn hàng');
    }

    const allowedFacilityIds = isStaff && !isAdmin
      ? (await getStaffFacilityScope(userId)).allowedFacilityIds
      : [];

    const check = canTransitionStandardReturnToReturned({
      orderStatus: order.status,
      serviceCode: order.service?.serviceCode,
      deliveryFailedCount: order.deliveryFailedCount,
      originFacilityId: order.originFacilityId,
      currentFacilityId: order.package?.currentFacilityId ?? null,
      isAdmin,
      allowedFacilityIds,
    });

    if (!check.allowed) {
      throw new BadRequestException(check.reason || 'Không đủ điều kiện chốt hoàn trả đơn hàng.');
    }

    const finalShippingFee = Number(
      order.payment?.finalShippingFee ?? order.estimatedShippingFee ?? 0
    );
    const { returnShippingFee, reason: auditReason } = this.buildReturnedAuditReason({
      originFacilityName: order.originFacility?.facilityName,
      finalShippingFee,
      customReason: reason,
    });

    const updatedOrder = await prisma.$transaction(async (tx) => {
      const updated = await tx.order.update({
        where: { id: order.id },
        data: {
          status: OrderStatus.RETURNED,
          updatedBy: userId,
        },
      });

      await tx.orderStatusHistory.create({
        data: {
          orderId: order.id,
          status: OrderStatus.RETURNED,
          changedByUserId: userId,
          reason: auditReason,
        },
      });

      return updated;
    });

    return {
      order: updatedOrder,
      returnShippingFee,
      forwardShippingRefunded: false,
    };
  }

  private maskEmail(email: string): string {
    const [local, domain] = email.split('@');
    if (!local || !domain) return email;
    const prefix = local.slice(0, Math.min(2, local.length));
    return `${prefix}***@${domain}`;
  }

  /**
   * Generates a 6-digit return pickup OTP, stores it in Redis (10 min TTL),
   * and sends it to the sender's account email via RabbitMQ mail_queue.
   */
  public async sendReturnPickupOtp(params: {
    orderId: string;
    userId: string;
    userRoles: string[];
  }) {
    const { orderId, userId, userRoles } = params;
    const isAdmin = userRoles.includes('ADMIN');
    const isStaff = userRoles.includes('STAFF');

    if (!isAdmin && !isStaff) {
      throw new ForbiddenException('Chỉ nhân viên bưu cục gốc hoặc Quản trị viên mới có quyền gửi OTP nhận hoàn.');
    }

    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: {
        service: true,
        package: true,
        payment: true,
        originFacility: { select: { id: true, facilityName: true } },
        customer: {
          select: {
            email: true,
            fullName: true,
          },
        },
      },
    });

    if (!order) {
      throw new NotFoundException('Không tìm thấy đơn hàng');
    }

    const allowedFacilityIds = isStaff && !isAdmin
      ? (await getStaffFacilityScope(userId)).allowedFacilityIds
      : [];

    const check = canTransitionStandardReturnToReturned({
      orderStatus: order.status,
      serviceCode: order.service?.serviceCode,
      deliveryFailedCount: order.deliveryFailedCount,
      originFacilityId: order.originFacilityId,
      currentFacilityId: order.package?.currentFacilityId ?? null,
      isAdmin,
      allowedFacilityIds,
    });

    if (!check.allowed) {
      throw new BadRequestException(check.reason || 'Đơn hàng chưa đủ điều kiện gửi OTP hoàn trả.');
    }

    const recipientEmail = order.customer?.email?.trim();
    if (!recipientEmail) {
      throw new BadRequestException(
        'Tài khoản người gửi chưa có email để nhận mã OTP hoàn hàng.'
      );
    }

    const otp = String(crypto.randomInt(100000, 1000000));
    const redisKey = `return_otp:${order.id}`;
    await redis.setEx(redisKey, 600, JSON.stringify({ otp, attempts: 0 }));

    const finalShippingFee = Number(
      order.payment?.finalShippingFee ?? order.estimatedShippingFee ?? 0
    );
    const returnFee = calculateStandardReturnFee(finalShippingFee);

    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { rabbitMQService } = require('../rabbitmq.service');
    await rabbitMQService.publishToQueue('mail_queue', {
      type: 'RETURN_PICKUP_OTP',
      email: recipientEmail,
      fullName: order.customer?.fullName || recipientEmail,
      orderCode: order.orderCode,
      facilityName: order.originFacility?.facilityName || 'Bưu cục gốc',
      returnFee,
      otp,
    });

    return {
      maskedEmail: this.maskEmail(recipientEmail),
      expiresInSeconds: 600,
    };
  }

  /**
   * Verifies the 6-digit OTP stored in Redis for post-office counter return pickup.
   */
  public async verifyReturnPickupOtp(orderId: string, otpCode?: string): Promise<void> {
    const cleanedOtp = String(otpCode ?? '').trim();
    if (!cleanedOtp) {
      throw new BadRequestException(
        'Vui lòng gửi và nhập mã OTP xác nhận từ email của người gửi trước khi chốt hoàn trả.'
      );
    }

    const redisKey = `return_otp:${orderId}`;
    const raw = await redis.get(redisKey);
    if (!raw) {
      throw new BadRequestException(
        'Mã OTP nhận hàng hoàn đã hết hạn hoặc chưa được gửi. Vui lòng bấm gửi lại mã OTP.'
      );
    }

    let parsed: { otp: string; attempts?: number };
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = { otp: raw, attempts: 0 };
    }

    if (parsed.otp !== cleanedOtp) {
      const nextAttempts = (parsed.attempts ?? 0) + 1;
      if (nextAttempts >= 5) {
        await redis.del(redisKey);
        throw new BadRequestException(
          'Bạn đã nhập sai OTP quá 5 lần. Vui lòng bấm gửi lại mã OTP mới.'
        );
      }
      await redis.setEx(redisKey, 600, JSON.stringify({ otp: parsed.otp, attempts: nextAttempts }));
      throw new BadRequestException(
        `Mã OTP không chính xác (còn ${5 - nextAttempts} lần thử). Vui lòng kiểm tra lại email của người gửi.`
      );
    }

    await redis.del(redisKey);
  }
}

export const standardReturnService = new StandardReturnService();
