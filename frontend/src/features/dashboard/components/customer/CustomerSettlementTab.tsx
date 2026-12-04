import React, { useEffect, useState } from 'react';
import {
  Banknote,
  CheckCircle2,
  Clock,
  CreditCard,
  Eye,
  Plus,
  RefreshCw,
  Trash2,
  Wallet,
} from 'lucide-react';
import {
  settlementService,
  type CustomerBankAccount,
  type CustomerSettlementOverview,
  type ShopSettlement,
} from '../../../../services/settlement.service';
import { formatVND, formatVietnamDateTime } from '../../../../lib/utils';
import { Toast } from '../../../../components/ui/Toast';

export const CustomerSettlementTab: React.FC = () => {
  const [overview, setOverview] = useState<CustomerSettlementOverview | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [isBankModalOpen, setIsBankModalOpen] = useState<boolean>(false);
  const [editingBank, setEditingBank] = useState<CustomerBankAccount | null>(null);
  const [bankCode, setBankCode] = useState('');
  const [bankName, setBankName] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [accountHolder, setAccountHolder] = useState('');
  const [branchName, setBranchName] = useState('');
  const [isDefault, setIsDefault] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const [detailSettlement, setDetailSettlement] = useState<ShopSettlement | null>(null);

  const [toast, setToast] = useState<{ isVisible: boolean; message: string; type: 'success' | 'error' }>({
    isVisible: false,
    message: '',
    type: 'success',
  });

  const showToast = (message: string, type: 'success' | 'error' = 'success') => {
    setToast({ isVisible: true, message, type });
    setTimeout(() => setToast((p) => ({ ...p, isVisible: false })), 4000);
  };

  const fetchOverview = async () => {
    setLoading(true);
    try {
      const data = await settlementService.getMyOverview();
      setOverview(data);
    } catch (err: any) {
      showToast(err.message || 'Không thể tải dữ liệu đối soát COD', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchOverview();
  }, []);

  const openAddBank = () => {
    setEditingBank(null);
    setBankCode('');
    setBankName('');
    setAccountNumber('');
    setAccountHolder(overview?.customer.companyName || overview?.customer.fullName || '');
    setBranchName('');
    setIsDefault(true);
    setIsBankModalOpen(true);
  };

  const openEditBank = (acc: CustomerBankAccount) => {
    setEditingBank(acc);
    setBankCode(acc.bankCode);
    setBankName(acc.bankName);
    setAccountNumber(acc.accountNumber);
    setAccountHolder(acc.accountHolder);
    setBranchName(acc.branchName || '');
    setIsDefault(acc.isDefault);
    setIsBankModalOpen(true);
  };

  const handleSaveBank = async () => {
    if (!bankCode.trim() || !bankName.trim() || !accountNumber.trim() || !accountHolder.trim()) {
      showToast('Vui lòng nhập đầy đủ mã ngân hàng, tên ngân hàng, số TK và tên chủ TK', 'error');
      return;
    }
    setSubmitting(true);
    try {
      const saved = await settlementService.upsertMyBankAccount({
        id: editingBank?.id,
        bankCode: bankCode.trim(),
        bankName: bankName.trim(),
        accountNumber: accountNumber.trim(),
        accountHolder: accountHolder.trim(),
        branchName: branchName.trim() || undefined,
        isDefault,
      });
      showToast(
        saved.verificationStatus === 'VERIFIED'
          ? 'Đã lưu & xác minh tài khoản ngân hàng!'
          : 'Đã lưu tài khoản ngân hàng (chờ Admin duyệt do khác tên chủ Shop)',
        'success'
      );
      setIsBankModalOpen(false);
      fetchOverview();
    } catch (err: any) {
      showToast(err.message || 'Lưu tài khoản ngân hàng thất bại', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteBank = async (acc: CustomerBankAccount) => {
    try {
      await settlementService.deleteMyBankAccount(acc.id);
      showToast('Đã xóa tài khoản ngân hàng', 'success');
      fetchOverview();
    } catch (err: any) {
      showToast(err.message || 'Không thể xóa tài khoản ngân hàng', 'error');
    }
  };

  const handleOpenDetail = async (s: ShopSettlement) => {
    setDetailSettlement(s);
    try {
      const full = await settlementService.getSettlementById(s.id);
      setDetailSettlement(full);
    } catch (err: any) {
      showToast(err.message || 'Không thể tải chi tiết đợt đối soát', 'error');
    }
  };

  return (
    <div className="space-y-6">
      <Toast
        isVisible={toast.isVisible}
        message={toast.message}
        type={toast.type}
      />

      <div className="bg-white p-6 rounded-xl border border-gray-200 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-[#bc0100]">
            <Wallet size={22} />
            <h1 className="text-xl font-bold text-gray-900">Đối Soát COD & Ngân Hàng Nhận Tiền</h1>
          </div>
          <p className="text-sm text-gray-500 mt-1">
            Theo dõi tiền thu hộ COD đủ điều kiện chi trả và quản lý tài khoản ngân hàng nhận tiền của Shop.
          </p>
        </div>
        <button
          onClick={fetchOverview}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-lg cursor-pointer"
        >
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Làm mới
        </button>
      </div>

      {overview && (
        <>
          {/* Summary cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-white p-5 rounded-xl border border-gray-200 shadow-sm">
              <span className="text-xs text-gray-500">COD đủ điều kiện đối soát ({overview.summary.readyOrdersCount} đơn)</span>
              <div className="text-2xl font-extrabold text-[#bc0100] mt-1">
                {formatVND(overview.summary.readyNetPayoutAmount)}
              </div>
              <div className="text-xs text-gray-400 mt-1">
                COD gốc: {formatVND(overview.summary.readyGrossCodAmount)} • Trừ cước: -{formatVND(overview.summary.readyDeductedShippingAmount)}
              </div>
            </div>
            <div className="bg-white p-5 rounded-xl border border-gray-200 shadow-sm">
              <span className="text-xs text-gray-500">Đang trong đợt chờ chuyển khoản</span>
              <div className="text-2xl font-extrabold text-amber-600 mt-1">
                {formatVND(overview.summary.pendingAmount)}
              </div>
            </div>
            <div className="bg-white p-5 rounded-xl border border-gray-200 shadow-sm">
              <span className="text-xs text-gray-500">Tổng tiền đã nhận (SETTLED_TO_SHOP)</span>
              <div className="text-2xl font-extrabold text-emerald-700 mt-1">
                {formatVND(overview.summary.settledAmount)}
              </div>
            </div>
          </div>

          {/* Bank accounts */}
          <div className="bg-white p-5 rounded-xl border border-gray-200 shadow-sm space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 font-bold text-gray-900">
                <CreditCard size={18} className="text-[#bc0100]" />
                <span>Tài khoản ngân hàng nhận tiền COD</span>
              </div>
              <button
                onClick={openAddBank}
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold bg-[#161D25] text-white rounded-lg cursor-pointer"
              >
                <Plus size={14} /> Thêm tài khoản
              </button>
            </div>

            {overview.bankAccounts.length === 0 ? (
              <p className="text-xs text-gray-500 py-4 text-center">
                Bạn chưa khai báo tài khoản ngân hàng nào. Vui lòng thêm tài khoản để Admin đối soát trả tiền COD.
              </p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {overview.bankAccounts.map((acc) => (
                  <div
                    key={acc.id}
                    className="p-4 rounded-xl border border-gray-200 bg-gray-50/70 flex justify-between items-start gap-3 text-xs"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-sm text-gray-900">{acc.bankCode}</span>
                        <span className="text-gray-600">{acc.bankName}</span>
                        {acc.isDefault && (
                          <span className="px-1.5 py-0.5 bg-blue-100 text-blue-700 rounded text-[10px] font-bold">
                            Mặc định
                          </span>
                        )}
                      </div>
                      <div className="font-mono font-bold text-gray-800 text-sm">{acc.accountNumber}</div>
                      <div className="text-gray-600">Chủ TK: <b>{acc.accountHolder}</b></div>
                      <div>
                        <span
                          className={`inline-block px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                            acc.verificationStatus === 'VERIFIED'
                              ? 'bg-emerald-100 text-emerald-700'
                              : acc.verificationStatus === 'REJECTED'
                              ? 'bg-rose-100 text-rose-700'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {acc.verificationStatus === 'VERIFIED'
                            ? 'Đã xác minh'
                            : acc.verificationStatus === 'REJECTED'
                            ? `Từ chối: ${acc.rejectReason || ''}`
                            : 'Chờ Admin duyệt (lệch tên chủ Shop)'}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={() => openEditBank(acc)}
                        className="px-2 py-1 bg-white border border-gray-300 rounded hover:bg-gray-100 cursor-pointer"
                      >
                        Sửa
                      </button>
                      <button
                        onClick={() => handleDeleteBank(acc)}
                        className="p-1.5 text-rose-600 hover:bg-rose-50 rounded cursor-pointer"
                        title="Xóa tài khoản"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Ready orders */}
          {overview.readyOrders.length > 0 && (
            <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
              <div className="p-4 border-b border-gray-100 font-bold text-sm text-gray-900 flex items-center gap-2">
                <Banknote size={18} className="text-emerald-600" />
                <span>Đơn hàng COD sẵn sàng chờ kỳ đối soát ({overview.readyOrders.length} đơn)</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-gray-50 text-gray-600 uppercase">
                    <tr>
                      <th className="py-2.5 px-4">Mã đơn</th>
                      <th className="py-2.5 px-4">Người nhận</th>
                      <th className="py-2.5 px-4">Giao lúc</th>
                      <th className="py-2.5 px-4">COD đã thu</th>
                      <th className="py-2.5 px-4">Trừ cước</th>
                      <th className="py-2.5 px-4">Thực nhận</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {overview.readyOrders.map((ord) => (
                      <tr key={ord.orderPaymentId}>
                        <td className="py-2.5 px-4 font-mono font-bold">{ord.orderCode}</td>
                        <td className="py-2.5 px-4">{ord.receiverName}</td>
                        <td className="py-2.5 px-4 text-gray-500">{formatVietnamDateTime(ord.deliveredAt)}</td>
                        <td className="py-2.5 px-4 font-semibold">{formatVND(ord.grossCodAmount)}</td>
                        <td className="py-2.5 px-4 text-amber-700">
                          {Number(ord.deductedShippingAmount) > 0
                            ? `-${formatVND(ord.deductedShippingAmount)}`
                            : '0 đ'}
                        </td>
                        <td className="py-2.5 px-4 font-bold text-emerald-700">{formatVND(ord.netAmount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Settlement history */}
          <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
            <div className="p-4 border-b border-gray-100 font-bold text-sm text-gray-900">
              Lịch sử đợt đối soát trả tiền ({overview.settlements.length} đợt)
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#161D25] text-white uppercase">
                  <tr>
                    <th className="py-3 px-4">Mã đợt</th>
                    <th className="py-3 px-4">Tài khoản nhận</th>
                    <th className="py-3 px-4">COD / Trừ cước</th>
                    <th className="py-3 px-4">Thực nhận</th>
                    <th className="py-3 px-4">Trạng thái</th>
                    <th className="py-3 px-4">Mã giao dịch</th>
                    <th className="py-3 px-4">Chi tiết</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {overview.settlements.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-gray-400">
                        Chưa có đợt đối soát trả tiền nào.
                      </td>
                    </tr>
                  ) : (
                    overview.settlements.map((s) => (
                      <tr key={s.id}>
                        <td className="py-3 px-4 font-mono font-bold text-[#bc0100]">
                          <div>{s.code}</div>
                          <div className="text-[11px] font-sans font-normal text-gray-400">
                            {s.ordersCount || 0} đơn • {formatVietnamDateTime(s.createdAt)}
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          {s.bankCodeSnapshot} • {s.accountNumberSnapshot}
                        </td>
                        <td className="py-3 px-4">
                          <div>COD: {formatVND(s.grossCodAmount)}</div>
                          <div className="text-amber-700">Trừ: -{formatVND(s.deductedShippingAmount)}</div>
                        </td>
                        <td className="py-3 px-4 font-extrabold text-emerald-700 text-sm">
                          {formatVND(s.netPayoutAmount)}
                        </td>
                        <td className="py-3 px-4">
                          {s.status === 'PAID' ? (
                            <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                              <CheckCircle2 size={13} /> Đã chuyển
                            </span>
                          ) : s.status === 'PENDING' ? (
                            <span className="inline-flex items-center gap-1 text-amber-700 font-semibold">
                              <Clock size={13} /> Chờ chuyển khoản
                            </span>
                          ) : (
                            <span className="text-rose-600 font-semibold">Đã hủy</span>
                          )}
                        </td>
                        <td className="py-3 px-4 font-mono">
                          {s.bankTransferRef ? (
                            <span className="font-semibold text-gray-800">{s.bankTransferRef}</span>
                          ) : (
                            <span className="text-gray-400">—</span>
                          )}
                        </td>
                        <td className="py-3 px-4">
                          <button
                            onClick={() => handleOpenDetail(s)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 bg-gray-100 hover:bg-gray-200 rounded font-semibold cursor-pointer"
                          >
                            <Eye size={13} /> Xem
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* Bank Account Modal */}
      {isBankModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md p-6 space-y-4">
            <h3 className="text-base font-bold text-gray-900">
              {editingBank ? 'Cập nhật tài khoản ngân hàng' : 'Thêm tài khoản ngân hàng nhận COD'}
            </h3>
            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-bold mb-1">Mã ngân hàng * (VD: VCB, TCB, MB)</label>
                <input
                  value={bankCode}
                  onChange={(e) => setBankCode(e.target.value)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">Tên ngân hàng *</label>
                <input
                  value={bankName}
                  onChange={(e) => setBankName(e.target.value)}
                  placeholder="VD: Vietcombank"
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">Số tài khoản *</label>
                <input
                  value={accountNumber}
                  onChange={(e) => setAccountNumber(e.target.value)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">Tên chủ tài khoản *</label>
                <input
                  value={accountHolder}
                  onChange={(e) => setAccountHolder(e.target.value)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">Chi nhánh</label>
                <input
                  value={branchName}
                  onChange={(e) => setBranchName(e.target.value)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                />
              </div>
              <label className="flex items-center gap-2 font-semibold">
                <input
                  type="checkbox"
                  checked={isDefault}
                  onChange={(e) => setIsDefault(e.target.checked)}
                />
                Đặt làm tài khoản mặc định nhận COD
              </label>
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setIsBankModalOpen(false)}
                className="px-4 py-2 text-sm border border-gray-300 rounded-lg cursor-pointer"
              >
                Hủy
              </button>
              <button
                disabled={submitting}
                onClick={handleSaveBank}
                className="px-4 py-2 text-sm font-semibold bg-[#bc0100] text-white rounded-lg cursor-pointer"
              >
                {submitting ? 'Đang lưu...' : 'Lưu tài khoản'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Detail Modal */}
      {detailSettlement && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[85vh] flex flex-col overflow-hidden">
            <div className="p-4 bg-[#161D25] text-white flex justify-between items-center">
              <h3 className="font-bold text-sm">Chi tiết đợt {detailSettlement.code}</h3>
              <button onClick={() => setDetailSettlement(null)} className="text-gray-300 hover:text-white cursor-pointer">
                ✕
              </button>
            </div>
            <div className="p-4 overflow-y-auto space-y-3 text-xs">
              <table className="w-full text-left border border-gray-200">
                <thead className="bg-gray-100 uppercase">
                  <tr>
                    <th className="py-2 px-3">Mã đơn</th>
                    <th className="py-2 px-3">COD thu hộ</th>
                    <th className="py-2 px-3">Trừ cước</th>
                    <th className="py-2 px-3">Thực nhận</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {(detailSettlement.items || []).map((it) => (
                    <tr key={it.id}>
                      <td className="py-2 px-3 font-mono font-bold">{it.orderPayment?.order?.orderCode}</td>
                      <td className="py-2 px-3">{formatVND(it.grossCodAmount)}</td>
                      <td className="py-2 px-3 text-amber-700">-{formatVND(it.deductedShippingAmount)}</td>
                      <td className="py-2 px-3 font-bold text-emerald-700">{formatVND(it.netAmount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default CustomerSettlementTab;
