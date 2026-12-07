import { Response, NextFunction } from 'express';
import { RequestWithUser } from '../middlewares/auth.middleware';
import { shopSettlementService } from '../services/payment/shop-settlement.service';
import {
  CancelSettlementDto,
  ConfirmSettlementPaidDto,
  CreateShopSettlementDto,
  GetSettlementsQueryDto,
  ReadyToSettleQueryDto,
  UpsertBankAccountDto,
  VerifyBankAccountDto,
} from '../dtos/settlement.dto';

export class SettlementController {
  // ---- CUSTOMER BANK ACCOUNTS ----
  public getMyBankAccounts = async (
    req: RequestWithUser,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const data = await shopSettlementService.getMyBankAccounts(req.user!.id);
      res.status(200).json({
        success: true,
        message: 'Lấy danh sách tài khoản ngân hàng thành công',
        data,
      });
    } catch (error) {
      next(error);
    }
  };

  public upsertMyBankAccount = async (
    req: RequestWithUser,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const dto = req.body as UpsertBankAccountDto;
      const data = await shopSettlementService.upsertMyBankAccount(req.user!.id, dto);
      res.status(200).json({
        success: true,
        message: 'Lưu tài khoản ngân hàng thành công',
        data,
      });
    } catch (error) {
      next(error);
    }
  };

  public deleteMyBankAccount = async (
    req: RequestWithUser,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const data = await shopSettlementService.deleteMyBankAccount(
        req.user!.id,
        String(req.params.id)
      );
      res.status(200).json({
        success: true,
        message: 'Xóa tài khoản ngân hàng thành công',
        data,
      });
    } catch (error) {
      next(error);
    }
  };

  public listBankAccountsForAdmin = async (
    req: RequestWithUser,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const status = typeof req.query.status === 'string' ? req.query.status : undefined;
      const data = await shopSettlementService.listBankAccountsForAdmin(status);
      res.status(200).json({
        success: true,
        message: 'Lấy danh sách tài khoản ngân hàng Shop thành công',
        data,
      });
    } catch (error) {
      next(error);
    }
  };

  public verifyBankAccount = async (
    req: RequestWithUser,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const dto = req.body as VerifyBankAccountDto;
      const data = await shopSettlementService.verifyBankAccount(
        req.user!.id,
        String(req.params.id),
        dto
      );
      res.status(200).json({
        success: true,
        message: 'Cập nhật trạng thái xác minh tài khoản ngân hàng thành công',
        data,
      });
    } catch (error) {
      next(error);
    }
  };

  // ---- SHOP COD SETTLEMENTS ----
  public getCustomerOverview = async (
    req: RequestWithUser,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const data = await shopSettlementService.getCustomerSettlementOverview(req.user!.id);
      res.status(200).json({
        success: true,
        message: 'Lấy tổng quan đối soát COD của Shop thành công',
        data,
      });
    } catch (error) {
      next(error);
    }
  };

  public getReadyToSettle = async (
    req: RequestWithUser,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const query = req.query as unknown as ReadyToSettleQueryDto;
      const data = await shopSettlementService.getReadyToSettleByShops(query);
      res.status(200).json({
        success: true,
        message: 'Lấy danh sách Shop đủ điều kiện đối soát thành công',
        data,
      });
    } catch (error) {
      next(error);
    }
  };

  public createSettlement = async (
    req: RequestWithUser,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const dto = req.body as CreateShopSettlementDto;
      const data = await shopSettlementService.createSettlement(req.user!.id, dto);
      res.status(201).json({
        success: true,
        message: `Đã chốt đợt đối soát trả Shop ${data.code} thành công`,
        data,
      });
    } catch (error) {
      next(error);
    }
  };

  public getSettlements = async (
    req: RequestWithUser,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const query = req.query as unknown as GetSettlementsQueryDto;
      const result = await shopSettlementService.getSettlements(req.user!, query);
      res.status(200).json({
        success: true,
        message: 'Lấy danh sách đợt đối soát trả Shop thành công',
        data: result.settlements,
        pagination: result.pagination,
      });
    } catch (error) {
      next(error);
    }
  };

  public getSettlementById = async (
    req: RequestWithUser,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const data = await shopSettlementService.getSettlementById(
        req.user!,
        String(req.params.id)
      );
      res.status(200).json({
        success: true,
        message: 'Lấy chi tiết đợt đối soát trả Shop thành công',
        data,
      });
    } catch (error) {
      next(error);
    }
  };

  public confirmSettlementPaid = async (
    req: RequestWithUser,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const dto = req.body as ConfirmSettlementPaidDto;
      const data = await shopSettlementService.confirmSettlementPaid(
        req.user!.id,
        String(req.params.id),
        dto
      );
      res.status(200).json({
        success: true,
        message: `Đã xác nhận chuyển khoản đợt đối soát ${data.code}`,
        data,
      });
    } catch (error) {
      next(error);
    }
  };

  public cancelSettlement = async (
    req: RequestWithUser,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const dto = req.body as CancelSettlementDto;
      const data = await shopSettlementService.cancelSettlement(
        req.user!.id,
        String(req.params.id),
        dto
      );
      res.status(200).json({
        success: true,
        message: `Đã hủy đợt đối soát ${data.code}`,
        data,
      });
    } catch (error) {
      next(error);
    }
  };
}

export const settlementController = new SettlementController();
