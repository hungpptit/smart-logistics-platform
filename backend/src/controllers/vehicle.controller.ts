import { Request, Response, NextFunction } from 'express';
import { VehicleService } from '../services/vehicle.service';
import { prisma } from '../config/prisma';

export class VehicleController {
  private vehicleService = new VehicleService();

  /**
   * Returns assignedFacilityId for non-admin STAFF, or null for ADMIN.
   * Sends 403 and returns undefined if STAFF has no assigned facility.
   */
  private async resolveStaffFacilityScope(
    req: Request,
    res: Response,
    missingFacilityMsg = 'Bạn chỉ có quyền quản lý phương tiện thuộc bưu cục/kho được phân công.'
  ): Promise<string | null | undefined> {
    const user = (req as any).user;
    const isAdmin = user?.roles?.includes('ADMIN');
    const isStaff = user?.roles?.includes('STAFF') && !isAdmin;

    if (!isStaff || !user?.id) return null;

    const staffProfile = await prisma.staff.findUnique({
      where: { userId: user.id },
      select: { assignedFacilityId: true },
    });
    if (!staffProfile?.assignedFacilityId) {
      res.status(403).json({ success: false, message: missingFacilityMsg });
      return undefined;
    }
    return staffProfile.assignedFacilityId;
  }

  public create = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const scopedFacilityId = await this.resolveStaffFacilityScope(
        req,
        res,
        'Tài khoản nhân viên chưa được gán bưu cục làm việc, không thể tạo phương tiện.'
      );
      if (scopedFacilityId === undefined) return;
      if (scopedFacilityId) {
        req.body.assignedFacilityId = scopedFacilityId;
      }

      const result = await this.vehicleService.createVehicle(req.body);
      res.status(201).json({
        success: true,
        message: 'Tạo phương tiện thành công',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public getAll = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const scopedFacilityId = await this.resolveStaffFacilityScope(req, res);
      if (scopedFacilityId === undefined) return;

      const query = scopedFacilityId
        ? { ...req.query, facilityId: scopedFacilityId }
        : req.query;

      const result = await this.vehicleService.getVehicles(query as any);
      res.status(200).json({
        success: true,
        message: 'Lấy danh sách phương tiện thành công',
        data: result.vehicles,
        pagination: result.pagination,
      });
    } catch (error) {
      next(error);
    }
  };

  public getById = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const scopedFacilityId = await this.resolveStaffFacilityScope(req, res);
      if (scopedFacilityId === undefined) return;

      const result = await this.vehicleService.getVehicleById(req.params.id);
      if (scopedFacilityId && result.assignedFacilityId !== scopedFacilityId) {
        res.status(403).json({
          success: false,
          message: 'Bạn chỉ có quyền xem phương tiện thuộc bưu cục/kho được phân công.',
        });
        return;
      }

      res.status(200).json({
        success: true,
        message: 'Lấy thông tin chi tiết phương tiện thành công',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public update = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const scopedFacilityId = await this.resolveStaffFacilityScope(req, res);
      if (scopedFacilityId === undefined) return;

      if (scopedFacilityId) {
        const vehicle = await prisma.vehicle.findUnique({
          where: { id: req.params.id },
          select: { assignedFacilityId: true },
        });
        if (vehicle?.assignedFacilityId !== scopedFacilityId) {
          res.status(403).json({
            success: false,
            message: 'Bạn chỉ có quyền quản lý phương tiện thuộc bưu cục/kho được phân công.',
          });
          return;
        }
        req.body.assignedFacilityId = scopedFacilityId;
      }

      const result = await this.vehicleService.updateVehicle(req.params.id, req.body);
      res.status(200).json({
        success: true,
        message: 'Cập nhật thông tin phương tiện thành công',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public delete = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const scopedFacilityId = await this.resolveStaffFacilityScope(req, res);
      if (scopedFacilityId === undefined) return;

      if (scopedFacilityId) {
        const vehicle = await prisma.vehicle.findUnique({
          where: { id: req.params.id },
          select: { assignedFacilityId: true },
        });
        if (vehicle?.assignedFacilityId !== scopedFacilityId) {
          res.status(403).json({
            success: false,
            message: 'Bạn chỉ có quyền xóa phương tiện thuộc bưu cục/kho được phân công.',
          });
          return;
        }
      }

      const result = await this.vehicleService.deleteVehicle(req.params.id);
      res.status(200).json({
        success: true,
        message: 'Xóa phương tiện thành công',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public getTypes = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await this.vehicleService.getVehicleTypes();
      res.status(200).json({
        success: true,
        message: 'Lấy danh sách loại phương tiện thành công',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };
}
