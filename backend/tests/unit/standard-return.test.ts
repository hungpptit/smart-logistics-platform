import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { OrderStatus } from '@prisma/client';
import {
  calculateStandardReturnFee,
  canTransitionStandardReturnToReturned,
  isStandardReturningOrder,
  resolveReturnRoutingTarget,
  STANDARD_RETURN_FEE_RATE,
} from '../../src/services/returns/standard-return.util';
import { standardReturnService } from '../../src/services/returns/standard-return.service';

describe('standard-return.util', () => {
  describe('isStandardReturningOrder', () => {
    it('returns true only for non-EXPRESS orders in RETURNING status', () => {
      assert.equal(
        isStandardReturningOrder({ status: OrderStatus.RETURNING, serviceCode: 'STANDARD' }),
        true
      );
      assert.equal(
        isStandardReturningOrder({ status: OrderStatus.RETURNING, serviceCode: 'ECONOMY' }),
        true
      );
      assert.equal(
        isStandardReturningOrder({ status: 'returning', serviceCode: 'FAST' }),
        true
      );
    });

    it('returns false for EXPRESS orders even when RETURNING', () => {
      assert.equal(
        isStandardReturningOrder({ status: OrderStatus.RETURNING, serviceCode: 'EXPRESS' }),
        false
      );
    });

    it('returns false for non-RETURNING statuses and null/undefined input', () => {
      assert.equal(isStandardReturningOrder(null), false);
      assert.equal(isStandardReturningOrder(undefined), false);
      assert.equal(
        isStandardReturningOrder({ status: OrderStatus.DELIVERED, serviceCode: 'STANDARD' }),
        false
      );
      assert.equal(
        isStandardReturningOrder({ status: OrderStatus.OUT_FOR_DELIVERY, serviceCode: 'STANDARD' }),
        false
      );
      assert.equal(
        isStandardReturningOrder({ status: OrderStatus.AT_HUB, serviceCode: 'STANDARD' }),
        false
      );
      assert.equal(
        isStandardReturningOrder({ status: OrderStatus.DELIVERY_FAILED, serviceCode: 'STANDARD' }),
        false
      );
    });
  });

  describe('calculateStandardReturnFee', () => {
    it('uses 70% rate and handles zero/null/rounding cleanly', () => {
      assert.equal(STANDARD_RETURN_FEE_RATE, 0.7);
      assert.equal(calculateStandardReturnFee(0), 0);
      assert.equal(calculateStandardReturnFee(null), 0);
      assert.equal(calculateStandardReturnFee(undefined), 0);
      assert.equal(calculateStandardReturnFee(-10000), 0);
      assert.equal(calculateStandardReturnFee(50000), 35000);
      assert.equal(calculateStandardReturnFee('98250'), 68775);
      assert.equal(calculateStandardReturnFee(33333), 23333);
    });
  });

  describe('resolveReturnRoutingTarget', () => {
    const baseInput = {
      currentFacilityId: 'FAC-WM-TAYNINH',
      currentFacilityProvinceCode: '80',
      currentFacilityWardCode: '27745',
      originFacilityId: 'FAC-TD-TANGNHONPHU',
      originWardCode: '26815',
      originProvinceCode: '79',
      originProvinceCodeName: 'ho_chi_minh',
      originProvinceName: 'TP. Hồ Chí Minh',
      originRegionId: 7,
      originFacilityName: 'Bưu cục Tăng Nhơn Phú',
      destFacilityId: 'FAC-WM-TAYNINH',
      destWardCode: '27745',
      destProvinceCode: '80',
      destProvinceCodeName: 'tay_ninh',
      destProvinceName: 'Tây Ninh',
      destRegionId: 7,
      destFacilityName: 'Bưu cục Dương Minh Châu',
    };

    it('keeps destination hierarchy for forward orders', () => {
      const result = resolveReturnRoutingTarget({
        ...baseInput,
        orderStatus: OrderStatus.AT_HUB,
        serviceCode: 'ECONOMY',
      });
      assert.equal(result.isReverseReturn, false);
      assert.equal(result.arrivedAtOrigin, false);
      assert.equal(result.targetProvinceCode, '80');
      assert.equal(result.targetProvinceCodeName, 'tay_ninh');
      assert.equal(result.targetRegionId, 7);
      assert.equal(result.isIntraWard, true);
      assert.equal(result.isIntraProvince, true);
    });

    it('leaves EXPRESS RETURNING orders untouched (keeps destination hierarchy)', () => {
      const result = resolveReturnRoutingTarget({
        ...baseInput,
        orderStatus: OrderStatus.RETURNING,
        serviceCode: 'EXPRESS',
      });
      assert.equal(result.isReverseReturn, false);
      assert.equal(result.arrivedAtOrigin, false);
      assert.equal(result.targetProvinceCode, '80');
      assert.equal(result.targetFacilityName, 'Bưu cục Dương Minh Châu');
    });

    it('reverses standard RETURNING order at destination hub back toward origin province', () => {
      const result = resolveReturnRoutingTarget({
        ...baseInput,
        orderStatus: OrderStatus.RETURNING,
        serviceCode: 'ECONOMY',
      });
      assert.equal(result.isReverseReturn, true);
      assert.equal(result.arrivedAtOrigin, false);
      assert.equal(result.targetProvinceCode, '79');
      assert.equal(result.targetProvinceCodeName, 'ho_chi_minh');
      assert.equal(result.targetProvinceName, 'TP. Hồ Chí Minh');
      assert.equal(result.targetFacilityName, 'Bưu cục Tăng Nhơn Phú');
      assert.equal(result.isIntraWard, false);
      assert.equal(result.isIntraProvince, false);
    });

    it('marks intra-province when standard RETURNING order reaches origin provincial hub', () => {
      const result = resolveReturnRoutingTarget({
        ...baseInput,
        currentFacilityId: 'FAC-HUB-HCM',
        currentFacilityProvinceCode: '79',
        currentFacilityWardCode: '26800',
        orderStatus: OrderStatus.RETURNING,
        serviceCode: 'ECONOMY',
      });
      assert.equal(result.isReverseReturn, true);
      assert.equal(result.arrivedAtOrigin, false);
      assert.equal(result.targetProvinceCode, '79');
      assert.equal(result.isIntraProvince, true);
      assert.equal(result.isIntraWard, false);
    });

    it('marks arrivedAtOrigin and isIntraWard when back at originFacility', () => {
      const result = resolveReturnRoutingTarget({
        ...baseInput,
        currentFacilityId: 'FAC-TD-TANGNHONPHU',
        currentFacilityProvinceCode: '79',
        currentFacilityWardCode: '26815',
        orderStatus: OrderStatus.RETURNING,
        serviceCode: 'ECONOMY',
      });
      assert.equal(result.isReverseReturn, true);
      assert.equal(result.arrivedAtOrigin, true);
      assert.equal(result.isIntraWard, true);
      assert.equal(result.isIntraProvince, true);
    });
  });

  describe('canTransitionStandardReturnToReturned', () => {
    const validInput = {
      orderStatus: OrderStatus.RETURNING,
      serviceCode: 'ECONOMY',
      deliveryFailedCount: 3,
      originFacilityId: 'FAC-ORIGIN',
      currentFacilityId: 'FAC-ORIGIN',
      isAdmin: false,
      allowedFacilityIds: ['FAC-ORIGIN'],
    };

    it('blocks EXPRESS orders', () => {
      const res = canTransitionStandardReturnToReturned({ ...validInput, serviceCode: 'EXPRESS' });
      assert.equal(res.allowed, false);
      assert.match(res.reason || '', /EXPRESS|Hỏa tốc/);
    });

    it('blocks non-RETURNING statuses', () => {
      const res = canTransitionStandardReturnToReturned({
        ...validInput,
        orderStatus: OrderStatus.DELIVERY_FAILED,
      });
      assert.equal(res.allowed, false);
    });

    it('blocks when deliveryFailedCount < 3', () => {
      const res = canTransitionStandardReturnToReturned({
        ...validInput,
        deliveryFailedCount: 2,
      });
      assert.equal(res.allowed, false);
      assert.match(res.reason || '', /2\/3/);
    });

    it('blocks when package is not yet back at originFacilityId', () => {
      const res = canTransitionStandardReturnToReturned({
        ...validInput,
        currentFacilityId: 'FAC-DEST',
        allowedFacilityIds: ['FAC-ORIGIN', 'FAC-DEST'],
      });
      assert.equal(res.allowed, false);
      assert.match(res.reason || '', /bưu cục gốc/);
    });

    it('blocks STAFF who is not assigned to originFacilityId', () => {
      const res = canTransitionStandardReturnToReturned({
        ...validInput,
        allowedFacilityIds: ['FAC-OTHER'],
      });
      assert.equal(res.allowed, false);
      assert.match(res.reason || '', /bưu cục gốc/);
    });

    it('allows STAFF at originFacilityId and ADMIN when package is at originFacilityId', () => {
      assert.equal(canTransitionStandardReturnToReturned(validInput).allowed, true);
      assert.equal(
        canTransitionStandardReturnToReturned({
          ...validInput,
          isAdmin: true,
          allowedFacilityIds: [],
        }).allowed,
        true
      );
    });
  });

  describe('standardReturnService.buildReturnedAuditReason', () => {
    it('includes 70% return fee and explicitly states no forward shipping refund', () => {
      const { returnShippingFee, reason } = standardReturnService.buildReturnedAuditReason({
        originFacilityName: 'Bưu cục Tăng Nhơn Phú',
        finalShippingFee: 100000,
        customReason: 'Người gửi đã nhận lại',
      });
      assert.equal(returnShippingFee, 70000);
      assert.match(reason, /Không hoàn cước chiều đi/);
      assert.match(reason, /70%/);
      assert.match(reason, /70\.000/);
      assert.match(reason, /Bưu cục Tăng Nhơn Phú/);
      assert.match(reason, /Người gửi đã nhận lại/);
    });
  });
});
