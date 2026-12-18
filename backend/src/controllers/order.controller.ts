import { Response, NextFunction } from 'express';
import { OrderService } from '../services/order.service';
import { PricingService } from '../services/pricing/pricing.service';
import { CloudinaryService } from '../services/cloudinary.service';
import { cratePackingService } from '../services/warehouse/crate-packing.service';
import { WarehouseMessages } from '../services/warehouse/warehouse-messages';
import { standardReturnService } from '../services/returns/standard-return.service';
import { RequestWithUser } from '../middlewares/auth.middleware';
import { prisma } from '../config/prisma';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnauthorizedException,
} from '../middlewares/error.middleware';

export class OrderController {
  private orderService = new OrderService();
  private pricingService = new PricingService();

  public create = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.user?.id!;
      const roles = req.user?.roles || [];
      const result = await this.orderService.createOrder(userId, roles, req.body);
      res.status(201).json({
        success: true,
        message: 'Tạo đơn hàng vận chuyển thành công',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public getAll = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.user?.id!;
      const roles = req.user?.roles || [];
      const result = await this.orderService.getOrders(userId, roles, req.query);
      res.status(200).json({
        success: true,
        message: 'Lấy danh sách đơn hàng thành công',
        data: result.orders,
        pagination: result.pagination,
      });
    } catch (error) {
      next(error);
    }
  };

  public getById = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.user?.id!;
      const roles = req.user?.roles || [];
      const result = await this.orderService.getOrderById(req.params.id, userId, roles);
      res.status(200).json({
        success: true,
        message: 'Lấy thông tin chi tiết đơn hàng thành công',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public getByCode = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user) {
        throw new UnauthorizedException('Yêu cầu xác thực tài khoản');
      }
      const { code } = req.params;
      const cleanCode = (code || '').trim();
      const baseCode = cleanCode.includes('-PKG-') ? cleanCode.split('-PKG-')[0] : cleanCode;

      const order = await prisma.order.findFirst({
        where: {
          OR: [
            { orderCode: cleanCode },
            { orderCode: baseCode },
            { package: { packageCode: cleanCode } },
            { package: { packageCode: baseCode } },
          ],
        },
        select: { id: true },
      });
      if (!order) {
        throw new NotFoundException('Không tìm thấy đơn hàng tương ứng');
      }
      const result = await this.orderService.getOrderById(order.id, req.user.id, req.user.roles);
      res.status(200).json({
        success: true,
        message: 'Lấy thông tin chi tiết đơn hàng thành công',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public bulkReadyForPickup = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.user?.id!;
      const roles = req.user?.roles || [];
      const orderIds = Array.isArray(req.body?.orderIds) ? req.body.orderIds : undefined;
      const result = await this.orderService.bulkReadyForPickup(userId, roles, { orderIds });
      res.status(200).json({
        success: true,
        message:
          result.updatedCount > 0
            ? `Đã chuyển ${result.updatedCount} đơn hàng sang Sẵn sàng lấy hàng`
            : 'Không có đơn Lấy tận nơi nào ở trạng thái Đã tạo đơn để cập nhật',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public updateStatus = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.user?.id!;
      const roles = req.user?.roles || [];
      const result = await this.orderService.updateStatus(req.params.id, req.body, userId, roles);
      res.status(200).json({
        success: true,
        message: 'Cập nhật trạng thái đơn hàng thành công',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public update = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.user?.id!;
      const roles = req.user?.roles || [];
      const result = await this.orderService.updateOrder(req.params.id, req.body, userId, roles);
      res.status(200).json({
        success: true,
        message: 'Cập nhật thông tin đơn hàng thành công',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public manualRefund = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.user?.id!;
      const roles = req.user?.roles || [];
      const result = await this.orderService.confirmManualRefund(req.params.id, req.body, userId, roles);
      res.status(200).json({
        success: true,
        message: 'Xác nhận hoàn tiền cước thủ công thành công',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public uploadProofPhoto = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      const idOrCode = req.params.id;
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idOrCode);
      const order = await prisma.order.findFirst({
        where: isUuid ? { id: idOrCode } : { orderCode: idOrCode },
        select: { id: true, orderCode: true },
      });

      if (!order) {
        throw new NotFoundException(`Không tìm thấy đơn hàng ${idOrCode}`);
      }

      const uploaded = await CloudinaryService.uploadProofImage(req.body.imageBase64, order.orderCode);
      res.status(200).json({
        success: true,
        message: 'Tải ảnh chứng minh lên Cloudinary thành công',
        data: uploaded,
      });
    } catch (error) {
      next(error);
    }
  };

  public deleteProofPhoto = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      const idOrCode = req.params.id;
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idOrCode);
      const order = await prisma.order.findFirst({
        where: isUuid ? { id: idOrCode } : { orderCode: idOrCode },
        select: { id: true, orderCode: true },
      });

      if (!order) {
        throw new NotFoundException(`Không tìm thấy đơn hàng ${idOrCode}`);
      }

      const publicId = String(req.body.publicId || '').trim();
      const fileUrl = req.body.fileUrl ? String(req.body.fileUrl).trim() : '';
      const safeOrderTag = order.orderCode.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || 'order';
      if (!publicId.startsWith(`velocity/delivery-proofs/proof_${safeOrderTag}_`)) {
        throw new BadRequestException('publicId ảnh không khớp với đơn hàng hiện tại');
      }

      const existingProof = await prisma.deliveryProof.findFirst({
        where: {
          routeStop: { orderId: order.id },
          OR: [
            { fileUrl: { contains: publicId } },
            ...(fileUrl ? [{ fileUrl }] : []),
          ],
        },
        select: { id: true },
      });
      if (existingProof) {
        throw new ConflictException('Ảnh này đã được lưu làm bằng chứng giao nhận của đơn, không thể xóa');
      }

      const deleted = await CloudinaryService.deleteProofImage(publicId);
      console.log(`[ProofPhoto] Deleted temp image for ${order.orderCode}: ${publicId} -> ${deleted.result}`);
      res.status(200).json({
        success: true,
        message: 'Đã xóa ảnh chứng minh tạm trên Cloudinary',
        data: deleted,
      });
    } catch (error) {
      next(error);
    }
  };

  public cancel = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.user?.id!;
      const roles = req.user?.roles || [];
      const result = await this.orderService.cancelOrder(req.params.id, userId, roles);
      res.status(200).json({
        success: true,
        message: 'Hủy đơn hàng thành công',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public pay = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.user?.id!;
      const roles = req.user?.roles || [];
      const { paymentMethod } = req.body;
      if (!paymentMethod) {
        res.status(400).json({ success: false, message: 'Vui lòng chọn phương thức thanh toán.' });
        return;
      }
      const result = await this.orderService.payOrder(req.params.id, paymentMethod, userId, roles);
      res.status(200).json({
        success: true,
        message: 'Thanh toán đơn hàng thành công!',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public calculatePricing = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      const {
        serviceCode,
        distanceKm,
        totalWeightKg,
        isFragile,
        codAmount,
        pickupWardCode,
        deliveryWardCode,
        pickupCoordinates,
        deliveryCoordinates,
      } = req.body;
      if (!serviceCode) {
        res.status(400).json({ success: false, message: 'Thiếu mã dịch vụ vận chuyển (serviceCode).' });
        return;
      }
      const result = await this.pricingService.calculatePrice(
        serviceCode,
        Number(distanceKm || 0),
        Number(totalWeightKg || 0),
        !!isFragile,
        Number(codAmount || 0),
        pickupWardCode,
        deliveryWardCode,
        pickupCoordinates,
        deliveryCoordinates
      );
      res.status(200).json({
        success: true,
        message: 'Tính cước phí thành công',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public assignZone = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      const code = req.body?.code || req.params?.code;
      const { zoneId, toteCode, facilityId, expectedRouteId, expectedRouteCode } = req.body || {};
      const userId = req.user?.id!;
      if (!code) {
        res.status(400).json({ success: false, message: 'Vui lòng quét hoặc nhập mã bưu kiện.' });
        return;
      }
      const result = await this.orderService.assignPackageToZone(
        code,
        zoneId,
        userId,
        toteCode,
        expectedRouteId || expectedRouteCode,
        facilityId
      );

      if (result.isException) {
        res.status(422).json({
          success: false,
          errorCode: 'PACKING_EXCEPTION',
          message: result.message,
          ...(result.details ? { details: result.details } : {}),
          data: result,
        });
        return;
      }

      res.status(200).json({
        success: true,
        message: result.instruction || WarehouseMessages.sortInstruction(result.shortCode),
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public getPackingExceptions = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.user?.id!;
      let facilityId = req.query.facilityId as string | undefined;
      const includeResolved = req.query.includeResolved === 'true' || req.query.includeResolved === '1';
      if (!facilityId) {
        const staff = await prisma.staff.findUnique({ where: { userId } });
        facilityId = staff?.assignedFacilityId || undefined;
      }
      const result = await cratePackingService.getPackingExceptions(facilityId, includeResolved);
      res.status(200).json({
        success: true,
        message: 'Lấy danh sách kiện hàng ngoại lệ thành công',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public resolvePackingException = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await cratePackingService.resolvePackingException(req.params.id);
      res.status(200).json({
        success: true,
        message: 'Đã đánh dấu ngoại lệ đã xử lý.',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public getFrozenCrateAlerts = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.user?.id!;
      let facilityId = req.query.facilityId as string | undefined;
      if (!facilityId) {
        const staff = await prisma.staff.findUnique({ where: { userId } });
        facilityId = staff?.assignedFacilityId || undefined;
      }
      const result = await cratePackingService.getFrozenCrateAlerts(facilityId, true);
      res.status(200).json({
        success: true,
        message: 'Lấy cảnh báo sọt Đông lạnh thành công',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public getSortingHistory = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.user?.id!;
      let facilityId = req.query.facilityId as string | undefined;
      if (!facilityId) {
        const staff = await prisma.staff.findUnique({ where: { userId } });
        facilityId = staff?.assignedFacilityId || undefined;
      }
      const result = await this.orderService.getSortingHistory(userId, facilityId);
      res.status(200).json({
        success: true,
        message: 'Lấy lịch sử phân loại bưu kiện thành công',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public getZoneTotes = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.user?.id!;
      let facilityId = req.query.facilityId as string | undefined;
      const includeLoaded = req.query.includeLoaded === 'true' || req.query.includeLoaded === '1';
      if (!facilityId) {
        const staff = await prisma.staff.findUnique({ where: { userId } });
        facilityId = staff?.assignedFacilityId || undefined;
      }
      const result = await this.orderService.getZoneTotes(facilityId, includeLoaded);
      res.status(200).json({
        success: true,
        message: 'Lấy danh sách sọt hàng theo phân khu thành công',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public getTotePackages = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { toteCode } = req.params;
      const viewerFacilityId =
        typeof req.query.facilityId === 'string' && req.query.facilityId.trim()
          ? req.query.facilityId.trim()
          : undefined;
      const result = await this.orderService.getTotePackages(toteCode, viewerFacilityId);
      res.status(200).json({
        success: true,
        message: 'Lấy danh sách bưu kiện trong sọt thành công',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public sealTote = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { toteCode } = req.body;
      const result = await this.orderService.sealToteBag(toteCode);
      res.status(200).json({
        success: true,
        message: result.message || WarehouseMessages.crateManualSealed(result.shortCode),
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  public sendStandardReturnOtp = async (req: RequestWithUser, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id } = req.params;
      const userId = req.user?.id!;
      const userRoles = req.user?.roles || [];
      const result = await standardReturnService.sendReturnPickupOtp({
        orderId: id,
        userId,
        userRoles,
      });
      res.status(200).json({
        success: true,
        message: `Đã gửi mã OTP nhận hàng hoàn về email ${result.maskedEmail}.`,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };
}
