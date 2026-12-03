import { Request, Response, NextFunction } from 'express';
import { zalopayService } from '../services/zalopay.service';
import { RequestWithUser } from '../middlewares/auth.middleware';
import {
  CreateZaloPayOrderDto,
  ZaloPayCallbackDto,
  RefundZaloPayDto,
} from '../dtos/payment.dto';

export class PaymentController {
  /**
   * 1. Tạo đơn hàng thanh toán qua ZaloPay Gateway (POST /payments/zalopay/create)
   */
  public createZaloPayOrder = async (
    req: RequestWithUser,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const dto = req.body as CreateZaloPayOrderDto;
      const result = await zalopayService.createPaymentOrder({
        orderId: dto.orderId,
        transactionType: dto.transactionType,
        description: dto.description,
        amount: dto.amount,
        initiatedBy: dto.initiatedBy,
        user: req.user,
      });

      const { success, ...cleanData } = result;

      res.status(200).json({
        success: result.success,
        message: 'Tạo liên kết thanh toán thành công',
        data: cleanData,
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * 2. Webhook nhận kết quả thanh toán từ ZaloPay IPN (POST /payments/zalopay/callback)
   * ZaloPay yêu cầu trả về trực tiếp format { return_code, return_message } với HTTP Status 200
   */
  public handleZaloPayCallback = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const body = req.body as ZaloPayCallbackDto;
      const result = await zalopayService.handleCallback(body);
      res.status(200).json(result);
    } catch (error) {
      console.error('❌ [PaymentController] Error handling ZaloPay callback:', error);
      res.status(200).json({
        return_code: 0,
        return_message: (error as Error).message || 'Internal server error',
      });
    }
  };

  /**
   * 3. Tra cứu trạng thái giao dịch ZaloPay (GET /payments/zalopay/query/:appTransId)
   */
  public queryZaloPayStatus = async (
    req: RequestWithUser,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const { appTransId } = req.params;
      const result = await zalopayService.queryOrderStatus(appTransId, req.user);

      const hasRedirectQuery =
        typeof req.query.checksum === 'string' ||
        typeof req.query.status === 'string' ||
        typeof req.query.apptransid === 'string';

      const redirectVerification = hasRedirectQuery
        ? zalopayService.verifyRedirectChecksum({
            appid: typeof req.query.appid === 'string' ? req.query.appid : undefined,
            apptransid:
              typeof req.query.apptransid === 'string' ? req.query.apptransid : appTransId,
            pmcid: typeof req.query.pmcid === 'string' ? req.query.pmcid : undefined,
            bankcode: typeof req.query.bankcode === 'string' ? req.query.bankcode : undefined,
            amount: typeof req.query.amount === 'string' ? req.query.amount : undefined,
            discountamount:
              typeof req.query.discountamount === 'string' ? req.query.discountamount : undefined,
            status: typeof req.query.status === 'string' ? req.query.status : undefined,
            checksum: typeof req.query.checksum === 'string' ? req.query.checksum : undefined,
          })
        : undefined;

      res.status(200).json({
        success: true,
        message: 'Tra cứu trạng thái giao dịch ZaloPay thành công',
        data: redirectVerification ? { ...result, redirectVerification } : result,
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * 4. Hoàn tiền giao dịch ZaloPay (POST /payments/zalopay/refund)
   */
  public refundZaloPay = async (
    req: RequestWithUser,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const userId = req.user?.id;
      const dto = req.body as RefundZaloPayDto;

      const result = await zalopayService.refundPayment({
        paymentTransactionId: dto.paymentTransactionId,
        amount: dto.amount,
        reasonCode: dto.reasonCode,
        reason: dto.reason,
        requestedByUserId: userId,
      });

      res.status(200).json({
        success: result.success,
        message: result.returnMessage || 'Xử lý yêu cầu hoàn tiền thành công',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * 5. Tra cứu trạng thái hoàn tiền (GET /payments/zalopay/refund/query/:mRefundId)
   */
  public queryRefundStatus = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const { mRefundId } = req.params;
      const result = await zalopayService.queryRefundStatus(mRefundId);

      res.status(200).json({
        success: result.success,
        message: 'Tra cứu trạng thái hoàn tiền thành công',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * 6. Danh sách các giao dịch thanh toán thừa / trùng lặp (NEED_REFUND) và sai lệch số tiền (NEED_REVIEW) (GET /payments/admin/need-refund)
   */
  public getNeedRefundTransactions = async (
    req: RequestWithUser,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const type = req.query.type as string | undefined;
      const result = await zalopayService.getNeedRefundTransactions(type);
      res.status(200).json({
        success: true,
        message: 'Lấy danh sách giao dịch cần hoàn tiền / kiểm tra thành công',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };
}

export const paymentController = new PaymentController();
