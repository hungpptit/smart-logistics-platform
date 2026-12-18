import { Request, Response, NextFunction } from 'express';
import { RoutingService } from '../services/routing/routing.service';
import { expressDispatchService } from '../services/routing/express_dispatch.service';
import { prisma } from '../config/prisma';
import { shouldReturnEmptyRoutesForDriver, toRouteRequester } from '../utils/route-stop-contact.util';

export class RoutingController {
  private routingService: RoutingService;
  private findDriverStaffByUserId: (userId: string) => Promise<{ id: string } | null>;

  constructor(deps?: {
    routingService?: RoutingService;
    findDriverStaffByUserId?: (userId: string) => Promise<{ id: string } | null>;
  }) {
    this.routingService = deps?.routingService ?? new RoutingService();
    this.findDriverStaffByUserId =
      deps?.findDriverStaffByUserId ??
      ((userId: string) => prisma.staff.findFirst({ where: { userId } }));
  }

  public optimize = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { facilityId, routeType = 'ALL', preview = false, pickupShift } = req.body;
      const creatorId = (req as any).user?.id;
      const normalizedPickupShift =
        pickupShift === 'MORNING' || pickupShift === 'AFTERNOON' ? pickupShift : undefined;

      if (!facilityId) {
        return res.status(400).json({
          success: false,
          message: 'Trường facilityId là bắt buộc',
        });
      }

      // Enforce strict facility permission boundary for STAFF users
      const user = (req as any).user;
      if (user?.roles.includes('STAFF') && !user?.roles.includes('ADMIN')) {
        const staffProfile = await prisma.staff.findUnique({
          where: { userId: user.id },
        });
        if (staffProfile && staffProfile.assignedFacilityId !== facilityId) {
          return res.status(403).json({
            success: false,
            message: 'Bạn chỉ có quyền kích hoạt AI gom cụm tại Bưu cục được phân công quản lý!',
          });
        }
      }

      const isPreview = Boolean(preview);
      const routes = await this.routingService.optimizeRoutesForFacility(
        facilityId,
        creatorId,
        routeType,
        isPreview,
        normalizedPickupShift
      );

      const typeDesc = routeType === 'PICKUP' ? 'Lấy Hàng' : routeType === 'DELIVERY' ? 'Giao Hàng' : 'Cờ Kép Lấy & Giao';
      return res.status(200).json({
        success: true,
        message: isPreview
          ? `Tính toán xem trước lộ trình AI (${typeDesc}) thành công (Chưa lưu vào DB)`
          : `Tối ưu lộ trình AI (${typeDesc}) và lưu vào hệ thống thành công`,
        data: routes,
      });
    } catch (error) {
      next(error);
    }
  };

  public getRoutes = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { status, facilityId, driverId } = req.query;
      const user = (req as any).user;

      let filterFacilityId = facilityId as string;
      let filterDriverId = driverId as string;

      const isAdmin = user?.roles?.includes('ADMIN');
      const isStaff = user?.roles?.includes('STAFF') && !isAdmin;
      const isDriver = user?.roles?.includes('SHIPPER') || user?.roles?.includes('DRIVER') || user?.roles?.includes('LINEHAUL_TRANSFER');

      if (isStaff && user?.id) {
        const staffProfile = await prisma.staff.findUnique({
          where: { userId: user.id },
        });
        if (staffProfile?.assignedFacilityId) {
          filterFacilityId = staffProfile.assignedFacilityId; // Khóa chặt phạm vi kho quản lý của Staff
        }
      } else if (isDriver && !isAdmin && !isStaff) {
        const requester = toRouteRequester(user);
        const driverProfile = user?.id
          ? await this.findDriverStaffByUserId(user.id)
          : null;
        if (shouldReturnEmptyRoutesForDriver(requester, driverProfile)) {
          return res.status(200).json({
            success: true,
            data: [],
          });
        }
        filterDriverId = driverProfile!.id;
      }

      const routes = await this.routingService.getAllRoutes({
        status: status as string,
        facilityId: filterFacilityId,
        driverId: filterDriverId,
      });

      return res.status(200).json({
        success: true,
        data: routes,
      });
    } catch (error) {
      next(error);
    }
  };

  public getRouteById = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const user = (req as any).user;
      const requester = toRouteRequester(user);
      const routeDetail = await this.routingService.getRouteDetail(id, requester);

      return res.status(200).json({
        success: true,
        data: routeDetail,
      });
    } catch (error) {
      next(error);
    }
  };

  public devReset = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { facilityId } = req.body;

      // Enforce strict facility permission boundary for STAFF users
      const user = (req as any).user;
      if (user?.roles.includes('STAFF') && !user?.roles.includes('ADMIN')) {
        const staffProfile = await prisma.staff.findUnique({
          where: { userId: user.id },
        });
        if (staffProfile && staffProfile.assignedFacilityId !== facilityId) {
          return res.status(403).json({
            success: false,
            message: 'Bạn chỉ có quyền hoàn tác dữ liệu AI tại Bưu cục được phân công quản lý!',
          });
        }
      }

      const result = await this.routingService.resetFacilityAi(facilityId);

      return res.status(200).json({
        success: true,
        message: '🔄 Hoàn tác dữ liệu AI về trạng thái ban đầu thành công!',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public startRoute = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const user = (req as any).user;
      const userId = user?.id;
      const roles: string[] = Array.isArray(user?.roles) ? user.roles : [];
      const isAdminOrStaff = roles.includes('ADMIN') || roles.includes('STAFF');

      const result = await this.routingService.confirmRouteStart(id, userId, { isAdminOrStaff });

      return res.status(200).json({
        success: true,
        message: '✅ Đã xác nhận quét mã Sọt và chuyển các đơn hàng sang Đang đi giao (OUT_FOR_DELIVERY)',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public completeRoute = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const userId = (req as any).user?.id;

      const result = await this.routingService.confirmRouteComplete(id, userId);

      return res.status(200).json({
        success: true,
        message: '🎉 Chốt hoàn thành chuyến đi thành công! Tài xế đã sẵn sàng nhận lộ trình mới từ bưu cục.',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public rejectRoute = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { reason } = req.body || {};
      const userId = (req as any).user?.id;

      const result = await this.routingService.rejectRoute(id, userId, reason);

      return res.status(200).json({
        success: true,
        message: result.message,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public incidentStopRoute = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { reason } = req.body || {};
      const user = (req as any).user;

      const result = await this.routingService.reportRouteIncidentStop(
        id,
        user?.id,
        Array.isArray(user?.roles) ? user.roles : [],
        reason
      );

      return res.status(200).json({
        success: true,
        message: result.message,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public expressHandoffScan = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { orderCode, latitude, longitude } = req.body || {};
      const user = (req as any).user;

      const result = await this.routingService.confirmExpressIncidentHandoffScan(
        id,
        orderCode,
        user?.id,
        Array.isArray(user?.roles) ? user.roles : [],
        {
          latitude: latitude !== undefined ? Number(latitude) : undefined,
          longitude: longitude !== undefined ? Number(longitude) : undefined,
        }
      );

      return res.status(200).json({
        success: true,
        message: result.message,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public dispatchExpress = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { orderId } = req.params;
      const { forceExtendRadius = true, ignorePreviousRejections = false } = req.body || {};
      const user = (req as any).user;

      const outcome = await expressDispatchService.dispatchExpressOrder(orderId, {
        actorUserId: user?.id || null,
        forceExtendRadius: Boolean(forceExtendRadius),
        ignorePreviousRejections: Boolean(ignorePreviousRejections),
      });

      if (!outcome.dispatched) {
        return res.status(400).json({
          success: false,
          message: outcome.message,
          data: outcome,
        });
      }

      return res.status(200).json({
        success: true,
        message: outcome.message,
        data: outcome,
      });
    } catch (error) {
      next(error);
    }
  };
}

