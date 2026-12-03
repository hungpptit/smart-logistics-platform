import { Prisma, PrismaClient } from '@prisma/client';
import { prisma } from '../config/prisma';
import { UserPayload } from '../middlewares/auth.middleware';
import { ForbiddenException, UnauthorizedException } from '../middlewares/error.middleware';

export type ScopeDbClient = PrismaClient | Prisma.TransactionClient;

export interface StaffFacilityScope {
  assignedFacilityId: string | null;
  allowedFacilityIds: string[];
}

/**
 * Lấy danh sách ID các bưu cục/kho mà nhân viên STAFF được phép truy cập:
 * gồm kho được gán chính thức (`Staff.assignedFacilityId`) và các kho làm quản lý (`Facility.managerUserId`).
 */
export async function getStaffFacilityScope(
  userId: string,
  db: ScopeDbClient = prisma
): Promise<StaffFacilityScope> {
  const [staffProfile, managedFacilities] = await Promise.all([
    db.staff.findUnique({
      where: { userId },
      select: { assignedFacilityId: true },
    }),
    db.facility.findMany({
      where: { managerUserId: userId },
      select: { id: true },
    }),
  ]);

  const assignedFacilityId = staffProfile?.assignedFacilityId ?? null;
  const allowedSet = new Set<string>();
  if (assignedFacilityId) {
    allowedSet.add(assignedFacilityId);
  }
  for (const fac of managedFacilities) {
    if (fac?.id) {
      allowedSet.add(fac.id);
    }
  }

  return {
    assignedFacilityId,
    allowedFacilityIds: Array.from(allowedSet),
  };
}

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
    const scope = await getStaffFacilityScope(user.id, db);
    const trimmed = requestedFacilityId?.trim();
    if (trimmed && trimmed !== 'ALL' && scope.allowedFacilityIds.includes(trimmed)) {
      return trimmed;
    }

    if (scope.assignedFacilityId) {
      return scope.assignedFacilityId;
    }

    if (scope.allowedFacilityIds.length > 0) {
      return scope.allowedFacilityIds[0];
    }

    throw new ForbiddenException(
      'Tài khoản nhân viên chưa được phân công bưu cục/kho quản lý để xem dữ liệu này'
    );
  }

  throw new ForbiddenException('Bạn không có quyền truy cập dữ liệu quản trị này');
}
