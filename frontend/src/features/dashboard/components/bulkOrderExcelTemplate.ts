import ExcelJS from 'exceljs';
import { CONFIG } from '../../../config';
import { BULK_22_HEADERS } from './bulkOrderParser';

export { BULK_22_HEADERS };

export interface DbProvinceItem {
  code: string;
  name: string;
  fullName?: string | null;
}

export interface DbWardItem {
  code: string;
  name: string;
  fullName?: string | null;
  provinceCode?: string | null;
}

const BULK_22_SAMPLE_ROWS = [
  [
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
    'CASH',
    0,
    'Thường',
    'Không',
  ],
  [
    'Trần Thị B',
    '0902000002',
    '97 Man Thiện',
    'Thành phố Hồ Chí Minh',
    'Phường Tăng Nhơn Phú',
    'Bộ ly gốm sứ cao cấp',
    3.2,
    28,
    22,
    20,
    1200000,
    'Có',
    '',
    'EXPRESS',
    'PICKUP',
    'Hôm nay',
    'Ca Chiều',
    'SENDER',
    'COD',
    1200000,
    'Dễ vỡ',
    'Có',
  ],
  [
    'Lê Văn C',
    '0902000003',
    '45 Võ Văn Ngân',
    'Thành phố Hồ Chí Minh',
    'Phường Thủ Đức',
    'Cá hồi tươi đóng thùng xốp',
    4.0,
    35,
    25,
    20,
    950000,
    'Không',
    '2-8 °C',
    'COLD_CHAIN',
    'DROP_OFF',
    'Hôm nay',
    'Ca Sáng',
    'SENDER',
    'E_WALLET',
    0,
    'Đông lạnh',
    'Có',
  ],
];

function columnNumberToName(col: number): string {
  let name = '';
  let n = col;
  while (n > 0) {
    const rem = (n - 1) % 26;
    name = String.fromCharCode(65 + rem) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

export async function fetchAllProvincesAndWards(token: string): Promise<{
  provinces: DbProvinceItem[];
  wardsByProvince: Record<string, DbWardItem[]>;
}> {
  const provRes = await fetch(`${CONFIG.API_BASE_URL}/locations/provinces`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const provData = await provRes.json();
  const provinces: DbProvinceItem[] = provData.success && Array.isArray(provData.data) ? provData.data : [];

  const wardsByProvince: Record<string, DbWardItem[]> = {};
  await Promise.all(
    provinces.map(async (p) => {
      try {
        const wRes = await fetch(`${CONFIG.API_BASE_URL}/locations/provinces/${encodeURIComponent(p.code)}/wards`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const wData = await wRes.json();
        wardsByProvince[p.code] = wData.success && Array.isArray(wData.data) ? wData.data : [];
      } catch {
        wardsByProvince[p.code] = [];
      }
    })
  );

  return { provinces, wardsByProvince };
}

export async function downloadBulkOrderExcelTemplate(params: {
  provinces: DbProvinceItem[];
  wardsByProvince: Record<string, DbWardItem[]>;
}): Promise<void> {
  const { provinces, wardsByProvince } = params;
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Smart Logistics Platform';

  const sheet = workbook.addWorksheet('DonHangMau', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  const refSheet = workbook.addWorksheet('DanhMuc_HanhChinh');
  refSheet.state = 'hidden';

  // Header & Sample rows (style từng ô A1:V1 để màu header tách biệt rõ ràng với các dòng dữ liệu)
  const headerRow = sheet.addRow(BULK_22_HEADERS);
  headerRow.height = 28;
  headerRow.eachCell({ includeEmpty: false }, (cell) => {
    cell.font = { bold: true, size: 11, color: { argb: 'FFFFFFFF' } };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFB91C1C' }, // Đỏ đậm Velocity nổi bật hẳn so với dòng dữ liệu
    };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FF7F1D1D' } },
      bottom: { style: 'medium', color: { argb: 'FF7F1D1D' } },
      left: { style: 'thin', color: { argb: 'FFDC2626' } },
      right: { style: 'thin', color: { argb: 'FFDC2626' } },
    };
  });

  for (const sample of BULK_22_SAMPLE_ROWS) {
    const dataRow = sheet.addRow(sample);
    dataRow.height = 22;
    dataRow.eachCell({ includeEmpty: false }, (cell) => {
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFFFFFFF' },
      };
      cell.alignment = { vertical: 'middle' };
      cell.border = {
        bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      };
    });
  }

  sheet.columns = BULK_22_HEADERS.map((h) => ({
    width: Math.max(18, h.length + 4),
  }));

  // Populate reference sheet:
  // Col A: Province display name (for DS_TINH dropdown)
  // Col B: Defined name key (TINH_<code>) for VLOOKUP + INDIRECT dependent ward dropdown
  // Col C+: Each province's ward list
  refSheet.getCell('A1').value = 'TinhThanh';
  refSheet.getCell('B1').value = 'MaVung';

  if (provinces.length > 0) {
    provinces.forEach((p, idx) => {
      const rowNum = idx + 2;
      const provDisplay = p.fullName || p.name;
      const rangeKey = `TINH_${p.code.replace(/[^a-zA-Z0-9_]/g, '_')}`;
      refSheet.getCell(rowNum, 1).value = provDisplay;
      refSheet.getCell(rowNum, 2).value = rangeKey;

      const wardCol = idx + 3;
      const colLetter = columnNumberToName(wardCol);
      refSheet.getCell(1, wardCol).value = rangeKey;

      const wards = wardsByProvince[p.code] || [];
      if (wards.length > 0) {
        wards.forEach((w, wIdx) => {
          refSheet.getCell(wIdx + 2, wardCol).value = w.fullName || w.name;
        });
        workbook.definedNames.add(
          `DanhMuc_HanhChinh!$${colLetter}$2:$${colLetter}$${wards.length + 1}`,
          rangeKey
        );
      } else {
        refSheet.getCell(2, wardCol).value = '';
        workbook.definedNames.add(`DanhMuc_HanhChinh!$${colLetter}$2:$${colLetter}$2`, rangeKey);
      }
    });

    workbook.definedNames.add(
      `DanhMuc_HanhChinh!$A$2:$A$${provinces.length + 1}`,
      'DS_TINH'
    );
  }

  // Apply Data Validations for rows 2..201 (200 rows)
  const MAX_ROW = 201;
  for (let r = 2; r <= MAX_ROW; r++) {
    if (provinces.length > 0) {
      // D: Tỉnh/TP nhận (chọn Tỉnh/TP trước)
      sheet.getCell(`D${r}`).dataValidation = {
        type: 'list',
        allowBlank: false,
        formulae: ['=DS_TINH'],
        showErrorMessage: true,
        errorTitle: 'Tỉnh/TP không hợp lệ',
        error: 'Vui lòng chọn Tỉnh/Thành phố từ danh sách đơn vị hành chính.',
      };
      // E: Phường/Xã nhận (phụ thuộc theo cột D - Tỉnh/TP nhận)
      sheet.getCell(`E${r}`).dataValidation = {
        type: 'list',
        allowBlank: false,
        formulae: [
          `=INDIRECT(VLOOKUP(D${r},DanhMuc_HanhChinh!$A$2:$B$${provinces.length + 1},2,FALSE))`,
        ],
        showErrorMessage: true,
        errorTitle: 'Phường/Xã không hợp lệ',
        error: 'Vui lòng chọn Tỉnh/TP trước, sau đó chọn lại Phường/Xã thuộc tỉnh đó.',
      };
      // Với các dòng mới (từ dòng 5 trở đi): tự động điền Phường/Xã đầu tiên ngay khi chọn Tỉnh/TP ở cột D
      if (r >= 5) {
        sheet.getCell(`E${r}`).value = {
          formula: `IFERROR(INDEX(INDIRECT(VLOOKUP(D${r},DanhMuc_HanhChinh!$A$2:$B$${provinces.length + 1},2,FALSE)),1),"")`,
        };
      }
    }

    sheet.getCell(`L${r}`).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: ['"Có,Không"'],
    };
    sheet.getCell(`N${r}`).dataValidation = {
      type: 'list',
      allowBlank: false,
      formulae: ['"STANDARD,SAVING,EXPRESS,COLD_CHAIN"'],
    };
    sheet.getCell(`O${r}`).dataValidation = {
      type: 'list',
      allowBlank: false,
      formulae: ['"PICKUP,DROP_OFF"'],
    };
    sheet.getCell(`P${r}`).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: ['"Hôm nay,Ngày mai"'],
    };
    sheet.getCell(`Q${r}`).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: ['"Ca Sáng,Ca Chiều"'],
    };
    sheet.getCell(`R${r}`).dataValidation = {
      type: 'list',
      allowBlank: false,
      formulae: ['"SENDER,RECEIVER"'],
    };
    sheet.getCell(`S${r}`).dataValidation = {
      type: 'list',
      allowBlank: false,
      formulae: ['"CASH,COD,BANK_TRANSFER,E_WALLET"'],
    };
    sheet.getCell(`U${r}`).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: ['"Thường,Dễ vỡ,Đông lạnh"'],
    };
    sheet.getCell(`V${r}`).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: ['"Có,Không"'],
    };
  }

  // Highlight đỏ ô Phường/Xã (cột E) nếu người dùng đổi Tỉnh/TP (cột D) mà chưa chọn lại Phường/Xã khớp
  if (provinces.length > 0) {
    sheet.addConditionalFormatting({
      ref: `E2:E${MAX_ROW}`,
      rules: [
        {
          type: 'expression',
          priority: 1,
          formulae: [
            `AND(E2<>"",D2<>"",ISERROR(MATCH(E2,INDIRECT(VLOOKUP(D2,DanhMuc_HanhChinh!$A$2:$B$${provinces.length + 1},2,FALSE)),0)))`,
          ],
          style: {
            fill: {
              type: 'pattern',
              pattern: 'solid',
              bgColor: { argb: 'FFFEE2E2' },
            },
            font: {
              color: { argb: 'FFB91C1C' },
              bold: true,
            },
          },
        },
      ],
    });
  }

  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'MAU_FILE_TAO_DON_HANG_LOAT_SLP.xlsx';
  a.click();
  URL.revokeObjectURL(url);
}
