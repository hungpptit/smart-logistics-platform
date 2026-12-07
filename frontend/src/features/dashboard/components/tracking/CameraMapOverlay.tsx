import React from 'react';
import { Video, Gauge, TrafficCone, Trash2, Power } from 'lucide-react';
import { MapMarker, MarkerContent, MarkerPopup } from '../../../../components/ui/map';

export interface TrafficCameraItem {
  id: string;
  code: string;
  name: string;
  address?: string | null;
  latitude: number;
  longitude: number;
  warningDistance: number;
  bearing?: number | null;
  district?: string | null;
  city?: string | null;
  cameraType: 'SPEED' | 'RED_LIGHT' | 'LANE' | 'COMBINED' | string;
  speedLimitKmh: number;
  description?: string | null;
  isActive: boolean;
}

interface CameraMapOverlayProps {
  cameras: TrafficCameraItem[];
  visible: boolean;
  isAdmin: boolean;
  onToggleActive?: (camera: TrafficCameraItem) => void;
  onDeleteCamera?: (camera: TrafficCameraItem) => void;
}

function getCameraBadgeStyle(type: string) {
  const upper = String(type || 'COMBINED').toUpperCase();
  if (upper === 'RED_LIGHT') {
    return {
      bg: 'bg-red-700',
      label: 'Đèn đỏ',
      Icon: TrafficCone,
    };
  }
  if (upper === 'SPEED') {
    return {
      bg: 'bg-blue-700',
      label: 'Tốc độ',
      Icon: Gauge,
    };
  }
  return {
    bg: 'bg-orange-600',
    label: 'Phạt nguội',
    Icon: Video,
  };
}

export const CameraMapOverlay: React.FC<CameraMapOverlayProps> = React.memo(
  ({ cameras, visible, isAdmin, onToggleActive, onDeleteCamera }) => {
    if (!visible || cameras.length === 0) return null;

    return (
      <>
        {cameras.map((cam) => {
          const { bg, label, Icon } = getCameraBadgeStyle(cam.cameraType);
          const inactiveCls = cam.isActive ? '' : 'opacity-45 grayscale';
          return (
            <MapMarker
              key={cam.id || cam.code}
              longitude={cam.longitude}
              latitude={cam.latitude}
            >
              <MarkerContent>
                <div
                  className={`relative flex items-center justify-center h-7 w-7 rounded-full border-2 border-white shadow-md cursor-pointer transition-transform hover:scale-110 ${bg} ${inactiveCls}`}
                  title={`${cam.name} (${cam.speedLimitKmh} km/h)`}
                >
                  <Icon className="h-3.5 w-3.5 text-white" />
                  <span className="absolute -bottom-1.5 -right-1.5 bg-white text-slate-900 border border-slate-300 rounded px-1 text-[8px] font-black leading-tight shadow-xs">
                    {cam.speedLimitKmh}
                  </span>
                </div>
              </MarkerContent>
              <MarkerPopup closeButton={false}>
                <div className="p-2 text-[11px] w-[235px] max-w-[260px] space-y-1.5 font-sans">
                  <div className="flex items-start justify-between gap-2 border-b border-slate-100 pb-1">
                    <span className="font-extrabold text-slate-800 leading-tight">{cam.name}</span>
                    <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold text-white shrink-0 ${bg}`}>
                      {label}
                    </span>
                  </div>
                  <p className="text-[10px] font-mono text-slate-400">{cam.code}</p>
                  {cam.address && (
                    <p className="text-[10px] text-slate-600 leading-snug">📍 {cam.address}</p>
                  )}
                  <div className="grid grid-cols-2 gap-1 bg-slate-50 rounded p-1.5 text-[10px]">
                    <div>
                      <span className="text-slate-400">Giới hạn:</span>{' '}
                      <span className="font-bold text-red-700">{cam.speedLimitKmh} km/h</span>
                    </div>
                    <div>
                      <span className="text-slate-400">Cảnh báo:</span>{' '}
                      <span className="font-bold text-slate-700">{cam.warningDistance}m</span>
                    </div>
                    <div className="col-span-2 text-[9px] text-slate-500 font-mono">
                      {cam.latitude.toFixed(6)}, {cam.longitude.toFixed(6)}
                    </div>
                  </div>
                  {isAdmin && (onToggleActive || onDeleteCamera) && (
                    <div className="flex items-center gap-1.5 pt-1 border-t border-slate-100">
                      {onToggleActive && (
                        <button
                          onClick={() => onToggleActive(cam)}
                          className="flex-1 py-1 px-2 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 text-[10px] font-bold flex items-center justify-center gap-1 cursor-pointer"
                        >
                          <Power size={11} />
                          <span>{cam.isActive ? 'Tạm tắt' : 'Bật lại'}</span>
                        </button>
                      )}
                      {onDeleteCamera && (
                        <button
                          onClick={() => onDeleteCamera(cam)}
                          className="py-1 px-2 rounded bg-red-50 hover:bg-red-100 text-red-700 text-[10px] font-bold flex items-center justify-center gap-1 cursor-pointer"
                          title="Xóa camera"
                        >
                          <Trash2 size={11} />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </MarkerPopup>
            </MapMarker>
          );
        })}
      </>
    );
  }
);

CameraMapOverlay.displayName = 'CameraMapOverlay';
