export type BulkStorageType = 'NORMAL' | 'FRAGILE' | 'FROZEN';

export interface ParsedOrderRow {
  excelRowNumber: number;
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

  serviceCode: string;
  pickupType: 'PICKUP' | 'DROP_OFF';
  pickupDateStr: string;
  pickupShiftStr: string;
  feePayer: 'SENDER' | 'RECEIVER';
  paymentMethod: 'CASH' | 'COD' | 'BANK_TRANSFER' | 'E_WALLET';
  codAmount: number;
  shipperNote: string;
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
 * Parse 2D array from XLSX sheet (row 0 = header, row 1..N = order rows).
 * Supports BOTH:
 * - Legacy 26-column template (without storageType/keepUpright): infers storageType & flags `storageTypeInferred = true`
 * - Updated 28-column template (with storageType & keepUpright): validates explicit values per row, infers if blank
 */
export function parseBulkOrderSheetRows(jsonRows: any[][]): {
  rows: ParsedOrderRow[];
  hasStorageTypeColumn: boolean;
} {
  if (!jsonRows || jsonRows.length <= 1) {
    return { rows: [], hasStorageTypeColumn: false };
  }

  const headerRow = (jsonRows[0] || []).map((h) => stripAccentsLower(String(h || '')));
  const detectedStorageIdx = headerRow.findIndex(
    (h) => h.includes('storagetype') || h.includes('loai bao quan')
  );
  const detectedUprightIdx = headerRow.findIndex(
    (h) => h.includes('keepupright') || h.includes('thang dung')
  );

  // If header has >= 27 columns without matching label, still check column 26; otherwise legacy 26-col file has no column
  const hasStorageTypeColumn = detectedStorageIdx >= 0 || headerRow.length >= 27;
  const storageColIdx = detectedStorageIdx >= 0 ? detectedStorageIdx : 26;
  const uprightColIdx = detectedUprightIdx >= 0 ? detectedUprightIdx : 27;

  const rows: ParsedOrderRow[] = [];

  for (let i = 1; i < jsonRows.length; i++) {
    const r = jsonRows[i];
    if (
      !r ||
      r.every((cell) => cell === undefined || cell === null || String(cell).trim() === '')
    ) {
      continue;
    }
    if (r.length < 5) continue;

    const excelRowNumber = i + 1;
    const rName = r[5] ? String(r[5]).trim() : r[0] ? String(r[0]).trim() : '';
    const rPhone = r[6] ? String(r[6]).trim() : r[1] ? String(r[1]).trim() : '';
    const rAddr = r[7] ? String(r[7]).trim() : r[2] ? String(r[2]).trim() : '';
    const rWard = r[8] ? String(r[8]).trim() : '';
    const rProv = r[9] ? String(r[9]).trim() : 'Thành phố Hồ Chí Minh';

    if (!rName || !rPhone || !rAddr) continue;

    const fragileRaw = r[16] ? stripAccentsLower(String(r[16])) : '';
    const isFragile = fragileRaw === 'co' || fragileRaw === 'true' || fragileRaw === '1';
    const tempReq = r[17] ? String(r[17]).trim() : undefined;
    const serviceRaw = r[18] ? String(r[18]).trim().toUpperCase() : '';
    const serviceCode = serviceRaw.includes('COLD')
      ? 'COLD_CHAIN'
      : serviceRaw.includes('EXPRESS')
        ? 'EXPRESS'
        : 'STANDARD';

    const pickupTypeRaw = r[19] ? String(r[19]).trim().toUpperCase() : '';
    const feePayerRaw = r[22] ? String(r[22]).trim().toUpperCase() : '';
    const paymentRaw = r[23] ? String(r[23]).trim().toUpperCase() : '';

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

    const weightVal = parseFloat(r[11]);
    const lengthVal = parseFloat(r[12]);
    const widthVal = parseFloat(r[13]);
    const heightVal = parseFloat(r[14]);
    if (!rowError && (!Number.isFinite(weightVal) || weightVal <= 0)) {
      rowError = 'Cân nặng phải lớn hơn 0 kg.';
    }

    rows.push({
      excelRowNumber,
      senderName: r[0] ? String(r[0]).trim() : '',
      senderPhone: r[1] ? String(r[1]).trim() : '',
      senderAddress: r[2] ? String(r[2]).trim() : '',
      senderWard: r[3] ? String(r[3]).trim() : '',
      senderProvince: r[4] ? String(r[4]).trim() : '',

      receiverName: rName,
      receiverPhone: rPhone,
      deliveryAddressText: rAddr,
      receiverWard: rWard,
      receiverProvince: rProv,

      description: r[10] ? String(r[10]).trim() : 'Hàng hóa tổng hợp',
      weight: Number.isFinite(weightVal) && weightVal > 0 ? weightVal : 1.0,
      length: Number.isFinite(lengthVal) && lengthVal > 0 ? lengthVal : 10.0,
      width: Number.isFinite(widthVal) && widthVal > 0 ? widthVal : 10.0,
      height: Number.isFinite(heightVal) && heightVal > 0 ? heightVal : 10.0,
      declaredValue: parseFloat(r[15]) || 0.0,
      isFragile: isFragile || resolvedStorageType === 'FRAGILE',
      temperatureRequirement: tempReq,
      storageType: resolvedStorageType,
      storageTypeInferred,
      keepUpright,

      serviceCode,
      pickupType: pickupTypeRaw.includes('DROP_OFF') ? 'DROP_OFF' : 'PICKUP',
      pickupDateStr: r[20] ? String(r[20]).trim() : 'Hôm nay',
      pickupShiftStr: r[21] ? String(r[21]).trim() : 'Ca Sáng',
      feePayer: feePayerRaw.includes('RECEIVER') ? 'RECEIVER' : 'SENDER',
      paymentMethod: paymentRaw.includes('COD')
        ? 'COD'
        : paymentRaw.includes('BANK')
          ? 'BANK_TRANSFER'
          : 'CASH',
      codAmount: parseFloat(r[24]) || 0.0,
      shipperNote: r[25] ? String(r[25]).trim() : '',
      rowError,
    });
  }

  return { rows, hasStorageTypeColumn };
}
