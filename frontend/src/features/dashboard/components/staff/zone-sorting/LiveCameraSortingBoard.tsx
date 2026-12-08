import React, { useEffect, useState } from 'react';
import {
  Camera,
  Sparkles,
  Package,
  Lock,
  ArrowUp,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Info,
} from 'lucide-react';
import type { FacilityZoneItem } from './ZoneToteExplorer';
import {
  extractShortToteCode,
  normalizeStorageType,
  STORAGE_TYPE_THEME,
  type ScanFeedbackKind,
} from './warehouseFeedback';

export interface ScanResultDisplay {
  code: string;
  feedbackKind: ScanFeedbackKind;
  zoneCode?: string;
  zoneName?: string;
  toteCode?: string;
  shortCode?: string;
  storageType?: string;
  storageTypeLabel?: string;
  instruction?: string;
  placementOrder?: number | null;
  placeOnTop?: boolean;
  isNewCrate?: boolean;
  crateAutoSealed?: boolean;
  alreadyInCrate?: boolean;
  warnings?: string[];
  crateLoad?: {
    currentWeightKg?: number;
    maxWeightKg?: number | null;
    weightRatio?: number | null;
    fillRatio?: number | null;
    status?: string;
  } | null;
  errorTitle?: string;
  errorMessage?: string;
  errorDetails?: string;
  reasonCode?: string;
}

interface LiveCameraSortingBoardProps {
  isCameraActive: boolean;
  stopCamera: () => void;
  videoRef: React.MutableRefObject<HTMLVideoElement | null>;
  streamRef: React.MutableRefObject<MediaStream | null>;
  scanResult: ScanResultDisplay | null;
  facilityZones: FacilityZoneItem[];
  handleSealTote: (zoneCode: string, explicitToteCode?: string) => void;
}

export const ScanResultCard: React.FC<{
  scanResult: ScanResultDisplay;
  onSealTote?: (zoneCode: string, explicitToteCode?: string) => void;
  compact?: boolean;
}> = ({ scanResult, onSealTote, compact = false }) => {
  const [showDetails, setShowDetails] = useState(false);

  useEffect(() => {
    setShowDetails(false);
  }, [scanResult.code, scanResult.feedbackKind, scanResult.toteCode]);

  if (scanResult.feedbackKind === 'exception' || scanResult.feedbackKind === 'error') {
    const isException = scanResult.feedbackKind === 'exception';
    return (
      <div
        className={`rounded-2xl border-2 p-5 text-center space-y-3 shadow-xl ${
          isException
            ? 'bg-amber-950/90 border-amber-400 text-amber-100'
            : 'bg-red-950/90 border-red-500 text-red-100'
        }`}
      >
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-black/40 border border-white/20 text-xs font-black tracking-wide">
          <AlertTriangle size={15} />
          {isException ? 'Cần xử lý ngoại lệ' : 'Không quét được mã'}
        </div>
        <div className="font-mono text-2xl font-black tracking-tight">{scanResult.code}</div>
        <p className="text-sm font-bold leading-relaxed bg-black/35 p-3 rounded-xl border border-white/10">
          {scanResult.errorMessage || 'Đã có lỗi xảy ra. Vui lòng thử lại hoặc báo quản lý kho.'}
        </p>
        {scanResult.errorDetails && (
          <div className="text-left">
            <button
              type="button"
              onClick={() => setShowDetails((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] font-bold text-white/80 hover:text-white cursor-pointer"
            >
              {showDetails ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              Xem chi tiết
            </button>
            {showDetails && (
              <p className="mt-1.5 text-[11px] text-white/85 bg-black/30 p-2.5 rounded-lg border border-white/10 leading-relaxed">
                {scanResult.errorDetails}
              </p>
            )}
          </div>
        )}
      </div>
    );
  }

  const stType = normalizeStorageType(scanResult.storageType);
  const theme = STORAGE_TYPE_THEME[stType];
  const shortCode = scanResult.shortCode || extractShortToteCode(scanResult.toteCode);
  const isAlready = Boolean(scanResult.alreadyInCrate || scanResult.feedbackKind === 'already');
  const isSealed = Boolean(scanResult.crateAutoSealed || scanResult.crateLoad?.status === 'SEALED');

  return (
    <div className="space-y-3">
      {/* Main Color-Coded Crate Instruction Box */}
      <div
        className={`p-5 rounded-2xl border-2 text-center space-y-3 shadow-xl ${theme.cardDarkBg} ${theme.cardDarkBorder}`}
      >
        {/* Top Badges Row */}
        <div className="flex flex-wrap items-center justify-center gap-2">
          <span className={`text-[11px] font-black uppercase px-2.5 py-0.5 rounded-full border ${theme.badgeDark}`}>
            {scanResult.storageTypeLabel || theme.label}
          </span>
          {scanResult.isNewCrate && (
            <span className="text-[11px] font-black uppercase px-2.5 py-0.5 rounded-full bg-emerald-500 text-slate-950 shadow">
              ✨ Sọt mới vừa tạo
            </span>
          )}
          {isAlready && (
            <span className="inline-flex items-center gap-1 text-[11px] font-black uppercase px-2.5 py-0.5 rounded-full bg-amber-400 text-slate-950 shadow">
              <Info size={12} /> Kiện đã ở trong sọt này
            </span>
          )}
          {scanResult.placeOnTop && (
            <span className="inline-flex items-center gap-1 text-[11px] font-black uppercase px-2.5 py-0.5 rounded-full bg-orange-500 text-white shadow">
              <ArrowUp size={12} /> ĐẶT TRÊN CÙNG
            </span>
          )}
        </div>

        {/* Giant Short Code */}
        <div>
          <span className="text-[11px] font-bold uppercase tracking-widest text-slate-300 block">
            {isAlready ? 'KIỆN ĐANG NẰM TRONG SỌT:' : 'BỎ VÀO SỌT HÀNG:'}
          </span>
          <div
            className={`font-mono font-black tracking-tight leading-none mt-1.5 ${
              compact ? 'text-4xl sm:text-5xl' : 'text-5xl sm:text-6xl'
            } ${theme.codeText}`}
          >
            {shortCode}
          </div>
          {scanResult.toteCode && scanResult.toteCode !== shortCode && (
            <div className="text-[11px] font-mono text-slate-400 mt-1.5 break-all">
              {scanResult.toteCode}
            </div>
          )}
        </div>

        {/* Instruction & Zone & Placement Order */}
        <div className="bg-black/35 rounded-xl p-3 border border-white/10 space-y-1.5 text-xs">
          <p className="font-extrabold text-white text-sm">
            {scanResult.instruction || `Bỏ vào sọt ${shortCode}`}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-slate-300">
            <span>
              Khu vực: <strong className="font-mono text-amber-300">{scanResult.zoneCode || '—'}</strong>
              {scanResult.zoneName ? ` (${scanResult.zoneName})` : ''}
            </span>
            {scanResult.placementOrder !== null && scanResult.placementOrder !== undefined && (
              <span>
                Thứ tự đặt: <strong className="font-mono text-white">#{scanResult.placementOrder}</strong>
                {scanResult.placeOnTop ? ' (Trên cùng)' : ''}
              </span>
            )}
          </div>
        </div>

        {/* Auto-sealed Banner */}
        {scanResult.crateAutoSealed && (
          <div className="p-2.5 rounded-xl bg-amber-500 text-slate-950 font-black text-xs flex items-center justify-center gap-2 shadow-lg">
            <Lock size={14} />
            <span>Sọt {shortCode} đã đầy và được đóng tự động.</span>
          </div>
        )}

        {/* Secondary Warnings (collapsed by default) */}
        {Array.isArray(scanResult.warnings) && scanResult.warnings.length > 0 && (
          <div className="text-left">
            <button
              type="button"
              onClick={() => setShowDetails((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-300 hover:text-amber-200 cursor-pointer"
            >
              {showDetails ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              Xem chi tiết ({scanResult.warnings.length} lưu ý)
            </button>
            {showDetails && (
              <div className="mt-1.5 p-2.5 rounded-xl bg-amber-950/80 border border-amber-400/60 text-amber-200 text-xs font-semibold space-y-1">
                {scanResult.warnings.map((w, i) => (
                  <div key={i} className="flex items-start gap-1.5">
                    <AlertTriangle size={14} className="text-amber-400 shrink-0 mt-0.5" />
                    <span>{w}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Quick Seal Action Bar */}
      {scanResult.toteCode && scanResult.zoneCode && onSealTote && (
        <div className="p-3 bg-slate-800/90 rounded-xl border border-slate-700 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="text-xs text-slate-300 space-y-0.5">
            <div className="flex items-center gap-1.5">
              <CheckCircle2 size={14} className="text-emerald-400" />
              <span>
                Mã kiện: <strong className="font-mono text-white">{scanResult.code}</strong>
              </span>
            </div>
            {scanResult.crateLoad?.maxWeightKg && (
              <div className="text-[11px] text-slate-400 font-mono">
                Tải sọt: {Number(scanResult.crateLoad.currentWeightKg || 0).toFixed(1)} /{' '}
                {scanResult.crateLoad.maxWeightKg} kg
              </div>
            )}
          </div>

          {!isSealed ? (
            <button
              type="button"
              onClick={() => onSealTote(scanResult.zoneCode!, scanResult.toteCode)}
              className="px-4 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black rounded-xl shadow transition cursor-pointer flex items-center justify-center gap-1.5 shrink-0"
            >
              <Lock size={13} />
              <span>ĐÓNG SỌT {shortCode}</span>
            </button>
          ) : (
            <span className="px-3 py-1.5 bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-xs font-extrabold rounded-lg text-center">
              Sọt {shortCode} đã đóng
            </span>
          )}
        </div>
      )}
    </div>
  );
};

export const LiveCameraSortingBoard: React.FC<LiveCameraSortingBoardProps> = ({
  isCameraActive,
  stopCamera,
  videoRef,
  streamRef,
  scanResult,
  handleSealTote,
}) => {
  if (!isCameraActive) return null;

  return (
    <div className="bg-slate-950 rounded-2xl p-5 md:p-6 border-2 border-amber-500/40 shadow-2xl space-y-4 animate-fade-in">
      <div className="flex items-center justify-between border-b border-slate-800 pb-3">
        <div className="flex items-center gap-2 text-amber-400 text-xs font-extrabold uppercase tracking-wide">
          <Camera size={18} className="animate-pulse text-amber-400" />
          <span>SÀN KHAI THÁC KHO - CAMERA QUÉT MÃ & CHỈ DẪN BỎ SỌT REALTIME</span>
        </div>
        <button
          type="button"
          onClick={stopCamera}
          className="px-3 py-1 bg-red-600/20 hover:bg-red-600 text-red-300 hover:text-white rounded-lg text-xs font-bold border border-red-500/40 transition cursor-pointer"
        >
          ✕ Đóng Camera
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        {/* Left Column: Camera Viewfinder */}
        <div className="flex flex-col justify-between space-y-3 bg-slate-900/80 p-4 rounded-xl border border-slate-800">
          <div className="relative w-full aspect-video bg-black rounded-xl overflow-hidden border border-slate-800 flex items-center justify-center shadow-inner">
            <video
              ref={(el) => {
                videoRef.current = el;
                if (el && streamRef.current && el.srcObject !== streamRef.current) {
                  el.srcObject = streamRef.current;
                  el.play().catch(() => {});
                }
              }}
              autoPlay
              playsInline
              muted
              className="w-full h-full object-cover"
            />
            <div className="absolute inset-0 border-2 border-amber-400/60 rounded-xl pointer-events-none flex items-center justify-center">
              <div className="w-56 h-36 border-2 border-dashed border-amber-400 rounded-lg animate-pulse flex items-center justify-center">
                <span className="text-[10px] font-bold text-amber-300 bg-slate-950/80 px-2 py-0.5 rounded shadow">
                  Khung quét QR / Barcode
                </span>
              </div>
            </div>
          </div>
          <p className="text-[11px] text-slate-400 text-center font-medium">
            Hướng tem mã vạch Bưu kiện hoặc mã QR chuyến Shipper (RT-...) vào khung nét đứt màu vàng.
          </p>
        </div>

        {/* Right Column: Giant Realtime Sorting Instruction Board */}
        <div className="flex flex-col justify-between bg-slate-900/90 p-5 rounded-xl border border-slate-800 space-y-4">
          <div className="flex items-center justify-between border-b border-slate-800 pb-2">
            <span className="text-xs font-extrabold text-amber-400 uppercase tracking-wider flex items-center gap-1.5">
              <Sparkles size={16} />
              CHỈ DẪN BỎ SỌT REALTIME
            </span>
            {scanResult && (
              <span className="font-mono text-xs font-bold bg-slate-800 text-slate-200 px-2.5 py-1 rounded border border-slate-700">
                {scanResult.code}
              </span>
            )}
          </div>

          {scanResult ? (
            <div className="flex-1 flex flex-col justify-center animate-fade-in">
              <ScanResultCard scanResult={scanResult} onSealTote={handleSealTote} />
            </div>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center p-6 text-center border-2 border-dashed border-slate-800 rounded-xl space-y-2">
              <Package size={42} className="text-amber-500/60 animate-bounce" />
              <h4 className="text-sm font-bold text-slate-300">Đang chờ quét bưu kiện...</h4>
              <p className="text-xs text-slate-500 max-w-xs">
                Hệ thống tự động chọn phân khu, loại sọt (DL / DV / TH) và thứ tự đặt kiện ngay sau khi quét.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
