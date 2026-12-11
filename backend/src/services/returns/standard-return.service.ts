import { OrderStatus } from '@prisma/client';
import { prisma } from '../../config/prisma';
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
}

export const standardReturnService = new StandardReturnService();
