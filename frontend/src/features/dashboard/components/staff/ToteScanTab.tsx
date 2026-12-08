import React, { useState, useRef, useEffect, useCallback } from 'react';
import jsQR from 'jsqr';
import {
  QrCode,
  CheckCircle2,
  Building2,
  Layers,
  RefreshCw,
  History,
  Truck,
  Sparkles,
  Camera,
  CameraOff,
  AlertTriangle,
  Scale,
  Box,
  Snowflake,
  ShieldAlert,
  Search,
  X,
} from 'lucide-react';
import { CONFIG } from '../../../../config';
import { normalizeStorageType, STORAGE_TYPE_THEME } from './zone-sorting/warehouseFeedback';

interface ScanHistoryItem {
  id: string;
  code: string;
  type: 'SHIPMENT' | 'ORDER' | 'THÙNG HÀNG' | 'SỌT HÀNG';
  status: string;
  orderCount?: number;
  scannedAt: string;
  message: string;
}

interface ShipmentLoadSummaryData {
  shipmentId: string;
  shipmentCode: string;
  status: string;
  routeId: string | null;
  routeCode: string | null;
  vehicle: {
    id: string;
    vehicleCode: string;
    plateNumber: string;
    maxWeightKg: number | null;
    maxVolumeM3: number | null;
    isRefrigerated: boolean;
    vehicleTypeName: string | null;
  } | null;
  toteCount: number;
  totes: Array<{
    toteId: string;
    toteCode: string;
    shortCode: string;
    storageType: string;
    storageTypeLabel: string;
    status: string;
    isLegacy: boolean;
    goodsWeightKg: number;
    tareWeightKg: number;
    grossWeightKg: number;
    volumeM3: number;
  }>;
  evaluation: {
    status: 'UNDERLOADED' | 'OK' | 'OVERLOADED' | 'UNCONFIGURED';
    totalGoodsWeightKg: number;
    totalTareWeightKg: number;
    totalLoadedWeightKg: number;
    totalLoadedVolumeM3: number;
    vehicleMaxWeightKg: number | null;
    vehicleMaxVolumeM3: number | null;
    weightRatio: number | null;
    volumeRatio: number | null;
    minLoadRatio: number;
    bulkyVolumeRatio: number;
    missingWeightToMinKg: number;
    isUnderloaded: boolean;
    isOverloaded: boolean;
    isBulkyFullVolume: boolean;
    requiresUnderloadConfirm: boolean;
    warnings: string[];
    blockingErrors: string[];
    suggestedSmallerVehicle: {
      vehicleId: string;
      vehicleCode: string;
      plateNumber: string;
      maxWeightKg: number;
      maxVolumeM3: number | null;
      projectedWeightRatio: number;
    } | null;
    loadingOrder: Array<{
      loadSequence: number;
      toteId: string;
      toteCode: string;
      shortCode: string;
      storageType: string;
      grossWeightKg: number;
      deliveryStopSequence: number | null;
      destinationName: string | null;
      positionHint: string;
    }>;
  };
}

const BLOCK_ERROR_TITLES: Record<string, string> = {
  TRUCK_LOAD_BLOCKED: 'Chặn xuất xe do vi phạm an toàn tải trọng / khoang lạnh',
  REFRIGERATION_REQUIRED: 'Yêu cầu xe đông lạnh',
  OVERWEIGHT: 'Vượt quá 100% tải trọng xe',
  OVERVOLUME: 'Vượt quá 100% thể tích thùng xe',
  TOTE_NOT_SEALED: 'Sọt hàng chưa đóng niêm phong',
  TOTE_ALREADY_LOADED: 'Sọt hàng đã được bốc lên xe trước đó',
};

export const ToteScanTab: React.FC = () => {
  const [scanCode, setScanCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [activeTab, setActiveTab] = useState<'AT_HUB' | 'ARRIVED_DEST_FACILITY' | 'IN_TRANSIT'>('IN_TRANSIT');
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [dispatchWarnings, setDispatchWarnings] = useState<string[]>([]);
  const [lastScannedResult, setLastScannedResult] = useState<any | null>(null);
  const [scanHistory, setScanHistory] = useState<ScanHistoryItem[]>([]);

  // Truck Load Summary & Underload Confirmation Modal state
  const [loadSummary, setLoadSummary] = useState<ShipmentLoadSummaryData | null>(null);
  const [loadSummaryLoading, setLoadSummaryLoading] = useState(false);
  const [pendingUnderloadConfirm, setPendingUnderloadConfirm] = useState<{
    code: string;
    message: string;
    loadSummary: ShipmentLoadSummaryData;
  } | null>(null);

  // Camera State
  const [isCameraActive, setIsCameraActive] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const stopCamera = useCallback(() => {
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
    setIsCameraActive(false);
  }, []);

  const startCamera = async () => {
    try {
      setError(null);
      setErrorCode(null);
      setIsCameraActive(true);
      const stream = await navigator.mediaDevices.getUserMedia({ video: true });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.play().catch(() => {});
      }
    } catch {
      setError('Không thể truy cập camera máy tính/điện thoại. Vui lòng cấp quyền truy cập camera!');
      stopCamera();
    }
  };

  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, [stopCamera]);

  const fetchScanHistory = useCallback(async () => {
    try {
      const token = localStorage.getItem('token');
      if (!token) return;
      const res = await fetch(`${CONFIG.API_BASE_URL}/orders/sorting-history`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (data.success && Array.isArray(data.data) && data.data.length > 0) {
        const toteScans = data.data.filter(
          (item: any) =>
            item.type === 'SHIPMENT' ||
            item.type === 'TOTE' ||
            (item.code && (item.code.startsWith('TOTE-') || item.code.startsWith('RT-') || item.code.startsWith('SHP-')))
        );
        if (toteScans.length > 0) {
          setScanHistory(toteScans);
        }
      }
    } catch {
      // Ignore history fetch errors
    }
  }, []);

  useEffect(() => {
    fetchScanHistory();
  }, [fetchScanHistory]);

  useEffect(() => {
    if (isCameraActive && streamRef.current && videoRef.current) {
      videoRef.current.srcObject = streamRef.current;
      videoRef.current.play().catch(() => {});
    }
  }, [isCameraActive]);

  const fetchShipmentLoadSummary = useCallback(async (idOrCode: string) => {
    const clean = idOrCode.trim();
    if (!clean || clean.toUpperCase().startsWith('ORD-')) return null;

    setLoadSummaryLoading(true);
    try {
      const token = localStorage.getItem('token');
      const res = await fetch(
        `${CONFIG.API_BASE_URL}/shipments/${encodeURIComponent(clean)}/load-summary`,
        {
          headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        }
      );
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.success && json.data) {
        setLoadSummary(json.data);
        return json.data as ShipmentLoadSummaryData;
      }
      if (!res.ok) {
        setError(json.message || `Không tìm thấy thông tin tải trọng cho chuyến [${clean}].`);
        setErrorCode(json.errorCode || null);
      }
      return null;
    } catch {
      setError('Lỗi kết nối khi tra cứu tải trọng xe.');
      return null;
    } finally {
      setLoadSummaryLoading(false);
    }
  }, []);

  const lastScannedCodeRef = useRef<string>('');
  const lastScanTimeRef = useRef<number>(0);
  const lastSubmittedCodeRef = useRef<string>('');
  const lastSubmittedTimeRef = useRef<number>(0);

  const performScanSubmission = useCallback(
    async (codeToSubmit: string, confirmUnderloadOverride?: boolean) => {
      const cleanCode = codeToSubmit.trim();
      if (!cleanCode) {
        setError('Vui lòng nhập hoặc quét mã Chuyến xe / Mã Sọt hàng / Mã đơn hàng');
        setErrorCode(null);
        return;
      }

      const now = Date.now();
      if (
        confirmUnderloadOverride === undefined &&
        cleanCode === lastSubmittedCodeRef.current &&
        now - lastSubmittedTimeRef.current < 4000
      ) {
        return;
      }
      lastSubmittedCodeRef.current = cleanCode;
      lastSubmittedTimeRef.current = now;

      setLoading(true);
      setError(null);
      setErrorCode(null);
      setSuccessMsg(null);
      setDispatchWarnings([]);

      try {
        const token = localStorage.getItem('token');
        const headers = {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        };

        const isOrder = cleanCode.toUpperCase().startsWith('ORD-');

        if (isOrder) {
          const targetStatus =
            activeTab === 'ARRIVED_DEST_FACILITY' ? 'ARRIVED_DEST_FACILITY' : 'ARRIVED_ORIGIN_FACILITY';
          const response = await fetch(`${CONFIG.API_BASE_URL}/orders/${encodeURIComponent(cleanCode)}/status`, {
            method: 'PUT',
            headers,
            body: JSON.stringify({
              status: targetStatus,
              reason: `Nhân viên quét mã bưu kiện xác nhận nhập kho thành công (${targetStatus})`,
            }),
          });

          const res = await response.json().catch(() => ({}));

          if (response.ok && res.success) {
            setSuccessMsg(`Đã cập nhật đơn hàng [${cleanCode}] sang trạng thái ĐÃ LƯU KHO BƯU CỤC!`);
            setLastScannedResult({
              code: cleanCode,
              type: 'ORDER',
              status: targetStatus,
              statusLabel: 'ĐÃ LƯU KHO BƯU CỤC',
              details: res.data,
            });
            setScanHistory((prev) => [
              {
                id: Date.now().toString(),
                code: cleanCode,
                type: 'ORDER',
                status: targetStatus,
                orderCount: 1,
                scannedAt: new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }),
                message: `Cập nhật đơn ${cleanCode} sang ĐÃ LƯU KHO BƯU CỤC`,
              },
              ...prev.filter((i) => i.code !== cleanCode),
            ]);
            setScanCode('');
            fetchScanHistory();
          } else {
            setErrorCode(res.errorCode || null);
            setError(res.message || 'Cập nhật trạng thái đơn hàng không thành công');
          }
          return;
        }

        const targetShipmentStatus = activeTab === 'IN_TRANSIT' ? 'IN_TRANSIT' : 'AT_HUB';
        // Web Kho ALWAYS sends explicit `confirmUnderload` when dispatching IN_TRANSIT (false first, true after user confirms 409 modal)
        const requestBody: Record<string, any> = {
          status: targetShipmentStatus,
          notes: `Nhân viên kho quét Chuyến/Thùng ${cleanCode} xác nhận ${activeTab === 'IN_TRANSIT' ? 'xuất kho' : 'nhập kho'}`,
        };
        if (targetShipmentStatus === 'IN_TRANSIT') {
          requestBody.confirmUnderload = confirmUnderloadOverride === true;
        }

        const response = await fetch(
          `${CONFIG.API_BASE_URL}/shipments/${encodeURIComponent(cleanCode)}/status`,
          {
            method: 'PATCH',
            headers,
            body: JSON.stringify(requestBody),
          }
        );

        const res = await response.json().catch(() => ({}));

        // HTTP 409 UNDERLOAD_CONFIRM_REQUIRED -> open confirmation modal with live load summary
        if (response.status === 409 && res.errorCode === 'UNDERLOAD_CONFIRM_REQUIRED') {
          const summaryData: ShipmentLoadSummaryData | null = res.data || null;
          if (summaryData) {
            setLoadSummary(summaryData);
            setPendingUnderloadConfirm({
              code: cleanCode,
              message: res.message || 'Xe chưa đủ 80% tải trọng.',
              loadSummary: summaryData,
            });
          } else {
            setError(res.message || 'Xe chưa đủ tải trọng tối thiểu, cần xác nhận trước khi xuất xe.');
            setErrorCode('UNDERLOAD_CONFIRM_REQUIRED');
          }
          return;
        }

        if (response.ok && res.success) {
          setPendingUnderloadConfirm(null);
          if (res.data?.loadSummary) {
            setLoadSummary(res.data.loadSummary);
          } else {
            fetchShipmentLoadSummary(res.data?.id || cleanCode);
          }

          const warningsList: string[] = Array.isArray(res.data?.warnings) ? res.data.warnings : [];
          setDispatchWarnings(warningsList);

          setSuccessMsg(
            activeTab === 'IN_TRANSIT'
              ? `Đã xác nhận XUẤT BẾN chuyến [${res.data?.shipmentCode || cleanCode}] thành công!`
              : `Đã xác nhận NHẬP KHO chuyến [${res.data?.shipmentCode || cleanCode}] thành công!`
          );
          setLastScannedResult({
            code: res.data?.shipmentCode || cleanCode,
            type: 'SHIPMENT',
            status: targetShipmentStatus,
            statusLabel: activeTab === 'IN_TRANSIT' ? 'ĐANG TRUNG CHUYỂN GIỮA KHO' : 'ĐÃ LƯU KHO BƯU CỤC',
            details: res.data,
          });

          const pkgCount =
            res.data?.shipmentPackages?.length ||
            res.data?.packages?.length ||
            res.data?.packageCount ||
            res.data?.loadSummary?.toteCount ||
            1;
          setScanHistory((prev) => [
            {
              id: Date.now().toString(),
              code: res.data?.shipmentCode || cleanCode,
              type: 'THÙNG HÀNG',
              status: targetShipmentStatus,
              orderCount: pkgCount,
              scannedAt: new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }),
              message: `Xác nhận ${activeTab === 'IN_TRANSIT' ? 'Xuất kho' : 'Nhập kho'} chuyến ${res.data?.shipmentCode || cleanCode}`,
            },
            ...prev.filter((i) => i.code !== (res.data?.shipmentCode || cleanCode)),
          ]);
          setScanCode('');
        } else {
          setErrorCode(res.errorCode || null);
          setError(res.message || 'Cập nhật trạng thái chuyến xe không thành công');
          // Refresh load summary so staff sees exact blocking reason visually
          fetchShipmentLoadSummary(cleanCode);
        }
      } catch (err: any) {
        setErrorCode(null);
        setError(err?.message || 'Lỗi kết nối khi cập nhật trạng thái chuyến xe / sọt hàng');
      } finally {
        setLoading(false);
      }
    },
    [activeTab, fetchScanHistory, fetchShipmentLoadSummary]
  );

  // Automatic Continuous Camera Barcode & QR Detector Engine
  useEffect(() => {
    if (!isCameraActive) return;

    let intervalId: ReturnType<typeof setInterval>;
    let detector: any = null;

    if ('BarcodeDetector' in window) {
      try {
        detector = new (window as any).BarcodeDetector({
          formats: ['qr_code', 'code_128', 'code_39', 'ean_13', 'upc_a', 'data_matrix', 'pdf417'],
        });
      } catch {
        // Fallback to jsQR
      }
    }

    const canvasElement = document.createElement('canvas');
    const canvasCtx = canvasElement.getContext('2d', { willReadFrequently: true });

    const processFrame = async () => {
      if (!videoRef.current || videoRef.current.readyState < 2) return;
      const video = videoRef.current;
      let detectedValue = '';

      if (canvasCtx) {
        const width = video.videoWidth || 640;
        const height = video.videoHeight || 480;
        canvasElement.width = width;
        canvasElement.height = height;
        canvasCtx.drawImage(video, 0, 0, width, height);

        const imageData = canvasCtx.getImageData(0, 0, width, height);
        const qrCode = jsQR(imageData.data, imageData.width, imageData.height, {
          inversionAttempts: 'dontInvert',
        });

        if (qrCode?.data?.trim()) {
          detectedValue = qrCode.data.trim();
        }
      }

      if (!detectedValue && detector) {
        try {
          const barcodes = await detector.detect(video).catch(() => []);
          if (barcodes?.[0]?.rawValue) {
            detectedValue = barcodes[0].rawValue.trim();
          }
        } catch {
          // ignore
        }
      }

      if (detectedValue) {
        const now = Date.now();
        const isSameCode = detectedValue === lastScannedCodeRef.current;
        const cooldownMs = isSameCode ? 10000 : 1200;

        if (now - lastScanTimeRef.current > cooldownMs) {
          lastScannedCodeRef.current = detectedValue;
          lastScanTimeRef.current = now;
          setScanCode(detectedValue);
          performScanSubmission(detectedValue);
        }
      }
    };

    intervalId = setInterval(processFrame, 150);
    return () => clearInterval(intervalId);
  }, [isCameraActive, performScanSubmission]);

  const handleScanSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    performScanSubmission(scanCode);
  };

  const handleConfirmUnderloadDispatch = async () => {
    if (!pendingUnderloadConfirm) return;
    const code = pendingUnderloadConfirm.code;
    setPendingUnderloadConfirm(null);
    await performScanSubmission(code, true);
  };

  const evalData = loadSummary?.evaluation;
  const weightPct =
    evalData?.weightRatio !== null && evalData?.weightRatio !== undefined
      ? Math.round(evalData.weightRatio * 100)
      : null;
  const volumePct =
    evalData?.volumeRatio !== null && evalData?.volumeRatio !== undefined
      ? Math.round(evalData.volumeRatio * 100)
      : null;
  const minLoadPct = evalData ? Math.round(evalData.minLoadRatio * 100) : 80;

  return (
    <div className="space-y-6">
      {/* Underload Confirmation Modal (HTTP 409 UNDERLOAD_CONFIRM_REQUIRED) */}
      {pendingUnderloadConfirm && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in">
          <div className="bg-white w-full max-w-lg rounded-2xl shadow-2xl border border-amber-300 overflow-hidden">
            <div className="bg-amber-500 p-4 text-slate-950 flex items-center justify-between">
              <div className="flex items-center gap-2 font-black text-sm uppercase tracking-wide">
                <AlertTriangle size={20} />
                Xác nhận xuất xe chưa đủ tải trọng
              </div>
              <button
                type="button"
                onClick={() => setPendingUnderloadConfirm(null)}
                className="p-1 rounded-lg hover:bg-black/10 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-5 space-y-4">
              {(() => {
                const ev = pendingUnderloadConfirm.loadSummary.evaluation;
                const pct = ev.weightRatio !== null ? Math.round(ev.weightRatio * 100) : 0;
                return (
                  <>
                    <div className="p-4 bg-red-50 border border-red-200 rounded-xl space-y-1.5">
                      <p className="text-sm font-black text-red-800">
                        Xe mới đạt {pct}% tải, thiếu ~{ev.missingWeightToMinKg} kg. Vẫn xuất xe?
                      </p>
                      <p className="text-xs text-red-700 leading-relaxed">
                        {pendingUnderloadConfirm.message}
                      </p>
                    </div>

                    <div className="grid grid-cols-2 gap-3 text-xs">
                      <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
                        <span className="text-[10px] font-bold text-slate-400 uppercase block">Tải hiện tại</span>
                        <strong className="font-mono text-sm text-slate-900">
                          {ev.totalLoadedWeightKg} / {ev.vehicleMaxWeightKg ?? '—'} kg ({pct}%)
                        </strong>
                      </div>
                      <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
                        <span className="text-[10px] font-bold text-slate-400 uppercase block">Thể tích phủ bì</span>
                        <strong className="font-mono text-sm text-slate-900">
                          {ev.totalLoadedVolumeM3} / {ev.vehicleMaxVolumeM3 ?? '—'} m³
                          {ev.volumeRatio !== null ? ` (${Math.round(ev.volumeRatio * 100)}%)` : ''}
                        </strong>
                      </div>
                    </div>

                    {ev.isBulkyFullVolume && (
                      <div className="p-3 bg-amber-50 border border-amber-300 rounded-xl text-xs font-bold text-amber-900 flex items-center gap-2">
                        <Box size={16} className="text-amber-600 shrink-0" />
                        <span>Hàng cồng kềnh — xe đã đầy thể tích dù tải trọng chưa đạt {Math.round(ev.minLoadRatio * 100)}%.</span>
                      </div>
                    )}

                    {ev.suggestedSmallerVehicle && (
                      <div className="p-3 bg-sky-50 border border-sky-200 rounded-xl text-xs text-sky-900 space-y-0.5">
                        <div className="font-extrabold">Gợi ý đổi sang xe nhỏ hơn đang rảnh tại kho:</div>
                        <div className="font-mono font-bold">
                          {ev.suggestedSmallerVehicle.plateNumber} ({ev.suggestedSmallerVehicle.maxWeightKg} kg — đạt{' '}
                          {Math.round(ev.suggestedSmallerVehicle.projectedWeightRatio * 100)}% tải)
                        </div>
                      </div>
                    )}
                  </>
                );
              })()}

              <div className="flex flex-col sm:flex-row justify-end gap-2.5 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setPendingUnderloadConfirm(null)}
                  className="px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-bold text-xs cursor-pointer"
                >
                  Hủy — Gom thêm sọt
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={handleConfirmUnderloadDispatch}
                  className="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 font-black text-xs shadow cursor-pointer flex items-center justify-center gap-1.5"
                >
                  <Truck size={15} />
                  Xác nhận vẫn xuất xe
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Header Banner */}
      <div className="bg-slate-900 rounded-2xl p-5 md:p-6 text-white shadow-xl relative overflow-hidden border border-slate-800">
        <div className="absolute -right-6 -bottom-6 w-48 h-48 bg-red-600/10 rounded-full blur-2xl"></div>
        <div className="relative z-10 flex flex-col md:flex-row justify-between md:items-center gap-4">
          <div>
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-red-500/20 border border-red-500/30 text-red-400 text-xs font-bold uppercase tracking-wider mb-2">
              <QrCode size={14} />
              Xuất / Nhập Chuyến Xe & Kiểm Soát Tải Trọng 80%
            </div>
            <h2 className="text-xl md:text-2xl font-extrabold tracking-tight">
              Quét Nhập / Xuất Chuyến Xe Trung Chuyển
            </h2>
            <p className="text-slate-400 text-xs mt-1">
              Kiểm tra tải trọng (hàng + vỏ sọt), thể tích phủ bì thùng xe, thứ tự xếp sọt và xác nhận xuất bến an toàn.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => (isCameraActive ? stopCamera() : startCamera())}
              className={`px-4 py-2.5 rounded-xl text-xs font-bold transition flex items-center gap-2 border shadow-sm cursor-pointer ${
                isCameraActive
                  ? 'bg-red-600 hover:bg-red-700 text-white border-red-500'
                  : 'bg-slate-800 hover:bg-slate-700 text-white border-slate-700'
              }`}
            >
              {isCameraActive ? <CameraOff size={16} /> : <Camera size={16} />}
              {isCameraActive ? 'Tắt Camera Quét' : 'Bật Camera Quét Live'}
            </button>
          </div>
        </div>
      </div>

      {/* Live Camera Viewfinder */}
      {isCameraActive && (
        <div className="bg-slate-950 rounded-2xl p-5 border-2 border-red-500/40 shadow-2xl relative space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-red-400 text-xs font-bold uppercase">
              <Camera size={16} className="animate-pulse" />
              Camera Quét Mã Chuyến Xe
            </div>
            <button
              type="button"
              onClick={stopCamera}
              className="text-slate-400 hover:text-white text-xs font-bold underline cursor-pointer"
            >
              Đóng Camera
            </button>
          </div>
          <div className="relative w-full max-w-md mx-auto aspect-video bg-black rounded-xl overflow-hidden border border-slate-800 flex items-center justify-center">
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
            <div className="absolute inset-0 border-2 border-red-500/60 rounded-xl pointer-events-none flex items-center justify-center">
              <div className="w-48 h-32 border-2 border-dashed border-red-400 rounded-lg animate-pulse"></div>
            </div>
          </div>
        </div>
      )}

      {/* Main Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-6">
          {/* Scanner Form Card */}
          <div className="bg-white rounded-2xl p-5 md:p-6 border border-slate-200 shadow-sm space-y-5">
            {/* Stage Selector Tabs */}
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 pb-4">
              <span className="text-xs font-bold text-slate-500 uppercase tracking-wider mr-1">Chế độ:</span>
              <button
                type="button"
                onClick={() => setActiveTab('IN_TRANSIT')}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                  activeTab === 'IN_TRANSIT'
                    ? 'bg-amber-50 text-amber-800 border border-amber-300 shadow-xs'
                    : 'text-slate-600 hover:bg-slate-50'
                }`}
              >
                <Truck size={14} />
                Xuất Kho Trung Chuyển (In Transit)
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('AT_HUB')}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                  activeTab === 'AT_HUB'
                    ? 'bg-red-50 text-[#bc0100] border border-red-200 shadow-xs'
                    : 'text-slate-600 hover:bg-slate-50'
                }`}
              >
                <Building2 size={14} />
                Nhập Kho Gốc (Origin Hub)
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('ARRIVED_DEST_FACILITY')}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                  activeTab === 'ARRIVED_DEST_FACILITY'
                    ? 'bg-blue-50 text-blue-700 border border-blue-200 shadow-xs'
                    : 'text-slate-600 hover:bg-slate-50'
                }`}
              >
                <Layers size={14} />
                Nhập Kho Đích (Destination Hub)
              </button>
            </div>

            {/* Input Form */}
            <form onSubmit={handleScanSubmit} className="space-y-3">
              <label className="block text-xs font-bold text-slate-700 uppercase">
                Quét Barcode / Nhập Mã Chuyến Xe Trung Chuyển (`SHP-...` / `RT-...` / Mã Sọt):
              </label>
              <div className="flex flex-col sm:flex-row gap-2.5">
                <div className="relative flex-1">
                  <input
                    type="text"
                    value={scanCode}
                    onChange={(e) => setScanCode(e.target.value)}
                    placeholder="VD: SHP-LH-20260001 hoặc RT-LH-..."
                    className="w-full pl-11 pr-4 py-3 bg-slate-50 border-2 border-slate-200 focus:border-[#bc0100] focus:bg-white rounded-xl font-mono font-bold text-sm text-slate-900 shadow-inner transition outline-none"
                    autoFocus
                  />
                  <div className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400">
                    <QrCode size={20} />
                  </div>
                </div>

                <button
                  type="button"
                  disabled={loadSummaryLoading || !scanCode.trim()}
                  onClick={() => fetchShipmentLoadSummary(scanCode)}
                  className="px-4 py-3 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
                >
                  {loadSummaryLoading ? <RefreshCw size={14} className="animate-spin" /> : <Search size={14} />}
                  Kiểm tra tải xe
                </button>

                <button
                  type="submit"
                  disabled={loading || !scanCode.trim()}
                  className="px-5 py-3 bg-[#bc0100] hover:bg-red-700 disabled:opacity-50 text-white rounded-xl text-xs font-black transition shadow flex items-center justify-center gap-2 cursor-pointer shrink-0"
                >
                  {loading ? <RefreshCw size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}
                  {activeTab === 'IN_TRANSIT' ? 'XUẤT CHUYẾN XE' : 'XÁC NHẬN NHẬP KHO'}
                </button>
              </div>
            </form>

            {/* Hard Blocking / Error Alert */}
            {error && (
              <div className="p-4 bg-red-50 border-2 border-red-300 rounded-xl text-red-800 text-xs space-y-1 shadow-xs">
                <div className="flex items-center gap-2 font-black uppercase tracking-wide text-red-700">
                  <ShieldAlert size={18} className="shrink-0" />
                  <span>
                    {errorCode && BLOCK_ERROR_TITLES[errorCode]
                      ? BLOCK_ERROR_TITLES[errorCode]
                      : 'Không thể thực hiện thao tác'}
                  </span>
                  {errorCode && (
                    <span className="ml-auto font-mono text-[10px] px-2 py-0.5 rounded bg-red-200/80 text-red-900">
                      {errorCode}
                    </span>
                  )}
                </div>
                <p className="font-semibold leading-relaxed">{error}</p>
              </div>
            )}

            {/* Success & Dispatch Warnings */}
            {successMsg && (
              <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-800 text-xs font-semibold space-y-2 shadow-xs">
                <div className="flex items-center gap-2">
                  <CheckCircle2 size={18} className="shrink-0 text-emerald-600" />
                  <span>{successMsg}</span>
                </div>
                {dispatchWarnings.length > 0 && (
                  <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-lg text-amber-900 space-y-1">
                    {dispatchWarnings.map((w, i) => (
                      <div key={i} className="flex items-start gap-1.5">
                        <AlertTriangle size={13} className="text-amber-600 shrink-0 mt-0.5" />
                        <span>{w}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Truck Load Summary Panel (from GET /shipments/:id/load-summary) */}
            {loadSummary && evalData && (
              <div className="bg-slate-900 rounded-2xl p-5 text-white border border-slate-800 space-y-4 shadow-lg animate-fade-in">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
                  <div className="flex items-center gap-2.5">
                    <Truck size={20} className="text-amber-400" />
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="font-mono font-black text-sm text-white">
                          {loadSummary.shipmentCode}
                        </h3>
                        {loadSummary.vehicle ? (
                          <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-amber-300">
                            {loadSummary.vehicle.plateNumber}
                          </span>
                        ) : (
                          <span className="text-[11px] text-slate-400">Chưa gán xe</span>
                        )}
                        {loadSummary.vehicle && (
                          <span
                            className={`inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded border ${
                              loadSummary.vehicle.isRefrigerated
                                ? 'bg-sky-500/20 text-sky-200 border-sky-400/50'
                                : 'bg-slate-700 text-slate-300 border-slate-600'
                            }`}
                          >
                            {loadSummary.vehicle.isRefrigerated ? (
                              <>
                                <Snowflake size={11} /> Xe đông lạnh
                              </>
                            ) : (
                              'Xe thường'
                            )}
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        {loadSummary.toteCount} sọt trên xe · Trạng thái chuyến: {loadSummary.status}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => fetchShipmentLoadSummary(loadSummary.shipmentId)}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <RefreshCw size={12} className={loadSummaryLoading ? 'animate-spin' : ''} />
                    Cập nhật
                  </button>
                </div>

                {/* Weight & Volume Progress Bars */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Weight Bar: Red <80% or >100%, Green 80-100% */}
                  <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold text-slate-300 flex items-center gap-1.5">
                        <Scale size={14} className="text-amber-400" />
                        Tải trọng xe (Hàng + Vỏ sọt)
                      </span>
                      <span
                        className={`font-mono font-black text-sm ${
                          weightPct === null
                            ? 'text-slate-400'
                            : weightPct < minLoadPct || weightPct > 100
                              ? 'text-red-400'
                              : 'text-emerald-400'
                        }`}
                      >
                        {weightPct !== null ? `${weightPct}%` : 'Chưa khai báo'}
                      </span>
                    </div>
                    <div className="w-full h-3 bg-slate-800 rounded-full overflow-hidden">
                      <div
                        className={`h-full transition-all ${
                          weightPct === null
                            ? 'bg-slate-600'
                            : weightPct < minLoadPct || weightPct > 100
                              ? 'bg-red-500'
                              : 'bg-emerald-500'
                        }`}
                        style={{ width: `${Math.min(100, weightPct ?? 0)}%` }}
                      />
                    </div>
                    <div className="flex flex-wrap items-center justify-between text-[11px] text-slate-400 font-mono">
                      <span>
                        {evalData.totalLoadedWeightKg} / {evalData.vehicleMaxWeightKg ?? '—'} kg
                        <span className="text-slate-500">
                          {' '}
                          ({evalData.totalGoodsWeightKg} hàng + {evalData.totalTareWeightKg} vỏ)
                        </span>
                      </span>
                    </div>
                    {evalData.isUnderloaded && evalData.missingWeightToMinKg > 0 && (
                      <div className="text-xs font-extrabold text-red-300 bg-red-950/70 border border-red-500/40 px-2.5 py-1.5 rounded-lg">
                        Còn thiếu ~{evalData.missingWeightToMinKg} kg để đạt ngưỡng {minLoadPct}%
                      </div>
                    )}
                  </div>

                  {/* Volume Bar */}
                  <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold text-slate-300 flex items-center gap-1.5">
                        <Box size={14} className="text-sky-400" />
                        Thể tích phủ bì sọt trên xe
                      </span>
                      <span
                        className={`font-mono font-black text-sm ${
                          volumePct === null
                            ? 'text-slate-400'
                            : volumePct > 100
                              ? 'text-red-400'
                              : volumePct >= Math.round(evalData.bulkyVolumeRatio * 100)
                                ? 'text-amber-400'
                                : 'text-sky-300'
                        }`}
                      >
                        {volumePct !== null ? `${volumePct}%` : 'Chưa khai báo'}
                      </span>
                    </div>
                    <div className="w-full h-3 bg-slate-800 rounded-full overflow-hidden">
                      <div
                        className={`h-full transition-all ${
                          volumePct === null
                            ? 'bg-slate-600'
                            : volumePct > 100
                              ? 'bg-red-500'
                              : volumePct >= Math.round(evalData.bulkyVolumeRatio * 100)
                                ? 'bg-amber-400'
                                : 'bg-sky-400'
                        }`}
                        style={{ width: `${Math.min(100, volumePct ?? 0)}%` }}
                      />
                    </div>
                    <div className="text-[11px] text-slate-400 font-mono">
                      {evalData.totalLoadedVolumeM3} / {evalData.vehicleMaxVolumeM3 ?? '—'} m³
                    </div>
                    {evalData.isBulkyFullVolume && (
                      <div className="text-xs font-extrabold text-amber-200 bg-amber-950/80 border border-amber-500/50 px-2.5 py-1.5 rounded-lg flex items-center gap-1.5">
                        <AlertTriangle size={13} className="text-amber-400 shrink-0" />
                        Hàng cồng kềnh — xe đã đầy thể tích!
                      </div>
                    )}
                  </div>
                </div>

                {/* Blocking Errors & Warnings */}
                {evalData.blockingErrors.length > 0 && (
                  <div className="p-3 rounded-xl bg-red-950/90 border border-red-500 text-red-200 text-xs font-bold space-y-1">
                    {evalData.blockingErrors.map((b, i) => (
                      <div key={i} className="flex items-start gap-1.5">
                        <ShieldAlert size={14} className="text-red-400 shrink-0 mt-0.5" />
                        <span>{b}</span>
                      </div>
                    ))}
                  </div>
                )}

                {evalData.warnings.length > 0 && (
                  <div className="p-3 rounded-xl bg-amber-950/60 border border-amber-500/40 text-amber-200 text-xs font-semibold space-y-1">
                    {evalData.warnings.map((w, i) => (
                      <div key={i} className="flex items-start gap-1.5">
                        <AlertTriangle size={14} className="text-amber-400 shrink-0 mt-0.5" />
                        <span>{w}</span>
                      </div>
                    ))}
                  </div>
                )}

                {/* Suggested Smaller Vehicle */}
                {evalData.suggestedSmallerVehicle && (
                  <div className="p-3.5 rounded-xl bg-sky-950/70 border border-sky-500/40 text-sky-100 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <span className="text-[10px] font-black uppercase tracking-wider text-sky-300 block">
                        Gợi ý đổi sang xe nhỏ hơn đang rảnh tại kho:
                      </span>
                      <strong className="font-mono text-sm text-white">
                        {evalData.suggestedSmallerVehicle.plateNumber}
                      </strong>{' '}
                      <span className="text-sky-200">
                        (Tải tối đa {evalData.suggestedSmallerVehicle.maxWeightKg} kg → đạt{' '}
                        {Math.round(evalData.suggestedSmallerVehicle.projectedWeightRatio * 100)}% tải)
                      </span>
                    </div>
                  </div>
                )}

                {/* Suggested Loading Order */}
                {evalData.loadingOrder.length > 0 && (
                  <div className="space-y-2 pt-2 border-t border-slate-800">
                    <h4 className="text-xs font-extrabold uppercase tracking-wider text-amber-400">
                      Thứ tự bốc sọt lên xe gợi ý ({evalData.loadingOrder.length} sọt):
                    </h4>
                    <div className="space-y-2 max-h-[240px] overflow-y-auto pr-1">
                      {evalData.loadingOrder.map((item) => {
                        const st = normalizeStorageType(item.storageType);
                        const stTheme = STORAGE_TYPE_THEME[st];
                        return (
                          <div
                            key={item.toteId}
                            className="p-2.5 rounded-xl bg-slate-800/90 border border-slate-700 flex flex-wrap items-center justify-between gap-2 text-xs"
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span className="w-7 h-7 rounded-lg bg-slate-950 text-amber-400 font-mono font-black flex items-center justify-center shrink-0">
                                #{item.loadSequence}
                              </span>
                              <span className={`font-mono font-black text-sm ${stTheme.codeText}`}>
                                {item.shortCode}
                              </span>
                              <span className={`text-[10px] font-bold px-2 py-0.5 rounded border ${stTheme.badgeDark}`}>
                                {stTheme.shortLabel}
                              </span>
                            </div>
                            <div className="flex items-center gap-3 text-[11px] text-slate-300">
                              <span className="font-mono font-bold text-white">{item.grossWeightKg} kg</span>
                              <span className="text-slate-400">{item.positionHint}</span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Last Scanned Preview Card */}
            {lastScannedResult && (
              <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-2">
                  <Sparkles size={16} className="text-emerald-600" />
                  <span className="font-extrabold text-slate-800">
                    Chuyến gần nhất: <span className="font-mono">{lastScannedResult.code}</span>
                  </span>
                </div>
                <span className="px-2.5 py-1 rounded-lg bg-emerald-100 text-emerald-800 font-extrabold text-[11px]">
                  {lastScannedResult.statusLabel}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Scan History */}
        <div className="space-y-6">
          <div className="bg-white rounded-2xl p-6 border border-slate-200 shadow-sm space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-bold text-slate-800 text-sm flex items-center gap-2">
                <History size={16} className="text-[#bc0100]" />
                Lịch Sử Quét Chuyến Xe
              </h3>
              <span className="text-[11px] font-mono font-bold bg-slate-100 text-slate-600 px-2 py-0.5 rounded-full">
                {scanHistory.length} chuyến
              </span>
            </div>

            {scanHistory.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-400">
                Chưa có lịch sử quét chuyến xe trong phiên này.
              </div>
            ) : (
              <div className="space-y-2.5 max-h-[420px] overflow-y-auto pr-1">
                {scanHistory.map((item) => (
                  <button
                    type="button"
                    key={item.id}
                    onClick={() => {
                      setScanCode(item.code);
                      fetchShipmentLoadSummary(item.code);
                    }}
                    className="w-full text-left p-3 bg-slate-50 hover:bg-slate-100 rounded-xl border border-slate-200 transition space-y-1 cursor-pointer"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono font-extrabold text-xs text-slate-900">{item.code}</span>
                      <span className="text-[10px] font-semibold text-slate-400">{item.scannedAt}</span>
                    </div>
                    <p className="text-[11px] text-slate-600 line-clamp-1">{item.message}</p>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default ToteScanTab;
