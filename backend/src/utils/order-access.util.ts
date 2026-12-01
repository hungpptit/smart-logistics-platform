import { Prisma, PrismaClient } from '@prisma/client';

type DbClient = PrismaClient | Prisma.TransactionClient;

/**
 * Kiểm tra tài xế (Staff.id) có được phân công giao đơn hàng qua Route -> DriverVehicleAssignment hay không
 * (hỗ trợ cả RouteStop gắn trực tiếp orderId lẫn gắn qua Shipment -> ShipmentPackage -> Package).
 */
export async function isDriverAssignedToOrder(
  db: DbClient,
  orderId: string,
  staffId: string
): Promise<boolean> {
  const stop = await db.routeStop.findFirst({
    where: {
      route: {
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
    },
    select: { id: true },
  });

  return Boolean(stop);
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
