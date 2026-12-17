import test from 'node:test';
import assert from 'node:assert/strict';
import { matchWardDetailsStrictly } from '../../src/utils/address-resolver';
import { ProvinceCandidate, WardCandidate } from '../../src/utils/facility-matcher.util';

const SAMPLE_PROVINCES: ProvinceCandidate[] = [
  { code: '01', name: 'Hà Nội', fullName: 'Thành phố Hà Nội', codeName: 'ha_noi' },
  { code: '08', name: 'Tuyên Quang', fullName: 'Tỉnh Tuyên Quang', codeName: 'tuyen_quang' },
  { code: '31', name: 'Hải Phòng', fullName: 'Thành phố Hải Phòng', codeName: 'hai_phong' },
  { code: '33', name: 'Hưng Yên', fullName: 'Tỉnh Hưng Yên', codeName: 'hung_yen' },
  { code: '38', name: 'Thanh Hoá', fullName: 'Tỉnh Thanh Hoá', codeName: 'thanh_hoa' },
  { code: '40', name: 'Nghệ An', fullName: 'Tỉnh Nghệ An', codeName: 'nghe_an' },
  { code: '46', name: 'Huế', fullName: 'Thành phố Huế', codeName: 'hue' },
  { code: '48', name: 'Đà Nẵng', fullName: 'Thành phố Đà Nẵng', codeName: 'da_nang' },
  { code: '56', name: 'Khánh Hoà', fullName: 'Tỉnh Khánh Hoà', codeName: 'khanh_hoa' },
  { code: '75', name: 'Đồng Nai', fullName: 'Thành phố Đồng Nai', codeName: 'dong_nai' },
  { code: '79', name: 'Hồ Chí Minh', fullName: 'Thành phố Hồ Chí Minh', codeName: 'ho_chi_minh' },
  { code: '80', name: 'Tây Ninh', fullName: 'Tỉnh Tây Ninh', codeName: 'tay_ninh' },
  { code: '86', name: 'Vĩnh Long', fullName: 'Tỉnh Vĩnh Long', codeName: 'vinh_long' },
];

const SAMPLE_WARDS: WardCandidate[] = [
  { code: '10537', name: 'Tân Hưng', fullName: 'Phường Tân Hưng', provinceCode: '31' },
  { code: '27475', name: 'Tân Hưng', fullName: 'Phường Tân Hưng', provinceCode: '79' },
  { code: '00562', name: 'Thuận An', fullName: 'Xã Thuận An', provinceCode: '01' },
  { code: '25978', name: 'Thuận An', fullName: 'Phường Thuận An', provinceCode: '79' },
  { code: '25246', name: 'Bình Tân', fullName: 'Xã Bình Tân', provinceCode: '75' },
  { code: '27442', name: 'Bình Tân', fullName: 'Phường Bình Tân', provinceCode: '79' },
  { code: '15715', name: 'Tân Ninh', fullName: 'Xã Tân Ninh', provinceCode: '38' },
  { code: '25459', name: 'Tân Ninh', fullName: 'Phường Tân Ninh', provinceCode: '80' },
  { code: '26068', name: 'Biên Hoà', fullName: 'Phường Biên Hoà', provinceCode: '75' },
  { code: '26878', name: 'An Hội Đông', fullName: 'Phường An Hội Đông', provinceCode: '79' },
  { code: '28777', name: 'An Hội', fullName: 'Phường An Hội', provinceCode: '86' },
  { code: '02494', name: 'Thái Bình', fullName: 'Xã Thái Bình', provinceCode: '08' },
  { code: '13225', name: 'Thái Bình', fullName: 'Phường Thái Bình', provinceCode: '33' },
  { code: '15229', name: 'Thành Vinh', fullName: 'Xã Thành Vinh', provinceCode: '38' },
  { code: '16681', name: 'Thành Vinh', fullName: 'Phường Thành Vinh', provinceCode: '40' },
  { code: '19789', name: 'Thuận Hoá', fullName: 'Phường Thuận Hoá', provinceCode: '46' },
  { code: '17419', name: 'Hải Châu', fullName: 'Xã Hải Châu', provinceCode: '40' },
  { code: '20242', name: 'Hải Châu', fullName: 'Phường Hải Châu', provinceCode: '48' },
  { code: '22333', name: 'Bắc Nha Trang', fullName: 'Phường Bắc Nha Trang', provinceCode: '56' },
  { code: '22366', name: 'Nha Trang', fullName: 'Phường Nha Trang', provinceCode: '56' },
  // Same-province unit prefix collision test ("Phường X" vs "Xã X")
  { code: '99001', name: 'Trung Tâm', fullName: 'Xã Trung Tâm', provinceCode: '79' },
  { code: '99002', name: 'Trung Tâm', fullName: 'Phường Trung Tâm', provinceCode: '79' },
];

test('matchWardDetailsStrictly resolves cross-province duplicate ward names into the exact requested province', () => {
  const cases = [
    { ward: 'Phường Tân Hưng', province: 'TP. Hồ Chí Minh', expected: '27475' },
    { ward: 'Phường Thuận An', province: 'TP. Hồ Chí Minh', expected: '25978' },
    { ward: 'Phường Bình Tân', province: 'TP. Hồ Chí Minh', expected: '27442' },
    { ward: 'Phường Tân Ninh', province: 'Tây Ninh', expected: '25459' },
    { ward: 'Phường An Hội', province: 'Vĩnh Long', expected: '28777' },
    { ward: 'Phường Thái Bình', province: 'Hưng Yên', expected: '13225' },
    { ward: 'Phường Thành Vinh', province: 'Nghệ An', expected: '16681' },
    { ward: 'Phường Hải Châu', province: 'Đà Nẵng', expected: '20242' },
    { ward: 'Phường Nha Trang', province: 'Khánh Hòa', expected: '22366' },
  ];

  for (const c of cases) {
    const res = matchWardDetailsStrictly({
      ward: c.ward,
      province: c.province,
      provinces: SAMPLE_PROVINCES,
      wards: SAMPLE_WARDS,
    });
    assert.equal(res.matchedWard?.code, c.expected, `Failed on ${c.ward}, ${c.province}`);
  }
});

test('matchWardDetailsStrictly normalizes old/new Vietnamese tone marks (Hòa/Hoà, Hóa/Hoá)', () => {
  const bienHoa = matchWardDetailsStrictly({
    ward: 'Phường Biên Hòa',
    province: 'Đồng Nai',
    provinces: SAMPLE_PROVINCES,
    wards: SAMPLE_WARDS,
  });
  assert.equal(bienHoa.matchedWard?.code, '26068');

  const thuanHoa = matchWardDetailsStrictly({
    ward: 'Phường Thuận Hóa',
    province: 'Huế',
    provinces: SAMPLE_PROVINCES,
    wards: SAMPLE_WARDS,
  });
  assert.equal(thuanHoa.matchedWard?.code, '19789');
});

test('matchWardDetailsStrictly distinguishes Phường vs Xã inside the same province before stripping prefixes', () => {
  const xaRes = matchWardDetailsStrictly({
    ward: 'Xã Trung Tâm',
    province: 'TP. Hồ Chí Minh',
    provinces: SAMPLE_PROVINCES,
    wards: SAMPLE_WARDS,
  });
  assert.equal(xaRes.matchedWard?.code, '99001');

  const phuongRes = matchWardDetailsStrictly({
    ward: 'Phường Trung Tâm',
    province: 'TP. Hồ Chí Minh',
    provinces: SAMPLE_PROVINCES,
    wards: SAMPLE_WARDS,
  });
  assert.equal(phuongRes.matchedWard?.code, '99002');
});

test('matchWardDetailsStrictly never leaks to another province when province is unrecognized or ward is ambiguous without province', () => {
  const wrongProv = matchWardDetailsStrictly({
    ward: 'Phường Tân Hưng',
    province: 'Tỉnh Bình Dương', // pre-merger province not in SAMPLE_PROVINCES
    provinces: SAMPLE_PROVINCES,
    wards: SAMPLE_WARDS,
  });
  assert.equal(wrongProv.matchedWard, null);
  assert.equal(wrongProv.matchedProvince, null);

  const ambiguousNoProv = matchWardDetailsStrictly({
    ward: 'Phường Tân Hưng',
    province: '',
    provinces: SAMPLE_PROVINCES,
    wards: SAMPLE_WARDS,
  });
  assert.equal(ambiguousNoProv.matchedWard, null);

  const uniqueNoProv = matchWardDetailsStrictly({
    ward: 'Phường Thuận Hoá',
    province: '',
    provinces: SAMPLE_PROVINCES,
    wards: SAMPLE_WARDS,
  });
  assert.equal(uniqueNoProv.matchedWard?.code, '19789');
});
