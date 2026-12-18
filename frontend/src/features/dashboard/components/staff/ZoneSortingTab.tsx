import React, { useState, useRef, useEffect, useCallback } from 'react';
import jsQR from 'jsqr';
import { io, type Socket } from 'socket.io-client';
import {
  Layers,
  QrCode,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  Camera,
  CameraOff,
  Snowflake,
  X,
  AlertTriangle,
  Volume2,
  ChevronDown,
  ChevronRight,
} from 'lucide-react';
import { CONFIG } from '../../../../config';
import { ZoneToteExplorer, type FacilityZoneItem } from './zone-sorting/ZoneToteExplorer';
import { TotePackageDetailModal } from './zone-sorting/TotePackageDetailModal';
import {
  LiveCameraSortingBoard,
  ScanResultCard,
  type ScanResultDisplay,
} from './zone-sorting/LiveCameraSortingBoard';
import { SortingHistoryPanel, type SortingHistoryItem } from './zone-sorting/SortingHistoryPanel';
import { PackingExceptionsPanel } from './zone-sorting/PackingExceptionsPanel';
import {
  PickupHandoverPanel,
  extractActivePickupRoutes,
  type PickupHandoverRouteItem,
} from './zone-sorting/PickupHandoverPanel';
import {
  playScanTone,
  extractShortToteCode,
  unlockScanAudio,
  isScanAudioUnlocked,
  WAREHOUSE_CONNECTION_ERROR_MSG,
  WAREHOUSE_UNKNOWN_ERROR_MSG,
} from './zone-sorting/warehouseFeedback';

interface FrozenToastItem {
  toteId: string;
  toteCode: string;
  shortCode: string;
  zoneCode: string;
  openMinutes: number;
  maxOpenMinutes: number;
  message: string;
}

export const ZoneSortingTab: React.FC = () => {
  const [scanCode, setScanCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorDetails, setErrorDetails] = useState<string | null>(null);
  const [showErrorDetails, setShowErrorDetails] = useState(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [successWarnings, setSuccessWarnings] = useState<string[]>([]);
  const [showSuccessDetails, setShowSuccessDetails] = useState(false);
  const [lastScanResult, setLastScanResult] = useState<ScanResultDisplay | null>(null);

  // State for Zone Explorer & Tote Popup Modal
  const [activeExplorerZone, setActiveExplorerZone] = useState<string>('ZONE-W-PROVINCE-DISPATCH');
  const [zoneTotesData, setZoneTotesData] = useState<any[]>([]);
  const [selectedToteModal, setSelectedToteModal] = useState<any | null>(null);
  const [toteModalLoading, setToteModalLoading] = useState<boolean>(false);
  const [includeLoaded, setIncludeLoaded] = useState<boolean>(false);
  const [currentFacilityId, setCurrentFacilityId] = useState<string>('');
  const [facilityZones, setFacilityZones] = useState<FacilityZoneItem[]>([]);
  const [sortingHistory, setSortingHistory] = useState<SortingHistoryItem[]>([]);

  // Exceptions panel state
  const [exceptionsRefreshKey, setExceptionsRefreshKey] = useState<number>(0);
  const [unresolvedExceptionsCount, setUnresolvedExceptionsCount] = useState<number>(0);
  const [showExceptionsSection, setShowExceptionsSection] = useState<boolean>(true);

  // Real-time FROZEN crate alert toasts (from Socket `warehouse:frozen_crate_alert`)
  const [frozenToasts, setFrozenToasts] = useState<FrozenToastItem[]>([]);
  const [audioReady, setAudioReady] = useState<boolean>(() => isScanAudioUnlocked());

  // Automatically unlock browser AudioContext on first user interaction (click / keydown / touchstart)
  useEffect(() => {
    const handleFirstGesture = () => {
      unlockScanAudio(false).then((ok) => {
        if (ok) setAudioReady(true);
      });
    };
    window.addEventListener('pointerdown', handleFirstGesture, { once: true });
    window.addEventListener('keydown', handleFirstGesture, { once: true });
    return () => {
      window.removeEventListener('pointerdown', handleFirstGesture);
      window.removeEventListener('keydown', handleFirstGesture);
    };
  }, []);

  const handleStartScanShift = async () => {
    const ok = await unlockScanAudio(true);
    setAudioReady(ok);
    scanInputRef.current?.focus();
  };

  // Pickup / Delivery Return handover state
  const [pickupRoutes, setPickupRoutes] = useState<PickupHandoverRouteItem[]>([]);
  const [lockedHandoverRouteId, setLockedHandoverRouteId] = useState<string | null>(null);
  const [pickupRefreshKey, setPickupRefreshKey] = useState<number>(0);
  const pickupRoutesRef = useRef<PickupHandoverRouteItem[]>([]);
  const lockedHandoverRouteIdRef = useRef<string | null>(null);
  const currentFacilityIdRef = useRef<string>('');
  const scanInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    currentFacilityIdRef.current = currentFacilityId;
  }, [currentFacilityId]);

  useEffect(() => {
    pickupRoutesRef.current = pickupRoutes;
    if (lockedHandoverRouteId && !pickupRoutes.some((r) => r.id === lockedHandoverRouteId)) {
      setLockedHandoverRouteId(null);
      lockedHandoverRouteIdRef.current = null;
    }
  }, [pickupRoutes, lockedHandoverRouteId]);

  const handleToggleLockHandoverRoute = (route: PickupHandoverRouteItem | null) => {
    const nextId = route?.id || null;
    setLockedHandoverRouteId(nextId);
    lockedHandoverRouteIdRef.current = nextId;
    if (route) {
      setError(null);
      setErrorDetails(null);
      setSuccessWarnings([]);
      setShowSuccessDetails(false);
      setSuccessMsg(
        `Đang đối soát chuyến ${route.routeCode} — Tài xế ${route.driverName} (${route.handedOverOrders.length}/${route.requiredOrders.length} kiện).`
      );
    } else {
      setError(null);
      setErrorDetails(null);
      setSuccessMsg(null);
      setSuccessWarnings([]);
    }
  };

  const fetchZoneTotes = useCallback(
    async (facilityId?: string, forceIncludeLoaded?: boolean) => {
      try {
        const token = localStorage.getItem('token');
        const effectiveFacId = facilityId !== undefined ? facilityId : currentFacilityIdRef.current;
        const isLoaded = forceIncludeLoaded !== undefined ? forceIncludeLoaded : includeLoaded;
        const url = `${CONFIG.API_BASE_URL}/orders/zone-totes?includeLoaded=${isLoaded}${effectiveFacId ? `&facilityId=${effectiveFacId}` : ''}`;
        const res = await fetch(url, {
          headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        });
        const data = await res.json().catch(() => ({}));
        if (data.success && Array.isArray(data.data)) {
          setZoneTotesData(data.data);
        }
      } catch (err) {
        console.log('Lỗi tải danh sách sọt hàng:', err);
      }
    },
    [includeLoaded]
  );

  const fetchSortingHistory = useCallback(async (facilityId?: string) => {
    try {
      const token = localStorage.getItem('token');
      if (!token) return;
      const effectiveFacId = facilityId !== undefined ? facilityId : currentFacilityIdRef.current;
      const url = effectiveFacId
        ? `${CONFIG.API_BASE_URL}/orders/sorting-history?facilityId=${effectiveFacId}`
        : `${CONFIG.API_BASE_URL}/orders/sorting-history`;
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (data.success && Array.isArray(data.data)) {
        setSortingHistory(data.data);
      }
    } catch {
      console.log('Không thể tải lịch sử phân loại từ máy chủ.');
    }
  }, []);

  const handleSealTote = async (_zoneCode: string, explicitToteCode?: string) => {
    if (!explicitToteCode) {
      setError('Không xác định được sọt cần đóng.');
      setErrorDetails(null);
      return;
    }
    const shortFallback = extractShortToteCode(explicitToteCode);
    try {
      const token = localStorage.getItem('token');
      const res = await fetch(`${CONFIG.API_BASE_URL}/orders/seal-tote`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ toteCode: explicitToteCode }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        playScanTone('error');
        setSuccessMsg(null);
        setSuccessWarnings([]);
        setError(data.message || `Chưa đóng được sọt ${shortFallback}. Vui lòng thử lại.`);
        setErrorDetails(data.details || null);
        setShowErrorDetails(false);
        return;
      }

      playScanTone('success');
      const displayCode = data.data?.shortCode || shortFallback;
      setSelectedToteModal((prev: any) =>
        prev && prev.toteCode === explicitToteCode ? { ...prev, status: 'SEALED' } : prev
      );
      setLastScanResult((prev) =>
        prev && prev.toteCode === explicitToteCode
          ? { ...prev, crateAutoSealed: true, crateLoad: { ...(prev.crateLoad || {}), status: 'SEALED' } }
          : prev
      );
      setFrozenToasts((prev) => prev.filter((t) => t.toteCode !== explicitToteCode));
      setError(null);
      setErrorDetails(null);
      setSuccessWarnings([]);
      setShowSuccessDetails(false);
      setSuccessMsg(data.message || `Đã đóng sọt ${displayCode}.`);
      fetchZoneTotes();
    } catch {
      playScanTone('error');
      setError(WAREHOUSE_CONNECTION_ERROR_MSG);
      setErrorDetails(null);
    }
  };

  const handleOpenToteDetailModal = async (
    toteCode: string,
    context?: { isInboundTote?: boolean; originFacilityName?: string }
  ) => {
    setToteModalLoading(true);
    setSelectedToteModal(null);
    try {
      const token = localStorage.getItem('token');
      const facilityQuery = currentFacilityIdRef.current
        ? `?facilityId=${encodeURIComponent(currentFacilityIdRef.current)}`
        : '';
      const res = await fetch(
        `${CONFIG.API_BASE_URL}/orders/tote/${encodeURIComponent(toteCode)}/packages${facilityQuery}`,
        {
          headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        }
      );
      const data = await res.json().catch(() => ({}));
      if (data.success && data.data) {
        setSelectedToteModal({
          ...data.data,
          ...(context?.isInboundTote
            ? {
                isInboundTote: true,
                originFacilityName: context.originFacilityName,
              }
            : {}),
        });
      } else {
        setError(data.message || 'Không tải được chi tiết sọt. Vui lòng thử lại.');
        setErrorDetails(data.details || null);
      }
    } catch {
      setError(WAREHOUSE_CONNECTION_ERROR_MSG);
      setErrorDetails(null);
    } finally {
      setToteModalLoading(false);
    }
  };

  // Camera State
  const [isCameraActive, setIsCameraActive] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const lastScannedCodeRef = useRef<string>('');
  const lastScanTimeRef = useRef<number>(0);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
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
      setIsCameraActive(true);
      const stream = await navigator.mediaDevices.getUserMedia({ video: true });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.play().catch(() => {});
      }
    } catch {
      setError('Không mở được camera. Vui lòng cấp quyền camera và thử lại.');
      setErrorDetails(null);
      stopCamera();
    }
  };

  useEffect(() => {
    if (isCameraActive && streamRef.current && videoRef.current) {
      videoRef.current.srcObject = streamRef.current;
      videoRef.current.play().catch(() => {});
    }
  }, [isCameraActive]);

  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, [stopCamera]);

  // Initialize Facility Zones, Totes, History
  useEffect(() => {
    const initZoneSortingData = async () => {
      try {
        const token = localStorage.getItem('token');
        if (!token) return;

        const staffRes = await fetch(`${CONFIG.API_BASE_URL}/auth/me`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const staffData = await staffRes.json().catch(() => ({}));
        const facilityId = staffData?.data?.staff?.assignedFacilityId || '';

        if (facilityId) {
          setCurrentFacilityId(facilityId);
          currentFacilityIdRef.current = facilityId;

          const zonesRes = await fetch(`${CONFIG.API_BASE_URL}/facilities/${facilityId}/zones`, {
            headers: { Authorization: `Bearer ${token}` },
          });
          const zonesData = await zonesRes.json().catch(() => ({}));
          if (zonesData.success && Array.isArray(zonesData.data) && zonesData.data.length > 0) {
            const uniqueZonesMap = new Map<string, FacilityZoneItem>();
            zonesData.data.forEach((z: FacilityZoneItem) => {
              if (!uniqueZonesMap.has(z.zoneCode)) {
                uniqueZonesMap.set(z.zoneCode, z);
              }
            });
            const uniqueZones = Array.from(uniqueZonesMap.values());
            setFacilityZones(uniqueZones);
            const preferredZone =
              uniqueZones.find((z) => z.zoneCode.includes('PROVINCE-DISPATCH') || z.zoneType === 'SHIPPING') ||
              uniqueZones[0];
            if (preferredZone) {
              setActiveExplorerZone(preferredZone.zoneCode);
            }
          }
        }

        fetchSortingHistory(facilityId);
        fetchZoneTotes(facilityId);
      } catch {
        fetchSortingHistory();
        fetchZoneTotes();
      }
    };
    initZoneSortingData();
  }, [fetchSortingHistory, fetchZoneTotes]);

  // Listen to Socket.IO `warehouse:frozen_crate_alert` for overdue FROZEN crates
  useEffect(() => {
    const token = localStorage.getItem('token');
    const socketBaseUrl = CONFIG.API_BASE_URL.replace(/\/api\/v1\/?$/, '');
    let socket: Socket | null = null;

    try {
      socket = io(socketBaseUrl, {
        auth: token ? { token } : undefined,
        transports: ['websocket', 'polling'],
      });

      socket.on('warehouse:frozen_crate_alert', (payload: any) => {
        const facFilter = currentFacilityIdRef.current;
        if (payload?.facilityId && facFilter && payload.facilityId !== facFilter) {
          return;
        }
        const incomingAlerts: FrozenToastItem[] = Array.isArray(payload?.alerts) ? payload.alerts : [];
        if (incomingAlerts.length === 0) return;

        playScanTone('exception');
        setFrozenToasts((prev) => {
          const map = new Map(prev.map((item) => [item.toteCode, item]));
          for (const al of incomingAlerts) {
            map.set(al.toteCode, al);
          }
          return Array.from(map.values());
        });
        fetchZoneTotes();
      });
    } catch (err) {
      console.error('Không thể kết nối Socket cảnh báo sọt lạnh:', err);
    }

    // Periodic poll for frozen alerts so overdue OPEN crates show up reliably on tablets
    const frozenPoll = setInterval(() => {
      const facId = currentFacilityIdRef.current;
      if (!facId) return;
      const tk = localStorage.getItem('token');
      fetch(`${CONFIG.API_BASE_URL}/orders/frozen-alerts?facilityId=${facId}`, {
        headers: { ...(tk ? { Authorization: `Bearer ${tk}` } : {}) },
      })
        .then((r) => r.json())
        .then((json) => {
          if (json.success && Array.isArray(json.data?.alerts) && json.data.alerts.length > 0) {
            fetchZoneTotes(facId);
          }
        })
        .catch(() => {});
    }, 60000);

    return () => {
      clearInterval(frozenPoll);
      if (socket) {
        socket.off('warehouse:frozen_crate_alert');
        socket.disconnect();
      }
    };
  }, [fetchZoneTotes]);

  // Handle Route QR scan (RT-...) for Pickup / Delivery Return handover
  const handleRouteQrScan = useCallback(async (routeCodeRaw: string) => {
    const upperRouteCode = routeCodeRaw.trim().toUpperCase();
    try {
      const token = localStorage.getItem('token');
      const res = await fetch(`${CONFIG.API_BASE_URL}/routes?status=IN_PROGRESS`, {
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success && Array.isArray(data.data)) {
        const activePickup = extractActivePickupRoutes(data.data);
        setPickupRoutes(activePickup);
        pickupRoutesRef.current = activePickup;

        const matched = activePickup.find((r) => r.routeCode.toUpperCase() === upperRouteCode);
        if (matched) {
          if (
            matched.startFacilityId &&
            currentFacilityIdRef.current &&
            matched.startFacilityId !== currentFacilityIdRef.current
          ) {
            playScanTone('error');
            setSuccessMsg(null);
            setSuccessWarnings([]);
            setError(`Chuyến ${matched.routeCode} không thuộc bưu cục này.`);
            setErrorDetails(null);
            return;
          }
          playScanTone('success');
          setScanCode('');
          handleToggleLockHandoverRoute(matched);
          setPickupRefreshKey((k) => k + 1);
          return;
        }
      }
      playScanTone('error');
      setSuccessMsg(null);
      setSuccessWarnings([]);
      setError(`Không tìm thấy chuyến ${upperRouteCode} đang bàn giao tại bưu cục.`);
      setErrorDetails(null);
    } catch {
      playScanTone('error');
      setError(WAREHOUSE_CONNECTION_ERROR_MSG);
      setErrorDetails(null);
    }
  }, []);

  /**
   * Authoritative 1-step backend scan handler (used by BOTH Live Camera AND Manual Desk Scanner).
   * Zero client-side zone/tote calculation — backend owns zone matching, crate selection, and exceptions.
   */
  const executeAuthoritativeScan = useCallback(
    async (rawCode: string, fromCamera: boolean = false) => {
      const cleanCode = rawCode.trim();
      if (!cleanCode) {
        setError('Vui lòng quét hoặc nhập mã bưu kiện.');
        setErrorDetails(null);
        return;
      }
      if (cleanCode.toUpperCase().startsWith('RT-')) {
        setLoading(true);
        try {
          await handleRouteQrScan(cleanCode);
        } finally {
          setLoading(false);
        }
        return;
      }

      if (!fromCamera) setLoading(true);
      setError(null);
      setErrorDetails(null);
      setShowErrorDetails(false);
      setSuccessMsg(null);
      setSuccessWarnings([]);
      setShowSuccessDetails(false);

      try {
        const token = localStorage.getItem('token');
        const response = await fetch(`${CONFIG.API_BASE_URL}/orders/assign-zone`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({
            code: cleanCode,
            facilityId: currentFacilityIdRef.current || undefined,
            ...(lockedHandoverRouteIdRef.current
              ? { expectedRouteId: lockedHandoverRouteIdRef.current }
              : {}),
          }),
        });

        const res = await response.json().catch(() => ({}));

        if (!response.ok || !res.success) {
          const isPackingException = response.status === 422 || res.errorCode === 'PACKING_EXCEPTION';
          playScanTone(isPackingException ? 'exception' : 'error');

          const errMsg = res.message || WAREHOUSE_UNKNOWN_ERROR_MSG;
          const detailsText =
            typeof res.details === 'string' && res.details.trim()
              ? res.details.trim()
              : typeof res.data?.details === 'string' && res.data.details.trim()
                ? res.data.details.trim()
                : null;
          setError(errMsg);
          setErrorDetails(detailsText);
          setShowErrorDetails(false);
          setLastScanResult({
            code: cleanCode,
            feedbackKind: isPackingException ? 'exception' : 'error',
            errorMessage: errMsg,
            errorDetails: detailsText || undefined,
            reasonCode: res.data?.reasonCode || res.errorCode,
          });
          if (isPackingException) {
            setExceptionsRefreshKey((k) => k + 1);
          }
          return;
        }

        const data = res.data || {};
        const actualZoneCode = data.zoneCode || '';
        const actualZoneName = data.zoneName || '';
        const actualToteCode = data.toteCode || '';
        const actualShortCode = data.shortCode || extractShortToteCode(actualToteCode);
        const actualInstruction = data.instruction || `Bỏ vào sọt ${actualShortCode}.`;
        const isAlready = Boolean(data.alreadyInCrate);
        const warnings: string[] = Array.isArray(data.warnings) ? data.warnings : [];

        playScanTone(isAlready ? 'already' : 'success');

        setLastScanResult({
          code: cleanCode,
          feedbackKind: isAlready ? 'already' : 'success',
          zoneCode: actualZoneCode,
          zoneName: actualZoneName,
          toteCode: actualToteCode,
          shortCode: actualShortCode,
          storageType: data.storageType,
          storageTypeLabel: data.storageTypeLabel,
          instruction: actualInstruction,
          placementOrder: data.placementOrder ?? null,
          placeOnTop: Boolean(data.placeOnTop),
          isNewCrate: Boolean(data.isNewCrate),
          crateAutoSealed: Boolean(data.crateAutoSealed),
          alreadyInCrate: isAlready,
          warnings,
          crateLoad: data.crateLoad || null,
        });

        if (actualZoneCode) {
          setActiveExplorerZone(actualZoneCode);
        }

        const handoverInfo = data.pickupHandover;
        setSuccessWarnings(warnings);
        setShowSuccessDetails(false);
        if (handoverInfo?.routeCompleted) {
          setLockedHandoverRouteId(null);
          lockedHandoverRouteIdRef.current = null;
          setSuccessMsg(
            `${actualInstruction} Đã nhận đủ ${handoverInfo.handedOverCount}/${handoverInfo.requiredCount} kiện của chuyến ${handoverInfo.routeCode}.`
          );
        } else if (handoverInfo) {
          setSuccessMsg(
            `${actualInstruction} Chuyến ${handoverInfo.routeCode}: đã nhận ${handoverInfo.handedOverCount}/${handoverInfo.requiredCount} kiện.`
          );
        } else if (data.crateAutoSealed) {
          setSuccessMsg(`${actualInstruction} Sọt ${actualShortCode} đã đầy và được đóng tự động.`);
        } else {
          setSuccessMsg(actualInstruction);
        }

        if (!fromCamera) {
          setScanCode('');
          scanInputRef.current?.focus();
        }
        fetchSortingHistory();
        fetchZoneTotes();
        setPickupRefreshKey((k) => k + 1);
      } catch {
        playScanTone('error');
        setError(WAREHOUSE_CONNECTION_ERROR_MSG);
        setErrorDetails(null);
        setLastScanResult({
          code: cleanCode,
          feedbackKind: 'error',
          errorMessage: WAREHOUSE_CONNECTION_ERROR_MSG,
        });
      } finally {
        if (!fromCamera) setLoading(false);
      }
    },
    [fetchSortingHistory, fetchZoneTotes, handleRouteQrScan]
  );

  // Continuous Camera Frame Decoder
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
      try {
        if (!videoRef.current || videoRef.current.readyState < 2) return;
        const video = videoRef.current;
        const width = video.videoWidth;
        const height = video.videoHeight;
        if (!width || !height) return;

        let detectedValue = '';

        if (canvasCtx) {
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
          const barcodes = await detector.detect(video).catch(() => []);
          if (barcodes?.[0]?.rawValue) {
            detectedValue = barcodes[0].rawValue.trim();
          }
        }

        if (detectedValue) {
          const now = Date.now();
          if (detectedValue !== lastScannedCodeRef.current || now - lastScanTimeRef.current > 2500) {
            lastScannedCodeRef.current = detectedValue;
            lastScanTimeRef.current = now;
            executeAuthoritativeScan(detectedValue, true);
          }
        }
      } catch {
        // Ignore single frame decode failures
      }
    };

    intervalId = setInterval(processFrame, 150);
    return () => clearInterval(intervalId);
  }, [isCameraActive, executeAuthoritativeScan]);

  const handleManualScanSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    executeAuthoritativeScan(scanCode, false);
  };

  return (
    <div className="space-y-6">
      {/* Real-time Socket FROZEN Overdue Toast Banners */}
      {frozenToasts.length > 0 && (
        <div className="fixed bottom-4 right-4 z-50 max-w-md w-full space-y-2">
          {frozenToasts.map((toast) => (
            <div
              key={toast.toteCode}
              className="p-4 rounded-2xl bg-red-950 text-white border-2 border-red-400 shadow-2xl flex items-start gap-3 animate-pulse"
            >
              <Snowflake size={20} className="text-sky-300 shrink-0 mt-0.5" />
              <div className="flex-1 text-xs space-y-1">
                <div className="font-black text-red-200 tracking-wide">
                  Sọt đông lạnh {toast.shortCode} mở quá lâu
                </div>
                <p className="text-white/95 leading-snug">{toast.message}</p>
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => handleOpenToteDetailModal(toast.toteCode)}
                    className="px-2.5 py-1 bg-amber-400 hover:bg-amber-300 text-slate-950 font-black rounded-lg text-[11px] cursor-pointer"
                  >
                    Đóng sọt ngay
                  </button>
                  <button
                    type="button"
                    onClick={() => setFrozenToasts((prev) => prev.filter((x) => x.toteCode !== toast.toteCode))}
                    className="px-2 py-1 bg-white/10 hover:bg-white/20 text-white font-bold rounded-lg text-[11px] cursor-pointer"
                  >
                    Ẩn
                  </button>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setFrozenToasts((prev) => prev.filter((x) => x.toteCode !== toast.toteCode))}
                className="text-red-300 hover:text-white cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Header Banner */}
      <div className="bg-slate-900 rounded-2xl p-5 md:p-6 text-white shadow-xl relative overflow-hidden border border-slate-800">
        <div className="absolute -right-6 -bottom-6 w-48 h-48 bg-amber-600/10 rounded-full blur-2xl"></div>
        <div className="relative z-10 flex flex-col md:flex-row justify-between md:items-center gap-4">
          <div>
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-amber-500/20 border border-amber-500/30 text-amber-400 text-xs font-bold uppercase tracking-wider mb-2">
              <Layers size={14} />
              Phân Loại Kiện & Sọt Theo Chuẩn (DL / DV / TH)
            </div>
            <h2 className="text-xl md:text-2xl font-extrabold tracking-tight">
              Quét Phân Loại Hàng Vào Sọt Kho
            </h2>
            <p className="text-slate-400 text-xs mt-1">
              Quét mã kiện ➔ Hệ thống tự động chọn <strong className="text-white">Phân khu & Sọt DL / DV / TH</strong>, kiểm tra kích thước/cân nặng và tự đóng sọt khi đầy.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={handleStartScanShift}
              className={`px-3.5 py-2.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 border cursor-pointer ${
                audioReady
                  ? 'bg-emerald-950/70 hover:bg-emerald-900 text-emerald-300 border-emerald-500/40'
                  : 'bg-sky-600 hover:bg-sky-500 text-white border-sky-400 shadow-sm'
              }`}
              title="Mở khóa âm thanh phản hồi khi quét mã bằng camera hoặc máy quét"
            >
              <Volume2 size={15} />
              <span>{audioReady ? 'Âm thanh ca quét: Đã bật' : 'Bắt đầu ca quét'}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowExceptionsSection((v) => !v)}
              className={`px-3.5 py-2.5 rounded-xl text-xs font-bold transition flex items-center gap-2 border cursor-pointer ${
                unresolvedExceptionsCount > 0
                  ? 'bg-rose-600 hover:bg-rose-700 text-white border-rose-500'
                  : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border-slate-700'
              }`}
            >
              <AlertTriangle size={15} />
              <span>Ngoại lệ</span>
              <span className="px-1.5 py-0.5 rounded-full text-[10px] font-black bg-black/30">
                {unresolvedExceptionsCount}
              </span>
            </button>

            <button
              type="button"
              onClick={() => (isCameraActive ? stopCamera() : startCamera())}
              className={`px-4 py-2.5 rounded-xl text-xs font-bold transition flex items-center gap-2 border shadow-sm cursor-pointer ${
                isCameraActive
                  ? 'bg-red-600 hover:bg-red-700 text-white border-red-500'
                  : 'bg-amber-500 hover:bg-amber-600 text-slate-950 border-amber-400'
              }`}
            >
              {isCameraActive ? <CameraOff size={16} /> : <Camera size={16} />}
              {isCameraActive ? 'Tắt Camera Quét' : 'Bật Camera Quét Live'}
            </button>
          </div>
        </div>
      </div>

      {/* Live Camera & Giant Realtime Direction Board */}
      <LiveCameraSortingBoard
        isCameraActive={isCameraActive}
        stopCamera={stopCamera}
        videoRef={videoRef}
        streamRef={streamRef}
        scanResult={lastScanResult}
        facilityZones={facilityZones}
        handleSealTote={handleSealTote}
      />

      {/* Pickup / Delivery Return Handover Panel */}
      <PickupHandoverPanel
        refreshKey={pickupRefreshKey}
        lockedRouteId={lockedHandoverRouteId}
        onToggleLockRoute={handleToggleLockHandoverRoute}
        onRoutesLoaded={setPickupRoutes}
        onRouteCompletedSuccess={(msg) => {
          setError(null);
          setSuccessMsg(msg);
          fetchSortingHistory();
          fetchZoneTotes();
        }}
        onRouteActionError={(msg) => {
          setSuccessMsg(null);
          setError(msg);
        }}
      />

      {/* Alert Banners */}
      {error && (
        <div className="p-4 bg-red-50 border border-red-200 rounded-xl text-red-800 text-xs space-y-2 shadow-sm animate-fade-in">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-start gap-2 font-semibold">
              <AlertCircle size={16} className="text-red-500 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setError(null);
                setErrorDetails(null);
              }}
              className="text-red-400 hover:text-red-600 font-bold cursor-pointer shrink-0"
            >
              ✕
            </button>
          </div>
          {errorDetails && (
            <div className="pl-6">
              <button
                type="button"
                onClick={() => setShowErrorDetails((v) => !v)}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-red-600 hover:text-red-800 cursor-pointer"
              >
                {showErrorDetails ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                Xem chi tiết
              </button>
              {showErrorDetails && (
                <p className="mt-1.5 text-[11px] text-red-700 bg-white/80 p-2.5 rounded-lg border border-red-200 leading-relaxed">
                  {errorDetails}
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {successMsg && (
        <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-800 text-xs space-y-2 shadow-sm animate-fade-in">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-start gap-2 font-semibold">
              <CheckCircle2 size={16} className="text-emerald-600 shrink-0 mt-0.5" />
              <span>{successMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setSuccessMsg(null);
                setSuccessWarnings([]);
              }}
              className="text-emerald-500 hover:text-emerald-700 font-bold cursor-pointer shrink-0"
            >
              ✕
            </button>
          </div>
          {successWarnings.length > 0 && (
            <div className="pl-6">
              <button
                type="button"
                onClick={() => setShowSuccessDetails((v) => !v)}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-700 hover:text-amber-900 cursor-pointer"
              >
                {showSuccessDetails ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                Xem chi tiết ({successWarnings.length} lưu ý)
              </button>
              {showSuccessDetails && (
                <div className="mt-1.5 p-2.5 bg-amber-50 border border-amber-200 rounded-lg text-amber-900 space-y-1">
                  {successWarnings.map((w, i) => (
                    <div key={i} className="flex items-start gap-1.5">
                      <AlertTriangle size={13} className="text-amber-600 shrink-0 mt-0.5" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Manual Desk Scanner + Big Result Card + History */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-6">
          <div className="bg-white rounded-2xl p-5 md:p-6 border border-slate-200 shadow-sm space-y-4">
            <h3 className="font-extrabold text-slate-900 text-sm uppercase tracking-wider flex items-center gap-2 border-b border-slate-100 pb-3">
              <QrCode size={18} className="text-amber-600" />
              Quét Barcode / Nhập Mã Bưu Kiện (Tự động xếp sọt 1 bước):
            </h3>

            <form onSubmit={handleManualScanSubmit} className="flex flex-col sm:flex-row gap-3">
              <div className="relative flex-1">
                <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                  <QrCode size={20} />
                </div>
                <input
                  ref={scanInputRef}
                  type="text"
                  value={scanCode}
                  onChange={(e) => setScanCode(e.target.value)}
                  placeholder="Quét/nhập mã kiện (ORD-...) hoặc mã QR chuyến Shipper (RT-...)..."
                  className="w-full pl-11 pr-4 py-3 bg-slate-50 border border-slate-200 rounded-xl font-mono text-sm focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-500/50 transition font-bold"
                  autoFocus
                />
              </div>

              <button
                type="submit"
                disabled={loading || !scanCode.trim()}
                className="px-6 py-3 bg-amber-500 hover:bg-amber-600 disabled:opacity-50 text-slate-950 font-black text-xs rounded-xl shadow transition flex items-center justify-center gap-2 cursor-pointer shrink-0"
              >
                {loading ? <RefreshCw size={16} className="animate-spin" /> : <QrCode size={16} />}
                <span>QUÉT & XẾP SỌT</span>
              </button>
            </form>

            {/* Giant Result Card on Desk Screen (when Camera board is closed) */}
            {!isCameraActive && lastScanResult && (
              <div className="pt-2 animate-fade-in">
                <ScanResultCard scanResult={lastScanResult} onSealTote={handleSealTote} compact />
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Sorting History */}
        <SortingHistoryPanel sortingHistory={sortingHistory} />
      </div>

      {/* Zone & 3-Column DL / DV / TH Tote Explorer */}
      <ZoneToteExplorer
        facilityZones={facilityZones}
        activeExplorerZone={activeExplorerZone}
        setActiveExplorerZone={setActiveExplorerZone}
        zoneTotesData={zoneTotesData}
        fetchZoneTotes={() => fetchZoneTotes(currentFacilityId)}
        handleOpenToteDetailModal={handleOpenToteDetailModal}
        onSealTote={handleSealTote}
        includeLoaded={includeLoaded}
        onToggleIncludeLoaded={(val) => {
          setIncludeLoaded(val);
          fetchZoneTotes(currentFacilityId, val);
        }}
      />

      {/* Packing Exceptions Panel */}
      {showExceptionsSection && (
        <PackingExceptionsPanel
          facilityId={currentFacilityId || undefined}
          refreshKey={exceptionsRefreshKey}
          onUnresolvedCountChange={setUnresolvedExceptionsCount}
        />
      )}

      {/* Tote Package Detail Modal */}
      <TotePackageDetailModal
        selectedToteModal={selectedToteModal}
        toteModalLoading={toteModalLoading}
        onClose={() => setSelectedToteModal(null)}
        onSealTote={handleSealTote}
      />
    </div>
  );
};

export default ZoneSortingTab;
