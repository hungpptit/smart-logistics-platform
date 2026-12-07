import React, { useEffect, useState } from 'react';
import MapLibreGL from 'maplibre-gl';
import {
  Camera,
  Check,
  Copy,
  Crosshair,
  Loader2,
  MapPin,
  Search,
  AlertTriangle,
  X,
} from 'lucide-react';
import { CONFIG } from '../../../../config';
import { MapMarker, MarkerContent } from '../../../../components/ui/map';
import type { TrafficCameraItem } from './CameraMapOverlay';

/**
 * [TEMPORARY_ADMIN_CAMERA_SEED_TOOL]
 * Công cụ TẠM THỜI chỉ dành cho ADMIN đặt & chuẩn hóa vị trí Camera phạt nguội trực tiếp trên bản đồ Web
 * qua endpoint Goong Road-Snap (`/api/v1/cameras/snap-road`).
 *
 * Khi đã gom & nạp đủ data vào `backend/prisma/seed_cameras.ts`, xóa component này
 * và dòng render trong `LiveTrackingTab.tsx` để gỡ sạch giao diện tạo camera.
 */

interface SnapRoadMeta {
  rawLat: number;
  rawLng: number;
  snappedLat: number;
  snappedLng: number;
  snappedDistanceMeters: number;
  roadBearing: number | null;
  roadSnapped: boolean;
  farFromRoadWarning: boolean;
  warningMessage: string | null;
  roadName: string | null;
  formattedAddress: string | null;
  district: string | null;
  city: string | null;
}

interface PlaceItem {
  placeId: string;
  description: string;
  mainText: string;
  latitude?: number;
  longitude?: number;
}

interface AdminCameraPlacementToolProps {
  mapInstance: MapLibreGL.Map | null;
  token: string | null;
  isAdmin: boolean;
  onCameraCreated: (camera: TrafficCameraItem) => void;
}

export const AdminCameraPlacementTool: React.FC<AdminCameraPlacementToolProps> = ({
  mapInstance,
  token,
  isAdmin,
  onCameraCreated,
}) => {
  const [isPlacementMode, setIsPlacementMode] = useState(false);
  const [snapping, setSnapping] = useState(false);
  const [snapMeta, setSnapMeta] = useState<SnapRoadMeta | null>(null);
  const [searchText, setSearchText] = useState('');
  const [searchingPlaces, setSearchingPlaces] = useState(false);
  const [placeSuggestions, setPlaceSuggestions] = useState<PlaceItem[]>([]);

  // Form tạo camera
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [district, setDistrict] = useState('');
  const [cameraType, setCameraType] = useState<'COMBINED' | 'RED_LIGHT' | 'SPEED'>('COMBINED');
  const [speedLimitKmh, setSpeedLimitKmh] = useState(50);
  const [warningDistance, setWarningDistance] = useState(350);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastCreatedJson, setLastCreatedJson] = useState<string | null>(null);
  const [copiedJson, setCopiedJson] = useState(false);

  const runGoongRoadSnap = async (lat: number, lng: number, suggestedName?: string) => {
    if (!token) return;
    setSnapping(true);
    setErrorMsg(null);
    setLastCreatedJson(null);
    try {
      const res = await fetch(
        `${CONFIG.API_BASE_URL}/cameras/snap-road?lat=${lat}&lng=${lng}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const json = await res.json();
      if (!res.ok || !json.success) {
        setErrorMsg(json.message || 'Không gọi được Goong Road-Snap.');
        return;
      }
      const data: SnapRoadMeta = json.data;
      setSnapMeta(data);
      const defaultName =
        suggestedName ||
        (data.roadName ? `Camera ${data.roadName}` : `Camera ngã tư (${data.snappedLat.toFixed(4)})`);
      setName(defaultName);
      setAddress(data.formattedAddress || '');
      setDistrict(data.district || '');

      mapInstance?.flyTo({
        center: [data.snappedLng, data.snappedLat],
        zoom: Math.max(mapInstance.getZoom(), 16),
        duration: 500,
      });
    } catch {
      setErrorMsg('Lỗi kết nối máy chủ khi chuẩn hóa tọa độ Goong.');
    } finally {
      setSnapping(false);
    }
  };

  useEffect(() => {
    if (!isAdmin || !mapInstance || !isPlacementMode) return;
    const canvas = mapInstance.getCanvas();
    const prevCursor = canvas.style.cursor;
    canvas.style.cursor = 'crosshair';

    const handleMapClick = (e: MapLibreGL.MapMouseEvent) => {
      const { lat, lng } = e.lngLat;
      runGoongRoadSnap(lat, lng);
    };

    mapInstance.on('click', handleMapClick);
    return () => {
      canvas.style.cursor = prevCursor;
      mapInstance.off('click', handleMapClick);
    };
  }, [isAdmin, mapInstance, isPlacementMode, token]);

  if (!isAdmin) return null;

  const handleSearchPlaces = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !searchText.trim()) return;
    setSearchingPlaces(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `${CONFIG.API_BASE_URL}/cameras/search-places?input=${encodeURIComponent(searchText.trim())}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const json = await res.json();
      if (res.ok && json.success) {
        setPlaceSuggestions(json.data || []);
      } else {
        setErrorMsg(json.message || 'Không tìm thấy ngã tư từ Goong.');
      }
    } catch {
      setErrorMsg('Lỗi khi tìm kiếm ngã tư Goong.');
    } finally {
      setSearchingPlaces(false);
    }
  };

  const handleSaveCamera = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !snapMeta || !name.trim()) return;
    setSaving(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`${CONFIG.API_BASE_URL}/cameras`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          name: name.trim(),
          address: address.trim() || undefined,
          district: district.trim() || undefined,
          latitude: snapMeta.snappedLat,
          longitude: snapMeta.snappedLng,
          bearing: snapMeta.roadBearing,
          cameraType,
          speedLimitKmh,
          warningDistance,
          snapToRoad: false, // Đã snap qua preview
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setErrorMsg(json.message || 'Không thể lưu camera mới.');
        return;
      }

      const created: TrafficCameraItem = json.data;
      onCameraCreated(created);
      setLastCreatedJson(
        JSON.stringify(
          {
            code: created.code,
            name: created.name,
            address: created.address || '',
            latitude: created.latitude,
            longitude: created.longitude,
            warningDistance: created.warningDistance,
            bearing: created.bearing,
            district: created.district || 'Hồ Chí Minh',
            city: created.city || 'Hồ Chí Minh',
            cameraType: created.cameraType,
            speedLimitKmh: created.speedLimitKmh,
            isActive: true,
          },
          null,
          2
        )
      );
      setSnapMeta(null);
      setCopiedJson(false);
    } catch {
      setErrorMsg('Lỗi kết nối máy chủ khi lưu camera.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      {/* Preview Marker trên đúng tim đường Goong */}
      {snapMeta && (
        <MapMarker longitude={snapMeta.snappedLng} latitude={snapMeta.snappedLat}>
          <MarkerContent>
            <div className="relative flex items-center justify-center">
              <span className="animate-ping absolute inline-flex h-10 w-10 rounded-full bg-cyan-400 opacity-60" />
              <div className="relative h-8 w-8 rounded-full bg-cyan-600 border-2 border-white shadow-xl flex items-center justify-center text-white">
                <Camera size={16} />
              </div>
            </div>
          </MarkerContent>
        </MapMarker>
      )}

      {/* Nút kích hoạt & Panel đặt Camera (góc trên phải bản đồ) */}
      <div className="absolute top-4 right-4 z-20 flex flex-col items-end gap-2 max-w-xs">
        <button
          type="button"
          onClick={() => {
            const next = !isPlacementMode;
            setIsPlacementMode(next);
            if (!next) {
              setSnapMeta(null);
              setPlaceSuggestions([]);
              setErrorMsg(null);
            }
          }}
          className={`px-3 py-1.5 rounded-lg text-[11px] font-extrabold shadow-md border flex items-center gap-1.5 cursor-pointer transition-colors ${
            isPlacementMode
              ? 'bg-cyan-700 text-white border-cyan-500'
              : 'bg-white/95 hover:bg-slate-50 text-slate-800 border-slate-200'
          }`}
          title="Công cụ Admin đặt thêm camera phạt nguội trên ngã tư trục đường chính"
        >
          <Crosshair size={14} className={isPlacementMode ? 'animate-spin' : 'text-orange-600'} />
          <span>{isPlacementMode ? 'Đang chấm Camera (Đóng)' : '+ Đặt Camera trên Map'}</span>
        </button>

        {isPlacementMode && (
          <div className="w-80 bg-white/95 backdrop-blur-md border border-slate-200 rounded-xl shadow-xl p-3 space-y-2.5 text-xs">
            <div className="flex items-center justify-between border-b border-slate-100 pb-1.5">
              <div>
                <span className="text-[9px] font-extrabold uppercase tracking-wider text-cyan-700">
                  Admin Camera Seed (Goong Snap)
                </span>
                <p className="text-[10px] text-slate-500">
                  Click lên ngã tư trên bản đồ hoặc tìm tên giao lộ bên dưới.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsPlacementMode(false)}
                className="p-1 text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X size={14} />
              </button>
            </div>

            {/* Tìm tên ngã tư qua Goong Place Autocomplete */}
            <form onSubmit={handleSearchPlaces} className="flex gap-1.5">
              <div className="relative flex-1">
                <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder="Tìm ngã tư (vd: Ngã tư Hàng Xanh)..."
                  className="w-full pl-7 pr-2 py-1.5 text-[11px] border border-slate-200 rounded-md focus:border-cyan-600 outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={searchingPlaces}
                className="px-2.5 py-1.5 bg-slate-800 hover:bg-black text-white rounded-md text-[10px] font-bold cursor-pointer disabled:opacity-50"
              >
                {searchingPlaces ? <Loader2 size={12} className="animate-spin" /> : 'Tìm'}
              </button>
            </form>

            {placeSuggestions.length > 0 && (
              <div className="max-h-28 overflow-y-auto border border-slate-200 rounded-md divide-y divide-slate-100 bg-slate-50">
                {placeSuggestions.map((p) => (
                  <button
                    key={p.placeId}
                    type="button"
                    disabled={p.latitude == null || p.longitude == null}
                    onClick={() => {
                      if (p.latitude != null && p.longitude != null) {
                        runGoongRoadSnap(p.latitude, p.longitude, `Camera ${p.mainText}`);
                        setPlaceSuggestions([]);
                      }
                    }}
                    className="w-full text-left px-2 py-1.5 hover:bg-cyan-50 text-[10px] flex items-start gap-1.5 cursor-pointer disabled:opacity-40"
                  >
                    <MapPin size={11} className="text-cyan-700 shrink-0 mt-0.5" />
                    <span className="text-slate-700">{p.description}</span>
                  </button>
                ))}
              </div>
            )}

            {snapping && (
              <div className="flex items-center gap-2 text-[11px] text-cyan-700 font-semibold py-2">
                <Loader2 size={14} className="animate-spin" />
                <span>Đang kéo tọa độ lên tim đường Goong...</span>
              </div>
            )}

            {errorMsg && (
              <div className="p-2 rounded bg-red-50 border border-red-200 text-red-700 text-[10px] font-semibold">
                {errorMsg}
              </div>
            )}

            {snapMeta && !snapping && (
              <form onSubmit={handleSaveCamera} className="space-y-2 pt-1 border-t border-slate-100">
                <div
                  className={`p-2 rounded text-[10px] border ${
                    snapMeta.farFromRoadWarning
                      ? 'bg-amber-50 border-amber-300 text-amber-800'
                      : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  }`}
                >
                  {snapMeta.farFromRoadWarning ? (
                    <div className="flex items-start gap-1.5">
                      <AlertTriangle size={13} className="shrink-0 mt-0.5 text-amber-600" />
                      <span>{snapMeta.warningMessage}</span>
                    </div>
                  ) : (
                    <span>
                      ✅{' '}
                      {snapMeta.roadSnapped
                        ? `Đã khớp tim đường Goong (lệch ${snapMeta.snappedDistanceMeters}m • hướng ${
                            snapMeta.roadBearing ?? '--'
                          }°)`
                        : snapMeta.warningMessage || 'Giữ tọa độ đã chọn'}
                    </span>
                  )}
                </div>

                <div>
                  <label className="text-[10px] font-bold text-slate-600">Tên chốt Camera</label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="w-full mt-0.5 px-2 py-1 text-[11px] border border-slate-200 rounded focus:border-cyan-600 outline-none"
                  />
                </div>

                <div className="grid grid-cols-3 gap-1.5">
                  <div>
                    <label className="text-[10px] font-bold text-slate-600">Loại</label>
                    <select
                      value={cameraType}
                      onChange={(e) => setCameraType(e.target.value as any)}
                      className="w-full mt-0.5 px-1.5 py-1 text-[10px] border border-slate-200 rounded bg-white"
                    >
                      <option value="COMBINED">Kết hợp</option>
                      <option value="RED_LIGHT">Đèn đỏ</option>
                      <option value="SPEED">Tốc độ</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-[10px] font-bold text-slate-600">Giới hạn</label>
                    <select
                      value={speedLimitKmh}
                      onChange={(e) => setSpeedLimitKmh(Number(e.target.value))}
                      className="w-full mt-0.5 px-1.5 py-1 text-[10px] border border-slate-200 rounded bg-white"
                    >
                      <option value={40}>40 km/h</option>
                      <option value={50}>50 km/h</option>
                      <option value={60}>60 km/h</option>
                      <option value={70}>70 km/h</option>
                      <option value={80}>80 km/h</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-[10px] font-bold text-slate-600">Bán kính</label>
                    <select
                      value={warningDistance}
                      onChange={(e) => setWarningDistance(Number(e.target.value))}
                      className="w-full mt-0.5 px-1.5 py-1 text-[10px] border border-slate-200 rounded bg-white"
                    >
                      <option value={300}>300m</option>
                      <option value={350}>350m</option>
                      <option value={400}>400m</option>
                      <option value={450}>450m</option>
                    </select>
                  </div>
                </div>

                <div className="flex gap-1.5">
                  <button
                    type="submit"
                    disabled={saving}
                    className="flex-1 py-1.5 bg-cyan-700 hover:bg-cyan-800 text-white rounded-md font-bold text-[11px] cursor-pointer disabled:opacity-50"
                  >
                    {saving ? 'Đang lưu...' : 'Lưu Camera lên Map'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSnapMeta(null)}
                    className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-md font-bold text-[11px] cursor-pointer"
                  >
                    Hủy
                  </button>
                </div>
              </form>
            )}

            {lastCreatedJson && (
              <div className="p-2 rounded bg-slate-900 text-slate-100 space-y-1.5">
                <div className="flex items-center justify-between text-[10px]">
                  <span className="font-bold text-emerald-400">Đã lưu! Copy snippet cho seed_cameras.ts:</span>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(lastCreatedJson);
                      setCopiedJson(true);
                    }}
                    className="px-1.5 py-0.5 bg-slate-700 hover:bg-slate-600 rounded flex items-center gap-1 text-[9px] cursor-pointer"
                  >
                    {copiedJson ? <Check size={10} /> : <Copy size={10} />}
                    <span>{copiedJson ? 'Đã copy' : 'Copy JSON'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
};
