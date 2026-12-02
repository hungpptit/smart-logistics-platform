import { Request, Response, NextFunction } from 'express';
import { RequestWithUser } from '../middlewares/auth.middleware';
import { UpdateSettingsDto } from '../dtos/setting.dto';
import { settingService } from '../services/setting.service';

export class SettingController {
  /**
   * Fetches the dynamic GPS tracking interval configured in the system settings.
   */
  public getGPSInterval = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const gpsIntervalSeconds = await settingService.getGPSIntervalSeconds();
      res.status(200).json({
        success: true,
        gpsIntervalSeconds,
      });
    } catch (error) {
      console.error('[SettingController] Error fetching GPS interval settings:', error);
      res.status(200).json({
        success: true,
        gpsIntervalSeconds: 10, // Default fallback
      });
    }
  };

  /**
   * Fetches all active system configurations (ADMIN only).
   */
  public getAllSettings = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const settings = await settingService.getAllActiveSettings();
      res.status(200).json({
        success: true,
        message: 'Lấy danh sách cấu hình hệ thống thành công',
        data: settings,
        settings,
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * Updates editable system configurations atomically (ADMIN only).
   */
  public updateSettings = async (
    req: RequestWithUser,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const dto = req.body as UpdateSettingsDto;
      const updated = await settingService.updateSettings(req.user!.id, dto.settings);
      res.status(200).json({
        success: true,
        message: 'Cập nhật tham số cấu hình hệ thống thành công',
        data: updated,
        settings: updated,
      });
    } catch (error) {
      next(error);
    }
  };
}
