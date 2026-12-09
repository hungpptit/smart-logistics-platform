import test from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../../src/config/prisma';
import { PricingService } from '../../src/services/pricing/pricing.service';
import { OrderService } from '../../src/services/order.service';
import { GeocodingService } from '../../src/services/geocoding.service';
import { actionTokenService } from '../../src/services/ai/action_token.service';
import {
  createDraftOrder,
  executeConfirmedAction,
} from '../../src/services/ai/tools/customer_action.tools';

test('createDraftOrder & CONFIRM_CREATE_ORDER resolve storageType (FROZEN/FRAGILE/NORMAL) and pass through to OrderService', async () => {
  const origCustomerFindUnique = prisma.customer.findUnique;
  const origWardFindFirst = prisma.ward.findFirst;
  const origGeocode = GeocodingService.prototype.geocode;
  const origCalculatePrice = PricingService.prototype.calculatePrice;
  const origCreateToken = actionTokenService.createToken;
  const origVerifyAndConsumeToken = actionTokenService.verifyAndConsumeToken;
  const origCreateOrder = OrderService.prototype.createOrder;

  const savedTokens = new Map<string, any>();
  const capturedCreateOrderDtos: any[] = [];
  let seq = 0;

  try {
    (prisma.customer as any).findUnique = async () => ({
      id: 'cust-1',
      fullName: 'Cửa Hàng Man Thiện',
      phone: '0903000006',
      user: { username: 'cust_thuduc_6' },
      addresses: [],
    });

    (prisma.ward as any).findFirst = async () => ({
      code: '26812',
      name: 'Linh Trung',
      fullName: 'Phường Linh Trung',
      province: { name: 'Hồ Chí Minh', fullName: 'TP. Hồ Chí Minh' },
    });

    GeocodingService.prototype.geocode = async () => ({
      latitude: 10.858,
      longitude: 106.775,
      formattedAddress: '250 Đường Linh Trung, Phường Linh Trung, TP. Hồ Chí Minh',
    });

    PricingService.prototype.calculatePrice = async () =>
      ({
        shippingFee: 23250,
        insuranceFee: 0,
        totalAmount: 23250,
        formattedDeliveryEta: 'Dự kiến giao: 10/12/2026 (1 ngày)',
      }) as any;

    (actionTokenService as any).createToken = async (payload: any) => {
      const token = `tok-${++seq}`;
      savedTokens.set(token, payload);
      return token;
    };

    (actionTokenService as any).verifyAndConsumeToken = async (token: string) => {
      const payload = savedTokens.get(token);
      savedTokens.delete(token);
      return payload || null;
    };

    OrderService.prototype.createOrder = async (_userId: string, _roles: string[], dto: any) => {
      capturedCreateOrderDtos.push(dto);
      return {
        id: `ord-${capturedCreateOrderDtos.length}`,
        orderCode: `ORD-TEST-00${capturedCreateOrderDtos.length}`,
        status: 'CREATED',
      } as any;
    };

    const ctx = {
      userId: 'user-1',
      customerId: 'cust-1',
      customerName: 'Cửa Hàng Man Thiện',
      role: 'CUSTOMER' as const,
    };

    // Case 1: Explicit FROZEN with STANDARD service
    const frozenDraft = await createDraftOrder(
      {
        receiverName: 'Anh Minh Tuấn',
        receiverPhone: '0912345678',
        deliveryAddress: '250 Đường Linh Trung, Phường Linh Trung, TP. Hồ Chí Minh',
        pickupAddressText: '97 Đường Man Thiện, Phường Tăng Nhơn Phú A, TP. Hồ Chí Minh',
        weightKg: 2,
        serviceCode: 'STANDARD',
        storageType: 'FROZEN',
        description: 'Hải sản cấp đông',
      },
      ctx
    );

    assert.equal(frozenDraft.success, true);
    assert.equal(frozenDraft.details.storageType, 'FROZEN');
    assert.equal(frozenDraft.details.storageTypeLabel, 'Đông lạnh');
    assert.equal(frozenDraft.draftData.storageType, 'FROZEN');
    assert.equal(frozenDraft.details.isFragile, false);

    const confirmFrozen = await executeConfirmedAction(
      frozenDraft.confirmationToken,
      'CONFIRM_CREATE_ORDER',
      'cust-1',
      'user-1'
    );
    assert.equal(confirmFrozen.success, true);
    assert.equal(capturedCreateOrderDtos[0].packages[0].storageType, 'FROZEN');

    // Case 2: Explicit FRAGILE synchronizes isFragile = true
    const fragileDraft = await createDraftOrder(
      {
        receiverName: 'Anh Minh Tuấn',
        receiverPhone: '0912345678',
        deliveryAddress: '250 Đường Linh Trung, Phường Linh Trung, TP. Hồ Chí Minh',
        pickupAddressText: '97 Đường Man Thiện, Phường Tăng Nhơn Phú A, TP. Hồ Chí Minh',
        weightKg: 1.5,
        serviceCode: 'STANDARD',
        storageType: 'FRAGILE',
        description: 'Bộ ly thủy tinh',
      },
      ctx
    );

    assert.equal(fragileDraft.success, true);
    assert.equal(fragileDraft.details.storageType, 'FRAGILE');
    assert.equal(fragileDraft.details.storageTypeLabel, 'Dễ vỡ');
    assert.equal(fragileDraft.details.isFragile, true);

    await executeConfirmedAction(
      fragileDraft.confirmationToken,
      'CONFIRM_CREATE_ORDER',
      'cust-1',
      'user-1'
    );
    assert.equal(capturedCreateOrderDtos[1].packages[0].storageType, 'FRAGILE');
    assert.equal(capturedCreateOrderDtos[1].packages[0].isFragile, true);

    // Case 3: COLD_CHAIN fallback -> FROZEN when storageType omitted
    const coldChainDraft = await createDraftOrder(
      {
        receiverName: 'Anh Minh Tuấn',
        receiverPhone: '0912345678',
        deliveryAddress: '250 Đường Linh Trung, Phường Linh Trung, TP. Hồ Chí Minh',
        pickupAddressText: '97 Đường Man Thiện, Phường Tăng Nhơn Phú A, TP. Hồ Chí Minh',
        weightKg: 3,
        serviceCode: 'COLD_CHAIN',
        description: 'Thịt bò đông lạnh',
      },
      ctx
    );

    assert.equal(coldChainDraft.success, true);
    assert.equal(coldChainDraft.details.storageType, 'FROZEN');
    assert.equal(coldChainDraft.details.storageTypeLabel, 'Đông lạnh');

    await executeConfirmedAction(
      coldChainDraft.confirmationToken,
      'CONFIRM_CREATE_ORDER',
      'cust-1',
      'user-1'
    );
    assert.equal(capturedCreateOrderDtos[2].packages[0].storageType, 'FROZEN');

    // Case 4: Default NORMAL
    const normalDraft = await createDraftOrder(
      {
        receiverName: 'Anh Minh Tuấn',
        receiverPhone: '0912345678',
        deliveryAddress: '250 Đường Linh Trung, Phường Linh Trung, TP. Hồ Chí Minh',
        pickupAddressText: '97 Đường Man Thiện, Phường Tăng Nhơn Phú A, TP. Hồ Chí Minh',
        weightKg: 1.5,
        serviceCode: 'STANDARD',
        description: 'Quần áo thời trang',
      },
      ctx
    );

    assert.equal(normalDraft.success, true);
    assert.equal(normalDraft.details.storageType, 'NORMAL');
    assert.equal(normalDraft.details.storageTypeLabel, 'Thường');
    assert.equal(normalDraft.details.isFragile, false);
  } finally {
    (prisma.customer as any).findUnique = origCustomerFindUnique;
    (prisma.ward as any).findFirst = origWardFindFirst;
    GeocodingService.prototype.geocode = origGeocode;
    PricingService.prototype.calculatePrice = origCalculatePrice;
    (actionTokenService as any).createToken = origCreateToken;
    (actionTokenService as any).verifyAndConsumeToken = origVerifyAndConsumeToken;
    OrderService.prototype.createOrder = origCreateOrder;
  }
});
