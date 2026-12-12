export type BulkStorageType = 'NORMAL' | 'FRAGILE' | 'FROZEN';

export const BULK_22_HEADERS = [
  'Tên người nhận',
  'SĐT người nhận',
  'Địa chỉ giao hàng',
  'Tỉnh/TP nhận',
  'Phường/Xã nhận',
  'Mô tả hàng hóa',
  'Cân nặng (kg)',
  'Dài (cm)',
  'Rộng (cm)',
  'Cao (cm)',
  'Giá trị khai báo',
  'Hàng dễ vỡ (Có/Không)',
  'Yêu cầu nhiệt độ',
  'Gói dịch vụ (STANDARD/SAVING/EXPRESS/COLD_CHAIN)',
  'Hình thức lấy hàng (PICKUP/DROP_OFF)',
  'Ngày lấy hàng',
  'Ca lấy hàng',
  'Người trả cước (SENDER/RECEIVER)',
  'Thanh toán (CASH/COD/BANK_TRANSFER/E_WALLET)',
  'Tiền thu hộ COD',
  'Loại bảo quản (storageType)',
  'Giữ thẳng đứng (Có/Không)',
];

export interface ParsedOrderRow {
  excelRowNumber: number;
  pickupAddressId?: string;
  senderName: string;
  senderPhone: string;
  senderAddress: string;
  senderWard: string;
  senderProvince: string;

  receiverName: string;
  receiverPhone: string;
  deliveryAddressText: string;
  receiverWard: string;
  receiverProvince: string;
  receiverWardCode?: string;

  description: string;
  weight: number;
  length: number;
  width: number;
  height: number;
  declaredValue: number;
  isFragile: boolean;
  temperatureRequirement?: string;
  storageType: BulkStorageType;
  /** True when storageType was auto-inferred (legacy Excel without column or blank cell). */
  storageTypeInferred: boolean;
  keepUpright: boolean;

  serviceCode: 'STANDARD' | 'SAVING' | 'EXPRESS' | 'COLD_CHAIN';
  pickupType: 'PICKUP' | 'DROP_OFF';
  pickupDateStr: string;
  pickupShiftStr: string;
  scheduledPickupAt: string | null;
  feePayer: 'SENDER' | 'RECEIVER';
  paymentMethod: 'CASH' | 'COD' | 'BANK_TRANSFER' | 'E_WALLET';
  codAmount: number;
  rowError?: string;
}

export function stripAccentsLower(str: string): string {
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .trim()
    .toLowerCase();
}

export function parseStorageTypeCell(raw: unknown): {
  value: BulkStorageType | null;
  error?: string;
} {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return { value: null };
  }
  const rawStr = String(raw).trim();
  const norm = stripAccentsLower(rawStr);

  if (norm === 'normal' || norm === 'th' || norm === 'thuong' || norm === 'hang thuong') {
    return { value: 'NORMAL' };
  }
  if (norm === 'fragile' || norm === 'dv' || norm === 'de vo' || norm === 'hang de vo') {
    return { value: 'FRAGILE' };
  }
  if (
    norm === 'frozen' ||
    norm === 'dl' ||
    norm === 'dong lanh' ||
    norm === 'hang dong lanh' ||
    norm === 'lanh' ||
    norm === 'mat'
  ) {
    return { value: 'FROZEN' };
  }

  return {
    value: null,
    error: `Loại bảo quản "${rawStr}" không hợp lệ (chỉ chấp nhận NORMAL / FRAGILE / FROZEN hoặc Thường / Dễ vỡ / Đông lạnh).`,
  };
}

/**
 * Infer storageType with exact same priority as CreateOrderModal & backend resolveStorageType:
 * COLD_CHAIN or non-empty temperatureRequirement -> FROZEN
 * else isFragile -> FRAGILE
 * else -> NORMAL
 */
export function inferBulkStorageType(params: {
  serviceCode: string;
  temperatureRequirement?: string;
  isFragile: boolean;
}): BulkStorageType {
  if (
    params.serviceCode.toUpperCase() === 'COLD_CHAIN' ||
    (params.temperatureRequirement && params.temperatureRequirement.trim().length > 0)
  ) {
    return 'FROZEN';
  }
  if (params.isFragile) {
    return 'FRAGILE';
  }
  return 'NORMAL';
}

/**
 * Builds ISO `scheduledPickupAt` matching CreateOrderModal:
 * - DROP_OFF -> null
 * - PICKUP -> date ("Hôm nay", "Ngày mai", YYYY-MM-DD, DD/MM/YYYY) + shift ("Ca Sáng" -> 11:00, "Ca Chiều" -> 17:00)
 */
export function buildBulkScheduledPickupAt(
  pickupType: 'PICKUP' | 'DROP_OFF',
  pickupDateStr: string,
  pickupShiftStr: string
): string | null {
  if (pickupType === 'DROP_OFF') return null;

  const dateNorm = stripAccentsLower(pickupDateStr || '');
  const shiftNorm = stripAccentsLower(pickupShiftStr || '');

  const pickupDate = new Date();
  if (dateNorm.includes('mai') || dateNorm.includes('tomorrow')) {
    pickupDate.setDate(pickupDate.getDate() + 1);
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(dateNorm)) {
    const [y, m, d] = dateNorm.split('-').map(Number);
    pickupDate.setFullYear(y, m - 1, d);
  } else if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(dateNorm)) {
    const [d, m, y] = dateNorm.split('/').map(Number);
    pickupDate.setFullYear(y, m - 1, d);
  }

  if (shiftNorm.includes('chieu') || shiftNorm.includes('afternoon')) {
    pickupDate.setHours(17, 0, 0, 0);
  } else {
    pickupDate.setHours(11, 0, 0, 0);
  }

  return pickupDate.toISOString();
}

function stripProvincePrefix(norm: string): string {
  return norm.replace(/^(thanh pho|tp\.?|tinh)\s+/i, '').trim();
}

function stripWardPrefix(norm: string): string {
  return norm.replace(/^(phuong|xa|thi tran|p\.|x\.|tt\.)\s+/i, '').trim();
}

/**
 * Resolves and validates receiverProvince & receiverWard against DB administrative units.
 */
export function resolveReceiverAdminFromDb(params: {
  provinceInput: string;
  wardInput: string;
  provinces: Array<{ code: string; name: string; fullName?: string | null }>;
  wardsByProvince: Record<
    string,
    Array<{ code: string; name: string; fullName?: string | null }>
  >;
}): {
  matchedProvinceName?: string;
  matchedWardName?: string;
  matchedWardCode?: string;
  error?: string;
} {
  const { provinceInput, wardInput, provinces, wardsByProvince } = params;
  if (provinces.length === 0) return {};

  const pNorm = stripProvincePrefix(stripAccentsLower(provinceInput));
  const matchedProv = provinces.find((p) => {
    const n1 = stripProvincePrefix(stripAccentsLower(p.name));
    const n2 = stripProvincePrefix(stripAccentsLower(p.fullName || p.name));
    return (
      pNorm === n1 ||
      pNorm === n2 ||
      (p.code === '79' && (pNorm === 'hcm' || pNorm === 'tphcm')) ||
      (p.code === '01' && pNorm === 'hn')
    );
  });

  if (!matchedProv) {
    return {
      error: `Tỉnh/TP nhận "${provinceInput}" không khớp danh mục hành chính mới. Vui lòng chọn từ dropdown.`,
    };
  }

  const provWards = wardsByProvince[matchedProv.code] || [];
  if (provWards.length === 0) {
    return { matchedProvinceName: matchedProv.fullName || matchedProv.name };
  }

  const wNorm = stripWardPrefix(stripAccentsLower(wardInput));
  const wNoUnit = wNorm.replace(/\s+[a-z0-9]$/i, '').trim();

  let matchedWard = provWards.find((w) => {
    const wn1 = stripWardPrefix(stripAccentsLower(w.name));
    const wn2 = stripWardPrefix(stripAccentsLower(w.fullName || w.name));
    return wNorm === wn1 || wNorm === wn2;
  });

  if (!matchedWard && wNoUnit && wNoUnit !== wNorm) {
    matchedWard = provWards.find((w) => {
      const wn1 = stripWardPrefix(stripAccentsLower(w.name));
      const wn2 = stripWardPrefix(stripAccentsLower(w.fullName || w.name));
      return wNoUnit === wn1 || wNoUnit === wn2;
    });
  }

  if (!matchedWard) {
    return {
      matchedProvinceName: matchedProv.fullName || matchedProv.name,
      error: `Phường/Xã nhận "${wardInput}" không thuộc ${matchedProv.fullName || matchedProv.name} (hoặc tên cũ đã sáp nhập). Vui lòng chọn từ dropdown.`,
    };
  }

  return {
    matchedProvinceName: matchedProv.fullName || matchedProv.name,
    matchedWardName: matchedWard.fullName || matchedWard.name,
    matchedWardCode: matchedWard.code,
  };
}

/**
 * Parse 2D array from XLSX sheet (row 0 = header, row 1..N = order rows).
 * Supports BOTH:
 * - New 22-column receiver-only template (starts with "Tên người nhận")
 * - Legacy 26/27/28-column templates (starts with "Tên người gửi")
 */
export function parseBulkOrderSheetRows(jsonRows: any[][]): {
  rows: ParsedOrderRow[];
  hasStorageTypeColumn: boolean;
  isSenderOmittedTemplate: boolean;
} {
  if (!jsonRows || jsonRows.length <= 1) {
    return { rows: [], hasStorageTypeColumn: false, isSenderOmittedTemplate: true };
  }

  const headerRow = (jsonRows[0] || []).map((h) => stripAccentsLower(String(h || '')));
  const firstColHeader = headerRow[0] || '';
  const isSenderOmittedTemplate =
    firstColHeader.includes('nguoi nhan') || !firstColHeader.includes('nguoi gui');

  // Offset: 0 for 22-col receiver-only template, +5 for legacy templates with 5 sender cols
  const offset = isSenderOmittedTemplate ? 0 : 5;

  const detectedStorageIdx = headerRow.findIndex(
    (h) => h.includes('storagetype') || h.includes('loai bao quan')
  );
  const detectedUprightIdx = headerRow.findIndex(
    (h) => h.includes('keepupright') || h.includes('thang dung')
  );
  const detectedReceiverProvIdx = headerRow.findIndex(
    (h) => h.includes('tinh') && h.includes('nhan')
  );
  const detectedReceiverWardIdx = headerRow.findIndex(
    (h) => h.includes('phuong') && h.includes('nhan')
  );
  const receiverProvColIdx = detectedReceiverProvIdx >= 0 ? detectedReceiverProvIdx : offset + 4;
  const receiverWardColIdx = detectedReceiverWardIdx >= 0 ? detectedReceiverWardIdx : offset + 3;

  const hasStorageTypeColumn =
    isSenderOmittedTemplate || detectedStorageIdx >= 0 || headerRow.length >= 27;

  const storageColIdx =
    detectedStorageIdx >= 0
      ? detectedStorageIdx
      : isSenderOmittedTemplate
        ? 20
        : headerRow.length === 27
          ? 25
          : 26;
  const uprightColIdx =
    detectedUprightIdx >= 0
      ? detectedUprightIdx
      : isSenderOmittedTemplate
        ? 21
        : headerRow.length === 27
          ? 26
          : 27;

  const rows: ParsedOrderRow[] = [];

  for (let i = 1; i < jsonRows.length; i++) {
    const r = jsonRows[i];
    if (
      !r ||
      r.every((cell) => cell === undefined || cell === null || String(cell).trim() === '')
    ) {
      continue;
    }
    if (r.length < 3) continue;

    const excelRowNumber = i + 1;
    const senderName = !isSenderOmittedTemplate && r[0] ? String(r[0]).trim() : '';
    const senderPhone = !isSenderOmittedTemplate && r[1] ? String(r[1]).trim() : '';
    const senderAddress = !isSenderOmittedTemplate && r[2] ? String(r[2]).trim() : '';
    const senderWard = !isSenderOmittedTemplate && r[3] ? String(r[3]).trim() : '';
    const senderProvince = !isSenderOmittedTemplate && r[4] ? String(r[4]).trim() : '';

    const rName = r[offset + 0] ? String(r[offset + 0]).trim() : senderName;
    const rPhone = r[offset + 1] ? String(r[offset + 1]).trim() : senderPhone;
    const rAddr = r[offset + 2] ? String(r[offset + 2]).trim() : senderAddress;
    const rWard = r[receiverWardColIdx] ? String(r[receiverWardColIdx]).trim() : '';
    const rProv = r[receiverProvColIdx]
      ? String(r[receiverProvColIdx]).trim()
      : 'Thành phố Hồ Chí Minh';

    if (!rName || !rPhone || !rAddr) continue;

    const fragileRaw = r[offset + 11] ? stripAccentsLower(String(r[offset + 11])) : '';
    const isFragile = fragileRaw === 'co' || fragileRaw === 'true' || fragileRaw === '1';
    const tempReq = r[offset + 12] ? String(r[offset + 12]).trim() : undefined;
    const serviceNorm = r[offset + 13] ? stripAccentsLower(String(r[offset + 13])) : '';
    const serviceCode: ParsedOrderRow['serviceCode'] =
      serviceNorm.includes('cold') || serviceNorm.includes('lanh')
        ? 'COLD_CHAIN'
        : serviceNorm.includes('express') || serviceNorm.includes('hoa toc')
          ? 'EXPRESS'
          : serviceNorm.includes('saving') || serviceNorm.includes('tiet kiem')
            ? 'SAVING'
            : 'STANDARD';

    const pickupTypeRaw = r[offset + 14] ? String(r[offset + 14]).trim().toUpperCase() : '';
    const pickupType: 'PICKUP' | 'DROP_OFF' = pickupTypeRaw.includes('DROP')
      ? 'DROP_OFF'
      : 'PICKUP';
    const pickupDateStr = r[offset + 15] ? String(r[offset + 15]).trim() : 'Hôm nay';
    const pickupShiftStr = r[offset + 16] ? String(r[offset + 16]).trim() : 'Ca Sáng';

    const feePayerRaw = r[offset + 17] ? String(r[offset + 17]).trim().toUpperCase() : '';
    const paymentNorm = r[offset + 18] ? stripAccentsLower(String(r[offset + 18])) : '';
    const paymentMethod: ParsedOrderRow['paymentMethod'] =
      paymentNorm.includes('e_wallet') ||
      paymentNorm.includes('ewallet') ||
      paymentNorm.includes('zalopay') ||
      paymentNorm.includes('vi')
        ? 'E_WALLET'
        : paymentNorm.includes('cod')
          ? 'COD'
          : paymentNorm.includes('bank') || paymentNorm.includes('chuyen khoan')
            ? 'BANK_TRANSFER'
            : 'CASH';

    const uprightRaw =
      uprightColIdx < r.length && r[uprightColIdx] !== undefined
        ? stripAccentsLower(String(r[uprightColIdx]))
        : '';
    const keepUpright = uprightRaw === 'co' || uprightRaw === 'true' || uprightRaw === '1';

    const rawStorageCell = hasStorageTypeColumn ? r[storageColIdx] : undefined;
    const parsedStorage = parseStorageTypeCell(rawStorageCell);
    let rowError: string | undefined = parsedStorage.error;

    const inferredStorage = inferBulkStorageType({
      serviceCode,
      temperatureRequirement: tempReq,
      isFragile,
    });

    const storageTypeInferred = !parsedStorage.error && parsedStorage.value === null;
    const resolvedStorageType: BulkStorageType = parsedStorage.value ?? inferredStorage;

    const weightVal = parseFloat(r[offset + 6]);
    const lengthVal = parseFloat(r[offset + 7]);
    const widthVal = parseFloat(r[offset + 8]);
    const heightVal = parseFloat(r[offset + 9]);

    if (!rowError && (!Number.isFinite(weightVal) || weightVal <= 0)) {
      rowError = 'Cân nặng phải lớn hơn 0 kg.';
    } else if (!rowError && !isSenderOmittedTemplate && !senderWard) {
      rowError = 'Thiếu Phường/Xã gửi (bắt buộc để định tuyến bưu cục).';
    } else if (!rowError && !rWard) {
      rowError = 'Thiếu Phường/Xã nhận (bắt buộc để định tuyến bưu cục).';
    } else if (!rowError && serviceCode === 'EXPRESS' && pickupType === 'DROP_OFF') {
      rowError = 'Gói Hỏa tốc (EXPRESS) chỉ hỗ trợ lấy tận nơi (PICKUP).';
    } else if (!rowError && serviceCode === 'EXPRESS' && resolvedStorageType === 'FROZEN') {
      rowError = 'Gói Hỏa tốc (EXPRESS) không hỗ trợ hàng Đông lạnh (FROZEN).';
    } else if (!rowError && serviceCode === 'EXPRESS' && weightVal > 30) {
      rowError = 'Gói Hỏa tốc (EXPRESS) chỉ hỗ trợ tối đa 30 kg.';
    }

    rows.push({
      excelRowNumber,
      senderName,
      senderPhone,
      senderAddress,
      senderWard,
      senderProvince,

      receiverName: rName,
      receiverPhone: rPhone,
      deliveryAddressText: rAddr,
      receiverWard: rWard,
      receiverProvince: rProv,

      description: r[offset + 5] ? String(r[offset + 5]).trim() : 'Hàng hóa tổng hợp',
      weight: Number.isFinite(weightVal) && weightVal > 0 ? weightVal : 1.0,
      length: Number.isFinite(lengthVal) && lengthVal > 0 ? lengthVal : 10.0,
      width: Number.isFinite(widthVal) && widthVal > 0 ? widthVal : 10.0,
      height: Number.isFinite(heightVal) && heightVal > 0 ? heightVal : 10.0,
      declaredValue: parseFloat(r[offset + 10]) || 0.0,
      isFragile: isFragile || resolvedStorageType === 'FRAGILE',
      temperatureRequirement: tempReq,
      storageType: resolvedStorageType,
      storageTypeInferred,
      keepUpright,

      serviceCode,
      pickupType,
      pickupDateStr,
      pickupShiftStr,
      scheduledPickupAt: buildBulkScheduledPickupAt(pickupType, pickupDateStr, pickupShiftStr),
      feePayer: feePayerRaw.includes('RECEIVER') ? 'RECEIVER' : 'SENDER',
      paymentMethod,
      codAmount: parseFloat(r[offset + 19]) || 0.0,
      rowError,
    });
  }

  return { rows, hasStorageTypeColumn, isSenderOmittedTemplate };
}
