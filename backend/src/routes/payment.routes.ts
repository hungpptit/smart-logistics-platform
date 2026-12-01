import { Router } from 'express';
import { paymentController } from '../controllers/payment.controller';
import { validationMiddleware } from '../middlewares/validation.middleware';
import { authMiddleware, requireRoles } from '../middlewares/auth.middleware';
import {
  CreateZaloPayOrderDto,
  ZaloPayCallbackDto,
  RefundZaloPayDto,
} from '../dtos/payment.dto';

const router = Router();

// Thêm Cache-Control: no-store cho toàn bộ dữ liệu tài chính & thanh toán
router.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});

/**
 * @openapi
 * /payments/zalopay/create:
 *   post:
 *     tags:
 *       - ZaloPay Gateway
 *     summary: Tạo đơn hàng thanh toán qua cổng ZaloPay (QR Code / App Redirect)
 *     description: |
 *       Khởi tạo giao dịch thanh toán trực tuyến qua cổng ZaloPay Gateway v2.
 *       Backend tự động bóc tách số tiền từ cơ sở dữ liệu (chống gian lận client).
 *       Hỗ trợ cả trả trước cước vận chuyển (PREPAY_SHIPPING) hoặc thu hộ COD (COD_COLLECTION).
 *       Tự động hủy các giao dịch PENDING cũ của đơn hàng để tránh trùng lặp.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - orderId
 *               - transactionType
 *             properties:
 *               orderId:
 *                 type: string
 *                 description: ID (UUID) hoặc mã đơn hàng orderCode
 *                 example: fa100001-0000-4000-a000-000000000001
 *               transactionType:
 *                 type: string
 *                 enum: [PREPAY_SHIPPING, COD_COLLECTION]
 *                 description: Loại giao dịch thanh toán
 *                 example: PREPAY_SHIPPING
 *               description:
 *                 type: string
 *                 description: Mô tả đơn hàng thanh toán
 *                 example: Thanh toan cuoc van chuyen don ORD-ZALO-TEST-001
 *               amount:
 *                 type: number
 *                 description: Số tiền chỉ định (tùy chọn trong môi trường kiểm thử)
 *                 example: 22000
 *     responses:
 *       200:
 *         description: Khởi tạo liên kết thanh toán thành công
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                 data:
 *                   type: object
 *                   properties:
 *                     merchantTransCode:
 *                       type: string
 *                       example: 261123_ZALOTEST_1234
 *                     orderUrl:
 *                       type: string
 *                       example: https://qcgateway.zalopay.vn/pay?order=...
 *                     zpTransToken:
 *                       type: string
 *                     paymentTransactionId:
 *                       type: string
 *                       format: uuid
 *       400:
 *         description: Đơn hàng đã thanh toán hoặc dữ liệu không hợp lệ
 */
router.post(
  '/zalopay/create',
  authMiddleware,
  validationMiddleware(CreateZaloPayOrderDto),
  paymentController.createZaloPayOrder
);

/**
 * @openapi
 * /payments/zalopay/callback:
 *   post:
 *     tags:
 *       - ZaloPay Gateway
 *     summary: Webhook nhận thông báo thanh toán tức thì (IPN) từ ZaloPay
 *     description: |
 *       Endpoint công khai (không cần bearerAuth) để ZaloPay Gateway gọi về thông báo kết quả giao dịch.
 *       - Xác thực chữ ký số HMAC-SHA256 (key2) bằng `crypto.timingSafeEqual` chống tấn công timing.
 *       - Kiểm tra tính toàn vẹn số tiền và sự tồn tại của giao dịch trong DB.
 *       - Đảm bảo tính Idempotent: khi nhận callback lặp lại, trả ngay `return_code: 2` và không cập nhật CSDL lần 2.
 *       - Định dạng phản hồi trực tiếp theo chuẩn ZaloPay Gateway: `{ return_code, return_message }`.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - data
 *               - mac
 *             properties:
 *               data:
 *                 type: string
 *                 description: Chuỗi JSON do ZaloPay mã hóa chứa thông tin kết quả giao dịch
 *                 example: '{"app_id":2553,"app_trans_id":"261123_ZALOTEST_1234","app_time":1700000000000,"app_user":"user_123","amount":22000,"embed_data":"{}","item":"[]","zp_trans_id":24010100000001,"server_time":1700000005000,"channel":38,"merchant_user_id":"user_123"}'
 *               mac:
 *                 type: string
 *                 description: Chữ ký HMAC-SHA256 của chuỗi data bằng key2
 *                 example: 3b0b5c929a70f7d5deba9622d109f29d20c5780a4e7f849c716f9f6e612cb740
 *               type:
 *                 type: number
 *                 description: "Loại callback (1: thanh toán thành công)"
 *                 example: 1
 *     responses:
 *       200:
 *         description: Phản hồi chuẩn cho ZaloPay Gateway
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 return_code:
 *                   type: number
 *                   enum: [1, 2, -1]
 *                   description: 1 = Thành công; 2 = Đã xử lý (trùng lặp); -1 = Thất bại / sai MAC
 *                 return_message:
 *                   type: string
 */
router.post(
  '/zalopay/callback',
  validationMiddleware(ZaloPayCallbackDto),
  paymentController.handleZaloPayCallback
);

/**
 * @openapi
 * /payments/zalopay/query/{appTransId}:
 *   get:
 *     tags:
 *       - ZaloPay Gateway
 *     summary: Tra cứu trạng thái giao dịch thanh toán từ ZaloPay
 *     description: Tra cứu trạng thái xử lý giao dịch thời gian thực từ ZaloPay API v2 (`/v2/query`).
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: appTransId
 *         required: true
 *         schema:
 *           type: string
 *         description: Mã giao dịch merchant_trans_code (app_trans_id)
 *         example: 261123_ZALOTEST_1234
 *     responses:
 *       200:
 *         description: Kết quả tra cứu giao dịch
 *       404:
 *         description: Không tìm thấy giao dịch
 */
router.get(
  '/zalopay/query/:appTransId',
  authMiddleware,
  paymentController.queryZaloPayStatus
);

/**
 * @openapi
 * /payments/zalopay/refund:
 *   post:
 *     tags:
 *       - ZaloPay Gateway
 *     summary: Hoàn tiền giao dịch ZaloPay (Chỉ ADMIN)
 *     description: |
 *       Thực hiện hoàn tiền một phần hoặc toàn bộ số tiền của một giao dịch đã thanh toán thành công qua ZaloPay.
 *       Kiểm tra bất biến tổng số tiền hoàn không vượt quá số tiền của giao dịch gốc.
 *       Tính MAC v2 chính thức: `app_id|zp_trans_id|amount|description|timestamp`.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - paymentTransactionId
 *               - amount
 *               - reasonCode
 *             properties:
 *               paymentTransactionId:
 *                 type: string
 *                 format: uuid
 *                 description: ID của giao dịch gốc cần hoàn tiền
 *               amount:
 *                 type: number
 *                 description: Số tiền cần hoàn (VND)
 *                 example: 22000
 *               reasonCode:
 *                 type: string
 *                 enum: [CANCELLED_ORDER, OVERPAID, DAMAGED_GOODS, RETURN_TO_SENDER, SYSTEM_ERROR, OTHER]
 *                 example: CANCELLED_ORDER
 *               reason:
 *                 type: string
 *                 description: Lý do giải trình chi tiết
 *                 example: Khách hủy đơn trước khi lấy hàng
 *     responses:
 *       200:
 *         description: Yêu cầu hoàn tiền đã được xử lý
 *       400:
 *         description: Giao dịch không hợp lệ hoặc số tiền hoàn vượt hạn mức
 */
router.post(
  '/zalopay/refund',
  authMiddleware,
  requireRoles(['ADMIN']),
  validationMiddleware(RefundZaloPayDto),
  paymentController.refundZaloPay
);

/**
 * @openapi
 * /payments/zalopay/refund/query/{mRefundId}:
 *   get:
 *     tags:
 *       - ZaloPay Gateway
 *     summary: Tra cứu trạng thái hoàn tiền ZaloPay (Chỉ ADMIN)
 *     description: Tra cứu trạng thái xử lý hoàn tiền từ ZaloPay API (`/v2/query_refund`).
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: mRefundId
 *         required: true
 *         schema:
 *           type: string
 *         description: Mã yêu cầu hoàn tiền m_refund_id
 *         example: 261123_2553_123456
 *     responses:
 *       200:
 *         description: Kết quả tra cứu hoàn tiền
 */
router.get(
  '/zalopay/refund/query/:mRefundId',
  authMiddleware,
  requireRoles(['ADMIN']),
  paymentController.queryRefundStatus
);

/**
 * @openapi
 * /payments/admin/need-refund:
 *   get:
 *     tags:
 *       - ZaloPay Gateway
 *     summary: Danh sách giao dịch cần hoàn tiền do thanh toán trùng / thừa (Chỉ ADMIN)
 *     description: |
 *       Liệt kê các giao dịch khách hàng thanh toán thành công qua liên kết CANCELLED cũ 
 *       khi đơn hàng đã được thanh toán trước đó bằng giao dịch khác.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Danh sách giao dịch gắn cờ NEED_REFUND
 */
router.get(
  '/admin/need-refund',
  authMiddleware,
  requireRoles(['ADMIN']),
  paymentController.getNeedRefundTransactions
);

export default router;
