import { Router } from 'express';
import { CodController } from '../controllers/cod.controller';
import { validationMiddleware } from '../middlewares/validation.middleware';
import { authMiddleware, requireRoles } from '../middlewares/auth.middleware';
import {
  CollectCodDto,
  CreateRemittanceDto,
  ConfirmRemittanceDto,
  RejectRemittanceDto,
} from '../dtos/cod.dto';
import { settlementController } from '../controllers/settlement.controller';
import {
  CancelSettlementDto,
  ConfirmSettlementPaidDto,
  CreateShopSettlementDto,
} from '../dtos/settlement.dto';

const router = Router();
const codController = new CodController();

// Thêm Cache-Control: no-store cho toàn bộ dữ liệu tài chính COD
router.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});

// Toàn bộ API Đối soát COD yêu cầu đăng nhập
router.use(authMiddleware);

router.get('/config', requireRoles(['SHIPPER', 'DRIVER', 'STAFF', 'ADMIN']), codController.getConfig);

/**
 * @openapi
 * /cod/collect/{orderId}:
 *   post:
 *     tags:
 *       - COD Reconciliation
 *     summary: Shipper ghi nhận thu tiền COD khi giao đơn hàng thành công
 *     description: Tài xế ghi nhận số tiền COD thực thu từ người nhận hàng tại điểm dừng giao hàng. Hệ thống tự động đồng bộ OrderPayment và DeliveryProof trong cùng một transaction.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: orderId
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *         description: ID của đơn hàng vừa giao
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               actualAmount:
 *                 type: number
 *                 description: Số tiền thực thu (mặc định lấy bằng finalCodAmount của đơn)
 *                 example: 350000
 *               note:
 *                 type: string
 *                 description: Ghi chú giải trình nếu số tiền thực thu lệch với số tiền COD trên đơn
 *                 example: Khách chuyển khoản riêng 50k, tiền mặt 300k
 *               fileUrl:
 *                 type: string
 *                 description: Đường dẫn ảnh chụp biên lai / bill chuyển khoản / POD
 *                 example: https://storage.velocity.vn/pod/proof-123.jpg
 *               verifiedLatitude:
 *                 type: number
 *                 description: Tọa độ vĩ độ GPS thực tế khi thu tiền
 *                 example: 10.8465
 *               verifiedLongitude:
 *                 type: number
 *                 description: Tọa độ kinh độ GPS thực tế khi thu tiền
 *                 example: 106.7788
 *     responses:
 *       200:
 *         description: Ghi nhận thu tiền COD thành công
 *       400:
 *         description: Dữ liệu không hợp lệ hoặc trạng thái đơn không phải DELIVERED
 *       403:
 *         description: Đơn hàng không thuộc lộ trình phân công của tài xế
 *       404:
 *         description: Không tìm thấy đơn hàng
 */
router.post(
  '/collect/:orderId',
  requireRoles(['SHIPPER']),
  validationMiddleware(CollectCodDto, true),
  codController.collect
);

/**
 * @openapi
 * /cod/my-balance:
 *   get:
 *     tags:
 *       - COD Reconciliation
 *     summary: Shipper xem số dư tiền COD đang giữ và danh sách đơn chờ nộp
 *     description: Lấy tổng số tiền COD tài xế đang giữ (các đơn đã thu tiền nhưng chưa nộp hoặc phiếu nộp bị từ chối) kèm danh sách chi tiết các đơn hàng.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Lấy số dư COD thành công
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
 *                     shipperId:
 *                       type: string
 *                     shipperName:
 *                       type: string
 *                     assignedFacilityId:
 *                       type: string
 *                     holdingBalance:
 *                       type: number
 *                       example: 1170000
 *                     holdingCount:
 *                       type: number
 *                       example: 3
 *                     pendingRemittanceAmount:
 *                       type: number
 *                       example: 0
 *                     pendingRemittanceCount:
 *                       type: number
 *                       example: 0
 *                     unremittedOrders:
 *                       type: array
 *                       items:
 *                         type: object
 */
router.get(
  '/my-balance',
  requireRoles(['SHIPPER']),
  codController.getMyBalance
);

/**
 * @openapi
 * /cod/remittances:
 *   post:
 *     tags:
 *       - COD Reconciliation
 *     summary: Shipper lập phiếu nộp tiền COD về bưu cục
 *     description: Shipper chọn danh sách các đơn hàng đã thu tiền COD để tạo phiếu nộp tiền (mã tự sinh NT-YYYYMMDD-xxx). Hệ thống tự động xác định bưu cục mà shipper trực thuộc và khóa các đơn hàng vào phiếu.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - orderIds
 *             properties:
 *               orderIds:
 *                 type: array
 *                 items:
 *                   type: string
 *                   format: uuid
 *                 description: Danh sách ID đơn hàng cần nộp tiền
 *               actualAmount:
 *                 type: number
 *                 description: Số tiền thực tế shipper nộp tại quầy (mặc định bằng tổng tiền COD các đơn)
 *                 example: 1170000
 *               note:
 *                 type: string
 *                 description: Ghi chú nộp tiền
 *                 example: Nộp tiền COD ca giao buổi sáng
 *     responses:
 *       201:
 *         description: Tạo phiếu nộp tiền COD thành công
 *       400:
 *         description: Đơn hàng không hợp lệ hoặc đã nằm trong phiếu khác
 *       403:
 *         description: Tài khoản không có quyền Shipper hoặc chưa được gán bưu cục
 */
router.post(
  '/remittances',
  requireRoles(['SHIPPER']),
  validationMiddleware(CreateRemittanceDto),
  codController.createRemittance
);

/**
 * @openapi
 * /cod/remittances:
 *   get:
 *     tags:
 *       - COD Reconciliation
 *     summary: Lấy danh sách phiếu nộp tiền COD
 *     description: Xem danh sách các phiếu nộp tiền COD kèm bộ lọc theo trạng thái, bưu cục, tài xế và khoảng thời gian. Shipper chỉ xem được phiếu của mình; Staff xem được phiếu của bưu cục phụ trách; Admin xem toàn bộ hệ thống.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *           enum: [PENDING, CONFIRMED, REJECTED]
 *         description: Lọc theo trạng thái phiếu
 *       - in: query
 *         name: facilityId
 *         schema:
 *           type: string
 *           format: uuid
 *         description: Lọc theo ID bưu cục
 *       - in: query
 *         name: shipperId
 *         schema:
 *           type: string
 *           format: uuid
 *         description: Lọc theo ID tài xế
 *       - in: query
 *         name: fromDate
 *         schema:
 *           type: string
 *           format: date
 *         description: Từ ngày (YYYY-MM-DD)
 *       - in: query
 *         name: toDate
 *         schema:
 *           type: string
 *           format: date
 *         description: Đến ngày (YYYY-MM-DD)
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *           default: 1
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           default: 20
 *     responses:
 *       200:
 *         description: Lấy danh sách phiếu thành công
 */
router.get(
  '/remittances',
  requireRoles(['STAFF', 'ADMIN', 'SHIPPER']),
  codController.getRemittances
);

/**
 * @openapi
 * /cod/remittances/{id}:
 *   get:
 *     tags:
 *       - COD Reconciliation
 *     summary: Xem chi tiết phiếu nộp tiền COD
 *     description: Lấy thông tin chi tiết một phiếu nộp tiền bao gồm danh sách chi tiết các đơn hàng, số tiền từng đơn và lịch sử nộp.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *         description: ID phiếu nộp tiền COD
 *     responses:
 *       200:
 *         description: Lấy chi tiết phiếu thành công
 *       404:
 *         description: Không tìm thấy phiếu nộp tiền
 */
router.get(
  '/remittances/:id',
  requireRoles(['STAFF', 'ADMIN', 'SHIPPER']),
  codController.getRemittanceById
);

/**
 * @openapi
 * /cod/remittances/{id}/confirm:
 *   patch:
 *     tags:
 *       - COD Reconciliation
 *     summary: Staff bưu cục xác nhận duyệt phiếu nộp tiền COD
 *     description: Nhân viên bưu cục kiểm đếm tiền mặt thực nhận từ shipper, ghi nhận số tiền thực nhận (actualAmount). Nếu số tiền khớp hoặc chấp nhận lệch, phiếu chuyển sang CONFIRMED và các đơn chuyển sang REMITTED.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *         description: ID phiếu nộp tiền cần duyệt
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               actualAmount:
 *                 type: number
 *                 description: Số tiền thực tế nhân viên bưu cục đếm được và nhận tại quầy (mặc định lấy theo expectedAmount của phiếu)
 *                 example: 1170000
 *               note:
 *                 type: string
 *                 description: Ghi chú của nhân viên bưu cục khi duyệt
 *                 example: Đã nhận đủ tiền mặt từ shipper
 *     responses:
 *       200:
 *         description: Xác nhận nộp tiền thành công
 *       400:
 *         description: Phiếu đã được xử lý trước đó hoặc dữ liệu không hợp lệ
 *       403:
 *         description: Nhân viên không thuộc bưu cục tiếp nhận phiếu
 */
router.patch(
  '/remittances/:id/confirm',
  requireRoles(['STAFF', 'ADMIN']),
  validationMiddleware(ConfirmRemittanceDto, true),
  codController.confirmRemittance
);

/**
 * @openapi
 * /cod/remittances/{id}/reject:
 *   patch:
 *     tags:
 *       - COD Reconciliation
 *     summary: Staff bưu cục từ chối phiếu nộp tiền COD
 *     description: Nhân viên bưu cục từ chối phiếu nộp tiền nếu tiền không khớp hoặc có sai sót. Phiếu chuyển sang REJECTED, các đơn hàng được giải phóng (remittanceId = null) để shipper có thể nộp lại. Lịch sử các đơn trong phiếu vẫn được lưu lại trong CodRemittanceItem.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *         description: ID phiếu nộp tiền cần từ chối
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - reason
 *             properties:
 *               reason:
 *                 type: string
 *                 description: Lý do từ chối phiếu nộp tiền (bắt buộc)
 *                 example: Thiếu 200.000đ tiền mặt so với danh sách đơn, yêu cầu kiểm tra lại
 *     responses:
 *       200:
 *         description: Từ chối phiếu nộp tiền thành công
 *       400:
 *         description: Phiếu đã được xử lý trước đó hoặc thiếu lý do từ chối
 *       403:
 *         description: Nhân viên không thuộc bưu cục tiếp nhận phiếu
 */
router.patch(
  '/remittances/:id/reject',
  requireRoles(['STAFF', 'ADMIN']),
  validationMiddleware(RejectRemittanceDto),
  codController.rejectRemittance
);

/**
 * @openapi
 * /cod/report:
 *   get:
 *     tags:
 *       - COD Reconciliation
 *     summary: Báo cáo tổng hợp đối soát công nợ COD toàn hệ thống
 *     description: Báo cáo tài chính COD đọc từ nguồn chuẩn OrderPayment (tổng COD phát sinh, đã thu, đã nộp về quỹ, nợ shipper đang giữ, chênh lệch nộp). Hỗ trợ xem tổng quan và xem chi tiết theo từng bưu cục hoặc từng tài xế.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: fromDate
 *         schema:
 *           type: string
 *           format: date
 *         description: Từ ngày (YYYY-MM-DD)
 *       - in: query
 *         name: toDate
 *         schema:
 *           type: string
 *           format: date
 *         description: Đến ngày (YYYY-MM-DD)
 *       - in: query
 *         name: facilityId
 *         schema:
 *           type: string
 *           format: uuid
 *         description: Lọc theo bưu cục
 *       - in: query
 *         name: shipperId
 *         schema:
 *           type: string
 *           format: uuid
 *         description: Lọc theo tài xế
 *       - in: query
 *         name: groupBy
 *         schema:
 *           type: string
 *           enum: [facility, shipper]
 *         description: Gom nhóm dữ liệu theo bưu cục hoặc theo tài xế
 *     responses:
 *       200:
 *         description: Lấy báo cáo đối soát công nợ thành công
 */
router.get(
  '/report',
  requireRoles(['ADMIN']),
  codController.getCodReport
);

// ==========================================
// PHASE C: ĐỐI SOÁT TRẢ TIỀN COD VỀ CHO SHOP (SETTLED_TO_SHOP)
// ==========================================

router.get(
  '/settlements/my',
  requireRoles(['CUSTOMER']),
  settlementController.getCustomerOverview
);

router.get(
  '/settlements/ready',
  requireRoles(['ADMIN']),
  settlementController.getReadyToSettle
);

router.post(
  '/settlements',
  requireRoles(['ADMIN']),
  validationMiddleware(CreateShopSettlementDto),
  settlementController.createSettlement
);

router.get(
  '/settlements',
  requireRoles(['ADMIN', 'CUSTOMER']),
  settlementController.getSettlements
);

router.get(
  '/settlements/:id',
  requireRoles(['ADMIN', 'CUSTOMER']),
  settlementController.getSettlementById
);

router.patch(
  '/settlements/:id/pay',
  requireRoles(['ADMIN']),
  validationMiddleware(ConfirmSettlementPaidDto),
  settlementController.confirmSettlementPaid
);

router.patch(
  '/settlements/:id/cancel',
  requireRoles(['ADMIN']),
  validationMiddleware(CancelSettlementDto),
  settlementController.cancelSettlement
);

export default router;
