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
  BUSINESS: 'Nghiệp vụ Vận hành',
  SYSTEM: 'Hệ thống Chung',
  MOBILE: 'Ứng dụng Di động',
};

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
          <span
            className={`w-2 h-2 rounded-full ${isTrue ? 'bg-emerald-500' : 'bg-gray-400'}`}
          />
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
          className={`w-28 px-2.5 py-1 text-xs border rounded text-right font-bold text-gray-800 focus:outline-none focus:border-[#bc0100] ${
            isModified ? 'border-[#bc0100] bg-red-50/40' : 'border-gray-300 bg-white'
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
              Điều chỉnh trực tiếp các tham số GPS, thuật toán AI và giới hạn vận hành lưu trong cơ sở dữ liệu.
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
              disabled={saving || loading || !hasChanges}
              className="flex items-center gap-2 px-5 py-2.5 bg-[#bc0100] text-white hover:bg-[#a00100] transition-colors rounded-lg text-xs font-bold uppercase tracking-wider shadow-sm disabled:opacity-50 cursor-pointer"
            >
              {saving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
              {saving
                ? 'Đang lưu...'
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
              Việc chỉnh sửa các tham số Genetic Algorithm (như tỷ lệ đột biến và kích thước quần thể) sẽ ảnh hưởng trực tiếp đến chu kỳ tính toán và mức độ hội tụ lộ trình của động cơ tối ưu hóa chặng đường VRP. Hãy kiểm tra kỹ giá trị trước khi lưu.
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
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {CATEGORY_ORDER.map((category) => {
            const categoryConfigs = items.filter((c) => c.category === category);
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

                <div className="space-y-4">
                  {categoryConfigs.map((c) => {
                    const isModified =
                      c.isEditable &&
                      draftValues[c.settingKey] !== undefined &&
                      String(draftValues[c.settingKey]).trim() !== c.settingValue;

                    return (
                      <div key={c.settingKey} className="space-y-1.5">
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
                            <span className="text-[10px] text-gray-400 font-medium">
                              Kiểu: {c.valueType}
                            </span>
                          </div>
                          {renderControl(c)}
                        </div>
                        {c.description && (
                          <span className="text-[11px] text-gray-500 block leading-normal">
                            {c.description}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default SystemConfigTab;
