import { Router } from 'express';
import { DocumentController } from '../controllers/document.controller';

const router = Router();
const documentController = new DocumentController();

/**
 * @openapi
 * /documents:
 *   get:
 *     tags:
 *       - Public Documents
 *     summary: Lấy danh sách tài liệu quy định, hướng dẫn công khai
 *     description: Duyệt trực tiếp thư mục tài liệu Markdown gốc và phân nhóm theo tài liệu chung, tài xế và khách hàng. Không yêu cầu đăng nhập.
 *     responses:
 *       200:
 *         description: Danh sách tài liệu Markdown
 */
router.get('/', documentController.getAll);

/**
 * @openapi
 * /documents/{id}:
 *   get:
 *     tags:
 *       - Public Documents
 *     summary: Lấy nội dung chi tiết một tài liệu quy định
 *     description: Đọc trực tiếp nội dung UTF-8 mới nhất của file Markdown gốc theo ID. Không yêu cầu đăng nhập.
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Nội dung tài liệu Markdown
 *       404:
 *         description: Không tìm thấy tài liệu
 */
router.get('/:id', documentController.getById);

export default router;
