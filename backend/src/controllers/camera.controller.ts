import { Request, Response, NextFunction } from 'express';
import { cameraService } from '../services/camera.service';
import { violationService } from '../services/violation.service';
import { RequestWithUser } from '../middlewares/auth.middleware';

export class CameraController {
  /**
   * GET /api/v1/cameras
   * Lấy danh sách camera giao thông phục vụ cảnh báo phạt nguội & hiển thị Map
   */
  public getCameras = async (
    req: RequestWithUser,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const city = req.query.city as string | undefined;
      const district = req.query.district as string | undefined;
      const cameraType = req.query.cameraType as string | undefined;
      const includeInactive = req.query.includeInactive === 'true';

      const result = await cameraService.getActiveCameras({
        city,
        district,
        cameraType,
        ...(includeInactive ? { isActive: undefined } : {}),
      });

      res.status(200).json({
        success: true,
        message: 'Lấy danh sách camera phạt nguội thành công',
        data: result.cameras,
        total: result.total,
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * POST /api/v1/cameras/violations
   * Ghi nhận sự kiện vi phạm giao thông (thật hoặc mô phỏng) trên lộ trình
   */
  public recordViolation = async (
    req: RequestWithUser,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const result = await violationService.recordViolation(
        req.body || {},
        req.user?.id || '',
        req.user?.roles || []
      );

      res.status(result.deduplicated ? 200 : 201).json({
        success: true,
        deduplicated: result.deduplicated,
        message: result.deduplicated
          ? 'Vi phạm đã được ghi nhận trước đó trong cửa sổ chống trùng lặp.'
          : 'Đã ghi nhận sự kiện vi phạm giao thông.',
        data: result.violation,
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * GET /api/v1/cameras/violations
   * Lấy danh sách vi phạm theo routeId hoặc driverId
   */
  public getViolations = async (
    req: RequestWithUser,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const routeId = req.query.routeId as string | undefined;
      const driverId = req.query.driverId as string | undefined;
      const limit = req.query.limit ? Number(req.query.limit) : undefined;

      const data = await violationService.getViolations({ routeId, driverId, limit });
      res.status(200).json({
        success: true,
        data,
        total: data.length,
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * GET /api/v1/cameras/:idOrCode
   * Lấy chi tiết camera
   */
  public getCameraDetail = async (
    req: RequestWithUser,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const { idOrCode } = req.params;
      const camera = await cameraService.getCameraByIdOrCode(idOrCode);

      if (!camera) {
        res.status(404).json({
          success: false,
          message: 'Không tìm thấy camera tương ứng',
        });
        return;
      }

      res.status(200).json({
        success: true,
        data: camera,
      });
    } catch (error) {
      next(error);
    }
  };
}

export const cameraController = new CameraController();
