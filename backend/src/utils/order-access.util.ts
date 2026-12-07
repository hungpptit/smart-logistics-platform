import { Prisma, PrismaClient, RouteStatus, RouteStopStatus, RouteStopType } from '@prisma/client';
import { ConflictException } from '../middlewares/error.middleware';

type DbClient = PrismaClient | Prisma.TransactionClient;

/**
 * Kiểm tra tài xế (Staff.id) có đang được phân công cho đơn hàng qua Route (chưa bị CANCELLED)
 * và không ở điểm dừng đã dừng sự cố (SKIPPED) -> DriverVehicleAssignment hay không.
 * Nếu truyền `stopType` (PICKUP/DELIVERY) sẽ lọc đúng chặng đó.
 */
export async function isDriverAssignedToOrder(
  db: DbClient,
  orderId: string,
  staffId: string,
  stopType?: RouteStopType
): Promise<boolean> {
  const where: Prisma.RouteStopWhereInput = {
    status: { not: RouteStopStatus.SKIPPED },
    route: {
      status: { not: RouteStatus.CANCELLED },
      driverVehicleAssignment: {
        driverId: staffId,
      },
    },
    OR: [
      { orderId },
      {
        shipment: {
          shipmentPackages: {
            some: {
              package: {
                orderId,
              },
            },
          },
        },
      },
    ],
  };

  if (stopType) {
    where.stopType = stopType;
  }

  const stop = await db.routeStop.findFirst({
    where,
    select: { id: true },
  });

  return Boolean(stop);
}

/**
 * Lấy Staff.id của tài xế đang được gán trên chặng PICKUP/DELIVERY hiệu lực của đơn hàng (nếu có).
 */
export async function getActiveAssignedDriverId(
  db: DbClient,
  orderId: string,
  stopType: RouteStopType
): Promise<string | null> {
  const stop = await db.routeStop.findFirst({
    where: {
      stopType,
      route: {
        status: { not: RouteStatus.CANCELLED },
        driverVehicleAssignment: {
          isNot: null,
        },
      },
      OR: [
        { orderId },
        {
          shipment: {
            shipmentPackages: {
              some: {
                package: {
                  orderId,
                },
              },
            },
          },
        },
      ],
    },
    orderBy: { route: { updatedAt: 'desc' } },
    select: {
      route: {
        select: {
          driverVehicleAssignment: {
            select: { driverId: true },
          },
        },
      },
    },
  });

  return stop?.route?.driverVehicleAssignment?.driverId ?? null;
}

/**
 * Quy tắc bất biến người thu tiền: `codCollectedByDriverId` / `shippingCollectedByDriverId`
 * chỉ được ghi MỘT LẦN tại thời điểm thu; từ chối ghi đè nếu đã thuộc tài xế khác.
 */
export function assertImmutableCollectorDriverId(
  existingCollectorId: string | null | undefined,
  attemptingDriverId: string | null | undefined,
  componentLabel: string
): void {
  if (!existingCollectorId) return;
  if (attemptingDriverId && existingCollectorId === attemptingDriverId) return;

  throw new ConflictException(
    `Khoản ${componentLabel} đã được ghi nhận thu bởi tài xế khác, không được phép ghi đè hoặc chuyển ví.`
  );
}

/**
 * Kiểm tra đơn hàng có thuộc phạm vi bưu cục (facilityId) của nhân viên STAFF hay không.
 */
export async function isOrderInStaffFacility(
  db: DbClient,
  order: {
    id: string;
    createdBy?: string | null;
    originFacilityId?: string | null;
    destinationFacilityId?: string | null;
    package?: { currentFacilityId?: string | null } | null;
  },
  userId: string,
  facilityId: string
): Promise<boolean> {
  if (
    order.createdBy === userId ||
    order.originFacilityId === facilityId ||
    order.destinationFacilityId === facilityId ||
    order.package?.currentFacilityId === facilityId
  ) {
    return true;
  }

  const hasScan = await db.warehouseScan.findFirst({
    where: {
      facilityId,
      package: { orderId: order.id },
    },
    select: { id: true },
  });
  if (hasScan) return true;

  const hasRouteStop = await db.routeStop.findFirst({
    where: {
      facilityId,
      OR: [
        { orderId: order.id },
        {
          shipment: {
            shipmentPackages: {
              some: {
                package: { orderId: order.id },
              },
            },
          },
        },
      ],
    },
    select: { id: true },
  });

  return Boolean(hasRouteStop);
}
