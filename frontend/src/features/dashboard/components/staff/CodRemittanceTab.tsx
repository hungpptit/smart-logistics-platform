import React, { useState, useEffect, useMemo } from 'react';
import {
  Banknote,
  Search,
  RefreshCw,
  Eye,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Clock,
  ChevronLeft,
  ChevronRight,
  ShieldAlert,
  Calendar,
  User,
} from 'lucide-react';
import { api } from '../../../../services/api';
import { codService, type CodRemittance } from '../../../../services/cod.service';
import { formatVND, parseCurrencyInput, formatVietnamDateTime } from '../../../../lib/utils';
import { Toast } from '../../../../components/ui/Toast';

interface NormalizedRemittanceRow {
  key: string;
  orderCode: string;
  receiverName: string;
  receiverPhone: string;
  includesCod: boolean;
  includesShipping: boolean;
  remittedCod: number;
  remittedShipping: number;
  remittedTotal: number;
  expectedCod: number;
  expectedShipping: number;
  hasCodDiff: boolean;
  hasShippingDiff: boolean;
  isAutoFallback: boolean;
  notes: string[];
}

function normalizeRemittanceRow(item: any, idx: number): NormalizedRemittanceRow {
  const op = item.orderPayment;
  const orderCode = item.orderCode || op?.order?.orderCode || `DON-${idx + 1}`;
  const receiverName = item.receiverName || op?.order?.receiverName || 'Người nhận';
  const receiverPhone = item.receiverPhone || op?.order?.receiverPhone || '';

  const rawCod = Number(item.codAmount ?? 0) || 0;
  const rawShip = Number(item.shippingAmount ?? 0) || 0;
  const rawAmount = Number(item.amount ?? 0) || 0;
  const isLegacyItem =
    typeof item.isLegacyItem === 'boolean'
      ? item.isLegacyItem
      : rawCod === 0 && rawShip === 0 && rawAmount > 0;

  const includesCod =
    typeof item.includesCod === 'boolean' ? item.includesCod : isLegacyItem || rawCod > 0;
  const includesShipping =
    typeof item.includesShipping === 'boolean' ? item.includesShipping : rawShip > 0;

  const remittedCod = includesCod ? (isLegacyItem ? rawAmount : rawCod) : 0;
  const remittedShipping = includesShipping ? rawShip : 0;
  const remittedTotal = rawAmount > 0 ? rawAmount : remittedCod + remittedShipping;

  const expectedCod = includesCod
    ? Number(item.expectedCodAmount ?? item.finalCodAmount ?? op?.finalCodAmount ?? remittedCod) || 0
    : 0;

  let expectedShipping = 0;
  if (includesShipping) {
    if (item.expectedShippingAmount !== undefined && item.expectedShippingAmount !== null) {
      expectedShipping = Number(item.expectedShippingAmount) || 0;
    } else if (op && (op.finalShippingFee !== undefined || op.finalInsuranceFee !== undefined)) {
      expectedShipping = (Number(op.finalShippingFee ?? 0) || 0) + (Number(op.finalInsuranceFee ?? 0) || 0);
    } else if (item.finalShippingFee !== undefined || item.finalInsuranceFee !== undefined) {
      expectedShipping =
        (Number(item.finalShippingFee ?? 0) || 0) + (Number(item.finalInsuranceFee ?? 0) || 0);
    } else {
      expectedShipping = remittedShipping;
    }
  }

  const codNote = includesCod ? String(item.codCollectionNote || op?.codCollectionNote || '').trim() : '';
  const shippingNote = includesShipping
    ? String(item.shippingCollectionNote || op?.shippingCollectionNote || '').trim()
    : '';
  const notes: string[] = [];
  if (codNote) notes.push(includesShipping ? `COD: ${codNote}` : codNote);
  if (shippingNote) notes.push(`Cước: ${shippingNote}`);

  return {
    key: String(item.id || item.orderId || idx),
    orderCode,
    receiverName,
    receiverPhone,
    includesCod,
    includesShipping,
    remittedCod,
    remittedShipping,
    remittedTotal,
    expectedCod,
    expectedShipping,
    hasCodDiff: includesCod && remittedCod !== expectedCod,
    hasShippingDiff: includesShipping && expectedShipping > 0 && remittedShipping !== expectedShipping,
    isAutoFallback: `${codNote} ${shippingNote}`.includes('AUTO_FALLBACK'),
    notes,
  };
}

export const CodRemittanceTab: React.FC = () => {
  // State danh sách & phân trang
  const [remittances, setRemittances] = useState<CodRemittance[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [pagination, setPagination] = useState({
    page: 1,
    limit: 10,
    total: 0,
    totalPages: 1,
  });

  // State bộ lọc
  const [statusFilter, setStatusFilter] = useState<string>('PENDING');
  const [shipperFilter, setShipperFilter] = useState<string>('');
  const [fromDate, setFromDate] = useState<string>('');
  const [toDate, setToDate] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Danh sách shipper/tài xế để lọc
  const [shippers, setShippers] = useState<Array<{ id: string; fullName: string; employeeCode: string; phone?: string }>>([]);

  // State Toast
  const [toast, setToast] = useState<{ isVisible: boolean; message: string; type: 'success' | 'error' }>({
    isVisible: false,
    message: '',
    type: 'success',
  });

  const showToast = (message: string, type: 'success' | 'error' = 'success') => {
    setToast({ isVisible: true, message, type });
    setTimeout(() => {
      setToast((prev) => ({ ...prev, isVisible: false }));
    }, 4000);
  };

  // State xem chi tiết phiếu
  const [selectedRemittance, setSelectedRemittance] = useState<CodRemittance | null>(null);
  const [detailLoading, setDetailLoading] = useState<boolean>(false);
  const [isDetailModalOpen, setIsDetailModalOpen] = useState<boolean>(false);

  // State Modal Xác nhận (Confirm Remittance)
  const [isConfirmModalOpen, setIsConfirmModalOpen] = useState<boolean>(false);
  const [confirmActualAmount, setConfirmActualAmount] = useState<string>('');
  const [confirmNote, setConfirmNote] = useState<string>('');
  const [confirmSubmitting, setConfirmSubmitting] = useState<boolean>(false);
  const [isConfirmStepTwo, setIsConfirmStepTwo] = useState<boolean>(false);

  // State Modal Từ chối (Reject Remittance)
  const [isRejectModalOpen, setIsRejectModalOpen] = useState<boolean>(false);
  const [rejectReason, setRejectReason] = useState<string>('');
  const [rejectSubmitting, setRejectSubmitting] = useState<boolean>(false);

  // Tải danh sách tài xế để chọn lọc
  useEffect(() => {
    const fetchDrivers = async () => {
      try {
        const res = await api.get('/drivers', { limit: 100 });
        if (res.data) {
          const list = Array.isArray(res.data) ? res.data : (res.data as any).items || [];
          setShippers(list);
        }
      } catch (err) {
        console.warn('Cannot fetch drivers for filter:', err);
      }
    };
    fetchDrivers();
  }, []);

  // Tải danh sách phiếu
  const fetchRemittances = async (page: number = pagination.page) => {
    setLoading(true);
    try {
      const data = await codService.getRemittances({
        status: statusFilter === 'ALL' ? undefined : statusFilter,
        shipperId: shipperFilter || undefined,
        fromDate: fromDate || undefined,
        toDate: toDate || undefined,
        page,
        limit: pagination.limit,
      });
      setRemittances(data.items || []);
      setPagination(data.pagination || { page: 1, limit: 10, total: 0, totalPages: 1 });
    } catch (err: any) {
      showToast(err.message || 'Không thể tải danh sách phiếu nộp tiền COD', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchRemittances(1);
  }, [statusFilter, shipperFilter, fromDate, toDate]);

  // Lọc tìm kiếm theo mã phiếu hoặc tên shipper trên UI
  const filteredRemittances = useMemo(() => {
    if (!searchQuery.trim()) return remittances;
    const q = searchQuery.trim().toLowerCase();
    return remittances.filter(
      (r) =>
        r.code.toLowerCase().includes(q) ||
        r.shipper?.fullName?.toLowerCase().includes(q) ||
        r.shipper?.employeeCode?.toLowerCase().includes(q)
    );
  }, [remittances, searchQuery]);

  // Xem chi tiết phiếu
  const handleOpenDetail = async (remittance: CodRemittance) => {
    setSelectedRemittance(remittance);
    setIsDetailModalOpen(true);
    setDetailLoading(true);
    try {
      const detail = await codService.getRemittanceById(remittance.id);
      setSelectedRemittance(detail);
    } catch (err: any) {
      showToast(err.message || 'Không thể tải chi tiết phiếu nộp tiền', 'error');
    } finally {
      setDetailLoading(false);
    }
  };

  // Mở modal xác nhận
  const handleOpenConfirm = (remittance: CodRemittance) => {
    setSelectedRemittance(remittance);
    setConfirmActualAmount(String(remittance.expectedAmount || 0));
    setConfirmNote('');
    setIsConfirmStepTwo(false);
    setIsConfirmModalOpen(true);
  };

  // Tính chênh lệch khi xác nhận
  const calculatedDifference = useMemo(() => {
    if (!selectedRemittance) return 0;
    const actual = parseCurrencyInput(confirmActualAmount);
    const expected = Number(selectedRemittance.expectedAmount) || 0;
    return actual - expected;
  }, [confirmActualAmount, selectedRemittance]);

  // Gửi xác nhận phiếu
  const handleConfirmSubmit = async () => {
    if (!selectedRemittance) return;
    if (!confirmActualAmount || !confirmActualAmount.trim()) {
      showToast('Vui lòng nhập số tiền thực nhận (không được để trống)!', 'error');
      return;
    }
    const actual = parseCurrencyInput(confirmActualAmount);
    if (isNaN(actual) || actual < 0) {
      showToast('Vui lòng nhập số tiền thực nhận hợp lệ (lớn hơn hoặc bằng 0)', 'error');
      return;
    }

    if (calculatedDifference !== 0 && !confirmNote.trim()) {
      showToast('Số tiền thực nhận bị lệch so với phiếu. Bắt buộc nhập ghi chú giải trình!', 'error');
      return;
    }

    setConfirmSubmitting(true);
    try {
      await codService.confirmRemittance(selectedRemittance.id, {
        actualAmount: actual,
        note: confirmNote.trim() || undefined,
      });
      showToast(`Đã xác nhận thu tiền thành công cho phiếu ${selectedRemittance.code}!`, 'success');
      setIsConfirmModalOpen(false);
      setIsDetailModalOpen(false);
      fetchRemittances(pagination.page);
    } catch (err: any) {
      showToast(err.message || 'Xác nhận nộp tiền thất bại', 'error');
    } finally {
      setConfirmSubmitting(false);
    }
  };

  // Mở modal từ chối
  const handleOpenReject = (remittance: CodRemittance) => {
    setSelectedRemittance(remittance);
    setRejectReason('');
    setIsRejectModalOpen(true);
  };

  // Gửi từ chối phiếu
  const handleRejectSubmit = async () => {
    if (!selectedRemittance) return;
    if (!rejectReason || !rejectReason.trim()) {
      showToast('Bắt buộc phải nhập lý do từ chối phiếu nộp tiền!', 'error');
      return;
    }

    setRejectSubmitting(true);
    try {
      await codService.rejectRemittance(selectedRemittance.id, {
        rejectReason: rejectReason.trim(),
      });
      showToast(`Đã từ chối phiếu nộp tiền ${selectedRemittance.code}!`, 'success');
      setIsRejectModalOpen(false);
      setIsDetailModalOpen(false);
      fetchRemittances(pagination.page);
    } catch (err: any) {
      showToast(err.message || 'Từ chối phiếu nộp tiền thất bại', 'error');
    } finally {
      setRejectSubmitting(false);
    }
  };

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'PENDING':
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200">
            <Clock size={12} className="animate-spin text-amber-600" />
            Chờ đối soát nộp
          </span>
        );
      case 'CONFIRMED':
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
            <CheckCircle2 size={12} className="text-emerald-600" />
            Đã duyệt nộp quỹ
          </span>
        );
      case 'REJECTED':
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200">
            <XCircle size={12} className="text-rose-600" />
            Bị từ chối
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-gray-100 text-gray-700">
            {status}
          </span>
        );
    }
  };

  return (
    <div className="space-y-6">
      {/* Header section */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-6 rounded-xl border border-gray-200 shadow-sm">
        <div>
          <div className="flex items-center gap-2.5 text-[#bc0100]">
            <Banknote size={24} className="shrink-0" />
            <h1 className="text-xl font-bold uppercase tracking-tight text-gray-900 font-montserrat">
              Quản Lý Nộp Tiền COD
            </h1>
          </div>
          <p className="text-sm text-gray-500 mt-1">
            Tiếp nhận, kiểm đếm tiền mặt thực tế từ Shipper và xác nhận vào quỹ bưu cục.
          </p>
        </div>
        <button
          onClick={() => fetchRemittances(pagination.page)}
          disabled={loading}
          className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
        >
          <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
          <span>Làm mới</span>
        </button>
      </div>

      {/* Filter and Search Bar */}
      <div className="bg-white p-5 rounded-xl border border-gray-200 shadow-sm space-y-4">
        {/* Status Filter Tabs */}
        <div className="flex flex-wrap items-center gap-2 border-b border-gray-100 pb-4">
          {[
            { id: 'PENDING', label: 'Chờ duyệt (PENDING)' },
            { id: 'CONFIRMED', label: 'Đã duyệt (CONFIRMED)' },
            { id: 'REJECTED', label: 'Đã từ chối (REJECTED)' },
            { id: 'ALL', label: 'Tất cả trạng thái' },
          ].map((st) => (
            <button
              key={st.id}
              onClick={() => setStatusFilter(st.id)}
              className={`px-4 py-2 rounded-lg text-sm font-semibold transition-all cursor-pointer ${
                statusFilter === st.id
                  ? 'bg-[#161D25] text-white shadow-sm'
                  : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
              }`}
            >
              {st.label}
            </button>
          ))}
        </div>

        {/* Search, Shipper & Date Range */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 pt-1">
          <div className="md:col-span-4 relative">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" size={16} />
            <input
              type="text"
              placeholder="Tìm theo mã phiếu, tên hoặc mã NV..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-10 pr-4 py-2 text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#bc0100]/20 focus:border-[#bc0100]"
            />
          </div>

          <div className="md:col-span-3 relative flex items-center">
            <User size={16} className="absolute left-3 text-gray-400 pointer-events-none" />
            <select
              value={shipperFilter}
              onChange={(e) => setShipperFilter(e.target.value)}
              className="w-full pl-9 pr-3 py-2 text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#bc0100]/20 focus:border-[#bc0100] text-gray-700 cursor-pointer"
            >
              <option value="">Tất cả shipper / tài xế</option>
              {shippers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.fullName} ({s.employeeCode})
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-2 flex items-center gap-1.5">
            <Calendar size={16} className="text-gray-400 shrink-0" />
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="w-full px-2.5 py-2 text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#bc0100]/20 focus:border-[#bc0100]"
              title="Từ ngày"
            />
          </div>

          <div className="md:col-span-2 flex items-center gap-1.5">
            <Calendar size={16} className="text-gray-400 shrink-0" />
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="w-full px-2.5 py-2 text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#bc0100]/20 focus:border-[#bc0100]"
              title="Đến ngày"
            />
          </div>

          <div className="md:col-span-1 flex items-center justify-end">
            {(shipperFilter || fromDate || toDate || searchQuery || statusFilter !== 'PENDING') && (
              <button
                onClick={() => {
                  setStatusFilter('PENDING');
                  setShipperFilter('');
                  setFromDate('');
                  setToDate('');
                  setSearchQuery('');
                }}
                className="text-xs text-gray-500 hover:text-red-600 underline cursor-pointer"
              >
                Đặt lại
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Main Table */}
      <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-gray-600">
            <thead className="bg-[#161D25] text-white uppercase text-xs tracking-wider">
              <tr>
                <th className="py-3.5 px-4 font-semibold">Mã phiếu</th>
                <th className="py-3.5 px-4 font-semibold">Tài xế / Shipper</th>
                <th className="py-3.5 px-4 font-semibold">Số tiền cần nộp</th>
                <th className="py-3.5 px-4 font-semibold">Thực nhận tại quầy</th>
                <th className="py-3.5 px-4 font-semibold">Chênh lệch</th>
                <th className="py-3.5 px-4 font-semibold">Trạng thái</th>
                <th className="py-3.5 px-4 font-semibold">Thời gian tạo</th>
                <th className="py-3.5 px-4 font-semibold text-center">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loading ? (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-gray-400">
                    <RefreshCw className="animate-spin mx-auto mb-2 text-[#bc0100]" size={24} />
                    <span className="text-sm">Đang tải danh sách phiếu nộp tiền...</span>
                  </td>
                </tr>
              ) : filteredRemittances.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-14 text-center text-gray-400">
                    <Banknote className="mx-auto mb-2 text-gray-300" size={32} />
                    <p className="text-base font-semibold text-gray-700">Không tìm thấy phiếu nộp tiền nào</p>
                    <p className="text-xs text-gray-400 mt-1">
                      Thử thay đổi bộ lọc trạng thái hoặc khoảng ngày để tìm kiếm.
                    </p>
                  </td>
                </tr>
              ) : (
                filteredRemittances.map((item) => {
                  const isDiff = item.difference && Number(item.difference) !== 0;
                  return (
                    <tr key={item.id} className="hover:bg-gray-50/80 transition-colors">
                      <td className="py-3.5 px-4 font-medium text-gray-900">
                        <span className="font-mono text-xs font-semibold text-[#bc0100] bg-red-50 px-2 py-0.5 rounded">
                          {item.code}
                        </span>
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="font-semibold text-gray-900">{item.shipper?.fullName || 'Tài xế'}</div>
                        <div className="text-xs text-gray-400">
                          {item.shipper?.employeeCode} • {item.shipper?.phone}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 font-semibold text-gray-900">
                        <div>{formatVND(item.expectedAmount)}</div>
                        <div className="text-xs font-normal text-gray-500">
                          {item.ordersCount ?? (item.orders?.length || item.items?.length || 0)} đơn
                          {(item.codAmount !== undefined || item.shippingAmount !== undefined) && (
                            <> • COD {formatVND(item.codAmount ?? 0)} • Cước {formatVND(item.shippingAmount ?? 0)}</>
                          )}
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        {item.status === 'CONFIRMED' && item.actualAmount !== null && item.actualAmount !== undefined ? (
                          <span className="font-semibold text-emerald-700">
                            {formatVND(item.actualAmount)}
                          </span>
                        ) : (
                          <span className="text-gray-400 font-semibold">—</span>
                        )}
                      </td>
                      <td className="py-3.5 px-4">
                        {item.status === 'CONFIRMED' ? (
                          isDiff ? (
                            <span
                              className={`inline-flex items-center gap-1 font-semibold text-xs px-2 py-0.5 rounded ${
                                Number(item.difference) > 0
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : 'bg-rose-50 text-rose-700'
                              }`}
                            >
                              <AlertTriangle size={12} />
                              {Number(item.difference) > 0 ? '+' : ''}
                              {formatVND(item.difference)}
                            </span>
                          ) : (
                            <span className="text-gray-400 text-xs">Khớp 100%</span>
                          )
                        ) : (
                          <span className="text-gray-400 font-semibold">—</span>
                        )}
                      </td>
                      <td className="py-3.5 px-4">
                        {getStatusBadge(item.status)}
                        {item.status === 'REJECTED' && item.rejectReason && (
                          <div
                            className="text-[11px] text-rose-600 truncate max-w-[150px] mt-1 cursor-help"
                            title={item.rejectReason}
                          >
                            Lý do: {item.rejectReason}
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-xs text-gray-500">
                        {formatVietnamDateTime(item.createdAt)}
                      </td>
                      <td className="py-3.5 px-4 text-center">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            onClick={() => handleOpenDetail(item)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-md transition-colors cursor-pointer"
                            title="Xem chi tiết đơn trong phiếu"
                          >
                            <Eye size={14} />
                            <span>Chi tiết</span>
                          </button>

                          {item.status === 'PENDING' && (
                            <>
                              <button
                                onClick={() => handleOpenConfirm(item)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-md transition-colors cursor-pointer shadow-sm"
                                title="Xác nhận đã nhận tiền mặt"
                              >
                                <CheckCircle2 size={14} />
                                <span>Xác nhận</span>
                              </button>
                              <button
                                onClick={() => handleOpenReject(item)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-rose-600 bg-rose-50 hover:bg-rose-100 rounded-md transition-colors cursor-pointer"
                                title="Từ chối phiếu nộp"
                              >
                                <XCircle size={14} />
                                <span>Từ chối</span>
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination bar */}
        {pagination.totalPages > 1 && (
          <div className="flex items-center justify-between px-6 py-4 bg-gray-50 border-t border-gray-200">
            <span className="text-xs text-gray-500">
              Hiển thị trang <span className="font-semibold text-gray-700">{pagination.page}</span> /{' '}
              <span className="font-semibold text-gray-700">{pagination.totalPages}</span> (Tổng{' '}
              <span className="font-semibold text-gray-700">{pagination.total}</span> phiếu)
            </span>
            <div className="flex items-center gap-2">
              <button
                onClick={() => fetchRemittances(pagination.page - 1)}
                disabled={pagination.page <= 1 || loading}
                className="p-1.5 rounded-lg border border-gray-200 text-gray-600 hover:bg-white disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                <ChevronLeft size={16} />
              </button>
              <button
                onClick={() => fetchRemittances(pagination.page + 1)}
                disabled={pagination.page >= pagination.totalPages || loading}
                className="p-1.5 rounded-lg border border-gray-200 text-gray-600 hover:bg-white disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                <ChevronRight size={16} />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* MODAL 1: CHI TIẾT PHIẾU NỘP TIỀN */}
      {isDetailModalOpen && selectedRemittance && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden border border-gray-100">
            {/* Modal Header */}
            <div className="p-6 bg-[#161D25] text-white flex items-center justify-between shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-white/10 flex items-center justify-center text-amber-400">
                  <Banknote size={22} />
                </div>
                <div>
                  <h3 className="text-lg font-bold font-montserrat tracking-tight flex items-center gap-2">
                    Chi Tiết Phiếu Nộp Tiền: {selectedRemittance.code}
                  </h3>
                  <p className="text-xs text-gray-300">
                    Bưu cục tiếp nhận: {selectedRemittance.facility?.facilityName || 'Bưu cục'}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setIsDetailModalOpen(false)}
                className="p-1.5 rounded-lg text-gray-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
              >
                ✕
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-6 overflow-y-auto space-y-6">
              {/* Summary metadata cards */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4 bg-gray-50 p-4 rounded-xl border border-gray-200 text-sm">
                <div>
                  <span className="text-xs text-gray-400 block">Shipper nộp tiền:</span>
                  <span className="font-semibold text-gray-900">{selectedRemittance.shipper?.fullName}</span>
                  <span className="text-xs text-gray-500 block">
                    {selectedRemittance.shipper?.employeeCode} • {selectedRemittance.shipper?.phone}
                  </span>
                </div>
                <div>
                  <span className="text-xs text-gray-400 block">Tổng tiền cần nộp:</span>
                  <span className="font-bold text-base text-[#bc0100]">
                    {formatVND(selectedRemittance.expectedAmount)}
                  </span>
                  {(selectedRemittance.codAmount !== undefined || selectedRemittance.shippingAmount !== undefined) && (
                    <span className="text-[11px] text-gray-500 block mt-0.5">
                      COD: {formatVND(selectedRemittance.codAmount ?? 0)} • Cước: {formatVND(selectedRemittance.shippingAmount ?? 0)}
                    </span>
                  )}
                </div>
                <div>
                  <span className="text-xs text-gray-400 block">Thực nhận tại quầy:</span>
                  {selectedRemittance.actualAmount !== null && selectedRemittance.actualAmount !== undefined ? (
                    <span className="font-bold text-base text-emerald-700">
                      {formatVND(selectedRemittance.actualAmount)}
                    </span>
                  ) : (
                    <span className="font-semibold text-base text-gray-400 italic">
                      Chưa xác nhận
                    </span>
                  )}
                </div>
                <div>
                  <span className="text-xs text-gray-400 block">Trạng thái phiếu:</span>
                  <div className="mt-1">{getStatusBadge(selectedRemittance.status)}</div>
                </div>
              </div>

              {/* Ghi chú hoặc lý do từ chối nếu có */}
              {selectedRemittance.note && (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-900">
                  <span className="font-bold">Ghi chú đối soát:</span> {selectedRemittance.note}
                </div>
              )}
              {selectedRemittance.rejectReason && (
                <div className="p-3 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-900">
                  <span className="font-bold">Lý do từ chối:</span> {selectedRemittance.rejectReason}
                </div>
              )}

              {/* Danh sách đơn hàng trong phiếu */}
              <div>
                <h4 className="text-sm font-bold text-gray-900 uppercase tracking-wider mb-3 flex items-center justify-between">
                  <span>
                    Danh sách đơn hàng trong phiếu ({selectedRemittance.orders?.length || selectedRemittance.items?.length || 0} đơn)
                  </span>
                  <span className="text-xs font-normal text-gray-500">
                    Khóa tự động vào phiếu khi shipper lập
                  </span>
                </h4>

                {detailLoading ? (
                  <div className="py-8 text-center text-gray-400">
                    <RefreshCw className="animate-spin mx-auto mb-2 text-[#bc0100]" size={20} />
                    <span className="text-xs">Đang tải danh sách đơn...</span>
                  </div>
                ) : (
                  (() => {
                    const rawItems =
                      selectedRemittance.orders && selectedRemittance.orders.length > 0
                        ? selectedRemittance.orders
                        : selectedRemittance.items || [];
                    const rows = rawItems.map((item: any, idx: number) => normalizeRemittanceRow(item, idx));
                    const sumCod = rows.reduce((acc, r) => acc + r.remittedCod, 0);
                    const sumShipping = rows.reduce((acc, r) => acc + r.remittedShipping, 0);
                    const sumTotal = rows.reduce((acc, r) => acc + r.remittedTotal, 0);
                    const anyCollectionDiff = rows.some((r) => r.hasCodDiff || r.hasShippingDiff);

                    return (
                      <div className="border border-gray-200 rounded-xl overflow-hidden">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-gray-100 text-gray-700 uppercase font-semibold">
                            <tr>
                              <th className="py-3 px-3">Mã đơn</th>
                              <th className="py-3 px-3">Người nhận</th>
                              <th className="py-3 px-3">COD nộp</th>
                              <th className="py-3 px-3">Cước nộp</th>
                              <th className="py-3 px-3">Tổng đơn nộp</th>
                              <th className="py-3 px-3">Ghi chú / Cảnh báo</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-100">
                            {rows.map((r) => (
                              <tr key={r.key} className="hover:bg-gray-50/60">
                                <td className="py-3 px-3 font-mono font-bold text-gray-900">
                                  {r.orderCode}
                                </td>
                                <td className="py-3 px-3">
                                  <div className="font-semibold text-gray-800">{r.receiverName}</div>
                                  <div className="text-gray-400">{r.receiverPhone}</div>
                                </td>
                                <td className="py-3 px-3">
                                  {r.includesCod ? (
                                    <div>
                                      <span className={`font-semibold ${r.hasCodDiff ? 'text-rose-600 font-bold' : 'text-gray-900'}`}>
                                        {formatVND(r.remittedCod)}
                                      </span>
                                      {r.hasCodDiff && (
                                        <span className="block text-[10px] text-gray-500">
                                          Gốc: {formatVND(r.expectedCod)}
                                        </span>
                                      )}
                                    </div>
                                  ) : (
                                    <span className="text-gray-400">—</span>
                                  )}
                                </td>
                                <td className="py-3 px-3">
                                  {r.includesShipping ? (
                                    <div>
                                      <span className={`font-semibold ${r.hasShippingDiff ? 'text-rose-600 font-bold' : 'text-blue-700'}`}>
                                        {formatVND(r.remittedShipping)}
                                      </span>
                                      {r.hasShippingDiff && (
                                        <span className="block text-[10px] text-gray-500">
                                          Gốc: {formatVND(r.expectedShipping)}
                                        </span>
                                      )}
                                    </div>
                                  ) : (
                                    <span className="text-gray-400">—</span>
                                  )}
                                </td>
                                <td className="py-3 px-3 font-bold text-emerald-700">
                                  {formatVND(r.remittedTotal)}
                                </td>
                                <td className="py-3 px-3">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    {r.isAutoFallback && (
                                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold bg-amber-100 text-amber-800 border border-amber-300">
                                        <ShieldAlert size={12} className="text-amber-600" />
                                        Cần kiểm tra
                                      </span>
                                    )}
                                    {(r.hasCodDiff || r.hasShippingDiff) && (
                                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold bg-rose-100 text-rose-800 border border-rose-300">
                                        Lệch lúc thu
                                      </span>
                                    )}
                                    {r.notes.length > 0 ? (
                                      <span className="text-gray-600 italic">{r.notes.join(' • ')}</span>
                                    ) : (
                                      <span className="text-gray-400">-</span>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                          <tfoot className="bg-gray-100 font-bold text-xs text-gray-900 border-t-2 border-gray-300">
                            <tr>
                              <td colSpan={2} className="py-3 px-3 uppercase text-gray-700">
                                Dòng tổng ({rows.length} đơn):
                              </td>
                              <td className="py-3 px-3 text-gray-900">
                                <span className="text-gray-500 font-normal block text-[10px]">Tổng COD nộp</span>
                                {formatVND(sumCod)}
                              </td>
                              <td className="py-3 px-3 text-blue-700">
                                <span className="text-gray-500 font-normal block text-[10px]">Tổng Cước nộp</span>
                                {formatVND(sumShipping)}
                              </td>
                              <td className="py-3 px-3 text-[#bc0100]">
                                <span className="text-gray-500 font-normal block text-[10px]">Tổng cần nộp</span>
                                {formatVND(sumTotal)}
                              </td>
                              <td className="py-3 px-3">
                                <span className="text-gray-500 font-normal block text-[10px]">Đối soát phiếu</span>
                                {anyCollectionDiff ? (
                                  <span className="text-amber-700 font-semibold">Có đơn lệch lúc thu</span>
                                ) : (
                                  <span className="text-emerald-600 font-semibold">Khớp 100%</span>
                                )}
                              </td>
                            </tr>
                          </tfoot>
                        </table>
                      </div>
                    );
                  })()
                )}
              </div>
            </div>

            {/* Modal Footer */}
            <div className="p-4 bg-gray-50 border-t border-gray-200 flex items-center justify-between shrink-0">
              <span className="text-xs text-gray-500">
                Tạo lúc: {formatVietnamDateTime(selectedRemittance.createdAt)}
              </span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setIsDetailModalOpen(false)}
                  className="px-4 py-2 text-sm font-semibold text-gray-600 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 cursor-pointer"
                >
                  Đóng
                </button>
                {selectedRemittance.status === 'PENDING' && (
                  <>
                    <button
                      onClick={() => {
                        setIsDetailModalOpen(false);
                        handleOpenReject(selectedRemittance);
                      }}
                      className="px-4 py-2 text-sm font-semibold text-rose-600 bg-rose-50 border border-rose-200 rounded-lg hover:bg-rose-100 cursor-pointer"
                    >
                      Từ chối phiếu
                    </button>
                    <button
                      onClick={() => {
                        setIsDetailModalOpen(false);
                        handleOpenConfirm(selectedRemittance);
                      }}
                      className="px-4 py-2 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg cursor-pointer shadow-sm"
                    >
                      Xác nhận nhận tiền
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 2: XÁC NHẬN NỘP TIỀN (CONFIRM MODAL) */}
      {isConfirmModalOpen && selectedRemittance && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden border border-gray-100">
            {/* Header */}
            <div className="p-5 bg-emerald-700 text-white flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <CheckCircle2 size={20} />
                <h3 className="font-bold text-base font-montserrat">
                  Xác Nhận Nộp Tiền: {selectedRemittance.code}
                </h3>
              </div>
              <button
                onClick={() => setIsConfirmModalOpen(false)}
                className="text-white/80 hover:text-white cursor-pointer"
              >
                ✕
              </button>
            </div>

            {/* Content */}
            <div className="p-6 space-y-4">
              {!isConfirmStepTwo ? (
                <>
                  <div className="bg-emerald-50 p-4 rounded-xl border border-emerald-200">
                    <div className="text-xs text-emerald-800">Tài xế bàn giao:</div>
                    <div className="font-bold text-gray-900 text-base">
                      {selectedRemittance.shipper?.fullName} ({selectedRemittance.shipper?.employeeCode})
                    </div>
                    <div className="mt-2 text-xs text-emerald-800">Số tiền cần nộp theo danh sách đơn:</div>
                    <div className="text-lg font-extrabold text-[#bc0100]">
                      {formatVND(selectedRemittance.expectedAmount)}
                    </div>
                  </div>

                  <div>
                    <label className="block text-sm font-bold text-gray-700 mb-1.5">
                      Số tiền thực nhận tại quầy (VND) <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={confirmActualAmount}
                      onChange={(e) => setConfirmActualAmount(e.target.value)}
                      placeholder="Nhập số tiền mặt thực tế đã đếm (VD: 750.000)..."
                      className="w-full px-3.5 py-2.5 text-base font-bold text-gray-900 bg-gray-50 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
                    />
                  </div>

                  {/* Tự động tính chênh lệch */}
                  <div
                    className={`p-3 rounded-lg text-xs font-semibold flex items-center justify-between ${
                      calculatedDifference === 0
                        ? 'bg-gray-100 text-gray-700'
                        : calculatedDifference > 0
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-rose-100 text-rose-800'
                    }`}
                  >
                    <span>Chênh lệch so với phiếu:</span>
                    <span className="text-sm font-bold">
                      {calculatedDifference > 0 ? '+' : ''}
                      {formatVND(calculatedDifference)}
                    </span>
                  </div>

                  {/* Bắt buộc ghi chú nếu lệch tiền */}
                  <div>
                    <label className="block text-sm font-semibold text-gray-700 mb-1">
                      Ghi chú đối soát {calculatedDifference !== 0 && <span className="text-red-500">* (Bắt buộc do có chênh lệch)</span>}
                    </label>
                    <textarea
                      rows={3}
                      value={confirmNote}
                      onChange={(e) => setConfirmNote(e.target.value)}
                      placeholder={
                        calculatedDifference !== 0
                          ? 'Vui lòng giải trình rõ lý do chênh lệch tiền mặt...'
                          : 'Ghi chú thêm nếu có...'
                      }
                      className="w-full px-3 py-2 text-sm bg-gray-50 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
                    />
                  </div>
                </>
              ) : (
                /* HỘP XÁC NHẬN BƯỚC 2 TRƯỚC KHI GỬI */
                <div className="py-4 space-y-4 text-center">
                  <div className="w-14 h-14 rounded-full bg-emerald-100 text-emerald-700 mx-auto flex items-center justify-center">
                    <CheckCircle2 size={32} />
                  </div>
                  <div>
                    <h4 className="text-base font-bold text-gray-900">
                      Xác nhận đã nhận đủ tiền vào quỹ bưu cục?
                    </h4>
                    <p className="text-xs text-gray-500 mt-1 max-w-sm mx-auto">
                      Hành động này sẽ cập nhật phiếu sang <span className="font-semibold text-emerald-700">CONFIRMED</span>, chuyển phần COD sang <span className="font-semibold text-emerald-700">REMITTED</span> và Cước thu hộ sang <span className="font-semibold text-emerald-700">PAID</span>.
                    </p>
                  </div>
                  <div className="bg-gray-50 p-4 rounded-xl text-sm text-left max-w-sm mx-auto border border-gray-200">
                    <div className="flex justify-between py-1">
                      <span className="text-gray-500">Mã phiếu:</span>
                      <span className="font-mono font-bold">{selectedRemittance.code}</span>
                    </div>
                    <div className="flex justify-between py-1">
                      <span className="text-gray-500">Số tiền thực nhận:</span>
                      <span className="font-bold text-emerald-700">{formatVND(parseCurrencyInput(confirmActualAmount))}</span>
                    </div>
                    {calculatedDifference !== 0 && (
                      <div className="flex justify-between py-1">
                        <span className="text-gray-500">Chênh lệch:</span>
                        <span className="font-bold text-rose-600">{formatVND(calculatedDifference)}</span>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="p-4 bg-gray-50 border-t border-gray-200 flex items-center justify-end gap-2.5">
              {!isConfirmStepTwo ? (
                <>
                  <button
                    onClick={() => setIsConfirmModalOpen(false)}
                    className="px-4 py-2 text-sm font-semibold text-gray-600 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 cursor-pointer"
                  >
                    Hủy bỏ
                  </button>
                  <button
                    onClick={() => {
                      if (!confirmActualAmount || !confirmActualAmount.trim()) {
                        showToast('Vui lòng nhập số tiền thực nhận (không được để trống)!', 'error');
                        return;
                      }
                      const actual = parseCurrencyInput(confirmActualAmount);
                      if (isNaN(actual) || actual < 0) {
                        showToast('Số tiền không hợp lệ (>= 0)', 'error');
                        return;
                      }
                      if (calculatedDifference !== 0 && !confirmNote.trim()) {
                        showToast('Bắt buộc nhập ghi chú khi có chênh lệch tiền!', 'error');
                        return;
                      }
                      setIsConfirmStepTwo(true);
                    }}
                    disabled={!confirmActualAmount.trim() || (calculatedDifference !== 0 && !confirmNote.trim())}
                    className="px-4 py-2 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg cursor-pointer shadow-sm transition-opacity"
                  >
                    Tiếp tục
                  </button>
                </>
              ) : (
                <>
                  <button
                    onClick={() => setIsConfirmStepTwo(false)}
                    disabled={confirmSubmitting}
                    className="px-4 py-2 text-sm font-semibold text-gray-600 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 cursor-pointer"
                  >
                    Quay lại sửa
                  </button>
                  <button
                    onClick={handleConfirmSubmit}
                    disabled={confirmSubmitting}
                    className="px-5 py-2 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg cursor-pointer shadow-sm flex items-center gap-2"
                  >
                    {confirmSubmitting && <RefreshCw className="animate-spin" size={14} />}
                    <span>Xác nhận duyệt phiếu</span>
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* MODAL 3: TỪ CHỐI PHIẾU NỘP (REJECT MODAL) */}
      {isRejectModalOpen && selectedRemittance && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden border border-gray-100">
            <div className="p-5 bg-rose-600 text-white flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <XCircle size={20} />
                <h3 className="font-bold text-base font-montserrat">
                  Từ Chối Phiếu: {selectedRemittance.code}
                </h3>
              </div>
              <button
                onClick={() => setIsRejectModalOpen(false)}
                className="text-white/80 hover:text-white cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="p-6 space-y-4">
              <p className="text-xs text-gray-600">
                Khi từ chối, phiếu chuyển sang <span className="font-semibold text-rose-600">REJECTED</span> và các đơn hàng sẽ được giải phóng để Shipper có thể kiểm tra và nộp lại sau.
              </p>

              <div>
                <label className="block text-sm font-bold text-gray-700 mb-1.5">
                  Lý do từ chối <span className="text-red-500">* (Bắt buộc)</span>
                </label>
                <textarea
                  rows={4}
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  placeholder="Nhập chi tiết lý do từ chối (ví dụ: Thiếu 200k tiền mặt so với danh sách đơn, cần tài xế đếm lại)..."
                  className="w-full px-3.5 py-2.5 text-sm bg-gray-50 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-600"
                />
              </div>
            </div>

            <div className="p-4 bg-gray-50 border-t border-gray-200 flex items-center justify-end gap-2.5">
              <button
                onClick={() => setIsRejectModalOpen(false)}
                disabled={rejectSubmitting}
                className="px-4 py-2 text-sm font-semibold text-gray-600 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 cursor-pointer"
              >
                Hủy bỏ
              </button>
              <button
                onClick={handleRejectSubmit}
                disabled={rejectSubmitting || !rejectReason.trim()}
                className="px-5 py-2 text-sm font-semibold text-white bg-rose-600 hover:bg-rose-700 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg cursor-pointer shadow-sm flex items-center gap-2 transition-opacity"
              >
                {rejectSubmitting && <RefreshCw className="animate-spin" size={14} />}
                <span>Xác nhận từ chối</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast thông báo */}
      <Toast message={toast.message} type={toast.type} isVisible={toast.isVisible} />
    </div>
  );
};

export default CodRemittanceTab;
