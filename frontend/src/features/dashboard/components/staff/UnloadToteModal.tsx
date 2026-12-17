import React, { useState, useRef, useEffect, useCallback } from 'react';
import jsQR from 'jsqr';
import {
  AlertTriangle,
  Camera,
  CameraOff,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  QrCode,
  RefreshCw,
  ShieldAlert,
  X,
} from 'lucide-react';
import { CONFIG } from '../../../../config';
import {
  WAREHOUSE_CONNECTION_ERROR_MSG,
  WAREHOUSE_UNKNOWN_ERROR_MSG,
} from './zone-sorting/warehouseFeedback';

export interface UnloadToteTarget {
  toteCode: string;
  shortCode: string;
  shipmentId: string;
  shipmentCode: string;
  isLastTote: boolean;
}

export interface UnloadToteResultPayload {
  message: string;
  shipmentId: string;
  shipmentCancelled: boolean;
  remainingToteCount: number;
  loadSummary: any | null;
}

interface UnloadToteModalProps {
  target: UnloadToteTarget | null;
  onClose: () => void;
  onSuccess: (result: UnloadToteResultPayload) => void;
}

export const UnloadToteModal: React.FC<UnloadToteModalProps> = ({
  target,
  onClose,
  onSuccess,
}) => {
  const [scannedCode, setScannedCode] = useState('');
  const [confirmedPhysicalUnload, setConfirmedPhysicalUnload] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorDetails, setErrorDetails] = useState<string | null>(null);
  const [showErrorDetails, setShowErrorDetails] = useState(false);

  const [isCameraOpen, setIsCameraOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const stopModalCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => {
        track.stop();
        track.enabled = false;
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setIsCameraOpen(false);
  }, []);

  // Reset isolated state whenever target changes or modal closes
  useEffect(() => {
    setScannedCode('');
    setConfirmedPhysicalUnload(false);
    setSubmitting(false);
    setError(null);
    setErrorDetails(null);
    setShowErrorDetails(false);
    stopModalCamera();
    if (target) {
      const timer = setTimeout(() => inputRef.current?.focus(), 60);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [target, stopModalCamera]);

  useEffect(() => {
    return () => stopModalCamera();
  }, [stopModalCamera]);

  const startModalCamera = async () => {
    try {
      setError(null);
      setErrorDetails(null);
      setIsCameraOpen(true);
      const stream = await navigator.mediaDevices.getUserMedia({ video: true });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.play().catch(() => {});
      }
    } catch {
      setError('Không mở được camera. Vui lòng dùng máy quét USB hoặc nhập mã QR sọt.');
      stopModalCamera();
    }
  };

  useEffect(() => {
    if (!isCameraOpen || !target) return;
    let cancelled = false;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    const scanFrame = async () => {
      if (cancelled || !videoRef.current || videoRef.current.readyState !== 4) return;
      try {
        if ('BarcodeDetector' in window) {
          const detector = new (window as any).BarcodeDetector({ formats: ['qr_code'] });
          const barcodes = await detector.detect(videoRef.current);
          if (barcodes.length > 0 && barcodes[0].rawValue) {
            const raw = String(barcodes[0].rawValue).trim();
            setScannedCode(raw);
            if (raw.toUpperCase() === target.toteCode.trim().toUpperCase()) {
              stopModalCamera();
            }
            return;
          }
        }
        if (ctx && videoRef.current.videoWidth > 0 && videoRef.current.videoHeight > 0) {
          canvas.width = videoRef.current.videoWidth;
          canvas.height = videoRef.current.videoHeight;
          ctx.drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);
          const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const qr = jsQR(imageData.data, imageData.width, imageData.height, {
            inversionAttempts: 'dontInvert',
          });
          if (qr?.data) {
            const raw = qr.data.trim();
            setScannedCode(raw);
            if (raw.toUpperCase() === target.toteCode.trim().toUpperCase()) {
              stopModalCamera();
            }
          }
        }
      } catch {
        // Ignore single-frame decode errors
      }
    };

    const intervalId = setInterval(scanFrame, 180);
    return () => {
      cancelled = true;
      clearInterval(intervalId);
    };
  }, [isCameraOpen, target, stopModalCamera]);

  if (!target) return null;

  const cleanScanned = scannedCode.trim().toUpperCase();
  const cleanExpected = target.toteCode.trim().toUpperCase();
  const hasInput = cleanScanned.length > 0;
  const isQrMatched = hasInput && cleanScanned === cleanExpected;
  const canConfirm = isQrMatched && confirmedPhysicalUnload && !submitting;

  const handleConfirm = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!canConfirm) return;

    setSubmitting(true);
    setError(null);
    setErrorDetails(null);
    setShowErrorDetails(false);

    try {
      const token = localStorage.getItem('token');
      const res = await fetch(`${CONFIG.API_BASE_URL}/shipments/unload-tote`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          toteCode: target.toteCode,
          shipmentId: target.shipmentId,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        setError(json.message || WAREHOUSE_UNKNOWN_ERROR_MSG);
        setErrorDetails(json.details || null);
        return;
      }

      const data = json.data || {};
      stopModalCamera();
      onSuccess({
        message: json.message || data.message || `Đã gỡ sọt ${target.shortCode} khỏi xe.`,
        shipmentId: target.shipmentId,
        shipmentCancelled: Boolean(data.shipmentCancelled || data.remainingToteCount === 0),
        remainingToteCount: Number(data.remainingToteCount ?? 0),
        loadSummary: data.loadSummary ?? null,
      });
    } catch {
      setError(WAREHOUSE_CONNECTION_ERROR_MSG);
      setErrorDetails(null);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl max-w-lg w-full border border-slate-200 shadow-2xl overflow-hidden">
        <div className="bg-red-50 border-b border-red-200 px-5 py-4 flex items-center justify-between">
          <div className="flex items-center gap-2.5 text-red-900">
            <AlertTriangle size={20} className="text-red-600 shrink-0" />
            <div>
              <h3 className="font-extrabold text-sm">
                Quét QR xác nhận gỡ sọt {target.shortCode} khỏi xe
              </h3>
              <p className="text-[11px] font-mono text-red-700">
                Chuyến {target.shipmentCode}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={() => {
              stopModalCamera();
              onClose();
            }}
            className="text-red-700 hover:text-red-950 cursor-pointer disabled:opacity-50"
          >
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleConfirm} className="p-5 space-y-4 text-xs text-slate-700">
          {target.isLastTote && (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-amber-900 font-semibold leading-relaxed">
              Đây là sọt duy nhất trên chuyến{' '}
              <span className="font-mono font-bold">{target.shipmentCode}</span>. Sau khi gỡ, chuyến tạm này sẽ được hủy để tài xế quét lại đúng sọt đầu tiên.
            </div>
          )}

          {/* Step 1: Isolated QR Scan Input */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label className="font-extrabold text-slate-800 uppercase text-[11px]">
                1. Quét mã QR dán trên sọt cần gỡ:
              </label>
              <button
                type="button"
                onClick={() => (isCameraOpen ? stopModalCamera() : startModalCamera())}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold flex items-center gap-1 border cursor-pointer transition ${
                  isCameraOpen
                    ? 'bg-red-600 text-white border-red-600'
                    : 'bg-slate-100 hover:bg-slate-200 text-slate-700 border-slate-300'
                }`}
              >
                {isCameraOpen ? <CameraOff size={12} /> : <Camera size={12} />}
                {isCameraOpen ? 'Tắt camera' : 'Camera QR'}
              </button>
            </div>

            {isCameraOpen && (
              <div className="rounded-xl overflow-hidden bg-slate-950 border border-slate-800">
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  className="w-full h-44 object-cover"
                />
              </div>
            )}

            <div className="relative">
              <input
                ref={inputRef}
                type="text"
                value={scannedCode}
                onChange={(e) => {
                  setScannedCode(e.target.value);
                  setError(null);
                }}
                placeholder={`Quét mã QR sọt ${target.shortCode} (${target.toteCode})`}
                className={`w-full pl-9 pr-3 py-2.5 rounded-xl border-2 font-mono font-bold text-xs outline-none transition ${
                  isQrMatched
                    ? 'border-emerald-500 bg-emerald-50/50 text-emerald-900'
                    : hasInput
                      ? 'border-red-400 bg-red-50/50 text-red-900'
                      : 'border-slate-300 bg-slate-50 focus:border-[#bc0100] focus:bg-white text-slate-900'
                }`}
                autoComplete="off"
              />
              <QrCode
                size={16}
                className={`absolute left-3 top-1/2 -translate-y-1/2 ${
                  isQrMatched ? 'text-emerald-600' : 'text-slate-400'
                }`}
              />
            </div>

            {isQrMatched ? (
              <p className="text-[11px] font-bold text-emerald-700 flex items-center gap-1.5">
                <CheckCircle2 size={14} className="shrink-0" />
                Đã khớp mã QR sọt {target.shortCode}.
              </p>
            ) : hasInput ? (
              <p className="text-[11px] font-bold text-red-600 flex items-center gap-1.5">
                <ShieldAlert size={14} className="shrink-0" />
                Mã QR vừa quét không khớp với sọt {target.shortCode}. Vui lòng quét đúng tem QR trên sọt cần gỡ.
              </p>
            ) : (
              <p className="text-[11px] text-slate-500">
                Yêu cầu hạ sọt xuống khỏi thùng xe trước khi quét mã QR để tránh nhầm lẫn.
              </p>
            )}
          </div>

          {/* Step 2: Physical Confirmation Checkbox */}
          <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={confirmedPhysicalUnload}
              onChange={(e) => setConfirmedPhysicalUnload(e.target.checked)}
              className="mt-0.5 w-4 h-4 accent-[#bc0100] cursor-pointer shrink-0"
            />
            <span className="font-semibold text-slate-800 leading-relaxed">
              2. Tôi xác nhận sọt <span className="font-mono font-black">{target.shortCode}</span> đã được khiêng xuống khỏi thùng xe tải và đặt lại tại khu vực kho.
            </span>
          </label>

          {error && (
            <div className="p-3 bg-red-50 border border-red-300 rounded-xl text-red-800 space-y-1">
              <div className="flex items-start gap-1.5 font-bold">
                <ShieldAlert size={15} className="text-red-600 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
              {errorDetails && (
                <div>
                  <button
                    type="button"
                    onClick={() => setShowErrorDetails((v) => !v)}
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-red-700 hover:text-red-900 cursor-pointer"
                  >
                    {showErrorDetails ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    Xem chi tiết
                  </button>
                  {showErrorDetails && (
                    <p className="mt-1 text-[11px] bg-white p-2 rounded border border-red-200">
                      {errorDetails}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="flex justify-end gap-2.5 pt-2 border-t border-slate-100">
            <button
              type="button"
              disabled={submitting}
              onClick={() => {
                stopModalCamera();
                onClose();
              }}
              className="px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-bold text-xs cursor-pointer disabled:opacity-50"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={!canConfirm}
              className="px-5 py-2.5 rounded-xl bg-[#bc0100] hover:bg-red-700 disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed text-white font-black text-xs shadow cursor-pointer flex items-center gap-1.5 transition"
            >
              {submitting ? <RefreshCw size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}
              Xác nhận gỡ sọt
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default UnloadToteModal;
