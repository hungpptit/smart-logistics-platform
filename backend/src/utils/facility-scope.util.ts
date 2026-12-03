import { Prisma, PrismaClient } from '@prisma/client';
import { prisma } from '../config/prisma';
import { UserPayload } from '../middlewares/auth.middleware';
import { ForbiddenException, UnauthorizedException } from '../middlewares/error.middleware';

export type ScopeDbClient = PrismaClient | Prisma.TransactionClient;

/**
 * Xác định phạm vi kho bãi/bưu cục (ABAC) dùng chung cho các API báo cáo & quản trị:
 * - ADMIN: được phép truyền bất kỳ facilityId nào hoặc 'ALL' (xem toàn hệ thống).
 * - STAFF: bắt buộc giới hạn vào đúng bưu cục được phân công (assignedFacilityId hoặc managerUserId);
 *          nếu nhân viên chưa được gán kho sẽ từ chối 403 (không cho rơi xuống xem toàn hệ thống).
 * - Các role khác (CUSTOMER, SHIPPER...): từ chối 403.
 */
export async function resolveScopedFacilityId(
  user: UserPayload | undefined,
  requestedFacilityId?: string | null,
  db: ScopeDbClient = prisma
): Promise<string | undefined> {
  if (!user) {
    throw new UnauthorizedException('Yêu cầu xác thực tài khoản người dùng');
  }

  if (user.roles.includes('ADMIN')) {
    const trimmed = requestedFacilityId?.trim();
    return trimmed && trimmed !== 'ALL' ? trimmed : undefined;
  }

  if (user.roles.includes('STAFF')) {
    const staffProfile = await db.staff.findUnique({
      where: { userId: user.id },
      select: { assignedFacilityId: true },
    });

    if (staffProfile?.assignedFacilityId) {
      return staffProfile.assignedFacilityId;
    }

    const managedFacility = await db.facility.findFirst({
      where: { managerUserId: user.id },
      select: { id: true },
    });

    if (managedFacility?.id) {
      return managedFacility.id;
    }

    throw new ForbiddenException(
      'Tài khoản nhân viên chưa được phân công bưu cục/kho quản lý để xem dữ liệu này'
    );
  }

  throw new ForbiddenException('Bạn không có quyền truy cập dữ liệu quản trị này');
}
