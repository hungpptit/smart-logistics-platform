import { Request, Response, NextFunction } from 'express';
import { documentService } from '../services/document.service';

export class DocumentController {
  /**
   * GET /api/v1/documents (và /api/documents)
   * Lấy danh sách toàn bộ tài liệu Markdown trong thư mục Knowledge (công khai).
   */
  public getAll = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const documents = await documentService.getAllDocuments();
      res.status(200).json({
        success: true,
        message: 'Lấy danh sách tài liệu thành công',
        data: documents,
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * GET /api/v1/documents/:id (và /api/documents/:id)
   * Đọc trực tiếp nội dung UTF-8 của một tài liệu Markdown theo ID (công khai).
   */
  public getById = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id } = req.params;
      const document = await documentService.getDocumentById(id);
      res.status(200).json({
        success: true,
        message: 'Lấy nội dung tài liệu thành công',
        data: document,
      });
    } catch (error) {
      next(error);
    }
  };
}
