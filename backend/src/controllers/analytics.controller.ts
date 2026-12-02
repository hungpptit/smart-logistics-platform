import { Response, NextFunction } from 'express';
import { analyticsService } from '../services/analytics.service';
import { RequestWithUser } from '../middlewares/auth.middleware';
import { resolveScopedFacilityId } from '../utils/facility-scope.util';

export class AnalyticsController {
  /**
   * Get overview statistics for Analytics Dashboard
   * GET /api/v1/analytics/overview
   */
  public getOverview = async (
    req: RequestWithUser,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const { timeRange, facilityId } = req.query;
      const filterFacilityId = await resolveScopedFacilityId(
        req.user,
        typeof facilityId === 'string' ? facilityId : undefined
      );

      const data = await analyticsService.getOverview({
        timeRange: typeof timeRange === 'string' ? timeRange : undefined,
        facilityId: filterFacilityId,
      });

      res.status(200).json({
        success: true,
        message: 'Lấy dữ liệu thống kê báo cáo thành công',
        data,
      });
    } catch (error) {
      next(error);
    }
  };
}

export const analyticsController = new AnalyticsController();
