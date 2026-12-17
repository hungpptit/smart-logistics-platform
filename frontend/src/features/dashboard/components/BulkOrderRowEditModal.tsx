import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Pencil,
  ShieldAlert,
  X,
} from 'lucide-react';
import { formatCurrency } from '../../../lib/utils';
import type { BulkStorageType, ParsedOrderRow } from './bulkOrderParser';
import type { DbProvinceItem, DbWardItem } from './bulkOrderExcelTemplate';

interface BulkOrderRowEditModalProps {
  row: ParsedOrderRow | null;
  provinces: DbProvinceItem[];
  wardsByProvince: Record<string, DbWardItem[]>;
  onClose: () => void;
  onSave: (updatedRow: ParsedOrderRow) => void;
}

function normalizePhoneInput(raw: string): string {
  return raw.replace(/[^\d+]/g, '').slice(0, 15);
}

function isValidVietnamPhone(phone: string): boolean {
  const digits = phone.replace(/\D/g, '');
  return /^0\d{8,10}$/.test(digits) || /^84\d{8,10}$/.test(digits);
}

function normalizeProvinceName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .replace(/^(thanh pho|tp\.?|tinh)\s+/i, '')
    .trim()
    .toLowerCase();
}

export const BulkOrderRowEditModal: React.FC<BulkOrderRowEditModalProps> = ({
  row,
  provinces,
  wardsByProvince,
  onClose,
  onSave,
}) => {
  const [receiverName, setReceiverName] = useState('');
  const [receiverPhone, setReceiverPhone] = useState('');
  const [deliveryAddressText, setDeliveryAddressText] = useState('');
  const [selectedProvinceCode, setSelectedProvinceCode] = useState('');
  const [selectedWardCode, setSelectedWardCode] = useState('');

  const [description, setDescription] = useState('');
  const [weightStr, setWeightStr] = useState('1');
  const [lengthStr, setLengthStr] = useState('10');
  const [widthStr, setWidthStr] = useState('10');
  const [heightStr, setHeightStr] = useState('10');
  const [declaredValueStr, setDeclaredValueStr] = useState('0');

  const [serviceCode, setServiceCode] = useState<'STANDARD' | 'SAVING' | 'COLD_CHAIN'>('STANDARD');
  const [storageType, setStorageType] = useState<BulkStorageType>('NORMAL');
  const [keepUpright, setKeepUpright] = useState<boolean>(false);
  const [temperatureRequirement, setTemperatureRequirement] = useState('');

  const [pickupType, setPickupType] = useState<'PICKUP' | 'DROP_OFF'>('PICKUP');
  const [feePayer, setFeePayer] = useState<'SENDER' | 'RECEIVER'>('SENDER');
  const [paymentMethod, setPaymentMethod] = useState<'CASH' | 'COD' | 'BANK_TRANSFER' | 'E_WALLET'>('CASH');
  const [codAmountStr, setCodAmountStr] = useState('0');

  const [formError, setFormError] = useState<string | null>(null);
  const [confirmingSave, setConfirmingSave] = useState(false);

  useEffect(() => {
    if (!row) return;
    setReceiverName(row.receiverName || '');
    setReceiverPhone(row.receiverPhone || '');
    setDeliveryAddressText(row.deliveryAddressText || '');
    setDescription(row.description || '');
    setWeightStr(String(row.weight ?? 1));
    setLengthStr(String(row.length ?? 10));
    setWidthStr(String(row.width ?? 10));
    setHeightStr(String(row.height ?? 10));
    setDeclaredValueStr(String(row.declaredValue ?? 0));
    setServiceCode(row.serviceCode === 'EXPRESS' ? 'STANDARD' : row.serviceCode);
    setStorageType(row.storageType || 'NORMAL');
    setKeepUpright(Boolean(row.keepUpright));
    setTemperatureRequirement(row.temperatureRequirement || '');
    setPickupType(row.pickupType || 'PICKUP');
    setFeePayer(row.feePayer || 'SENDER');
    setPaymentMethod(row.paymentMethod || 'CASH');
    setCodAmountStr(String(row.codAmount ?? 0));
    setFormError(null);
    setConfirmingSave(false);

    // Match initial province & ward codes from DB
    const targetProvNorm = normalizeProvinceName(row.receiverProvince || '');
    const matchedProv =
      provinces.find((p) => {
        const n1 = normalizeProvinceName(p.name);
        const n2 = normalizeProvinceName(p.fullName || p.name);
        return n1 === targetProvNorm || n2 === targetProvNorm;
      }) ||
      (row.receiverWardCode
        ? provinces.find((p) =>
            (wardsByProvince[p.code] || []).some((w) => w.code === row.receiverWardCode)
          )
        : undefined);

    if (matchedProv) {
      setSelectedProvinceCode(matchedProv.code);
      const provWards = wardsByProvince[matchedProv.code] || [];
      const matchedWard =
        (row.receiverWardCode
          ? provWards.find((w) => w.code === row.receiverWardCode)
          : undefined) ||
        provWards.find((w) => {
          const wn = normalizeProvinceName(row.receiverWard || '').replace(/^(phuong|xa|thi tran)\s+/i, '');
          const w1 = normalizeProvinceName(w.name).replace(/^(phuong|xa|thi tran)\s+/i, '');
          const w2 = normalizeProvinceName(w.fullName || w.name).replace(/^(phuong|xa|thi tran)\s+/i, '');
          return wn === w1 || wn === w2;
        });
      setSelectedWardCode(matchedWard?.code || '');
    } else {
      setSelectedProvinceCode('');
      setSelectedWardCode('');
    }
  }, [row, provinces, wardsByProvince]);

  const availableWards = useMemo(() => {
    if (!selectedProvinceCode) return [];
    return wardsByProvince[selectedProvinceCode] || [];
  }, [selectedProvinceCode, wardsByProvince]);

  if (!row) return null;

  const selectedProvinceObj = provinces.find((p) => p.code === selectedProvinceCode) || null;
  const selectedWardObj = availableWards.find((w) => w.code === selectedWardCode) || null;
  const codPreviewNumber = Math.max(0, Math.round(Number(codAmountStr.replace(/[^\d]/g, '')) || 0));

  const validateAndBuildUpdatedRow = (): ParsedOrderRow | null => {
    const cleanName = receiverName.trim();
    const cleanPhone = normalizePhoneInput(receiverPhone);
    const cleanAddr = deliveryAddressText.trim();
    const cleanDesc = description.trim() || 'Hàng hóa tổng hợp';

    if (!cleanName) {
      setFormError('Vui lòng nhập Tên người nhận.');
      return null;
    }
    if (!isValidVietnamPhone(cleanPhone)) {
      setFormError('Số điện thoại người nhận không đúng định dạng (VD: 0912345678, 9–11 số).');
      return null;
    }
    if (!cleanAddr) {
      setFormError('Vui lòng nhập Địa chỉ giao hàng (số nhà / tên đường).');
      return null;
    }
    if (provinces.length > 0 && !selectedProvinceObj) {
      setFormError('Vui lòng chọn Tỉnh/TP nhận từ danh sách dropdown.');
      return null;
    }
    if (availableWards.length > 0 && !selectedWardObj) {
      setFormError('Vui lòng chọn Phường/Xã nhận từ danh sách dropdown.');
      return null;
    }

    const weight = Number(weightStr);
    const length = Number(lengthStr);
    const width = Number(widthStr);
    const height = Number(heightStr);
    const declaredValue = Math.max(0, Number(declaredValueStr) || 0);

    if (!Number.isFinite(weight) || weight <= 0) {
      setFormError('Cân nặng phải là số lớn hơn 0 kg.');
      return null;
    }
    if (
      !Number.isFinite(length) ||
      length <= 0 ||
      !Number.isFinite(width) ||
      width <= 0 ||
      !Number.isFinite(height) ||
      height <= 0
    ) {
      setFormError('Kích thước Dài, Rộng, Cao phải lớn hơn 0 cm.');
      return null;
    }

    if (serviceCode === 'COLD_CHAIN' && storageType !== 'FROZEN') {
      setFormError('Gói Vận chuyển Đông lạnh bắt buộc chọn Loại bảo quản là Đông lạnh (DL).');
      return null;
    }

    setFormError(null);
    return {
      ...row,
      receiverName: cleanName,
      receiverPhone: cleanPhone,
      deliveryAddressText: cleanAddr,
      receiverProvince: selectedProvinceObj
        ? selectedProvinceObj.fullName || selectedProvinceObj.name
        : row.receiverProvince,
      receiverWard: selectedWardObj
        ? selectedWardObj.fullName || selectedWardObj.name
        : row.receiverWard,
      receiverWardCode: selectedWardObj?.code || row.receiverWardCode,
      description: cleanDesc,
      weight: Math.round(weight * 100) / 100,
      length: Math.round(length * 10) / 10,
      width: Math.round(width * 10) / 10,
      height: Math.round(height * 10) / 10,
      declaredValue: Math.round(declaredValue),
      serviceCode,
      storageType,
      storageTypeInferred: false,
      isFragile: storageType === 'FRAGILE',
      keepUpright,
      temperatureRequirement:
        storageType === 'FROZEN' ? temperatureRequirement.trim() || '-18°C' : undefined,
      pickupType,
      scheduledPickupAt:
        pickupType === 'DROP_OFF' ? null : row.scheduledPickupAt || new Date().toISOString(),
      feePayer,
      paymentMethod,
      codAmount: codPreviewNumber,
      rowError: undefined,
    };
  };

  const handleRequestSave = (e: React.FormEvent) => {
    e.preventDefault();
    const built = validateAndBuildUpdatedRow();
    if (!built) return;
    setConfirmingSave(true);
  };

  const handleConfirmSave = () => {
    const built = validateAndBuildUpdatedRow();
    if (!built) {
      setConfirmingSave(false);
      return;
    }
    onSave(built);
  };

  return (
    <div className="fixed inset-0 z-[75] flex items-center justify-center bg-black/65 backdrop-blur-xs p-4 overflow-y-auto">
      <div className="bg-white dark:bg-gray-900 rounded-2xl max-w-2xl w-full border border-slate-200 dark:border-gray-700 shadow-2xl overflow-hidden my-4">
        <div className="px-5 py-4 bg-slate-50 dark:bg-gray-800 border-b border-slate-200 dark:border-gray-700 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-blue-100 text-blue-700">
              <Pencil className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                Chỉnh sửa nhanh đơn hàng — Dòng #{row.excelRowNumber}
              </h3>
              <p className="text-[11px] text-slate-500">
                Các trường danh mục chọn qua dropdown chuẩn; sau khi lưu sẽ tự kiểm tra &amp; tính lại cước.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleRequestSave} className="p-5 space-y-4 text-xs max-h-[76vh] overflow-y-auto">
          {row.rowError && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <div>
                <span className="font-bold block">Lỗi hiện tại từ Excel:</span>
                <span>{row.rowError}</span>
              </div>
            </div>
          )}

          {formError && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-300 text-red-800 flex items-start gap-2 font-semibold">
              <ShieldAlert className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <span>{formError}</span>
            </div>
          )}

          {/* Nhóm 1: Thông tin người nhận & Địa chỉ giao */}
          <div className="space-y-3 p-3.5 rounded-xl bg-slate-50/80 border border-slate-200">
            <h4 className="text-[11px] font-black uppercase tracking-wider text-slate-700">
              1. Người nhận &amp; Địa chỉ giao hàng
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Tên người nhận <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  value={receiverName}
                  onChange={(e) => setReceiverName(e.target.value)}
                  placeholder="VD: Nguyễn Văn An"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white focus:border-blue-500 outline-none font-medium"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  SĐT người nhận (9–11 số) <span className="text-red-500">*</span>
                </label>
                <input
                  type="tel"
                  inputMode="numeric"
                  value={receiverPhone}
                  onChange={(e) => setReceiverPhone(normalizePhoneInput(e.target.value))}
                  placeholder="VD: 0912345678"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white focus:border-blue-500 outline-none font-mono font-semibold"
                />
              </div>
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">
                Số nhà, tên đường giao hàng <span className="text-red-500">*</span>
              </label>
              <input
                type="text"
                value={deliveryAddressText}
                onChange={(e) => setDeliveryAddressText(e.target.value)}
                placeholder="VD: 97 Đường Man Thiện"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white focus:border-blue-500 outline-none"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Tỉnh / Thành phố nhận (Dropdown) <span className="text-red-500">*</span>
                </label>
                <select
                  value={selectedProvinceCode}
                  onChange={(e) => {
                    const nextProvCode = e.target.value;
                    setSelectedProvinceCode(nextProvCode);
                    const nextWards = wardsByProvince[nextProvCode] || [];
                    setSelectedWardCode(nextWards[0]?.code || '');
                  }}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white focus:border-blue-500 outline-none font-medium cursor-pointer"
                >
                  <option value="">-- Chọn Tỉnh / Thành phố --</option>
                  {provinces.map((p) => (
                    <option key={p.code} value={p.code}>
                      {p.fullName || p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Phường / Xã nhận (Dropdown) <span className="text-red-500">*</span>
                </label>
                <select
                  value={selectedWardCode}
                  onChange={(e) => setSelectedWardCode(e.target.value)}
                  disabled={!selectedProvinceCode}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white focus:border-blue-500 outline-none font-medium disabled:bg-slate-100 cursor-pointer"
                >
                  <option value="">-- Chọn Phường / Xã --</option>
                  {availableWards.map((w) => (
                    <option key={w.code} value={w.code}>
                      {w.fullName || w.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* Nhóm 2: Hàng hóa, Bảo quản & Kích thước */}
          <div className="space-y-3 p-3.5 rounded-xl bg-slate-50/80 border border-slate-200">
            <h4 className="text-[11px] font-black uppercase tracking-wider text-slate-700">
              2. Hàng hóa, Bảo quản &amp; Trọng lượng
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-bold text-slate-700 mb-1">Mô tả hàng hóa</label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="VD: Quần áo đóng gói"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white focus:border-blue-500 outline-none"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Loại bảo quản (Dropdown)
                </label>
                <select
                  value={storageType}
                  onChange={(e) => {
                    const nextStorage = e.target.value as BulkStorageType;
                    setStorageType(nextStorage);
                    if (nextStorage === 'FROZEN') {
                      setServiceCode('COLD_CHAIN');
                    } else if (serviceCode === 'COLD_CHAIN') {
                      setServiceCode('STANDARD');
                    }
                  }}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white focus:border-blue-500 outline-none font-semibold cursor-pointer"
                >
                  <option value="NORMAL">Thường (TH)</option>
                  <option value="FRAGILE">Dễ vỡ (DV)</option>
                  <option value="FROZEN">Đông lạnh (DL)</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <label className="block font-bold text-slate-700 mb-1">Cân nặng (kg)</label>
                <input
                  type="number"
                  step="0.1"
                  min="0.1"
                  value={weightStr}
                  onChange={(e) => setWeightStr(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white focus:border-blue-500 outline-none font-mono font-semibold"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Dài (cm)</label>
                <input
                  type="number"
                  step="1"
                  min="1"
                  value={lengthStr}
                  onChange={(e) => setLengthStr(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white focus:border-blue-500 outline-none font-mono"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Rộng (cm)</label>
                <input
                  type="number"
                  step="1"
                  min="1"
                  value={widthStr}
                  onChange={(e) => setWidthStr(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white focus:border-blue-500 outline-none font-mono"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Cao (cm)</label>
                <input
                  type="number"
                  step="1"
                  min="1"
                  value={heightStr}
                  onChange={(e) => setHeightStr(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white focus:border-blue-500 outline-none font-mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-bold text-slate-700 mb-1">Giữ thẳng đứng (Dropdown)</label>
                <select
                  value={keepUpright ? 'YES' : 'NO'}
                  onChange={(e) => setKeepUpright(e.target.value === 'YES')}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white focus:border-blue-500 outline-none cursor-pointer"
                >
                  <option value="NO">Không yêu cầu</option>
                  <option value="YES">Có — Bắt buộc đặt thẳng đứng</option>
                </select>
              </div>
              {storageType === 'FROZEN' && (
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Yêu cầu nhiệt độ</label>
                  <input
                    type="text"
                    value={temperatureRequirement}
                    onChange={(e) => setTemperatureRequirement(e.target.value)}
                    placeholder="VD: -18°C"
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white focus:border-blue-500 outline-none font-mono"
                  />
                </div>
              )}
            </div>
          </div>

          {/* Nhóm 3: Dịch vụ & Thanh toán COD */}
          <div className="space-y-3 p-3.5 rounded-xl bg-slate-50/80 border border-slate-200">
            <h4 className="text-[11px] font-black uppercase tracking-wider text-slate-700">
              3. Dịch vụ &amp; Thanh toán / COD
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-bold text-slate-700 mb-1">Gói dịch vụ (Dropdown)</label>
                <select
                  value={serviceCode}
                  onChange={(e) => {
                    const nextSvc = e.target.value as 'STANDARD' | 'SAVING' | 'COLD_CHAIN';
                    setServiceCode(nextSvc);
                    if (nextSvc === 'COLD_CHAIN') {
                      setStorageType('FROZEN');
                    } else if (storageType === 'FROZEN') {
                      setStorageType('NORMAL');
                    }
                  }}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white focus:border-blue-500 outline-none font-semibold text-blue-700 cursor-pointer"
                >
                  <option value="STANDARD">Giao hàng Tiêu chuẩn</option>
                  <option value="SAVING">Giao hàng Tiết kiệm</option>
                  <option value="COLD_CHAIN">Vận chuyển Đông lạnh</option>
                </select>
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Hình thức lấy hàng (Dropdown)</label>
                <select
                  value={pickupType}
                  onChange={(e) => setPickupType(e.target.value as 'PICKUP' | 'DROP_OFF')}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white focus:border-blue-500 outline-none cursor-pointer"
                >
                  <option value="PICKUP">Shipper đến lấy tận nơi</option>
                  <option value="DROP_OFF">Khách tự mang ra bưu cục</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block font-bold text-slate-700 mb-1">Người trả cước (Dropdown)</label>
                <select
                  value={feePayer}
                  onChange={(e) => setFeePayer(e.target.value as 'SENDER' | 'RECEIVER')}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white focus:border-blue-500 outline-none cursor-pointer"
                >
                  <option value="SENDER">Người gửi trả</option>
                  <option value="RECEIVER">Người nhận trả</option>
                </select>
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Thanh toán (Dropdown)</label>
                <select
                  value={paymentMethod}
                  onChange={(e) =>
                    setPaymentMethod(
                      e.target.value as 'CASH' | 'COD' | 'BANK_TRANSFER' | 'E_WALLET'
                    )
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white focus:border-blue-500 outline-none cursor-pointer"
                >
                  <option value="CASH">Tiền mặt (CASH)</option>
                  <option value="COD">Thu hộ (COD)</option>
                  <option value="BANK_TRANSFER">Chuyển khoản</option>
                  <option value="E_WALLET">Ví điện tử (ZaloPay)</option>
                </select>
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Tiền thu hộ COD (đ)
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  value={codAmountStr}
                  onChange={(e) => setCodAmountStr(e.target.value.replace(/[^\d]/g, ''))}
                  placeholder="0"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white focus:border-blue-500 outline-none font-mono font-bold text-emerald-700"
                />
                <span className="text-[10px] text-emerald-700 font-semibold mt-0.5 block">
                  Định dạng: {formatCurrency(codPreviewNumber)}
                </span>
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-2.5 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-bold cursor-pointer"
            >
              Hủy
            </button>
            <button
              type="submit"
              className="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-black shadow flex items-center gap-1.5 cursor-pointer"
            >
              <CheckCircle2 className="w-4 h-4" />
              Lưu chỉnh sửa
            </button>
          </div>
        </form>
      </div>

      {/* Confirmation Popup before applying edited row */}
      {confirmingSave && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/55 p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full border border-slate-200 shadow-2xl overflow-hidden">
            <div className="px-5 py-3.5 bg-blue-50 border-b border-blue-200 flex items-center gap-2 text-blue-900">
              <CheckCircle2 className="w-5 h-5 text-blue-600 shrink-0" />
              <h4 className="font-extrabold text-sm">Xác nhận cập nhật dòng #{row.excelRowNumber}?</h4>
            </div>
            <div className="p-5 space-y-4 text-xs text-slate-700">
              <p className="leading-relaxed">
                Thông tin người nhận <span className="font-bold text-slate-900">{receiverName.trim()}</span> và gói dịch vụ sẽ được cập nhật lên bảng và hệ thống sẽ tự động tính lại cước tạm tính.
              </p>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setConfirmingSave(false)}
                  className="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 font-bold text-slate-700 cursor-pointer"
                >
                  Xem lại
                </button>
                <button
                  type="button"
                  onClick={handleConfirmSave}
                  className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-black shadow cursor-pointer"
                >
                  Xác nhận lưu
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default BulkOrderRowEditModal;
