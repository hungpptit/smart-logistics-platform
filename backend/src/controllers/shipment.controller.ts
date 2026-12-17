import { Request, Response, NextFunction } from 'express';
import { ShipmentService } from '../services/shipment.service';
import { RequestWithUser } from '../middlewares/auth.middleware';
import { getTrackingGateway } from '../gateways/tracking.gateway';

export class ShipmentController {
  private shipmentService = new ShipmentService();

  public create = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      // req.user comes from authMiddleware
      const creatorId = req.user?.id!;
      const result = await this.shipmentService.createShipment(creatorId, req.body);
      res.status(201).json({
        success: true,
        message: 'Tạo vận đơn và gom hàng thành công',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public getAll = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await this.shipmentService.getShipments(req.query);
      res.status(200).json({
        success: true,
        message: 'Lấy danh sách vận đơn thành công',
        data: result.shipments,
        pagination: result.pagination,
      });
    } catch (error) {
      next(error);
    }
  };

  public getById = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await this.shipmentService.getShipmentById(req.params.id);
      res.status(200).json({
        success: true,
        message: 'Lấy thông tin chi tiết vận đơn thành công',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public updateStatus = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.user?.id!;
      const result = await this.shipmentService.updateShipmentStatus(req.params.id, userId, req.body);

      if (result && 'requiresUnderloadConfirm' in result && result.requiresUnderloadConfirm) {
        res.status(409).json({
          success: false,
          errorCode: 'UNDERLOAD_CONFIRM_REQUIRED',
          message: result.message,
          data: result.loadSummary,
        });
        return;
      }

      res.status(200).json({
        success: true,
        message: (result as any)?.message || 'Cập nhật trạng thái chuyến xe thành công.',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public getLoadSummary = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await this.shipmentService.getShipmentLoadSummary(req.params.id);
      res.status(200).json({
        success: true,
        message: 'Lấy thông tin tải trọng và thứ tự xếp xe thành công',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public delete = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await this.shipmentService.deleteShipment(req.params.id);
      res.status(200).json({
        success: true,
        message: 'Xóa vận đơn thành công',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public loadTote = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      const driverUserId = req.user?.id!;
      const { toteCode } = req.body;
      if (!toteCode) {
        res.status(400).json({ success: false, message: 'Vui lòng quét hoặc nhập mã sọt.' });
        return;
      }
      const result = await this.shipmentService.loadToteIntoShipment(driverUserId, toteCode);
      getTrackingGateway()?.broadcastRoutesUpdated();
      res.status(200).json({
        success: true,
        message: result.message || 'Đã bốc sọt lên xe.',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public unloadTote = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      const actorUserId = req.user?.id!;
      const { toteCode, shipmentId } = req.body;
      if (!toteCode) {
        res.status(400).json({ success: false, message: 'Vui lòng chọn hoặc quét mã sọt cần gỡ.' });
        return;
      }
      const result = await this.shipmentService.unloadToteFromShipment(
        actorUserId,
        toteCode,
        typeof shipmentId === 'string' ? shipmentId : undefined
      );
      getTrackingGateway()?.broadcastRoutesUpdated();
      res.status(200).json({
        success: true,
        message: result.message || 'Đã gỡ sọt khỏi xe.',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };
}
