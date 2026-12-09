import test from 'node:test';
import assert from 'node:assert/strict';
import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { OrderStatus, PaymentStatus } from '@prisma/client';
import { prisma } from '../../src/config/prisma';
import { hasPaymentLockedOrderEdit } from '../../src/utils/payment-eligibility';
import { UpdateOrderDto } from '../../src/dtos/order.dto';
import { OrderService } from '../../src/services/order.service';
import { actionTokenService } from '../../src/services/ai/action_token.service';
import {
  requestUpdateDeliveryInfo,
  executeConfirmedAction,
} from '../../src/services/ai/tools/customer_action.tools';
import { BadRequestException } from '../../src/middlewares/error.middleware';

test('hasPaymentLockedOrderEdit detects paid/collected financial states accurately', () => {
  assert.equal(hasPaymentLockedOrderEdit(null), false);
  assert.equal(hasPaymentLockedOrderEdit(undefined), false);
  assert.equal(
    hasPaymentLockedOrderEdit({
      shippingPaymentStatus: PaymentStatus.UNPAID,
      paymentStatus: PaymentStatus.UNPAID,
      shippingCollectionStatus: 'UNPAID',
      codCollectionStatus: 'NOT_REQUIRED',
    }),
    false
  );
  assert.equal(
    hasPaymentLockedOrderEdit({
      shippingPaymentStatus: PaymentStatus.PENDING,
      paymentStatus: PaymentStatus.PENDING,
      shippingCollectionStatus: 'PENDING',
      codCollectionStatus: 'NOT_REQUIRED',
    }),
    false
  );
  assert.equal(
    hasPaymentLockedOrderEdit({
      shippingPaymentStatus: PaymentStatus.PAID,
      paymentStatus: PaymentStatus.UNPAID,
    }),
    true
  );
  assert.equal(
    hasPaymentLockedOrderEdit({
      shippingPaymentStatus: PaymentStatus.UNPAID,
      paymentStatus: PaymentStatus.PARTIALLY_PAID,
    }),
    true
  );
  assert.equal(
    hasPaymentLockedOrderEdit({
      shippingPaymentStatus: PaymentStatus.UNPAID,
      shippingCollectionStatus: 'COLLECTED',
    }),
    true
  );
  assert.equal(
    hasPaymentLockedOrderEdit({
      shippingPaymentStatus: PaymentStatus.UNPAID,
      codCollectionStatus: 'REMITTED',
    }),
    true
  );
});

test('UpdateOrderDto accepts partial fields, null scheduledPickupAt, and rejects non-string scheduledPickupAt', async () => {
  const validNullSched = plainToInstance(UpdateOrderDto, {
    pickupType: 'DROP_OFF',
    scheduledPickupAt: null,
  });
  const errorsNull = await validate(validNullSched);
  assert.equal(errorsNull.length, 0);

  const invalidSched = plainToInstance(UpdateOrderDto, {
    scheduledPickupAt: 12345 as any,
  });
  const errorsInvalid = await validate(invalidSched);
  assert.ok(errorsInvalid.length > 0);
});

test('Chatbot requestUpdateDeliveryInfo & UPDATE_DELIVERY_INFO enforce CREATED-only and paid address lock via OrderService.updateOrder', async () => {
  const origOrderFindFirst = prisma.order.findFirst;
  const origWardFindFirst = prisma.ward.findFirst;
  const origCreateToken = actionTokenService.createToken;
  const origVerifyAndConsumeToken = actionTokenService.verifyAndConsumeToken;
  const origUpdateOrder = OrderService.prototype.updateOrder;

  const tokens = new Map<string, any>();
  const capturedUpdates: Array<{ idOrCode: string; dto: any; userId: string; roles: string[] }> = [];
  let seq = 0;

  try {
    (prisma.ward as any).findFirst = async () => ({
      code: '26812',
      name: 'Linh Trung',
      fullName: 'Phường Linh Trung',
      province: { name: 'Hồ Chí Minh', fullName: 'TP. Hồ Chí Minh' },
    });

    (actionTokenService as any).createToken = async (payload: any) => {
      const tok = `upd-tok-${++seq}`;
      tokens.set(tok, payload);
      return tok;
    };

    (actionTokenService as any).verifyAndConsumeToken = async (tok: string) => {
      const data = tokens.get(tok);
      tokens.delete(tok);
      return data || null;
    };

    OrderService.prototype.updateOrder = async (
      idOrCode: string,
      dto: any,
      userId: string,
      roles: string[]
    ) => {
      capturedUpdates.push({ idOrCode, dto, userId, roles });
      return {
        id: 'ord-created-1',
        orderCode: 'ORD-CREATED-1',
        status: OrderStatus.CREATED,
        receiverPhone: dto.receiverContact?.phone || '0987654321',
        deliveryAddressText: dto.deliveryAddress
          ? `${dto.deliveryAddress.addressLine1}, ${dto.deliveryAddress.ward}, ${dto.deliveryAddress.province}`
          : 'Địa chỉ cũ',
        destinationFacilityId: 'fac-2',
      } as any;
    };

    const ctx = {
      userId: 'user-1',
      customerId: 'cust-1',
      customerName: 'Khách Test',
      role: 'CUSTOMER' as const,
    };

    // 1. READY_FOR_PICKUP must be blocked (synchronized with Web/Mobile CREATED-only)
    (prisma.order as any).findFirst = async () => ({
      id: 'ord-rfp',
      orderCode: 'ORD-RFP-1',
      status: OrderStatus.READY_FOR_PICKUP,
      receiverPhone: '0901234567',
      deliveryAddressText: '97 Man Thiện',
      routeStops: [],
      payment: { shippingPaymentStatus: PaymentStatus.UNPAID, paymentStatus: PaymentStatus.UNPAID },
    });

    const blockedRfp = await requestUpdateDeliveryInfo(
      { orderCode: 'ORD-RFP-1', receiverPhone: '0988888888' },
      ctx
    );
    assert.equal(blockedRfp.success, false);

    // 2. CREATED with existing RouteStop must be blocked
    (prisma.order as any).findFirst = async () => ({
      id: 'ord-routed',
      orderCode: 'ORD-ROUTED-1',
      status: OrderStatus.CREATED,
      routeStops: [{ id: 'rs-1' }],
      payment: { shippingPaymentStatus: PaymentStatus.UNPAID, paymentStatus: PaymentStatus.UNPAID },
    });

    const blockedRouted = await requestUpdateDeliveryInfo(
      { orderCode: 'ORD-ROUTED-1', receiverPhone: '0988888888' },
      ctx
    );
    assert.equal(blockedRouted.success, false);

    // 3. CREATED + PAID (ZaloPay) blocks deliveryAddressText change, allows receiverPhone
    (prisma.order as any).findFirst = async () => ({
      id: 'ord-paid',
      orderCode: 'ORD-PAID-1',
      status: OrderStatus.CREATED,
      receiverPhone: '0901234567',
      deliveryAddressText: '97 Man Thiện',
      routeStops: [],
      payment: {
        shippingPaymentStatus: PaymentStatus.PAID,
        paymentStatus: PaymentStatus.UNPAID,
        shippingCollectionStatus: 'UNPAID',
        codCollectionStatus: 'NOT_REQUIRED',
      },
    });

    const blockedPaidAddr = await requestUpdateDeliveryInfo(
      { orderCode: 'ORD-PAID-1', deliveryAddressText: '250 Linh Trung, Thủ Đức' },
      ctx
    );
    assert.equal(blockedPaidAddr.success, false);

    const allowedPaidPhone = await requestUpdateDeliveryInfo(
      { orderCode: 'ORD-PAID-1', receiverPhone: '0977777777' },
      ctx
    );
    assert.equal(allowedPaidPhone.success, true);

    // 4. CREATED + UNPAID allows deliveryAddressText and delegates executeConfirmedAction to OrderService.updateOrder
    (prisma.order as any).findFirst = async () => ({
      id: 'ord-created-1',
      orderCode: 'ORD-CREATED-1',
      status: OrderStatus.CREATED,
      receiverName: 'Anh A',
      receiverPhone: '0901234567',
      deliveryAddressText: '97 Man Thiện',
      routeStops: [],
      payment: {
        shippingPaymentStatus: PaymentStatus.UNPAID,
        paymentStatus: PaymentStatus.UNPAID,
        shippingCollectionStatus: 'UNPAID',
        codCollectionStatus: 'NOT_REQUIRED',
      },
    });

    const draftUpdate = await requestUpdateDeliveryInfo(
      {
        orderCode: 'ORD-CREATED-1',
        receiverPhone: '0912345678',
        deliveryAddressText: '250 Đường Linh Trung, Phường Linh Trung, TP. Hồ Chí Minh',
      },
      ctx
    );
    assert.equal(draftUpdate.success, true);
    assert.ok(draftUpdate.confirmationToken);

    const confirmRes = await executeConfirmedAction(
      draftUpdate.confirmationToken,
      'UPDATE_DELIVERY_INFO',
      'cust-1',
      'user-1'
    );
    assert.equal(confirmRes.success, true);
    assert.equal(capturedUpdates.length, 1);
    assert.equal(capturedUpdates[0].idOrCode, 'ord-created-1');
    assert.equal(capturedUpdates[0].dto.receiverContact?.phone, '0912345678');
    assert.equal(capturedUpdates[0].dto.deliveryAddress?.addressLine1, '250 Đường Linh Trung');
    assert.equal(capturedUpdates[0].dto.deliveryAddress?.wardCode, '26812');
  } finally {
    (prisma.order as any).findFirst = origOrderFindFirst;
    (prisma.ward as any).findFirst = origWardFindFirst;
    (actionTokenService as any).createToken = origCreateToken;
    (actionTokenService as any).verifyAndConsumeToken = origVerifyAndConsumeToken;
    OrderService.prototype.updateOrder = origUpdateOrder;
  }
});

test('OrderService.updateOrder enforces CREATED status, zero stops/scans/shipments, and PAID contact-only rule', async () => {
  const origTransaction = prisma.$transaction;
  const origOrderFindFirst = prisma.order.findFirst;
  const origCustomerFindUnique = prisma.customer.findUnique;
  const origGetOrder = OrderService.prototype.getOrderByIdOrCode;
  const orderService = new OrderService();
  const origCompute = (orderService as any).computeOrderLogisticsAndPricing;

  let mockExistingOrder: any = null;
  let updatedOrderPayload: any = null;
  let updatedPackagePayload: any = null;
  let statusHistoryPayload: any = null;

  const mockTx: any = {
    $executeRaw: async () => 1,
    order: {
      findUnique: async () => ({ ...mockExistingOrder, ...(updatedOrderPayload || {}) }),
      update: async ({ data }: any) => {
        updatedOrderPayload = data;
        return { ...mockExistingOrder, ...data };
      },
    },
    orderPayment: {
      findUnique: async () => mockExistingOrder.payment,
    },
    package: {
      update: async ({ data }: any) => {
        updatedPackagePayload = data;
        return { ...mockExistingOrder.package, ...data };
      },
    },
    customerAddress: {
      upsert: async ({ create }: any) => create,
    },
    orderStatusHistory: {
      create: async ({ data }: any) => {
        statusHistoryPayload = data;
        return data;
      },
    },
  };

  try {
    (prisma as any).$transaction = async (cb: any) => cb(mockTx);
    (prisma.order as any).findFirst = async () => mockExistingOrder;
    (prisma.customer as any).findUnique = async () => ({ id: 'cust-1', userId: 'user-1', user: { status: 'ACTIVE' } });
    (orderService as any).computeOrderLogisticsAndPricing = async () => ({
      originFacilityId: 'fac-1',
      destinationFacilityId: 'fac-1',
      shippingFee: 25000,
      insuranceFee: 0,
      totalFee: 25000,
      resolvedShippingTiming: 'PREPAID',
      resolvedShippingPaymentStatus: PaymentStatus.UNPAID,
      resolvedShippingCollectionStatus: 'UNPAID',
      resolvedCodCollectionStatus: 'NOT_REQUIRED',
      resolvedPackages: [
        {
          weight: mockExistingOrder.package?.weight ?? 1,
          length: 10,
          width: 10,
          height: 10,
          isFragile: false,
          storageType: 'NORMAL',
          keepUpright: false,
          placeOnTop: false,
          temperatureRequirement: null,
          declaredValue: 0,
        },
      ],
    });
    OrderService.prototype.getOrderByIdOrCode = async () => ({
      ...mockExistingOrder,
      receiverName: updatedOrderPayload?.receiverName ?? mockExistingOrder.receiverName,
      receiverPhone: updatedOrderPayload?.receiverPhone ?? mockExistingOrder.receiverPhone,
    });

    // 1. Not CREATED -> BadRequestException
    mockExistingOrder = {
      id: 'ord-1',
      orderCode: 'ORD-1',
      status: OrderStatus.READY_FOR_PICKUP,
      customerId: 'cust-1',
      pickupAddressId: 'p-1',
      deliveryAddressId: 'd-1',
      pickupLatitude: 10.8,
      pickupLongitude: 106.7,
      deliveryLatitude: 10.81,
      deliveryLongitude: 106.71,
      pickupAddressText: '1 A',
      deliveryAddressText: '2 B',
      pickupType: 'PICKUP',
      scheduledPickupAt: new Date(),
      estimatedCodAmount: 0,
      customer: { id: 'cust-1', userId: 'user-1', fullName: 'S A', phone: '0901111111' },
      service: { serviceCode: 'STANDARD' },
      payment: null,
      package: { id: 'pkg-1', weight: 1, length: 10, width: 10, height: 10, warehouseScans: [], shipmentPackages: [] },
      routeStops: [],
    };
    await assert.rejects(
      () => orderService.updateOrder('ord-1', { receiverContact: { fullName: 'B' } }, 'user-1', ['CUSTOMER']),
      BadRequestException
    );

    // 2. CREATED but already assigned RouteStop -> BadRequestException
    mockExistingOrder = {
      ...mockExistingOrder,
      status: OrderStatus.CREATED,
      routeStops: [{ id: 'stop-1' }],
    };
    await assert.rejects(
      () => orderService.updateOrder('ord-1', { receiverContact: { fullName: 'B' } }, 'user-1', ['CUSTOMER']),
      BadRequestException
    );

    // 3. CREATED + PAID blocks commercial/logistics fields (weight)
    mockExistingOrder = {
      ...mockExistingOrder,
      id: 'ord-2',
      orderCode: 'ORD-2',
      status: OrderStatus.CREATED,
      senderName: 'S A',
      senderPhone: '0901111111',
      receiverName: 'R A',
      receiverPhone: '0902222222',
      pickupAddress: { addressLine1: '1 A', ward: 'W', province: 'P', latitude: 10.8, longitude: 106.7, customerAddresses: [] },
      deliveryAddress: { addressLine1: '2 B', ward: 'W', province: 'P', latitude: 10.81, longitude: 106.71 },
      payment: {
        id: 'pay-2',
        feePayer: 'SENDER',
        shippingPaymentTiming: 'PREPAID',
        paymentMethod: 'CASH',
        shippingPaymentStatus: PaymentStatus.PAID,
        paymentStatus: PaymentStatus.PAID,
        shippingCollectionStatus: 'PAID',
        codCollectionStatus: 'NOT_REQUIRED',
      },
      package: {
        id: 'pkg-2',
        description: 'Quần áo',
        weight: 1,
        length: 10,
        width: 10,
        height: 10,
        declaredValue: 0,
        isFragile: false,
        storageType: 'NORMAL',
        keepUpright: false,
        temperatureRequirement: null,
        warehouseScans: [],
        shipmentPackages: [],
      },
      routeStops: [],
    };

    (orderService as any).computeOrderLogisticsAndPricing = async (input: any) => ({
      originFacilityId: 'fac-1',
      destinationFacilityId: 'fac-1',
      shippingFee: 25000,
      insuranceFee: 0,
      totalFee: 25000,
      resolvedShippingTiming: 'PREPAID',
      resolvedShippingPaymentStatus: PaymentStatus.UNPAID,
      resolvedShippingCollectionStatus: 'UNPAID',
      resolvedCodCollectionStatus: 'NOT_REQUIRED',
      resolvedPackages: [
        {
          weight: input.packages[0].weight,
          length: 10,
          width: 10,
          height: 10,
          isFragile: false,
          storageType: 'NORMAL',
          keepUpright: false,
          placeOnTop: false,
          temperatureRequirement: null,
          declaredValue: 0,
        },
      ],
    });

    await assert.rejects(
      () => orderService.updateOrder('ord-2', { packages: [{ weight: 5, description: 'Nặng hơn' }] }, 'user-1', ['CUSTOMER']),
      BadRequestException
    );

    // 4. CREATED + PAID allows light contact + description update
    updatedOrderPayload = null;
    updatedPackagePayload = null;
    statusHistoryPayload = null;

    const updated = await orderService.updateOrder(
      'ord-2',
      {
        receiverContact: { fullName: 'Người Nhận Mới', phone: '0909999999' },
        packages: [{ description: 'Áo sơ mi đóng hộp' }],
      },
      'user-1',
      ['CUSTOMER']
    );
    assert.equal(updatedOrderPayload.receiverName, 'Người Nhận Mới');
    assert.equal(updatedOrderPayload.receiverPhone, '0909999999');
    assert.equal(updatedPackagePayload.description, 'Áo sơ mi đóng hộp');
    assert.equal(statusHistoryPayload.status, OrderStatus.CREATED);
    assert.equal(updated.receiverName, 'Người Nhận Mới');
  } finally {
    (prisma as any).$transaction = origTransaction;
    (prisma.order as any).findFirst = origOrderFindFirst;
    (prisma.customer as any).findUnique = origCustomerFindUnique;
    (orderService as any).computeOrderLogisticsAndPricing = origCompute;
    OrderService.prototype.getOrderByIdOrCode = origGetOrder;
  }
});
