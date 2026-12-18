import React, { useEffect, useState } from 'react';
import {
  Box,
  X,
  RefreshCw,
  Lock,
  CheckCircle2,
  Package,
  ShieldCheck,
  ArrowUp,
  AlertTriangle,
  Scale,
  Clock,
  Truck,
  User,
  Phone,
} from 'lucide-react';
import {
  extractShortToteCode,
  formatOpenDuration,
  normalizeStorageType,
  STORAGE_TYPE_THEME,
} from './warehouseFeedback';

interface TotePackageDetailModalProps {
  selectedToteModal: any | null;
  toteModalLoading: boolean;
  onClose: () => void;
  onSealTote?: (zoneCode: string, explicitToteCode?: string) => void;
}

export const TotePackageDetailModal: React.FC<TotePackageDetailModalProps> = ({
  selectedToteModal,
  toteModalLoading,
  onClose,
  onSealTote,
}) => {
  const [localIsSealed, setLocalIsSealed] = useState(false);

  useEffect(() => {
    setLocalIsSealed(false);
  }, [selectedToteModal?.toteCode]);

  if (!selectedToteModal && !toteModalLoading) return null;

  const toteCode = selectedToteModal?.toteCode || '';
  const shortCode = selectedToteModal?.shortCode || extractShortToteCode(toteCode);
  const storageType = normalizeStorageType(selectedToteModal?.storageType);
  const theme = STORAGE_TYPE_THEME[storageType];
  const isInbound =
    Boolean(selectedToteModal?.isInboundTote) || selectedToteModal?.status === 'INBOUND_ARRIVED';
  const isLoaded = selectedToteModal?.status === 'LOADED' && !isInbound;
  const isSealed = selectedToteModal?.status === 'SEALED' || isLoaded || isInbound || localIsSealed;
  const isLegacy = Boolean(selectedToteModal?.isLegacy);
  const zoneUpper = String(selectedToteModal?.zoneCode || '').toUpperCase();
  const isLocalZone =
    zoneUpper.includes('ZONE-W-LOCAL') ||
    zoneUpper.endsWith('-LOCAL') ||
    toteCode.toUpperCase().includes('ZONE-W-LOCAL');
  const qrCodeUrl = `https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(toteCode)}`;

  const goodsWeightKg = Number(selectedToteModal?.currentWeightKg || 0);
  const tareWeightKg =
    selectedToteModal?.tareWeightKg !== null && selectedToteModal?.tareWeightKg !== undefined
      ? Number(selectedToteModal.tareWeightKg)
      : 1.5;
  const grossWeightKg = Math.round((goodsWeightKg + tareWeightKg) * 100) / 100;
  const maxWeightKg =
    selectedToteModal?.maxWeightKg !== null && selectedToteModal?.maxWeightKg !== undefined
      ? Number(selectedToteModal.maxWeightKg)
      : null;

  const currentVolCm3 = Number(selectedToteModal?.currentVolumeCm3 || 0);
  const maxUsableVolCm3 =
    selectedToteModal?.maxUsableVolumeCm3 !== null && selectedToteModal?.maxUsableVolumeCm3 !== undefined
      ? Number(selectedToteModal.maxUsableVolumeCm3)
      : null;
  const weightPct = maxWeightKg && maxWeightKg > 0 ? Math.min(100, Math.round((goodsWeightKg / maxWeightKg) * 100)) : null;
  const volPct =
    maxUsableVolCm3 && maxUsableVolCm3 > 0 ? Math.min(100, Math.round((currentVolCm3 / maxUsableVolCm3) * 100)) : null;
  const origVolCm3 =
    selectedToteModal?.originalVolumeCm3 !== undefined && selectedToteModal?.originalVolumeCm3 !== null
      ? Number(selectedToteModal.originalVolumeCm3)
      : null;
  const origVolPct =
    origVolCm3 !== null && maxUsableVolCm3 && maxUsableVolCm3 > 0
      ? Math.min(100, Math.round((origVolCm3 / maxUsableVolCm3) * 100))
      : null;

  const duration = formatOpenDuration(selectedToteModal?.openedAt);
  const isFrozenOverdue =
    storageType === 'FROZEN' &&
    !isSealed &&
    Boolean(
      selectedToteModal?.isFrozenOverdue ||
        (selectedToteModal?.maxOpenMinutes && duration.minutes >= selectedToteModal.maxOpenMinutes)
    );

  const sortedPackages = [...(selectedToteModal?.packages || [])].sort((a: any, b: any) => {
    const ordA = a.placementOrder ?? Number.MAX_SAFE_INTEGER;
    const ordB = b.placementOrder ?? Number.MAX_SAFE_INTEGER;
    return ordA - ordB;
  });
  const pendingPackages = isInbound
    ? sortedPackages.filter((p: any) => !p.reSortedAtFacility)
    : sortedPackages;
  const reSortedPackages = isInbound
    ? sortedPackages.filter((p: any) => Boolean(p.reSortedAtFacility))
    : [];

  const handleSealClick = () => {
    setLocalIsSealed(true);
    if (onSealTote && selectedToteModal?.zoneCode) {
      onSealTote(selectedToteModal.zoneCode, selectedToteModal.toteCode);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in">
      <div className="bg-white w-full max-w-3xl rounded-2xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[92vh]">
        {/* Modal Header */}
        <div className="bg-slate-900 p-5 text-white flex items-center justify-between border-b border-slate-800 gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <Box size={26} className={`${theme.codeText} shrink-0`} />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className={`font-mono font-black text-2xl leading-none ${theme.codeText}`}>
                  {shortCode || 'Đang tải Sọt...'}
                </h3>
                <span className={`text-[10px] font-extrabold px-2 py-0.5 rounded border ${theme.badgeDark}`}>
                  {theme.label}
                </span>
                {isInbound ? (
                  <span className="text-[10px] font-extrabold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 px-2 py-0.5 rounded flex items-center gap-1">
                    <CheckCircle2 size={11} /> ĐÃ NHẬP KHO
                  </span>
                ) : isLoaded ? (
                  <span className="text-[10px] font-extrabold bg-blue-500/20 text-blue-200 border border-blue-400/50 px-2 py-0.5 rounded">
                    ĐÃ LÊN XE
                  </span>
                ) : isSealed ? (
                  <span className="text-[10px] font-extrabold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 px-2 py-0.5 rounded flex items-center gap-1">
                    <CheckCircle2 size={11} /> ĐÃ ĐÓNG
                  </span>
                ) : (
                  <span className="text-[10px] font-extrabold bg-amber-500/20 text-amber-300 border border-amber-500/40 px-2 py-0.5 rounded">
                    ĐANG MỞ
                  </span>
                )}
                {isLegacy && (
                  <span className="text-[10px] font-extrabold bg-slate-700 text-slate-200 border border-slate-500 px-2 py-0.5 rounded">
                    Sọt cũ
                  </span>
                )}
              </div>
              <p className="text-[11px] font-mono text-slate-400 mt-1 truncate">
                {toteCode} · Khu: {selectedToteModal?.zoneCode || '—'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white transition cursor-pointer shrink-0"
          >
            <X size={20} />
          </button>
        </div>

        {/* Modal Body */}
        {toteModalLoading ? (
          <div className="p-12 flex flex-col items-center justify-center space-y-3">
            <RefreshCw size={36} className="text-amber-500 animate-spin" />
            <p className="text-xs font-bold text-slate-600">Đang tải chi tiết sọt & thứ tự xếp kiện...</p>
          </div>
        ) : (
          <div className="p-5 md:p-6 space-y-5 overflow-y-auto flex-1">
            {isFrozenOverdue && (
              <div className="p-3.5 bg-red-50 border border-red-300 rounded-xl text-red-800 text-xs font-bold flex items-center gap-2 animate-pulse">
                <Clock size={16} className="text-red-600 shrink-0" />
                <span>
                  {selectedToteModal?.frozenWarning ||
                    `Sọt ${shortCode} đã mở ${duration.minutes} phút. Nên đóng sọt và đưa vào kho lạnh.`}
                </span>
              </div>
            )}

            {/* Weight & Volume Summary Strip */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
                <span className="text-[10px] font-bold uppercase text-slate-500 flex items-center gap-1">
                  <Scale size={12} /> Tải hàng + Vỏ sọt
                </span>
                <div className="text-sm font-black text-slate-900 font-mono">
                  {goodsWeightKg.toFixed(2)} + {tareWeightKg.toFixed(1)} ={' '}
                  <span className="text-amber-700">{grossWeightKg.toFixed(2)} kg</span>
                </div>
                <p className="text-[10px] text-slate-500">
                  {maxWeightKg ? `Giới hạn hàng: ${maxWeightKg} kg (${weightPct ?? 0}%)` : 'Sọt cũ không có snapshot giới hạn'}
                </p>
                {isInbound &&
                  reSortedPackages.length > 0 &&
                  selectedToteModal?.originalWeightKg !== undefined &&
                  selectedToteModal?.originalWeightKg !== null && (
                    <p className="text-[10px] text-slate-400">
                      Lúc nhập bãi: {Number(selectedToteModal.originalWeightKg).toFixed(2)} kg hàng
                    </p>
                  )}
              </div>

              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
                <span className="text-[10px] font-bold uppercase text-slate-500">Thể tích lấp đầy</span>
                <div className="text-sm font-black text-slate-900 font-mono">
                  {volPct !== null ? `${volPct}%` : '—'}
                </div>
                <p className="text-[10px] text-slate-500">
                  {Math.round(currentVolCm3).toLocaleString('vi-VN')}
                  {maxUsableVolCm3 ? ` / ${Math.round(maxUsableVolCm3).toLocaleString('vi-VN')} cm³` : ' cm³'}
                </p>
                {isInbound && reSortedPackages.length > 0 && origVolCm3 !== null && (
                  <p className="text-[10px] text-slate-400">
                    Lúc nhập bãi: {origVolPct !== null ? `${origVolPct}% · ` : ''}
                    {Math.round(origVolCm3).toLocaleString('vi-VN')} cm³
                  </p>
                )}
              </div>

              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
                <span className="text-[10px] font-bold uppercase text-slate-500">
                  {isInbound ? 'Kiện chờ phân loại' : 'Số kiện / Thời gian mở'}
                </span>
                <div className="text-sm font-black text-slate-900">
                  {isInbound ? `${pendingPackages.length} kiện` : `${sortedPackages.length} kiện`}
                  {storageType === 'FROZEN' && !isSealed && (
                    <span className={`ml-2 font-mono text-xs ${isFrozenOverdue ? 'text-red-600' : 'text-sky-700'}`}>
                      · {duration.label}
                    </span>
                  )}
                </div>
                <p className="text-[10px] text-slate-500">
                  {isInbound && reSortedPackages.length > 0
                    ? `Gốc nhập: ${sortedPackages.length} · Đã phân: ${reSortedPackages.length}`
                    : selectedToteModal?.sealedAt
                    ? `Đóng lúc: ${selectedToteModal.sealedAt}`
                    : 'Sọt đang tiếp nhận hàng'}
                </p>
              </div>
            </div>

            {/* Scannable 2D QR Code Container for Truck Loading */}
            <div className="bg-slate-900 text-white p-4 rounded-2xl border border-slate-800 flex flex-col sm:flex-row items-center gap-4 shadow-md">
              {isSealed ? (
                <div className="bg-white p-2.5 rounded-xl border-4 border-amber-400 shadow-lg shrink-0">
                  <img
                    src={qrCodeUrl}
                    alt={`QR Code ${toteCode}`}
                    className="w-32 h-32 object-contain"
                  />
                </div>
              ) : (
                <div className="w-32 h-32 bg-slate-800/90 rounded-xl border-2 border-dashed border-amber-500/50 flex flex-col items-center justify-center p-3 text-center shrink-0 space-y-1.5">
                  <Lock size={28} className="text-amber-400" />
                  <span className="text-[11px] font-bold text-amber-300">Chưa đóng sọt</span>
                  <span className="text-[9px] text-slate-400 leading-tight">Mã QR hiện sau khi đóng sọt</span>
                </div>
              )}

              <div className="space-y-2.5 flex-1 text-center sm:text-left">
                <div>
                  <span className="text-[10px] font-bold text-amber-400 uppercase tracking-widest block">
                    {isSealed
                      ? isLocalZone
                        ? 'MÃ QR SỌT GIAO NỘI VÙNG (SHIPPER XE MÁY):'
                        : 'MÃ QR QUÉT BỐC LÊN XE TẢI:'
                      : 'SỌT ĐANG MỞ — CHƯA CHỐT NIÊM PHONG:'}
                  </span>
                  <h4 className="font-mono text-lg font-black text-white break-all">{toteCode}</h4>
                </div>

                {!isSealed ? (
                  <button
                    type="button"
                    onClick={handleSealClick}
                    className="w-full py-2.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs rounded-xl shadow transition flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <Lock size={15} />
                    <span>
                      {isLocalZone ? 'ĐÓNG SỌT & TẠO MÃ QR GIAO HÀNG' : 'ĐÓNG SỌT & TẠO MÃ QR LÊN XE'}
                    </span>
                  </button>
                ) : (
                  <div className="py-2 px-3 bg-emerald-950/80 border border-emerald-500/50 rounded-xl text-emerald-300 font-extrabold text-xs flex items-center justify-center sm:justify-start gap-1.5">
                    <ShieldCheck size={16} />
                    {isInbound
                      ? 'Sọt đã hạ xuống bãi nhập kho — chờ xé niêm phong & quét phân loại từng kiện.'
                      : isLoaded
                        ? isLocalZone
                          ? 'Sọt đã giao cho Shipper đi phát nội vùng.'
                          : 'Sọt đã được bốc lên xe tải.'
                        : isLocalZone
                          ? 'Sọt đã đóng! Sẵn sàng phân tuyến AI & giao Shipper đi phát.'
                          : 'Sọt đã đóng! Tài xế có thể quét mã QR để bốc lên xe.'}
                  </div>
                )}
              </div>
            </div>

            {/* Assigned Linehaul Truck & Driver Info (when LOADED or INBOUND_ARRIVED) */}
            {(isLoaded || isInbound) && selectedToteModal?.transportInfo && (
              <div className="p-4 rounded-2xl bg-blue-50/90 border border-blue-200 grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="flex items-start gap-2.5">
                  <div className="p-2 rounded-xl bg-blue-600 text-white shrink-0">
                    <Truck size={16} />
                  </div>
                  <div className="min-w-0">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-blue-700 block">
                      {isInbound ? 'Phương tiện đã chở tới' : 'Phương tiện vận chuyển'}
                    </span>
                    <div className="text-sm font-black text-slate-900 font-mono flex flex-wrap items-center gap-1.5 mt-0.5">
                      <span>{selectedToteModal.transportInfo.vehicle?.plateNumber || 'Chưa gắn biển số'}</span>
                      {selectedToteModal.transportInfo.vehicle?.isRefrigerated && (
                        <span className="text-[10px] font-sans font-bold px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 border border-sky-300">
                          Xe đông lạnh
                        </span>
                      )}
                      {selectedToteModal.transportInfo.shipmentStatus === 'CANCELLED' && (
                        <span className="text-[10px] font-sans font-extrabold px-1.5 py-0.5 rounded bg-red-100 text-red-700 border border-red-300">
                          Chuyến đã hủy
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-slate-600 mt-0.5 truncate">
                      {selectedToteModal.transportInfo.vehicle?.vehicleTypeName || 'Xe tải trung chuyển'} · Chuyến{' '}
                      <span className="font-mono font-bold text-slate-800">
                        {selectedToteModal.transportInfo.shipmentCode}
                      </span>
                    </p>
                  </div>
                </div>

                <div className="flex items-start gap-2.5">
                  <div className="p-2 rounded-xl bg-slate-800 text-white shrink-0">
                    <User size={16} />
                  </div>
                  <div className="min-w-0">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block">
                      Tài xế phụ trách
                    </span>
                    <div className="text-sm font-extrabold text-slate-900 truncate mt-0.5">
                      {selectedToteModal.transportInfo.driver?.fullName || 'Chưa phân công tài xế'}
                    </div>
                    <p className="text-[11px] text-slate-600 mt-0.5 flex items-center gap-1.5 flex-wrap">
                      {selectedToteModal.transportInfo.driver?.phone && (
                        <span className="inline-flex items-center gap-1 font-mono">
                          <Phone size={11} className="text-slate-400" />
                          {selectedToteModal.transportInfo.driver.phone}
                        </span>
                      )}
                      {selectedToteModal.transportInfo.routeCode && (
                        <span className="font-mono text-[10px] text-slate-500">
                          · Tuyến {selectedToteModal.transportInfo.routeCode}
                        </span>
                      )}
                    </p>
                  </div>
                </div>
              </div>
            )}

            {/* Packages List Header */}
            <div className="flex items-center justify-between border-b border-slate-200 pb-2">
              <h4 className="text-xs font-extrabold text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
                <Package size={16} className="text-amber-600" />
                {isInbound
                  ? `Kiện còn trong sọt chờ phân loại (${pendingPackages.length} kiện)`
                  : `Thứ tự xếp kiện trong sọt (Đáy → Trên cùng · ${pendingPackages.length} kiện)`}
              </h4>
            </div>

            {/* Packages List sorted bottom -> top */}
            {pendingPackages.length > 0 ? (
              <div className="space-y-2.5">
                {pendingPackages.map((pkg: any, idx: number) => {
                  const orderNum = pkg.placementOrder ?? idx + 1;
                  const rot = pkg.rotatedDims;
                  const dimsText =
                    pkg.length && pkg.width && pkg.height
                      ? `${Number(pkg.length)}×${Number(pkg.width)}×${Number(pkg.height)} cm`
                      : 'Chưa có kích thước';
                  const rotText =
                    rot && rot.lengthCm && rot.widthCm && rot.heightCm
                      ? `${rot.lengthCm}×${rot.widthCm}×${rot.heightCm} cm`
                      : null;

                  return (
                    <div
                      key={pkg.id || idx}
                      className={`p-3.5 rounded-xl border transition space-y-2 shadow-xs ${
                        pkg.placeOnTop
                          ? 'bg-orange-50/70 border-orange-300'
                          : 'bg-slate-50 border-slate-200 hover:bg-white'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-slate-900 text-amber-400 font-mono font-black text-xs shrink-0">
                            #{orderNum}
                          </span>
                          <span className="font-mono font-extrabold text-xs text-slate-900 bg-white px-2 py-0.5 rounded border border-slate-300">
                            {pkg.orderCode}
                          </span>
                          {pkg.packageCode && pkg.packageCode !== pkg.orderCode && (
                            <span className="font-mono text-[10px] text-slate-500">({pkg.packageCode})</span>
                          )}
                          {pkg.placeOnTop && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-black bg-orange-600 text-white px-2 py-0.5 rounded-full">
                              <ArrowUp size={10} /> ĐẶT TRÊN CÙNG
                            </span>
                          )}
                          {pkg.keepUpright && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold bg-sky-100 text-sky-800 border border-sky-300 px-2 py-0.5 rounded-full">
                              ⬆ GIỮ THẲNG ĐỨNG
                            </span>
                          )}
                          {pkg.isFragile && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-300 px-2 py-0.5 rounded-full">
                              <AlertTriangle size={10} /> Dễ vỡ
                            </span>
                          )}
                        </div>
                        <span className="text-[10px] font-semibold text-slate-400">{pkg.scannedAt}</span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs pt-1.5 border-t border-slate-200/80">
                        <div>
                          <span className="text-slate-400 text-[10px] block">Kích thước (D×R×C):</span>
                          <strong className="font-mono text-slate-800">{dimsText}</strong>
                          {rotText && rotText !== dimsText && (
                            <span className="text-[10px] text-slate-500 block font-mono">Xoay xếp: {rotText}</span>
                          )}
                        </div>
                        <div>
                          <span className="text-slate-400 text-[10px] block">Cân nặng:</span>
                          <strong className="font-mono text-slate-800">
                            {pkg.weight !== null && pkg.weight !== undefined ? `${Number(pkg.weight).toFixed(2)} kg` : '—'}
                          </strong>
                        </div>
                        <div>
                          <span className="text-slate-400 text-[10px] block">Người nhận / Đích:</span>
                          <strong className="text-slate-800 block truncate">{pkg.receiverName}</strong>
                          <span className="text-[10px] text-slate-500 block truncate">{pkg.destinationFacilityName}</span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="p-8 text-center border-2 border-dashed border-slate-200 rounded-xl space-y-1">
                <Package size={36} className="text-slate-400 mx-auto" />
                <p className="text-xs font-bold text-slate-600">
                  {isInbound && reSortedPackages.length > 0
                    ? 'Tất cả kiện trong sọt nhập này đã được phân loại sang sọt mới.'
                    : 'Sọt này hiện chưa có bưu kiện nào.'}
                </p>
              </div>
            )}

            {isInbound && reSortedPackages.length > 0 && (
              <div className="pt-2 border-t border-slate-200 space-y-2">
                <h5 className="text-[11px] font-extrabold text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
                  <CheckCircle2 size={14} className="text-emerald-600" />
                  Đã quét phân loại sang sọt mới ({reSortedPackages.length} kiện)
                </h5>
                <div className="space-y-1.5">
                  {reSortedPackages.map((pkg: any, idx: number) => (
                    <div
                      key={pkg.id || `resorted-${idx}`}
                      className="px-3 py-2 rounded-lg bg-emerald-50/60 border border-emerald-200/80 flex flex-wrap items-center justify-between gap-2 text-xs"
                    >
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span className="font-mono font-bold text-slate-700">{pkg.orderCode}</span>
                        <span className="text-slate-500 truncate">{pkg.receiverName}</span>
                      </div>
                      <span className="inline-flex items-center gap-1 font-mono font-bold text-[11px] bg-emerald-100 text-emerald-800 border border-emerald-300 px-2 py-0.5 rounded-full">
                        → {pkg.reSortedToteCode || 'Sọt mới'}
                        {pkg.reSortedZoneCode ? ` · ${pkg.reSortedZoneCode}` : ''}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Modal Footer */}
        <div className="bg-slate-50 p-4 border-t border-slate-200 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs rounded-xl transition cursor-pointer"
          >
            Đóng
          </button>
        </div>
      </div>
    </div>
  );
};
