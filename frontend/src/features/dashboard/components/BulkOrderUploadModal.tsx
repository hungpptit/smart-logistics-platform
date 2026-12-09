import React, { useState, useRef } from 'react';
import {
  X,
  Upload,
  FileSpreadsheet,
  Download,
  Trash2,
  CheckCircle2,
  AlertCircle,
  Loader2,
  ArrowRight,
  AlertTriangle,
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { CONFIG } from '../../../config';
import { formatCurrency } from '../../../lib/utils';
import {
  parseBulkOrderSheetRows,
  type BulkStorageType,
  type ParsedOrderRow,
} from './bulkOrderParser';

interface BulkOrderUploadModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  token: string | null;
}

const STORAGE_TYPE_LABELS_VI: Record<BulkStorageType, string> = {
  NORMAL: 'Thường (TH)',
  FRAGILE: 'Dễ vỡ (DV)',
  FROZEN: 'Đông lạnh (DL)',
};

const STORAGE_TYPE_BADGE_CLS: Record<BulkStorageType, string> = {
  NORMAL: 'bg-slate-100 text-slate-800 border-slate-300',
  FRAGILE: 'bg-orange-100 text-orange-800 border-orange-300',
  FROZEN: 'bg-sky-100 text-sky-800 border-sky-300',
};

const BULK_TEMPLATE_HEADERS = [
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
  'Hàng dễ vỡ (Có/Không)',
  'Yêu cầu nhiệt độ',
  'Gói dịch vụ (STANDARD/EXPRESS/COLD_CHAIN)',
  'Hình thức lấy hàng (PICKUP/DROP_OFF)',
  'Ngày lấy hàng',
  'Ca lấy hàng',
  'Người trả cước (SENDER/RECEIVER)',
  'Thanh toán (CASH/COD/BANK_TRANSFER)',
  'Tiền thu hộ COD',
  'Ghi chú tài xế',
  'Loại bảo quản (storageType)',
  'Giữ thẳng đứng (Có/Không)',
];

const BULK_TEMPLATE_SAMPLE_ROWS = [
  [
    'Cửa hàng Thời trang A',
    '0901000001',
    '100 Nguyễn Du',
    'Phường Bến Thành',
    'Thành phố Hồ Chí Minh',
    'Nguyễn Văn A',
    '0902000001',
    '25 Lê Lợi',
    'Phường Bến Nghé',
    'Thành phố Hồ Chí Minh',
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
    'Giao giờ hành chính',
    'Thường',
    'Không',
  ],
  [
    'Gốm Sứ Bát Tràng',
    '0901000002',
    '50 Võ Văn Ngân',
    'Phường Linh Chiểu',
    'Thành phố Hồ Chí Minh',
    'Trần Thị B',
    '0902000002',
    '88 Nguyễn Huệ',
    'Phường Bến Nghé',
    'Thành phố Hồ Chí Minh',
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
    'Hàng dễ vỡ, nhẹ tay',
    'Dễ vỡ',
    'Có',
  ],
  [
    'Thực phẩm Sạch C',
    '0901000003',
    '12 Phan Xích Long',
    'Phường 2',
    'Thành phố Hồ Chí Minh',
    'Lê Văn C',
    '0902000003',
    '45 Hai Bà Trưng',
    'Phường Bến Nghé',
    'Thành phố Hồ Chí Minh',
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
    'BANK_TRANSFER',
    0,
    'Bảo quản lạnh liên tục',
    'Đông lạnh',
    'Có',
  ],
];

export const BulkOrderUploadModal: React.FC<BulkOrderUploadModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  token,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragActive, setDragActive] = useState(false);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [progress, setProgress] = useState({ current: 0, total: 0 });

  const [parsedRows, setParsedRows] = useState<ParsedOrderRow[]>([]);
  const [createdOrderCodes, setCreatedOrderCodes] = useState<string[]>([]);
  const [showSuccessModal, setShowSuccessModal] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleDownloadTemplate = () => {
    const ws = XLSX.utils.aoa_to_sheet([BULK_TEMPLATE_HEADERS, ...BULK_TEMPLATE_SAMPLE_ROWS]);
    ws['!cols'] = BULK_TEMPLATE_HEADERS.map((h) => ({ wch: Math.max(16, h.length + 2) }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'DonHangMau');
    XLSX.writeFile(wb, 'MAU_FILE_TAO_DON_HANG_LOAT_SLP.xlsx');
  };

  const handleDrag = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'dragenter' || e.type === 'dragover') {
      setDragActive(true);
    } else if (e.type === 'dragleave') {
      setDragActive(false);
    }
  };

  const processFile = (file: File) => {
    setLoading(true);
    setErrorMessage(null);

    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const data = new Uint8Array(e.target?.result as ArrayBuffer);
        const workbook = XLSX.read(data, { type: 'array' });
        const firstSheetName = workbook.SheetNames[0];
        const worksheet = workbook.Sheets[firstSheetName];

        const jsonRows: any[][] = XLSX.utils.sheet_to_json(worksheet, { header: 1 });
        if (!jsonRows || jsonRows.length <= 1) {
          setErrorMessage('File Excel không có dữ liệu hoặc sai định dạng mẫu.');
          setLoading(false);
          return;
        }

        const { rows } = parseBulkOrderSheetRows(jsonRows);

        if (rows.length === 0) {
          setErrorMessage('Không tìm thấy dòng đơn hàng hợp lệ nào trong file Excel.');
        } else {
          setParsedRows(rows);
        }
      } catch {
        setErrorMessage('Lỗi đọc file Excel: Vui lòng dùng đúng định dạng file mẫu .xlsx / .csv');
      } finally {
        setLoading(false);
      }
    };

    reader.readAsArrayBuffer(file);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      processFile(e.dataTransfer.files[0]);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      processFile(e.target.files[0]);
    }
  };

  const handleDeleteRow = (index: number) => {
    setParsedRows((prev) => prev.filter((_, i) => i !== index));
  };

  const invalidRows = parsedRows.filter((r) => Boolean(r.rowError));
  const inferredRowsCount = parsedRows.filter((r) => !r.rowError && r.storageTypeInferred).length;

  const handleBulkSubmit = async () => {
    if (parsedRows.length === 0 || !token) return;
    if (invalidRows.length > 0) {
      setErrorMessage(
        `Có ${invalidRows.length} dòng bị lỗi dữ liệu (ví dụ Loại bảo quản không hợp lệ). Vui lòng xóa dòng lỗi hoặc sửa file Excel và tải lại.`
      );
      return;
    }

    setSubmitting(true);
    setProgress({ current: 0, total: parsedRows.length });
    const codes: string[] = [];

    for (let i = 0; i < parsedRows.length; i++) {
      const row = parsedRows[i];
      setProgress({ current: i + 1, total: parsedRows.length });

      const payload = {
        serviceCode: row.serviceCode,
        feePayer: row.feePayer,
        paymentMethod: row.paymentMethod,
        pickupType: row.pickupType,
        codAmount: row.codAmount,
        senderContact: {
          fullName: row.senderName || 'Kho hàng Khách hàng',
          phone: row.senderPhone || '0900000000',
        },
        receiverContact: {
          fullName: row.receiverName,
          phone: row.receiverPhone,
        },
        pickupAddress: {
          addressLine1: row.senderAddress || '100 Nguyễn Du',
          province: row.senderProvince || 'Thành phố Hồ Chí Minh',
          ward: row.senderWard || 'Phường Bến Thành',
        },
        deliveryAddress: {
          addressLine1: row.deliveryAddressText,
          province: row.receiverProvince || 'Thành phố Hồ Chí Minh',
          ward: row.receiverWard || '',
        },
        packages: [
          {
            weight: row.weight,
            length: row.length,
            width: row.width,
            height: row.height,
            isFragile: row.isFragile,
            storageType: row.storageType,
            keepUpright: row.keepUpright,
            description: row.description,
            declaredValue: row.declaredValue,
            temperatureRequirement: row.temperatureRequirement,
          },
        ],
      };

      try {
        const res = await fetch(`${CONFIG.API_BASE_URL}/orders`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(payload),
        });

        const data = await res.json();
        if (res.ok && data.success && data.data) {
          const code = data.data.orderCode || data.data.trackingCode || data.data.id;
          codes.push(code);
        }
      } catch (err) {
        console.error('Lỗi khi tạo đơn hàng loạt:', err);
      }
    }

    setSubmitting(false);
    setCreatedOrderCodes(codes);
    setShowSuccessModal(true);
  };

  const totalWeight = parsedRows.reduce((acc, r) => acc + r.weight, 0);
  const totalCOD = parsedRows.reduce((acc, r) => acc + r.codAmount, 0);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 overflow-y-auto animate-fade-in">
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-2xl border border-gray-100 dark:border-gray-800 w-full max-w-5xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Modal Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-100 dark:border-gray-800 bg-gray-50/50 dark:bg-gray-800/50">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 bg-red-100 dark:bg-red-950/50 text-red-600 dark:text-red-400 rounded-xl">
              <FileSpreadsheet className="w-6 h-6" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-gray-900 dark:text-white">
                Tải Lên Đơn Hàng Loạt Bằng Excel
              </h2>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                Hỗ trợ cột Loại bảo quản (<code>NORMAL / FRAGILE / FROZEN</code> hoặc <strong>Thường / Dễ vỡ / Đông lạnh</strong>) & Giữ thẳng đứng.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-xl transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-6 overflow-y-auto flex-1 space-y-5">
          {/* Download Template Banner */}
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between p-4 bg-gradient-to-r from-blue-50 to-indigo-50 dark:from-blue-950/30 dark:to-indigo-950/30 rounded-xl border border-blue-100 dark:border-blue-900/50 gap-4">
            <div className="flex items-center space-x-3">
              <div className="p-2 bg-blue-600 text-white rounded-lg">
                <Download className="w-5 h-5" />
              </div>
              <div>
                <h4 className="text-sm font-bold text-gray-900 dark:text-white">
                  Tải xuống File Excel Mẫu Chuẩn (28 Cột — có Loại bảo quản)
                </h4>
                <p className="text-xs text-gray-600 dark:text-gray-300">
                  Bao gồm 3 dòng mẫu: <strong>Thường</strong>, <strong>Dễ vỡ</strong>, <strong>Đông lạnh</strong> (cột <code>Loại bảo quản (storageType)</code>).
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleDownloadTemplate}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-lg shadow-sm transition-colors flex items-center space-x-2 shrink-0 cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span>TẢI MẪU EXCEL (.XLSX)</span>
            </button>
          </div>

          {/* Inferred StorageType Info Banner (legacy Excel or blank storageType cells) */}
          {inferredRowsCount > 0 && (
            <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl flex items-start gap-2.5 text-xs text-amber-900">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <span>
                Có <strong>{inferredRowsCount} dòng</strong> được <strong>tự suy luận</strong> loại bảo quản (từ gói dịch vụ <code>COLD_CHAIN</code> / nhiệt độ / hàng dễ vỡ). Vui lòng kiểm tra cột <strong>Bảo quản</strong> bên dưới trước khi bấm tạo đơn.
              </span>
            </div>
          )}

          {/* Row-level validation errors banner */}
          {invalidRows.length > 0 && (
            <div className="p-4 bg-red-50 border border-red-300 rounded-xl space-y-2 text-xs text-red-800">
              <div className="flex items-center gap-2 font-black text-red-700">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>Phát hiện {invalidRows.length} dòng bị lỗi giá trị trong file Excel:</span>
              </div>
              <ul className="list-disc pl-5 space-y-1 max-h-28 overflow-y-auto">
                {invalidRows.map((r, idx) => (
                  <li key={idx}>
                    <strong>Dòng {r.excelRowNumber}</strong> ({r.receiverName}): {r.rowError}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Upload Dropzone */}
          {parsedRows.length === 0 ? (
            <div
              onDragEnter={handleDrag}
              onDragLeave={handleDrag}
              onDragOver={handleDrag}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
              className={`border-2 border-dashed rounded-2xl p-8 text-center cursor-pointer transition-all ${
                dragActive
                  ? 'border-red-500 bg-red-50/50 dark:bg-red-950/20'
                  : 'border-gray-300 dark:border-gray-700 hover:border-red-400 dark:hover:border-red-500 bg-gray-50/30 dark:bg-gray-800/30'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx, .xls, .csv"
                onChange={handleFileChange}
                className="hidden"
              />

              {loading ? (
                <div className="flex flex-col items-center space-y-3 py-6">
                  <Loader2 className="w-10 h-10 text-red-600 animate-spin" />
                  <p className="text-sm font-semibold text-gray-700 dark:text-gray-300">
                    Đang đọc dữ liệu từ file Excel...
                  </p>
                </div>
              ) : (
                <div className="flex flex-col items-center space-y-3 py-4">
                  <div className="w-14 h-14 bg-red-100 dark:bg-red-950/50 rounded-full flex items-center justify-center text-red-600 dark:text-red-400">
                    <Upload className="w-7 h-7" />
                  </div>
                  <div>
                    <p className="text-sm font-bold text-gray-900 dark:text-white">
                      Kéo thả File Excel vào đây hoặc <span className="text-red-600 underline">bấm để chọn file</span>
                    </p>
                    <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                      Hỗ trợ các định dạng .XLSX, .XLS và .CSV
                    </p>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {/* Metrics Summary */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="p-4 bg-gray-50 dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700">
                  <p className="text-xs text-gray-500 dark:text-gray-400">Tổng số đơn nạp:</p>
                  <p className="text-xl font-bold text-gray-900 dark:text-white mt-1">
                    {parsedRows.length} đơn hàng
                    {invalidRows.length > 0 && (
                      <span className="ml-2 text-xs font-extrabold text-red-600">
                        ({invalidRows.length} lỗi)
                      </span>
                    )}
                  </p>
                </div>
                <div className="p-4 bg-gray-50 dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700">
                  <p className="text-xs text-gray-500 dark:text-gray-400">Tổng trọng lượng:</p>
                  <p className="text-xl font-bold text-blue-600 dark:text-blue-400 mt-1">{totalWeight.toFixed(2)} kg</p>
                </div>
                <div className="p-4 bg-gray-50 dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700">
                  <p className="text-xs text-gray-500 dark:text-gray-400">Tổng tiền thu hộ COD:</p>
                  <p className="text-xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">{formatCurrency(totalCOD)}</p>
                </div>
              </div>

              {/* Data Table */}
              <div className="border border-gray-200 dark:border-gray-800 rounded-xl overflow-hidden max-h-[360px] overflow-y-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 sticky top-0 uppercase tracking-wider font-semibold">
                    <tr>
                      <th className="p-3">Dòng</th>
                      <th className="p-3">Người nhận & SĐT</th>
                      <th className="p-3">Địa chỉ giao hàng</th>
                      <th className="p-3">Bảo quản & Kiện</th>
                      <th className="p-3">Cân nặng</th>
                      <th className="p-3">Dịch vụ</th>
                      <th className="p-3">COD</th>
                      <th className="p-3 text-right">Xóa</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 dark:divide-gray-800 text-gray-800 dark:text-gray-200">
                    {parsedRows.map((row, idx) => (
                      <tr
                        key={idx}
                        className={
                          row.rowError
                            ? 'bg-red-50/90 hover:bg-red-100/80'
                            : 'hover:bg-gray-50/50 dark:hover:bg-gray-800/50'
                        }
                      >
                        <td className="p-3 font-mono font-bold text-gray-500">#{row.excelRowNumber}</td>
                        <td className="p-3">
                          <p className="font-bold text-gray-900 dark:text-white">{row.receiverName}</p>
                          <p className="text-gray-500">{row.receiverPhone}</p>
                        </td>
                        <td
                          className="p-3 max-w-[200px] truncate"
                          title={`${row.deliveryAddressText}, ${row.receiverWard}, ${row.receiverProvince}`}
                        >
                          {row.deliveryAddressText}, {row.receiverWard}, {row.receiverProvince}
                        </td>
                        <td className="p-3 space-y-1">
                          <p className="font-semibold">{row.description}</p>
                          {row.rowError ? (
                            <span className="text-[10px] font-bold text-red-700 block">{row.rowError}</span>
                          ) : (
                            <div className="flex flex-wrap items-center gap-1">
                              <span
                                className={`text-[10px] px-1.5 py-0.5 rounded border font-extrabold ${
                                  STORAGE_TYPE_BADGE_CLS[row.storageType]
                                }`}
                              >
                                {STORAGE_TYPE_LABELS_VI[row.storageType]}
                              </span>
                              {row.storageTypeInferred && (
                                <span
                                  className="text-[10px] bg-amber-50 text-amber-800 border border-amber-300 px-1.5 py-0.5 rounded font-bold"
                                  title="Tự suy luận từ dịch vụ/nhiệt độ/hàng dễ vỡ (file cũ hoặc ô trống)"
                                >
                                  Tự suy luận
                                </span>
                              )}
                              {row.keepUpright && (
                                <span className="text-[10px] bg-sky-50 text-sky-700 border border-sky-200 px-1.5 py-0.5 rounded font-bold">
                                  Thẳng đứng
                                </span>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="p-3 font-semibold font-mono">{row.weight} kg</td>
                        <td className="p-3 font-bold text-blue-600">{row.serviceCode}</td>
                        <td className="p-3 font-bold text-emerald-600">{formatCurrency(row.codAmount)}</td>
                        <td className="p-3 text-right">
                          <button
                            type="button"
                            onClick={() => handleDeleteRow(idx)}
                            className="p-1.5 text-red-500 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
                            title="Xóa dòng này"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex justify-between items-center pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setParsedRows([]);
                    setErrorMessage(null);
                  }}
                  className="text-xs text-gray-500 hover:text-red-600 underline font-medium cursor-pointer"
                >
                  Hủy & Chọn lại File Excel khác
                </button>
              </div>
            </div>
          )}

          {/* Error Alert */}
          {errorMessage && (
            <div className="p-4 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/50 rounded-xl flex items-center space-x-3 text-red-700 dark:text-red-300 text-xs">
              <AlertCircle className="w-5 h-5 shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* Submitting Progress Bar */}
          {submitting && (
            <div className="p-4 bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900/50 rounded-xl space-y-2">
              <div className="flex justify-between text-xs font-bold text-blue-700 dark:text-blue-300">
                <span>Đang xử lý tạo đơn hàng...</span>
                <span>
                  {progress.current} / {progress.total} đơn
                </span>
              </div>
              <div className="w-full bg-blue-200 dark:bg-blue-900 rounded-full h-2.5 overflow-hidden">
                <div
                  className="bg-blue-600 h-2.5 rounded-full transition-all duration-300"
                  style={{ width: `${(progress.current / progress.total) * 100}%` }}
                ></div>
              </div>
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="px-6 py-4 border-t border-gray-100 dark:border-gray-800 bg-gray-50/50 dark:bg-gray-800/50 flex justify-end space-x-3">
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2.5 text-xs font-bold text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700 rounded-xl transition-colors cursor-pointer"
          >
            HỦY BỎ
          </button>

          {parsedRows.length > 0 && (
            <button
              type="button"
              onClick={handleBulkSubmit}
              disabled={submitting || invalidRows.length > 0}
              className="px-6 py-2.5 text-xs font-bold text-white bg-red-600 hover:bg-red-700 disabled:opacity-50 rounded-xl shadow-lg shadow-red-600/30 transition-all flex items-center space-x-2 cursor-pointer"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>ĐANG TẠO {parsedRows.length} ĐƠN...</span>
                </>
              ) : invalidRows.length > 0 ? (
                <span>SỬA / XÓA {invalidRows.length} DÒNG LỖI TRƯỚC KHI TẠO</span>
              ) : (
                <>
                  <span>XÁC NHẬN TẠO {parsedRows.length} ĐƠN HÀNG</span>
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Success Dialog Popup */}
      {showSuccessModal && (
        <div className="fixed inset-0 z-60 flex items-center justify-center bg-black/70 p-4">
          <div className="bg-white dark:bg-gray-900 rounded-2xl p-6 max-w-md w-full text-center space-y-4 border border-gray-100 dark:border-gray-800 shadow-2xl animate-scale-up">
            <div className="w-16 h-16 bg-emerald-100 text-emerald-600 rounded-full flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-10 h-10" />
            </div>
            <h3 className="text-lg font-black text-gray-900 dark:text-white">TẠO LOẠT ĐƠN HÀNG THÀNH CÔNG!</h3>
            <p className="text-xs text-gray-500">
              Đã khởi tạo thành công <strong className="text-emerald-600 font-bold">{createdOrderCodes.length} đơn hàng</strong> vào CSDL hệ thống Smart Logistics Platform.
            </p>
            <div className="p-3 bg-gray-50 dark:bg-gray-800 rounded-xl text-left max-h-36 overflow-y-auto font-mono text-xs space-y-1 text-gray-700 dark:text-gray-300">
              {createdOrderCodes.map((code, idx) => (
                <div key={idx} className="flex justify-between">
                  <span>Mã đơn #{idx + 1}:</span>
                  <span className="font-bold text-red-600">{code}</span>
                </div>
              ))}
            </div>
            <button
              type="button"
              onClick={() => {
                setShowSuccessModal(false);
                onSuccess();
                onClose();
              }}
              className="w-full py-3 bg-gray-900 text-white font-bold text-xs rounded-xl hover:bg-black transition-colors cursor-pointer"
            >
              HOÀN TẤT
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
