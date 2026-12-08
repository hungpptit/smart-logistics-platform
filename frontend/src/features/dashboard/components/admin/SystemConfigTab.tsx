import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Settings2,
  Cpu,
  ShieldAlert,
  Save,
  CheckCircle2,
  Loader2,
  AlertCircle,
  RotateCcw,
  RefreshCw,
  Lock,
  Box,
  Truck,
  Info,
} from 'lucide-react';
import { useAuth } from '../../../../context/AuthContext';
import {
  settingService,
  type SettingCategory,
  type SystemSettingItem,
} from '../../../../services/setting.service';

const CATEGORY_ORDER: SettingCategory[] = ['GPS', 'ROUTING', 'AI', 'BUSINESS', 'SYSTEM', 'MOBILE'];

const CATEGORY_LABELS: Record<SettingCategory, string> = {
  GPS: 'GPS & Định vị',
  ROUTING: 'Điều phối & Lộ trình',
  AI: 'Thuật toán Tối ưu (AI / GA / K-Means)',
  BUSINESS: 'Nghiệp vụ Vận hành khác',
  SYSTEM: 'Hệ thống Chung',
  MOBILE: 'Ứng dụng Di động',
};

const CRATE_SETTING_KEY_ORDER = [
  'CRATE_INNER_LENGTH_CM',
  'CRATE_INNER_WIDTH_CM',
  'CRATE_INNER_HEIGHT_CM',
  'CRATE_OUTER_LENGTH_CM',
  'CRATE_OUTER_WIDTH_CM',
  'CRATE_OUTER_HEIGHT_CM',
  'CRATE_MAX_WEIGHT_KG',
  'CRATE_TARE_WEIGHT_KG',
  'CRATE_FILL_RATIO_FROZEN',
  'CRATE_FILL_RATIO_FRAGILE',
  'CRATE_FILL_RATIO_NORMAL',
  'CRATE_AUTO_SEAL_RATIO',
  'FROZEN_CRATE_MAX_OPEN_MINUTES',
] as const;

const TRUCK_SETTING_KEY_ORDER = [
  'TRUCK_MIN_LOAD_RATIO',
  'TRUCK_BULKY_VOLUME_RATIO',
  'TRUCK_UNDERLOAD_ALLOW_LEGACY_CLIENT',
] as const;

const CRATE_KEY_SET = new Set<string>(CRATE_SETTING_KEY_ORDER);
const TRUCK_KEY_SET = new Set<string>(TRUCK_SETTING_KEY_ORDER);

const RATIO_01_10_KEYS = new Set([
  'CRATE_FILL_RATIO_FROZEN',
  'CRATE_FILL_RATIO_FRAGILE',
  'CRATE_FILL_RATIO_NORMAL',
  'TRUCK_MIN_LOAD_RATIO',
  'TRUCK_BULKY_VOLUME_RATIO',
]);
const RATIO_05_10_KEYS = new Set(['CRATE_AUTO_SEAL_RATIO']);
const POSITIVE_KEYS = new Set([
  'CRATE_INNER_LENGTH_CM',
  'CRATE_INNER_WIDTH_CM',
  'CRATE_INNER_HEIGHT_CM',
  'CRATE_OUTER_LENGTH_CM',
  'CRATE_OUTER_WIDTH_CM',
  'CRATE_OUTER_HEIGHT_CM',
  'CRATE_MAX_WEIGHT_KG',
  'CRATE_TARE_WEIGHT_KG',
  'FROZEN_CRATE_MAX_OPEN_MINUTES',
]);

const OUTER_INNER_PAIRS = [
  { outerKey: 'CRATE_OUTER_LENGTH_CM', innerKey: 'CRATE_INNER_LENGTH_CM', label: 'Chiều dài' },
  { outerKey: 'CRATE_OUTER_WIDTH_CM', innerKey: 'CRATE_INNER_WIDTH_CM', label: 'Chiều rộng' },
  { outerKey: 'CRATE_OUTER_HEIGHT_CM', innerKey: 'CRATE_INNER_HEIGHT_CM', label: 'Chiều cao' },
] as const;

export const SystemConfigTab: React.FC = () => {
  const { user } = useAuth();
  const [items, setItems] = useState<SystemSettingItem[]>([]);
  const [draftValues, setDraftValues] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [savedSuccess, setSavedSuccess] = useState<boolean>(false);

  const syncFromItems = (fetched: SystemSettingItem[]) => {
    setItems(fetched);
    const nextDraft: Record<string, string> = {};
    for (const item of fetched) {
      nextDraft[item.settingKey] = item.settingValue;
    }
    setDraftValues(nextDraft);
  };

  const fetchSettings = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const data = await settingService.getSettings();
      syncFromItems(data);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Không thể tải danh sách tham số cấu hình từ máy chủ.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchSettings();
  }, [fetchSettings]);

  // Client-side validation mirroring backend SettingService rules
  const fieldErrors = useMemo(() => {
    const errs: Record<string, string> = {};

    for (const item of items) {
      if (!item.isEditable) continue;
      const raw = String(draftValues[item.settingKey] ?? item.settingValue).trim();

      if (item.valueType === 'INTEGER') {
        if (!/^-?\d+$/.test(raw)) {
          errs[item.settingKey] = 'Phải là số nguyên hợp lệ.';
          continue;
        }
        const num = Number(raw);
        if (POSITIVE_KEYS.has(item.settingKey) && num <= 0) {
          errs[item.settingKey] = 'Giá trị phải lớn hơn 0.';
        }
      } else if (item.valueType === 'DECIMAL') {
        if (!/^-?\d+(\.\d+)?$/.test(raw)) {
          errs[item.settingKey] = 'Phải là số thực hợp lệ.';
          continue;
        }
        const num = Number(raw);
        if (POSITIVE_KEYS.has(item.settingKey) && num <= 0) {
          errs[item.settingKey] = 'Giá trị phải lớn hơn 0.';
        } else if (RATIO_01_10_KEYS.has(item.settingKey) && (num < 0.1 || num > 1.0)) {
          errs[item.settingKey] = 'Tỷ lệ phải nằm trong khoảng 0.1 – 1.0.';
        } else if (RATIO_05_10_KEYS.has(item.settingKey) && (num < 0.5 || num > 1.0)) {
          errs[item.settingKey] = 'Ngưỡng tự đóng phải nằm trong khoảng 0.5 – 1.0.';
        }
      } else if (item.valueType === 'BOOLEAN') {
        const lower = raw.toLowerCase();
        if (lower !== 'true' && lower !== 'false') {
          errs[item.settingKey] = 'Phải là true hoặc false.';
        }
      }
    }

    // Cross-field check: outer >= inner for L, W, H
    for (const pair of OUTER_INNER_PAIRS) {
      const outerRaw = draftValues[pair.outerKey];
      const innerRaw = draftValues[pair.innerKey];
      if (outerRaw !== undefined && innerRaw !== undefined) {
        const outerVal = Number(outerRaw);
        const innerVal = Number(innerRaw);
        if (Number.isFinite(outerVal) && Number.isFinite(innerVal) && outerVal < innerVal) {
          errs[pair.outerKey] = `${pair.label} ngoài (${outerVal} cm) phải ≥ ${pair.label.toLowerCase()} lòng (${innerVal} cm).`;
        }
      }
    }

    return errs;
  }, [items, draftValues]);

  const hasValidationErrors = Object.keys(fieldErrors).length > 0;

  const changedEntries = useMemo(() => {
    return items
      .filter((item) => item.isEditable && draftValues[item.settingKey] !== undefined)
      .filter((item) => String(draftValues[item.settingKey]).trim() !== item.settingValue)
      .map((item) => ({
        settingKey: item.settingKey,
        settingValue: String(draftValues[item.settingKey]).trim(),
      }));
  }, [items, draftValues]);

  const hasChanges = changedEntries.length > 0;

  const handleValueChange = (key: string, newValue: string) => {
    setSavedSuccess(false);
    setErrorMsg(null);
    setDraftValues((prev) => ({ ...prev, [key]: newValue }));
  };

  const handleReset = () => {
    setErrorMsg(null);
    setSavedSuccess(false);
    const resetDraft: Record<string, string> = {};
    for (const item of items) {
      resetDraft[item.settingKey] = item.settingValue;
    }
    setDraftValues(resetDraft);
  };

  const handleSave = async () => {
    if (!hasChanges) return;
    if (hasValidationErrors) {
      setErrorMsg('Vui lòng sửa các tham số không hợp lệ được đánh dấu màu đỏ trước khi lưu.');
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    setSavedSuccess(false);
    try {
      const updated = await settingService.updateSettings(changedEntries);
      syncFromItems(updated);
      setSavedSuccess(true);
      setTimeout(() => setSavedSuccess(false), 3500);
    } catch (err: any) {
      const detail =
        Array.isArray(err?.errors) && err.errors.length > 0
          ? err.errors.map((e: any) => (e.constraints || []).join(', ')).join('; ')
          : null;
      setErrorMsg(detail || err?.message || 'Cập nhật tham số cấu hình thất bại.');
    } finally {
      setSaving(false);
    }
  };

  const renderControl = (item: SystemSettingItem) => {
    const currentValue = draftValues[item.settingKey] ?? item.settingValue;
    const isModified = item.isEditable && String(currentValue).trim() !== item.settingValue;
    const hasErr = Boolean(fieldErrors[item.settingKey]);

    if (!item.isEditable) {
      return (
        <div className="flex items-center gap-1.5">
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-gray-100 text-gray-500 text-[10px] font-bold uppercase">
            <Lock size={10} />
            Chỉ đọc
          </span>
          <input
            type="text"
            value={currentValue}
            disabled
            className="w-36 px-2.5 py-1 text-xs bg-gray-100 border border-gray-200 rounded text-right font-mono font-bold text-gray-500 cursor-not-allowed"
          />
        </div>
      );
    }

    if (item.valueType === 'BOOLEAN') {
      const isTrue = String(currentValue).toLowerCase() === 'true';
      return (
        <button
          type="button"
          onClick={() => handleValueChange(item.settingKey, isTrue ? 'false' : 'true')}
          className={`inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-bold border transition-colors cursor-pointer ${
            isTrue
              ? 'bg-emerald-50 border-emerald-300 text-emerald-700'
              : 'bg-gray-100 border-gray-300 text-gray-600'
          } ${isModified ? 'ring-2 ring-[#bc0100]/30' : ''}`}
        >
          <span className={`w-2 h-2 rounded-full ${isTrue ? 'bg-emerald-500' : 'bg-gray-400'}`} />
          {isTrue ? 'Bật (true)' : 'Tắt (false)'}
        </button>
      );
    }

    if (item.valueType === 'INTEGER' || item.valueType === 'DECIMAL') {
      return (
        <input
          type="number"
          step={item.valueType === 'INTEGER' ? '1' : '0.01'}
          value={currentValue}
          onChange={(e) => handleValueChange(item.settingKey, e.target.value)}
          className={`w-28 px-2.5 py-1 text-xs border rounded text-right font-bold focus:outline-none ${
            hasErr
              ? 'border-red-500 bg-red-50 text-red-800 focus:border-red-600'
              : isModified
                ? 'border-[#bc0100] bg-red-50/40 text-gray-800 focus:border-[#bc0100]'
                : 'border-gray-300 bg-white text-gray-800 focus:border-[#bc0100]'
          }`}
        />
      );
    }

    return (
      <input
        type="text"
        value={currentValue}
        onChange={(e) => handleValueChange(item.settingKey, e.target.value)}
        className={`w-36 px-2.5 py-1 text-xs border rounded text-right font-bold text-gray-800 focus:outline-none focus:border-[#bc0100] ${
          isModified ? 'border-[#bc0100] bg-red-50/40' : 'border-gray-300 bg-white'
        }`}
      />
    );
  };

  const renderSettingRow = (c: SystemSettingItem) => {
    const isModified =
      c.isEditable &&
      draftValues[c.settingKey] !== undefined &&
      String(draftValues[c.settingKey]).trim() !== c.settingValue;
    const errText = fieldErrors[c.settingKey];

    return (
      <div key={c.settingKey} className="space-y-1">
        <div className="flex justify-between items-center gap-4">
          <div className="min-w-0">
            <label className="text-[11px] font-bold text-gray-700 tracking-wide font-mono flex items-center gap-1.5">
              <span className="truncate">{c.settingKey}</span>
              {isModified && (
                <span className="text-[9px] font-sans font-extrabold uppercase px-1.5 py-0.5 rounded bg-red-100 text-[#bc0100]">
                  Đã sửa
                </span>
              )}
            </label>
            <span className="text-[10px] text-gray-400 font-medium">Kiểu: {c.valueType}</span>
          </div>
          {renderControl(c)}
        </div>
        {errText && (
          <p className="text-[11px] font-bold text-red-600 flex items-center gap-1">
            <AlertCircle size={12} className="shrink-0" />
            {errText}
          </p>
        )}
        {c.description && (
          <span className="text-[11px] text-gray-500 block leading-normal">{c.description}</span>
        )}
      </div>
    );
  };

  const crateConfigs = useMemo(() => {
    const map = new Map(items.map((i) => [i.settingKey, i]));
    return CRATE_SETTING_KEY_ORDER.map((k) => map.get(k)).filter(Boolean) as SystemSettingItem[];
  }, [items]);

  const truckConfigs = useMemo(() => {
    const map = new Map(items.map((i) => [i.settingKey, i]));
    return TRUCK_SETTING_KEY_ORDER.map((k) => map.get(k)).filter(Boolean) as SystemSettingItem[];
  }, [items]);

  return (
    <div className="space-y-6">
      <div className="bg-white p-6 rounded-lg border border-[#e2e8f0] shadow-soft space-y-4">
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1.5">
              <span className="text-[10px] font-extrabold bg-[#bc0100]/10 text-[#bc0100] px-2 py-0.5 rounded uppercase tracking-wider">
                {user?.roles?.join(' | ') || 'ADMIN'}
              </span>
              <span className="text-gray-300">|</span>
              <span className="text-xs text-gray-400 font-medium">Bảng quản trị hệ thống</span>
            </div>
            <h2 className="text-xl md:text-2xl font-extrabold text-[#161D25] uppercase tracking-wider flex items-center gap-2.5">
              <Settings2 size={24} className="text-[#bc0100]" />
              Cấu hình hệ thống
            </h2>
            <p className="text-xs text-gray-500 mt-1">
              Điều chỉnh trực tiếp cấu hình sọt kho, ngưỡng cảnh báo tải xe, GPS và thuật toán tối ưu lưu trong cơ sở dữ liệu.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={fetchSettings}
              disabled={loading || saving}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-gray-100 text-gray-700 hover:bg-gray-200 transition-colors rounded-lg text-xs font-bold disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
              Tải lại
            </button>

            {hasChanges && (
              <button
                type="button"
                onClick={handleReset}
                disabled={saving}
                className="flex items-center gap-1.5 px-3.5 py-2 border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 transition-colors rounded-lg text-xs font-bold disabled:opacity-50 cursor-pointer"
              >
                <RotateCcw size={14} />
                Hoàn tác
              </button>
            )}

            <button
              type="button"
              onClick={handleSave}
              disabled={saving || loading || !hasChanges || hasValidationErrors}
              className="flex items-center gap-2 px-5 py-2.5 bg-[#bc0100] text-white hover:bg-[#a00100] transition-colors rounded-lg text-xs font-bold uppercase tracking-wider shadow-sm disabled:opacity-50 cursor-pointer"
            >
              {saving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
              {saving
                ? 'Đang lưu...'
                : hasValidationErrors
                  ? 'Có lỗi dữ liệu'
                  : hasChanges
                    ? `Lưu cấu hình (${changedEntries.length})`
                    : 'Đã đồng bộ'}
            </button>
          </div>
        </div>

        {savedSuccess && (
          <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold px-4 py-2.5 rounded-lg flex items-center gap-2 shadow-xs">
            <CheckCircle2 size={16} className="text-emerald-600 shrink-0" />
            <span>Đã lưu thành công các tham số cấu hình hệ thống vào cơ sở dữ liệu!</span>
          </div>
        )}

        {errorMsg && (
          <div className="bg-red-50 border border-red-200 text-red-800 text-xs font-semibold px-4 py-2.5 rounded-lg flex items-center gap-2 shadow-xs">
            <AlertCircle size={16} className="text-red-600 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        <div className="bg-red-50/70 border border-red-200/80 p-3.5 rounded-lg flex items-start gap-3">
          <ShieldAlert className="text-[#bc0100] shrink-0 mt-0.5" size={18} />
          <div className="text-xs">
            <h4 className="font-bold text-red-900 uppercase tracking-wider text-[11px]">
              Lưu ý bảo mật & hiệu suất
            </h4>
            <p className="text-[11px] text-red-700 mt-0.5 leading-relaxed">
              Kiểm tra kỹ thông số kích thước lòng/ngoài sọt, ngưỡng tải trọng xe và thuật toán tối ưu VRP trước khi lưu để đảm bảo vận hành kho ổn định.
            </p>
          </div>
        </div>
      </div>

      {loading ? (
        <div className="bg-white border border-gray-200 rounded-lg p-12 flex flex-col items-center justify-center gap-3 text-gray-500">
          <Loader2 size={28} className="animate-spin text-[#bc0100]" />
          <span className="text-xs font-semibold">Đang tải tham số cấu hình hệ thống...</span>
        </div>
      ) : items.length === 0 ? (
        <div className="bg-white border border-gray-200 rounded-lg p-10 text-center text-xs text-gray-500">
          Chưa có tham số cấu hình nào được khởi tạo trong cơ sở dữ liệu.
        </div>
      ) : (
        <div className="space-y-6">
          {/* Dedicated Warehouse Crate & Truck Load Groups */}
          {(crateConfigs.length > 0 || truckConfigs.length > 0) && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {crateConfigs.length > 0 && (
                <div className="bg-white border border-amber-200 rounded-lg shadow-sm p-6 space-y-4">
                  <div className="border-b border-gray-100 pb-2.5 space-y-2">
                    <h3 className="text-xs font-extrabold text-gray-900 uppercase tracking-wider flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2">
                        <Box size={15} className="text-amber-600" />
                        Cấu hình sọt (dùng chung DL / DV / TH)
                      </span>
                      <span className="text-[10px] font-semibold text-gray-400">
                        {crateConfigs.length} tham số
                      </span>
                    </h3>
                    <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-[11px] text-amber-900 font-semibold flex items-start gap-2">
                      <Info size={14} className="text-amber-600 shrink-0 mt-0.5" />
                      <span>
                        Thay đổi chỉ áp dụng cho sọt tạo mới (các sọt đang mở giữ nguyên snapshot tại thời điểm tạo). Kích thước ngoài phải ≥ kích thước lòng.
                      </span>
                    </div>
                  </div>
                  <div className="space-y-4">{crateConfigs.map(renderSettingRow)}</div>
                </div>
              )}

              {truckConfigs.length > 0 && (
                <div className="bg-white border border-sky-200 rounded-lg shadow-sm p-6 space-y-4 self-start">
                  <div className="border-b border-gray-100 pb-2.5 space-y-2">
                    <h3 className="text-xs font-extrabold text-gray-900 uppercase tracking-wider flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2">
                        <Truck size={15} className="text-sky-600" />
                        Tải xe & Cảnh báo xuất bến
                      </span>
                      <span className="text-[10px] font-semibold text-gray-400">
                        {truckConfigs.length} tham số
                      </span>
                    </h3>
                    <div className="p-2.5 rounded-lg bg-sky-50 border border-sky-200 text-[11px] text-sky-900 font-medium flex items-start gap-2">
                      <Info size={14} className="text-sky-600 shrink-0 mt-0.5" />
                      <span>
                        Tắt <code>TRUCK_UNDERLOAD_ALLOW_LEGACY_CLIENT</code> sang <strong>false</strong> sau khi Web Kho và App Mobile mới đã phát hành đầy đủ.
                      </span>
                    </div>
                  </div>
                  <div className="space-y-4">{truckConfigs.map(renderSettingRow)}</div>
                </div>
              )}
            </div>
          )}

          {/* Remaining System Setting Categories */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {CATEGORY_ORDER.map((category) => {
              const categoryConfigs = items.filter(
                (c) =>
                  c.category === category &&
                  !CRATE_KEY_SET.has(c.settingKey) &&
                  !TRUCK_KEY_SET.has(c.settingKey)
              );
              if (categoryConfigs.length === 0) return null;

              return (
                <div
                  key={category}
                  className="bg-white border border-gray-200 rounded-lg shadow-sm p-6 space-y-4"
                >
                  <h3 className="text-xs font-bold text-gray-800 uppercase tracking-wider border-b border-gray-100 pb-2 flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2">
                      <Cpu size={14} className="text-[#bc0100]" />
                      {CATEGORY_LABELS[category] || category}
                    </span>
                    <span className="text-[10px] font-semibold text-gray-400">
                      {categoryConfigs.length} tham số
                    </span>
                  </h3>

                  <div className="space-y-4">{categoryConfigs.map(renderSettingRow)}</div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};

export default SystemConfigTab;
