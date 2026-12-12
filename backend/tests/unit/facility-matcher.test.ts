import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  matchFacilityByThreeTiers,
  resolveProvinceFromAddressText,
  resolveWardInProvinceFromAddressText,
} from '../../src/utils/facility-matcher.util';

const provinces = [
  { code: '79', name: 'Hồ Chí Minh', fullName: 'Thành phố Hồ Chí Minh', codeName: 'ho_chi_minh' },
  { code: '75', name: 'Đồng Nai', fullName: 'Tỉnh Đồng Nai', codeName: 'dong_nai' },
  { code: '01', name: 'Hà Nội', fullName: 'Thành phố Hà Nội', codeName: 'ha_noi' },
];

const wards = [
  { code: '26842', name: 'Tăng Nhơn Phú', fullName: 'Phường Tăng Nhơn Phú', provinceCode: '79' },
  { code: '26824', name: 'Thủ Đức', fullName: 'Phường Thủ Đức', provinceCode: '79' },
  { code: '26461', name: 'Xuân Định', fullName: 'Xã Xuân Định', provinceCode: '75' },
  { code: '00070', name: 'Hoàn Kiếm', fullName: 'Phường Hoàn Kiếm', provinceCode: '01' },
];

const facilities = [
  {
    id: 'fac-tang-nhon-phu',
    provinceCode: '79',
    address: {
      wardCode: '26842',
      latitude: 10.79356,
      longitude: 106.66976,
      wardRelation: { provinceCode: '79' },
    },
  },
  {
    id: 'fac-thu-duc',
    provinceCode: '79',
    address: {
      wardCode: '26824',
      latitude: 10.81,
      longitude: 106.68,
      wardRelation: { provinceCode: '79' },
    },
  },
  {
    id: 'fac-xuan-dinh-dong-nai',
    provinceCode: '75',
    address: {
      wardCode: '26461',
      latitude: 10.91782,
      longitude: 106.83422,
      wardRelation: { provinceCode: '75' },
    },
  },
];

const euclidean = (lat1: number, lon1: number, lat2: number, lon2: number) =>
  Math.hypot(lat1 - lat2, lon1 - lon2);

describe('facility-matcher.util (3 tiers, no Tier-4 nationwide fallback)', () => {
  it('Tier 1: matches exact wardCode when provided', () => {
    const res = matchFacilityByThreeTiers({
      lat: 10.848,
      lon: 106.787,
      wardCode: '26842',
      addressText: '97 Đường Man Thiện',
      facilities,
      provinces,
      wards,
      calculateDistance: euclidean,
    });
    assert.equal(res.matchedTier, 1);
    assert.equal(res.facilityId, 'fac-tang-nhon-phu');
  });

  it('Tier 2: resolves Province + Ward (including old suffix A/B) when wardCode is null', () => {
    const res = matchFacilityByThreeTiers({
      lat: 10.848207,
      lon: 106.787252,
      wardCode: null,
      addressText: '97 Đường Man Thiện, Phường Tăng Nhơn Phú A, TP. Thủ Đức, TP. Hồ Chí Minh',
      facilities,
      provinces,
      wards,
      calculateDistance: euclidean,
    });
    assert.equal(res.matchedTier, 2);
    assert.equal(res.facilityId, 'fac-tang-nhon-phu');
    assert.equal(res.resolvedWardCode, '26842');
  });

  it('Tier 3: stays strictly inside matched Province when ward name is old/unmatched (never crosses to Đồng Nai)', () => {
    const res = matchFacilityByThreeTiers({
      lat: 10.848027,
      lon: 106.759939,
      wardCode: null,
      addressText: '180 Đặng Văn Bi, Phường Bình Thọ, TP. Thủ Đức, TP. Hồ Chí Minh',
      facilities,
      provinces,
      wards,
      calculateDistance: euclidean,
    });
    assert.equal(res.matchedTier, 3);
    assert.notEqual(res.facilityId, 'fac-xuan-dinh-dong-nai');
    assert.equal(res.facilityId, 'fac-thu-duc');
  });

  it('No Tier 4: returns null when neither wardCode nor Province can be recognized', () => {
    const res = matchFacilityByThreeTiers({
      lat: 10.848,
      lon: 106.787,
      wardCode: null,
      addressText: 'Số 10 Đường Không Rõ Tỉnh',
      facilities,
      provinces,
      wards,
      calculateDistance: euclidean,
    });
    assert.equal(res.matchedTier, null);
    assert.equal(res.facilityId, null);
  });

  it('handles HCM/HN abbreviations cleanly', () => {
    assert.equal(resolveProvinceFromAddressText('Q1, TPHCM', provinces)?.code, '79');
    assert.equal(resolveProvinceFromAddressText('25 Hàng Bạc, HN', provinces)?.code, '01');
    assert.equal(
      resolveWardInProvinceFromAddressText('Phường Tăng Nhơn Phú A, TP.HCM', '79', wards)?.code,
      '26842'
    );
  });
});
