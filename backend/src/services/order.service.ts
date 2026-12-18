import { prisma } from '../config/prisma';
import { GeocodingService } from './geocoding.service';
import { PricingService } from './pricing/pricing.service';
import { CreateOrderDto, ManualRefundOrderDto, UpdateOrderDto, UpdateOrderStatusDto } from '../dtos/order.dto';
import { BadRequestException, NotFoundException, ForbiddenException, ConflictException } from '../middlewares/error.middleware';
import { OrderStatus, PaymentStatus, CustomerAddressType, RouteStopStatus, RouteStopType, RouteStatus, DriverEmploymentStatus, Prisma, CodCollectionStatus, DeliveryResult, ShippingPaymentTiming, TransactionType, TransactionStatus, CashCollectionSource, ShipmentStatus, GatewayProvider, RefundStatus, StorageType as PrismaStorageType } from '@prisma/client';
import { resolveAddressDetails } from '../utils/address-resolver';
import { getTrackingGateway } from '../gateways/tracking.gateway';
import { clearRouteLiveGpsById } from './routing/routing.service';
import {
  computeFrozenCrateStatus,
  cratePackingService,
  FrozenCrateAlertItem,
  withDbRetry,
} from './warehouse/crate-packing.service';
import {
  extractShortToteCode,
  isValidStandardToteCode,
  resolveStorageType,
} from './warehouse/packing.engine';
import { STORAGE_TYPE_LABEL_VI, StorageType } from './warehouse/packing.types';
import { buildToteTransportInfo, TOTE_SHIPMENT_TRANSPORT_INCLUDE, ToteTransportInfo } from './warehouse/tote-transport-info.util';
import { formatWarehouseErrorMessage, WarehouseMessages } from './warehouse/warehouse-messages';
import { warehouseConfigService } from './warehouse/warehouse-config.service';
import { matchFacilityZoneByAdminHierarchy } from './warehouse/zone-matcher.util';
import { buildOrderRouteChecklist } from './routing/order_route_checklist.service';
import { standardReturnService } from './returns/standard-return.service';
import { resolveNearestPickupSlot, resolvePickupShiftInfo } from './routing/vrp.service';
import {
  evaluateDeliveryReturnHandover,
  evaluatePickupRouteHandover,
  extractDirectExpressOrderIds,
  isExpressReturnToSenderStop,
  isIncidentSkippedStop,
  isLastMileDeliveryStop,
  isLastMilePickupStop,
  PICKUP_WAITING_INITIAL_STATUSES,
  UNPICKED_BLOCKED_STATUSES,
} from '../utils/pickup-handover.util';
import { expressDispatchService } from './routing/express_dispatch.service';
import {
  canTransitionStandardReturnToReturned,
  resolveReturnRoutingTarget,
} from './returns/standard-return.util';
import { canPrepayShipping, hasPaymentLockedOrderEdit, resolveAndValidateShippingPaymentTiming } from '../utils/payment-eligibility';
import {
  assertImmutableCollectorDriverId,
  getActiveAssignedDriverId,
  isDriverAssignedToOrder,
} from '../utils/order-access.util';
import { matchFacilityByThreeTiers } from '../utils/facility-matcher.util';
import { getStaffFacilityScope } from '../utils/facility-scope.util';
import { resolveCashCollectionInput } from '../utils/payment-collection.util';
import {
  assertSafeForCashCollectionInTx,
  reconcilePendingZaloPayBeforeCash,
} from './payment/cash-guard.service';
import { enqueueOrderRefundIfApplicable } from './payment/refund-queue.service';
import {
  canReturnOrderFromDeliveryFailed,
  canStaffManualRefundOrder,
  computeExpressReturnFeeBreakdown,
  computeRefundableShippingSummary,
  EXPRESS_RETURN_STOP_PREFIX,
  isExpressReturnToSenderAddressSnapshot,
  isExpressServiceCode,
  MAX_MANDATORY_DELIVERY_ATTEMPTS,
  resolveManualRefundReasonCode,
} from '../utils/delivery-recovery.util';

const DEPARTED_FROM_OPEN_TOTE_ORDER_STATUSES: ReadonlySet<OrderStatus> = new Set([
  OrderStatus.OUT_FOR_DELIVERY,
  OrderStatus.IN_TRANSIT,
  OrderStatus.DELIVERED,
  OrderStatus.RETURNED,
  OrderStatus.COMPLETED,
  OrderStatus.CANCELLED,
]);

export class OrderService {
  private geocodingService = new GeocodingService();
  private pricingService = new PricingService();

  /**
   * Helper to retrieve customer ID by User ID
   */
  private async getCustomerIdByUserId(userId: string): Promise<string> {
    const customer = await prisma.customer.findUnique({
      where: { userId },
      include: { user: true },
    });
    if (!customer) {
      throw new BadRequestException('Không tìm thấy thông tin hồ sơ khách hàng liên kết với tài khoản này');
    }
    if (customer.user?.status === 'LOCKED') {
      throw new BadRequestException('Tài khoản của bạn đang bị khóa');
    }
    if (customer.user?.status === 'DISABLED') {
      throw new BadRequestException('Tài khoản của bạn đã bị vô hiệu hóa');
    }
    if (customer.user?.status !== 'ACTIVE') {
      throw new BadRequestException('Tài khoản của bạn đang không ở trạng thái hoạt động');
    }
    return customer.id;
  }

  /**
   * Build a full snapshot string (line1, ward, province) without duplicating administrative names.
   */
  private buildAddressSnapshot(line1: string, ward?: string | null, province?: string | null): string {
    const cleanLine1 = (line1 || '').trim();
    const parts: string[] = [];
    if (cleanLine1) parts.push(cleanLine1);

    const lowerLine1 = cleanLine1.toLowerCase();
    const cleanWard = ward?.trim();
    if (cleanWard && !lowerLine1.includes(cleanWard.toLowerCase())) {
      parts.push(cleanWard);
    }

    const cleanProvince = province?.trim();
    if (cleanProvince && !lowerLine1.includes(cleanProvince.toLowerCase())) {
      parts.push(cleanProvince);
    }

    return parts.join(', ');
  }

  /**
   * Resolve address record, coordinates, and full display snapshot for order pickup or delivery.
   */
  private async resolveOrderAddressSnapshot(params: {
    addressId?: string;
    addressDto?: any;
    customerIdForSavedLookup?: string;
    notFoundMsg: string;
    missingMsg: string;
  }): Promise<{ addressId: string; lat: number; lon: number; snapshot: string }> {
    if (params.addressId) {
      const addr = await prisma.address.findUnique({
        where: { id: params.addressId },
        include: { wardRelation: { include: { province: true } } },
      });
      if (!addr) throw new BadRequestException(params.notFoundMsg);

      const wardName = addr.wardRelation?.fullName || addr.wardRelation?.name;
      const provinceName = addr.wardRelation?.province?.fullName || addr.wardRelation?.province?.name;
      return {
        addressId: addr.id,
        lat: addr.latitude,
        lon: addr.longitude,
        snapshot: this.buildAddressSnapshot(addr.addressLine1, wardName, provinceName),
      };
    }

    if (!params.addressDto) {
      throw new BadRequestException(params.missingMsg);
    }

    const resolved = await resolveAddressDetails(params.addressDto);
    const cleanLine1 = params.addressDto.addressLine1.trim();

    if (params.customerIdForSavedLookup && resolved.wardCode) {
      const existingCustomerAddr = await prisma.customerAddress.findFirst({
        where: {
          customerId: params.customerIdForSavedLookup,
          address: {
            addressLine1: { equals: cleanLine1, mode: 'insensitive' },
            wardCode: resolved.wardCode,
          },
        },
        include: {
          address: {
            include: { wardRelation: { include: { province: true } } },
          },
        },
      });

      if (existingCustomerAddr?.address) {
        const addr = existingCustomerAddr.address;
        const wardName = resolved.ward || addr.wardRelation?.fullName || addr.wardRelation?.name;
        const provinceName = resolved.province || addr.wardRelation?.province?.fullName || addr.wardRelation?.province?.name;
        return {
          addressId: addr.id,
          lat: addr.latitude,
          lon: addr.longitude,
          snapshot: this.buildAddressSnapshot(addr.addressLine1, wardName, provinceName),
        };
      }
    }

    const existingAddress = resolved.wardCode
      ? await prisma.address.findFirst({
          where: {
            addressLine1: { equals: cleanLine1, mode: 'insensitive' },
            wardCode: resolved.wardCode,
          },
          include: { wardRelation: { include: { province: true } } },
        })
      : null;

    if (existingAddress) {
      const wardName = resolved.ward || existingAddress.wardRelation?.fullName || existingAddress.wardRelation?.name;
      const provinceName = resolved.province || existingAddress.wardRelation?.province?.fullName || existingAddress.wardRelation?.province?.name;
      return {
        addressId: existingAddress.id,
        lat: existingAddress.latitude,
        lon: existingAddress.longitude,
        snapshot: this.buildAddressSnapshot(existingAddress.addressLine1, wardName, provinceName),
      };
    }

    const fallbackFullAddr = this.buildAddressSnapshot(cleanLine1, resolved.ward, resolved.province);
    const geocoded = await this.geocodingService.geocode(fallbackFullAddr);
    const lat = params.addressDto.latitude ?? geocoded.latitude;
    const lon = params.addressDto.longitude ?? geocoded.longitude;
    const snapshot = geocoded.formattedAddress || fallbackFullAddr;

    const newAddr = await prisma.address.create({
      data: {
        addressLine1: cleanLine1,
        country: params.addressDto.country || 'Vietnam',
        latitude: lat,
        longitude: lon,
        wardCode: resolved.wardCode,
      },
    });

    return { addressId: newAddr.id, lat, lon, snapshot };
  }

  private async computeOrderLogisticsAndPricing(params: {
    serviceCode: string;
    pickupType?: string;
    pickupLat: number;
    pickupLon: number;
    pickupAddressId: string | null;
    deliveryLat: number;
    deliveryLon: number;
    deliveryAddressId: string | null;
    pickupAddressText?: string | null;
    deliveryAddressText?: string | null;
    codAmount: number;
    feePayer: any;
    shippingPaymentTiming?: ShippingPaymentTiming;
    packages: Array<{
      weight: number;
      length: number;
      width: number;
      height: number;
      isFragile?: boolean;
      temperatureRequirement?: string | null;
      storageType?: PrismaStorageType | StorageType | null;
      keepUpright?: boolean;
      placeOnTop?: boolean;
      description?: string | null;
      declaredValue?: number | null;
      requiredVehicleTypeId?: string | null;
    }>;
  }) {
    const resolvedShippingTiming = resolveAndValidateShippingPaymentTiming(
      params.feePayer,
      params.shippingPaymentTiming
    );

    const distanceKm = this.geocodingService.calculateDistance(
      params.pickupLat,
      params.pickupLon,
      params.deliveryLat,
      params.deliveryLon
    );

    const normalizedServiceCode = String(params.serviceCode || '').trim().toUpperCase();
    if (normalizedServiceCode === 'EXPRESS') {
      if (distanceKm > 20) {
        throw new BadRequestException(
          `Dịch vụ giao hàng Hỏa tốc chỉ hỗ trợ giao hàng trong phạm vi bán kính tối đa 20km. Khoảng cách hiện tại của bạn là ${distanceKm.toFixed(2)} km.`
        );
      }
      if (params.pickupType && String(params.pickupType).toUpperCase() === 'DROP_OFF') {
        throw new BadRequestException(
          'Dịch vụ Hỏa tốc 2h là giao thẳng tận nơi (Point-to-Point), chỉ hỗ trợ hình thức Shipper đến lấy hàng tận nơi (PICKUP), không áp dụng tự mang ra bưu cục (DROP_OFF).'
        );
      }
    }

    let totalRawWeight = 0;
    let totalChargeableWeight = 0;
    let isFragile = false;
    const resolvedPackages = params.packages.map((pkg) => {
      totalRawWeight += Number(pkg.weight || 0);
      const volumetricWeight = (pkg.length * pkg.width * pkg.height) / 5000;
      const chargeableWeight = Math.max(pkg.weight, volumetricWeight);
      totalChargeableWeight += chargeableWeight;

      const volume = (pkg.length * pkg.width * pkg.height) / 1000000;
      if (pkg.isFragile) isFragile = true;

      const resolvedStorage = resolveStorageType(
        {
          storageType: (pkg.storageType as StorageType | null | undefined) ?? null,
          isFragile: pkg.isFragile || false,
          temperatureRequirement: pkg.temperatureRequirement || null,
          placeOnTop: pkg.placeOnTop || false,
        },
        { serviceCode: params.serviceCode }
      );

      return {
        ...pkg,
        volume,
        isFragile: pkg.isFragile || false,
        keepUpright: pkg.keepUpright || false,
        storageType: resolvedStorage.storageType as PrismaStorageType,
        placeOnTop: resolvedStorage.placeOnTop,
      };
    });

    if (normalizedServiceCode === 'EXPRESS') {
      if (totalRawWeight > 30) {
        throw new BadRequestException(
          `Dịch vụ Hỏa tốc 2h vận chuyển bằng xe máy chuyên dụng chỉ hỗ trợ tổng khối lượng tối đa 30 kg (hiện tại: ${totalRawWeight.toFixed(2)} kg). Vui lòng chọn gói Giao Nhanh hoặc Hàng Cồng Kềnh.`
        );
      }
      if (resolvedPackages.some((p) => p.storageType === 'FROZEN')) {
        throw new BadRequestException(
          'Dịch vụ Hỏa tốc 2h bằng xe máy không hỗ trợ hàng Đông lạnh (FROZEN) do bắt buộc vận chuyển bằng xe tải lạnh chuyên dụng. Vui lòng chọn gói Chuỗi Cung Ứng Lạnh (COLD_CHAIN).'
        );
      }
    }

    const pickupAddrObj = params.pickupAddressId
      ? await prisma.address.findUnique({ where: { id: params.pickupAddressId } })
      : null;
    const deliveryAddrObj = params.deliveryAddressId
      ? await prisma.address.findUnique({ where: { id: params.deliveryAddressId } })
      : null;

    const pricing = await this.pricingService.calculatePrice(
      params.serviceCode,
      distanceKm,
      totalChargeableWeight,
      isFragile,
      params.codAmount || 0,
      pickupAddrObj?.wardCode || undefined,
      deliveryAddrObj?.wardCode || undefined,
      { lat: params.pickupLat, lng: params.pickupLon },
      { lat: params.deliveryLat, lng: params.deliveryLon }
    );

    const durationMin = Math.round(pricing.estimatedDeliveryHours * 60);
    const estDeliveryDate = pricing.estimatedDeliveryDate
      ? new Date(pricing.estimatedDeliveryDate)
      : new Date(Date.now() + 24 * 60 * 60 * 1000);

    const originFacilityId = await this.findNearestFacility(
      params.pickupLat,
      params.pickupLon,
      pickupAddrObj?.wardCode,
      params.pickupAddressText
    );
    const destinationFacilityId = await this.findNearestFacility(
      params.deliveryLat,
      params.deliveryLon,
      deliveryAddrObj?.wardCode,
      params.deliveryAddressText
    );

    const finalCodAmountVal = Number(params.codAmount || 0);
    const totalShippingFeeVal = Number(pricing.shippingFee || 0) + Number(pricing.insuranceFee || 0);
    const initialCodCollectionStatus =
      finalCodAmountVal > 0
        ? CodCollectionStatus.PENDING_COLLECTION
        : CodCollectionStatus.NOT_APPLICABLE;
    const initialShippingCollectionStatus =
      totalShippingFeeVal > 0 &&
      (resolvedShippingTiming === ShippingPaymentTiming.ON_PICKUP ||
        resolvedShippingTiming === ShippingPaymentTiming.ON_DELIVERY)
        ? CodCollectionStatus.PENDING_COLLECTION
        : CodCollectionStatus.NOT_APPLICABLE;

    return {
      resolvedShippingTiming,
      distanceKm,
      durationMin,
      estDeliveryDate,
      pricing,
      originFacilityId,
      destinationFacilityId,
      resolvedPackages,
      finalCodAmountVal,
      initialCodCollectionStatus,
      initialShippingCollectionStatus,
    };
  }

  /**
   * Create a single order (single-hub booking)
   */
  public async createOrder(creatorId: string, userRoles: string[], dto: CreateOrderDto) {
    let customerId = dto.customerId;

    // If the creator is a customer, enforce using their own customer profile
    if (userRoles.includes('CUSTOMER') && !userRoles.includes('ADMIN') && !userRoles.includes('STAFF')) {
      customerId = await this.getCustomerIdByUserId(creatorId);
    } else if (!customerId) {
      throw new BadRequestException('Trường customerId là bắt buộc đối với Nhân viên/Admin');
    }

    // Check if customer exists
    const customerWithUser = await prisma.customer.findFirst({
      where: { id: customerId, user: { status: 'ACTIVE' } },
    });
    if (!customerWithUser) {
      throw new NotFoundException('Không tìm thấy khách hàng');
    }

    // 1. Resolve Pickup Address
    const pickupResolved = await this.resolveOrderAddressSnapshot({
      addressId: dto.pickupAddressId,
      addressDto: dto.pickupAddress,
      customerIdForSavedLookup: customerWithUser.id,
      notFoundMsg: 'Địa chỉ lấy hàng không tồn tại',
      missingMsg: 'Vui lòng chọn hoặc điền địa chỉ lấy hàng',
    });
    const pickupLat = pickupResolved.lat;
    const pickupLon = pickupResolved.lon;
    const pickupAddrSnapshot = pickupResolved.snapshot;
    const resolvedPickupAddressId: string | null = pickupResolved.addressId;

    // 2. Resolve Delivery Address
    const deliveryResolved = await this.resolveOrderAddressSnapshot({
      addressId: dto.deliveryAddressId,
      addressDto: dto.deliveryAddress,
      notFoundMsg: 'Địa chỉ giao hàng không tồn tại',
      missingMsg: 'Vui lòng chọn hoặc điền địa chỉ giao hàng',
    });
    const deliveryLat = deliveryResolved.lat;
    const deliveryLon = deliveryResolved.lon;
    const deliveryAddrSnapshot = deliveryResolved.snapshot;
    const resolvedDeliveryAddressId: string | null = deliveryResolved.addressId;

    // 3. Snapshot sender and receiver contact names and phones
    let resolvedSenderName = '';
    let resolvedSenderPhone = '';
    if (dto.senderContact) {
      resolvedSenderName = dto.senderContact.fullName;
      resolvedSenderPhone = dto.senderContact.phone;
    }

    if (!resolvedSenderName) {
      resolvedSenderName = customerWithUser.fullName || 'Khách hàng';
      resolvedSenderPhone = customerWithUser.phone || '0000000000';
    }

    let resolvedReceiverName = '';
    let resolvedReceiverPhone = '';
    if (dto.receiverContact) {
      resolvedReceiverName = dto.receiverContact.fullName;
      resolvedReceiverPhone = dto.receiverContact.phone;
    }

    if (!resolvedReceiverName || !resolvedReceiverPhone) {
      throw new BadRequestException('Vui lòng cung cấp thông tin liên hệ của người nhận (tên và số điện thoại)');
    }

    // 4. Compute distance, pricing, facilities, package storage & payment timing via shared helper
    const computed = await this.computeOrderLogisticsAndPricing({
      serviceCode: dto.serviceCode,
      pickupType: dto.pickupType || 'PICKUP',
      pickupLat,
      pickupLon,
      pickupAddressId: resolvedPickupAddressId,
      pickupAddressText: pickupAddrSnapshot,
      deliveryLat,
      deliveryLon,
      deliveryAddressId: resolvedDeliveryAddressId,
      deliveryAddressText: deliveryAddrSnapshot,
      codAmount: dto.codAmount || 0,
      feePayer: dto.feePayer,
      shippingPaymentTiming: dto.shippingPaymentTiming,
      packages: dto.packages,
    });

    const {
      resolvedShippingTiming,
      distanceKm,
      durationMin,
      estDeliveryDate,
      pricing,
      originFacilityId,
      destinationFacilityId,
      resolvedPackages,
      finalCodAmountVal,
      initialCodCollectionStatus,
      initialShippingCollectionStatus,
    } = computed;

    // 5. Generate order code
    const count = await prisma.order.count();
    const orderCode = `ORD-${Date.now().toString().slice(-4)}${String(count + 1).padStart(6, '0')}`;

    // 6. Create Order in Transaction
    return await prisma.$transaction(async (tx) => {
      const order = await tx.order.create({
        data: {
          customerId,
          serviceId: pricing.serviceId,
          pickupAddressId: resolvedPickupAddressId,
          deliveryAddressId: resolvedDeliveryAddressId,
          orderCode,
          status: OrderStatus.CREATED,
          pickupType: dto.pickupType || 'PICKUP',
          scheduledPickupAt:
            (dto.pickupType || 'PICKUP') === 'DROP_OFF'
              ? null
              : dto.scheduledPickupAt
                ? new Date(dto.scheduledPickupAt)
                : null,
          originFacilityId,
          destinationFacilityId,

          // Address Snapshots
          pickupAddressText: pickupAddrSnapshot,
          pickupLatitude: pickupLat,
          pickupLongitude: pickupLon,

          deliveryAddressText: deliveryAddrSnapshot,
          deliveryLatitude: deliveryLat,
          deliveryLongitude: deliveryLon,
          receiverName: resolvedReceiverName,
          receiverPhone: resolvedReceiverPhone,

          estimatedShippingFee: pricing.shippingFee,
          estimatedInsuranceFee: pricing.insuranceFee,
          estimatedCodAmount: dto.codAmount || 0,
          estimatedDistance: distanceKm,
          estimatedDuration: durationMin,
          estimatedDeliveryDate: estDeliveryDate,
          createdBy: creatorId,
        },
      });

      // Create Package records
      let pkgSeq = 1;
      for (const pkg of resolvedPackages) {
        await tx.package.create({
          data: {
            orderId: order.id,
            packageCode: `${orderCode}-PKG-${String(pkgSeq++).padStart(2, '0')}`,
            weight: pkg.weight,
            length: pkg.length,
            width: pkg.width,
            height: pkg.height,
            volume: pkg.volume,
            isFragile: pkg.isFragile,
            temperatureRequirement: pkg.temperatureRequirement || null,
            storageType: pkg.storageType,
            keepUpright: pkg.keepUpright,
            placeOnTop: pkg.placeOnTop,
            requiredVehicleTypeId: pkg.requiredVehicleTypeId || null,
            description: pkg.description || null,
            declaredValue: pkg.declaredValue ? pkg.declaredValue : null,
          },
        });
      }

      await tx.orderPayment.create({
        data: {
          orderId: order.id,
          finalShippingFee: pricing.shippingFee,
          finalInsuranceFee: pricing.insuranceFee,
          finalCodAmount: finalCodAmountVal,
          feePayer: dto.feePayer,
          shippingPaymentTiming: resolvedShippingTiming,
          paymentMethod: dto.paymentMethod,
          paymentStatus: 'UNPAID',
          codCollectionStatus: initialCodCollectionStatus,
          shippingCollectionStatus: initialShippingCollectionStatus,
        },
      });

      // Create History log
      await tx.orderStatusHistory.create({
        data: {
          orderId: order.id,
          status: OrderStatus.CREATED,
          changedByUserId: creatorId,
          reason: 'Đơn hàng được khởi tạo thành công trên hệ thống',
        },
      });

      // Không tự động chèn/cập nhật vào Sổ địa chỉ khách hàng (customer_addresses) khi tạo đơn hàng (kể cả nhập Excel).
      // Chỉ lưu vào sổ địa chỉ khi người dùng chủ động nhấn "+ Thêm địa chỉ mới".

      // Fetch newly created order details to return
      const createdOrder = await tx.order.findUnique({
        where: { id: order.id },
        include: {
          customer: true,
          service: true,
          package: true,
          payment: true,
          statusHistory: true,
          pickupAddress: {
            include: {
              customerAddresses: true,
            },
          },
        },
      });

      return this.formatOrderWithSenderInfo(createdOrder);
    });
  }

  /**
   * Edit an order while still in CREATED status (before READY_FOR_PICKUP).
   * - Strictly blocks edits once status moves past CREATED or when RouteStop/WarehouseScan exists.
   * - When shipping/payment is already PAID/COLLECTED/REMITTED, allows ONLY contact edits (sender/receiver name/phone & package description) and blocks commercial/routing changes.
   * - Cancels pending ZaloPay transactions if shipping fee, COD, feePayer, timing or method changes.
   * - Recomputes facilities, pricing, storageType, and OrderPayment atomically under advisory locks.
   */
  public async updateOrder(idOrCode: string, dto: UpdateOrderDto, userId: string, userRoles: string[]) {
    const isUuid = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(idOrCode);
    const existing = await prisma.order.findFirst({
      where: isUuid
        ? { OR: [{ id: idOrCode }, { orderCode: idOrCode }] }
        : { orderCode: idOrCode },
      include: {
        customer: true,
        service: true,
        package: true,
        payment: true,
        pickupAddress: { include: { customerAddresses: true } },
        deliveryAddress: true,
      },
    });

    if (!existing) {
      throw new NotFoundException('Không tìm thấy đơn hàng');
    }

    if (userRoles.includes('CUSTOMER') && !userRoles.includes('ADMIN') && !userRoles.includes('STAFF')) {
      const custId = await this.getCustomerIdByUserId(userId);
      if (existing.customerId !== custId) {
        throw new ForbiddenException('Bạn không có quyền chỉnh sửa đơn hàng của người khác');
      }
    } else if (userRoles.includes('STAFF') && !userRoles.includes('ADMIN')) {
      if (existing.createdBy !== userId) {
        const staffProfile = await prisma.staff.findUnique({
          where: { userId },
          select: { assignedFacilityId: true },
        });
        if (!staffProfile?.assignedFacilityId || staffProfile.assignedFacilityId !== existing.originFacilityId) {
          throw new ForbiddenException('Bạn không có quyền chỉnh sửa đơn hàng không thuộc kho quản lý');
        }
      }
    }

    if (existing.status !== OrderStatus.CREATED) {
      throw new BadRequestException(
        'Chỉ có thể chỉnh sửa đơn hàng khi còn ở trạng thái Đã tạo đơn (trước khi chuyển sang Sẵn sàng lấy hàng).'
      );
    }

    if (dto.packages && dto.packages.length === 0) {
      throw new BadRequestException('Đơn hàng phải có ít nhất 1 kiện hàng');
    }

    // Resolve addresses OUTSIDE transaction so Goong geocoding never holds DB locks
    const hasPickupInput = Boolean(dto.pickupAddressId || dto.pickupAddress);
    const pickupResolved = hasPickupInput
      ? await this.resolveOrderAddressSnapshot({
          addressId: dto.pickupAddressId,
          addressDto: dto.pickupAddress,
          customerIdForSavedLookup: existing.customerId,
          notFoundMsg: 'Địa chỉ lấy hàng không tồn tại',
          missingMsg: 'Vui lòng chọn hoặc điền địa chỉ lấy hàng',
        })
      : {
          addressId: existing.pickupAddressId || '',
          lat: existing.pickupLatitude,
          lon: existing.pickupLongitude,
          snapshot: existing.pickupAddressText,
        };

    const hasDeliveryInput = Boolean(dto.deliveryAddressId || dto.deliveryAddress);
    const deliveryResolved = hasDeliveryInput
      ? await this.resolveOrderAddressSnapshot({
          addressId: dto.deliveryAddressId,
          addressDto: dto.deliveryAddress,
          notFoundMsg: 'Địa chỉ giao hàng không tồn tại',
          missingMsg: 'Vui lòng chọn hoặc điền địa chỉ giao hàng',
        })
      : {
          addressId: existing.deliveryAddressId || '',
          lat: existing.deliveryLatitude,
          lon: existing.deliveryLongitude,
          snapshot: existing.deliveryAddressText,
        };

    const nextServiceCode = (dto.serviceCode || existing.service.serviceCode).trim().toUpperCase();
    const existingFeePayer = existing.payment?.feePayer || 'SENDER';
    const nextFeePayer = (dto.feePayer || existingFeePayer) as any;
    const requestedTiming =
      dto.feePayer && dto.feePayer !== existingFeePayer && !dto.shippingPaymentTiming
        ? undefined
        : dto.shippingPaymentTiming ?? existing.payment?.shippingPaymentTiming;
    const nextPaymentMethod = (dto.paymentMethod || existing.payment?.paymentMethod || 'CASH') as any;
    const nextCodAmount =
      dto.codAmount !== undefined ? Number(dto.codAmount) : Number(existing.estimatedCodAmount || 0);
    const nextPickupType = dto.pickupType || existing.pickupType;
    const nextScheduledPickupAt =
      nextPickupType === 'DROP_OFF'
        ? null
        : dto.scheduledPickupAt !== undefined
          ? dto.scheduledPickupAt
            ? new Date(dto.scheduledPickupAt)
            : null
          : existing.scheduledPickupAt;

    const existingPkg = existing.package;
    const incomingPkg = dto.packages?.[0];
    const effectivePackages = [
      {
        weight: incomingPkg?.weight ?? Number(existingPkg?.weight || 1),
        length: incomingPkg?.length ?? Number(existingPkg?.length || 20),
        width: incomingPkg?.width ?? Number(existingPkg?.width || 15),
        height: incomingPkg?.height ?? Number(existingPkg?.height || 10),
        isFragile: incomingPkg?.isFragile ?? Boolean(existingPkg?.isFragile),
        temperatureRequirement:
          incomingPkg?.temperatureRequirement !== undefined
            ? incomingPkg.temperatureRequirement
            : existingPkg?.temperatureRequirement || null,
        storageType:
          incomingPkg?.storageType !== undefined
            ? incomingPkg.storageType
            : incomingPkg?.isFragile !== undefined && incomingPkg.isFragile !== Boolean(existingPkg?.isFragile)
              ? null
              : nextServiceCode !== existing.service.serviceCode.toUpperCase() &&
                  (nextServiceCode === 'COLD_CHAIN' || existing.service.serviceCode.toUpperCase() === 'COLD_CHAIN')
                ? null
                : existingPkg?.storageType ?? null,
        keepUpright: incomingPkg?.keepUpright ?? Boolean(existingPkg?.keepUpright),
        placeOnTop: incomingPkg?.placeOnTop ?? Boolean(existingPkg?.placeOnTop),
        description:
          incomingPkg?.description !== undefined
            ? incomingPkg.description
            : existingPkg?.description || null,
        declaredValue:
          incomingPkg?.declaredValue !== undefined
            ? incomingPkg.declaredValue
            : existingPkg?.declaredValue != null
              ? Number(existingPkg.declaredValue)
              : null,
        requiredVehicleTypeId: incomingPkg?.requiredVehicleTypeId ?? existingPkg?.requiredVehicleTypeId ?? null,
      },
    ];

    const computed = await this.computeOrderLogisticsAndPricing({
      serviceCode: nextServiceCode,
      pickupType: nextPickupType,
      pickupLat: pickupResolved.lat,
      pickupLon: pickupResolved.lon,
      pickupAddressId: pickupResolved.addressId || null,
      pickupAddressText: pickupResolved.snapshot,
      deliveryLat: deliveryResolved.lat,
      deliveryLon: deliveryResolved.lon,
      deliveryAddressId: deliveryResolved.addressId || null,
      deliveryAddressText: deliveryResolved.snapshot,
      codAmount: nextCodAmount,
      feePayer: nextFeePayer,
      shippingPaymentTiming: requestedTiming,
      packages: effectivePackages,
    });

    return await prisma.$transaction(async (tx) => {
      // Lock order row to serialize concurrent optimizeRoutesForFacility / updateStatus / updateOrder
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${existing.id}))`;

      const freshOrder = await tx.order.findUnique({
        where: { id: existing.id },
        include: {
          service: true,
          package: {
            include: {
              warehouseScans: { take: 1, select: { id: true } },
              shipmentPackages: { take: 1, select: { id: true } },
            },
          },
          payment: true,
          routeStops: {
            where: { status: { in: [RouteStopStatus.PENDING, RouteStopStatus.ARRIVED] } },
            select: { id: true },
          },
        },
      });

      if (!freshOrder) {
        throw new NotFoundException('Không tìm thấy đơn hàng');
      }

      if (freshOrder.status !== OrderStatus.CREATED) {
        throw new BadRequestException(
          'Đơn hàng vừa chuyển trạng thái và không còn ở Đã tạo đơn để chỉnh sửa.'
        );
      }

      if (
        freshOrder.routeStops.length > 0 ||
        (freshOrder.package?.warehouseScans?.length ?? 0) > 0 ||
        (freshOrder.package?.shipmentPackages?.length ?? 0) > 0
      ) {
        throw new BadRequestException(
          'Đơn hàng đã được điều phối hoặc ghi nhận tại kho, không thể chỉnh sửa.'
        );
      }

      if (freshOrder.payment) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${freshOrder.payment.id}))`;
      }

      const freshPayment = freshOrder.payment
        ? await tx.orderPayment.findUnique({ where: { id: freshOrder.payment.id } })
        : null;

      const paymentLocked = hasPaymentLockedOrderEdit(freshPayment);

      const resolvedReceiverName = dto.receiverContact?.fullName?.trim() || freshOrder.receiverName;
      const resolvedReceiverPhone =
        dto.receiverContact?.phone?.trim() || freshOrder.receiverPhone;

      const matchingCustAddr = existing.pickupAddress?.customerAddresses?.find(
        (ca: any) => ca.customerId === existing.customerId
      );
      const resolvedSenderName =
        dto.senderContact?.fullName?.trim() ||
        matchingCustAddr?.contactName ||
        existing.customer?.fullName ||
        'Khách hàng';
      const resolvedSenderPhone =
        dto.senderContact?.phone?.trim() ||
        matchingCustAddr?.contactPhone ||
        existing.customer?.phone ||
        '0000000000';

      if (paymentLocked) {
        const normStr = (s?: string | null) => (s || '').trim().toLowerCase().replace(/\s+/g, ' ');
        const coordChanged = (a: number, b: number) => Math.abs(a - b) > 0.0001;
        const numChanged = (a?: number | null, b?: number | null) =>
          Math.abs(Number(a || 0) - Number(b || 0)) > 0.01;

        const pickupChanged =
          hasPickupInput &&
          ((pickupResolved.addressId && pickupResolved.addressId !== freshOrder.pickupAddressId) ||
            normStr(pickupResolved.snapshot) !== normStr(freshOrder.pickupAddressText) ||
            coordChanged(pickupResolved.lat, freshOrder.pickupLatitude) ||
            coordChanged(pickupResolved.lon, freshOrder.pickupLongitude));

        const deliveryChanged =
          hasDeliveryInput &&
          ((deliveryResolved.addressId && deliveryResolved.addressId !== freshOrder.deliveryAddressId) ||
            normStr(deliveryResolved.snapshot) !== normStr(freshOrder.deliveryAddressText) ||
            coordChanged(deliveryResolved.lat, freshOrder.deliveryLatitude) ||
            coordChanged(deliveryResolved.lon, freshOrder.deliveryLongitude));

        const freshSchedMs = freshOrder.scheduledPickupAt ? freshOrder.scheduledPickupAt.getTime() : null;
        const nextSchedMs = nextScheduledPickupAt ? nextScheduledPickupAt.getTime() : null;

        const freshPkg = freshOrder.package;
        const nextPkg = computed.resolvedPackages[0];
        const pkgSpecChanged = Boolean(
          freshPkg &&
            (numChanged(nextPkg.weight, Number(freshPkg.weight)) ||
              numChanged(nextPkg.length, Number(freshPkg.length)) ||
              numChanged(nextPkg.width, Number(freshPkg.width)) ||
              numChanged(nextPkg.height, Number(freshPkg.height)) ||
              nextPkg.isFragile !== Boolean(freshPkg.isFragile) ||
              nextPkg.storageType !== (freshPkg.storageType || 'NORMAL') ||
              nextPkg.keepUpright !== Boolean(freshPkg.keepUpright) ||
              normStr(nextPkg.temperatureRequirement) !== normStr(freshPkg.temperatureRequirement) ||
              numChanged(nextPkg.declaredValue, freshPkg.declaredValue ? Number(freshPkg.declaredValue) : 0))
        );

        const commercialChanged = Boolean(
          pickupChanged ||
            deliveryChanged ||
            nextServiceCode !== freshOrder.service.serviceCode.toUpperCase() ||
            nextPickupType !== freshOrder.pickupType ||
            freshSchedMs !== nextSchedMs ||
            (freshPayment && nextFeePayer !== freshPayment.feePayer) ||
            (freshPayment && computed.resolvedShippingTiming !== freshPayment.shippingPaymentTiming) ||
            (freshPayment && nextPaymentMethod !== freshPayment.paymentMethod) ||
            numChanged(nextCodAmount, Number(freshOrder.estimatedCodAmount)) ||
            pkgSpecChanged
        );

        if (commercialChanged) {
          throw new BadRequestException(
            'Đơn hàng đã thanh toán cước hoặc đã thu tiền, chỉ cho phép chỉnh sửa tên/SĐT người gửi và người nhận.'
          );
        }

        await tx.order.update({
          where: { id: freshOrder.id },
          data: {
            receiverName: resolvedReceiverName,
            receiverPhone: resolvedReceiverPhone,
            updatedBy: userId,
          },
        });

        if (freshPkg && incomingPkg?.description !== undefined) {
          await tx.package.update({
            where: { id: freshPkg.id },
            data: { description: incomingPkg.description || null },
          });
        }

        await tx.orderStatusHistory.create({
          data: {
            orderId: freshOrder.id,
            status: OrderStatus.CREATED,
            changedByUserId: userId,
            reason: 'Cập nhật thông tin liên hệ người gửi/người nhận (đơn đã thanh toán cước)',
          },
        });
      } else {
        const feeChanged =
          !freshPayment ||
          Math.abs(Number(freshPayment.finalShippingFee) - Number(computed.pricing.shippingFee)) > 0.01 ||
          Math.abs(Number(freshPayment.finalInsuranceFee) - Number(computed.pricing.insuranceFee)) > 0.01 ||
          Math.abs(Number(freshPayment.finalCodAmount) - computed.finalCodAmountVal) > 0.01 ||
          freshPayment.feePayer !== nextFeePayer ||
          freshPayment.shippingPaymentTiming !== computed.resolvedShippingTiming ||
          freshPayment.paymentMethod !== nextPaymentMethod;

        if (freshPayment && feeChanged) {
          await tx.paymentTransaction.updateMany({
            where: {
              orderPaymentId: freshPayment.id,
              transactionStatus: TransactionStatus.PENDING,
            },
            data: {
              transactionStatus: TransactionStatus.CANCELLED,
              failureCode: 'ORDER_UPDATED',
              failureMessage: 'Giao dịch chờ bị hủy do khách hàng chỉnh sửa đơn hàng',
            },
          });
        }

        await tx.order.update({
          where: { id: freshOrder.id },
          data: {
            serviceId: computed.pricing.serviceId,
            pickupAddressId: pickupResolved.addressId || null,
            deliveryAddressId: deliveryResolved.addressId || null,
            pickupType: nextPickupType,
            scheduledPickupAt: nextScheduledPickupAt,
            originFacilityId: computed.originFacilityId,
            destinationFacilityId: computed.destinationFacilityId,
            pickupAddressText: pickupResolved.snapshot,
            pickupLatitude: pickupResolved.lat,
            pickupLongitude: pickupResolved.lon,
            deliveryAddressText: deliveryResolved.snapshot,
            deliveryLatitude: deliveryResolved.lat,
            deliveryLongitude: deliveryResolved.lon,
            receiverName: resolvedReceiverName,
            receiverPhone: resolvedReceiverPhone,
            estimatedShippingFee: computed.pricing.shippingFee,
            estimatedInsuranceFee: computed.pricing.insuranceFee,
            estimatedCodAmount: nextCodAmount,
            estimatedDistance: computed.distanceKm,
            estimatedDuration: computed.durationMin,
            estimatedDeliveryDate: computed.estDeliveryDate,
            updatedBy: userId,
          },
        });

        const nextPkg = computed.resolvedPackages[0];
        if (freshOrder.package) {
          await tx.package.update({
            where: { id: freshOrder.package.id },
            data: {
              weight: nextPkg.weight,
              length: nextPkg.length,
              width: nextPkg.width,
              height: nextPkg.height,
              volume: nextPkg.volume,
              isFragile: nextPkg.isFragile,
              temperatureRequirement: nextPkg.temperatureRequirement || null,
              storageType: nextPkg.storageType,
              keepUpright: nextPkg.keepUpright,
              placeOnTop: nextPkg.placeOnTop,
              requiredVehicleTypeId: nextPkg.requiredVehicleTypeId || null,
              description: nextPkg.description || null,
              declaredValue: nextPkg.declaredValue ? nextPkg.declaredValue : null,
            },
          });
        }

        if (freshPayment) {
          await tx.orderPayment.update({
            where: { id: freshPayment.id },
            data: {
              finalShippingFee: computed.pricing.shippingFee,
              finalInsuranceFee: computed.pricing.insuranceFee,
              finalCodAmount: computed.finalCodAmountVal,
              feePayer: nextFeePayer,
              shippingPaymentTiming: computed.resolvedShippingTiming,
              paymentMethod: nextPaymentMethod,
              codCollectionStatus: computed.initialCodCollectionStatus,
              shippingCollectionStatus: computed.initialShippingCollectionStatus,
            },
          });
        }

        await tx.orderStatusHistory.create({
          data: {
            orderId: freshOrder.id,
            status: OrderStatus.CREATED,
            changedByUserId: userId,
            reason: 'Cập nhật thông tin đơn hàng trước khi lấy hàng',
          },
        });
      }

      const updatedOrder = await tx.order.findUnique({
        where: { id: freshOrder.id },
        include: {
          customer: true,
          service: true,
          package: true,
          payment: true,
          statusHistory: true,
          pickupAddress: { include: { customerAddresses: true } },
          deliveryAddress: true,
        },
      });

      return this.formatOrderWithSenderInfo(updatedOrder);
    });
  }

  /**
   * Get list of orders
   */
  public async getOrders(
    userId: string,
    userRoles: string[],
    query: {
      page?: string;
      limit?: string;
      search?: string;
      status?: OrderStatus;
      facilityId?: string;
      shippingPaymentStatus?: PaymentStatus | string;
    }
  ) {
    const rawShippingPaymentStatus =
      typeof query.shippingPaymentStatus === 'string'
        ? query.shippingPaymentStatus.trim().toUpperCase()
        : '';
    let validShippingPaymentStatus: PaymentStatus | undefined;
    if (rawShippingPaymentStatus) {
      const allowedPaymentStatuses = Object.values(PaymentStatus) as string[];
      if (!allowedPaymentStatuses.includes(rawShippingPaymentStatus)) {
        throw new BadRequestException(
          'Giá trị lọc trạng thái thanh toán cước không hợp lệ.',
          undefined,
          'INVALID_SHIPPING_PAYMENT_STATUS_FILTER'
        );
      }
      validShippingPaymentStatus = rawShippingPaymentStatus as PaymentStatus;
    }

    const page = parseInt(query.page || '1', 10);
    const limit = parseInt(query.limit || '10', 10);
    const skip = (page - 1) * limit;

    const where: any = {};
    const andConditions: any[] = [];

    // If customer, only show their own orders
    if (userRoles.includes('CUSTOMER') && !userRoles.includes('ADMIN') && !userRoles.includes('STAFF')) {
      const customerId = await this.getCustomerIdByUserId(userId);
      andConditions.push({ customerId });
    }

    const isAdmin = userRoles.includes('ADMIN');
    const isStaffOnly = userRoles.includes('STAFF') && !isAdmin;

    // Determine targetFacilityId for filtering
    let targetFacilityId: string | undefined = undefined;
    const requestedFacilityId =
      typeof query.facilityId === 'string' && query.facilityId.trim() !== '' && query.facilityId.trim() !== 'ALL'
        ? query.facilityId.trim()
        : undefined;

    if (isStaffOnly) {
      const staffScope = await getStaffFacilityScope(userId);
      if (requestedFacilityId) {
        if (!staffScope.allowedFacilityIds.includes(requestedFacilityId)) {
          throw new ForbiddenException(
            'Bạn không có quyền xem danh sách đơn hàng của bưu cục khác.',
            'ORDER_FACILITY_ACCESS_DENIED'
          );
        }
        targetFacilityId = requestedFacilityId;
      } else if (staffScope.assignedFacilityId) {
        targetFacilityId = staffScope.assignedFacilityId;
      } else if (staffScope.allowedFacilityIds.length > 0) {
        targetFacilityId = staffScope.allowedFacilityIds[0];
      } else {
        // If staff has no facility assigned/managed, restrict to orders created by them
        andConditions.push({ createdBy: userId });
      }
    } else if (requestedFacilityId) {
      targetFacilityId = requestedFacilityId;
    }

    const filterScope = ((query as any).filterScope as string) || (isStaffOnly ? 'CURRENT' : 'ALL');
    const rawDriverId =
      typeof (query as any).driverId === 'string' ? (query as any).driverId.trim() : '';
    const hasDriverFilter = rawDriverId.length > 0 && !userRoles.includes('CUSTOMER');

    // Chỉ các trạng thái hàng THỰC SỰ ĐANG NẰM VẬT LÝ TRONG KHO (loại trừ CREATED / READY_FOR_PICKUP / PICKUP_ASSIGNED / PICKING / PICK_FAILED / PICKED_UP chưa nhập kho)
    const atFacilityStatuses = [
      OrderStatus.ARRIVED_ORIGIN_FACILITY,
      OrderStatus.AT_HUB,
      OrderStatus.READY_FOR_DISPATCH,
    ];

    const notOnActiveFailedDeliveryRoute = {
      none: {
        stopType: RouteStopType.DELIVERY,
        facilityId: null,
        status: RouteStopStatus.FAILED,
        route: {
          status: RouteStatus.IN_PROGRESS,
        },
      },
    };

    // Apply facilityId filter if specified/determined
    if (targetFacilityId) {
      const facilityOrConditions: any[] = [];

      if (query.status === OrderStatus.PICK_FAILED) {
        // Lấy hàng thất bại là nghiệp vụ tại bưu cục lấy hàng gốc -> tuyệt đối không lộ sang kho đích/trung chuyển
        facilityOrConditions.push({ originFacilityId: targetFacilityId });
      } else if (filterScope === 'CURRENT' && !hasDriverFilter) {
        // Chỉ lấy các đơn hàng THỰC SỰ ĐANG CÓ MẶT VẬT LÝ TẠI KHO (đã nhập kho, chưa xuất đi giao hay trung chuyển)
        facilityOrConditions.push({
          package: { currentFacilityId: targetFacilityId },
          status: { in: atFacilityStatuses },
        });
        facilityOrConditions.push({
          package: { currentFacilityId: targetFacilityId },
          status: OrderStatus.DELIVERY_FAILED,
          routeStops: notOnActiveFailedDeliveryRoute,
        });
        facilityOrConditions.push({
          package: {
            currentFacilityId: targetFacilityId,
            shipmentPackages: {
              none: {
                shipment: {
                  status: ShipmentStatus.IN_TRANSIT,
                },
              },
            },
          },
          status: OrderStatus.RETURNING,
          routeStops: notOnActiveFailedDeliveryRoute,
        });
      } else {
        // TẤT CẢ LỊCH SỬ ĐƠN KHO (hoặc khi đang lọc theo tài xế lấy/giao): Xuất phát từ kho này, đến kho này (loại trừ PICK_FAILED của kho gửi khác), hoặc từng trung chuyển qua kho này
        facilityOrConditions.push({ originFacilityId: targetFacilityId });
        facilityOrConditions.push({
          destinationFacilityId: targetFacilityId,
          status: { not: OrderStatus.PICK_FAILED },
        });
        facilityOrConditions.push({
          package: { currentFacilityId: targetFacilityId },
          status: { not: OrderStatus.PICK_FAILED },
        });
        facilityOrConditions.push({
          package: {
            warehouseScans: {
              some: { facilityId: targetFacilityId },
            },
          },
        });
      }

      andConditions.push({
        OR: facilityOrConditions,
      });
    } else if (filterScope === 'CURRENT' && !hasDriverFilter) {
      // CUSTOMER hoặc ADMIN chọn "Tất cả kho bãi": áp dụng cùng chuẩn hàng đang ở trong kho
      andConditions.push({
        OR: [
          {
            status: { in: atFacilityStatuses },
          },
          {
            status: OrderStatus.DELIVERY_FAILED,
            routeStops: notOnActiveFailedDeliveryRoute,
          },
          {
            status: OrderStatus.RETURNING,
            NOT: {
              package: {
                shipmentPackages: {
                  some: {
                    shipment: {
                      status: ShipmentStatus.IN_TRANSIT,
                    },
                  },
                },
              },
            },
            routeStops: notOnActiveFailedDeliveryRoute,
          },
        ],
      });
    }

    if (hasDriverFilter) {
      const routeStatusFilter =
        filterScope === 'CURRENT'
          ? { in: [RouteStatus.PLANNED, RouteStatus.ASSIGNED, RouteStatus.IN_PROGRESS] }
          : undefined;
      andConditions.push({
        routeStops: {
          some: {
            status: { notIn: [RouteStopStatus.FAILED, RouteStopStatus.SKIPPED] },
            route: {
              ...(routeStatusFilter ? { status: routeStatusFilter } : {}),
              driverVehicleAssignment:
                rawDriverId === 'ASSIGNED'
                  ? { isNot: null }
                  : { is: { driverId: rawDriverId } },
            },
          },
        },
      });
    }

    if (query.search) {
      andConditions.push({
        OR: [
          { orderCode: { contains: query.search, mode: 'insensitive' } },
          { pickupAddressText: { contains: query.search, mode: 'insensitive' } },
          { deliveryAddressText: { contains: query.search, mode: 'insensitive' } },
        ]
      });
    }

    if (query.status) {
      andConditions.push({ status: query.status });
    }

    if (validShippingPaymentStatus) {
      andConditions.push({
        payment: {
          is: { shippingPaymentStatus: validShippingPaymentStatus },
        },
      });
    }

    if (andConditions.length > 0) {
      where.AND = andConditions;
    }

    const [total, orders] = await prisma.$transaction([
      prisma.order.count({ where }),
      prisma.order.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          customer: true,
          service: true,
          package: true,
          payment: {
            include: {
              transactions: {
                include: {
                  refunds: true,
                },
              },
            },
          },
          originFacility: true,
          destinationFacility: true,
          pickupAddress: {
            include: {
              customerAddresses: true,
            },
          },
        },
      }),
    ]);

    const formattedOrders = orders.map((o) => this.formatOrderWithSenderInfo(o));

    return {
      orders: formattedOrders,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  /**
   * Helper to format order output by JOINing customer_addresses for senderName & senderPhone
   */
  private formatOrderWithSenderInfo(order: any) {
    if (!order) return order;
    const matchingCustAddr = order.pickupAddress?.customerAddresses?.find(
      (ca: any) => ca.customerId === order.customerId
    );
    const senderName = matchingCustAddr?.contactName || order.customer?.fullName || 'Người gửi';
    const senderPhone = matchingCustAddr?.contactPhone || order.customer?.phone || 'N/A';

    const refundSummary = computeRefundableShippingSummary(order.payment);
    const hasPendingNeedRefundFlag = Boolean(
      order.payment?.transactions?.some(
        (t: any) => t.failureCode === 'NEED_REFUND' || t.failureCode === 'NEED_CASH_REFUND'
      )
    );

    return {
      ...order,
      senderName,
      senderPhone,
      canPrepayShipping: canPrepayShipping(order),
      collectedShippingAmount: refundSummary.collectedShippingAmount,
      refundedShippingAmount: refundSummary.refundedOrPendingAmount,
      refundableShippingAmount: refundSummary.refundableShippingAmount,
      hasSuccessfulRefund: refundSummary.hasSuccessfulRefund,
      hasPendingRefund: refundSummary.hasPendingRefund,
      hasPendingNeedRefundFlag,
      isPaymentLockedForEdit: hasPaymentLockedOrderEdit(order.payment),
    };
  }

  /**
   * Get order detail by ID
   */
  public async getOrderById(idOrCode: string, userId: string, userRoles: string[]) {
    const isUuid = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(idOrCode);

    const order = await prisma.order.findFirst({
      where: isUuid
        ? { OR: [{ id: idOrCode }, { orderCode: idOrCode }, { package: { id: idOrCode } }] }
        : {
          OR: [
            { orderCode: idOrCode },
            { package: { packageCode: idOrCode } },
          ],
        },
      include: {
        customer: true,
        service: true,
        package: {
          include: {
            currentFacility: {
              include: {
                facilityType: true,
                address: {
                  include: {
                    wardRelation: {
                      include: {
                        province: {
                          include: {
                            administrativeRegion: true,
                          },
                        },
                      },
                    },
                  },
                },
                parentFacility: {
                  include: {
                    facilityType: true,
                    parentFacility: {
                      include: {
                        facilityType: true,
                      },
                    },
                  },
                },
              },
            },
            warehouseScans: {
              orderBy: { scannedAt: 'desc' },
              take: 10,
              include: {
                facility: {
                  include: {
                    facilityType: true,
                    address: {
                      include: {
                        wardRelation: {
                          include: {
                            province: {
                              include: {
                                administrativeRegion: true,
                              },
                            },
                          },
                        },
                      },
                    },
                    parentFacility: {
                      include: {
                        facilityType: true,
                        parentFacility: {
                          include: {
                            facilityType: true,
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        payment: {
          include: {
            transactions: {
              include: {
                refunds: true,
              },
            },
          },
        },
        originFacility: {
          include: {
            facilityType: true,
            parentFacility: {
              include: {
                facilityType: true,
                parentFacility: {
                  include: {
                    facilityType: true,
                  },
                },
              },
            },
            province: {
              include: {
                administrativeRegion: true,
              },
            },
            address: {
              include: {
                wardRelation: {
                  include: {
                    province: {
                      include: {
                        administrativeRegion: true,
                      },
                    },
                  },
                },
              },
            },
          },
        },
        destinationFacility: {
          include: {
            facilityType: true,
            parentFacility: {
              include: {
                facilityType: true,
                parentFacility: {
                  include: {
                    facilityType: true,
                  },
                },
              },
            },
            province: {
              include: {
                administrativeRegion: true,
              },
            },
            address: {
              include: {
                wardRelation: {
                  include: {
                    province: {
                      include: {
                        administrativeRegion: true,
                      },
                    },
                  },
                },
              },
            },
          },
        },
        pickupAddress: {
          include: {
            customerAddresses: true,
            wardRelation: {
              include: {
                province: {
                  include: {
                    administrativeRegion: true,
                  },
                },
              },
            },
          },
        },
        deliveryAddress: {
          include: {
            wardRelation: {
              include: {
                province: {
                  include: {
                    administrativeRegion: true,
                  },
                },
              },
            },
          },
        },
        statusHistory: {
          orderBy: { createdAt: 'asc' },
          include: {
            changedBy: {
              select: {
                username: true,
                staff: {
                  select: {
                    fullName: true,
                  },
                },
                customer: {
                  select: {
                    fullName: true,
                  },
                },
              },
            },
          },
        },
        routeStops: {
          orderBy: { sequence: 'asc' },
          select: {
            id: true,
            status: true,
            stopType: true,
            addressSnapshot: true,
            deliveryProof: {
              select: {
                fileUrl: true,
              },
            },
            route: {
              select: {
                id: true,
                routeCode: true,
                status: true,
                driverVehicleAssignment: {
                  select: {
                    driver: {
                      select: {
                        id: true,
                        fullName: true,
                        phone: true,
                      },
                    },
                    vehicle: {
                      select: {
                        plateNumber: true,
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!order) {
      throw new NotFoundException('Không tìm thấy đơn hàng');
    }

    // Verify ownership
    if (userRoles.includes('CUSTOMER') && !userRoles.includes('ADMIN') && !userRoles.includes('STAFF')) {
      const customerId = await this.getCustomerIdByUserId(userId);
      if (order.customerId !== customerId) {
        throw new ForbiddenException('Bạn không có quyền xem chi tiết đơn hàng này');
      }
    }

    if (userRoles.includes('STAFF') && !userRoles.includes('ADMIN')) {
      if (order.createdBy !== userId) {
        const staffProfile = await prisma.staff.findUnique({
          where: { userId },
          select: { assignedFacilityId: true },
        });
        const facilityId = staffProfile?.assignedFacilityId;

        if (!facilityId) {
          throw new ForbiddenException('Bạn không có quyền xem chi tiết đơn hàng này do chưa được gán kho');
        }

        const hasScan = await prisma.warehouseScan.findFirst({
          where: {
            facilityId,
            package: {
              orderId: order.id,
            },
          },
        });

        const hasRouteStop = await prisma.routeStop.findFirst({
          where: {
            facilityId,
            shipment: {
              shipmentPackages: {
                some: {
                  package: {
                    orderId: order.id,
                  },
                },
              },
            },
          },
        });

        const isAssignedToStaffFacility = order.originFacilityId === facilityId || order.destinationFacilityId === facilityId;

        if (!hasScan && !hasRouteStop && !isAssignedToStaffFacility) {
          throw new ForbiddenException('Bạn không có quyền xem chi tiết đơn hàng không thuộc kho quản lý của bạn');
        }
      }
    }

    let routeChecklist: any[] = [];
    try {
      routeChecklist = await buildOrderRouteChecklist(order);
    } catch (err) {
      console.warn('⚠️ [OrderService] Không thể dựng routeChecklist:', err);
    }

    let activeExpressDriver: {
      driverId?: string | null;
      driverName: string;
      driverPhone?: string | null;
      vehiclePlate?: string | null;
      routeCode?: string | null;
      routeStatus?: string | null;
      isReturnToSenderStop?: boolean;
    } | null = null;

    const isExpressDetail = isExpressServiceCode(order.service?.serviceCode);
    if (isExpressDetail) {
      const activeStops = Array.isArray(order.routeStops) ? order.routeStops : [];
      const activeStop = [...activeStops]
        .reverse()
        .find(
          (st: any) =>
            st?.status !== RouteStopStatus.FAILED &&
            st?.status !== RouteStopStatus.SKIPPED &&
            st?.route &&
            (st.route.status === RouteStatus.PLANNED ||
              st.route.status === RouteStatus.ASSIGNED ||
              st.route.status === RouteStatus.IN_PROGRESS)
        );
      const drv = activeStop?.route?.driverVehicleAssignment?.driver;
      const veh = activeStop?.route?.driverVehicleAssignment?.vehicle;
      if (activeStop && drv?.fullName) {
        activeExpressDriver = {
          driverId: drv.id || null,
          driverName: drv.fullName,
          driverPhone: drv.phone || null,
          vehiclePlate: veh?.plateNumber || null,
          routeCode: activeStop.route?.routeCode || null,
          routeStatus: activeStop.route?.status || null,
          isReturnToSenderStop: isExpressReturnToSenderAddressSnapshot(activeStop.addressSnapshot),
        };
      }
    }

    return {
      ...this.formatOrderWithSenderInfo(order),
      routeChecklist,
      activeExpressDriver,
      expressReturnFeeBreakdown: isExpressDetail
        ? computeExpressReturnFeeBreakdown(order.payment)
        : null,
    };
  }

  /**
   * Bulk-transition all eligible CREATED + PICKUP orders of the current customer (or provided orderIds)
   * to READY_FOR_PICKUP using the exact single-order updateStatus business rules.
   */
  public async bulkReadyForPickup(
    userId: string,
    userRoles: string[],
    options?: { orderIds?: string[] }
  ) {
    const isAdminOrStaff = userRoles.includes('ADMIN') || userRoles.includes('STAFF');
    let customerId: string | undefined;
    if (!isAdminOrStaff) {
      customerId = await this.getCustomerIdByUserId(userId);
    }

    const whereClause: Prisma.OrderWhereInput = {
      status: OrderStatus.CREATED,
      pickupType: 'PICKUP',
      ...(customerId ? { customerId } : {}),
      ...(options?.orderIds && options.orderIds.length > 0 ? { id: { in: options.orderIds } } : {}),
    };

    const eligibleOrders = await prisma.order.findMany({
      where: whereClause,
      select: { id: true, orderCode: true },
      orderBy: { createdAt: 'asc' },
    });

    if (eligibleOrders.length === 0) {
      return {
        totalMatched: 0,
        updatedCount: 0,
        failedCount: 0,
        updatedOrderCodes: [] as string[],
        errors: [] as Array<{ orderCode: string; message: string }>,
      };
    }

    const updatedOrderCodes: string[] = [];
    const errors: Array<{ orderCode: string; message: string }> = [];

    for (const ord of eligibleOrders) {
      try {
        await this.updateStatus(
          ord.id,
          { status: OrderStatus.READY_FOR_PICKUP },
          userId,
          userRoles
        );
        updatedOrderCodes.push(ord.orderCode);
      } catch (err: any) {
        errors.push({
          orderCode: ord.orderCode,
          message: err?.message || 'Không thể cập nhật trạng thái',
        });
      }
    }

    return {
      totalMatched: eligibleOrders.length,
      updatedCount: updatedOrderCodes.length,
      failedCount: errors.length,
      updatedOrderCodes,
      errors,
    };
  }

  /**
   * Update order status (Admin/Staff only)
   */
  public async updateStatus(idOrCode: string, dto: UpdateOrderStatusDto, userId: string, userRoles: string[]) {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idOrCode);
    const order = await prisma.order.findFirst({
      where: isUuid
        ? { id: idOrCode }
        : { orderCode: idOrCode },
      include: {
        payment: true,
        service: { select: { serviceCode: true } },
        package: {
          select: { id: true, currentFacilityId: true },
        },
      },
    });

    if (!order) {
      throw new NotFoundException('Không tìm thấy đơn hàng');
    }

    if (userRoles.includes('CUSTOMER') && !userRoles.includes('ADMIN') && !userRoles.includes('STAFF')) {
      const customerId = await this.getCustomerIdByUserId(userId);
      if (order.customerId !== customerId) {
        throw new ForbiddenException('Bạn không có quyền cập nhật đơn hàng này');
      }
      const isCustomerRescheduleFromPickFailed =
        order.status === OrderStatus.PICK_FAILED &&
        dto.status === OrderStatus.CREATED &&
        Boolean(dto.scheduledPickupAt);

      if (
        dto.status !== OrderStatus.READY_FOR_PICKUP &&
        dto.status !== OrderStatus.CANCELLED &&
        !isCustomerRescheduleFromPickFailed
      ) {
        throw new ForbiddenException(
          'Khách hàng chỉ có quyền cập nhật Sẵn sàng lấy hàng, Hẹn lại lịch lấy hoặc Hủy đơn'
        );
      }
    }

    let callerDriverStaffId: string | null = null;
    const isDriverCaller =
      (userRoles.includes('SHIPPER') || userRoles.includes('DRIVER')) &&
      !userRoles.includes('ADMIN') &&
      !userRoles.includes('STAFF');

    if (isDriverCaller) {
      const driverStaff = await prisma.staff.findUnique({
        where: { userId },
        select: { id: true },
      });
      if (!driverStaff) {
        throw new ForbiddenException('Tài khoản của bạn không có hồ sơ tài xế');
      }

      const requiredStopType =
        dto.status === OrderStatus.PICKING ||
        dto.status === OrderStatus.PICKED_UP ||
        dto.status === OrderStatus.PICK_FAILED
          ? RouteStopType.PICKUP
          : dto.status === OrderStatus.OUT_FOR_DELIVERY ||
              dto.status === OrderStatus.DELIVERED ||
              dto.status === OrderStatus.DELIVERY_FAILED ||
              dto.status === OrderStatus.RETURNED
            ? RouteStopType.DELIVERY
            : undefined;

      const isAssigned = await isDriverAssignedToOrder(
        prisma,
        order.id,
        driverStaff.id,
        requiredStopType
      );
      if (!isAssigned) {
        throw new ForbiddenException(
          'Bạn không phải tài xế đang được phân công cho chặng xử lý của đơn hàng này'
        );
      }

      if (
        dto.status === OrderStatus.PICK_FAILED &&
        isExpressServiceCode(order.service?.serviceCode) &&
        (order.status === OrderStatus.OUT_FOR_DELIVERY || order.status === OrderStatus.RETURNING)
      ) {
        throw new BadRequestException(
          'Đơn đang ở điểm nhận bàn giao từ tài xế khác, không được báo Lấy thất bại (PICK_FAILED) về Người gửi.'
        );
      }

      if (dto.status === OrderStatus.RETURNED) {
        if (order.status !== OrderStatus.RETURNING) {
          throw new ForbiddenException(
            'Chỉ đơn hàng đang chuyển hoàn (RETURNING) mới có quyền xác nhận RETURNED'
          );
        }
        const isExpressReturn = isExpressServiceCode(order.service?.serviceCode);
        const expectedPrefix = isExpressReturn
          ? EXPRESS_RETURN_STOP_PREFIX
          : '[HOÀN TRẢ NGƯỜI GỬI]';

        const activeReturnStop = await prisma.routeStop.findFirst({
          where: {
            orderId: order.id,
            stopType: RouteStopType.DELIVERY,
            facilityId: null,
            status: { in: [RouteStopStatus.PENDING, RouteStopStatus.ARRIVED] },
            addressSnapshot: { startsWith: expectedPrefix },
            route: {
              status: RouteStatus.IN_PROGRESS,
              driverVehicleAssignment: { driverId: driverStaff.id },
            },
          },
          select: { id: true },
        });
        if (!activeReturnStop) {
          throw new ForbiddenException(
            isExpressReturn
              ? 'Không tìm thấy điểm hoàn trả Người gửi đang mở trên chuyến Hỏa tốc của bạn'
              : 'Không tìm thấy điểm giao trả hàng hoàn cho Người gửi đang mở trên chuyến của bạn'
          );
        }
        if (
          dto.actualCodCollected !== undefined &&
          dto.actualCodCollected !== null &&
          Number(dto.actualCodCollected) > 0
        ) {
          throw new BadRequestException(
            'Tuyệt đối không thu tiền COD tại điểm hoàn trả Người gửi!'
          );
        }
      }
      callerDriverStaffId = driverStaff.id;
    }

    let staffFacilityId: string | null = null;

    if (userRoles.includes('STAFF') && !userRoles.includes('ADMIN')) {
      const staffScope = await getStaffFacilityScope(userId);
      staffFacilityId = staffScope.assignedFacilityId ?? staffScope.allowedFacilityIds[0] ?? null;

      if (
        order.status === OrderStatus.DELIVERY_FAILED ||
        order.status === OrderStatus.RETURNING
      ) {
        if (isExpressServiceCode(order.service?.serviceCode) && dto.status === OrderStatus.AT_HUB) {
          const liveExpressReturnStop = await prisma.routeStop.findFirst({
            where: {
              orderId: order.id,
              stopType: RouteStopType.DELIVERY,
              facilityId: null,
              status: { in: [RouteStopStatus.PENDING, RouteStopStatus.ARRIVED] },
              addressSnapshot: { startsWith: EXPRESS_RETURN_STOP_PREFIX },
              route: { status: RouteStatus.IN_PROGRESS },
            },
            select: { id: true },
          });
          if (liveExpressReturnStop) {
            throw new BadRequestException(
              `Đơn Hỏa tốc [${order.orderCode}] đang trên lộ trình tài xế hoàn trả trực tiếp về Người gửi, không thể đẩy vào giao lại theo ca kho (AT_HUB).`
            );
          }
        }
        if (
          dto.status === OrderStatus.RETURNED &&
          !isExpressServiceCode(order.service?.serviceCode)
        ) {
          const returnCheck = canTransitionStandardReturnToReturned({
            orderStatus: order.status,
            serviceCode: order.service?.serviceCode,
            deliveryFailedCount: order.deliveryFailedCount,
            originFacilityId: order.originFacilityId,
            currentFacilityId: order.package?.currentFacilityId ?? null,
            isAdmin: false,
            allowedFacilityIds: staffScope.allowedFacilityIds,
          });
          if (!returnCheck.allowed) {
            throw new ForbiddenException(
              returnCheck.reason || 'Không đủ điều kiện xác nhận hoàn trả đơn hàng thường.',
              'STANDARD_RETURN_NOT_AT_ORIGIN'
            );
          }
          await standardReturnService.verifyReturnPickupOtp(order.id, dto.returnOtp);
        }
        const physicalFacilityId =
          order.package?.currentFacilityId ?? order.destinationFacilityId;
        if (
          !physicalFacilityId ||
          !staffScope.allowedFacilityIds.includes(physicalFacilityId)
        ) {
          throw new ForbiddenException(
            'Chỉ nhân viên tại bưu cục đang lưu giữ kiện hàng mới có quyền xử lý đơn giao thất bại / chuyển hoàn này',
            'ORDER_PHYSICAL_FACILITY_FORBIDDEN'
          );
        }
      } else if (
        order.status === OrderStatus.PICK_FAILED &&
        (dto.status === OrderStatus.READY_FOR_PICKUP || dto.status === OrderStatus.CREATED)
      ) {
        if (order.originFacilityId) {
          if (!staffScope.allowedFacilityIds.includes(order.originFacilityId)) {
            throw new ForbiddenException(
              'Chỉ nhân viên tại bưu cục lấy hàng gốc mới có quyền xử lý hẹn lấy lại cho đơn lấy thất bại',
              'ORDER_ORIGIN_FACILITY_FORBIDDEN'
            );
          }
        } else if (order.createdBy !== userId) {
          throw new ForbiddenException(
            'Bạn không có quyền cập nhật đơn hàng không thuộc kho quản lý của bạn',
            'ORDER_FACILITY_ACCESS_DENIED'
          );
        }
      } else if (order.createdBy !== userId) {
        if (staffScope.allowedFacilityIds.length === 0) {
          throw new ForbiddenException('Bạn không có quyền cập nhật đơn hàng này do chưa được gán kho');
        }

        const hasScan = await prisma.warehouseScan.findFirst({
          where: {
            facilityId: { in: staffScope.allowedFacilityIds },
            package: {
              orderId: order.id,
            },
          },
        });

        const hasRouteStop = await prisma.routeStop.findFirst({
          where: {
            facilityId: { in: staffScope.allowedFacilityIds },
            shipment: {
              shipmentPackages: {
                some: {
                  package: {
                    orderId: order.id,
                  },
                },
              },
            },
          },
        });

        const isAssignedToStaffFacility =
          (order.originFacilityId !== null && staffScope.allowedFacilityIds.includes(order.originFacilityId)) ||
          (order.destinationFacilityId !== null && staffScope.allowedFacilityIds.includes(order.destinationFacilityId));

        if (!hasScan && !hasRouteStop && !isAssignedToStaffFacility) {
          throw new ForbiddenException('Bạn không có quyền cập nhật đơn hàng không thuộc kho quản lý của bạn');
        }
      }
    }

    if (dto.status === OrderStatus.ARRIVED_ORIGIN_FACILITY && order.status !== OrderStatus.ARRIVED_ORIGIN_FACILITY) {
      const activePickupStop = await prisma.routeStop.findFirst({
        where: {
          orderId: order.id,
          stopType: 'PICKUP',
          facilityId: null,
          status: { notIn: [RouteStopStatus.FAILED, RouteStopStatus.SKIPPED] },
          route: {
            status: { in: [RouteStatus.PLANNED, RouteStatus.ASSIGNED, RouteStatus.IN_PROGRESS] },
          },
        },
        include: {
          route: {
            include: {
              driverVehicleAssignment: {
                include: { driver: { select: { fullName: true } } },
              },
            },
          },
        },
      });

      const isUnpickedPickupOrder =
        (UNPICKED_BLOCKED_STATUSES as readonly string[]).includes(order.status) ||
        (order.pickupType === 'PICKUP' &&
          (PICKUP_WAITING_INITIAL_STATUSES as readonly string[]).includes(order.status));

      if (isUnpickedPickupOrder || activePickupStop) {
        const driverName =
          activePickupStop?.route?.driverVehicleAssignment?.driver?.fullName || 'Shipper';
        throw new BadRequestException(
          `Đơn [${order.orderCode}] đang thuộc quy trình lấy hàng của ${driverName}. Vui lòng dùng màn hình Phân Loại Hàng Vào Zone Kho và quét mã QR chuyến của Shipper trước khi nhập kho!`
        );
      }

      if (
        staffFacilityId &&
        order.originFacilityId &&
        order.originFacilityId !== staffFacilityId &&
        (
          [
            OrderStatus.CREATED,
            OrderStatus.READY_FOR_PICKUP,
            OrderStatus.PICKED_UP,
          ] as OrderStatus[]
        ).includes(order.status)
      ) {
        throw new BadRequestException(
          `Cảnh báo sai bưu cục! Đơn [${order.orderCode}] thuộc bưu cục gửi khác, không thể xác nhận nhập kho tại bưu cục hiện tại.`
        );
      }
    }

    const cleanRequestId = dto.requestId?.trim() || null;

    // Đối soát trước 3 nhánh với ZaloPay bên ngoài prisma.$transaction (tránh giữ DB lock khi gọi HTTP)
    const hasExplicitCashInputAtPickup =
      dto.actualShippingCollected !== undefined && dto.actualShippingCollected !== null;
    const hasExplicitCashInputAtDelivery =
      (dto.actualCodCollected !== undefined && dto.actualCodCollected !== null) ||
      (dto.actualShippingCollected !== undefined && dto.actualShippingCollected !== null);

    if (order.payment && dto.status === OrderStatus.PICKED_UP) {
      const prePickupSync = await reconcilePendingZaloPayBeforeCash({
        orderPaymentId: order.payment.id,
        transactionType: TransactionType.PREPAY_SHIPPING,
      });
      if (prePickupSync.syncedToOnlineSuccess && hasExplicitCashInputAtPickup) {
        throw new BadRequestException(
          `Khách hàng vừa hoàn tất thanh toán cước qua ZaloPay cho đơn ${order.orderCode}. Tuyệt đối không thu thêm tiền mặt!`
        );
      }
    } else if (order.payment && dto.status === OrderStatus.DELIVERED) {
      const preDeliverySync = await reconcilePendingZaloPayBeforeCash({
        orderPaymentId: order.payment.id,
        transactionType: TransactionType.COD_COLLECTION,
      });
      if (preDeliverySync.syncedToOnlineSuccess && hasExplicitCashInputAtDelivery) {
        throw new BadRequestException(
          `Khách hàng vừa hoàn tất thanh toán trực tuyến qua ZaloPay cho đơn ${order.orderCode}. Tuyệt đối không thu thêm tiền mặt!`
        );
      }
    }

    const txResult = await prisma.$transaction(async (tx) => {
      // Khóa giao dịch theo đơn hàng để tuần tự hóa các request cập nhật trạng thái/thu tiền đồng thời
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${order.id}))`;

      const freshOrder = await tx.order.findUniqueOrThrow({
        where: { id: order.id },
        include: {
          payment: true,
          service: { select: { serviceCode: true } },
        },
      });
      const isExpressOrder = freshOrder.service?.serviceCode?.toUpperCase() === 'EXPRESS';

      // Idempotency: nếu requestId đã xử lý trước đó hoặc đơn đã ở đúng trạng thái mục tiêu -> trả về kết quả hiện tại
      if (cleanRequestId) {
        const existingReq = await tx.orderStatusHistory.findFirst({
          where: {
            orderId: freshOrder.id,
            reason: { contains: `[req:${cleanRequestId}]` },
          },
          select: { id: true },
        });
        if (existingReq) {
          return { order: freshOrder, didTransition: false };
        }
      }

      if (freshOrder.status === dto.status) {
        return { order: freshOrder, didTransition: false };
      }

      // Kiểm tra quy trình xử lý tiếp theo đối với đơn DELIVERY_FAILED (giao lại tối thiểu 2 lần / khóa sau hoàn tiền)
      if (
        freshOrder.status === OrderStatus.DELIVERY_FAILED &&
        (dto.status === OrderStatus.AT_HUB ||
          dto.status === OrderStatus.RETURNING ||
          dto.status === OrderStatus.RETURNED)
      ) {
        const unreturnedDeliveryStop = await tx.routeStop.findFirst({
          where: {
            stopType: RouteStopType.DELIVERY,
            facilityId: null,
            status: RouteStopStatus.FAILED,
            route: { status: RouteStatus.IN_PROGRESS },
            OR: [
              { orderId: freshOrder.id },
              { shipment: { shipmentPackages: { some: { package: { orderId: freshOrder.id } } } } },
            ],
          },
          select: { id: true, route: { select: { routeCode: true } } },
        });
        if (unreturnedDeliveryStop) {
          throw new BadRequestException(
            `Kiện hàng của đơn [${freshOrder.orderCode}] vẫn đang ở trên xe tài xế (chuyến ${unreturnedDeliveryStop.route.routeCode}). Vui lòng quét QR chuyến & nhận lại kiện vào kho trước khi điều phối tiếp.`
          );
        }
      }

      if (
        freshOrder.status === OrderStatus.DELIVERY_FAILED &&
        (dto.status === OrderStatus.RETURNING || dto.status === OrderStatus.RETURNED) &&
        !canReturnOrderFromDeliveryFailed(
          freshOrder.deliveryFailedCount,
          freshOrder.service?.serviceCode
        )
      ) {
        throw new BadRequestException(
          `Đơn hàng [${freshOrder.orderCode}] mới giao thất bại ${freshOrder.deliveryFailedCount}/${MAX_MANDATORY_DELIVERY_ATTEMPTS} lần. Bắt buộc cho đi giao lại đủ 2 lần (tổng ${MAX_MANDATORY_DELIVERY_ATTEMPTS} lần thất bại) mới được phép chuyển hoàn.`
        );
      }

      if (
        (freshOrder.status === OrderStatus.DELIVERY_FAILED ||
          freshOrder.status === OrderStatus.PICK_FAILED ||
          freshOrder.status === OrderStatus.RETURNING) &&
        (dto.status === OrderStatus.AT_HUB ||
          dto.status === OrderStatus.READY_FOR_PICKUP ||
          (freshOrder.status === OrderStatus.PICK_FAILED && dto.status === OrderStatus.CREATED)) &&
        freshOrder.payment
      ) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${freshOrder.payment.id}))`;
        const paymentWithTxs = await tx.orderPayment.findUnique({
          where: { id: freshOrder.payment.id },
          include: {
            transactions: {
              include: { refunds: true },
            },
          },
        });
        const hasRefundedOrPending = Boolean(
          paymentWithTxs?.transactions?.some((t) =>
            t.refunds.some(
              (r) => r.refundStatus === RefundStatus.SUCCESS || r.refundStatus === RefundStatus.PENDING
            )
          )
        );
        if (hasRefundedOrPending) {
          throw new BadRequestException(
            `Đơn hàng [${freshOrder.orderCode}] đã hoàn tiền cho khách hàng (hoặc đang chờ cổng thanh toán hoàn), không thể cho đi giao/lấy lại. Vui lòng tạo đơn hàng mới.`
          );
        }

        // Khi cho đi giao lại (DELIVERY_FAILED -> AT_HUB): tạm gỡ cờ NEED_REFUND / NEED_CASH_REFUND
        // để nếu lần giao lại thành công thì isCodSettleable() không bị kẹt quyết toán COD.
        if (freshOrder.status === OrderStatus.DELIVERY_FAILED && dto.status === OrderStatus.AT_HUB && paymentWithTxs) {
          const flaggedTxs = paymentWithTxs.transactions.filter(
            (t) => t.failureCode === 'NEED_REFUND' || t.failureCode === 'NEED_CASH_REFUND'
          );
          const nowIso = new Date().toISOString();
          for (const flaggedTx of flaggedTxs) {
            const oldFailureCode = flaggedTx.failureCode;
            const prevMeta =
              flaggedTx.providerMetadata &&
              typeof flaggedTx.providerMetadata === 'object' &&
              !Array.isArray(flaggedTx.providerMetadata)
                ? (flaggedTx.providerMetadata as Record<string, any>)
                : {};
            const prevCleared = Array.isArray(prevMeta.refundClearedHistory)
              ? prevMeta.refundClearedHistory
              : [];

            await tx.paymentTransaction.update({
              where: { id: flaggedTx.id },
              data: {
                failureCode: null,
                failureMessage: null,
                providerMetadata: {
                  ...prevMeta,
                  needRefund: false,
                  needCashRefund: false,
                  refundClearedHistory: [
                    ...prevCleared,
                    {
                      previousFailureCode: oldFailureCode,
                      reason: 'REOPEN_FOR_REDELIVERY',
                      deliveryFailedCount: freshOrder.deliveryFailedCount,
                      clearedAt: nowIso,
                      clearedByUserId: userId,
                    },
                  ],
                },
              },
            });

            await tx.orderPaymentAudit.create({
              data: {
                orderPaymentId: paymentWithTxs.id,
                field: 'refundQueue',
                oldValue: oldFailureCode,
                newValue: 'CLEARED_FOR_REDELIVERY',
                changedByUserId: userId,
                reason: `Tạm gỡ cờ ${oldFailureCode} khi chuyển đơn ${freshOrder.orderCode} sang AT_HUB để giao lại (sau lần thất bại #${freshOrder.deliveryFailedCount}).`,
              },
            });
          }
        }
      }

      const updateData: any = { status: dto.status, updatedBy: userId };
      let autoScheduleReason: string | null = null;

      if (freshOrder.pickupType === 'PICKUP' && dto.status === OrderStatus.READY_FOR_PICKUP) {
        if (isExpressOrder) {
          // Cô lập Hỏa tốc: không ép vào Ca Sáng 10:30 / Ca Chiều 16:00, đặt lịch lấy ngay lập tức
          updateData.scheduledPickupAt = new Date();
          autoScheduleReason =
            freshOrder.status === OrderStatus.PICK_FAILED
              ? 'Người gửi yêu cầu lấy lại ngay (Hỏa tốc 2h) — hệ thống đang tìm tài xế gần nhất'
              : 'Người gửi xác nhận Sẵn sàng lấy hàng — hệ thống đang tìm tài xế Hỏa tốc 2h gần nhất để đến lấy ngay';
        } else {
          const parsedDtoPickup = dto.scheduledPickupAt ? new Date(dto.scheduledPickupAt) : null;
          if (parsedDtoPickup && !Number.isNaN(parsedDtoPickup.getTime())) {
            updateData.scheduledPickupAt = parsedDtoPickup;
            const info = resolvePickupShiftInfo(parsedDtoPickup);
            if (freshOrder.status === OrderStatus.PICK_FAILED) {
              autoScheduleReason = `Người gửi hẹn lấy lại ngay vào ${info?.label || 'lịch hẹn mới'} (sau lần lấy hàng trước chưa thành công)`;
            }
          } else {
            const nearest = resolveNearestPickupSlot(new Date());
            const currentPickupMs = freshOrder.scheduledPickupAt ? freshOrder.scheduledPickupAt.getTime() : null;
            if (
              freshOrder.status === OrderStatus.PICK_FAILED ||
              currentPickupMs === null ||
              currentPickupMs > nearest.scheduledPickupAt.getTime()
            ) {
              updateData.scheduledPickupAt = nearest.scheduledPickupAt;
              autoScheduleReason =
                freshOrder.status === OrderStatus.PICK_FAILED
                  ? `Người gửi hẹn lấy lại ngay vào ca gần nhất: ${nearest.label} (sau lần lấy hàng trước chưa thành công)`
                  : `Người gửi báo sẵn sàng lấy hàng — cập nhật lịch lấy vào ca gần nhất: ${nearest.label}`;
            }
          }
        }
      } else if (freshOrder.status === OrderStatus.PICK_FAILED && dto.status === OrderStatus.CREATED) {
        const parsedDtoPickup = dto.scheduledPickupAt ? new Date(dto.scheduledPickupAt) : null;
        if (parsedDtoPickup && !Number.isNaN(parsedDtoPickup.getTime())) {
          updateData.scheduledPickupAt = parsedDtoPickup;
          const info = resolvePickupShiftInfo(parsedDtoPickup);
          autoScheduleReason = `Người gửi hẹn lấy lại vào ${info?.label || 'lịch hẹn mới'} (sau lần lấy hàng trước chưa thành công)`;
        } else {
          autoScheduleReason = 'Người gửi hẹn lấy lại (sau lần lấy hàng trước chưa thành công)';
        }
      }

      const isReturningHomeDeliveryFailed =
        dto.status === OrderStatus.DELIVERY_FAILED &&
        freshOrder.status === OrderStatus.RETURNING;

      if (isReturningHomeDeliveryFailed) {
        updateData.status = OrderStatus.RETURNING;
      } else if (dto.status === OrderStatus.DELIVERY_FAILED) {
        updateData.deliveryFailedCount = { increment: 1 };
      }
      if (
        staffFacilityId &&
        !freshOrder.originFacilityId &&
        (freshOrder.pickupType === 'DROP_OFF' || dto.status === 'ARRIVED_ORIGIN_FACILITY')
      ) {
        updateData.originFacilityId = staffFacilityId;
      }

      // Update order status
      let updatedOrder = await tx.order.update({
        where: { id: freshOrder.id },
        data: updateData,
      });

      const isStandardDriverReturn =
        dto.status === OrderStatus.RETURNED &&
        !isExpressOrder &&
        Boolean(callerDriverStaffId);
      const standardReturnReason = isStandardDriverReturn
        ? standardReturnService.buildReturnedAuditReason({
            finalShippingFee: Number(
              freshOrder.payment?.finalShippingFee ?? freshOrder.estimatedShippingFee ?? 0
            ),
            customReason: dto.reason,
          }).reason
        : null;

      const baseHistoryReason =
        standardReturnReason ||
        (isReturningHomeDeliveryFailed
          ? dto.reason?.trim() || 'Shipper giao trả hàng hoàn cho người gửi chưa thành công, kiện hàng sẽ quay lại bưu cục.'
          : null) ||
        dto.reason?.trim() ||
        autoScheduleReason ||
        `Cập nhật trạng thái đơn hàng sang ${dto.status}`;
      const historyReason = cleanRequestId ? `${baseHistoryReason} [req:${cleanRequestId}]` : baseHistoryReason;

      // Write status history
      await tx.orderStatusHistory.create({
        data: {
          orderId: freshOrder.id,
          status: isReturningHomeDeliveryFailed ? OrderStatus.RETURNING : dto.status,
          changedByUserId: userId,
          reason: historyReason,
        },
      });

      // Hook PICKED_UP: Thu cước tiền mặt tại điểm lấy (ON_PICKUP hoặc Phương án A cho SENDER PREPAID chưa trả)
      if (dto.status === 'PICKED_UP' && freshOrder.payment) {
        const freshPayment = freshOrder.payment;
        const expectedShipping = new Prisma.Decimal(freshPayment.finalShippingFee).plus(
          new Prisma.Decimal(freshPayment.finalInsuranceFee)
        );
        const isOnlinePaidShipping =
          freshPayment.shippingPaymentStatus === PaymentStatus.PAID ||
          Boolean(freshPayment.shippingCollectionNote?.startsWith('ZALOPAY_ONLINE'));

        if (
          isOnlinePaidShipping &&
          dto.actualShippingCollected !== undefined &&
          dto.actualShippingCollected !== null &&
          Number(dto.actualShippingCollected) > 0
        ) {
          throw new BadRequestException(
            `Đơn hàng ${freshOrder.orderCode} đã được khách thanh toán cước trực tuyến qua ZaloPay. Tuyệt đối không thu thêm tiền mặt!`
          );
        }

        const isShippingSettledOrCollected =
          freshPayment.shippingPaymentStatus === PaymentStatus.PAID ||
          freshPayment.shippingCollectionStatus === CodCollectionStatus.REMITTED ||
          freshPayment.shippingCollectionStatus === CodCollectionStatus.COLLECTED;

        if (expectedShipping.gt(0) && !isShippingSettledOrCollected) {
          const isOnPickup = freshPayment.shippingPaymentTiming === ShippingPaymentTiming.ON_PICKUP;
          const isUnpaidSenderPrepaid =
            freshPayment.shippingPaymentTiming === ShippingPaymentTiming.PREPAID &&
            freshPayment.feePayer === 'SENDER';

          if (isOnPickup || isUnpaidSenderPrepaid) {
            if (callerDriverStaffId) {
              assertImmutableCollectorDriverId(
                freshPayment.shippingCollectedByDriverId,
                callerDriverStaffId,
                'cước vận chuyển thu hộ'
              );
            }

            // Đối soát 3 nhánh trong transaction dưới pg_advisory_xact_lock(hashtext(orderPayment.id))
            await assertSafeForCashCollectionInTx(tx, {
              orderCode: freshOrder.orderCode,
              orderPaymentId: freshPayment.id,
              transactionType: TransactionType.PREPAY_SHIPPING,
            });

            if (
              isUnpaidSenderPrepaid &&
              (dto.actualShippingCollected === undefined || dto.actualShippingCollected === null)
            ) {
              throw new BadRequestException(
                `Đơn hàng ${freshOrder.orderCode} (SENDER - PREPAID) chưa thanh toán cước. Vui lòng yêu cầu người gửi thanh toán ZaloPay hoặc nhập số tiền cước thu hộ tiền mặt (nếu khách không trả hãy chuyển trạng thái PICK_FAILED).`
              );
            }

            const resolvedShipping = resolveCashCollectionInput({
              orderCode: freshOrder.orderCode,
              orderId: freshOrder.id,
              componentLabel: 'Cước vận chuyển',
              expectedAmount: expectedShipping,
              actualAmount: dto.actualShippingCollected,
              note: dto.shippingCollectionNote ?? dto.codCollectionNote,
              fallbackReason: dto.reason,
              strictMode: isUnpaidSenderPrepaid ? true : undefined,
            });

            const shippingCollectorId = freshPayment.shippingCollectedByDriverId
              ? undefined
              : ((callerDriverStaffId ??
                  (await getActiveAssignedDriverId(tx, freshOrder.id, RouteStopType.PICKUP))) ??
                undefined);

            const updatePaymentRes = await tx.orderPayment.updateMany({
              where: {
                id: freshPayment.id,
                version: freshPayment.version,
                ...(shippingCollectorId
                  ? {
                      OR: [
                        { shippingCollectedByDriverId: null },
                        { shippingCollectedByDriverId: shippingCollectorId },
                      ],
                    }
                  : {}),
              },
              data: {
                actualShippingCollected: resolvedShipping.actualAmount,
                shippingCollectedAt: new Date(),
                shippingCollectionNote: resolvedShipping.note,
                shippingCollectionSource: isUnpaidSenderPrepaid
                  ? CashCollectionSource.DRIVER_INPUT
                  : resolvedShipping.source,
                shippingCollectionStatus: CodCollectionStatus.COLLECTED,
                ...(isUnpaidSenderPrepaid
                  ? { shippingPaymentTiming: ShippingPaymentTiming.ON_PICKUP }
                  : {}),
                ...(shippingCollectorId ? { shippingCollectedByDriverId: shippingCollectorId } : {}),
                version: { increment: 1 },
              },
            });

            if (updatePaymentRes.count !== 1) {
              throw new ConflictException(
                'Xung đột dữ liệu khi cập nhật thu cước lúc lấy hàng (Concurrent update). Vui lòng thử lại.'
              );
            }

            if (isUnpaidSenderPrepaid) {
              await tx.orderPaymentAudit.create({
                data: {
                  orderPaymentId: freshPayment.id,
                  field: 'shippingPaymentTiming',
                  oldValue: ShippingPaymentTiming.PREPAID,
                  newValue: ShippingPaymentTiming.ON_PICKUP,
                  changedByUserId: userId,
                  reason:
                    dto.reason?.trim() ||
                    dto.shippingCollectionNote?.trim() ||
                    'Khách chưa trả cước PREPAID lúc lấy hàng; tài xế thu tiền mặt thay thế tại PICKED_UP',
                },
              });
            }
          }
        }
      }

      // Hook DELIVERED: Kiểm tra và cập nhật tiền COD + cước ON_DELIVERY (OrderPayment là nguồn chuẩn)
      if (dto.status === 'DELIVERED' && freshOrder.payment) {
        const freshPayment = freshOrder.payment;
        const finalCod = new Prisma.Decimal(freshPayment.finalCodAmount);
        const expectedShipping = new Prisma.Decimal(freshPayment.finalShippingFee).plus(
          new Prisma.Decimal(freshPayment.finalInsuranceFee)
        );

        if (finalCod.gt(0) && freshPayment.codCollectionStatus === CodCollectionStatus.REMITTED) {
          if (
            dto.actualCodCollected !== undefined &&
            dto.actualCodCollected !== null &&
            Number(dto.actualCodCollected) > 0 &&
            freshPayment.codCollectionNote?.startsWith('ZALOPAY_ONLINE')
          ) {
            throw new BadRequestException(
              `Đơn hàng ${freshOrder.orderCode} đã được khách thanh toán COD trực tuyến qua ZaloPay. Tuyệt đối không thu thêm tiền mặt!`
            );
          }
          console.log(
            `ℹ️ [Order DELIVERED] Đơn hàng ${freshOrder.orderCode} đã hoàn tất thanh toán COD trực tuyến (Status: REMITTED - Ghi chú: ${freshPayment.codCollectionNote}). Giữ nguyên thông tin thanh toán, không fallback hay ghi đè tiền COD.`
          );
        }

        if (
          freshPayment.shippingPaymentTiming === ShippingPaymentTiming.ON_DELIVERY &&
          (freshPayment.shippingPaymentStatus === PaymentStatus.PAID ||
            freshPayment.shippingCollectionStatus === CodCollectionStatus.REMITTED) &&
          dto.actualShippingCollected !== undefined &&
          dto.actualShippingCollected !== null &&
          Number(dto.actualShippingCollected) > 0 &&
          freshPayment.shippingCollectionNote?.startsWith('ZALOPAY_ONLINE')
        ) {
          throw new BadRequestException(
            `Đơn hàng ${freshOrder.orderCode} đã được khách thanh toán cước trực tuyến qua ZaloPay. Tuyệt đối không thu thêm tiền mặt!`
          );
        }

        const needsCodCollection =
          finalCod.gt(0) &&
          freshPayment.codCollectionStatus !== CodCollectionStatus.REMITTED &&
          freshPayment.codCollectionStatus !== CodCollectionStatus.COLLECTED;

        const needsShippingCollection =
          freshPayment.shippingPaymentTiming === ShippingPaymentTiming.ON_DELIVERY &&
          freshPayment.shippingPaymentStatus === PaymentStatus.UNPAID &&
          freshPayment.shippingCollectionStatus !== CodCollectionStatus.COLLECTED &&
          freshPayment.shippingCollectionStatus !== CodCollectionStatus.REMITTED &&
          expectedShipping.gt(0);

        if (needsCodCollection || needsShippingCollection) {
          await assertSafeForCashCollectionInTx(tx, {
            orderCode: freshOrder.orderCode,
            orderPaymentId: freshPayment.id,
            transactionType: TransactionType.COD_COLLECTION,
          });

          if (callerDriverStaffId) {
            if (needsCodCollection) {
              assertImmutableCollectorDriverId(
                freshPayment.codCollectedByDriverId,
                callerDriverStaffId,
                'tiền thu hộ COD'
              );
            }
            if (needsShippingCollection) {
              assertImmutableCollectorDriverId(
                freshPayment.shippingCollectedByDriverId,
                callerDriverStaffId,
                'cước vận chuyển thu hộ'
              );
            }
          }

          const now = new Date();
          const updateData: Prisma.OrderPaymentUncheckedUpdateManyInput = {
            version: { increment: 1 },
          };
          const andConditions: Prisma.OrderPaymentWhereInput[] = [];

          if (needsCodCollection) {
            const resolvedCod = resolveCashCollectionInput({
              orderCode: freshOrder.orderCode,
              orderId: freshOrder.id,
              componentLabel: 'COD',
              expectedAmount: finalCod,
              actualAmount: dto.actualCodCollected,
              note: dto.codCollectionNote,
              fallbackReason: dto.reason,
            });
            const codCollectorId = freshPayment.codCollectedByDriverId
              ? undefined
              : ((callerDriverStaffId ??
                  (await getActiveAssignedDriverId(tx, freshOrder.id, RouteStopType.DELIVERY))) ??
                undefined);

            updateData.actualCodCollected = resolvedCod.actualAmount;
            updateData.codCollectedAt = now;
            updateData.codCollectionNote = resolvedCod.note;
            updateData.codCollectionSource = resolvedCod.source;
            updateData.codCollectionStatus = CodCollectionStatus.COLLECTED;
            if (codCollectorId) {
              updateData.codCollectedByDriverId = codCollectorId;
              andConditions.push({
                OR: [{ codCollectedByDriverId: null }, { codCollectedByDriverId: codCollectorId }],
              });
            }
          }

          if (needsShippingCollection) {
            const resolvedShipping = resolveCashCollectionInput({
              orderCode: freshOrder.orderCode,
              orderId: freshOrder.id,
              componentLabel: 'Cước vận chuyển',
              expectedAmount: expectedShipping,
              actualAmount: dto.actualShippingCollected,
              note: dto.shippingCollectionNote ?? dto.codCollectionNote,
              fallbackReason: dto.reason,
            });
            const shippingCollectorId = freshPayment.shippingCollectedByDriverId
              ? undefined
              : ((callerDriverStaffId ??
                  (await getActiveAssignedDriverId(tx, freshOrder.id, RouteStopType.DELIVERY))) ??
                undefined);

            updateData.actualShippingCollected = resolvedShipping.actualAmount;
            updateData.shippingCollectedAt = now;
            updateData.shippingCollectionNote = resolvedShipping.note;
            updateData.shippingCollectionSource = resolvedShipping.source;
            updateData.shippingCollectionStatus = CodCollectionStatus.COLLECTED;
            if (shippingCollectorId) {
              updateData.shippingCollectedByDriverId = shippingCollectorId;
              andConditions.push({
                OR: [
                  { shippingCollectedByDriverId: null },
                  { shippingCollectedByDriverId: shippingCollectorId },
                ],
              });
            }
          }

          const updatePaymentRes = await tx.orderPayment.updateMany({
            where: {
              id: freshPayment.id,
              version: freshPayment.version,
              ...(andConditions.length > 0 ? { AND: andConditions } : {}),
            },
            data: updateData,
          });

          if (updatePaymentRes.count !== 1) {
            throw new ConflictException(
              'Xung đột dữ liệu khi cập nhật thu tiền giao hàng (Concurrent update). Vui lòng thử lại.'
            );
          }
        }
      }

      // Hook RETURNED cho đơn Hỏa tốc hoàn trả trực tiếp Người gửi:
      // Thu phần cước chiều đi chưa thu (100% nếu trước đó RECEIVER/chưa trả) + 70% phí hoàn về tách riêng vào cụm expressReturn*
      if (dto.status === OrderStatus.RETURNED && isExpressOrder) {
        if (
          dto.actualCodCollected !== undefined &&
          dto.actualCodCollected !== null &&
          Number(dto.actualCodCollected) > 0
        ) {
          throw new BadRequestException(
            'Tuyệt đối không thu tiền COD tại điểm hoàn trả Người gửi!'
          );
        }

        if (freshOrder.payment) {
          const freshPayment = freshOrder.payment;
          const returnBreakdown = computeExpressReturnFeeBreakdown(freshPayment);
          const expectedTotalCash = returnBreakdown.totalReturnCashToCollect;

          if (expectedTotalCash > 0) {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${freshPayment.id}))`;

            const rawInputTotal =
              dto.actualExpressReturnCollected !== undefined &&
              dto.actualExpressReturnCollected !== null &&
              dto.actualShippingCollected !== undefined &&
              dto.actualShippingCollected !== null &&
              Number(dto.actualExpressReturnCollected) < expectedTotalCash &&
              Number(dto.actualExpressReturnCollected) + Number(dto.actualShippingCollected) >=
                expectedTotalCash
                ? Number(dto.actualExpressReturnCollected) + Number(dto.actualShippingCollected)
                : (dto.actualExpressReturnCollected ??
                  dto.actualShippingCollected ??
                  expectedTotalCash);
            const roundedCollected = Math.round(Number(rawInputTotal));
            if (Number.isNaN(roundedCollected) || roundedCollected < expectedTotalCash) {
              throw new BadRequestException(
                `Cần thu đủ ${expectedTotalCash.toLocaleString('vi-VN')} đ tiền cước khi hoàn trả đơn Hỏa tốc cho Người gửi.`
              );
            }

            const nowReturn = new Date();
            const collectorId =
              callerDriverStaffId ??
              (await getActiveAssignedDriverId(tx, freshOrder.id, RouteStopType.DELIVERY)) ??
              undefined;
            const outboundPart = returnBreakdown.outboundUnpaidToCollect;
            const returnPart = Math.max(
              0,
              roundedCollected - outboundPart > 0
                ? roundedCollected - outboundPart
                : returnBreakdown.expressReturnUnpaidToCollect
            );

            const updateReturnPaymentData: Prisma.OrderPaymentUncheckedUpdateManyInput = {
              version: { increment: 1 },
              ...(freshPayment.codCollectionStatus === CodCollectionStatus.PENDING_COLLECTION
                ? { codCollectionStatus: CodCollectionStatus.NOT_APPLICABLE }
                : {}),
            };

            if (outboundPart > 0) {
              updateReturnPaymentData.actualShippingCollected = new Prisma.Decimal(outboundPart);
              updateReturnPaymentData.shippingCollectedAt = nowReturn;
              updateReturnPaymentData.shippingCollectionStatus = CodCollectionStatus.COLLECTED;
              updateReturnPaymentData.shippingCollectionSource = CashCollectionSource.DRIVER_INPUT;
              updateReturnPaymentData.shippingCollectionNote =
                dto.expressReturnCollectionNote?.trim() ||
                dto.shippingCollectionNote?.trim() ||
                'Thu cước chiều đi (100%) từ Người gửi khi hoàn trả Hỏa tốc';
              if (freshPayment.feePayer === 'RECEIVER') {
                updateReturnPaymentData.feePayer = 'SENDER';
                updateReturnPaymentData.shippingPaymentTiming = ShippingPaymentTiming.ON_PICKUP;
              }
              if (collectorId) {
                updateReturnPaymentData.shippingCollectedByDriverId = collectorId;
              }
            }

            if (returnBreakdown.expressReturnShippingFee > 0) {
              updateReturnPaymentData.expressReturnShippingFee = new Prisma.Decimal(
                returnBreakdown.expressReturnShippingFee
              );
            }

            if (returnPart > 0) {
              updateReturnPaymentData.expressReturnShippingCollected = new Prisma.Decimal(returnPart);
              updateReturnPaymentData.expressReturnCollectedAt = nowReturn;
              updateReturnPaymentData.expressReturnCollectionStatus = CodCollectionStatus.COLLECTED;
              if (collectorId) {
                updateReturnPaymentData.expressReturnCollectedByDriverId = collectorId;
              }
            }

            const resReturnPay = await tx.orderPayment.updateMany({
              where: {
                id: freshPayment.id,
                version: freshPayment.version,
              },
              data: updateReturnPaymentData,
            });
            if (resReturnPay.count !== 1) {
              throw new ConflictException(
                'Xung đột dữ liệu khi ghi nhận cước hoàn Hỏa tốc. Vui lòng thử lại.'
              );
            }
          }
        }

        // Chỉ đóng đúng Stop [HOÀN TRẢ NGƯỜI GỬI] trên chuyến đang chạy
        const returnStops = await tx.routeStop.findMany({
          where: {
            orderId: order.id,
            stopType: RouteStopType.DELIVERY,
            facilityId: null,
            addressSnapshot: { startsWith: EXPRESS_RETURN_STOP_PREFIX },
            status: { notIn: [RouteStopStatus.FAILED, RouteStopStatus.SKIPPED, RouteStopStatus.DEPARTED] },
            route: {
              status: { notIn: [RouteStatus.COMPLETED, RouteStatus.CANCELLED] },
              ...(callerDriverStaffId
                ? { driverVehicleAssignment: { driverId: callerDriverStaffId } }
                : {}),
            },
          },
          select: { id: true, routeId: true },
        });

        if (returnStops.length > 0) {
          const returnStopIds = returnStops.map((s) => s.id);
          await tx.routeStop.updateMany({
            where: { id: { in: returnStopIds } },
            data: { status: RouteStopStatus.DEPARTED },
          });

          const hasLocationProofReturn =
            dto.verifiedLatitude !== undefined || dto.verifiedLongitude !== undefined;
          if (dto.fileUrl || hasLocationProofReturn) {
            for (const rs of returnStops) {
              await tx.deliveryProof.upsert({
                where: { routeStopId: rs.id },
                update: {
                  deliveryResult: DeliveryResult.SUCCESS,
                  actualCodCollected: new Prisma.Decimal(0),
                  fileUrl: dto.fileUrl || undefined,
                  verifiedLatitude: dto.verifiedLatitude ?? undefined,
                  verifiedLongitude: dto.verifiedLongitude ?? undefined,
                },
                create: {
                  routeStopId: rs.id,
                  deliveryResult: DeliveryResult.SUCCESS,
                  actualCodCollected: new Prisma.Decimal(0),
                  fileUrl: dto.fileUrl || null,
                  verifiedLatitude: dto.verifiedLatitude ?? null,
                  verifiedLongitude: dto.verifiedLongitude ?? null,
                },
              });
            }
          }

          const returnRouteIds = Array.from(new Set(returnStops.map((s) => s.routeId)));
          for (const rid of returnRouteIds) {
            const nextPending = await tx.routeStop.findFirst({
              where: { routeId: rid, status: RouteStopStatus.PENDING },
              orderBy: { sequence: 'asc' },
              select: { id: true },
            });
            if (nextPending) {
              await tx.routeStop.update({
                where: { id: nextPending.id },
                data: { status: RouteStopStatus.ARRIVED },
              });
            }
          }
        }
      }

      // If order is completed/picked up/delivered, update linked RouteStops and check if Route is completed
      if (['PICKED_UP', 'DELIVERED', 'COMPLETED', 'ARRIVED_ORIGIN_FACILITY'].includes(dto.status)) {
        const expectedSuccessStopType =
          dto.status === 'PICKED_UP' || dto.status === 'ARRIVED_ORIGIN_FACILITY'
            ? RouteStopType.PICKUP
            : dto.status === 'DELIVERED'
              ? RouteStopType.DELIVERY
              : undefined;

        const linkedStops = await tx.routeStop.findMany({
          where: {
            ...(expectedSuccessStopType ? { stopType: expectedSuccessStopType } : {}),
            status: { notIn: [RouteStopStatus.FAILED, RouteStopStatus.SKIPPED] },
            route: {
              status: { notIn: [RouteStatus.COMPLETED, RouteStatus.CANCELLED] },
              ...(callerDriverStaffId
                ? { driverVehicleAssignment: { driverId: callerDriverStaffId } }
                : {}),
            },
            OR: [
              { orderId: order.id },
              {
                shipment: {
                  shipmentPackages: {
                    some: { package: { orderId: order.id } },
                  },
                },
              },
            ],
          },
          select: { id: true, routeId: true, stopType: true },
        });

        if (linkedStops.length > 0) {
          const stopIds = linkedStops.map((s) => s.id);
          await tx.routeStop.updateMany({
            where: { id: { in: stopIds } },
            data: {
              status: RouteStopStatus.DEPARTED,
            },
          });

          const hasLocationProof =
            dto.verifiedLatitude !== undefined || dto.verifiedLongitude !== undefined;

          // Đồng bộ DeliveryProof cho điểm PICKUP khi tài xế đính kèm ảnh hoặc tọa độ xác thực (vd: ngoài bán kính 100m)
          if (dto.status === 'PICKED_UP' && (dto.fileUrl || hasLocationProof)) {
            const pickupStops = linkedStops.filter((s) => s.stopType === RouteStopType.PICKUP);
            const targetStops = pickupStops.length > 0 ? pickupStops : linkedStops;
            for (const stop of targetStops) {
              await tx.deliveryProof.upsert({
                where: { routeStopId: stop.id },
                update: {
                  deliveryResult: DeliveryResult.SUCCESS,
                  fileUrl: dto.fileUrl || undefined,
                  verifiedLatitude: dto.verifiedLatitude ?? undefined,
                  verifiedLongitude: dto.verifiedLongitude ?? undefined,
                },
                create: {
                  routeStopId: stop.id,
                  deliveryResult: DeliveryResult.SUCCESS,
                  fileUrl: dto.fileUrl || null,
                  verifiedLatitude: dto.verifiedLatitude ?? null,
                  verifiedLongitude: dto.verifiedLongitude ?? null,
                },
              });
            }
          }

          // Đồng bộ DeliveryProof cho từng stop nếu DELIVERED
          if (dto.status === 'DELIVERED') {
            const deliveryStops = linkedStops.filter((s) => s.stopType === RouteStopType.DELIVERY);
            const targetStops = deliveryStops.length > 0 ? deliveryStops : linkedStops;
            for (const stop of targetStops) {
              const ordersAtStop = await tx.order.findMany({
                where: {
                  OR: [
                    { routeStops: { some: { id: stop.id } } },
                    { id: order.id },
                  ],
                },
                include: { payment: true },
              });

              let stopTotalCod = new Prisma.Decimal(0);
              for (const ord of ordersAtStop) {
                if (ord.id === order.id) {
                  // Nếu đơn đã REMITTED (thu COD qua ZaloPay) thì giữ nguyên số tiền thực tế đã thu, không lấy dto.actualCodCollected của shipper
                  const ordActual = ord.payment?.codCollectionStatus === CodCollectionStatus.REMITTED
                    ? (ord.payment?.actualCodCollected || ord.payment?.finalCodAmount || new Prisma.Decimal(0))
                    : ((dto.actualCodCollected !== undefined && dto.actualCodCollected !== null)
                      ? new Prisma.Decimal(dto.actualCodCollected)
                      : (ord.payment?.actualCodCollected || ord.payment?.finalCodAmount || new Prisma.Decimal(0)));
                  stopTotalCod = stopTotalCod.add(ordActual);
                } else if (ord.payment?.actualCodCollected) {
                  stopTotalCod = stopTotalCod.add(ord.payment.actualCodCollected);
                }
              }

              await tx.deliveryProof.upsert({
                where: { routeStopId: stop.id },
                update: {
                  deliveryResult: DeliveryResult.SUCCESS,
                  actualCodCollected: stopTotalCod,
                  fileUrl: dto.fileUrl || undefined,
                  verifiedLatitude: dto.verifiedLatitude ?? undefined,
                  verifiedLongitude: dto.verifiedLongitude ?? undefined,
                },
                create: {
                  routeStopId: stop.id,
                  deliveryResult: DeliveryResult.SUCCESS,
                  actualCodCollected: stopTotalCod,
                  fileUrl: dto.fileUrl || null,
                  verifiedLatitude: dto.verifiedLatitude ?? null,
                  verifiedLongitude: dto.verifiedLongitude ?? null,
                },
              });
            }
          }

          const routeIds = Array.from(new Set(linkedStops.map((s) => s.routeId).filter(Boolean)));

          // Cô lập 100% cho tuyến Hỏa tốc trực tiếp: nếu cùng chuyến đang chạy có cả stop DELIVERY khách hàng của chính đơn này,
          // ngay sau khi hoàn tất PICKED_UP tại điểm gửi, tự động chuyển tiếp trạng thái đơn sang OUT_FOR_DELIVERY
          if (dto.status === 'PICKED_UP' && routeIds.length > 0) {
            const pairedDirectDeliveryStops = await tx.routeStop.findMany({
              where: {
                routeId: { in: routeIds },
                orderId: order.id,
                stopType: RouteStopType.DELIVERY,
                facilityId: null,
                status: {
                  notIn: [
                    RouteStopStatus.FAILED,
                    RouteStopStatus.SKIPPED,
                    RouteStopStatus.DEPARTED,
                  ],
                },
              },
              select: { id: true, status: true },
            });

            if (pairedDirectDeliveryStops.length > 0) {
              const pendingPairedIds = pairedDirectDeliveryStops
                .filter((s) => s.status === RouteStopStatus.PENDING)
                .map((s) => s.id);
              if (pendingPairedIds.length > 0) {
                await tx.routeStop.updateMany({
                  where: { id: { in: pendingPairedIds } },
                  data: { status: RouteStopStatus.ARRIVED },
                });
              }

              updatedOrder = await tx.order.update({
                where: { id: freshOrder.id },
                data: {
                  status: OrderStatus.OUT_FOR_DELIVERY,
                  updatedBy: userId,
                },
              });

              await tx.orderStatusHistory.create({
                data: {
                  orderId: freshOrder.id,
                  status: OrderStatus.OUT_FOR_DELIVERY,
                  changedByUserId: userId,
                  reason:
                    'Tài xế Hỏa tốc đã lấy kiện hàng thành công và đang di chuyển giao thẳng đến địa chỉ người nhận.',
                },
              });
            }
          }
          // Route status will be explicitly set to COMPLETED when the driver taps 'CHỐT HOÀN THÀNH CHUYẾN ĐI' via routing.service confirmRouteComplete
        }
      } else if (['PICK_FAILED', 'DELIVERY_FAILED'].includes(dto.status)) {
        const targetFailedStopType =
          dto.status === 'PICK_FAILED' ? RouteStopType.PICKUP : RouteStopType.DELIVERY;
        const linkedStops = await tx.routeStop.findMany({
          where: {
            stopType: targetFailedStopType,
            facilityId: null,
            status: {
              notIn: [RouteStopStatus.FAILED, RouteStopStatus.SKIPPED, RouteStopStatus.DEPARTED],
            },
            route: {
              status: { in: [RouteStatus.IN_PROGRESS, RouteStatus.ASSIGNED, RouteStatus.PLANNED] },
              ...(callerDriverStaffId
                ? { driverVehicleAssignment: { driverId: callerDriverStaffId } }
                : {}),
            },
            OR: [
              { orderId: order.id },
              {
                shipment: {
                  shipmentPackages: {
                    some: { package: { orderId: order.id } },
                  },
                },
              },
            ],
          },
          select: { id: true, routeId: true },
        });

        if (linkedStops.length > 0) {
          const stopIds = linkedStops.map((s) => s.id);
          await tx.routeStop.updateMany({
            where: { id: { in: stopIds } },
            data: {
              status: RouteStopStatus.FAILED,
            },
          });

          // Cô lập Hỏa tốc (Point-to-Point Direct Return):
          // Khi giao thất bại (DELIVERY_FAILED) ở Stop 2 trên chuyến Hỏa tốc đang chạy:
          // - Không hoàn kho 3 lần như đơn thường
          // - Tự động chuyển sang RETURNING + sinh ngay Stop #3 [HOÀN TRẢ NGƯỜI GỬI] trên chính chuyến đó
          // - Tính 70% phí ship gốc vào expressReturnShippingFee; nếu trước đó RECEIVER trả -> chuyển nghĩa vụ sang SENDER
          if (dto.status === 'DELIVERY_FAILED' && isExpressOrder) {
            const existingReturnStop = await tx.routeStop.findFirst({
              where: {
                orderId: order.id,
                stopType: RouteStopType.DELIVERY,
                facilityId: null,
                addressSnapshot: { startsWith: EXPRESS_RETURN_STOP_PREFIX },
                status: { notIn: [RouteStopStatus.FAILED, RouteStopStatus.SKIPPED] },
                route: { status: { in: [RouteStatus.IN_PROGRESS, RouteStatus.ASSIGNED] } },
              },
              select: { id: true },
            });

            if (!existingReturnStop && linkedStops.length > 0) {
              const targetRouteId = linkedStops[0].routeId;
              const failedStopDetail = await tx.routeStop.findUnique({
                where: { id: linkedStops[0].id },
                select: { shipmentId: true },
              });
              const maxSeqRes = await tx.routeStop.aggregate({
                where: { routeId: targetRouteId },
                _max: { sequence: true },
              });
              const nextSequence = (maxSeqRes._max.sequence || 0) + 1;
              const otherOpenStop = await tx.routeStop.findFirst({
                where: {
                  routeId: targetRouteId,
                  status: { in: [RouteStopStatus.PENDING, RouteStopStatus.ARRIVED] },
                },
                select: { id: true },
              });

              await tx.routeStop.create({
                data: {
                  routeId: targetRouteId,
                  shipmentId: failedStopDetail?.shipmentId ?? null,
                  orderId: freshOrder.id,
                  stopType: RouteStopType.DELIVERY,
                  sequence: nextSequence,
                  addressSnapshot: `${EXPRESS_RETURN_STOP_PREFIX} ${
                    freshOrder.pickupAddressText || 'Địa chỉ Người gửi'
                  }`,
                  latitude: freshOrder.pickupLatitude ?? null,
                  longitude: freshOrder.pickupLongitude ?? null,
                  status: otherOpenStop ? RouteStopStatus.PENDING : RouteStopStatus.ARRIVED,
                },
              });

              await tx.route.update({
                where: { id: targetRouteId },
                data: { totalStops: { increment: 1 } },
              });

              updatedOrder = await tx.order.update({
                where: { id: freshOrder.id },
                data: {
                  status: OrderStatus.RETURNING,
                  updatedBy: userId,
                },
              });

              await tx.orderStatusHistory.create({
                data: {
                  orderId: freshOrder.id,
                  status: OrderStatus.RETURNING,
                  changedByUserId: userId,
                  reason:
                    'Người nhận không nhận đơn Hỏa tốc — tài xế đang mang hàng quay đầu trả trực tiếp về Người gửi (phí hoàn 70% cước gốc)',
                },
              });

              if (freshOrder.payment) {
                const pay = freshOrder.payment;
                const returnBreakdown = computeExpressReturnFeeBreakdown(pay);
                const returnFee = returnBreakdown.expressReturnShippingFee;
                const wasReceiverPayer = pay.feePayer === 'RECEIVER';

                await tx.orderPayment.update({
                  where: { id: pay.id },
                  data: {
                    expressReturnShippingFee: new Prisma.Decimal(returnFee),
                    expressReturnCollectionStatus:
                      returnFee > 0 ? CodCollectionStatus.PENDING_COLLECTION : CodCollectionStatus.NOT_APPLICABLE,
                    ...(pay.codCollectionStatus === CodCollectionStatus.PENDING_COLLECTION
                      ? { codCollectionStatus: CodCollectionStatus.NOT_APPLICABLE }
                      : {}),
                    ...(wasReceiverPayer
                      ? {
                          feePayer: 'SENDER',
                          shippingPaymentTiming: ShippingPaymentTiming.ON_PICKUP,
                        }
                      : {}),
                    version: { increment: 1 },
                  },
                });

                if (wasReceiverPayer) {
                  await tx.orderPaymentAudit.create({
                    data: {
                      orderPaymentId: pay.id,
                      field: 'feePayer',
                      oldValue: 'RECEIVER',
                      newValue: 'SENDER',
                      changedByUserId: userId,
                      reason: `Đơn Hỏa tốc hoàn trả trực tiếp Người gửi — chuyển nghĩa vụ 100% cước chiều đi (${returnBreakdown.outboundShippingTotal.toLocaleString('vi-VN')} đ) + 70% cước hoàn (${returnFee.toLocaleString('vi-VN')} đ) sang Người gửi`,
                    },
                  });
                }
              }
            }
          }

          // Cô lập Hỏa tốc: nếu lấy hàng thất bại (PICK_FAILED) tại Stop 1,
          // tự động đóng SKIPPED cho Stop 2 (DELIVERY) trên cùng chuyến và giải phóng Shipment/ShipmentPackage
          if (dto.status === 'PICK_FAILED' && isExpressOrder) {
            const failedRouteIds = Array.from(new Set(linkedStops.map((s) => s.routeId)));
            await tx.routeStop.updateMany({
              where: {
                routeId: { in: failedRouteIds },
                orderId: order.id,
                stopType: RouteStopType.DELIVERY,
                facilityId: null,
                status: { in: [RouteStopStatus.PENDING, RouteStopStatus.ARRIVED] },
              },
              data: { status: RouteStopStatus.SKIPPED },
            });

            const failedStopShipments = await tx.routeStop.findMany({
              where: { id: { in: stopIds } },
              select: { shipmentId: true },
            });
            const shipmentIdsToCancel = Array.from(
              new Set(
                failedStopShipments
                  .map((s) => s.shipmentId)
                  .filter((id): id is string => Boolean(id))
              )
            );
            for (const shpId of shipmentIdsToCancel) {
              const otherActiveStop = await tx.routeStop.findFirst({
                where: {
                  shipmentId: shpId,
                  orderId: { not: order.id },
                  status: { notIn: [RouteStopStatus.FAILED, RouteStopStatus.SKIPPED] },
                },
                select: { id: true },
              });
              if (!otherActiveStop) {
                await tx.shipment.update({
                  where: { id: shpId },
                  data: { status: ShipmentStatus.CANCELLED },
                });
                await tx.shipmentPackage.deleteMany({
                  where: { shipmentId: shpId },
                });
              }
            }
          }
        }
      } else if (dto.status === OrderStatus.CANCELLED) {
        // Khi đơn hàng bị hủy, đóng SKIPPED các stop khách hàng đang mở (PENDING/ARRIVED) để không kẹt chuyến
        await tx.routeStop.updateMany({
          where: {
            orderId: order.id,
            facilityId: null,
            status: { in: [RouteStopStatus.PENDING, RouteStopStatus.ARRIVED] },
            route: {
              status: { in: [RouteStatus.PLANNED, RouteStatus.ASSIGNED, RouteStatus.IN_PROGRESS] },
            },
          },
          data: { status: RouteStopStatus.SKIPPED },
        });
      }

      // Hook hàng đợi hoàn tiền Admin sau CANCELLED (Phase A.3)
      // Không hoàn cước chiều đi khi đơn đã chạy giao thất bại / chuyển hoàn (DELIVERY_FAILED / RETURNED):
      // cả đơn Hỏa tốc lẫn đơn thường đều không hoàn cước chiều đi và tính thêm 70% phí hoàn chiều về.
      const shouldEnqueueRefund = dto.status === OrderStatus.CANCELLED;
      if (shouldEnqueueRefund) {
        await enqueueOrderRefundIfApplicable(tx, {
          orderId: freshOrder.id,
          orderCode: freshOrder.orderCode,
          targetStatus: dto.status,
          triggeredByUserId: userId,
        });
      }

      return { order: updatedOrder, didTransition: true, isExpressOrder };
    });

    if (txResult.didTransition && dto.status === OrderStatus.ARRIVED_ORIGIN_FACILITY) {
      const syncResult = await this.syncPickupRouteHandover(order.id, staffFacilityId || undefined);
      for (const completedRouteId of syncResult.completedRouteIds) {
        await clearRouteLiveGpsById(completedRouteId);
      }
      if (syncResult.shouldBroadcast) {
        getTrackingGateway()?.broadcastRoutesUpdated();
      }
    } else if (
      txResult.didTransition &&
      dto.status === OrderStatus.READY_FOR_PICKUP &&
      txResult.isExpressOrder
    ) {
      // Kích hoạt điều phối Hỏa tốc tức thời ngay khi khách/nhân viên chuyển đơn sang Sẵn sàng lấy hàng
      try {
        const dispatchRes = await expressDispatchService.dispatchExpressOrder(order.id, {
          actorUserId: userId,
        });
        if (dispatchRes.dispatched) {
          const refreshed = await prisma.order.findUnique({ where: { id: order.id } });
          if (refreshed) {
            return refreshed;
          }
        }
      } catch (err) {
        console.warn('[OrderService] Điều phối tự động EXPRESS gặp lỗi nhẹ (đơn vẫn ở READY_FOR_PICKUP):', err);
      }
    } else if (
      txResult.didTransition &&
      (dto.status === OrderStatus.PICK_FAILED ||
        dto.status === OrderStatus.DELIVERED ||
        dto.status === OrderStatus.DELIVERY_FAILED ||
        dto.status === OrderStatus.PICKED_UP ||
        dto.status === OrderStatus.RETURNED ||
        dto.status === OrderStatus.CANCELLED)
    ) {
      getTrackingGateway()?.broadcastRoutesUpdated();
    }

    return txResult.order;
  }

  /**
   * Staff/Admin xác nhận đã hoàn tiền cước thủ công cho đơn đủ điều kiện:
   * - Chỉ hoàn khoản cước trả trước thực thu (tuyệt đối không cộng COD)
   * - Bắt buộc với DELIVERY_FAILED phải đạt tối thiểu 3 lần giao thất bại (hoặc đang RETURNING/RETURNED/CANCELLED/PICK_FAILED)
   * - Ghi RefundTransaction(SUCCESS), gỡ cờ NEED_REFUND/NEED_CASH_REFUND, ghi OrderPaymentAudit
   */
  public async confirmManualRefund(
    idOrCode: string,
    dto: ManualRefundOrderDto,
    userId: string,
    userRoles: string[]
  ) {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idOrCode);
    const order = await prisma.order.findFirst({
      where: isUuid ? { id: idOrCode } : { orderCode: idOrCode },
      include: {
        payment: true,
        package: { select: { id: true, currentFacilityId: true } },
      },
    });

    if (!order) {
      throw new NotFoundException('Không tìm thấy đơn hàng');
    }

    if (userRoles.includes('STAFF') && !userRoles.includes('ADMIN')) {
      const staffScope = await getStaffFacilityScope(userId);
      if (staffScope.allowedFacilityIds.length === 0) {
        throw new ForbiddenException('Bạn không có quyền hoàn tiền do tài khoản chưa được gán kho');
      }

      const requiredFacilityId =
        order.status === OrderStatus.DELIVERY_FAILED ||
        order.status === OrderStatus.RETURNING ||
        order.status === OrderStatus.RETURNED
          ? order.package?.currentFacilityId ?? order.destinationFacilityId
          : order.originFacilityId ?? order.package?.currentFacilityId;

      if (!requiredFacilityId || !staffScope.allowedFacilityIds.includes(requiredFacilityId)) {
        throw new ForbiddenException(
          'Chỉ nhân viên tại bưu cục đang quản lý/lưu giữ đơn hàng mới được xác nhận hoàn tiền thủ công',
          'ORDER_PHYSICAL_FACILITY_FORBIDDEN'
        );
      }
    }

    if (!order.payment) {
      throw new BadRequestException('Đơn hàng không có thông tin thanh toán để hoàn tiền');
    }

    return await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${order.id}))`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${order.payment!.id}))`;

      const freshOrder = await tx.order.findUniqueOrThrow({
        where: { id: order.id },
        include: {
          service: { select: { serviceCode: true } },
          payment: {
            include: {
              transactions: {
                include: { refunds: true },
              },
            },
          },
        },
      });

      const eligibility = canStaffManualRefundOrder({
        orderStatus: freshOrder.status,
        deliveryFailedCount: freshOrder.deliveryFailedCount,
        serviceCode: freshOrder.service?.serviceCode,
      });
      if (!eligibility.allowed) {
        throw new BadRequestException(eligibility.reason || 'Đơn hàng chưa đủ điều kiện hoàn tiền');
      }

      const freshPayment = freshOrder.payment;
      if (!freshPayment) {
        throw new BadRequestException('Đơn hàng không có hồ sơ thanh toán');
      }

      const summary = computeRefundableShippingSummary(freshPayment);
      if (summary.hasPendingRefund) {
        throw new BadRequestException(
          `Đơn hàng [${freshOrder.orderCode}] đang có giao dịch hoàn tiền chờ xử lý trên cổng ZaloPay, không thể xác nhận hoàn thủ công.`
        );
      }
      if (summary.hasSuccessfulRefund || summary.refundableShippingAmount <= 0) {
        throw new BadRequestException(
          `Đơn hàng [${freshOrder.orderCode}] không có khoản cước trả trước nào khả dụng để hoàn (hoặc đã được hoàn tiền trước đó).`
        );
      }

      const requestedAmount =
        dto.amount !== undefined && dto.amount !== null
          ? Math.round(Number(dto.amount))
          : summary.refundableShippingAmount;

      if (!Number.isFinite(requestedAmount) || requestedAmount <= 0) {
        throw new BadRequestException('Số tiền hoàn thủ công phải lớn hơn 0 đ');
      }
      if (requestedAmount > summary.refundableShippingAmount) {
        throw new BadRequestException(
          `Số tiền hoàn (${requestedAmount.toLocaleString()} đ) vượt quá tiền cước thực thu còn lại (${summary.refundableShippingAmount.toLocaleString()} đ). Lưu ý: không hoàn COD chưa thu.`
        );
      }

      const prepayTxs = freshPayment.transactions.filter(
        (t) =>
          t.transactionType === TransactionType.PREPAY_SHIPPING &&
          t.transactionStatus === TransactionStatus.SUCCESS
      );

      let sourceTx =
        prepayTxs.find((t) => t.gatewayProvider !== GatewayProvider.CASH) ?? prepayTxs[0];

      const now = new Date();
      const nowIso = now.toISOString();

      if (!sourceTx) {
        sourceTx = await tx.paymentTransaction.create({
          data: {
            orderPaymentId: freshPayment.id,
            gatewayProvider: GatewayProvider.CASH,
            merchantTransCode: `CASH_SHIP_${freshOrder.orderCode}`,
            amount: summary.collectedShippingAmount,
            shippingAmount: summary.collectedShippingAmount,
            currency: 'VND',
            transactionType: TransactionType.PREPAY_SHIPPING,
            transactionStatus: TransactionStatus.SUCCESS,
            paidAt: freshPayment.shippingCollectedAt || now,
            collectedByDriverId: freshPayment.shippingCollectedByDriverId,
            providerMetadata: {
              createdForManualRefund: true,
            },
          },
          include: { refunds: true },
        });
      }

      const refCode = dto.referenceCode?.trim() || null;
      const cleanReason = dto.reason.trim();
      const merchantRefundCode = `MANUAL_${freshOrder.orderCode}_${Date.now()}`;

      const refundRecord = await tx.refundTransaction.create({
        data: {
          paymentTransactionId: sourceTx.id,
          merchantRefundCode,
          gatewayRefundCode: refCode,
          amount: requestedAmount,
          reasonCode: resolveManualRefundReasonCode(freshOrder.status),
          reason: `[Hoàn thủ công - ${dto.refundChannel}] ${cleanReason}`,
          refundStatus: RefundStatus.SUCCESS,
          requestedByUserId: userId,
          refundedAt: now,
          rawGatewayResponse: {
            mode: 'MANUAL_STAFF_REFUND',
            refundChannel: dto.refundChannel,
            referenceCode: refCode,
            refundedByUserId: userId,
            note: cleanReason,
          },
        },
      });

      const allFlaggedTxs = freshPayment.transactions.filter(
        (t) =>
          t.id === sourceTx.id ||
          t.failureCode === 'NEED_REFUND' ||
          t.failureCode === 'NEED_CASH_REFUND'
      );

      for (const targetTx of allFlaggedTxs) {
        const prevMeta =
          targetTx.providerMetadata &&
          typeof targetTx.providerMetadata === 'object' &&
          !Array.isArray(targetTx.providerMetadata)
            ? (targetTx.providerMetadata as Record<string, any>)
            : {};
        await tx.paymentTransaction.update({
          where: { id: targetTx.id },
          data: {
            failureCode: null,
            failureMessage: null,
            providerMetadata: {
              ...prevMeta,
              needRefund: false,
              needCashRefund: false,
              manualRefunded: true,
              manualRefundChannel: dto.refundChannel,
              manualRefundCode: merchantRefundCode,
              manualRefundReference: refCode,
              manualRefundedAt: nowIso,
              manualRefundedByUserId: userId,
            },
          },
        });
      }

      const isFullyRefunded = requestedAmount >= summary.refundableShippingAmount;
      const hasCollectedCod =
        freshPayment.codCollectionStatus === CodCollectionStatus.COLLECTED ||
        freshPayment.codCollectionStatus === CodCollectionStatus.REMITTED;

      if (isFullyRefunded) {
        await tx.orderPayment.update({
          where: { id: freshPayment.id },
          data: {
            shippingPaymentStatus: PaymentStatus.REFUNDED,
            ...(!hasCollectedCod ? { paymentStatus: PaymentStatus.REFUNDED } : {}),
            version: { increment: 1 },
          },
        });
      }

      await tx.orderPaymentAudit.create({
        data: {
          orderPaymentId: freshPayment.id,
          field: 'manualRefund',
          oldValue: `${freshPayment.shippingPaymentStatus}`,
          newValue: `MANUAL_REFUNDED (${requestedAmount} VND via ${dto.refundChannel})`,
          changedByUserId: userId,
          reason: `${cleanReason}${refCode ? ` [Chứng từ: ${refCode}]` : ''}`,
        },
      });

      await tx.orderStatusHistory.create({
        data: {
          orderId: freshOrder.id,
          status: freshOrder.status,
          changedByUserId: userId,
          reason: `Nhân viên xác nhận hoàn tiền cước thủ công ${requestedAmount.toLocaleString()} đ (${dto.refundChannel}${refCode ? ` - Mã: ${refCode}` : ''}): ${cleanReason}`,
        },
      });

      return {
        orderId: freshOrder.id,
        orderCode: freshOrder.orderCode,
        refundTransactionId: refundRecord.id,
        merchantRefundCode,
        refundedAmount: requestedAmount,
        refundChannel: dto.refundChannel,
        referenceCode: refCode,
        shippingPaymentStatus: isFullyRefunded
          ? PaymentStatus.REFUNDED
          : freshPayment.shippingPaymentStatus,
      };
    });
  }

  /**
   * Cancel order (Soft-delete or state update)
   */
  public async cancelOrder(id: string, userId: string, userRoles: string[]) {
    const order = await prisma.order.findUnique({
      where: { id },
    });

    if (!order) {
      throw new NotFoundException('Không tìm thấy đơn hàng');
    }

    // Enforce ownership for customer
    if (userRoles.includes('CUSTOMER') && !userRoles.includes('ADMIN') && !userRoles.includes('STAFF')) {
      const customerId = await this.getCustomerIdByUserId(userId);
      if (order.customerId !== customerId) {
        throw new ForbiddenException('Bạn không có quyền hủy đơn hàng này');
      }
    }

    if (userRoles.includes('STAFF') && !userRoles.includes('ADMIN')) {
      if (order.createdBy !== userId) {
        const staffProfile = await prisma.staff.findUnique({
          where: { userId },
          select: { assignedFacilityId: true },
        });
        const facilityId = staffProfile?.assignedFacilityId;

        if (!facilityId) {
          throw new ForbiddenException('Bạn không có quyền hủy đơn hàng này do chưa được gán kho');
        }

        const hasScan = await prisma.warehouseScan.findFirst({
          where: {
            facilityId,
            package: {
              orderId: order.id,
            },
          },
        });

        const hasRouteStop = await prisma.routeStop.findFirst({
          where: {
            facilityId,
            shipment: {
              shipmentPackages: {
                some: {
                  package: {
                    orderId: order.id,
                  },
                },
              },
            },
          },
        });

        const isAssignedToStaffFacility = order.originFacilityId === facilityId || order.destinationFacilityId === facilityId;

        if (!hasScan && !hasRouteStop && !isAssignedToStaffFacility) {
          throw new ForbiddenException('Bạn không có quyền hủy đơn hàng không thuộc kho quản lý của bạn');
        }
      }
    }

    // Business rule: Only cancel when status is CREATED or READY_FOR_PICKUP
    const allowedCancelStates: OrderStatus[] = [OrderStatus.CREATED, OrderStatus.READY_FOR_PICKUP];
    if (!allowedCancelStates.includes(order.status)) {
      throw new BadRequestException(`Không thể hủy đơn hàng đang ở trạng thái: ${order.status}`);
    }

    return await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))`;

      // Mark as cancelled
      await tx.order.update({
        where: { id },
        data: {
          status: OrderStatus.CANCELLED,
          updatedBy: userId,
        },
      });

      // Log status history
      await tx.orderStatusHistory.create({
        data: {
          orderId: id,
          status: OrderStatus.CANCELLED,
          changedByUserId: userId,
          reason: 'Khách hàng yêu cầu hủy đơn hàng',
        },
      });

      // Đưa các khoản đã thu trước (ZaloPay online hoặc tiền mặt cước lấy hàng) vào hàng đợi hoàn tiền Admin (không auto-refund ngay)
      await enqueueOrderRefundIfApplicable(tx, {
        orderId: id,
        orderCode: order.orderCode,
        targetStatus: OrderStatus.CANCELLED,
        triggeredByUserId: userId,
      });

      return { success: true };
    });
  }

  private async findNearestFacility(
    lat: number,
    lon: number,
    wardCode?: string | null,
    addressText?: string | null
  ): Promise<string | null> {
    const LAST_MILE_FACILITY_TYPES = ['WARD_STATION', 'LAST_MILE_STATION', 'MICRO_HUB'];
    let facilities = await prisma.facility.findMany({
      where: {
        operatingStatus: 'ACTIVE',
        facilityType: { typeCode: { in: LAST_MILE_FACILITY_TYPES } },
      },
      include: {
        address: {
          include: {
            wardRelation: { select: { provinceCode: true } },
          },
        },
      },
    });

    if (facilities.length === 0) {
      facilities = await prisma.facility.findMany({
        where: { operatingStatus: 'ACTIVE' },
        include: {
          address: {
            include: {
              wardRelation: { select: { provinceCode: true } },
            },
          },
        },
      });
    }

    if (facilities.length === 0) return null;

    const [provinces, wards] = addressText
      ? await Promise.all([
          prisma.province.findMany({
            select: { code: true, name: true, fullName: true, codeName: true },
          }),
          prisma.ward.findMany({
            select: { code: true, name: true, fullName: true, provinceCode: true },
          }),
        ])
      : [[], []];

    const matched = matchFacilityByThreeTiers({
      lat,
      lon,
      wardCode,
      addressText,
      facilities,
      provinces,
      wards,
      calculateDistance: (lat1, lon1, lat2, lon2) =>
        this.geocodingService.calculateDistance(lat1, lon1, lat2, lon2),
    });

    return matched.facilityId;
  }

  /**
   * Process payment for an order
   */
  public async payOrder(orderId: string, paymentMethod: string, userId: string, userRoles: string[]) {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: { payment: true, customer: { include: { user: true } } },
    });

    if (!order) {
      throw new NotFoundException('Không tìm thấy đơn hàng');
    }

    // Verify ownership for customer role
    if (userRoles.includes('CUSTOMER') && !userRoles.includes('ADMIN') && !userRoles.includes('STAFF')) {
      const customerId = await this.getCustomerIdByUserId(userId);
      if (order.customerId !== customerId) {
        throw new ForbiddenException('Bạn không có quyền thực hiện thao tác này');
      }
    }

    if (!order.payment) {
      throw new BadRequestException('Không tìm thấy thông tin thanh toán của đơn hàng');
    }

    if (order.payment.paymentStatus === 'PAID') {
      throw new BadRequestException('Đơn hàng này đã được thanh toán trước đó');
    }

    // Validate payment method
    const validMethods = ['CASH', 'BANK_TRANSFER', 'E_WALLET', 'COD'];
    if (!validMethods.includes(paymentMethod)) {
      throw new BadRequestException('Phương thức thanh toán không hợp lệ');
    }

    // Update payment status to PAID
    const updatedPayment = await prisma.orderPayment.update({
      where: { id: order.payment.id },
      data: {
        paymentStatus: 'PAID',
        paymentMethod: paymentMethod as any,
      },
    });

    console.log(`💳 [PAYMENT] Order ${order.orderCode} paid via ${paymentMethod} by user ${userId}`);
    return {
      orderId: order.id,
      orderCode: order.orderCode,
      paymentStatus: updatedPayment.paymentStatus,
      paymentMethod: updatedPayment.paymentMethod,
      shippingFee: updatedPayment.finalShippingFee,
      codAmount: updatedPayment.finalCodAmount,
    };
  }

  /**
   * Kiểm tra an toàn trước khi cho phép quét nhập kho & phân loại bưu kiện (hỗ trợ cả 2 đầu):
   * 1) Bàn giao chuyến LẤY HÀNG (`PICKUP`):
   *    - Chặn đơn shipper chưa lấy thành công (`PICKUP_ASSIGNED`, `PICKING`, `PICK_FAILED`, `CANCELLED`, `CREATED`, `READY_FOR_PICKUP`)
   *    - Bỏ qua stop đã `FAILED` hoặc `SKIPPED` (dừng sự cố) trên chuyến cũ để không kẹt đơn đã gán lại sang chuyến mới
   *    - Chặn sai bưu cục hoặc nhầm tài xế, bắt buộc quét QR chuyến trên app tài xế
   * 2) Hoàn kho kiện GIAO HÀNG (`DELIVERY`):
   *    - Bắt buộc đúng bưu cục xuất giao (`route.startFacilityId`)
   *    - Bắt buộc quét QR chuyến `DELIVERY` (`expectedRouteRef`) cho cả kiện `DELIVERY_FAILED` lẫn kiện dừng sự cố (`SKIPPED` + chưa hủy)
   *    - Chặn quét nhầm đơn đã `DELIVERED` trong phiên đối soát hoàn kho chuyến `DELIVERY`
   */
  private async validatePickupHandoverForZoneScan(
    order: {
      id: string;
      orderCode: string;
      status: OrderStatus;
      pickupType: string;
      originFacilityId: string | null;
      service?: { serviceCode?: string | null } | null;
    },
    expectedRouteRef?: string,
    targetZoneFacilityId?: string | null,
    dbClient: Prisma.TransactionClient | typeof prisma = prisma
  ): Promise<{
    isDeliveryReturn: boolean;
    isIncidentReturn?: boolean;
    targetRouteId?: string;
    incidentStopId?: string;
    incidentShipmentId?: string | null;
  }> {
    const trimmedRouteRef = expectedRouteRef?.trim();

    // A. Kiểm tra các điểm giao thất bại (FAILED) hoặc dừng sự cố (SKIPPED + không CANCELLED) chưa hoàn kho trên chuyến đang chạy
    const activeReturnDeliveryStops = await dbClient.routeStop.findMany({
      where: {
        stopType: 'DELIVERY',
        facilityId: null,
        status: { in: [RouteStopStatus.FAILED, RouteStopStatus.SKIPPED] },
        route: { status: RouteStatus.IN_PROGRESS },
        OR: [
          { orderId: order.id },
          {
            shipment: {
              shipmentPackages: {
                some: { package: { orderId: order.id } },
              },
            },
          },
        ],
      },
      orderBy: { route: { createdAt: 'desc' } },
      include: {
        route: {
          include: {
            startFacility: {
              select: { id: true, facilityName: true, facilityCode: true },
            },
            endFacility: {
              select: { id: true, facilityName: true, facilityCode: true },
            },
            driverVehicleAssignment: {
              include: {
                driver: {
                  select: { fullName: true, employeeCode: true },
                },
              },
            },
            stops: {
              select: {
                id: true,
                orderId: true,
                stopType: true,
                facilityId: true,
                status: true,
                addressSnapshot: true,
              },
            },
          },
        },
      },
    });

    const pendingReturnDeliveryStops = activeReturnDeliveryStops.filter(
      (s) =>
        (s.status === RouteStopStatus.FAILED &&
          (order.status === OrderStatus.DELIVERY_FAILED || order.status === OrderStatus.RETURNING) &&
          !(
            isExpressServiceCode(order.service?.serviceCode) &&
            s.route.stops?.some(
              (rs: any) =>
                isExpressReturnToSenderStop(rs) &&
                rs.status !== RouteStopStatus.FAILED &&
                rs.status !== RouteStopStatus.SKIPPED
            )
          )) ||
        isIncidentSkippedStop(s.status, order.status)
    );

    const primaryFailedDeliveryStop = pendingReturnDeliveryStops[0];
    const deliveryDriver = primaryFailedDeliveryStop?.route?.driverVehicleAssignment?.driver;
    const deliveryDriverLabel = deliveryDriver
      ? `${deliveryDriver.fullName} (${deliveryDriver.employeeCode})`
      : 'Shipper giao hàng';

    // Nếu người dùng truyền expectedRouteRef: kiểm tra trước xem đây là phiên đối soát chuyến PICKUP hay chuyến DELIVERY hoàn kho
    if (trimmedRouteRef) {
      const isRefUuid =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmedRouteRef);
      const targetRoute = await dbClient.route.findFirst({
        where: isRefUuid
          ? { OR: [{ id: trimmedRouteRef }, { routeCode: trimmedRouteRef }] }
          : { routeCode: trimmedRouteRef },
        include: {
          startFacility: {
            select: { id: true, facilityName: true },
          },
          endFacility: {
            select: { id: true, facilityName: true },
          },
          stops: {
            select: {
              id: true,
              orderId: true,
              shipmentId: true,
              stopType: true,
              status: true,
              facilityId: true,
              addressSnapshot: true,
              shipment: {
                select: {
                  shipmentPackages: {
                    select: {
                      package: { select: { orderId: true } },
                    },
                  },
                },
              },
            },
          },
        },
      });

      if (!targetRoute) {
        throw new NotFoundException(`Không tìm thấy chuyến [${trimmedRouteRef}] để đối soát.`);
      }
      const directExpressIdsOnTarget = extractDirectExpressOrderIds(targetRoute.stops as any);
      const isDirectExpressTargetRoute = directExpressIdsOnTarget.size > 0;

      if (
        targetZoneFacilityId &&
        targetRoute.startFacilityId &&
        targetRoute.startFacilityId !== targetZoneFacilityId &&
        (!isDirectExpressTargetRoute || targetRoute.endFacilityId !== targetZoneFacilityId)
      ) {
        throw new BadRequestException(
          `Cảnh báo sai bưu cục! Chuyến đối soát [${targetRoute.routeCode}] thuộc về [${targetRoute.startFacility?.facilityName || 'bưu cục khác'}], KHÔNG khớp với phân khu kho vừa chọn!`
        );
      }
      if (targetRoute.status !== RouteStatus.IN_PROGRESS) {
        throw new BadRequestException(
          `Chuyến [${targetRoute.routeCode}] không còn ở trạng thái đang bàn giao (${targetRoute.status}).`
        );
      }

      const isDirectExpressDeliveryReturnSession =
        directExpressIdsOnTarget.has(order.id) &&
        targetRoute.stops.some(
          (s) =>
            s.stopType === 'DELIVERY' &&
            !s.facilityId &&
            s.orderId === order.id &&
            (isIncidentSkippedStop(s.status, order.status) ||
              (!targetRoute.stops.some(
                (rs) =>
                  rs.orderId === order.id &&
                  isExpressReturnToSenderStop(rs) &&
                  (rs.status === RouteStopStatus.PENDING || rs.status === RouteStopStatus.ARRIVED)
              ) &&
                (s.status === RouteStopStatus.FAILED ||
                  order.status === OrderStatus.DELIVERY_FAILED ||
                  order.status === OrderStatus.RETURNING)))
        );

      if (
        directExpressIdsOnTarget.has(order.id) &&
        targetRoute.stops.some(
          (rs) =>
            rs.orderId === order.id &&
            isExpressReturnToSenderStop(rs) &&
            (rs.status === RouteStopStatus.PENDING || rs.status === RouteStopStatus.ARRIVED)
        )
      ) {
        throw new BadRequestException(
          `Đơn Hỏa tốc [${order.orderCode}] đang trên lộ trình tài xế hoàn trả trực tiếp về Người gửi, KHÔNG quét nhập kho hoàn!`
        );
      }

      const isDeliveryRouteSession =
        (targetRoute.stops.some((s) => isLastMileDeliveryStop(s as any)) &&
          !targetRoute.stops.some((s) => isLastMilePickupStop(s))) ||
        isDirectExpressDeliveryReturnSession;

      if (isDeliveryRouteSession) {
        const matchingDeliveryStop =
          targetRoute.stops.find((s) => {
            if (s.stopType !== 'DELIVERY' || s.facilityId) return false;
            const belongsToOrder =
              s.orderId === order.id ||
              Boolean(s.shipment?.shipmentPackages?.some((sp) => sp.package?.orderId === order.id));
            return belongsToOrder && isIncidentSkippedStop(s.status, order.status);
          }) ||
          targetRoute.stops.find((s) => {
            if (s.stopType !== 'DELIVERY' || s.facilityId) return false;
            if (s.orderId === order.id) return true;
            return Boolean(
              s.shipment?.shipmentPackages?.some((sp) => sp.package?.orderId === order.id)
            );
          });

        if (!matchingDeliveryStop) {
          if (primaryFailedDeliveryStop && primaryFailedDeliveryStop.route.id !== targetRoute.id) {
            throw new BadRequestException(
              `Cảnh báo nhầm shipper! Bưu kiện hoàn [${order.orderCode}] đang thuộc chuyến của ${deliveryDriverLabel}, KHÔNG thuộc chuyến đang đối soát [${targetRoute.routeCode}].`
            );
          }
          throw new BadRequestException(
            `Bưu kiện [${order.orderCode}] không nằm trong danh sách đơn của chuyến giao hàng [${targetRoute.routeCode}] đang đối soát.`
          );
        }

        if (
          order.status === OrderStatus.DELIVERED ||
          order.status === OrderStatus.COMPLETED
        ) {
          throw new BadRequestException(
            `Đơn [${order.orderCode}] đã giao thành công cho khách, KHÔNG thuộc danh sách kiện giao thất bại cần hoàn kho của chuyến [${targetRoute.routeCode}]!`
          );
        }

        if (
          matchingDeliveryStop.status === RouteStopStatus.DEPARTED &&
          (order.status === OrderStatus.DELIVERY_FAILED ||
            order.status === OrderStatus.AT_HUB ||
            order.status === OrderStatus.READY_FOR_DISPATCH)
        ) {
          throw new BadRequestException(
            `Bưu kiện [${order.orderCode}] đã được quét nhận lại vào kho trước đó!`
          );
        }

        const isIncidentDeliveryStop = isIncidentSkippedStop(
          matchingDeliveryStop.status,
          order.status
        );
        const isFailedDeliveryStop =
          order.status === OrderStatus.DELIVERY_FAILED ||
          matchingDeliveryStop.status === RouteStopStatus.FAILED;

        if (!isFailedDeliveryStop && !isIncidentDeliveryStop) {
          throw new BadRequestException(
            `Đơn [${order.orderCode}] chưa được tài xế xác nhận giao thất bại hoặc dừng sự cố (trạng thái hiện tại: ${order.status}), không thể quét hoàn kho!`
          );
        }

        return {
          isDeliveryReturn: true,
          isIncidentReturn: isIncidentDeliveryStop && !isFailedDeliveryStop,
          targetRouteId: targetRoute.id,
          incidentStopId: matchingDeliveryStop.id,
          incidentShipmentId: matchingDeliveryStop.shipmentId ?? null,
        };
      }

      // Phiên đối soát chuyến PICKUP
      const matchingPickupStop = targetRoute.stops.find(
        (s) => s.stopType === 'PICKUP' && s.orderId === order.id && !s.facilityId
      );

      if (!matchingPickupStop) {
        throw new BadRequestException(
          `Bưu kiện [${order.orderCode}] không nằm trong danh sách đơn của chuyến lấy hàng [${targetRoute.routeCode}] đang đối soát. Hãy đóng phiên đối soát nếu muốn phân loại đơn khác.`
        );
      }

      if (
        matchingPickupStop.status === RouteStopStatus.FAILED ||
        isIncidentSkippedStop(matchingPickupStop.status, order.status)
      ) {
        throw new BadRequestException(
          `Đơn [${order.orderCode}] đã ${
            matchingPickupStop.status === RouteStopStatus.FAILED
              ? 'báo lấy hàng thất bại'
              : 'được dừng sự cố & trả về kho điều phối lại'
          } trên chuyến [${targetRoute.routeCode}] (không có hàng trên xe), không thể quét nhập kho cho chuyến này!`
        );
      }

      const isUnpickedInPickupSession =
        (UNPICKED_BLOCKED_STATUSES as readonly string[]).includes(order.status) ||
        (order.pickupType === 'PICKUP' &&
          (PICKUP_WAITING_INITIAL_STATUSES as readonly string[]).includes(order.status));

      if (isUnpickedInPickupSession) {
        throw new BadRequestException(
          `Không thể nhập kho đơn [${order.orderCode}] thuộc chuyến [${targetRoute.routeCode}] vì trạng thái hiện tại là [${order.status}] — chưa được shipper xác nhận đã lấy hàng!`
        );
      }

      return { isDeliveryReturn: false, targetRouteId: targetRoute.id };
    }

    // Khi CHƯA khóa phiên đối soát QR chuyến (expectedRouteRef trống):
    // 1. Nếu đơn đang là kiện giao thất bại hoặc kiện dừng sự cố trên chuyến DELIVERY đang chạy -> bắt buộc mở phiên đối soát QR chuyến
    if (
      primaryFailedDeliveryStop &&
      (order.status === OrderStatus.DELIVERY_FAILED ||
        isIncidentSkippedStop(primaryFailedDeliveryStop.status, order.status))
    ) {
      if (
        targetZoneFacilityId &&
        primaryFailedDeliveryStop.route.startFacilityId &&
        primaryFailedDeliveryStop.route.startFacilityId !== targetZoneFacilityId &&
        primaryFailedDeliveryStop.route.endFacilityId !== targetZoneFacilityId
      ) {
        const facName =
          primaryFailedDeliveryStop.route.startFacility?.facilityName ||
          primaryFailedDeliveryStop.route.startFacilityId;
        throw new BadRequestException(
          `Cảnh báo sai bưu cục! Kiện hoàn [${order.orderCode}] thuộc chuyến giao hàng của [${facName}], KHÔNG thể quét nhận lại tại bưu cục hiện tại!`
        );
      }
      throw new BadRequestException(
        `Bưu kiện [${order.orderCode}] đang thuộc quyền quản lý hoàn kho của ${deliveryDriverLabel} (chuyến ${primaryFailedDeliveryStop.route.routeCode}). Vui lòng quét mã QR chuyến trên app tài xế khi về bưu cục để mở phiên nhận hàng hoàn trước khi quét kiện!`
      );
    }

    // 2. Kiểm tra chuyến PICKUP đang hoạt động (bỏ qua các stop đã FAILED hoặc SKIPPED của chuyến cũ)
    const activePickupStops = await dbClient.routeStop.findMany({
      where: {
        orderId: order.id,
        stopType: 'PICKUP',
        facilityId: null,
        status: { notIn: [RouteStopStatus.FAILED, RouteStopStatus.SKIPPED] },
        route: {
          status: { in: [RouteStatus.PLANNED, RouteStatus.ASSIGNED, RouteStatus.IN_PROGRESS] },
        },
      },
      orderBy: { route: { createdAt: 'desc' } },
      include: {
        route: {
          include: {
            startFacility: {
              select: { id: true, facilityName: true, facilityCode: true },
            },
            endFacility: {
              select: { id: true, facilityName: true, facilityCode: true },
            },
            driverVehicleAssignment: {
              include: {
                driver: {
                  select: { fullName: true, employeeCode: true },
                },
              },
            },
            stops: {
              select: {
                id: true,
                orderId: true,
                stopType: true,
                facilityId: true,
                status: true,
                addressSnapshot: true,
              },
            },
          },
        },
      },
    });

    const primaryPickupStop = activePickupStops[0];
    const pickupDriver = primaryPickupStop?.route?.driverVehicleAssignment?.driver;
    const pickupDriverLabel = pickupDriver
      ? `${pickupDriver.fullName} (${pickupDriver.employeeCode})`
      : 'Shipper đang phụ trách';

    const isUnpickedPickupOrder =
      (UNPICKED_BLOCKED_STATUSES as readonly string[]).includes(order.status) ||
      (order.pickupType === 'PICKUP' &&
        (PICKUP_WAITING_INITIAL_STATUSES as readonly string[]).includes(order.status));

    if (isUnpickedPickupOrder) {
      const routeInfo = primaryPickupStop
        ? ` thuộc quyền quản lý của ${pickupDriverLabel}`
        : '';
      throw new BadRequestException(
        `Không thể nhập kho đơn [${order.orderCode}]${routeInfo} vì trạng thái hiện tại là [${order.status}] — chưa được shipper xác nhận đã lấy hàng!`
      );
    }

    if (primaryPickupStop && primaryPickupStop.route.status !== RouteStatus.IN_PROGRESS) {
      throw new BadRequestException(
        `Chuyến lấy hàng của ${pickupDriverLabel} chưa bắt đầu chạy (trạng thái: ${primaryPickupStop.route.status}), không thể quét nhập kho đơn [${order.orderCode}].`
      );
    }

    if (
      primaryPickupStop &&
      targetZoneFacilityId &&
      primaryPickupStop.route.startFacilityId &&
      primaryPickupStop.route.startFacilityId !== targetZoneFacilityId
    ) {
      const facName =
        primaryPickupStop.route.startFacility?.facilityName ||
        primaryPickupStop.route.startFacilityId;
      throw new BadRequestException(
        `Cảnh báo sai bưu cục! Bưu kiện [${order.orderCode}] thuộc chuyến lấy hàng của [${facName}], KHÔNG thể quét nhập tại bưu cục hiện tại!`
      );
    }

    if (
      !primaryPickupStop &&
      targetZoneFacilityId &&
      order.originFacilityId &&
      order.originFacilityId !== targetZoneFacilityId &&
      (
        [
          OrderStatus.CREATED,
          OrderStatus.READY_FOR_PICKUP,
          OrderStatus.PICKED_UP,
        ] as OrderStatus[]
      ).includes(order.status)
    ) {
      throw new BadRequestException(
        `Cảnh báo sai bưu cục! Đơn [${order.orderCode}] thuộc bưu cục gửi khác, không thể quét nhập kho ban đầu tại bưu cục này!`
      );
    }

    if (primaryPickupStop && order.status === OrderStatus.PICKED_UP) {
      throw new BadRequestException(
        `Bưu kiện [${order.orderCode}] đang thuộc quyền quản lý của ${pickupDriverLabel}. Vui lòng quét mã QR chuyến trên app của tài xế khi về bưu cục để mở phiên bàn giao trước khi kiểm kiện!`
      );
    }

    return { isDeliveryReturn: false };
  }

  /**
   * Đồng bộ tiến độ bàn giao cho chuyến Lấy hàng chặng cuối (PICKUP) và tự động chốt COMPLETED
   * + giải phóng tài xế khi tất cả kiện hợp lệ của chuyến đã được kho quét nhập kho (bỏ qua stop FAILED).
   */
  private async syncPickupRouteHandover(
    orderId: string,
    facilityId?: string,
    dbClient: Prisma.TransactionClient | typeof prisma = prisma
  ): Promise<{
    summary: {
      routeId: string;
      routeCode: string;
      mode?: 'PICKUP' | 'DELIVERY_RETURN';
      handedOverCount: number;
      requiredCount: number;
      routeCompleted: boolean;
    } | null;
    shouldBroadcast: boolean;
    completedRouteIds: string[];
  }> {
    const activePickupRoutes = await dbClient.route.findMany({
      where: {
        status: RouteStatus.IN_PROGRESS,
        ...(facilityId ? { startFacilityId: facilityId } : {}),
        stops: {
          some: {
            orderId,
            stopType: 'PICKUP',
            facilityId: null,
            status: { notIn: [RouteStopStatus.FAILED, RouteStopStatus.SKIPPED] },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      include: {
        driverVehicleAssignment: true,
        stops: {
          include: {
            order: {
              select: {
                id: true,
                orderCode: true,
                status: true,
              },
            },
          },
        },
      },
    });

    if (activePickupRoutes.length === 0) {
      return { summary: null, shouldBroadcast: false, completedRouteIds: [] };
    }

    let lastSyncedSummary: {
      routeId: string;
      routeCode: string;
      mode?: 'PICKUP' | 'DELIVERY_RETURN';
      handedOverCount: number;
      requiredCount: number;
      routeCompleted: boolean;
    } | null = null;
    let shouldBroadcast = false;
    const completedRouteIds: string[] = [];

    for (const route of activePickupRoutes) {
      await dbClient.routeStop.updateMany({
        where: {
          routeId: route.id,
          orderId,
          stopType: 'PICKUP',
          facilityId: null,
          status: {
            notIn: [RouteStopStatus.DEPARTED, RouteStopStatus.FAILED, RouteStopStatus.SKIPPED],
          },
        },
        data: { status: RouteStopStatus.DEPARTED },
      });
      shouldBroadcast = true;

      // Cập nhật lại snapshot stops cục bộ sau khi đánh dấu DEPARTED
      const updatedStops = route.stops.map((s) =>
        s.orderId === orderId &&
        s.stopType === 'PICKUP' &&
        !s.facilityId &&
        s.status !== RouteStopStatus.FAILED &&
        s.status !== RouteStopStatus.SKIPPED
          ? { ...s, status: RouteStopStatus.DEPARTED }
          : s
      );

      const { handedOverStops, requiredStops, allHandedOver } = evaluatePickupRouteHandover(updatedStops);
      let completedNow = false;

      if (allHandedOver) {
        await dbClient.routeStop.updateMany({
          where: {
            routeId: route.id,
            status: { notIn: [RouteStopStatus.FAILED, RouteStopStatus.SKIPPED] },
          },
          data: { status: RouteStopStatus.DEPARTED },
        });

        const updatedCount = await dbClient.route.updateMany({
          where: { id: route.id, status: RouteStatus.IN_PROGRESS },
          data: {
            status: RouteStatus.COMPLETED,
            completedAt: new Date(),
          },
        });
        completedNow = updatedCount.count > 0;

        if (completedNow) {
          completedRouteIds.push(route.id);
          if (route.driverVehicleAssignmentId) {
            await dbClient.driverVehicleAssignment.update({
              where: { id: route.driverVehicleAssignmentId },
              data: { isActive: true },
            });
          }

          const driverStaffId = route.driverVehicleAssignment?.driverId;
          if (driverStaffId) {
            await dbClient.staff.update({
              where: { id: driverStaffId },
              data: { employmentStatus: DriverEmploymentStatus.ACTIVE },
            });
          }
        }
      }

      lastSyncedSummary = {
        routeId: route.id,
        routeCode: route.routeCode,
        mode: 'PICKUP',
        handedOverCount: handedOverStops.length,
        requiredCount: requiredStops.length,
        routeCompleted: completedNow || allHandedOver,
      };
    }

    return { summary: lastSyncedSummary, shouldBroadcast, completedRouteIds };
  }

  /**
   * Đồng bộ tiến độ hoàn kho cho chuyến GIAO HÀNG chặng cuối (`DELIVERY`) khi nhân viên kho quét nhận lại
   * kiện `DELIVERY_FAILED` hoặc kiện dừng sự cố (`SKIPPED`): đánh dấu stop -> `DEPARTED`, và tự chốt `COMPLETED`
   * + giải phóng tài xế khi toàn bộ các điểm giao hàng đã xong và 100% kiện trên xe đã trả về kho.
   */
  private async syncDeliveryReturnHandover(
    orderId: string,
    facilityId?: string,
    targetRouteId?: string,
    dbClient: Prisma.TransactionClient | typeof prisma = prisma
  ): Promise<{
    summary: {
      routeId: string;
      routeCode: string;
      mode: 'DELIVERY_RETURN';
      handedOverCount: number;
      requiredCount: number;
      routeCompleted: boolean;
    } | null;
    shouldBroadcast: boolean;
    completedRouteIds: string[];
  }> {
    const activeDeliveryRoutes = await dbClient.route.findMany({
      where: {
        status: RouteStatus.IN_PROGRESS,
        ...(targetRouteId ? { id: targetRouteId } : {}),
        ...(facilityId
          ? {
              OR: [{ startFacilityId: facilityId }, { endFacilityId: facilityId }],
            }
          : {}),
        stops: {
          some: {
            stopType: 'DELIVERY',
            facilityId: null,
            status: { in: [RouteStopStatus.FAILED, RouteStopStatus.SKIPPED] },
            OR: [
              { orderId },
              {
                shipment: {
                  shipmentPackages: {
                    some: { package: { orderId } },
                  },
                },
              },
            ],
          },
        },
      },
      include: {
        driverVehicleAssignment: true,
        stops: {
          include: {
            order: {
              select: {
                id: true,
                orderCode: true,
                status: true,
              },
            },
            shipment: {
              include: {
                shipmentPackages: {
                  include: {
                    package: {
                      select: {
                        order: {
                          select: {
                            id: true,
                            orderCode: true,
                            status: true,
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    if (activeDeliveryRoutes.length === 0) {
      return { summary: null, shouldBroadcast: false, completedRouteIds: [] };
    }

    let lastSyncedSummary: {
      routeId: string;
      routeCode: string;
      mode: 'DELIVERY_RETURN';
      handedOverCount: number;
      requiredCount: number;
      routeCompleted: boolean;
    } | null = null;
    let shouldBroadcast = false;
    const completedRouteIds: string[] = [];

    for (const route of activeDeliveryRoutes) {
      const matchingStopIds = route.stops
        .filter((s) => {
          if (
            s.stopType !== 'DELIVERY' ||
            s.facilityId ||
            (s.status !== RouteStopStatus.FAILED && s.status !== RouteStopStatus.SKIPPED)
          ) {
            return false;
          }
          const ord = s.order ?? s.shipment?.shipmentPackages?.[0]?.package?.order;
          if (s.status === RouteStopStatus.SKIPPED && ord?.status === OrderStatus.CANCELLED) {
            return false;
          }
          if (s.orderId === orderId) return true;
          return Boolean(
            s.shipment?.shipmentPackages?.some((sp) => sp.package?.order?.id === orderId)
          );
        })
        .map((s) => s.id);

      if (matchingStopIds.length > 0) {
        await dbClient.routeStop.updateMany({
          where: { id: { in: matchingStopIds } },
          data: { status: RouteStopStatus.DEPARTED },
        });
        shouldBroadcast = true;
      }

      const updatedStops = route.stops.map((s) =>
        matchingStopIds.includes(s.id) ? { ...s, status: RouteStopStatus.DEPARTED } : s
      );

      const { returnedStops, requiredReturnStops, allReturned } =
        evaluateDeliveryReturnHandover(updatedStops);
      let completedNow = false;

      if (allReturned) {
        await dbClient.routeStop.updateMany({
          where: {
            routeId: route.id,
            status: { notIn: [RouteStopStatus.FAILED, RouteStopStatus.SKIPPED] },
          },
          data: { status: RouteStopStatus.DEPARTED },
        });

        const updatedCount = await dbClient.route.updateMany({
          where: { id: route.id, status: RouteStatus.IN_PROGRESS },
          data: {
            status: RouteStatus.COMPLETED,
            completedAt: new Date(),
          },
        });
        completedNow = updatedCount.count > 0;

        if (completedNow) {
          completedRouteIds.push(route.id);
          if (route.driverVehicleAssignmentId) {
            await dbClient.driverVehicleAssignment.update({
              where: { id: route.driverVehicleAssignmentId },
              data: { isActive: true },
            });
          }

          const driverStaffId = route.driverVehicleAssignment?.driverId;
          if (driverStaffId) {
            await dbClient.staff.update({
              where: { id: driverStaffId },
              data: { employmentStatus: DriverEmploymentStatus.ACTIVE },
            });
          }
        }
      }

      lastSyncedSummary = {
        routeId: route.id,
        routeCode: route.routeCode,
        mode: 'DELIVERY_RETURN',
        handedOverCount: returnedStops.length,
        requiredCount: requiredReturnStops.length,
        routeCompleted: completedNow || allReturned,
      };
    }

    return { summary: lastSyncedSummary, shouldBroadcast, completedRouteIds };
  }

  /**
   * Assign package to a facility zone and pack into the appropriate crate (DL/DV/TH) lazily.
   *
   * Backwards compatibility:
   * - Accepts legacy `zoneId` and `_legacyToteCode` from existing Web clients, but IGNORES
   *   client-provided `toteCode` and client zone selection — the backend authoritatively resolves
   *   both the target FacilityZone (via admin hierarchy) and the target ToteBag (via CratePackingService).
   * - Preserves Pickup / Delivery Return handover guards and RETURNING -> delivery zone safety guard.
   */
  public async assignPackageToZone(
    orderCode: string,
    zoneId?: string,
    userId?: string,
    _legacyToteCode?: string,
    expectedRouteRef?: string,
    explicitFacilityIdOrDbClient?: string | typeof prisma,
    dbClientArg?: typeof prisma
  ) {
    const explicitFacilityId =
      typeof explicitFacilityIdOrDbClient === 'string' ? explicitFacilityIdOrDbClient : undefined;
    const dbClient: typeof prisma =
      dbClientArg ??
      (typeof explicitFacilityIdOrDbClient === 'object' && explicitFacilityIdOrDbClient
        ? explicitFacilityIdOrDbClient
        : prisma);

    const cleanCode = (orderCode || '').trim();
    const baseCode = cleanCode.includes('-PKG-') ? cleanCode.split('-PKG-')[0] : cleanCode;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleanCode);

    // Resolve scanning facility context (explicit facilityId > legacy zoneId's facility > staff assigned facility)
    const providedZone = zoneId
      ? await dbClient.facilityZone.findUnique({
          where: { id: zoneId },
          include: { facility: true },
        })
      : null;

    const staff =
      userId && dbClient.staff
        ? await dbClient.staff.findUnique({ where: { userId } })
        : null;
    let targetFacilityId: string | null =
      explicitFacilityId || providedZone?.facilityId || staff?.assignedFacilityId || null;

    const order = await dbClient.order.findFirst({
      where: isUuid
        ? { OR: [{ id: cleanCode }, { orderCode: cleanCode }, { orderCode: baseCode }, { package: { id: cleanCode } }] }
        : {
            OR: [
              { orderCode: cleanCode },
              { orderCode: baseCode },
              { package: { packageCode: cleanCode } },
              { package: { packageCode: baseCode } },
            ],
          },
      include: {
        service: true,
        package: {
          include: {
            shipmentPackages: true,
          },
        },
        pickupAddress: {
          include: {
            wardRelation: { include: { province: true } },
          },
        },
        deliveryAddress: {
          include: {
            wardRelation: { include: { province: true } },
          },
        },
        originFacility: {
          include: {
            province: true,
            address: { include: { wardRelation: { include: { province: true } } } },
          },
        },
        destinationFacility: {
          include: {
            province: true,
            address: { include: { wardRelation: { include: { province: true } } } },
          },
        },
      },
    });

    if (!order) {
      const notFoundMsg = formatWarehouseErrorMessage('NOT_FOUND', {
        rawCode: cleanCode || orderCode,
      });
      if (targetFacilityId && dbClient === prisma) {
        await cratePackingService.recordPackingException({
          rawCode: cleanCode || orderCode,
          facilityId: targetFacilityId,
          reasonCode: 'NOT_FOUND',
          message: notFoundMsg.message,
          details: notFoundMsg.details,
        });
      }
      throw new NotFoundException(notFoundMsg.message, 'NOT_FOUND', notFoundMsg.details);
    }

    if (!targetFacilityId) {
      targetFacilityId = order.originFacilityId || order.destinationFacilityId || null;
    }

    if (!targetFacilityId) {
      throw new NotFoundException('Không xác định được kho / bưu cục đang thực hiện quét mã');
    }

    // Authoritative backend zone resolution via administrative hierarchy & facility tier
    const currentFacility = dbClient.facility
      ? await dbClient.facility.findUnique({
          where: { id: targetFacilityId },
          include: {
            province: true,
            address: {
              include: {
                wardRelation: { include: { province: true } },
              },
            },
            facilityZones: true,
          },
        })
      : providedZone?.facility
        ? {
            id: providedZone.facility.id,
            facilityCode: (providedZone.facility as any).facilityCode || 'FAC-MOCK',
            facilityName: providedZone.facility.facilityName,
            provinceCode: null,
            province: null,
            address: null,
            facilityZones: [providedZone],
          }
        : null;

    if (!currentFacility || currentFacility.facilityZones.length === 0) {
      throw new NotFoundException('Không tìm thấy Phân Khu Kho phù hợp tại kho hiện tại');
    }

    const currentFacilityProvinceCode =
      currentFacility.provinceCode ||
      currentFacility.province?.code ||
      currentFacility.address?.wardRelation?.provinceCode ||
      '';
    const currentFacilityWardCode =
      currentFacility.address?.wardCode ||
      currentFacility.address?.wardRelation?.code ||
      '';

    const destWardCode =
      order.deliveryAddress?.wardCode ||
      order.deliveryAddress?.wardRelation?.code ||
      order.destinationFacility?.address?.wardCode ||
      order.destinationFacility?.address?.wardRelation?.code;
    const originWardCode =
      order.pickupAddress?.wardCode ||
      order.pickupAddress?.wardRelation?.code ||
      order.originFacility?.address?.wardCode ||
      order.originFacility?.address?.wardRelation?.code;

    const destProvinceCode =
      order.deliveryAddress?.wardRelation?.provinceCode ||
      order.destinationFacility?.provinceCode ||
      order.destinationFacility?.province?.code ||
      order.destinationFacility?.address?.wardRelation?.provinceCode;
    const originProvinceCode =
      order.pickupAddress?.wardRelation?.provinceCode ||
      order.originFacility?.provinceCode ||
      order.originFacility?.province?.code ||
      order.originFacility?.address?.wardRelation?.provinceCode;

    const destProvinceCodeName =
      order.deliveryAddress?.wardRelation?.province?.codeName ||
      order.destinationFacility?.province?.codeName ||
      order.destinationFacility?.address?.wardRelation?.province?.codeName;
    const destRegionId =
      order.deliveryAddress?.wardRelation?.province?.administrativeRegionId ||
      order.destinationFacility?.province?.administrativeRegionId ||
      order.destinationFacility?.address?.wardRelation?.province?.administrativeRegionId;
    const originProvinceCodeName =
      order.pickupAddress?.wardRelation?.province?.codeName ||
      order.originFacility?.province?.codeName ||
      order.originFacility?.address?.wardRelation?.province?.codeName;
    const originRegionId =
      order.pickupAddress?.wardRelation?.province?.administrativeRegionId ||
      order.originFacility?.province?.administrativeRegionId ||
      order.originFacility?.address?.wardRelation?.province?.administrativeRegionId;

    const destProvinceName =
      order.deliveryAddress?.wardRelation?.province?.name ||
      order.destinationFacility?.province?.name;
    const originProvinceName =
      order.pickupAddress?.wardRelation?.province?.name ||
      order.originFacility?.province?.name;

    const shouldAutoPromoteToReturning =
      order.status === OrderStatus.DELIVERY_FAILED &&
      (order.deliveryFailedCount ?? 0) >= 3 &&
      !isExpressServiceCode(order.service?.serviceCode);
    const effectiveOrderStatusForSort = shouldAutoPromoteToReturning
      ? OrderStatus.RETURNING
      : order.status;

    const routingTarget = resolveReturnRoutingTarget({
      orderStatus: effectiveOrderStatusForSort,
      serviceCode: order.service?.serviceCode,
      currentFacilityId: currentFacility.id,
      currentFacilityProvinceCode,
      currentFacilityWardCode,
      originFacilityId: order.originFacilityId,
      originWardCode,
      originProvinceCode,
      originProvinceCodeName,
      originProvinceName,
      originRegionId,
      originFacilityName: order.originFacility?.facilityName,
      destFacilityId: order.destinationFacilityId,
      destWardCode,
      destProvinceCode,
      destProvinceCodeName,
      destProvinceName,
      destRegionId,
      destFacilityName: order.destinationFacility?.facilityName,
    });

    const isIntraWard = routingTarget.isIntraWard;
    const isIntraProvince = routingTarget.isIntraProvince;

    const matchedZone = matchFacilityZoneByAdminHierarchy(currentFacility.facilityZones, {
      originWardCode,
      destWardCode,
      originProvinceCode,
      destProvinceCode: routingTarget.targetProvinceCode,
      destProvinceCodeName: routingTarget.targetProvinceCodeName,
      destRegionId: routingTarget.targetRegionId,
      isIntraWard,
      isIntraProvince,
      isReturnOrder: effectiveOrderStatusForSort === OrderStatus.RETURNING,
      destFacilityName: routingTarget.targetFacilityName,
      destProvinceName: routingTarget.targetProvinceName,
    });

    if (!matchedZone) {
      throw new NotFoundException('Không tìm thấy Phân Khu Kho phù hợp');
    }

    const resolvedZone = {
      ...matchedZone,
      facility: currentFacility,
    };

    const runtimeConfig = await warehouseConfigService.getRuntimeConfig(dbClient);

    const txOutcome = await withDbRetry(
      () =>
        dbClient.$transaction(
          async (tx) => {
            // PR #17: Acquire route-level advisory lock BEFORE reading/writing to serialize with incident-stop & parallel scans
            const trimmedRef = expectedRouteRef?.trim();
            let lockRouteId: string | null = null;
            if (trimmedRef) {
              const isRefUuid =
                /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmedRef);
              const refRoute = await tx.route.findFirst({
                where: isRefUuid
                  ? { OR: [{ id: trimmedRef }, { routeCode: trimmedRef }] }
                  : { routeCode: trimmedRef },
                select: { id: true },
              });
              lockRouteId = refRoute?.id ?? null;
            } else {
              const activeStopForLock = await tx.routeStop.findFirst({
                where: {
                  facilityId: null,
                  route: { status: RouteStatus.IN_PROGRESS },
                  OR: [
                    { orderId: order.id },
                    {
                      shipment: {
                        shipmentPackages: { some: { package: { orderId: order.id } } },
                      },
                    },
                  ],
                },
                orderBy: { route: { createdAt: 'desc' } },
                select: { routeId: true },
              });
              lockRouteId = activeStopForLock?.routeId ?? null;
            }

            if (lockRouteId) {
              // Khóa giao dịch theo route trước mọi bước đọc/ghi để tuần tự hóa với incident-stop & các lượt quét kho song song
              await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'route:' + lockRouteId}))`;
            }

            const freshOrder = await tx.order.findUniqueOrThrow({
              where: { id: order.id },
              include: {
                service: true,
                package: {
                  include: {
                    shipmentPackages: true,
                  },
                },
              },
            });

            if (
              freshOrder.status === OrderStatus.RETURNED ||
              freshOrder.status === OrderStatus.CANCELLED
            ) {
              const statusLabel = freshOrder.status === OrderStatus.CANCELLED ? 'đã hủy' : 'đã hoàn trả';
              throw new BadRequestException(
                `Đơn hàng ${freshOrder.orderCode} ${statusLabel}, không thể phân loại vào kho.`
              );
            }

            const validationRes = await this.validatePickupHandoverForZoneScan(
              freshOrder,
              expectedRouteRef,
              currentFacility.id,
              tx
            );

            // Preserve safety guard when a RETURNING order is explicitly scanned into a delivery/dispatch zone
            // (allow automatic reverse-return routing at intermediate hubs without a RETURN zone)
            if (
              !validationRes.isDeliveryReturn &&
              freshOrder.status === OrderStatus.RETURNING &&
              providedZone &&
              (providedZone.zoneCode === 'ZONE-W-LOCAL-DELIVERY' ||
                providedZone.zoneCode === 'ZONE-W-PROVINCE-DISPATCH')
            ) {
              throw new BadRequestException(
                `Đơn hàng ${freshOrder.orderCode} đang chuyển hoàn, không thể phân loại vào khu xuất đi giao.`
              );
            }

            let pkg = freshOrder.package;
            if (!pkg) {
              const createdPkg = await tx.package.create({
                data: {
                  orderId: freshOrder.id,
                  packageCode: `PKG-${freshOrder.orderCode.replace(/^ORD-/, '')}`,
                  weight: 1.0,
                  length: 10,
                  width: 10,
                  height: 10,
                  volume: 0.001,
                },
                include: {
                  shipmentPackages: true,
                },
              });
              pkg = createdPkg;
            }

            const targetShipmentId: string | undefined =
              pkg.shipmentPackages?.[0]?.shipmentId ||
              validationRes.incidentShipmentId ||
              undefined;

            const autoPromoteToReturning =
              freshOrder.status === OrderStatus.DELIVERY_FAILED &&
              (freshOrder.deliveryFailedCount ?? 0) >= 3 &&
              !isExpressServiceCode(freshOrder.service?.serviceCode);

            if (autoPromoteToReturning) {
              await tx.order.update({
                where: { id: freshOrder.id },
                data: {
                  status: OrderStatus.RETURNING,
                  updatedBy: userId || undefined,
                },
              });
              freshOrder.status = OrderStatus.RETURNING;
            }

            const packOut = await cratePackingService.packSinglePackageInTx(tx, {
              pkg,
              order: freshOrder,
              facilityId: currentFacility.id,
              facilityCode: currentFacility.facilityCode,
              zone: resolvedZone,
              scannedByUserId: userId || freshOrder.customerId,
              targetShipmentId,
              runtimeConfig,
            });

            // Exception path: leave Package.currentZoneId, Order.status & stops untouched!
            if (packOut.isException) {
              return {
                isException: true as const,
                exception: packOut.exception,
              };
            }

            if (validationRes.isDeliveryReturn) {
              if (validationRes.isIncidentReturn) {
                const keepReturningExpress =
                  freshOrder.status === OrderStatus.RETURNING &&
                  isExpressServiceCode(freshOrder.service?.serviceCode);
                const nextOrderStatus = keepReturningExpress
                  ? OrderStatus.RETURNING
                  : OrderStatus.AT_HUB;
                const nextShipmentStatus = keepReturningExpress
                  ? ShipmentStatus.RETURNING
                  : ShipmentStatus.AT_HUB;

                // Hoàn kho kiện sự cố phương tiện/tài xế:
                // - Nếu là chặng đi giao -> chuyển về AT_HUB (không tăng deliveryFailedCount)
                // - Nếu là chặng hoàn Người gửi Hỏa tốc -> giữ nguyên RETURNING để không bị HUB_DELIVERY bốc nhầm đi giao lại Người nhận
                await tx.order.update({
                  where: { id: freshOrder.id },
                  data: {
                    status: nextOrderStatus,
                    updatedBy: userId || undefined,
                  },
                });

                if (validationRes.incidentShipmentId) {
                  await tx.shipment.update({
                    where: { id: validationRes.incidentShipmentId },
                    data: {
                      status: nextShipmentStatus,
                      updatedBy: userId || undefined,
                    },
                  });
                }

                await tx.orderStatusHistory.create({
                  data: {
                    orderId: freshOrder.id,
                    status: nextOrderStatus,
                    changedByUserId: userId,
                    reason: keepReturningExpress
                      ? `Kho đã quét nhận lại kiện hoàn Hỏa tốc từ chuyến gặp sự cố vào ${resolvedZone.zoneName} (${resolvedZone.zoneCode}) — Sọt ${packOut.shortCode} tại ${currentFacility.facilityName} (giữ nguyên RETURNING chờ trả Người gửi).`
                      : `Kho đã quét nhận lại bưu kiện từ chuyến giao dừng sự cố vào ${resolvedZone.zoneName} (${resolvedZone.zoneCode}) — Sọt ${packOut.shortCode} tại ${currentFacility.facilityName} — sẵn sàng điều phối giao lại (không tính lượt giao thất bại).`,
                  },
                });

                // 2. Đồng bộ stop SKIPPED -> DEPARTED & kiểm tra chốt chuyến nếu đủ kiện
                const deliverySync = await this.syncDeliveryReturnHandover(
                  freshOrder.id,
                  currentFacility.id,
                  validationRes.targetRouteId,
                  tx
                );

                // 3. Sau cùng mới xóa ShipmentPackage cũ để lần chạy AI Gom Cụm tiếp theo gán được Shipment mới
                await tx.shipmentPackage.deleteMany({
                  where: { packageId: pkg.id },
                });

                return {
                  isException: false as const,
                  packOut,
                  pickupHandover: deliverySync.summary,
                  shouldBroadcast: deliverySync.shouldBroadcast,
                  completedRouteIds: deliverySync.completedRouteIds,
                };
              }

              // Bàn giao hoàn kho kiện GIAO THẤT BẠI:
              // - Nếu >= 3 lần (đã auto-promote ở trên): giữ RETURNING.
              // - Nếu < 3 lần: tự động chuyển về AT_HUB (giữ nguyên deliveryFailedCount) để AI Gom Cụm điều phối giao lại luôn, không cần thao tác tay từng đơn.
              const nextStatusAfterReturnScan = autoPromoteToReturning
                ? OrderStatus.RETURNING
                : OrderStatus.AT_HUB;

              if (!autoPromoteToReturning) {
                await tx.order.update({
                  where: { id: freshOrder.id },
                  data: {
                    status: OrderStatus.AT_HUB,
                    updatedBy: userId || undefined,
                  },
                });
              } else {
                await tx.order.update({
                  where: { id: freshOrder.id },
                  data: {
                    updatedBy: userId || undefined,
                  },
                });
              }

              await tx.orderStatusHistory.create({
                data: {
                  orderId: freshOrder.id,
                  status: nextStatusAfterReturnScan,
                  changedByUserId: userId,
                  reason: autoPromoteToReturning
                    ? `Bưu cục ${currentFacility.facilityName} đã tiếp nhận lại kiện hàng sau ${freshOrder.deliveryFailedCount ?? 3} lần giao không thành công và đang tiến hành chuyển hoàn về người gửi.`
                    : `Bưu cục ${currentFacility.facilityName} đã tiếp nhận lại kiện hàng sau lần giao chưa thành công và đang sắp xếp giao lại.`,
                },
              });

              const deliverySync = await this.syncDeliveryReturnHandover(
                freshOrder.id,
                currentFacility.id,
                validationRes.targetRouteId,
                tx
              );
              return {
                isException: false as const,
                packOut,
                pickupHandover: deliverySync.summary,
                shouldBroadcast: deliverySync.shouldBroadcast,
                completedRouteIds: deliverySync.completedRouteIds,
              };
            }

            // Bảo vệ trạng thái khi quét phân khu lại đối với đơn đang chuyển hoàn (RETURNING);
            // riêng DELIVERY_FAILED (< 3 lần) tự động chuyển về AT_HUB để sẵn sàng giao lại.
            if (
              freshOrder.status === OrderStatus.RETURNING ||
              freshOrder.status === OrderStatus.DELIVERY_FAILED
            ) {
              const targetNonDeliveryStatus =
                freshOrder.status === OrderStatus.RETURNING
                  ? OrderStatus.RETURNING
                  : OrderStatus.AT_HUB;

              await tx.order.update({
                where: { id: freshOrder.id },
                data: {
                  ...(targetNonDeliveryStatus !== freshOrder.status
                    ? { status: targetNonDeliveryStatus }
                    : {}),
                  updatedBy: userId || undefined,
                },
              });

              await tx.orderStatusHistory.create({
                data: {
                  orderId: freshOrder.id,
                  status: targetNonDeliveryStatus,
                  changedByUserId: userId,
                  reason: autoPromoteToReturning
                    ? `Bưu cục ${currentFacility.facilityName} đã tiếp nhận lại kiện hàng sau ${freshOrder.deliveryFailedCount ?? 3} lần giao không thành công và đang tiến hành chuyển hoàn về người gửi.`
                    : targetNonDeliveryStatus === OrderStatus.RETURNING
                      ? `Bưu cục ${currentFacility.facilityName} đã tiếp nhận và phân loại kiện hàng chuyển hoàn.`
                      : `Bưu cục ${currentFacility.facilityName} đã tiếp nhận lại kiện hàng sau lần giao chưa thành công và đang sắp xếp giao lại.`,
                },
              });

              return {
                isException: false as const,
                packOut,
                pickupHandover: null,
                shouldBroadcast: false,
                completedRouteIds: [] as string[],
              };
            }

            const targetStatus = OrderStatus.AT_HUB;

            await tx.order.update({
              where: { id: freshOrder.id },
              data: {
                updatedBy: userId || undefined,
                status: targetStatus,
                ...(!freshOrder.originFacilityId && currentFacility.id
                  ? { originFacilityId: currentFacility.id }
                  : {}),
              },
            });

            await tx.orderStatusHistory.create({
              data: {
                orderId: freshOrder.id,
                status: targetStatus,
                changedByUserId: userId,
                reason: `Bưu kiện đã được phân loại vào ${resolvedZone.zoneName} (${resolvedZone.zoneCode}) — Sọt ${packOut.shortCode} tại ${currentFacility.facilityName}`,
              },
            });

            const syncResult = await this.syncPickupRouteHandover(
              freshOrder.id,
              currentFacility.id,
              tx
            );
            return {
              isException: false as const,
              packOut,
              pickupHandover: syncResult.summary,
              shouldBroadcast: syncResult.shouldBroadcast,
              completedRouteIds: syncResult.completedRouteIds,
            };
          },
          { timeout: 10000 }
        ),
      3
    );

    if (txOutcome.isException) {
      const savedException = await cratePackingService.recordPackingException(txOutcome.exception);
      return {
        isException: true as const,
        orderCode: order.orderCode,
        message: txOutcome.exception.message,
        details: txOutcome.exception.details,
        exception: {
          id: savedException.id,
          rawCode: savedException.rawCode,
          reasonCode: savedException.reasonCode,
          message: savedException.message,
          details: txOutcome.exception.details,
          facilityId: savedException.facilityId,
          orderId: savedException.orderId,
          packageId: savedException.packageId,
          resolved: savedException.resolved,
          occurrenceCount: savedException.occurrenceCount,
          lastSeenAt: savedException.lastSeenAt,
          createdAt: savedException.createdAt,
        },
      };
    }

    const { packOut, pickupHandover, shouldBroadcast, completedRouteIds } = txOutcome;

    for (const completedRouteId of completedRouteIds) {
      await clearRouteLiveGpsById(completedRouteId);
    }

    if (shouldBroadcast) {
      getTrackingGateway()?.broadcastRoutesUpdated();
    }

    // Emit frozen crate alert over Socket.IO ONCE when overdue (anti-spam via frozenAlertSentAt)
    if (dbClient === prisma) {
      const frozenStatus = computeFrozenCrateStatus(
        {
          id: packOut.toteId,
          toteCode: packOut.toteCode,
          zoneCode: resolvedZone.zoneCode,
          storageType: packOut.storageType,
          status: packOut.crateLoad.status,
          openedAt: packOut.crateLoad.openedAt,
        },
        runtimeConfig.frozenMaxOpenMinutes
      );
      if (frozenStatus.isFrozenOverdue && frozenStatus.frozenWarning) {
        await cratePackingService.claimAndEmitFrozenAlerts(
          currentFacility.id,
          [
            {
              toteId: packOut.toteId,
              toteCode: packOut.toteCode,
              shortCode: packOut.shortCode,
              zoneCode: resolvedZone.zoneCode,
              openMinutes: frozenStatus.openMinutes,
              maxOpenMinutes: frozenStatus.maxOpenMinutes,
              message: frozenStatus.frozenWarning,
              frozenAlertSentAt: packOut.crateLoad.frozenAlertSentAt ?? null,
            },
          ],
          true
        );
      }
    }

    return {
      isException: false as const,
      // Legacy fields (100% backwards-compatible with existing Web UI)
      orderCode: order.orderCode,
      zoneCode: resolvedZone.zoneCode,
      zoneName: resolvedZone.zoneName,
      facilityName: currentFacility.facilityName,
      toteCode: packOut.toteCode,
      pickupHandover,
      // Enriched Step 2 fields
      toteId: packOut.toteId,
      shortCode: packOut.shortCode,
      storageType: packOut.storageType,
      storageTypeLabel: packOut.storageTypeLabel,
      alreadyInCrate: packOut.alreadyInCrate,
      instruction: packOut.instruction,
      placementOrder: packOut.placementOrder,
      placeOnTop: packOut.placeOnTop,
      rotatedDims: packOut.rotatedDims,
      isNewCrate: packOut.isNewCrate,
      crateAutoSealed: packOut.crateAutoSealed,
      crateLoad: packOut.crateLoad,
      warnings: packOut.warnings,
    };
  }

  /**
   * Get recent sorting scans for current facility / staff with active toteCode
   */
  public async getSortingHistory(userId: string, facilityId?: string) {
    const whereCondition: any = {
      packageId: { not: null },
    };

    if (facilityId) {
      whereCondition.facilityId = facilityId;
    } else {
      whereCondition.scannedBy = userId;
    }

    const scans = await prisma.warehouseScan.findMany({
      where: whereCondition,
      take: 50,
      orderBy: { scannedAt: 'desc' },
      include: {
        toteBag: true,
        package: {
          include: {
            order: true,
            currentZone: true,
          },
        },
      },
    });

    const uniqueMap = new Map<string, any>();
    for (const s of scans) {
      if (!s.package) continue;
      const orderCode = s.package.order?.orderCode || s.package.packageCode || 'ORD-UNKNOWN';

      if (!uniqueMap.has(s.packageId!)) {
        const zoneCode = s.package.currentZone?.zoneCode || s.toteBag?.zoneCode || 'ZONE-P-INBOUND';
        const zoneName = s.package.currentZone?.zoneName || 'Bãi Nhập Hàng Xe Tải Bưu Cục';
        const toteCode = s.toteBag?.toteCode || null;
        const shortCode = toteCode ? extractShortToteCode(toteCode) : 'Chờ xếp sọt';
        const storageType = (s.toteBag?.storageType || s.package.storageType || 'NORMAL') as StorageType;

        uniqueMap.set(s.packageId!, {
          id: s.id,
          code: orderCode,
          packageCode: orderCode,
          type: 'ORDER',
          status: 'SUCCESS',
          scannedAt: new Date(s.scannedAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }),
          message: toteCode
            ? WarehouseMessages.sortInstruction(shortCode)
            : 'Đã hạ bãi nhập kho — chờ quét phân loại vào sọt',
          zoneCode,
          zoneName,
          toteCode: toteCode || '',
          shortCode,
          storageType,
          storageTypeLabel: STORAGE_TYPE_LABEL_VI[storageType] || 'Thường',
          placementOrder: s.placementOrder ?? null,
          placeOnTop: Boolean(s.placeOnTop),
          sortedAt: new Date(s.scannedAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }),
        });
      }
    }

    return Array.from(uniqueMap.values()).slice(0, 20);
  }

  /**
   * Seal a tote bag (OPEN -> SEALED). Strictly lazy: DOES NOT auto-create the next OPEN tote.
   */
  public async sealToteBag(toteCode: string) {
    const cleanCode = (toteCode || '').trim();
    const existing = await prisma.toteBag.findUnique({
      where: { toteCode: cleanCode },
    });

    if (!existing) {
      const notFoundMsg = formatWarehouseErrorMessage('TOTE_NOT_FOUND', { rawCode: cleanCode });
      throw new NotFoundException(notFoundMsg.message, 'TOTE_NOT_FOUND', notFoundMsg.details);
    }

    const shortCode = extractShortToteCode(existing.toteCode);

    if (existing.status === 'LOADED') {
      throw new BadRequestException(
        WarehouseMessages.crateSealedAlreadyLoaded(shortCode),
        [],
        'TOTE_ALREADY_LOADED'
      );
    }

    const sealedTote = await prisma.toteBag.update({
      where: { id: existing.id },
      data: {
        status: 'SEALED',
        sealedAt: existing.sealedAt || new Date(),
      },
    });

    return {
      sealedTote,
      shortCode,
      message: WarehouseMessages.crateManualSealed(shortCode),
      nextToteCode: null,
    };
  }

  /**
   * Get all active and sealed totes grouped by zoneCode for facility.
   * Strictly LAZY: NEVER pre-creates empty OPEN totes.
   * Computes FROZEN open-duration alerts and emits Socket.IO event when overdue.
   */
  public async getZoneTotes(facilityId?: string, includeLoaded: boolean = false) {
    const targetFacilityId = facilityId;

    const [dbZones, dbTotes, runtimeConfig] = await Promise.all([
      prisma.facilityZone.findMany({
        where: targetFacilityId ? { facilityId: targetFacilityId } : {},
        select: { zoneCode: true, zoneName: true },
      }),
      prisma.toteBag.findMany({
        where: targetFacilityId ? { facilityId: targetFacilityId } : {},
        include: {
          destinationFacility: {
            select: { id: true, facilityCode: true, facilityName: true },
          },
        },
        orderBy: [{ createdAt: 'desc' }],
      }),
      warehouseConfigService.getRuntimeConfig(),
    ]);

    const activeZoneCodes = dbZones.map((z) => z.zoneCode);

    const scansWhere: any = { toteBagId: { not: null } };
    if (targetFacilityId) {
      scansWhere.facilityId = targetFacilityId;
    }

    const scans = await prisma.warehouseScan.findMany({
      where: scansWhere,
      orderBy: { scannedAt: 'desc' },
      select: {
        toteBagId: true,
        packageId: true,
        shipmentId: true,
        package: {
          select: {
            weight: true,
            length: true,
            width: true,
            height: true,
            order: {
              select: { status: true },
            },
          },
        },
      },
    });

    const toteStatusMap = new Map<string, string>();
    for (const tote of dbTotes) {
      toteStatusMap.set(tote.id, tote.status || 'OPEN');
    }

    const totePackageSetMap = new Map<string, Set<string>>();
    const loadedToteShipmentIdMap = new Map<string, string>();
    for (const s of scans) {
      if (s.toteBagId && s.shipmentId && toteStatusMap.get(s.toteBagId) === 'LOADED' && !loadedToteShipmentIdMap.has(s.toteBagId)) {
        loadedToteShipmentIdMap.set(s.toteBagId, s.shipmentId);
      }
      if (s.toteBagId && s.packageId) {
        const toteStatus = toteStatusMap.get(s.toteBagId) || 'OPEN';
        const ordStatus = s.package?.order?.status;
        if (
          toteStatus === 'OPEN' &&
          ordStatus &&
          DEPARTED_FROM_OPEN_TOTE_ORDER_STATUSES.has(ordStatus)
        ) {
          continue;
        }
        if (!totePackageSetMap.has(s.toteBagId)) {
          totePackageSetMap.set(s.toteBagId, new Set());
        }
        totePackageSetMap.get(s.toteBagId)!.add(s.packageId);
      }
    }

    const zoneTotesMap = new Map<string, any[]>();
    for (const zCode of activeZoneCodes) {
      zoneTotesMap.set(zCode, []);
    }

    const loadedShipmentIds = Array.from(new Set(loadedToteShipmentIdMap.values()));
    const loadedShipments = loadedShipmentIds.length
      ? await prisma.shipment.findMany({
          where: { id: { in: loadedShipmentIds } },
          include: TOTE_SHIPMENT_TRANSPORT_INCLUDE,
        })
      : [];
    const transportInfoByShipmentId = new Map<string, ToteTransportInfo>();
    for (const sh of loadedShipments) {
      const info = buildToteTransportInfo(sh);
      if (info) transportInfoByShipmentId.set(sh.id, info);
    }

    const now = new Date();
    const overdueFrozenAlerts: Array<FrozenCrateAlertItem & { frozenAlertSentAt: Date | null }> = [];

    for (const tote of dbTotes) {
      // By default on the warehouse floor, hide totes that have already departed on a truck (LOADED)
      if (!includeLoaded && tote.status === 'LOADED') {
        continue;
      }

      const zoneCode = tote.zoneCode;
      if (!zoneTotesMap.has(zoneCode)) {
        zoneTotesMap.set(zoneCode, []);
      }

      const storageType = (tote.storageType || 'NORMAL') as StorageType;
      const shortCode = extractShortToteCode(tote.toteCode);
      const isLegacy =
        !isValidStandardToteCode(tote.toteCode, storageType) ||
        tote.maxWeightKg === null ||
        tote.innerLengthCm === null;

      const currentWeightKg = Number(tote.currentWeightKg || 0);
      const currentVolumeCm3 = Number(tote.currentVolumeCm3 || 0);
      const maxWeightKg = tote.maxWeightKg !== null ? Number(tote.maxWeightKg) : null;
      const tareWeightKg = tote.tareWeightKg !== null ? Number(tote.tareWeightKg) : null;
      const maxFillRatio = tote.maxFillRatio !== null ? Number(tote.maxFillRatio) : null;
      const innerL = tote.innerLengthCm !== null ? Number(tote.innerLengthCm) : null;
      const innerW = tote.innerWidthCm !== null ? Number(tote.innerWidthCm) : null;
      const innerH = tote.innerHeightCm !== null ? Number(tote.innerHeightCm) : null;
      const innerVol = innerL && innerW && innerH ? innerL * innerW * innerH : null;
      const maxUsableVolumeCm3 =
        innerVol && maxFillRatio ? Math.round(innerVol * maxFillRatio * 100) / 100 : null;
      const weightRatio =
        maxWeightKg && maxWeightKg > 0 ? Math.round((currentWeightKg / maxWeightKg) * 10000) / 10000 : null;
      const fillRatio =
        innerVol && innerVol > 0 ? Math.round((currentVolumeCm3 / innerVol) * 10000) / 10000 : null;

      const frozenStatus = computeFrozenCrateStatus(tote, runtimeConfig.frozenMaxOpenMinutes, now);
      if (frozenStatus.isFrozenOverdue && frozenStatus.frozenWarning) {
        overdueFrozenAlerts.push({
          toteId: tote.id,
          toteCode: tote.toteCode,
          shortCode,
          zoneCode,
          openMinutes: frozenStatus.openMinutes,
          maxOpenMinutes: frozenStatus.maxOpenMinutes,
          message: frozenStatus.frozenWarning,
          frozenAlertSentAt: tote.frozenAlertSentAt,
        });
      }

      zoneTotesMap.get(zoneCode)!.push({
        // Legacy fields preserved
        toteCode: tote.toteCode,
        status: tote.status,
        packageCount: totePackageSetMap.get(tote.id)?.size || 0,
        sealedAt: tote.sealedAt
          ? new Date(tote.sealedAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })
          : null,
        createdAt: new Date(tote.createdAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }),
        // New Step 2 fields
        id: tote.id,
        shortCode,
        storageType,
        storageTypeLabel: STORAGE_TYPE_LABEL_VI[storageType] || 'Thường',
        isLegacy,
        openedAt: tote.openedAt.toISOString(),
        openMinutes: frozenStatus.openMinutes,
        maxOpenMinutes: frozenStatus.maxOpenMinutes,
        isFrozenOverdue: frozenStatus.isFrozenOverdue,
        frozenWarning: frozenStatus.frozenWarning,
        currentWeightKg,
        maxWeightKg,
        tareWeightKg,
        weightRatio,
        currentVolumeCm3,
        maxUsableVolumeCm3,
        maxFillRatio,
        fillRatio,
        destinationFacilityId: tote.destinationFacilityId ?? null,
        destinationFacilityCode: tote.destinationFacility?.facilityCode ?? null,
        destinationFacilityName: tote.destinationFacility?.facilityName ?? null,
        transportInfo:
          tote.status === 'LOADED'
            ? transportInfoByShipmentId.get(loadedToteShipmentIdMap.get(tote.id) || '') || null
            : null,
      });
    }

    if (overdueFrozenAlerts.length > 0) {
      await cratePackingService.claimAndEmitFrozenAlerts(
        targetFacilityId ?? null,
        overdueFrozenAlerts,
        true
      );
    }

    // Load loose packages waiting in this facility's zones without a toteBag at THIS facility.
    // If they arrived inside an original ToteBag from another hub (e.g. truck unloaded at ZONE-P-INBOUND),
    // project that original ToteBag directly into the zone's DL/DV/TH column without mutating origin DB history.
    const pendingPackagesByZone = new Map<string, any[]>();
    if (targetFacilityId) {
      const loosePackages = await prisma.package.findMany({
        where: {
          currentFacilityId: targetFacilityId,
          currentZoneId: { not: null },
          order: {
            status: { in: ['AT_HUB', 'ARRIVED_ORIGIN_FACILITY'] },
          },
          warehouseScans: {
            none: {
              facilityId: targetFacilityId,
              toteBagId: { not: null },
            },
          },
        },
        include: {
          currentZone: { select: { zoneCode: true } },
          order: {
            select: {
              orderCode: true,
              receiverName: true,
              destinationFacility: { select: { facilityName: true } },
            },
          },
          warehouseScans: {
            where: {
              facilityId: { not: targetFacilityId },
              toteBagId: { not: null },
            },
            orderBy: { scannedAt: 'desc' },
            take: 1,
            include: {
              toteBag: true,
              facility: { select: { facilityName: true } },
            },
          },
        },
        orderBy: { updatedAt: 'desc' },
        take: 200,
      });

      const inboundToteGroups = new Map<
        string,
        {
          zoneCode: string;
          tote: any;
          originFacilityName: string;
          remainingPackageCount: number;
          remainingWeightKg: number;
          remainingVolumeCm3: number;
          scannedAt: Date;
        }
      >();

      for (const pkg of loosePackages) {
        const zCode = pkg.currentZone?.zoneCode;
        if (!zCode) continue;

        const originScan = pkg.warehouseScans?.[0];
        const originTote = originScan?.toteBag;

        if (originTote) {
          const pkgWeight = Number(pkg.weight || 0);
          const pkgVolume =
            Number(pkg.length || 0) * Number(pkg.width || 0) * Number(pkg.height || 0);
          const groupKey = `${zCode}::${originTote.id}`;
          const existingGroup = inboundToteGroups.get(groupKey);
          if (existingGroup) {
            existingGroup.remainingPackageCount += 1;
            existingGroup.remainingWeightKg += pkgWeight;
            existingGroup.remainingVolumeCm3 += pkgVolume;
          } else {
            inboundToteGroups.set(groupKey, {
              zoneCode: zCode,
              tote: originTote,
              originFacilityName: originScan.facility?.facilityName || '',
              remainingPackageCount: 1,
              remainingWeightKg: pkgWeight,
              remainingVolumeCm3: pkgVolume,
              scannedAt: pkg.updatedAt,
            });
          }
          continue;
        }

        if (!pendingPackagesByZone.has(zCode)) {
          pendingPackagesByZone.set(zCode, []);
        }
        const stType = (pkg.storageType || 'NORMAL') as StorageType;
        pendingPackagesByZone.get(zCode)!.push({
          id: pkg.id,
          packageCode: pkg.packageCode,
          orderCode: pkg.order?.orderCode || pkg.packageCode,
          weightKg: Number(pkg.weight || 0),
          storageType: stType,
          storageTypeLabel: STORAGE_TYPE_LABEL_VI[stType] || 'Thường',
          receiverName: pkg.order?.receiverName || '',
          destinationFacilityName: pkg.order?.destinationFacility?.facilityName || '',
          updatedAt: new Date(pkg.updatedAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }),
        });
      }

      for (const group of inboundToteGroups.values()) {
        const {
          zoneCode,
          tote,
          originFacilityName,
          remainingPackageCount,
          remainingWeightKg,
          remainingVolumeCm3,
          scannedAt,
        } = group;
        if (!zoneTotesMap.has(zoneCode)) {
          zoneTotesMap.set(zoneCode, []);
        }
        // Avoid duplicating if the tote was somehow already listed in this zone
        if (zoneTotesMap.get(zoneCode)!.some((existing: any) => existing.id === tote.id)) {
          continue;
        }
        const storageType = (tote.storageType || 'NORMAL') as StorageType;
        const shortCode = extractShortToteCode(tote.toteCode);
        const originalWeightKg = Number(tote.currentWeightKg || 0);
        const originalVolumeCm3 = Number(tote.currentVolumeCm3 || 0);
        const currentWeightKg = Math.round(remainingWeightKg * 100) / 100;
        const currentVolumeCm3 = Math.round(remainingVolumeCm3 * 100) / 100;
        const maxWeightKg = tote.maxWeightKg !== null ? Number(tote.maxWeightKg) : null;
        const tareWeightKg = tote.tareWeightKg !== null ? Number(tote.tareWeightKg) : null;
        const maxFillRatio = tote.maxFillRatio !== null ? Number(tote.maxFillRatio) : null;
        const innerL = tote.innerLengthCm !== null ? Number(tote.innerLengthCm) : null;
        const innerW = tote.innerWidthCm !== null ? Number(tote.innerWidthCm) : null;
        const innerH = tote.innerHeightCm !== null ? Number(tote.innerHeightCm) : null;
        const innerVol = innerL && innerW && innerH ? innerL * innerW * innerH : null;
        const maxUsableVolumeCm3 =
          innerVol && maxFillRatio ? Math.round(innerVol * maxFillRatio * 100) / 100 : null;
        const weightRatio =
          maxWeightKg && maxWeightKg > 0 ? Math.round((currentWeightKg / maxWeightKg) * 10000) / 10000 : null;
        const fillRatio =
          innerVol && innerVol > 0 ? Math.round((currentVolumeCm3 / innerVol) * 10000) / 10000 : null;
        const originalFillRatio =
          innerVol && innerVol > 0 ? Math.round((originalVolumeCm3 / innerVol) * 10000) / 10000 : null;

        zoneTotesMap.get(zoneCode)!.push({
          toteCode: tote.toteCode,
          status: 'INBOUND_ARRIVED',
          isInboundTote: true,
          originFacilityName,
          packageCount: remainingPackageCount,
          sealedAt: tote.sealedAt
            ? new Date(tote.sealedAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })
            : null,
          createdAt: new Date(scannedAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }),
          id: tote.id,
          shortCode,
          storageType,
          storageTypeLabel: STORAGE_TYPE_LABEL_VI[storageType] || 'Thường',
          isLegacy: false,
          openedAt: tote.openedAt.toISOString(),
          openMinutes: 0,
          maxOpenMinutes: runtimeConfig.frozenMaxOpenMinutes,
          isFrozenOverdue: false,
          frozenWarning: null,
          currentWeightKg,
          originalWeightKg,
          maxWeightKg,
          tareWeightKg,
          weightRatio,
          currentVolumeCm3,
          originalVolumeCm3,
          maxUsableVolumeCm3,
          maxFillRatio,
          fillRatio,
          originalFillRatio,
          transportInfo: null,
        });
      }
    }

    const result: Array<{ zoneCode: string; totes: any[]; pendingPackages: any[] }> = [];
    for (const [zoneCode, totes] of zoneTotesMap.entries()) {
      result.push({
        zoneCode,
        totes,
        pendingPackages: pendingPackagesByZone.get(zoneCode) || [],
      });
    }

    return result;
  }

  /**
   * Get all packages/orders contained in a specific toteCode (ordered bottom-to-top by placementOrder)
   */
  public async getTotePackages(toteCode: string, viewerFacilityId?: string) {
    const cleanCode = (toteCode || '').trim();
    const [toteObj, runtimeConfig] = await Promise.all([
      prisma.toteBag.findUnique({
        where: { toteCode: cleanCode },
      }),
      warehouseConfigService.getRuntimeConfig(),
    ]);

    if (!toteObj) {
      const notFoundMsg = formatWarehouseErrorMessage('TOTE_NOT_FOUND', { rawCode: cleanCode });
      throw new NotFoundException(notFoundMsg.message, 'TOTE_NOT_FOUND', notFoundMsg.details);
    }

    const scans = await prisma.warehouseScan.findMany({
      where: {
        toteBagId: toteObj.id,
      },
      orderBy: [{ placementOrder: 'asc' }, { scannedAt: 'desc' }],
      include: {
        package: {
          include: {
            order: {
              include: {
                destinationFacility: true,
                originFacility: true,
                customer: true,
                payment: true,
              },
            },
            currentZone: true,
          },
        },
      },
    });

    const isOpenTote = (toteObj.status || 'OPEN') === 'OPEN';
    const uniquePackages = new Map<string, any>();

    for (const s of scans) {
      if (!s.package) continue;
      if (
        isOpenTote &&
        s.package.order?.status &&
        DEPARTED_FROM_OPEN_TOTE_ORDER_STATUSES.has(s.package.order.status)
      ) {
        continue;
      }
      const pkgCode = s.package.packageCode || s.package.order?.orderCode || 'N/A';
      if (!uniquePackages.has(pkgCode)) {
        const pkgStorageType = (s.package.storageType || toteObj.storageType || 'NORMAL') as StorageType;
        uniquePackages.set(pkgCode, {
          id: s.package.id,
          packageCode: s.package.packageCode,
          orderCode: s.package.order?.orderCode || 'N/A',
          senderName: s.package.order?.customer?.fullName || 'Khách hàng gửi',
          senderPhone: s.package.order?.customer?.phone || '',
          receiverName: s.package.order?.receiverName || 'Khách hàng nhận',
          receiverPhone: s.package.order?.receiverPhone || '',
          pickupAddressText: s.package.order?.pickupAddressText || s.package.order?.originFacility?.facilityName || 'Bưu cục nguồn',
          deliveryAddressText: s.package.order?.deliveryAddressText || s.package.order?.destinationFacility?.facilityName || 'Bưu cục đích',
          destinationFacilityName: s.package.order?.destinationFacility?.facilityName || 'Bưu cục đích',
          originFacilityName: s.package.order?.originFacility?.facilityName || 'Bưu cục nguồn',
          weight: s.package.weight,
          length: s.package.length,
          width: s.package.width,
          height: s.package.height,
          storageType: pkgStorageType,
          storageTypeLabel: STORAGE_TYPE_LABEL_VI[pkgStorageType] || 'Thường',
          isFragile: s.package.isFragile,
          keepUpright: s.package.keepUpright,
          placeOnTop: Boolean(s.placeOnTop || s.package.placeOnTop),
          placementOrder: s.placementOrder ?? null,
          rotatedDims: s.rotatedDims ?? null,
          shippingFee: Number(s.package.order?.payment?.finalShippingFee || s.package.order?.estimatedShippingFee || 15000),
          codAmount: Number(s.package.order?.payment?.finalCodAmount || s.package.order?.estimatedCodAmount || 0),
          feePayer: (s.package.order?.payment?.feePayer || 'SENDER').toUpperCase(),
          scannedAt: new Date(s.scannedAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }),
        });
      }
    }

    const packagesList = Array.from(uniquePackages.values()).sort((a, b) => {
      const ordA = a.placementOrder ?? Number.MAX_SAFE_INTEGER;
      const ordB = b.placementOrder ?? Number.MAX_SAFE_INTEGER;
      return ordA - ordB;
    });

    // If viewing an inbound tote from another facility, annotate packages already re-sorted into a local tote
    if (viewerFacilityId && toteObj.facilityId !== viewerFacilityId && packagesList.length > 0) {
      const pkgIds = packagesList.map((p) => p.id).filter(Boolean);
      const localScans = await prisma.warehouseScan.findMany({
        where: {
          facilityId: viewerFacilityId,
          packageId: { in: pkgIds },
          toteBagId: { not: null },
        },
        orderBy: { scannedAt: 'desc' },
        select: {
          packageId: true,
          toteBag: {
            select: {
              toteCode: true,
              zoneCode: true,
            },
          },
        },
      });
      const reSortedMap = new Map<string, { toteCode: string; shortCode: string; zoneCode: string }>();
      for (const ls of localScans) {
        if (!ls.packageId || !ls.toteBag || reSortedMap.has(ls.packageId)) continue;
        reSortedMap.set(ls.packageId, {
          toteCode: ls.toteBag.toteCode,
          shortCode: extractShortToteCode(ls.toteBag.toteCode),
          zoneCode: ls.toteBag.zoneCode || '',
        });
      }
      for (const pkg of packagesList) {
        const reSorted = reSortedMap.get(pkg.id);
        pkg.reSortedAtFacility = Boolean(reSorted);
        pkg.reSortedToteCode = reSorted?.shortCode ?? null;
        pkg.reSortedFullToteCode = reSorted?.toteCode ?? null;
        pkg.reSortedZoneCode = reSorted?.zoneCode ?? null;
      }
    }

    const storageType = (toteObj.storageType || 'NORMAL') as StorageType;
    const shortCode = extractShortToteCode(cleanCode);
    const isLegacy =
      !isValidStandardToteCode(cleanCode, storageType) ||
      toteObj.maxWeightKg === null ||
      toteObj.innerLengthCm === null;

    const isInboundView = Boolean(viewerFacilityId && toteObj.facilityId !== viewerFacilityId);
    const originalWeightKg = Number(toteObj.currentWeightKg || 0);
    const originalVolumeCm3 = Number(toteObj.currentVolumeCm3 || 0);
    const pendingPackagesForLoad = isInboundView
      ? packagesList.filter((p) => !p.reSortedAtFacility)
      : packagesList;
    const currentWeightKg = isInboundView
      ? Math.round(pendingPackagesForLoad.reduce((sum, p) => sum + Number(p.weight || 0), 0) * 100) / 100
      : originalWeightKg;
    const currentVolumeCm3 = isInboundView
      ? Math.round(
          pendingPackagesForLoad.reduce(
            (sum, p) => sum + Number(p.length || 0) * Number(p.width || 0) * Number(p.height || 0),
            0
          ) * 100
        ) / 100
      : originalVolumeCm3;
    const maxWeightKg = toteObj.maxWeightKg !== null ? Number(toteObj.maxWeightKg) : null;
    const tareWeightKg = toteObj.tareWeightKg !== null ? Number(toteObj.tareWeightKg) : null;
    const maxFillRatio = toteObj.maxFillRatio !== null ? Number(toteObj.maxFillRatio) : null;
    const innerL = toteObj.innerLengthCm !== null ? Number(toteObj.innerLengthCm) : null;
    const innerW = toteObj.innerWidthCm !== null ? Number(toteObj.innerWidthCm) : null;
    const innerH = toteObj.innerHeightCm !== null ? Number(toteObj.innerHeightCm) : null;
    const innerVol = innerL && innerW && innerH ? innerL * innerW * innerH : null;
    const maxUsableVolumeCm3 =
      innerVol && maxFillRatio ? Math.round(innerVol * maxFillRatio * 100) / 100 : null;
    const frozenStatus = computeFrozenCrateStatus(toteObj, runtimeConfig.frozenMaxOpenMinutes);

    const loadedShipmentId =
      toteObj.status === 'LOADED' ? scans.find((s) => Boolean(s.shipmentId))?.shipmentId || null : null;
    const loadedShipment = loadedShipmentId
      ? await prisma.shipment.findUnique({
          where: { id: loadedShipmentId },
          include: TOTE_SHIPMENT_TRANSPORT_INCLUDE,
        })
      : null;

    return {
      // Legacy fields preserved
      toteCode: cleanCode,
      zoneCode: toteObj.zoneCode || 'ZONE-W-LOCAL',
      status: toteObj.status || 'OPEN',
      sealedAt: toteObj.sealedAt
        ? new Date(toteObj.sealedAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })
        : null,
      totalPackages: packagesList.length,
      packages: packagesList,
      // Enriched Step 2 fields
      id: toteObj.id,
      shortCode,
      storageType,
      storageTypeLabel: STORAGE_TYPE_LABEL_VI[storageType] || 'Thường',
      isLegacy,
      openedAt: toteObj.openedAt.toISOString(),
      openMinutes: frozenStatus.openMinutes,
      maxOpenMinutes: frozenStatus.maxOpenMinutes,
      isFrozenOverdue: frozenStatus.isFrozenOverdue,
      frozenWarning: frozenStatus.frozenWarning,
      currentWeightKg,
      originalWeightKg: isInboundView ? originalWeightKg : undefined,
      maxWeightKg,
      tareWeightKg,
      currentVolumeCm3,
      originalVolumeCm3: isInboundView ? originalVolumeCm3 : undefined,
      originalTotalPackages: isInboundView ? packagesList.length : undefined,
      maxUsableVolumeCm3,
      maxFillRatio,
      transportInfo: buildToteTransportInfo(loadedShipment),
    };
  }
}
