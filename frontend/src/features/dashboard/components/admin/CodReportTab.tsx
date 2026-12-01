import React, { useState, useEffect } from 'react';
import {
  PieChart,
  Calendar,
  RefreshCw,
  AlertTriangle,
  ShieldAlert,
  RotateCcw,
  Search,
  CheckCircle2,
  Building2,
  Truck,
} from 'lucide-react';
import { codService, type CodReportData } from '../../../../services/cod.service';
import {
  paymentService,
  type NeedRefundTransaction,
  type RefundZaloPayPayload,
} from '../../../../services/payment.service';
import { formatVND, parseCurrencyInput, formatVietnamDateTime } from '../../../../lib/utils';
import { Toast } from '../../../../components/ui/Toast';

export const CodReportTab: React.FC = () => {
  // Sub-tabs: 'overview' | 'abnormal'
  const [activeSubTab, setActiveSubTab] = useState<'overview' | 'abnormal'>('overview');

  // Filter dates for Report
  const [fromDate, setFromDate] = useState<string>('');
  const [toDate, setToDate] = useState<string>('');
  const [reportLoading, setReportLoading] = useState<boolean>(true);
  const [reportData, setReportData] = useState<CodReportData | null>(null);

  // Filter & data for Abnormal Transactions
  const [abnormalFilter, setAbnormalFilter] = useState<'ALL' | 'NEED_REFUND' | 'NEED_REVIEW'>('ALL');
  const [abnormalList, setAbnormalList] = useState<NeedRefundTransaction[]>([]);
  const [abnormalLoading, setAbnormalLoading] = useState<boolean>(false);

  // Toast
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

  // State Hoàn tiền Modal
  const [selectedTxForRefund, setSelectedTxForRefund] = useState<NeedRefundTransaction | null>(null);
  const [isRefundModalOpen, setIsRefundModalOpen] = useState<boolean>(false);
  const [refundAmount, setRefundAmount] = useState<string>('');
  const [refundReasonCode, setRefundReasonCode] = useState<RefundZaloPayPayload['reasonCode']>('OVERPAID');
  const [refundReasonText, setRefundReasonText] = useState<string>('');
  const [refundSubmitting, setRefundSubmitting] = useState<boolean>(false);

  // State Tra cứu hoàn tiền Modal
  const [queryRefundId, setQueryRefundId] = useState<string>('');
  const [queryRefundResult, setQueryRefundResult] = useState<any>(null);
  const [queryRefundLoading, setQueryRefundLoading] = useState<boolean>(false);
  const [isQueryModalOpen, setIsQueryModalOpen] = useState<boolean>(false);

  // Tải báo cáo tổng quan COD
  const fetchReport = async () => {
    setReportLoading(true);
    try {
      const data = await codService.getCodReport({
        fromDate: fromDate || undefined,
        toDate: toDate || undefined,
      });
      setReportData(data);
    } catch (err: any) {
      showToast(err.message || 'Không thể tải báo cáo công nợ COD', 'error');
    } finally {
      setReportLoading(false);
    }
  };

  // Tải danh sách giao dịch bất thường
  const fetchAbnormalList = async () => {
    setAbnormalLoading(true);
    try {
      const typeParam = abnormalFilter === 'ALL' ? undefined : abnormalFilter;
      const data = await paymentService.getNeedRefundTransactions(typeParam);
      setAbnormalList(data || []);
    } catch (err: any) {
      showToast(err.message || 'Không thể tải danh sách giao dịch bất thường', 'error');
    } finally {
      setAbnormalLoading(false);
    }
  };

  useEffect(() => {
    if (activeSubTab === 'overview') {
      fetchReport();
    } else {
      fetchAbnormalList();
    }
  }, [activeSubTab, fromDate, toDate, abnormalFilter]);

  // Mở modal hoàn tiền
  const handleOpenRefund = (tx: NeedRefundTransaction) => {
    setSelectedTxForRefund(tx);
    setRefundAmount(String(Number(tx.amount)));
    setRefundReasonCode('OVERPAID');
    setRefundReasonText(`Hoàn tiền cho giao dịch ${tx.merchantTransCode} (Cờ ${tx.failureCode || 'NEED_REFUND'})`);
    setIsRefundModalOpen(true);
  };

  // Gửi hoàn tiền
  const handleRefundSubmit = async () => {
    if (!selectedTxForRefund) return;
    const amountNum = parseCurrencyInput(refundAmount);
    if (isNaN(amountNum) || amountNum <= 0) {
      showToast('Vui lòng nhập số tiền hoàn hợp lệ (> 0)', 'error');
      return;
    }

    setRefundSubmitting(true);
    try {
      const res = await paymentService.refundPayment({
        paymentTransactionId: selectedTxForRefund.id,
        amount: amountNum,
        reasonCode: refundReasonCode,
        reason: refundReasonText.trim() || undefined,
      });

      const refundCode = res.data.merchantRefundCode || res.data.mRefundId || '';
      showToast(`Đã gửi yêu cầu hoàn tiền thành công! Mã hoàn: ${refundCode}`, 'success');
      setIsRefundModalOpen(false);

      // Mở ngay modal tra cứu để xem trạng thái phản hồi từ ZaloPay
      if (refundCode) {
        handleCheckRefundStatus(refundCode);
      }
      fetchAbnormalList();
    } catch (err: any) {
      showToast(err.message || 'Hoàn tiền thất bại', 'error');
    } finally {
      setRefundSubmitting(false);
    }
  };

  // Tra cứu trạng thái hoàn tiền
  const handleCheckRefundStatus = async (mRefundCode: string) => {
    setQueryRefundId(mRefundCode);
    setIsQueryModalOpen(true);
    setQueryRefundLoading(true);
    setQueryRefundResult(null);
    try {
      const res = await paymentService.queryRefundStatus(mRefundCode);
      setQueryRefundResult(res);
    } catch (err: any) {
      showToast(err.message || 'Không thể tra cứu trạng thái hoàn tiền', 'error');
      setQueryRefundResult({ error: err.message });
    } finally {
      setQueryRefundLoading(false);
    }
  };

  const overview = reportData?.overview;

  return (
    <div className="space-y-6">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-6 rounded-xl border border-gray-200 shadow-sm">
        <div>
          <div className="flex items-center gap-2.5 text-[#bc0100]">
            <PieChart size={24} className="shrink-0" />
            <h1 className="text-xl font-bold uppercase tracking-tight text-gray-900 font-montserrat">
              Đối Soát & Báo Cáo Công Nợ COD
            </h1>
          </div>
          <p className="text-sm text-gray-500 mt-1">
            Báo cáo tài chính COD toàn hệ thống, đối soát dòng tiền và xử lý giao dịch hoàn tiền bất thường.
          </p>
        </div>

        {/* Tab switch buttons */}
        <div className="flex items-center gap-1 bg-gray-100 p-1 rounded-xl">
          <button
            onClick={() => setActiveSubTab('overview')}
            className={`px-4 py-2 rounded-lg text-sm font-semibold transition-all cursor-pointer ${
              activeSubTab === 'overview'
                ? 'bg-white text-gray-900 shadow-sm'
                : 'text-gray-600 hover:text-gray-900'
            }`}
          >
            Báo Cáo Tổng Hợp
          </button>
          <button
            onClick={() => setActiveSubTab('abnormal')}
            className={`px-4 py-2 rounded-lg text-sm font-semibold transition-all cursor-pointer flex items-center gap-1.5 ${
              activeSubTab === 'abnormal'
                ? 'bg-[#161D25] text-white shadow-sm'
                : 'text-gray-600 hover:text-gray-900'
            }`}
          >
            <ShieldAlert size={14} className={activeSubTab === 'abnormal' ? 'text-amber-400' : 'text-gray-500'} />
            <span>Giao Dịch Bất Thường</span>
          </button>
        </div>
      </div>

      {/* ========================================================================= */}
      {/* SUB-TAB 1: BÁO CÁO TỔNG HỢP (OVERVIEW) */}
      {/* ========================================================================= */}
      {activeSubTab === 'overview' && (
        <div className="space-y-6">
          {/* Date Filter Bar */}
          <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-sm flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-sm font-semibold text-gray-700 flex items-center gap-1.5">
                <Calendar size={16} className="text-gray-400" />
                Khoảng ngày đối soát:
              </span>
              <div className="flex items-center gap-2">
                <input
                  type="date"
                  value={fromDate}
                  onChange={(e) => setFromDate(e.target.value)}
                  className="px-3 py-1.5 text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#bc0100]/20"
                  title="Từ ngày"
                />
                <span className="text-gray-400">→</span>
                <input
                  type="date"
                  value={toDate}
                  onChange={(e) => setToDate(e.target.value)}
                  className="px-3 py-1.5 text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#bc0100]/20"
                  title="Đến ngày"
                />
              </div>
              {(fromDate || toDate) && (
                <button
                  onClick={() => {
                    setFromDate('');
                    setToDate('');
                  }}
                  className="text-xs text-gray-500 hover:text-red-600 underline cursor-pointer"
                >
                  Xóa lọc
                </button>
              )}
            </div>

            <button
              onClick={fetchReport}
              disabled={reportLoading}
              className="inline-flex items-center gap-2 px-3.5 py-1.5 text-sm font-semibold text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-lg cursor-pointer disabled:opacity-50"
            >
              <RefreshCw size={14} className={reportLoading ? 'animate-spin' : ''} />
              <span>Cập nhật số liệu</span>
            </button>
          </div>

          {/* 7 OVERVIEW CARDS Theo đúng yêu cầu */}
          <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3.5">
            {/* Card 1: Đang giữ */}
            <div className="bg-white p-4 rounded-xl border border-amber-200 shadow-sm">
              <span className="text-[11px] font-bold uppercase tracking-wider text-amber-700 block mb-1">
                Shipper Đang Giữ
              </span>
              <div className="text-lg font-extrabold text-amber-600 font-montserrat">
                {formatVND(overview?.totalHolding)}
              </div>
              <span className="text-[11px] text-gray-400 block mt-1">Đã thu, chưa lập phiếu</span>
            </div>

            {/* Card 2: Chờ xác nhận */}
            <div className="bg-white p-4 rounded-xl border border-blue-200 shadow-sm">
              <span className="text-[11px] font-bold uppercase tracking-wider text-blue-700 block mb-1">
                Chờ Xác Nhận
              </span>
              <div className="text-lg font-extrabold text-blue-600 font-montserrat">
                {formatVND(overview?.totalInRemittance)}
              </div>
              <span className="text-[11px] text-gray-400 block mt-1">Nằm trong phiếu PENDING</span>
            </div>

            {/* Card 3: Tiền mặt đã nộp */}
            <div className="bg-white p-4 rounded-xl border border-emerald-200 shadow-sm">
              <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 block mb-1">
                Tiền Mặt Đã Nộp
              </span>
              <div className="text-lg font-extrabold text-emerald-600 font-montserrat">
                {formatVND(overview?.remittedCash)}
              </div>
              <span className="text-[11px] text-gray-400 block mt-1">Đã duyệt nộp vào quỹ</span>
            </div>

            {/* Card 4: Trả online ZaloPay */}
            <div className="bg-white p-4 rounded-xl border border-cyan-200 shadow-sm">
              <span className="text-[11px] font-bold uppercase tracking-wider text-cyan-700 block mb-1">
                Trả Online ZaloPay
              </span>
              <div className="text-lg font-extrabold text-cyan-600 font-montserrat">
                {formatVND(overview?.paidOnline)}
              </div>
              <span className="text-[11px] text-gray-400 block mt-1">Về thẳng TK công ty</span>
            </div>

            {/* Card 5: Chênh lệch đơn */}
            <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-sm">
              <span className="text-[11px] font-bold uppercase tracking-wider text-gray-600 block mb-1">
                Chênh Lệch Đơn
              </span>
              <div
                className={`text-lg font-extrabold font-montserrat ${
                  Number(overview?.totalDifference?.orderDifference || 0) !== 0
                    ? 'text-rose-600'
                    : 'text-gray-800'
                }`}
              >
                {Number(overview?.totalDifference?.orderDifference || 0) > 0 ? '+' : ''}
                {formatVND(overview?.totalDifference?.orderDifference)}
              </div>
              <span className="text-[11px] text-gray-400 block mt-1">Thực thu so với đơn</span>
            </div>

            {/* Card 6: Chênh lệch phiếu */}
            <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-sm">
              <span className="text-[11px] font-bold uppercase tracking-wider text-gray-600 block mb-1">
                Chênh Lệch Phiếu
              </span>
              <div
                className={`text-lg font-extrabold font-montserrat ${
                  Number(overview?.totalDifference?.remittanceDifference || 0) !== 0
                    ? 'text-rose-600'
                    : 'text-gray-800'
                }`}
              >
                {Number(overview?.totalDifference?.remittanceDifference || 0) > 0 ? '+' : ''}
                {formatVND(overview?.totalDifference?.remittanceDifference)}
              </div>
              <span className="text-[11px] text-gray-400 block mt-1">Thực nhận so với phiếu</span>
            </div>

            {/* Card 7: Số đơn AUTO_FALLBACK */}
            {(() => {
              const fallbackCount = overview?.autoFallbackCount || 0;
              const isAlert = fallbackCount > 0;
              return (
                <div
                  className={`bg-white p-4 rounded-xl shadow-sm border ${
                    isAlert ? 'border-rose-200' : 'border-gray-200'
                  }`}
                >
                  <span
                    className={`text-[11px] font-bold uppercase tracking-wider block mb-1 ${
                      isAlert ? 'text-rose-700' : 'text-gray-400'
                    }`}
                  >
                    Cần Kiểm Tra
                  </span>
                  <div
                    className={`text-lg font-extrabold font-montserrat flex items-center gap-1 ${
                      isAlert ? 'text-rose-600' : 'text-gray-400'
                    }`}
                  >
                    <AlertTriangle size={18} className={isAlert ? 'text-rose-600' : 'text-gray-400'} />
                    <span>{fallbackCount} đơn</span>
                  </div>
                  <span className="text-[11px] text-gray-400 block mt-1">Đơn AUTO_FALLBACK</span>
                </div>
              );
            })()}
          </div>

          {/* TABLE 1: THEO SHIPPER */}
          <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
            <div className="p-4 bg-gray-50 border-b border-gray-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Truck size={18} className="text-[#bc0100]" />
                <h3 className="font-bold text-gray-900 text-sm uppercase tracking-wide">
                  Chi Tiết Theo Tài Xế / Shipper
                </h3>
              </div>
              <span className="text-xs text-gray-500">
                Tổng cộng: {reportData?.byShipper?.length || 0} tài xế có phát sinh COD
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm text-gray-600">
                <thead className="bg-[#161D25] text-white text-xs uppercase tracking-wider">
                  <tr>
                    <th className="py-3 px-4">Tài xế / Shipper</th>
                    <th className="py-3 px-4">Mã NV</th>
                    <th className="py-3 px-4">Số điện thoại</th>
                    <th className="py-3 px-4 text-center">Số đơn COD</th>
                    <th className="py-3 px-4">Đang giữ</th>
                    <th className="py-3 px-4">Chờ xác nhận nộp</th>
                    <th className="py-3 px-4">Đã nộp về quỹ</th>
                    <th className="py-3 px-4">Chênh lệch</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {reportLoading ? (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-gray-400">
                        <RefreshCw className="animate-spin mx-auto mb-2 text-[#bc0100]" size={20} />
                        Đang tải dữ liệu...
                      </td>
                    </tr>
                  ) : !reportData?.byShipper || reportData.byShipper.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-gray-400 text-sm">
                        Không có dữ liệu phát sinh COD của tài xế trong khoảng thời gian này
                      </td>
                    </tr>
                  ) : (
                    reportData.byShipper.map((s) => (
                      <tr key={s.shipperId} className="hover:bg-gray-50">
                        <td className="py-3.5 px-4 font-bold text-gray-900">{s.fullName}</td>
                        <td className="py-3.5 px-4 font-mono text-xs">{s.employeeCode}</td>
                        <td className="py-3.5 px-4 text-xs">{s.phone}</td>
                        <td className="py-3.5 px-4 text-center font-semibold text-gray-800">
                          {s.ordersCount}
                        </td>
                        <td className="py-3.5 px-4 font-bold text-amber-600">
                          {formatVND(s.holdingAmount)}
                        </td>
                        <td className="py-3.5 px-4 font-semibold text-blue-600">
                          {formatVND(s.inRemittanceAmount)}
                        </td>
                        <td className="py-3.5 px-4 font-semibold text-emerald-700">
                          {formatVND(s.remittedAmount)}
                        </td>
                        <td className="py-3.5 px-4">
                          {(() => {
                            const diff = Number(s.difference) || 0;
                            if (diff < 0) {
                              return <span className="font-bold text-rose-600">Thiếu: {formatVND(Math.abs(diff))}</span>;
                            } else if (diff > 0) {
                              return <span className="font-bold text-emerald-600">Thừa: +{formatVND(diff)}</span>;
                            } else {
                              return <span className="text-gray-400 font-medium">0 đ</span>;
                            }
                          })()}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* TABLE 2: THEO BƯU CỤC */}
          <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
            <div className="p-4 bg-gray-50 border-b border-gray-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Building2 size={18} className="text-[#bc0100]" />
                <h3 className="font-bold text-gray-900 text-sm uppercase tracking-wide">
                  Chi Tiết Theo Bưu Cục
                </h3>
              </div>
              <span className="text-xs text-gray-500">
                Tổng cộng: {reportData?.byFacility?.length || 0} bưu cục
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm text-gray-600">
                <thead className="bg-[#161D25] text-white text-xs uppercase tracking-wider">
                  <tr>
                    <th className="py-3 px-4">Tên bưu cục</th>
                    <th className="py-3 px-4">Mã kho / bưu cục</th>
                    <th className="py-3 px-4 text-center">Số đơn COD</th>
                    <th className="py-3 px-4">Đang giữ</th>
                    <th className="py-3 px-4">Chờ xác nhận nộp</th>
                    <th className="py-3 px-4">Đã nộp về quỹ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {reportLoading ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-gray-400">
                        <RefreshCw className="animate-spin mx-auto mb-2 text-[#bc0100]" size={20} />
                        Đang tải dữ liệu...
                      </td>
                    </tr>
                  ) : !reportData?.byFacility || reportData.byFacility.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-gray-400 text-sm">
                        Không có dữ liệu phát sinh COD tại các bưu cục trong khoảng thời gian này
                      </td>
                    </tr>
                  ) : (
                    reportData.byFacility.map((f) => (
                      <tr key={f.facilityId} className="hover:bg-gray-50">
                        <td className="py-3.5 px-4 font-bold text-gray-900">{f.facilityName}</td>
                        <td className="py-3.5 px-4 font-mono text-xs text-[#bc0100] font-semibold">
                          {f.facilityCode}
                        </td>
                        <td className="py-3.5 px-4 text-center font-semibold text-gray-800">
                          {f.ordersCount}
                        </td>
                        <td className="py-3.5 px-4 font-bold text-amber-600">
                          {formatVND(f.holdingAmount)}
                        </td>
                        <td className="py-3.5 px-4 font-semibold text-blue-600">
                          {formatVND(f.inRemittanceAmount)}
                        </td>
                        <td className="py-3.5 px-4 font-semibold text-emerald-700">
                          {formatVND(f.remittedAmount)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* SUB-TAB 2: GIAO DỊCH BẤT THƯỜNG & HOÀN TIỀN (NEED_REFUND / NEED_REVIEW) */}
      {/* ========================================================================= */}
      {activeSubTab === 'abnormal' && (
        <div className="space-y-6">
          {/* Sub-filter Bar */}
          <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-sm flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              {[
                { id: 'ALL', label: 'Tất cả bất thường' },
                { id: 'NEED_REFUND', label: 'Cần hoàn tiền (NEED_REFUND)' },
                { id: 'NEED_REVIEW', label: 'Cần rà soát số tiền (NEED_REVIEW)' },
              ].map((btn) => (
                <button
                  key={btn.id}
                  onClick={() => setAbnormalFilter(btn.id as any)}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                    abnormalFilter === btn.id
                      ? 'bg-[#161D25] text-white shadow-sm'
                      : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                  }`}
                >
                  {btn.label}
                </button>
              ))}
            </div>

            <button
              onClick={fetchAbnormalList}
              disabled={abnormalLoading}
              className="inline-flex items-center gap-2 px-3.5 py-1.5 text-xs font-semibold text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-lg cursor-pointer disabled:opacity-50"
            >
              <RefreshCw size={14} className={abnormalLoading ? 'animate-spin' : ''} />
              <span>Làm mới danh sách</span>
            </button>
          </div>

          {/* Table Abnormal Transactions */}
          <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm text-gray-600">
                <thead className="bg-[#161D25] text-white text-xs uppercase tracking-wider">
                  <tr>
                    <th className="py-3 px-4">Mã giao dịch</th>
                    <th className="py-3 px-4">Mã đơn hàng</th>
                    <th className="py-3 px-4">Số tiền giao dịch</th>
                    <th className="py-3 px-4">Cờ cảnh báo</th>
                    <th className="py-3 px-4">Lý do / Nguyên nhân</th>
                    <th className="py-3 px-4">Thời gian</th>
                    <th className="py-3 px-4 text-center">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {abnormalLoading ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-gray-400">
                        <RefreshCw className="animate-spin mx-auto mb-2 text-[#bc0100]" size={20} />
                        Đang kiểm tra các giao dịch bất thường...
                      </td>
                    </tr>
                  ) : abnormalList.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-12 text-center text-gray-400">
                        <CheckCircle2 className="mx-auto mb-2 text-emerald-500" size={32} />
                        <p className="text-sm font-semibold text-gray-700">Hệ thống an toàn!</p>
                        <p className="text-xs text-gray-400 mt-1">
                          Không phát hiện giao dịch nào bị gắn cờ NEED_REFUND hoặc NEED_REVIEW.
                        </p>
                      </td>
                    </tr>
                  ) : (
                    abnormalList.map((tx) => (
                      <tr key={tx.id} className="hover:bg-gray-50/80">
                        <td className="py-3.5 px-4 font-mono font-bold text-xs text-gray-900">
                          {tx.merchantTransCode}
                        </td>
                        <td className="py-3.5 px-4 font-mono text-xs text-[#bc0100] font-semibold">
                          {tx.orderPayment?.order?.orderCode || '-'}
                        </td>
                        <td className="py-3.5 px-4 font-bold text-gray-900">
                          {formatVND(tx.amount)}
                        </td>
                        <td className="py-3.5 px-4">
                          {tx.failureCode === 'NEED_REFUND' ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-purple-100 text-purple-800 border border-purple-300">
                              <RotateCcw size={12} />
                              NEED_REFUND
                            </span>
                          ) : tx.failureCode === 'NEED_REVIEW' ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-amber-100 text-amber-800 border border-amber-300">
                              <AlertTriangle size={12} />
                              NEED_REVIEW
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded text-xs bg-gray-100 text-gray-700">
                              {tx.failureCode || 'FAILED'}
                            </span>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-xs text-gray-600 max-w-xs">
                          {tx.failureMessage || 'Giao dịch chuyển khoản lặp hoặc sai lệch số tiền'}
                        </td>
                        <td className="py-3.5 px-4 text-xs text-gray-400">
                          {formatVietnamDateTime(tx.paidAt || tx.createdAt)}
                        </td>
                        <td className="py-3.5 px-4 text-center">
                          <button
                            onClick={() => handleOpenRefund(tx)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-[#bc0100] hover:bg-red-800 rounded-md transition-colors cursor-pointer shadow-sm"
                          >
                            <RotateCcw size={13} />
                            <span>Hoàn tiền</span>
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL HOÀN TIỀN ZALOPAY */}
      {/* ========================================================================= */}
      {isRefundModalOpen && selectedTxForRefund && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden border border-gray-100">
            <div className="p-5 bg-[#bc0100] text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <RotateCcw size={20} />
                <h3 className="font-bold text-base font-montserrat">
                  Hoàn Tiền Giao Dịch ZaloPay
                </h3>
              </div>
              <button
                onClick={() => setIsRefundModalOpen(false)}
                className="text-white/80 hover:text-white cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="bg-red-50 p-3.5 rounded-xl border border-red-200 text-xs text-red-900 space-y-1">
                <div>
                  <span className="font-bold">Mã GD:</span> {selectedTxForRefund.merchantTransCode}
                </div>
                <div>
                  <span className="font-bold">Đơn hàng:</span>{' '}
                  {selectedTxForRefund.orderPayment?.order?.orderCode || 'Chưa gắn đơn'}
                </div>
                <div>
                  <span className="font-bold">Số tiền gốc đã nhận:</span>{' '}
                  <span className="font-bold text-base text-[#bc0100]">
                    {formatVND(selectedTxForRefund.amount)}
                  </span>
                </div>
              </div>

              <div>
                <label className="block text-sm font-bold text-gray-700 mb-1">
                  Số tiền hoàn (VND) <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  value={refundAmount}
                  onChange={(e) => setRefundAmount(e.target.value)}
                  placeholder="Nhập số tiền cần hoàn..."
                  className="w-full px-3.5 py-2 text-sm font-bold bg-gray-50 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-500/20 focus:border-[#bc0100]"
                />
                <span className="text-[11px] text-gray-400 mt-1 block">
                  Tối đa: {formatVND(selectedTxForRefund.amount)}
                </span>
              </div>

              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-1">
                  Lý do hoàn tiền (Mã ZaloPay)
                </label>
                <select
                  value={refundReasonCode}
                  onChange={(e) => setRefundReasonCode(e.target.value as any)}
                  className="w-full px-3 py-2 text-sm bg-gray-50 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-500/20 focus:border-[#bc0100]"
                >
                  <option value="OVERPAID">OVERPAID - Thanh toán thừa</option>
                  <option value="DUPLICATE_PAYMENT">DUPLICATE_PAYMENT - Thanh toán lặp / trùng đơn</option>
                  <option value="CUSTOMER_CANCEL">CUSTOMER_CANCEL - Khách hàng yêu cầu hủy đơn</option>
                  <option value="LATE_PAYMENT_AFTER_CANCEL">LATE_PAYMENT_AFTER_CANCEL - Khách thanh toán sau khi đơn đã hủy</option>
                  <option value="DELIVERY_FAILED_REFUND">DELIVERY_FAILED_REFUND - Giao hàng thất bại cần hoàn tiền</option>
                  <option value="OTHER">OTHER - Lý do khác</option>
                </select>
              </div>

              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-1">
                  Ghi chú chi tiết
                </label>
                <textarea
                  rows={2}
                  value={refundReasonText}
                  onChange={(e) => setRefundReasonText(e.target.value)}
                  placeholder="Ghi chú thêm về lý do hoàn tiền..."
                  className="w-full px-3 py-2 text-sm bg-gray-50 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-500/20 focus:border-[#bc0100]"
                />
              </div>
            </div>

            <div className="p-4 bg-gray-50 border-t border-gray-200 flex items-center justify-end gap-2.5">
              <button
                onClick={() => setIsRefundModalOpen(false)}
                disabled={refundSubmitting}
                className="px-4 py-2 text-sm font-semibold text-gray-600 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 cursor-pointer"
              >
                Hủy bỏ
              </button>
              <button
                onClick={handleRefundSubmit}
                disabled={refundSubmitting}
                className="px-5 py-2 text-sm font-semibold text-white bg-[#bc0100] hover:bg-red-800 rounded-lg cursor-pointer shadow-sm flex items-center gap-2"
              >
                {refundSubmitting && <RefreshCw className="animate-spin" size={14} />}
                <span>Gửi lệnh hoàn tiền</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL TRA CỨU TRẠNG THÁI HOÀN TIỀN (QUERY REFUND) */}
      {/* ========================================================================= */}
      {isQueryModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden border border-gray-100">
            <div className="p-5 bg-gray-900 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Search size={18} />
                <h3 className="font-bold text-base font-montserrat">
                  Kết Quả Tra Cứu Hoàn Tiền
                </h3>
              </div>
              <button
                onClick={() => setIsQueryModalOpen(false)}
                className="text-white/80 hover:text-white cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="text-xs text-gray-500">
                Mã yêu cầu hoàn tiền (m_refund_id):{' '}
                <span className="font-mono font-bold text-gray-900">{queryRefundId}</span>
              </div>

              {queryRefundLoading ? (
                <div className="py-8 text-center text-gray-400">
                  <RefreshCw className="animate-spin mx-auto mb-2 text-[#bc0100]" size={24} />
                  <p className="text-sm">Đang liên hệ cổng ZaloPay tra cứu kết quả hoàn tiền...</p>
                </div>
              ) : queryRefundResult ? (
                <div className="bg-gray-50 p-4 rounded-xl border border-gray-200 text-xs space-y-2">
                  <div className="flex justify-between items-center py-1 border-b border-gray-200">
                    <span className="text-gray-500">Mã phản hồi (return_code):</span>
                    <span
                      className={`font-bold font-mono px-2 py-0.5 rounded ${
                        queryRefundResult.return_code === 1
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {queryRefundResult.return_code}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-gray-200">
                    <span className="text-gray-500">Thông điệp ZaloPay:</span>
                    <span className="font-semibold text-gray-900">
                      {queryRefundResult.return_message || 'Thành công'}
                    </span>
                  </div>
                  {queryRefundResult.sub_return_code !== undefined && (
                    <div className="flex justify-between py-1 border-b border-gray-200">
                      <span className="text-gray-500">Sub Code:</span>
                      <span className="font-mono">{queryRefundResult.sub_return_code}</span>
                    </div>
                  )}
                  {queryRefundResult.sub_return_message && (
                    <div className="flex justify-between py-1">
                      <span className="text-gray-500">Chi tiết:</span>
                      <span>{queryRefundResult.sub_return_message}</span>
                    </div>
                  )}
                </div>
              ) : null}
            </div>

            <div className="p-4 bg-gray-50 border-t border-gray-200 flex justify-end">
              <button
                onClick={() => setIsQueryModalOpen(false)}
                className="px-4 py-2 text-sm font-semibold text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 cursor-pointer"
              >
                Đóng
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

export default CodReportTab;
