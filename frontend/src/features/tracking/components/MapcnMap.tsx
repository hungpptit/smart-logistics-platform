import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Map, MapControls, MapMarker, MapRoute, MarkerContent, MarkerPopup } from '@/components/ui/map';
import { User, Building2, Store } from 'lucide-react';
import MapLibreGL from 'maplibre-gl';

function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// Vector SVG Xe Máy Chuẩn Silhouette Side-View
const MotorbikeIcon = ({ className = "w-6 h-6 text-white" }: { className?: string }) => (
  <svg className={className} viewBox="0 0 24 24" fill="currentColor">
    <path d="M19.44 9.25l-2.02-3.5A2 2 0 0015.69 4.7H13a1 1 0 000 2h2.69l1.45 2.5H12a1 1 0 00-.86.49l-2.5 4.33a4.5 4.5 0 101.73 1.01l1.76-3.03H16a4.5 4.5 0 103.44-2.75zM5.5 18a2.5 2.5 0 112.5-2.5A2.5 2.5 0 015.5 18zm13 0a2.5 2.5 0 112.5-2.5 2.5 2.5 0 01-2.5 2.5z" />
  </svg>
);

interface MapcnMapProps {
  trackingCode?: string;
  pickupType?: string;
  route?: [number, number][]; // [lat, lng]
  currentPos: [number, number]; // Shipper GPS or Facility GPS [lat, lng]
  destination?: string;
  senderAddress?: string;
  senderPos?: [number, number]; // Sender GPS [lat, lng]
  receiverPos?: [number, number]; // Receiver GPS [lat, lng]
  facilityPos?: [number, number]; // Facility GPS [lat, lng]
  facilityName?: string;
  originFacilityPos?: [number, number];
  originFacilityName?: string;
  originFacilityAddress?: string;
  destFacilityPos?: [number, number];
  destFacilityName?: string;
  destFacilityAddress?: string;
  shipperName?: string;
  vehiclePlate?: string;
  status?: string;
  statusLabel?: string;
  isOutForDelivery?: boolean; // true if Shipper is delivering/picking by motorbike
}

function toLngLat(pos?: [number, number]): [number, number] | null {
  if (!pos || pos.length < 2) return null;
  const lat = Number(pos[0]);
  const lng = Number(pos[1]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat === 0 || lng === 0) {
    return null;
  }
  return [lng, lat];
}

export const MapcnMap: React.FC<MapcnMapProps> = ({
  trackingCode,
  route = [],
  currentPos,
  destination = 'Địa chỉ người nhận',
  senderAddress = 'Địa chỉ người gửi',
  senderPos,
  receiverPos,
  facilityPos,
  facilityName = 'Bưu cục tiếp nhận',
  originFacilityPos,
  originFacilityName,
  originFacilityAddress,
  destFacilityPos,
  destFacilityName,
  destFacilityAddress,
  shipperName = 'Shipper SLP',
  vehiclePlate = 'Xe máy chuyên dụng',
  status = 'CREATED',
  statusLabel = 'Đang xử lý',
}) => {
  const mapRef = useRef<MapLibreGL.Map | null>(null);
  const lastFitKeyRef = useRef<string>('');

  const formattedCurrentPos: [number, number] = [Number(currentPos[1]), Number(currentPos[0])];
  const senderCoords = useMemo<[number, number] | null>(
    () => toLngLat(senderPos),
    [senderPos?.[0], senderPos?.[1]]
  );
  const receiverCoords = useMemo<[number, number] | null>(
    () => toLngLat(receiverPos),
    [receiverPos?.[0], receiverPos?.[1]]
  );
  const originHubCoords = useMemo<[number, number] | null>(
    () => toLngLat(originFacilityPos) || toLngLat(facilityPos),
    [originFacilityPos?.[0], originFacilityPos?.[1], facilityPos?.[0], facilityPos?.[1]]
  );
  const destHubCoords = useMemo<[number, number] | null>(
    () => toLngLat(destFacilityPos),
    [destFacilityPos?.[0], destFacilityPos?.[1]]
  );
  const hasDistinctDestHub = Boolean(
    originHubCoords &&
      destHubCoords &&
      haversineMeters(originHubCoords[1], originHubCoords[0], destHubCoords[1], destHubCoords[0]) > 25
  );

  const isBeforePickup = status === 'CREATED' || status === 'READY_FOR_PICKUP' || status === 'PENDING' || status === 'DRAFT';
  const isPickingUp = status === 'PICKING' || status === 'PICKUP_ASSIGNED';
  const isActivelyMovingPickup = status === 'PICKING';
  const isActivelyMovingDelivery = status === 'OUT_FOR_DELIVERY';
  const isDeliveryPhase = [
    'ARRIVED_DEST_FACILITY',
    'AT_DEST_HUB',
    'OUT_FOR_DELIVERY',
    'DELIVERED',
    'DELIVERY_FAILED',
    'RETURNING',
    'RETURNED',
    'COMPLETED',
  ].includes(status);
  const isRoadRoutingActive = isActivelyMovingPickup || isActivelyMovingDelivery;

  const activeHubCoords = isDeliveryPhase ? (destHubCoords || originHubCoords) : originHubCoords;

  // Điểm đích chặng tài xế đang chạy (PICKING -> Người gửi, OUT_FOR_DELIVERY -> Người nhận)
  const activeTargetCoords = useMemo<[number, number] | null>(() => {
    if (isActivelyMovingPickup) return senderCoords;
    if (isActivelyMovingDelivery) return receiverCoords;
    return null;
  }, [isActivelyMovingPickup, isActivelyMovingDelivery, senderCoords, receiverCoords]);

  const [roadRouteCoords, setRoadRouteCoords] = useState<[number, number][]>([]);
  const lastFetchedRef = useRef<{ lat: number; lng: number; targetKey: string } | null>(null);
  const inFlightKeyRef = useRef<string | null>(null);

  // Gọi OSRM bám mặt đường chỉ khi PICKING hoặc OUT_FOR_DELIVERY (không hủy request đang chạy khi GPS nhích < 80m)
  useEffect(() => {
    if (!isRoadRoutingActive || !activeTargetCoords) {
      setRoadRouteCoords([]);
      lastFetchedRef.current = null;
      inFlightKeyRef.current = null;
      return;
    }

    const driverLat = currentPos[0];
    const driverLng = currentPos[1];
    const targetLng = activeTargetCoords[0];
    const targetLat = activeTargetCoords[1];

    if (
      !Number.isFinite(driverLat) ||
      !Number.isFinite(driverLng) ||
      !Number.isFinite(targetLat) ||
      !Number.isFinite(targetLng)
    ) {
      return;
    }

    const targetKey = `${status}:${targetLng.toFixed(5)},${targetLat.toFixed(5)}`;
    const prev = lastFetchedRef.current;

    // Hiển thị ngay đường dẫn tạm nếu chưa có polyline cho target hiện tại
    if (!prev || prev.targetKey !== targetKey) {
      setRoadRouteCoords((curr) =>
        curr.length >= 2 && prev?.targetKey === targetKey ? curr : [[driverLng, driverLat], [targetLng, targetLat]]
      );
    }

    if (
      prev &&
      prev.targetKey === targetKey &&
      haversineMeters(prev.lat, prev.lng, driverLat, driverLng) < 80
    ) {
      return;
    }

    const reqKey = `${targetKey}:${driverLat.toFixed(4)},${driverLng.toFixed(4)}`;
    if (inFlightKeyRef.current === targetKey) {
      return;
    }
    inFlightKeyRef.current = targetKey;

    const fetchOsrmRoad = async () => {
      try {
        const url = `https://router.project-osrm.org/route/v1/driving/${driverLng},${driverLat};${targetLng},${targetLat}?overview=full&geometries=geojson`;
        const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
        const data = await res.json();
        if (data?.code === 'Ok' && Array.isArray(data.routes) && data.routes.length > 0) {
          const coords = data.routes[0]?.geometry?.coordinates as [number, number][] | undefined;
          if (coords && coords.length >= 2) {
            lastFetchedRef.current = { lat: driverLat, lng: driverLng, targetKey };
            setRoadRouteCoords(coords);
            return;
          }
        }
      } catch (err: any) {
        console.warn('[MapcnMap] OSRM road route fallback to straight segment:', reqKey, err);
      } finally {
        if (inFlightKeyRef.current === targetKey) {
          inFlightKeyRef.current = null;
        }
      }
      if (!lastFetchedRef.current || lastFetchedRef.current.targetKey !== targetKey) {
        lastFetchedRef.current = { lat: driverLat, lng: driverLng, targetKey };
        setRoadRouteCoords([[driverLng, driverLat], [targetLng, targetLat]]);
      }
    };

    void fetchOsrmRoad();
  }, [isRoadRoutingActive, activeTargetCoords, currentPos[0], currentPos[1], status]);

  // All active points for auto-fit bounds
  const allPoints = useMemo<[number, number][]>(() => {
    const pts: [number, number][] = [];
    if (isRoadRoutingActive && activeTargetCoords) {
      pts.push(formattedCurrentPos, activeTargetCoords);
      if (activeHubCoords) pts.push(activeHubCoords);
    } else {
      if (senderCoords) pts.push(senderCoords);
      if (originHubCoords) pts.push(originHubCoords);
      if (hasDistinctDestHub && destHubCoords) pts.push(destHubCoords);
      if (receiverCoords) pts.push(receiverCoords);
      if (pts.length === 0) pts.push(formattedCurrentPos);
    }
    return pts;
  }, [
    isRoadRoutingActive,
    activeTargetCoords,
    formattedCurrentPos[0],
    formattedCurrentPos[1],
    activeHubCoords,
    senderCoords,
    originHubCoords,
    hasDistinctDestHub,
    destHubCoords,
    receiverCoords,
  ]);

  // Build route coordinates [lng, lat] connecting Sender -> OriginHub -> (DestHub) -> Receiver (or backend-supplied route)
  const routeCoordinates = useMemo<[number, number][]>(() => {
    if (Array.isArray(route) && route.length >= 2) {
      return route
        .filter((pt) => Array.isArray(pt) && pt.length >= 2 && Number.isFinite(pt[0]) && Number.isFinite(pt[1]))
        .map((pt) => [pt[1], pt[0]] as [number, number]);
    }
    const pts: [number, number][] = [];
    const pushUnique = (coord: [number, number] | null) => {
      if (!coord) return;
      const last = pts[pts.length - 1];
      if (!last || Math.abs(last[0] - coord[0]) > 0.0001 || Math.abs(last[1] - coord[1]) > 0.0001) {
        pts.push(coord);
      }
    };
    pushUnique(senderCoords);
    pushUnique(originHubCoords);
    if (hasDistinctDestHub) pushUnique(destHubCoords);
    pushUnique(receiverCoords);
    return pts;
  }, [route, senderCoords, originHubCoords, hasDistinctDestHub, destHubCoords, receiverCoords]);

  // Secondary context leg connecting active facility <-> active pickup/delivery leg
  const secondaryHubLegCoords = useMemo<[number, number][]>(() => {
    if (isActivelyMovingPickup && senderCoords && originHubCoords) {
      return [senderCoords, originHubCoords];
    }
    if (isActivelyMovingDelivery && activeHubCoords) {
      return [activeHubCoords, formattedCurrentPos];
    }
    return [];
  }, [
    isActivelyMovingPickup,
    isActivelyMovingDelivery,
    senderCoords,
    originHubCoords,
    activeHubCoords,
    formattedCurrentPos[0],
    formattedCurrentPos[1],
  ]);

  // Auto-fit bounds only when order / phase changes (retry briefly if mapRef mounts asynchronously)
  const fitKey = `${trackingCode || ''}:${status}:${senderCoords?.join(',') || ''}:${originHubCoords?.join(',') || ''}:${destHubCoords?.join(',') || ''}:${receiverCoords?.join(',') || ''}`;
  useEffect(() => {
    if (allPoints.length === 0 || lastFitKeyRef.current === fitKey) return;

    let cancelled = false;
    let rafId: number | null = null;
    let attempts = 0;

    const applyFit = () => {
      if (cancelled) return;
      const map = mapRef.current;
      if (!map) {
        if (attempts < 20) {
          attempts += 1;
          rafId = requestAnimationFrame(applyFit);
        }
        return;
      }

      lastFitKeyRef.current = fitKey;

      const lons = allPoints.map((c) => c[0]);
      const lats = allPoints.map((c) => c[1]);

      const minLon = Math.min(...lons);
      const maxLon = Math.max(...lons);
      const minLat = Math.min(...lats);
      const maxLat = Math.max(...lats);

      if (minLon === maxLon && minLat === maxLat) {
        map.flyTo({ center: [minLon, minLat], zoom: 14, duration: 700 });
        return;
      }

      map.fitBounds([minLon, minLat, maxLon, maxLat], {
        padding: { top: 75, bottom: 95, left: 75, right: 75 },
        maxZoom: 16,
        duration: 900,
      });
    };

    applyFit();
    return () => {
      cancelled = true;
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [fitKey, allPoints]);

  return (
    <div className="relative w-full h-full min-h-[470px] overflow-hidden rounded-xl border border-slate-200 shadow-sm bg-slate-50">
        <Map
          ref={mapRef}
          center={isRoadRoutingActive ? formattedCurrentPos : (senderCoords || originHubCoords || formattedCurrentPos)}
          zoom={14}
          className="w-full h-full min-h-[470px]"
        >
          {/* Đường tổng quan theo các chặng (khi chưa vào chặng xe máy đang chạy) */}
          {!isRoadRoutingActive && routeCoordinates.length >= 2 && (
            <MapRoute
              id="tracking-order-route"
              coordinates={routeCoordinates}
              color="#bc0100"
              width={4}
              opacity={0.85}
              dashArray={[3, 2]}
            />
          )}

          {/* Nhánh nối Bưu cục quản lý (Lấy: Điểm lấy -> Kho đích | Giao: Kho -> Shipper) */}
          {isRoadRoutingActive && secondaryHubLegCoords.length >= 2 && (
            <MapRoute
              id="tracking-hub-connector"
              coordinates={secondaryHubLegCoords}
              color="#4f46e5"
              width={3.5}
              opacity={0.8}
              dashArray={[3, 3]}
            />
          )}

          {/* Đường bám mặt đường phố OSRM khi tài xế đang chạy PICKING hoặc OUT_FOR_DELIVERY */}
          {isRoadRoutingActive && roadRouteCoords.length >= 2 && (
            <MapRoute
              id="tracking-live-road-route"
              coordinates={roadRouteCoords}
              color={isActivelyMovingDelivery ? '#059669' : '#1D4ED8'}
              width={5}
              opacity={0.92}
            />
          )}
        {/* 🏪 Sender Marker (Icon Cửa Hàng / Người gửi) */}
        {senderCoords && (
          <MapMarker longitude={senderCoords[0]} latitude={senderCoords[1]}>
            <MarkerContent>
              <div className="relative flex items-center justify-center cursor-pointer group">
                <div className="flex h-11 w-11 items-center justify-center rounded-full border-2 border-white bg-red-600 shadow-xl transition-transform duration-200 group-hover:scale-125 z-20">
                  <Store className="h-6 w-6 text-white" />
                </div>
                {isBeforePickup && <span className="absolute -inset-2 animate-ping rounded-full border-2 border-red-500/80 opacity-90 z-10"></span>}
              </div>
            </MarkerContent>
            <MarkerPopup closeButton={false}>
              <div className="p-1.5 font-sans text-xs space-y-1">
                <div className="flex items-center gap-1.5 text-red-700 font-extrabold text-xs">
                  <Store className="h-4 w-4 text-red-600" />
                  <span>ĐIỂM LẤY HÀNG (NGƯỜI GỬI)</span>
                </div>
                <p className="text-slate-700 font-medium text-[11px] leading-snug">{senderAddress}</p>
                {isBeforePickup && <p className="text-amber-700 font-bold text-[10px]">Trạng thái: Đơn hàng đang ở điểm gửi</p>}
              </div>
            </MarkerPopup>
          </MapMarker>
        )}

        {/* 👤 Receiver Marker (Icon Hình Người - Chỉ nhấp nháy khi đã giao thành công) */}
        {receiverCoords && (
          <MapMarker longitude={receiverCoords[0]} latitude={receiverCoords[1]}>
            <MarkerContent>
              <div className="relative flex items-center justify-center cursor-pointer group">
                <div className="flex h-11 w-11 items-center justify-center rounded-full border-2 border-white bg-emerald-600 shadow-xl transition-transform duration-200 group-hover:scale-125 z-20">
                  <User className="h-6 w-6 text-white" />
                </div>
                {status === 'DELIVERED' && <span className="absolute -inset-2 animate-ping rounded-full border-2 border-emerald-500/80 opacity-90 z-10"></span>}
              </div>
            </MarkerContent>
            <MarkerPopup closeButton={false}>
              <div className="p-1.5 font-sans text-xs space-y-1">
                <div className="flex items-center gap-1.5 text-emerald-700 font-extrabold text-xs">
                  <User className="h-4 w-4 text-emerald-600" />
                  <span>NGƯỜI NHẬN HÀNG (ĐÍCH ĐẾN)</span>
                </div>
                <p className="text-slate-700 font-medium text-[11px] leading-snug">{destination}</p>
              </div>
            </MarkerPopup>
          </MapMarker>
        )}

        {/* 🏢 Origin / Managing Facility Marker (Bưu Cục gửi / quản lý đơn) */}
        {originHubCoords && (
          <MapMarker longitude={originHubCoords[0]} latitude={originHubCoords[1]}>
            <MarkerContent>
              <div className="relative flex items-center justify-center cursor-pointer group">
                <div className="flex h-11 w-11 items-center justify-center rounded-full border-2 border-white bg-indigo-600 shadow-2xl transition-all duration-300 group-hover:scale-125 z-30">
                  <Building2 className="h-5 w-5 text-white" />
                </div>
                {(!isActivelyMovingDelivery && !isPickingUp && !isBeforePickup && status !== 'DELIVERED' && !isDeliveryPhase) && (
                  <span className="absolute -inset-2 animate-ping rounded-full border-2 border-indigo-500/80 opacity-90 z-20"></span>
                )}
              </div>
            </MarkerContent>
            <MarkerPopup closeButton={false}>
              <div className="p-1.5 font-sans text-xs space-y-1 max-w-[220px]">
                <div className="flex items-center gap-1 text-indigo-700 font-extrabold text-xs">
                  <Building2 className="h-4 w-4 text-indigo-600" />
                  <span>{hasDistinctDestHub ? 'BƯU CỤC GỬI (QUẢN LÝ ĐẦU LẤY)' : 'BƯU CỤC QUẢN LÝ ĐƠN HÀNG'}</span>
                </div>
                <p className="text-slate-800 font-bold">{originFacilityName || facilityName}</p>
                {originFacilityAddress && (
                  <p className="text-slate-600 text-[10px] leading-snug">📍 {originFacilityAddress}</p>
                )}
                <p className="text-slate-500 text-[10px]">Trạng thái: {statusLabel}</p>
              </div>
            </MarkerPopup>
          </MapMarker>
        )}

        {/* 🏢 Destination Facility Marker (chỉ hiện thêm nếu Bưu cục phát khác Bưu cục gửi) */}
        {hasDistinctDestHub && destHubCoords && (
          <MapMarker longitude={destHubCoords[0]} latitude={destHubCoords[1]}>
            <MarkerContent>
              <div className="relative flex items-center justify-center cursor-pointer group">
                <div className="flex h-11 w-11 items-center justify-center rounded-full border-2 border-white bg-sky-600 shadow-2xl transition-all duration-300 group-hover:scale-125 z-30">
                  <Building2 className="h-5 w-5 text-white" />
                </div>
                {(status === 'ARRIVED_DEST_FACILITY' || status === 'AT_DEST_HUB') && (
                  <span className="absolute -inset-2 animate-ping rounded-full border-2 border-sky-500/80 opacity-90 z-20"></span>
                )}
              </div>
            </MarkerContent>
            <MarkerPopup closeButton={false}>
              <div className="p-1.5 font-sans text-xs space-y-1 max-w-[220px]">
                <div className="flex items-center gap-1 text-sky-700 font-extrabold text-xs">
                  <Building2 className="h-4 w-4 text-sky-600" />
                  <span>BƯU CỤC PHÁT (KHO GIAO)</span>
                </div>
                <p className="text-slate-800 font-bold">{destFacilityName || 'Bưu cục phân phối'}</p>
                {destFacilityAddress && (
                  <p className="text-slate-600 text-[10px] leading-snug">📍 {destFacilityAddress}</p>
                )}
              </div>
            </MarkerPopup>
          </MapMarker>
        )}

        {/* 🏍️ IF Out for Delivery or Pickup -> Render Live Shipper Motorbike Marker */}
        {(isActivelyMovingDelivery || isPickingUp) && (
          <MapMarker longitude={formattedCurrentPos[0]} latitude={formattedCurrentPos[1]}>
            <MarkerContent>
              <div className="relative flex items-center justify-center cursor-pointer group">
                <div className={`flex h-12 w-12 items-center justify-center rounded-full border-2 border-white shadow-2xl transition-all duration-300 group-hover:scale-125 z-30 ${
                  isActivelyMovingDelivery ? 'bg-emerald-600' : 'bg-[#1D4ED8]'
                }`}>
                  <MotorbikeIcon className="h-7 w-7 text-white" />
                </div>
                <span className={`absolute -inset-2 animate-ping rounded-full border-2 opacity-90 z-20 ${
                  isActivelyMovingDelivery ? 'border-emerald-500/80' : 'border-blue-500/80'
                }`}></span>
              </div>
            </MarkerContent>
            <MarkerPopup closeButton={false}>
              <div className="p-1.5 font-sans text-xs space-y-1">
                <div className={`flex items-center gap-1 font-extrabold text-xs ${
                  isActivelyMovingDelivery ? 'text-emerald-700' : 'text-[#1D4ED8]'
                }`}>
                  <MotorbikeIcon className={`h-4 w-4 ${isActivelyMovingDelivery ? 'text-emerald-700' : 'text-[#1D4ED8]'}`} />
                  <span>{isActivelyMovingDelivery ? 'SHIPPER ĐANG GIAO HÀNG' : 'SHIPPER ĐANG ĐẾN LẤY HÀNG'}</span>
                </div>
                <p className="text-slate-800 font-bold">{shipperName} ({vehiclePlate})</p>
                <p className="text-slate-500 text-[10px]">Trạng thái: {statusLabel}</p>
                <p className="text-slate-400 font-mono text-[9px]">GPS: {currentPos[0].toFixed(5)}, {currentPos[1].toFixed(5)}</p>
              </div>
            </MarkerPopup>
          </MapMarker>
        )}

        {/* Map Controls */}
        <MapControls showZoom showCompass showFullscreen className="bottom-4 right-4" />
      </Map>
    </div>
  );
};
