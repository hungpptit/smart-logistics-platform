import { Response, NextFunction } from 'express';
import { CodService } from '../services/cod.service';
import { RequestWithUser } from '../middlewares/auth.middleware';
import {
  CollectCodDto,
  CreateRemittanceDto,
  ConfirmRemittanceDto,
  RejectRemittanceDto,
  GetRemittancesQueryDto,
  CodReportQueryDto,
} from '../dtos/cod.dto';
import { isStrictDriverCashCollectionEnabled } from '../config/payment-feature-flags';

export class CodController {
  private codService = new CodService();

  /**
   * 0. Lấy cấu hình Feature Flag thu tiền tài xế (GET /cod/config)
   */
  public getConfig = async (_req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.status(200).json({
        success: true,
        data: {
          strictDriverCashCollection: isStrictDriverCashCollectionEnabled(),
        },
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * 1. Shipper ghi nhận thu tiền COD (POST /cod/collect/:orderId)
   */
  public collect = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.user?.id!;
      const orderId = req.params.orderId;
      const dto = req.body as CollectCodDto;

      const result = await this.codService.collectCod(userId, orderId, dto);
      res.status(200).json({
        success: true,
        message: 'Ghi nhận thu tiền COD thành công',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * 2. Shipper xem số dư COD đang giữ (GET /cod/my-balance)
   */
  public getMyBalance = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.user?.id!;
      const result = await this.codService.getMyBalance(userId);
      res.status(200).json({
        success: true,
        message: 'Lấy thông tin số dư COD thành công',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * 3. Shipper tạo phiếu nộp tiền COD (POST /cod/remittances)
   */
  public createRemittance = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.user?.id!;
      const dto = req.body as CreateRemittanceDto;

      const result = await this.codService.createRemittance(userId, dto);
      res.status(201).json({
        success: true,
        message: 'Tạo phiếu nộp tiền COD thành công',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * 4. Lấy danh sách phiếu nộp tiền COD (GET /cod/remittances)
   */
  public getRemittances = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = req.user!;
      const query = req.query as unknown as GetRemittancesQueryDto;

      const result = await this.codService.getRemittances(user, query);
      res.status(200).json({
        success: true,
        message: 'Lấy danh sách phiếu nộp tiền COD thành công',
        data: result.remittances,
        pagination: result.pagination,
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * 5. Lấy chi tiết phiếu nộp tiền COD (GET /cod/remittances/:id)
   */
  public getRemittanceById = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = req.user!;
      const id = req.params.id;

      const result = await this.codService.getRemittanceById(user, id);
      res.status(200).json({
        success: true,
        message: 'Lấy chi tiết phiếu nộp tiền COD thành công',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * 6. Staff bưu cục xác nhận duyệt phiếu nộp tiền (PATCH /cod/remittances/:id/confirm)
   */
  public confirmRemittance = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = req.user!;
      const id = req.params.id;
      const dto = req.body as ConfirmRemittanceDto;

      const result = await this.codService.confirmRemittance(user, id, dto);
      res.status(200).json({
        success: true,
        message: 'Xác nhận thu tiền COD từ shipper thành công',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * 7. Staff bưu cục từ chối phiếu nộp tiền (PATCH /cod/remittances/:id/reject)
   */
  public rejectRemittance = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = req.user!;
      const id = req.params.id;
      const dto = req.body as RejectRemittanceDto;

      const result = await this.codService.rejectRemittance(user, id, dto);
      res.status(200).json({
        success: true,
        message: 'Từ chối phiếu nộp tiền COD thành công',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * 8. Admin / Kế toán xem báo cáo tổng hợp đối soát COD (GET /cod/report)
   */
  public getCodReport = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      const query = req.query as unknown as CodReportQueryDto;
      const result = await this.codService.getCodReport(query);
      res.status(200).json({
        success: true,
        message: 'Lấy báo cáo đối soát công nợ COD thành công',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };
}
