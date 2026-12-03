import crypto from 'crypto';
import axios from 'axios';
import { BadRequestException } from '../middlewares/error.middleware';

export interface CloudinaryUploadResult {
  fileUrl: string;
  publicId: string;
}

export class CloudinaryService {
  /**
   * Đọc cấu hình Cloudinary trực tiếp từ biến môi trường runtime (.env)
   */
  private static getConfig(): {
    cloudName: string;
    apiKey: string;
    apiSecret: string;
  } {
    const cloudName = process.env.CLOUDINARY_NAME?.trim() || '';
    const apiKey = process.env.CLOUDINARY_API_KEY?.trim() || '';
    const apiSecret = process.env.CLOUDINARY_API_SECRET?.trim() || '';

    if (!cloudName || !apiKey || !apiSecret) {
      throw new BadRequestException(
        'Thiếu cấu hình Cloudinary (CLOUDINARY_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET) trong .env'
      );
    }

    return { cloudName, apiKey, apiSecret };
  }

  /**
   * Tạo chữ ký SHA-1 theo đúng đặc tả Cloudinary Signed Upload API:
   * Sắp xếp tham số theo alphabet (trừ file, api_key, cloud_name, resource_type), nối a=1&b=2 + api_secret rồi băm SHA-1.
   */
  public static buildSignature(params: Record<string, string | number>, apiSecret: string): string {
    const serialized = Object.keys(params)
      .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== '')
      .sort()
      .map((k) => `${k}=${params[k]}`)
      .join('&');

    return crypto.createHash('sha1').update(`${serialized}${apiSecret}`).digest('hex');
  }

  /**
   * Chuẩn hóa chuỗi ảnh base64 từ mobile thành Data URI hợp lệ
   */
  public static normalizeBase64DataUri(rawBase64: string): string {
    const trimmed = rawBase64.trim();
    if (!trimmed) {
      throw new BadRequestException('Dữ liệu ảnh base64 không được để trống');
    }
    if (trimmed.startsWith('data:image/')) {
      return trimmed;
    }
    const clean = trimmed.replace(/\s+/g, '');
    const mime = clean.startsWith('iVBORw0KGgo') ? 'image/png' : 'image/jpeg';
    return `data:${mime};base64,${clean}`;
  }

  /**
   * Upload ảnh bằng chứng (POD / lệch vị trí) lên Cloudinary và trả về secure_url
   */
  public static async uploadProofImage(
    imageBase64: string,
    orderCodeOrId: string
  ): Promise<CloudinaryUploadResult> {
    const { cloudName, apiKey, apiSecret } = this.getConfig();
    const dataUri = this.normalizeBase64DataUri(imageBase64);

    const safeOrderTag = orderCodeOrId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || 'order';
    const folder = 'velocity/delivery-proofs';
    const publicId = `proof_${safeOrderTag}_${Date.now()}`;
    const timestamp = Math.floor(Date.now() / 1000);

    const signature = this.buildSignature({ folder, public_id: publicId, timestamp }, apiSecret);

    const form = new URLSearchParams({
      file: dataUri,
      api_key: apiKey,
      timestamp: String(timestamp),
      folder,
      public_id: publicId,
      signature,
    });

    try {
      const response = await axios.post(
        `https://api.cloudinary.com/v1_1/${cloudName}/image/upload`,
        form.toString(),
        {
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          timeout: 20000,
        }
      );

      const fileUrl = response.data?.secure_url || response.data?.url;
      if (!fileUrl) {
        throw new BadRequestException('Cloudinary không trả về đường dẫn ảnh hợp lệ');
      }

      return {
        fileUrl: String(fileUrl),
        publicId: String(response.data?.public_id || publicId),
      };
    } catch (error: any) {
      if (error instanceof BadRequestException) throw error;
      const errMsg =
        error?.response?.data?.error?.message ||
        error?.message ||
        'Không thể tải ảnh lên Cloudinary';
      throw new BadRequestException(`Lỗi upload ảnh Cloudinary: ${errMsg}`);
    }
  }

  /**
   * Xóa ảnh chứng minh tạm trên Cloudinary theo public_id (khi shipper hủy thao tác giao/lấy)
   */
  public static async deleteProofImage(publicId: string): Promise<{ result: string }> {
    const cleanPublicId = publicId.trim();
    if (!cleanPublicId || !cleanPublicId.startsWith('velocity/delivery-proofs/')) {
      throw new BadRequestException('publicId ảnh chứng minh không hợp lệ');
    }

    const { cloudName, apiKey, apiSecret } = this.getConfig();
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = this.buildSignature({ public_id: cleanPublicId, timestamp }, apiSecret);

    const form = new URLSearchParams({
      public_id: cleanPublicId,
      api_key: apiKey,
      timestamp: String(timestamp),
      signature,
    });

    try {
      const response = await axios.post(
        `https://api.cloudinary.com/v1_1/${cloudName}/image/destroy`,
        form.toString(),
        {
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          timeout: 15000,
        }
      );

      return {
        result: String(response.data?.result || 'ok'),
      };
    } catch (error: any) {
      if (error instanceof BadRequestException) throw error;
      const errMsg =
        error?.response?.data?.error?.message ||
        error?.message ||
        'Không thể xóa ảnh trên Cloudinary';
      throw new BadRequestException(`Lỗi xóa ảnh Cloudinary: ${errMsg}`);
    }
  }
}
