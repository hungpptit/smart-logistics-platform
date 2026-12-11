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
import { estimateShippingFee } from '../../src/services/ai/tools/customer_read.tools';

test('Chatbot EXPRESS: normal case passes real distance/coords & immediate pickup, while >20km, >30kg, DROP_OFF, FROZEN are rejected', async () => {
  const origCustomerFindUnique = prisma.customer.findUnique;
  const origWardFindFirst = prisma.ward.findFirst;
  const origGeocode = GeocodingService.prototype.geocode;
  const origCalculatePrice = PricingService.prototype.calculatePrice;
  const origCreateToken = actionTokenService.createToken;
  const origVerifyAndConsumeToken = actionTokenService.verifyAndConsumeToken;
  const origCreateOrder = OrderService.prototype.createOrder;

  const savedTokens = new Map<string, any>();
  const capturedPricingCalls: any[] = [];
  const capturedOrderDtos: any[] = [];
  let seq = 0;

  try {
    (prisma.customer as any).findUnique = async () => ({
      id: 'cust-express-1',
      fullName: 'Cửa Hàng Tăng Nhơn Phú',
      phone: '0903000005',
      user: { username: 'cust_thuduc_5' },
      addresses: [
        {
          isDefault: true,
          address: {
            id: 'addr-pickup-default',
            addressLine1: '97 Đường Man Thiện',
            latitude: 10.8482,
            longitude: 106.7867,
            wardRelation: {
              name: 'Tăng Nhơn Phú A',
              fullName: 'Phường Tăng Nhơn Phú A',
              province: { name: 'Hồ Chí Minh', fullName: 'TP. Hồ Chí Minh' },
            },
          },
        },
      ],
    });

    (prisma.ward as any).findFirst = async () => ({
      code: '26812',
      name: 'Linh Trung',
      fullName: 'Phường Linh Trung',
      province: { name: 'Hồ Chí Minh', fullName: 'TP. Hồ Chí Minh' },
    });

    GeocodingService.prototype.geocode = async (addr: string) => {
      if (addr.includes('Bình Chánh') || addr.includes('Nguyễn Văn Linh')) {
        return {
          latitude: 10.675,
          longitude: 106.605,
          formattedAddress: addr,
        };
      }
      if (addr.includes('Man Thiện')) {
        return {
          latitude: 10.8482,
          longitude: 106.7867,
          formattedAddress: addr,
        };
      }
      return {
        latitude: 10.858,
        longitude: 106.775,
        formattedAddress: addr,
      };
    };

    PricingService.prototype.calculatePrice = async (
      serviceCode: string,
      distanceKm: number,
      totalWeightKg: number,
      isFragile: boolean,
      codAmount: number,
      originWardCode?: string,
      destWardCode?: string,
      pickupCoords?: { lat: number; lng: number },
      deliveryCoords?: { lat: number; lng: number }
    ) => {
      capturedPricingCalls.push({
        serviceCode,
        distanceKm,
        totalWeightKg,
        isFragile,
        codAmount,
        originWardCode,
        destWardCode,
        pickupCoords,
        deliveryCoords,
      });
      return {
        shippingFee: 32000,
        insuranceFee: 0,
        totalAmount: 32000,
        formattedDeliveryEta: 'Dự kiến giao sau 52 phút',
      } as any;
    };

    (actionTokenService as any).createToken = async (payload: any) => {
      const token = `tok-exp-${++seq}`;
      savedTokens.set(token, payload);
      return token;
    };

    (actionTokenService as any).verifyAndConsumeToken = async (token: string) => {
      const payload = savedTokens.get(token);
      savedTokens.delete(token);
      return payload || null;
    };

    OrderService.prototype.createOrder = async (_userId: string, _roles: string[], dto: any) => {
      capturedOrderDtos.push(dto);
      return {
        id: `ord-exp-${capturedOrderDtos.length}`,
        orderCode: `ORD-EXP-00${capturedOrderDtos.length}`,
        status: 'CREATED',
      } as any;
    };

    const ctx = {
      userId: 'user-express-1',
      customerId: 'cust-express-1',
      customerName: 'Cửa Hàng Tăng Nhơn Phú',
      role: 'CUSTOMER' as const,
    };

    // Case 1: Normal EXPRESS (~1.68 km <= 20 km, 2 kg <= 30 kg, custom pickup + delivery)
    const normalDraft = await createDraftOrder(
      {
        receiverName: 'Anh Hùng',
        receiverPhone: '0909123456',
        deliveryAddress: '180 Đặng Văn Bi, Phường Bình Thọ, TP. Thủ Đức, TP. Hồ Chí Minh',
        pickupAddressText: '97 Đường Man Thiện, Phường Tăng Nhơn Phú A, TP. Thủ Đức, TP. Hồ Chí Minh',
        weightKg: 2,
        serviceCode: 'EXPRESS',
        pickupType: 'PICKUP',
        pickupDateOption: 'TOMORROW',
        pickupShiftOption: 'AFTERNOON',
        description: 'Tài liệu hợp đồng gấp',
      },
      ctx
    );

    assert.equal(normalDraft.success, true);
    assert.equal(normalDraft.details.serviceCode, 'EXPRESS');
    assert.equal(normalDraft.details.pickupDateOption, null);
    assert.equal(normalDraft.details.pickupShiftOption, null);
    assert.equal(
      normalDraft.details.scheduledPickupLabel,
      'Lấy ngay khi xác nhận (Hỏa tốc 2h — không theo ca)'
    );
    assert.ok(normalDraft.details.distanceKm > 0 && normalDraft.details.distanceKm <= 20);
    assert.ok(capturedPricingCalls[0].pickupCoords);
    assert.ok(capturedPricingCalls[0].deliveryCoords);
    assert.equal(capturedPricingCalls[0].distanceKm, normalDraft.details.distanceKm);

    const confirmRes = await executeConfirmedAction(
      normalDraft.confirmationToken,
      'CONFIRM_CREATE_ORDER',
      'cust-express-1',
      'user-express-1'
    );
    assert.equal(confirmRes.success, true);
    assert.equal(capturedOrderDtos[0].serviceCode, 'EXPRESS');
    assert.equal(capturedOrderDtos[0].pickupType, 'PICKUP');
    assert.ok(Number.isFinite(capturedOrderDtos[0].pickupAddress.latitude));
    assert.ok(Number.isFinite(capturedOrderDtos[0].deliveryAddress.latitude));

    // Case 2: Over-distance EXPRESS (> 20 km from default Thủ Đức pickup to Bình Chánh)
    const overDistRes = await createDraftOrder(
      {
        receiverName: 'Chị Lan',
        receiverPhone: '0911223344',
        deliveryAddress: '1234 Nguyễn Văn Linh, Huyện Bình Chánh, TP. Hồ Chí Minh',
        weightKg: 2,
        serviceCode: 'EXPRESS',
        description: 'Hộp quà sinh nhật',
      },
      ctx
    );

    assert.equal(overDistRes.success, false);
    assert.match(overDistRes.message, /20\s*km/i);

    // Case 3: Over-weight EXPRESS (> 30 kg)
    const overWeightRes = await createDraftOrder(
      {
        receiverName: 'Anh Hùng',
        receiverPhone: '0909123456',
        deliveryAddress: '180 Đặng Văn Bi, TP. Thủ Đức, TP. Hồ Chí Minh',
        weightKg: 35,
        serviceCode: 'EXPRESS',
        description: 'Thùng thiết bị cơ khí',
      },
      ctx
    );

    assert.equal(overWeightRes.success, false);
    assert.match(overWeightRes.message, /30\s*kg/i);

    // Case 4: DROP_OFF rejected for EXPRESS
    const dropOffRes = await createDraftOrder(
      {
        receiverName: 'Anh Hùng',
        receiverPhone: '0909123456',
        deliveryAddress: '180 Đặng Văn Bi, TP. Thủ Đức, TP. Hồ Chí Minh',
        weightKg: 1.5,
        serviceCode: 'EXPRESS',
        pickupType: 'DROP_OFF',
        description: 'Hồ sơ',
      },
      ctx
    );
    assert.equal(dropOffRes.success, false);
    assert.match(dropOffRes.message, /PICKUP|lấy tận nơi/i);

    // Case 5: FROZEN rejected for EXPRESS
    const frozenRes = await createDraftOrder(
      {
        receiverName: 'Anh Hùng',
        receiverPhone: '0909123456',
        deliveryAddress: '180 Đặng Văn Bi, TP. Thủ Đức, TP. Hồ Chí Minh',
        weightKg: 2,
        serviceCode: 'EXPRESS',
        storageType: 'FROZEN',
        description: 'Thịt bò đông lạnh',
      },
      ctx
    );
    assert.equal(frozenRes.success, false);
    assert.match(frozenRes.message, /COLD_CHAIN|Đông lạnh/i);

    // Case 6: estimateShippingFee also rejects EXPRESS > 20 km and > 30 kg
    const estOverDist = await estimateShippingFee(
      { distanceKm: 25, weightKg: 2, serviceCode: 'EXPRESS' },
      ctx
    );
    assert.equal(estOverDist.success, false);
    assert.match(estOverDist.message, /20\s*km/i);

    const estOverWeight = await estimateShippingFee(
      { distanceKm: 5, weightKg: 35, serviceCode: 'EXPRESS' },
      ctx
    );
    assert.equal(estOverWeight.success, false);
    assert.match(estOverWeight.message, /30\s*kg/i);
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
