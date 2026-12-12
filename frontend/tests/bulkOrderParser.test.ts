import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BULK_22_HEADERS,
  parseBulkOrderSheetRows,
  parseStorageTypeCell,
  inferBulkStorageType,
  resolveReceiverAdminFromDb,
} from '../src/features/dashboard/components/bulkOrderParser';

const LEGACY_26_HEADERS = [
  'Tên người gửi',
  'SĐT người gửi',
  'Địa chỉ người gửi',
  'Phường/Xã gửi',
  'Tỉnh/TP gửi',
  'Tên người nhận',
  'SĐT người nhận',
  'Địa chỉ giao hàng',
  'Phường/Xã nhận',
  'Tỉnh/TP nhận',
  'Mô tả hàng hóa',
  'Cân nặng (kg)',
  'Dài (cm)',
  'Rộng (cm)',
  'Cao (cm)',
  'Giá trị khai báo',
  'Hàng dễ vỡ',
  'Yêu cầu nhiệt độ',
  'Gói dịch vụ',
  'Hình thức lấy hàng',
  'Ngày lấy hàng',
  'Ca lấy hàng',
  'Người trả cước',
  'Thanh toán',
  'Tiền thu hộ COD',
  'Ghi chú tài xế',
];

const NEW_28_HEADERS = [
  ...LEGACY_26_HEADERS,
  'Loại bảo quản (storageType)',
  'Giữ thẳng đứng (Có/Không)',
];

function makeBaseRow(overrides?: Partial<{
  receiverName: string;
  weight: any;
  isFragile: string;
  temp: string;
  service: string;
}>) {
  return [
    'Shop A',
    '0901000001',
    '100 Nguyễn Du',
    'Phường Bến Thành',
    'Thành phố Hồ Chí Minh',
    overrides?.receiverName ?? 'Nguyễn Văn A',
    '0902000001',
    '25 Lê Lợi',
    'Phường Bến Nghé',
    'Thành phố Hồ Chí Minh',
    'Hàng test',
    overrides?.weight ?? 2.5,
    30,
    20,
    15,
    500000,
    overrides?.isFragile ?? 'Không',
    overrides?.temp ?? '',
    overrides?.service ?? 'STANDARD',
    'PICKUP',
    'Hôm nay',
    'Ca Sáng',
    'SENDER',
    'CASH',
    0,
    '',
  ];
}

test('parseStorageTypeCell accepts EN and VN variants and rejects invalid values', () => {
  assert.equal(parseStorageTypeCell('NORMAL').value, 'NORMAL');
  assert.equal(parseStorageTypeCell('Thường').value, 'NORMAL');
  assert.equal(parseStorageTypeCell('FRAGILE').value, 'FRAGILE');
  assert.equal(parseStorageTypeCell('Dễ vỡ').value, 'FRAGILE');
  assert.equal(parseStorageTypeCell('FROZEN').value, 'FROZEN');
  assert.equal(parseStorageTypeCell('Đông lạnh').value, 'FROZEN');
  assert.equal(parseStorageTypeCell('').value, null);
  assert.equal(parseStorageTypeCell('').error, undefined);

  const bad = parseStorageTypeCell('SAI_LOAI');
  assert.equal(bad.value, null);
  assert.ok(bad.error && bad.error.includes('SAI_LOAI'));
});

test('legacy 26-column Excel without storageType infers COLD_CHAIN/temp > fragile > normal and flags storageTypeInferred', () => {
  const sheet = [
    LEGACY_26_HEADERS,
    makeBaseRow({ receiverName: 'Khách Thường', isFragile: 'Không', temp: '', service: 'STANDARD' }),
    makeBaseRow({ receiverName: 'Khách Dễ Vỡ', isFragile: 'Có', temp: '', service: 'EXPRESS' }),
    makeBaseRow({ receiverName: 'Khách Lạnh ColdChain', isFragile: 'Có', temp: '', service: 'COLD_CHAIN' }),
    makeBaseRow({ receiverName: 'Khách Lạnh Nhiệt Độ', isFragile: 'Không', temp: '2-8 °C', service: 'STANDARD' }),
  ];

  const { rows, hasStorageTypeColumn } = parseBulkOrderSheetRows(sheet);
  assert.equal(hasStorageTypeColumn, false);
  assert.equal(rows.length, 4);
  assert.equal(rows.every((r) => !r.rowError), true);
  assert.equal(rows.every((r) => r.storageTypeInferred === true), true);

  assert.equal(rows[0].storageType, 'NORMAL');
  assert.equal(rows[1].storageType, 'FRAGILE');
  assert.equal(rows[2].storageType, 'FROZEN');
  assert.equal(rows[3].storageType, 'FROZEN');
});

test('new 28-column Excel parses explicit values (EN/VN), infers blank cells, and reports row-level errors for invalid values', () => {
  const sheet = [
    NEW_28_HEADERS,
    [...makeBaseRow({ receiverName: 'R2 Thường' }), 'Thường', 'Không'],
    [...makeBaseRow({ receiverName: 'R3 Dễ vỡ' }), 'FRAGILE', 'Có'],
    [...makeBaseRow({ receiverName: 'R4 Đông lạnh' }), 'Đông lạnh', 'Có'],
    [...makeBaseRow({ receiverName: 'R5 Trống suy luận', isFragile: 'Có' }), '', 'Không'],
    [...makeBaseRow({ receiverName: 'R6 Sai giá trị' }), 'KHONG_HOP_LE', 'Không'],
  ];

  const { rows, hasStorageTypeColumn } = parseBulkOrderSheetRows(sheet);
  assert.equal(hasStorageTypeColumn, true);
  assert.equal(rows.length, 5);

  assert.equal(rows[0].storageType, 'NORMAL');
  assert.equal(rows[0].storageTypeInferred, false);
  assert.equal(rows[0].keepUpright, false);
  assert.equal(rows[0].rowError, undefined);

  assert.equal(rows[1].storageType, 'FRAGILE');
  assert.equal(rows[1].storageTypeInferred, false);
  assert.equal(rows[1].keepUpright, true);
  assert.equal(rows[1].isFragile, true);

  assert.equal(rows[2].storageType, 'FROZEN');
  assert.equal(rows[2].storageTypeInferred, false);
  assert.equal(rows[2].keepUpright, true);

  assert.equal(rows[3].storageType, 'FRAGILE');
  assert.equal(rows[3].storageTypeInferred, true);
  assert.equal(rows[3].rowError, undefined);

  assert.equal(rows[4].excelRowNumber, 6);
  assert.ok(rows[4].rowError && rows[4].rowError.includes('KHONG_HOP_LE'));
});

test('inferBulkStorageType matches CreateOrderModal priority strictly', () => {
  assert.equal(inferBulkStorageType({ serviceCode: 'COLD_CHAIN', isFragile: true }), 'FROZEN');
  assert.equal(inferBulkStorageType({ serviceCode: 'STANDARD', temperatureRequirement: '4C', isFragile: false }), 'FROZEN');
  assert.equal(inferBulkStorageType({ serviceCode: 'STANDARD', isFragile: true }), 'FRAGILE');
  assert.equal(inferBulkStorageType({ serviceCode: 'EXPRESS', isFragile: false }), 'NORMAL');
});

test('27-column template supports SAVING, E_WALLET, scheduledPickupAt, and enforces CreateOrderModal validations', () => {
  const HEADERS_27 = LEGACY_26_HEADERS.slice(0, 25).concat([
    'Loại bảo quản (storageType)',
    'Giữ thẳng đứng (Có/Không)',
  ]);

  const validSavingRow = makeBaseRow({ receiverName: 'Khách Tiết Kiệm', service: 'SAVING' }).slice(0, 25);
  validSavingRow[23] = 'E_WALLET';
  validSavingRow.push('Thường', 'Không');

  const dropOffRow = makeBaseRow({ receiverName: 'Khách Tự Gửi' }).slice(0, 25);
  dropOffRow[19] = 'DROP_OFF';
  dropOffRow.push('Thường', 'Không');

  const expressDropOffRow = makeBaseRow({ receiverName: 'Hỏa Tốc DropOff', service: 'EXPRESS' }).slice(0, 25);
  expressDropOffRow[19] = 'DROP_OFF';
  expressDropOffRow.push('Thường', 'Không');

  const expressFrozenRow = makeBaseRow({ receiverName: 'Hỏa Tốc Lạnh', service: 'EXPRESS' }).slice(0, 25);
  expressFrozenRow.push('Đông lạnh', 'Không');

  const expressHeavyRow = makeBaseRow({ receiverName: 'Hỏa Tốc Nặng', service: 'EXPRESS', weight: 35 }).slice(0, 25);
  expressHeavyRow.push('Thường', 'Không');

  const missingWardRow = makeBaseRow({ receiverName: 'Thiếu Phường Nhận' }).slice(0, 25);
  missingWardRow[8] = '';
  missingWardRow.push('Thường', 'Không');

  const { rows } = parseBulkOrderSheetRows([
    HEADERS_27,
    validSavingRow,
    dropOffRow,
    expressDropOffRow,
    expressFrozenRow,
    expressHeavyRow,
    missingWardRow,
  ]);

  assert.equal(rows.length, 6);
  assert.equal(rows[0].serviceCode, 'SAVING');
  assert.equal(rows[0].paymentMethod, 'E_WALLET');
  assert.ok(rows[0].scheduledPickupAt);
  assert.equal(rows[0].rowError, undefined);

  assert.equal(rows[1].pickupType, 'DROP_OFF');
  assert.equal(rows[1].scheduledPickupAt, null);
  assert.equal(rows[1].rowError, undefined);

  assert.match(rows[2].rowError || '', /PICKUP/);
  assert.match(rows[3].rowError || '', /Đông lạnh|FROZEN/);
  assert.match(rows[4].rowError || '', /30 kg/);
  assert.match(rows[5].rowError || '', /Phường\/Xã nhận/);
});

test('22-column receiver-only template parses without sender columns and validates DB province/ward', () => {
  const row22 = [
    'Nguyễn Văn A',
    '0902000001',
    '25 Lê Lợi',
    'Thành phố Hồ Chí Minh',
    'Phường Bến Thành',
    'Quần áo đóng thùng',
    2.5,
    30,
    25,
    15,
    500000,
    'Không',
    '',
    'STANDARD',
    'PICKUP',
    'Hôm nay',
    'Ca Sáng',
    'SENDER',
    'E_WALLET',
    0,
    'Thường',
    'Không',
  ];

  const { rows, isSenderOmittedTemplate } = parseBulkOrderSheetRows([BULK_22_HEADERS, row22]);
  assert.equal(isSenderOmittedTemplate, true);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].receiverName, 'Nguyễn Văn A');
  assert.equal(rows[0].receiverWard, 'Phường Bến Thành');
  assert.equal(rows[0].paymentMethod, 'E_WALLET');
  assert.equal(rows[0].storageType, 'NORMAL');
  assert.equal(rows[0].rowError, undefined);

  const provinces = [
    { code: '79', name: 'Hồ Chí Minh', fullName: 'Thành phố Hồ Chí Minh' },
  ];
  const wardsByProvince = {
    '79': [
      { code: '26743', name: 'Bến Thành', fullName: 'Phường Bến Thành' },
      { code: '26842', name: 'Tăng Nhơn Phú', fullName: 'Phường Tăng Nhơn Phú' },
    ],
  };

  const okAdmin = resolveReceiverAdminFromDb({
    provinceInput: 'Thành phố Hồ Chí Minh',
    wardInput: 'Phường Tăng Nhơn Phú A',
    provinces,
    wardsByProvince,
  });
  assert.equal(okAdmin.matchedWardCode, '26842');
  assert.equal(okAdmin.error, undefined);

  const badWard = resolveReceiverAdminFromDb({
    provinceInput: 'Thành phố Hồ Chí Minh',
    wardInput: 'Phường Không Tồn Tại',
    provinces,
    wardsByProvince,
  });
  assert.ok(badWard.error);
});
