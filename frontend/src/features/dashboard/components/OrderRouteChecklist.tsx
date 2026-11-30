import React, { useState } from 'react';
import { Check, ChevronDown, ChevronUp, Clock, AlertTriangle } from 'lucide-react';

export type RouteChecklistState = 'completed' | 'current' | 'upcoming';

export interface RouteChecklistStep {
  key: string;
  title: string;
  subtitle?: string | null;
  state: RouteChecklistState;
  isDone: boolean;
  timestamp?: string | null;
  actor?: string | null;
  facilityId?: string | null;
  facilityName?: string | null;
  isBranchStep?: boolean;
}

export interface OrderHistoryItem {
  id: string;
  status: string;
  reason?: string;
  createdAt: string;
  changedBy?: {
    username: string;
    email?: string;
    staff?: { fullName?: string | null } | null;
    customer?: { fullName?: string | null } | null;
  };
}

function getHistoryActorName(changedBy?: OrderHistoryItem['changedBy']): string {
  const fullName =
    changedBy?.staff?.fullName?.trim() ||
    changedBy?.customer?.fullName?.trim();
  return fullName || 'Hệ thống';
}

interface OrderRouteChecklistProps {
  checklist?: RouteChecklistStep[];
  statusHistory?: OrderHistoryItem[];
  statusMap: Record<string, { label: string; color: string; bg: string }>;
  formatDate: (dateStr?: string) => string;
}

export const OrderRouteChecklist: React.FC<OrderRouteChecklistProps> = ({
  checklist,
  statusHistory,
  statusMap,
  formatDate,
}) => {
  const [showRawHistory, setShowRawHistory] = useState(false);

  const steps = Array.isArray(checklist) ? checklist : [];
  const deduplicatedHistory = statusHistory
    ? [...statusHistory].reverse().filter((hist, idx, arr) => {
        if (idx === 0) return true;
        const prev = arr[idx - 1];
        return !(prev.status === hist.status && prev.reason === hist.reason);
      })
    : [];

  return (
    <div>
      <div className="flex items-center justify-between border-b border-gray-100 pb-2 mb-3">
        <h4 className="font-bold text-[#161D25] uppercase tracking-wider flex items-center gap-1.5">
          <Clock size={14} className="text-[#bc0100]" />
          <span>Lộ trình hành trình đơn hàng</span>
        </h4>
        {steps.length > 0 && (
          <span className="text-[10px] font-semibold text-gray-400">
            {steps.filter((s) => s.isDone).length}/{steps.length} chặng
          </span>
        )}
      </div>

      {steps.length > 0 ? (
        <div className="flex flex-col">
          {steps.map((step, idx) => {
            const isLast = idx === steps.length - 1;
            const isCurrent = step.state === 'current';
            const isCompleted = step.state === 'completed';
            const isUpcoming = step.state === 'upcoming';
            const isDeliveredSuccess = isCurrent && step.key === 'DELIVERED';
            const isErrorBranch = isCurrent && Boolean(step.isBranchStep);

            return (
              <div key={`${step.key}-${idx}`} className="flex gap-3 items-stretch">
                {/* Cột ô tick + đường nối */}
                <div className="flex flex-col items-center w-5 shrink-0">
                  <div
                    className={`w-5 h-5 rounded-full flex items-center justify-center transition-all mt-0.5 ${
                      isCurrent
                        ? isDeliveredSuccess
                          ? 'bg-emerald-600 text-white ring-4 ring-emerald-100 shadow-sm'
                          : isErrorBranch
                          ? 'bg-amber-600 text-white ring-4 ring-amber-100 shadow-sm'
                          : 'bg-[#bc0100] text-white ring-4 ring-red-100 shadow-sm'
                        : isCompleted
                        ? 'bg-gray-200 border border-gray-300 text-gray-500'
                        : 'bg-white border-2 border-gray-300'
                    }`}
                  >
                    {isErrorBranch ? (
                      <AlertTriangle size={11} strokeWidth={2.5} />
                    ) : step.isDone ? (
                      <Check size={12} strokeWidth={3} />
                    ) : null}
                  </div>
                  {!isLast && (
                    <div
                      className={`w-0 flex-1 my-1 min-h-[16px] ${
                        isUpcoming
                          ? 'border-l-2 border-dashed border-gray-200'
                          : 'border-l-2 border-gray-300'
                      }`}
                    />
                  )}
                </div>

                {/* Cột nội dung chặng */}
                <div
                  className={`flex-1 pb-3.5 ${
                    isCurrent
                      ? `p-3 rounded-lg border mb-2.5 ${
                          isDeliveredSuccess
                            ? 'bg-emerald-50/70 border-emerald-200'
                            : isErrorBranch
                            ? 'bg-amber-50/80 border-amber-200'
                            : 'bg-red-50/70 border-red-200'
                        }`
                      : ''
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span
                        className={`font-bold leading-snug ${
                          isCurrent
                            ? isDeliveredSuccess
                              ? 'text-emerald-800 text-xs'
                              : isErrorBranch
                              ? 'text-amber-800 text-xs'
                              : 'text-[#bc0100] text-xs'
                            : isCompleted
                            ? 'text-gray-500 text-xs'
                            : 'text-gray-400 font-medium text-xs'
                        }`}
                      >
                        {step.title}
                      </span>
                      {isCurrent && (
                        <span
                          className={`text-[9px] font-extrabold uppercase px-1.5 py-0.5 rounded tracking-wider ${
                            isDeliveredSuccess
                              ? 'bg-emerald-600 text-white'
                              : isErrorBranch
                              ? 'bg-amber-600 text-white'
                              : 'bg-[#bc0100] text-white'
                          }`}
                        >
                          {isDeliveredSuccess ? 'Hoàn tất' : 'Hiện tại'}
                        </span>
                      )}
                    </div>
                    {step.timestamp && (
                      <span
                        className={`text-[9px] shrink-0 ${
                          isCurrent ? 'text-gray-600 font-semibold' : 'text-gray-400'
                        }`}
                      >
                        {formatDate(step.timestamp)}
                      </span>
                    )}
                  </div>

                  {step.subtitle && (
                    <p
                      className={`mt-1 leading-relaxed text-[11px] ${
                        isCurrent
                          ? 'text-gray-700 font-medium italic'
                          : isCompleted
                          ? 'text-gray-400 italic'
                          : 'text-gray-400/85'
                      }`}
                    >
                      {isUpcoming ? step.subtitle : `"${step.subtitle}"`}
                    </p>
                  )}

                  {step.actor && !isUpcoming && (
                    <p
                      className={`text-[10px] mt-1 font-medium ${
                        isCurrent ? 'text-gray-600' : 'text-gray-400'
                      }`}
                    >
                      Thực hiện bởi: {step.actor}
                    </p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="flex flex-col gap-4 pl-2 relative border-l border-gray-200 ml-1.5">
          {deduplicatedHistory.map((hist) => {
            const statusInfo = statusMap[hist.status] || {
              label: hist.status,
              color: '#374151',
              bg: '#f3f4f6',
            };
            return (
              <div key={hist.id} className="relative pl-4">
                <div
                  className="absolute w-2 h-2 rounded-full left-[-5px] top-1"
                  style={{ backgroundColor: statusInfo.color }}
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[#161D25]">{statusInfo.label}</span>
                  <span className="text-[9px] text-gray-400">{formatDate(hist.createdAt)}</span>
                </div>
                {hist.reason && (
                  <p className="text-gray-400 mt-1 italic leading-relaxed">"{hist.reason}"</p>
                )}
                <p className="text-[10px] text-gray-400 mt-0.5 font-medium">
                  Thực hiện bởi: {getHistoryActorName(hist.changedBy)}
                </p>
              </div>
            );
          })}
        </div>
      )}

      {/* Nút thu gọn xem nhật ký sự kiện chi tiết gốc */}
      {steps.length > 0 && deduplicatedHistory.length > 0 && (
        <div className="mt-2 pt-2 border-t border-gray-100">
          <button
            type="button"
            onClick={() => setShowRawHistory((prev) => !prev)}
            className="text-[11px] font-semibold text-gray-500 hover:text-[#bc0100] flex items-center gap-1 cursor-pointer transition-colors"
          >
            {showRawHistory ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            <span>
              {showRawHistory
                ? 'Ẩn nhật ký sự kiện chi tiết'
                : `Xem nhật ký sự kiện chi tiết (${deduplicatedHistory.length})`}
            </span>
          </button>

          {showRawHistory && (
            <div className="mt-3 flex flex-col gap-3 pl-2 relative border-l border-gray-200 ml-1.5">
              {deduplicatedHistory.map((hist) => {
                const statusInfo = statusMap[hist.status] || {
                  label: hist.status,
                  color: '#374151',
                  bg: '#f3f4f6',
                };
                return (
                  <div key={hist.id} className="relative pl-4">
                    <div
                      className="absolute w-2 h-2 rounded-full left-[-5px] top-1"
                      style={{ backgroundColor: statusInfo.color }}
                    />
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-gray-700 text-[11px]">
                        {statusInfo.label}
                      </span>
                      <span className="text-[9px] text-gray-400">{formatDate(hist.createdAt)}</span>
                    </div>
                    {hist.reason && (
                      <p className="text-gray-400 mt-0.5 italic text-[11px] leading-relaxed">
                        "{hist.reason}"
                      </p>
                    )}
                    <p className="text-[10px] text-gray-400 mt-0.5">
                      Thực hiện bởi: {getHistoryActorName(hist.changedBy)}
                    </p>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
