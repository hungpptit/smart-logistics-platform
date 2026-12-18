import React, { useEffect, useState } from 'react';
import { Clock, Lock, Package, RefreshCw, Snowflake, AlertTriangle, Box, Truck, User } from 'lucide-react';
import {
  extractShortToteCode,
  formatOpenDuration,
  normalizeStorageType,
  STORAGE_TYPE_THEME,
  type WarehouseStorageType,
} from './warehouseFeedback';

export interface FacilityZoneItem {
  id: string;
  zoneCode: string;
  zoneName: string;
  zoneType: string;
  capacity?: number;
}

interface ZoneToteExplorerProps {
  facilityZones: FacilityZoneItem[];
  activeExplorerZone: string;
  setActiveExplorerZone: (zoneCode: string) => void;
  zoneTotesData: any[];
  fetchZoneTotes?: () => void;
  handleOpenToteDetailModal: (
    toteCode: string,
    context?: { isInboundTote?: boolean; originFacilityName?: string }
  ) => void;
  onSealTote?: (zoneCode: string, explicitToteCode: string) => void;
  includeLoaded?: boolean;
  onToggleIncludeLoaded?: (include: boolean) => void;
}

const STORAGE_COLUMNS: WarehouseStorageType[] = ['FROZEN', 'FRAGILE', 'NORMAL'];

export const ZoneToteExplorer: React.FC<ZoneToteExplorerProps> = ({
  facilityZones,
  activeExplorerZone,
  setActiveExplorerZone,
  zoneTotesData,
  fetchZoneTotes,
  handleOpenToteDetailModal,
  onSealTote,
  includeLoaded = false,
  onToggleIncludeLoaded,
}) => {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // 1-second ticker so OPEN FROZEN crate timers update live on warehouse tablets
  useEffect(() => {
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const getZoneTheme = (zoneCode: string, zoneType: string) => {
    const code = zoneCode.toUpperCase();

    if (code.includes('UNLOADING') || code.includes('INBOUND') || zoneType === 'RECEIVING') {
      return {
        categoryLabel: 'SÀN HẠ NHẬP KHO',
        activeClass: 'bg-emerald-500/10 border-emerald-500/60 ring-2 ring-emerald-500/30 shadow-md',
        inactiveClass: 'bg-emerald-50/40 hover:bg-emerald-50/80 border-emerald-200/80',
        badgeBg: 'bg-emerald-100 text-emerald-800 border-emerald-300',
      };
    }

    if (
      code.includes('REGION') ||
      code.includes('NORTH-DISPATCH') ||
      code.includes('CENTRAL-DISPATCH') ||
      code.includes('SOUTH-DISPATCH')
    ) {
      return {
        categoryLabel: 'TUYẾN LIÊN MIỀN',
        activeClass: 'bg-purple-500/10 border-purple-500/60 ring-2 ring-purple-500/30 shadow-md',
        inactiveClass: 'bg-purple-50/40 hover:bg-purple-50/80 border-purple-200/80',
        badgeBg: 'bg-purple-100 text-purple-800 border-purple-300',
      };
    }

    if (code.includes('DISPATCH-') || code.includes('INTRA') || code.includes('PROVINCE')) {
      return {
        categoryLabel: 'TUYẾN TỈNH NỘI VÙNG',
        activeClass: 'bg-sky-500/10 border-sky-500/60 ring-2 ring-sky-500/30 shadow-md',
        inactiveClass: 'bg-sky-50/40 hover:bg-sky-50/80 border-sky-200/80',
        badgeBg: 'bg-sky-100 text-sky-800 border-sky-300',
      };
    }

    return {
      categoryLabel: 'KHO PHÂN LOẠI / CHỜ XE',
      activeClass: 'bg-amber-500/10 border-amber-500/60 ring-2 ring-amber-500/30 shadow-md',
      inactiveClass: 'bg-amber-50/40 hover:bg-amber-50/80 border-amber-200/80',
      badgeBg: 'bg-amber-100 text-amber-800 border-amber-300',
    };
  };

  const renderBarColor = (pct: number) => {
    if (pct >= 95) return 'bg-rose-500';
    if (pct >= 75) return 'bg-amber-400';
    return 'bg-emerald-400';
  };

  const selectedZone = facilityZones.find((z) => z.zoneCode === activeExplorerZone);
  const selectedZoneToteObj = zoneTotesData.find((z) => z.zoneCode === activeExplorerZone);
  const selectedZoneTotes: any[] = selectedZoneToteObj?.totes || [];
  const selectedPendingPackages: any[] = selectedZoneToteObj?.pendingPackages || [];

  const totesByType: Record<WarehouseStorageType, any[]> = {
    FROZEN: [],
    FRAGILE: [],
    NORMAL: [],
  };
  for (const t of selectedZoneTotes) {
    const st = normalizeStorageType(t.storageType);
    totesByType[st].push(t);
  }

  return (
    <div className="bg-white rounded-2xl p-5 md:p-6 border border-slate-200 shadow-sm space-y-4">
      {/* Explorer Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
        <div>
          <h3 className="font-extrabold text-slate-900 text-sm tracking-tight">
            DANH SÁCH {facilityZones.length} PHÂN KHU KHO & SỌT HÀNG THEO LOẠI (DL / DV / TH)
          </h3>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Sọt chỉ được tạo tự động khi có kiện hàng quét vào phân khu. Bấm vào từng phân khu để theo dõi tải trọng, độ đầy và đồng hồ sọt lạnh.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onToggleIncludeLoaded && (
            <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-100 border border-slate-200 text-xs font-bold text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={includeLoaded}
                onChange={(e) => onToggleIncludeLoaded(e.target.checked)}
                className="w-3.5 h-3.5 rounded text-amber-600 cursor-pointer"
              />
              Hiện sọt đã lên xe
            </label>
          )}
          {fetchZoneTotes && (
            <button
              type="button"
              onClick={fetchZoneTotes}
              className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold flex items-center gap-1.5 transition cursor-pointer"
            >
              <RefreshCw size={13} />
              Làm mới
            </button>
          )}
        </div>
      </div>

      {/* Zone Cards Scrollable Grid Container */}
      <div className="max-h-[300px] overflow-y-auto pr-1.5 scrollbar-thin">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {facilityZones.map((zone) => {
            const isSelected = activeExplorerZone === zone.zoneCode;
            const theme = getZoneTheme(zone.zoneCode, zone.zoneType);
            const zoneToteObj = zoneTotesData.find((z) => z.zoneCode === zone.zoneCode);
            const realTotes: any[] = zoneToteObj?.totes || [];
            const pendingPkgs: any[] = zoneToteObj?.pendingPackages || [];

            const countDL = realTotes.filter((t) => normalizeStorageType(t.storageType) === 'FROZEN').length;
            const countDV = realTotes.filter((t) => normalizeStorageType(t.storageType) === 'FRAGILE').length;
            const countTH = realTotes.filter((t) => normalizeStorageType(t.storageType) === 'NORMAL').length;

            const hasOverdueFrozen = realTotes.some((t) => {
              if (normalizeStorageType(t.storageType) !== 'FROZEN' || t.status !== 'OPEN') return false;
              const dur = formatOpenDuration(t.openedAt, nowMs);
              const maxMin = Number(t.maxOpenMinutes || 15);
              return Boolean(t.isFrozenOverdue) || dur.minutes >= maxMin;
            });

            return (
              <div
                key={zone.id}
                onClick={() => setActiveExplorerZone(zone.zoneCode)}
                className={`p-3.5 rounded-xl border transition-all cursor-pointer space-y-2 relative overflow-hidden ${
                  isSelected ? theme.activeClass : theme.inactiveClass
                } ${hasOverdueFrozen ? 'ring-2 ring-red-500/70' : ''}`}
              >
                <div className="flex items-start justify-between gap-1.5">
                  <span className="font-mono font-extrabold text-[10px] text-slate-900 bg-white px-1.5 py-0.5 rounded border border-slate-200 shadow-xs leading-tight break-all">
                    {zone.zoneCode}
                  </span>
                  <span className={`text-[10px] font-extrabold px-1.5 py-0.5 rounded-full border shrink-0 ${theme.badgeBg}`}>
                    {realTotes.length === 0 && pendingPkgs.length > 0
                      ? `${pendingPkgs.length} kiện chờ`
                      : `${realTotes.length} sọt`}
                  </span>
                </div>
                <div>
                  <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wide block mb-0.5">
                    {theme.categoryLabel}
                  </span>
                  <h4 className="text-xs font-extrabold text-slate-800 leading-snug">{zone.zoneName}</h4>
                </div>
                <div className="pt-1.5 border-t border-slate-200/80 flex flex-wrap items-center justify-between gap-1 text-[10px]">
                  {realTotes.length === 0 && pendingPkgs.length === 0 ? (
                    <span className="text-slate-400 italic font-medium">Chưa có sọt — sẽ tạo khi quét</span>
                  ) : (
                    <div className="flex flex-wrap items-center gap-1">
                      {pendingPkgs.length > 0 && (
                        <span className="px-1.5 py-0.5 rounded font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                          Chờ xếp sọt: {pendingPkgs.length}
                        </span>
                      )}
                      {countDL > 0 && (
                        <span className="px-1.5 py-0.5 rounded font-bold bg-sky-100 text-sky-800 border border-sky-200">
                          DL: {countDL}
                        </span>
                      )}
                      {countDV > 0 && (
                        <span className="px-1.5 py-0.5 rounded font-bold bg-orange-100 text-orange-800 border border-orange-200">
                          DV: {countDV}
                        </span>
                      )}
                      {countTH > 0 && (
                        <span className="px-1.5 py-0.5 rounded font-bold bg-slate-200 text-slate-700 border border-slate-300">
                          TH: {countTH}
                        </span>
                      )}
                    </div>
                  )}
                  {hasOverdueFrozen && (
                    <span className="text-[9px] font-black text-red-700 bg-red-100 border border-red-300 px-1.5 py-0.5 rounded animate-pulse">
                      DL quá hạn!
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Active Zone's Totes Panel — 3 Columns DL / DV / TH */}
      <div className="bg-slate-900 rounded-xl p-4 md:p-5 text-white space-y-4 border border-slate-800">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
          <span className="text-xs font-extrabold text-amber-400 uppercase tracking-wider">
            PHÂN KHU: {selectedZone?.zoneName || activeExplorerZone}{' '}
            <span className="text-slate-400 font-mono">({activeExplorerZone})</span>
          </span>
          <span className="text-[11px] font-mono font-bold text-slate-400">
            {selectedZoneTotes.length} sọt {includeLoaded ? '(gồm cả đã lên xe)' : 'tại sàn kho'}
            {selectedPendingPackages.length > 0 ? ` · ${selectedPendingPackages.length} kiện chờ xếp sọt` : ''}
          </span>
        </div>

        {selectedPendingPackages.length > 0 && (
          <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/30 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-extrabold text-emerald-300 uppercase tracking-wider flex items-center gap-1.5">
                <Package size={14} />
                Kiện hàng đang chờ xếp sọt ({selectedPendingPackages.length} kiện)
              </span>
              <span className="text-[10px] text-emerald-200/80">
                Quét mã kiện ở ô phía trên để phân loại vào sọt DL / DV / TH
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
              {selectedPendingPackages.map((pkg: any) => (
                <div
                  key={pkg.id}
                  className="bg-slate-900/90 border border-slate-700 rounded-lg px-3 py-2 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <p className="font-mono text-xs font-extrabold text-white truncate">{pkg.orderCode}</p>
                    <p className="text-[10px] text-slate-400 truncate">
                      {pkg.storageTypeLabel} · {pkg.weightKg} kg
                      {pkg.destinationFacilityName ? ` · Đích: ${pkg.destinationFacilityName}` : ''}
                    </p>
                  </div>
                  <span className="text-[10px] font-mono text-emerald-300 shrink-0">{pkg.updatedAt}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {selectedZoneTotes.length === 0 && selectedPendingPackages.length === 0 ? (
          <div className="py-10 text-center border-2 border-dashed border-slate-700/80 rounded-xl space-y-1.5 bg-slate-950/40">
            <Box size={32} className="text-slate-500 mx-auto" />
            <p className="text-sm font-bold text-slate-300">Chưa có sọt — sẽ tạo khi quét</p>
            <p className="text-xs text-slate-500">
              Hệ thống sẽ tự động sinh sọt DL / DV / TH khi có kiện hàng đầu tiên thuộc phân khu này được quét.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
            {STORAGE_COLUMNS.map((stType) => {
              const colTheme = STORAGE_TYPE_THEME[stType];
              const colTotes = totesByType[stType];
              return (
                <div
                  key={stType}
                  className={`rounded-xl border p-3 space-y-3 flex flex-col ${colTheme.columnBorder}`}
                >
                  {/* Column Header */}
                  <div
                    className={`flex items-center justify-between px-3 py-2 rounded-lg border ${colTheme.columnHeaderBg}`}
                  >
                    <div className="flex items-center gap-1.5 font-extrabold text-xs uppercase tracking-wider">
                      {stType === 'FROZEN' ? (
                        <Snowflake size={14} className="text-sky-300" />
                      ) : stType === 'FRAGILE' ? (
                        <AlertTriangle size={14} className="text-orange-300" />
                      ) : (
                        <Package size={14} className="text-slate-300" />
                      )}
                      <span>{colTheme.label}</span>
                    </div>
                    <span className="font-mono text-[11px] font-black px-2 py-0.5 rounded bg-black/30">
                      {colTotes.length}
                    </span>
                  </div>

                  {/* Column Totes */}
                  {colTotes.length === 0 ? (
                    <div className="py-6 text-center text-[11px] text-slate-500 italic border border-dashed border-slate-700/60 rounded-lg">
                      Chưa có sọt {colTheme.prefix} — sẽ tạo khi quét
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {colTotes.map((tote: any) => {
                        const shortCode = tote.shortCode || extractShortToteCode(tote.toteCode);
                        const isLegacy = Boolean(tote.isLegacy);
                        const isOpen = tote.status === 'OPEN';
                        const isSealed = tote.status === 'SEALED';
                        const isLoaded = tote.status === 'LOADED';
                        const isInbound = tote.status === 'INBOUND_ARRIVED' || Boolean(tote.isInboundTote);

                        const weightPct =
                          tote.weightRatio !== null && tote.weightRatio !== undefined
                            ? Math.min(100, Math.round(Number(tote.weightRatio) * 100))
                            : tote.maxWeightKg
                              ? Math.min(100, Math.round((Number(tote.currentWeightKg || 0) / Number(tote.maxWeightKg)) * 100))
                              : null;

                        // Fill ratio relative to usable crate capacity (or inner volume fallback)
                        const fillPct =
                          tote.maxUsableVolumeCm3 && Number(tote.maxUsableVolumeCm3) > 0
                            ? Math.min(
                                100,
                                Math.round((Number(tote.currentVolumeCm3 || 0) / Number(tote.maxUsableVolumeCm3)) * 100)
                              )
                            : tote.fillRatio !== null && tote.fillRatio !== undefined
                              ? Math.min(100, Math.round(Number(tote.fillRatio) * 100))
                              : null;

                        const origFillPct =
                          isInbound && tote.originalVolumeCm3 !== undefined && tote.originalVolumeCm3 !== null
                            ? tote.maxUsableVolumeCm3 && Number(tote.maxUsableVolumeCm3) > 0
                              ? Math.min(
                                  100,
                                  Math.round((Number(tote.originalVolumeCm3) / Number(tote.maxUsableVolumeCm3)) * 100)
                                )
                              : tote.originalFillRatio !== null && tote.originalFillRatio !== undefined
                                ? Math.min(100, Math.round(Number(tote.originalFillRatio) * 100))
                                : null
                            : null;
                        const hasInboundPartialSort =
                          isInbound &&
                          tote.originalWeightKg !== undefined &&
                          tote.originalWeightKg !== null &&
                          (Math.abs(Number(tote.originalWeightKg) - Number(tote.currentWeightKg || 0)) > 0.01 ||
                            Math.abs(Number(tote.originalVolumeCm3 || 0) - Number(tote.currentVolumeCm3 || 0)) > 1);

                        const duration = formatOpenDuration(tote.openedAt, nowMs);
                        const maxOpenMin = Number(tote.maxOpenMinutes || 15);
                        const isOverdueFrozen =
                          stType === 'FROZEN' &&
                          isOpen &&
                          (Boolean(tote.isFrozenOverdue) || duration.minutes >= maxOpenMin);

                        return (
                          <div
                            key={tote.toteCode}
                            className={`p-3.5 rounded-xl border transition space-y-2.5 shadow-md ${
                              isOverdueFrozen
                                ? 'bg-red-950/75 border-red-500 ring-2 ring-red-500/40 animate-pulse'
                                : 'bg-slate-800/90 hover:bg-slate-800 border-slate-700/80'
                            }`}
                          >
                            {/* Top Row: Short Code + Status + Legacy */}
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className={`font-mono font-black text-xl leading-none whitespace-nowrap ${colTheme.codeText}`}>
                                    {shortCode}
                                  </span>
                                  {isLegacy && (
                                    <span className="text-[9px] font-extrabold bg-slate-700 text-slate-200 border border-slate-500 px-1.5 py-0.5 rounded">
                                      Sọt cũ
                                    </span>
                                  )}
                                </div>
                                <div className="font-mono text-[10px] text-slate-400 break-all mt-1">
                                  {tote.toteCode}
                                </div>
                                {isInbound && tote.originFacilityName && (
                                  <div className="text-[10px] text-emerald-300/90 font-medium mt-1">
                                    Từ: {tote.originFacilityName}
                                  </div>
                                )}
                                {!isInbound && tote.destinationFacilityName && (
                                  <div className="text-[10px] text-sky-300/95 font-semibold mt-1">
                                    Đích: {tote.destinationFacilityName}
                                  </div>
                                )}
                              </div>

                              <div className="flex flex-col items-end gap-1 shrink-0">
                                {isInbound ? (
                                  <span className="text-[10px] font-extrabold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 px-2 py-0.5 rounded-md">
                                    Đã nhập kho
                                  </span>
                                ) : isSealed ? (
                                  <span className="text-[10px] font-extrabold bg-amber-500/20 text-amber-300 border border-amber-500/40 px-2 py-0.5 rounded-md">
                                    Đã đóng
                                  </span>
                                ) : isLoaded ? (
                                  <span className="text-[10px] font-extrabold bg-blue-500/20 text-blue-300 border border-blue-500/40 px-2 py-0.5 rounded-md">
                                    Đã lên xe
                                  </span>
                                ) : (
                                  <span className="text-[10px] font-extrabold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 px-2 py-0.5 rounded-md">
                                    Đang mở
                                  </span>
                                )}
                                <span className="text-[11px] font-bold text-slate-300">
                                  {tote.packageCount || 0} kiện
                                </span>
                              </div>
                            </div>

                            {/* FROZEN Live Open Timer */}
                            {stType === 'FROZEN' && isOpen && (
                              <div
                                className={`flex items-center justify-between px-2.5 py-1.5 rounded-lg text-[11px] font-bold border ${
                                  isOverdueFrozen
                                    ? 'bg-red-900/80 border-red-400 text-red-100'
                                    : 'bg-sky-950/70 border-sky-500/40 text-sky-200'
                                }`}
                              >
                                <span className="inline-flex items-center gap-1">
                                  <Clock size={12} />
                                  {isOverdueFrozen ? 'Quá hạn mở sọt lạnh!' : 'Thời gian mở:'}
                                </span>
                                <span className="font-mono font-black">
                                  {duration.label} / {maxOpenMin}p
                                </span>
                              </div>
                            )}

                            {/* Truck & Driver Info (when LOADED) */}
                            {isLoaded && tote.transportInfo && (
                              <div className="px-2.5 py-2 rounded-lg bg-blue-950/70 border border-blue-500/40 text-[10px] text-blue-100 space-y-1">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="inline-flex items-center gap-1 font-bold text-blue-300">
                                    <Truck size={11} />
                                    {tote.transportInfo.vehicle?.plateNumber || 'Chưa rõ biển số'}
                                  </span>
                                  <span className="font-mono text-[9px] text-blue-300/80 truncate flex items-center gap-1">
                                    {tote.transportInfo.shipmentCode}
                                    {tote.transportInfo.shipmentStatus === 'CANCELLED' && (
                                      <span className="font-sans font-extrabold px-1 py-0.2 rounded bg-red-500/20 text-red-300 border border-red-400/50">
                                        Chuyến đã hủy
                                      </span>
                                    )}
                                  </span>
                                </div>
                                <div className="flex items-center gap-1 text-slate-200 truncate">
                                  <User size={11} className="text-blue-300 shrink-0" />
                                  <span className="truncate">
                                    {tote.transportInfo.driver?.fullName || 'Chưa rõ tài xế'}
                                    {tote.transportInfo.driver?.phone ? ` · ${tote.transportInfo.driver.phone}` : ''}
                                  </span>
                                </div>
                              </div>
                            )}

                            {/* Weight & Volume Progress Bars */}
                            <div className="space-y-1.5 pt-1 border-t border-slate-700/60">
                              <div>
                                <div className="flex justify-between text-[10px] font-semibold text-slate-300 mb-0.5">
                                  <span>Tải trọng hàng</span>
                                  <span className="font-mono">
                                    {Number(tote.currentWeightKg || 0).toFixed(1)}
                                    {tote.maxWeightKg ? ` / ${Number(tote.maxWeightKg)} kg (${weightPct ?? 0}%)` : ' kg'}
                                  </span>
                                </div>
                                <div className="w-full h-1.5 bg-slate-950 rounded-full overflow-hidden">
                                  <div
                                    className={`h-full transition-all ${renderBarColor(weightPct ?? 0)}`}
                                    style={{ width: `${weightPct ?? 0}%` }}
                                  />
                                </div>
                              </div>

                              <div>
                                <div className="flex justify-between text-[10px] font-semibold text-slate-300 mb-0.5">
                                  <span>Độ đầy thể tích</span>
                                  <span className="font-mono">{fillPct !== null ? `${fillPct}%` : '—'}</span>
                                </div>
                                <div className="w-full h-1.5 bg-slate-950 rounded-full overflow-hidden">
                                  <div
                                    className={`h-full transition-all ${renderBarColor(fillPct ?? 0)}`}
                                    style={{ width: `${fillPct ?? 0}%` }}
                                  />
                                </div>
                              </div>
                              {hasInboundPartialSort && (
                                <div className="text-[10px] text-slate-400 pt-0.5 flex items-center justify-between">
                                  <span>Lúc nhập bãi:</span>
                                  <span className="font-mono">
                                    {Number(tote.originalWeightKg).toFixed(1)} kg
                                    {origFillPct !== null ? ` · ${origFillPct}%` : ''}
                                  </span>
                                </div>
                              )}
                            </div>

                            {/* Action Buttons */}
                            <div className="flex items-center gap-2 pt-1">
                              <button
                                type="button"
                                onClick={() =>
                                  handleOpenToteDetailModal(tote.toteCode, {
                                    isInboundTote: isInbound,
                                    originFacilityName: tote.originFacilityName,
                                  })
                                }
                                className="flex-1 py-2 px-2.5 bg-amber-500 hover:bg-amber-400 text-slate-950 text-[11px] font-extrabold rounded-lg transition cursor-pointer"
                              >
                                Chi tiết & QR
                              </button>
                              {isOpen && onSealTote && (
                                <button
                                  type="button"
                                  onClick={() => onSealTote(activeExplorerZone, tote.toteCode)}
                                  className="py-2 px-2.5 bg-slate-700 hover:bg-slate-600 text-white text-[11px] font-bold rounded-lg transition flex items-center gap-1 cursor-pointer shrink-0"
                                  title="Đóng sọt niêm phong"
                                >
                                  <Lock size={12} />
                                  Đóng sọt
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
