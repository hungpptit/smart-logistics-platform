import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Filter, RefreshCw, Clock, Hash } from 'lucide-react';
import { CONFIG } from '../../../../../config';
import {
  getPackingExceptionReasonLabel,
  WAREHOUSE_CONNECTION_ERROR_MSG,
} from './warehouseFeedback';

export interface PackingExceptionItem {
  id: string;
  rawCode: string;
  reasonCode: string;
  message: string;
  facilityId: string;
  orderId?: string | null;
  packageId?: string | null;
  resolved: boolean;
  occurrenceCount: number;
  lastSeenAt: string;
  createdAt: string;
  order?: { id: string; orderCode: string; status: string } | null;
}

interface PackingExceptionsPanelProps {
  facilityId?: string;
  refreshKey: number;
  onUnresolvedCountChange?: (count: number) => void;
}

export const PackingExceptionsPanel: React.FC<PackingExceptionsPanelProps> = ({
  facilityId,
  refreshKey,
  onUnresolvedCountChange,
}) => {
  const [filterMode, setFilterMode] = useState<'UNRESOLVED' | 'RESOLVED' | 'ALL'>('UNRESOLVED');
  const [exceptions, setExceptions] = useState<PackingExceptionItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const fetchExceptions = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const token = localStorage.getItem('token');
      const params = new URLSearchParams();
      if (facilityId) params.set('facilityId', facilityId);
      params.set('includeResolved', 'true');

      const res = await fetch(`${CONFIG.API_BASE_URL}/orders/packing-exceptions?${params.toString()}`, {
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.success && Array.isArray(json.data)) {
        setExceptions(json.data);
        const unresolved = json.data.filter((item: PackingExceptionItem) => !item.resolved).length;
        onUnresolvedCountChange?.(unresolved);
      } else {
        setErrorMsg(json.message || 'Không tải được danh sách ngoại lệ. Vui lòng thử lại.');
      }
    } catch {
      setErrorMsg(WAREHOUSE_CONNECTION_ERROR_MSG);
    } finally {
      setLoading(false);
    }
  }, [facilityId, onUnresolvedCountChange]);

  useEffect(() => {
    fetchExceptions();
  }, [fetchExceptions, refreshKey]);

  const handleResolve = async (id: string) => {
    setResolvingId(id);
    setErrorMsg(null);
    try {
      const token = localStorage.getItem('token');
      const res = await fetch(`${CONFIG.API_BASE_URL}/orders/packing-exceptions/${id}/resolve`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        setErrorMsg(json.message || 'Chưa đánh dấu xử lý được. Vui lòng thử lại.');
        return;
      }
      await fetchExceptions();
    } catch {
      setErrorMsg(WAREHOUSE_CONNECTION_ERROR_MSG);
    } finally {
      setResolvingId(null);
    }
  };

  const unresolvedCount = exceptions.filter((e) => !e.resolved).length;
  const resolvedCount = exceptions.filter((e) => e.resolved).length;

  const filteredList = exceptions.filter((item) => {
    if (filterMode === 'UNRESOLVED') return !item.resolved;
    if (filterMode === 'RESOLVED') return item.resolved;
    return true;
  });

  const formatTime = (iso?: string) => {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString('vi-VN', {
      hour: '2-digit',
      minute: '2-digit',
      day: '2-digit',
      month: '2-digit',
    });
  };

  return (
    <div className="bg-white rounded-2xl p-5 md:p-6 border border-slate-200 shadow-sm space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
        <div className="flex items-center gap-2.5">
          <div className="p-2 rounded-xl bg-rose-50 text-rose-600 border border-rose-200">
            <AlertTriangle size={18} />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="font-extrabold text-slate-900 text-sm uppercase tracking-wide">
                Ngoại lệ đóng gói / Quét lỗi
              </h3>
              <span
                className={`text-[11px] font-black px-2 py-0.5 rounded-full border ${
                  unresolvedCount > 0
                    ? 'bg-rose-600 text-white border-rose-700 animate-pulse'
                    : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                }`}
              >
                {unresolvedCount} chưa xử lý
              </span>
            </div>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Các kiện hàng thiếu cân nặng/kích thước, quá khổ sọt hoặc mã không tồn tại cần kiểm tra thủ công.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center bg-slate-100 rounded-xl p-1 border border-slate-200 text-[11px] font-bold">
            <Filter size={12} className="text-slate-400 ml-1.5 mr-1" />
            <button
              type="button"
              onClick={() => setFilterMode('UNRESOLVED')}
              className={`px-2.5 py-1 rounded-lg transition cursor-pointer ${
                filterMode === 'UNRESOLVED'
                  ? 'bg-white text-rose-700 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Chưa xử lý ({unresolvedCount})
            </button>
            <button
              type="button"
              onClick={() => setFilterMode('RESOLVED')}
              className={`px-2.5 py-1 rounded-lg transition cursor-pointer ${
                filterMode === 'RESOLVED'
                  ? 'bg-white text-emerald-700 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Đã xử lý ({resolvedCount})
            </button>
            <button
              type="button"
              onClick={() => setFilterMode('ALL')}
              className={`px-2.5 py-1 rounded-lg transition cursor-pointer ${
                filterMode === 'ALL'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Tất cả ({exceptions.length})
            </button>
          </div>

          <button
            type="button"
            onClick={fetchExceptions}
            disabled={loading}
            className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            Làm mới
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-rose-700 text-xs font-semibold">
          {errorMsg}
        </div>
      )}

      {loading && exceptions.length === 0 ? (
        <div className="py-8 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
          <RefreshCw size={15} className="animate-spin text-amber-500" />
          Đang tải danh sách ngoại lệ...
        </div>
      ) : filteredList.length === 0 ? (
        <div className="py-8 text-center border-2 border-dashed border-slate-200 rounded-xl space-y-1">
          <CheckCircle2 size={28} className="text-emerald-500 mx-auto" />
          <p className="text-xs font-bold text-slate-700">
            {filterMode === 'UNRESOLVED'
              ? 'Không có ngoại lệ đóng gói nào đang chờ xử lý.'
              : 'Không có bản ghi ngoại lệ phù hợp bộ lọc.'}
          </p>
        </div>
      ) : (
        <div className="space-y-2.5 max-h-[340px] overflow-y-auto pr-1">
          {filteredList.map((exc) => {
            const reasonVi = getPackingExceptionReasonLabel(exc.reasonCode);
            return (
              <div
                key={exc.id}
                className={`p-3.5 rounded-xl border flex flex-col md:flex-row md:items-center justify-between gap-3 transition ${
                  exc.resolved
                    ? 'bg-slate-50 border-slate-200 opacity-80'
                    : 'bg-rose-50/50 border-rose-200 hover:bg-rose-50'
                }`}
              >
                <div className="space-y-1.5 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-black text-xs text-slate-900 bg-white px-2.5 py-0.5 rounded-md border border-slate-300">
                      {exc.rawCode}
                    </span>
                    <span className="text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-md bg-rose-100 text-rose-800 border border-rose-200">
                      {reasonVi}
                    </span>
                    <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 border border-amber-200">
                      <Hash size={10} />
                      {exc.occurrenceCount || 1} lần quét
                    </span>
                    {exc.resolved && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 border border-emerald-200">
                        <CheckCircle2 size={10} />
                        Đã xử lý
                      </span>
                    )}
                  </div>
                  <p className="text-xs font-medium text-slate-700 leading-snug">{exc.message}</p>
                  <div className="flex items-center gap-3 text-[11px] text-slate-500">
                    <span className="inline-flex items-center gap-1">
                      <Clock size={11} />
                      Lần cuối: <strong className="text-slate-700">{formatTime(exc.lastSeenAt || exc.createdAt)}</strong>
                    </span>
                  </div>
                </div>

                {!exc.resolved && (
                  <button
                    type="button"
                    disabled={resolvingId === exc.id}
                    onClick={() => handleResolve(exc.id)}
                    className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold rounded-xl shadow-sm transition flex items-center justify-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    {resolvingId === exc.id ? (
                      <RefreshCw size={13} className="animate-spin" />
                    ) : (
                      <CheckCircle2 size={14} />
                    )}
                    Đánh dấu đã xử lý
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
