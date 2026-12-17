import React, { useEffect, useState } from 'react';
import {
  Banknote,
  Building2,
  CheckCircle2,
  Clock,
  CreditCard,
  Eye,
  RefreshCw,
  ShieldAlert,
  Wallet,
  XCircle,
} from 'lucide-react';
import {
  settlementService,
  type CustomerBankAccount,
  type ReadyShopSettlementGroup,
  type ShopSettlement,
} from '../../../../services/settlement.service';
import { formatVND, formatVietnamDateTime } from '../../../../lib/utils';
import { Toast } from '../../../../components/ui/Toast';

export const ShopSettlementTab: React.FC = () => {
  const [subTab, setSubTab] = useState<'ready' | 'batches' | 'bank-accounts'>('ready');
  const [holdingDays, setHoldingDays] = useState<string>('');
  const [effectiveHoldingDays, setEffectiveHoldingDays] = useState<number>(0);

  const [readyShops, setReadyShops] = useState<ReadyShopSettlementGroup[]>([]);
  const [readyLoading, setReadyLoading] = useState<boolean>(true);
  const [expandedShopId, setExpandedShopId] = useState<string | null>(null);
  const [selectedOrdersByShop, setSelectedOrdersByShop] = useState<Record<string, string[]>>({});

  const [settlements, setSettlements] = useState<ShopSettlement[]>([]);
  const [settlementStatusFilter, setSettlementStatusFilter] = useState<string>('PENDING');
  const [batchesLoading, setBatchesLoading] = useState<boolean>(false);

  const [bankAccounts, setBankAccounts] = useState<CustomerBankAccount[]>([]);
  const [bankStatusFilter, setBankStatusFilter] = useState<string>('PENDING_REVIEW');
  const [banksLoading, setBanksLoading] = useState<boolean>(false);

  // Modals
  const [createModalShop, setCreateModalShop] = useState<ReadyShopSettlementGroup | null>(null);
  const [createBankId, setCreateBankId] = useState<string>('');
  const [createAdjustment, setCreateAdjustment] = useState<string>('0');
  const [createNote, setCreateNote] = useState<string>('');
  const [createSubmitting, setCreateSubmitting] = useState<boolean>(false);

  const [detailSettlement, setDetailSettlement] = useState<ShopSettlement | null>(null);
  const [detailLoading, setDetailLoading] = useState<boolean>(false);

  const [payModalSettlement, setPayModalSettlement] = useState<ShopSettlement | null>(null);
  const [payTransferRef, setPayTransferRef] = useState<string>('');
  const [payNote, setPayNote] = useState<string>('');
  const [paySubmitting, setPaySubmitting] = useState<boolean>(false);

  const [cancelModalSettlement, setCancelModalSettlement] = useState<ShopSettlement | null>(null);
  const [cancelReason, setCancelReason] = useState<string>('');
  const [cancelSubmitting, setCancelSubmitting] = useState<boolean>(false);

  const [rejectBankModal, setRejectBankModal] = useState<CustomerBankAccount | null>(null);
  const [rejectBankReason, setRejectBankReason] = useState<string>('');
  const [bankSubmitting, setBankSubmitting] = useState<boolean>(false);

  const [toast, setToast] = useState<{ isVisible: boolean; message: string; type: 'success' | 'error' }>({
    isVisible: false,
    message: '',
    type: 'success',
  });

  const showToast = (message: string, type: 'success' | 'error' = 'success') => {
    setToast({ isVisible: true, message, type });
    setTimeout(() => setToast((p) => ({ ...p, isVisible: false })), 4000);
  };

  const fetchReady = async (customDays?: number) => {
    setReadyLoading(true);
    try {
      const parsedDays =
        customDays !== undefined
          ? customDays
          : holdingDays.trim() !== ''
          ? Number(holdingDays)
          : undefined;
      const res = await settlementService.getReadyToSettle(
        parsedDays !== undefined && !Number.isNaN(parsedDays) ? { holdingDays: parsedDays } : undefined
      );
      setReadyShops(res.shops || []);
      setEffectiveHoldingDays(res.holdingDays ?? 0);
      const nextSelections: Record<string, string[]> = {};
      for (const s of res.shops || []) {
        nextSelections[s.customer.id] = s.orders.map((o) => o.orderPaymentId);
      }
      setSelectedOrdersByShop(nextSelections);
    } catch (err: any) {
      showToast(err.message || 'Không thể tải danh sách Shop chờ đối soát', 'error');
    } finally {
      setReadyLoading(false);
    }
  };

  const fetchBatches = async () => {
    setBatchesLoading(true);
    try {
      const res = await settlementService.getSettlements({
        status: settlementStatusFilter === 'ALL' ? undefined : settlementStatusFilter,
        page: 1,
        limit: 50,
      });
      setSettlements(res.items || []);
    } catch (err: any) {
      showToast(err.message || 'Không thể tải danh sách đợt đối soát', 'error');
    } finally {
      setBatchesLoading(false);
    }
  };

  const fetchBankAccounts = async () => {
    setBanksLoading(true);
    try {
      const list = await settlementService.listBankAccountsForAdmin(bankStatusFilter);
      setBankAccounts(list);
    } catch (err: any) {
      showToast(err.message || 'Không thể tải danh sách tài khoản ngân hàng', 'error');
    } finally {
      setBanksLoading(false);
    }
  };

  useEffect(() => {
    if (subTab === 'ready') fetchReady();
    if (subTab === 'batches') fetchBatches();
    if (subTab === 'bank-accounts') fetchBankAccounts();
  }, [subTab, settlementStatusFilter, bankStatusFilter]);

  const handleOpenCreateModal = (shop: ReadyShopSettlementGroup) => {
    const verifiedList = shop.allBankAccounts.filter((b) => b.verificationStatus === 'VERIFIED');
    const preferred = shop.verifiedBankAccount || verifiedList[0];
    setCreateModalShop(shop);
    setCreateBankId(preferred?.id || '');
    setCreateAdjustment('0');
    setCreateNote('');
  };

  const handleCreateSettlement = async () => {
    if (!createModalShop) return;
    const selectedIds = selectedOrdersByShop[createModalShop.customer.id] || [];
    if (selectedIds.length === 0) {
      showToast('Vui lòng chọn ít nhất 1 đơn hàng để chốt đợt đối soát', 'error');
      return;
    }
    if (!createBankId) {
      showToast('Shop chưa có tài khoản ngân hàng đã xác minh (VERIFIED)', 'error');
      return;
    }

    setCreateSubmitting(true);
    try {
      const created = await settlementService.createSettlement({
        customerId: createModalShop.customer.id,
        bankAccountId: createBankId,
        orderPaymentIds: selectedIds,
        adjustmentAmount: Number(createAdjustment) || 0,
        holdingDays: holdingDays.trim() !== '' ? Number(holdingDays) : undefined,
        note: createNote.trim() || undefined,
      });
      showToast(`Đã chốt đợt đối soát ${created.code} thành công!`, 'success');
      setCreateModalShop(null);
      await fetchReady();
      setSubTab('batches');
    } catch (err: any) {
      showToast(err.message || 'Không thể tạo đợt đối soát trả Shop', 'error');
    } finally {
      setCreateSubmitting(false);
    }
  };

  const handleOpenDetail = async (item: ShopSettlement) => {
    setDetailSettlement(item);
    setDetailLoading(true);
    try {
      const full = await settlementService.getSettlementById(item.id);
      setDetailSettlement(full);
    } catch (err: any) {
      showToast(err.message || 'Không thể tải chi tiết đợt đối soát', 'error');
    } finally {
      setDetailLoading(false);
    }
  };

  const handleConfirmPaid = async () => {
    if (!payModalSettlement) return;
    if (!payTransferRef.trim()) {
      showToast('Bắt buộc nhập mã giao dịch / UNC chuyển khoản ngân hàng!', 'error');
      return;
    }
    setPaySubmitting(true);
    try {
      await settlementService.confirmSettlementPaid(payModalSettlement.id, {
        bankTransferRef: payTransferRef.trim(),
        note: payNote.trim() || undefined,
      });
      showToast(`Đã xác nhận chuyển khoản đợt ${payModalSettlement.code}!`, 'success');
      setPayModalSettlement(null);
      setDetailSettlement(null);
      fetchBatches();
    } catch (err: any) {
      showToast(err.message || 'Xác nhận chuyển khoản thất bại', 'error');
    } finally {
      setPaySubmitting(false);
    }
  };

  const handleCancelSettlement = async () => {
    if (!cancelModalSettlement) return;
    if (!cancelReason.trim()) {
      showToast('Bắt buộc nhập lý do hủy đợt đối soát!', 'error');
      return;
    }
    setCancelSubmitting(true);
    try {
      await settlementService.cancelSettlement(cancelModalSettlement.id, {
        reason: cancelReason.trim(),
      });
      showToast(`Đã hủy đợt đối soát ${cancelModalSettlement.code}`, 'success');
      setCancelModalSettlement(null);
      setDetailSettlement(null);
      fetchBatches();
    } catch (err: any) {
      showToast(err.message || 'Hủy đợt đối soát thất bại', 'error');
    } finally {
      setCancelSubmitting(false);
    }
  };

  const handleApproveBank = async (acc: CustomerBankAccount) => {
    setBankSubmitting(true);
    try {
      await settlementService.verifyBankAccount(acc.id, { status: 'VERIFIED' });
      showToast(`Đã xác minh TK ${acc.bankCode} • ${acc.accountNumber}`, 'success');
      fetchBankAccounts();
    } catch (err: any) {
      showToast(err.message || 'Không thể xác minh tài khoản', 'error');
    } finally {
      setBankSubmitting(false);
    }
  };

  const handleRejectBankSubmit = async () => {
    if (!rejectBankModal) return;
    if (!rejectBankReason.trim()) {
      showToast('Vui lòng nhập lý do từ chối tài khoản', 'error');
      return;
    }
    setBankSubmitting(true);
    try {
      await settlementService.verifyBankAccount(rejectBankModal.id, {
        status: 'REJECTED',
        rejectReason: rejectBankReason.trim(),
      });
      showToast('Đã từ chối tài khoản ngân hàng', 'success');
      setRejectBankModal(null);
      fetchBankAccounts();
    } catch (err: any) {
      showToast(err.message || 'Từ chối thất bại', 'error');
    } finally {
      setBankSubmitting(false);
    }
  };

  const getSettlementBadge = (status: string) => {
    switch (status) {
      case 'PENDING':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200">
            <Clock size={12} /> Chờ chuyển khoản
          </span>
        );
      case 'PAID':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
            <CheckCircle2 size={12} /> Đã trả Shop (SETTLED)
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200">
            <XCircle size={12} /> Đã hủy
          </span>
        );
    }
  };

  return (
    <div className="space-y-6">
      <Toast
        isVisible={toast.isVisible}
        message={toast.message}
        type={toast.type}
      />

      {/* Header */}
      <div className="bg-white p-6 rounded-xl border border-gray-200 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5 text-[#bc0100]">
            <Wallet size={24} />
            <h1 className="text-xl font-bold uppercase tracking-tight text-gray-900 font-montserrat">
              Đối Soát & Chi Trả COD Về Shop
            </h1>
          </div>
          <p className="text-sm text-gray-500 mt-1">
            Tổng hợp đơn COD đã thu tiền an toàn, khấu trừ cước SENDER chưa thanh toán và chuyển khoản cho Shop.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1.5 bg-gray-50 border border-gray-200 rounded-lg px-3 py-1.5 text-xs">
            <span className="text-gray-500">Chờ khiếu nại (ngày):</span>
            <input
              type="number"
              min={0}
              max={30}
              value={holdingDays}
              onChange={(e) => setHoldingDays(e.target.value)}
              placeholder={String(effectiveHoldingDays)}
              className="w-14 px-1.5 py-0.5 bg-white border border-gray-300 rounded text-center font-bold text-gray-900"
            />
          </div>
          <button
            onClick={() => {
              if (subTab === 'ready') fetchReady();
              if (subTab === 'batches') fetchBatches();
              if (subTab === 'bank-accounts') fetchBankAccounts();
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-lg cursor-pointer"
          >
            <RefreshCw size={14} /> Làm mới
          </button>
        </div>
      </div>

      {/* Sub-navigation tabs */}
      <div className="flex flex-wrap gap-2">
        {[
          { id: 'ready', label: 'Chờ đối soát theo Shop', icon: Banknote },
          { id: 'batches', label: 'Danh sách đợt chi trả (DS-...)', icon: Building2 },
          { id: 'bank-accounts', label: 'Duyệt TK ngân hàng Shop', icon: CreditCard },
        ].map((t) => {
          const Icon = t.icon;
          const active = subTab === t.id;
          return (
            <button
              key={t.id}
              onClick={() => setSubTab(t.id as any)}
              className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold transition-all cursor-pointer ${
                active
                  ? 'bg-[#161D25] text-white shadow-sm'
                  : 'bg-white text-gray-600 border border-gray-200 hover:bg-gray-50'
              }`}
            >
              <Icon size={16} />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: READY TO SETTLE BY SHOPS */}
      {subTab === 'ready' && (
        <div className="space-y-4">
          {readyLoading ? (
            <div className="bg-white rounded-xl p-12 text-center border border-gray-200 text-gray-400">
              <RefreshCw className="animate-spin mx-auto mb-2 text-[#bc0100]" size={24} />
              Đang tổng hợp đơn COD đủ điều kiện trả Shop...
            </div>
          ) : readyShops.length === 0 ? (
            <div className="bg-white rounded-xl p-12 text-center border border-gray-200 text-gray-500">
              <CheckCircle2 className="mx-auto mb-2 text-emerald-500" size={32} />
              <p className="font-semibold text-gray-700">Không có Shop nào đang chờ đối soát COD</p>
              <p className="text-xs text-gray-400 mt-1">
                Chỉ hiển thị các đơn đã DELIVERED đủ {effectiveHoldingDays} ngày, COD đã REMITTED (phiếu CONFIRMED hoặc ZaloPay SUCCESS) và không dính NEED_REFUND.
              </p>
            </div>
          ) : (
            readyShops.map((shop) => {
              const isExpanded = expandedShopId === shop.customer.id;
              const selectedIds = selectedOrdersByShop[shop.customer.id] || [];
              const selectedOrders = shop.orders.filter((o) => selectedIds.includes(o.orderPaymentId));
              const selectedGross = selectedOrders.reduce((acc, o) => acc + Number(o.grossCodAmount), 0);
              const selectedDeduct = selectedOrders.reduce(
                (acc, o) => acc + Number(o.deductedShippingAmount),
                0
              );
              const selectedCarryIn = Number(shop.carryForwardInAmount) || 0;
              const selectedNet = Math.max(0, selectedGross - selectedDeduct - selectedCarryIn);
              const canCreate =
                selectedOrders.length > 0 &&
                Boolean(shop.verifiedBankAccount) &&
                !shop.pendingSettlement;

              return (
                <div
                  key={shop.customer.id}
                  className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden"
                >
                  <div className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold text-base text-gray-900">
                          {shop.customer.companyName || shop.customer.fullName}
                        </span>
                        <span className="text-xs font-mono bg-gray-100 text-gray-700 px-2 py-0.5 rounded">
                          {shop.customer.customerCode}
                        </span>
                        <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-blue-50 text-blue-700">
                          {shop.customer.customerType === 'BUSINESS' ? 'Doanh nghiệp' : 'Cá nhân'}
                        </span>
                        {shop.pendingSettlement && (
                          <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-amber-100 text-amber-800">
                            Đang có đợt chờ CK: {shop.pendingSettlement.code}
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-gray-500 flex flex-wrap items-center gap-3">
                        <span>SĐT: {shop.customer.phone || '—'}</span>
                        <span>•</span>
                        {shop.verifiedBankAccount ? (
                          <span className="text-emerald-700 font-semibold">
                            TK nhận: {shop.verifiedBankAccount.bankCode} • {shop.verifiedBankAccount.accountNumber} ({shop.verifiedBankAccount.accountHolder})
                          </span>
                        ) : (
                          <span className="text-rose-600 font-semibold">
                            Chưa có TK ngân hàng đã xác minh (VERIFIED)
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-4">
                      <div className="grid grid-cols-3 gap-4 text-right text-xs">
                        <div>
                          <span className="text-gray-400 block">COD ({selectedOrders.length}/{shop.ordersCount} đơn)</span>
                          <span className="font-bold text-gray-900">{formatVND(selectedGross)}</span>
                        </div>
                        <div>
                          <span className="text-gray-400 block">Trừ cước / Nợ cũ</span>
                          <span className="font-bold text-amber-700">
                            -{formatVND(selectedDeduct + selectedCarryIn)}
                          </span>
                        </div>
                        <div>
                          <span className="text-gray-400 block">Thực trả Shop</span>
                          <span className="font-extrabold text-sm text-[#bc0100]">
                            {formatVND(selectedNet)}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          onClick={() =>
                            setExpandedShopId(isExpanded ? null : shop.customer.id)
                          }
                          className="px-3 py-2 text-xs font-semibold bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-lg cursor-pointer"
                        >
                          {isExpanded ? 'Thu gọn đơn' : `Xem ${shop.ordersCount} đơn`}
                        </button>
                        <button
                          disabled={!canCreate}
                          onClick={() => handleOpenCreateModal(shop)}
                          className="px-3.5 py-2 text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          Chốt đợt đối soát
                        </button>
                      </div>
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="border-t border-gray-100 bg-gray-50/70 p-4 overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="text-gray-600 uppercase border-b border-gray-200">
                          <tr>
                            <th className="py-2 px-2">Chọn</th>
                            <th className="py-2 px-2">Mã đơn</th>
                            <th className="py-2 px-2">Người nhận</th>
                            <th className="py-2 px-2">Giao lúc</th>
                            <th className="py-2 px-2">Trả phí / Trạng thái cước</th>
                            <th className="py-2 px-2">COD thu</th>
                            <th className="py-2 px-2">Trừ cước</th>
                            <th className="py-2 px-2">Thực trả đơn</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-200">
                          {shop.orders.map((ord) => {
                            const checked = selectedIds.includes(ord.orderPaymentId);
                            return (
                              <tr key={ord.orderPaymentId}>
                                <td className="py-2 px-2">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={(e) => {
                                      setSelectedOrdersByShop((prev) => {
                                        const cur = prev[shop.customer.id] || [];
                                        const next = e.target.checked
                                          ? [...cur, ord.orderPaymentId]
                                          : cur.filter((x) => x !== ord.orderPaymentId);
                                        return { ...prev, [shop.customer.id]: next };
                                      });
                                    }}
                                  />
                                </td>
                                <td className="py-2 px-2 font-mono font-bold">{ord.orderCode}</td>
                                <td className="py-2 px-2">{ord.receiverName}</td>
                                <td className="py-2 px-2 text-gray-500">
                                  {formatVietnamDateTime(ord.deliveredAt)}
                                </td>
                                <td className="py-2 px-2">
                                  {ord.feePayer} •{' '}
                                  {ord.shippingPaymentStatus === 'PAID' ||
                                  ord.shippingCollectionStatus === 'REMITTED'
                                    ? 'PAID'
                                    : ord.shippingCollectionStatus === 'COLLECTED'
                                      ? 'ĐÃ THU TIỀN MẶT'
                                      : ord.shippingPaymentStatus}
                                </td>
                                <td className="py-2 px-2 font-semibold">{formatVND(ord.grossCodAmount)}</td>
                                <td className="py-2 px-2 text-amber-700 font-semibold">
                                  {Number(ord.deductedShippingAmount) > 0
                                    ? `-${formatVND(ord.deductedShippingAmount)}`
                                    : '0 đ'}
                                </td>
                                <td className="py-2 px-2 font-bold text-emerald-700">
                                  {formatVND(ord.netAmount)}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* TAB 2: SETTLEMENT BATCHES */}
      {subTab === 'batches' && (
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
          <div className="p-4 border-b border-gray-100 flex flex-wrap gap-2">
            {[
              { id: 'PENDING', label: 'Chờ chuyển khoản' },
              { id: 'PAID', label: 'Đã chuyển khoản' },
              { id: 'CANCELLED', label: 'Đã hủy' },
              { id: 'ALL', label: 'Tất cả' },
            ].map((st) => (
              <button
                key={st.id}
                onClick={() => setSettlementStatusFilter(st.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                  settlementStatusFilter === st.id
                    ? 'bg-[#161D25] text-white'
                    : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                }`}
              >
                {st.label}
              </button>
            ))}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#161D25] text-white uppercase">
                <tr>
                  <th className="py-3 px-4">Mã đợt</th>
                  <th className="py-3 px-4">Shop</th>
                  <th className="py-3 px-4">TK nhận tiền (Snapshot)</th>
                  <th className="py-3 px-4">COD / Trừ cước</th>
                  <th className="py-3 px-4">Thực chuyển</th>
                  <th className="py-3 px-4">Trạng thái</th>
                  <th className="py-3 px-4">Mã giao dịch</th>
                  <th className="py-3 px-4">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {batchesLoading ? (
                  <tr>
                    <td colSpan={8} className="py-10 text-center text-gray-400">
                      Đang tải danh sách đợt đối soát...
                    </td>
                  </tr>
                ) : settlements.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-10 text-center text-gray-400">
                      Chưa có đợt đối soát nào phù hợp bộ lọc.
                    </td>
                  </tr>
                ) : (
                  settlements.map((s) => (
                    <tr key={s.id} className="hover:bg-gray-50">
                      <td className="py-3 px-4 font-mono font-bold text-[#bc0100]">
                        <div>{s.code}</div>
                        <div className="text-[11px] text-gray-400 font-sans font-normal">
                          {s.ordersCount || 0} đơn • {formatVietnamDateTime(s.createdAt)}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-semibold text-gray-900">
                          {s.customer?.companyName || s.customer?.fullName}
                        </div>
                        <div className="text-gray-400">{s.customer?.customerCode}</div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-semibold">{s.bankCodeSnapshot} • {s.accountNumberSnapshot}</div>
                        <div className="text-gray-500">{s.accountHolderSnapshot}</div>
                      </td>
                      <td className="py-3 px-4">
                        <div>COD: {formatVND(s.grossCodAmount)}</div>
                        <div className="text-amber-700">Trừ cước: -{formatVND(s.deductedShippingAmount)}</div>
                      </td>
                      <td className="py-3 px-4 font-extrabold text-sm text-emerald-700">
                        <div>{formatVND(s.netPayoutAmount)}</div>
                        {Number(s.carryForwardOutAmount) > 0 && (
                          <div className="text-[11px] text-rose-600 font-normal">
                            Nợ chuyển kỳ sau: {formatVND(s.carryForwardOutAmount)}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        {getSettlementBadge(s.status)}
                      </td>
                      <td className="py-3 px-4 font-mono">
                        {s.bankTransferRef ? (
                          <span className="font-semibold text-emerald-700">{s.bankTransferRef}</span>
                        ) : (
                          <span className="text-gray-400">—</span>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-1.5">
                          <button
                            onClick={() => handleOpenDetail(s)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-gray-100 hover:bg-gray-200 rounded text-gray-700 font-semibold cursor-pointer"
                          >
                            <Eye size={13} /> Chi tiết
                          </button>
                          {s.status === 'PENDING' && (
                            <>
                              <button
                                onClick={() => {
                                  setPayModalSettlement(s);
                                  setPayTransferRef('');
                                  setPayNote('');
                                }}
                                className="px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded font-semibold cursor-pointer"
                              >
                                Đã CK
                              </button>
                              <button
                                onClick={() => {
                                  setCancelModalSettlement(s);
                                  setCancelReason('');
                                }}
                                className="px-2.5 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-600 rounded font-semibold cursor-pointer"
                              >
                                Hủy
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: BANK ACCOUNT VERIFICATION */}
      {subTab === 'bank-accounts' && (
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
          <div className="p-4 border-b border-gray-100 flex flex-wrap gap-2">
            {[
              { id: 'PENDING_REVIEW', label: 'Chờ duyệt lệch tên' },
              { id: 'VERIFIED', label: 'Đã xác minh' },
              { id: 'REJECTED', label: 'Đã từ chối' },
              { id: 'ALL', label: 'Tất cả' },
            ].map((st) => (
              <button
                key={st.id}
                onClick={() => setBankStatusFilter(st.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                  bankStatusFilter === st.id
                    ? 'bg-[#161D25] text-white'
                    : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                }`}
              >
                {st.label}
              </button>
            ))}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#161D25] text-white uppercase">
                <tr>
                  <th className="py-3 px-4">Shop</th>
                  <th className="py-3 px-4">Ngân hàng & Số TK</th>
                  <th className="py-3 px-4">Chủ TK vs Chủ Shop</th>
                  <th className="py-3 px-4">Trạng thái</th>
                  <th className="py-3 px-4">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {banksLoading ? (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-gray-400">
                      Đang tải tài khoản ngân hàng...
                    </td>
                  </tr>
                ) : bankAccounts.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-gray-400">
                      Không có tài khoản ngân hàng nào trong mục này.
                    </td>
                  </tr>
                ) : (
                  bankAccounts.map((acc) => (
                    <tr key={acc.id}>
                      <td className="py-3 px-4">
                        <div className="font-semibold text-gray-900">
                          {acc.customer?.companyName || acc.customer?.fullName}
                        </div>
                        <div className="text-gray-400">{acc.customer?.customerCode}</div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-bold">{acc.bankCode} — {acc.bankName}</div>
                        <div className="font-mono text-gray-700">{acc.accountNumber}</div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-semibold">{acc.accountHolder}</div>
                        {acc.nameMatchesCustomer ? (
                          <span className="text-[11px] text-emerald-700 font-semibold">Khớp tên chủ Shop</span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[11px] text-amber-700 font-semibold">
                            <ShieldAlert size={12} /> Lệch tên — cần đối chiếu giấy tờ
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                            acc.verificationStatus === 'VERIFIED'
                              ? 'bg-emerald-100 text-emerald-700'
                              : acc.verificationStatus === 'REJECTED'
                              ? 'bg-rose-100 text-rose-700'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {acc.verificationStatus}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        {acc.verificationStatus !== 'VERIFIED' && (
                          <button
                            disabled={bankSubmitting}
                            onClick={() => handleApproveBank(acc)}
                            className="mr-2 px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded font-semibold cursor-pointer"
                          >
                            Duyệt
                          </button>
                        )}
                        {acc.verificationStatus !== 'REJECTED' && (
                          <button
                            disabled={bankSubmitting}
                            onClick={() => {
                              setRejectBankModal(acc);
                              setRejectBankReason('');
                            }}
                            className="px-2.5 py-1 bg-rose-50 hover:bg-rose-100 text-rose-600 rounded font-semibold cursor-pointer"
                          >
                            Từ chối
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* MODAL: CREATE SETTLEMENT */}
      {createModalShop && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-lg p-6 space-y-4">
            <h3 className="text-lg font-bold text-gray-900">
              Chốt đợt đối soát trả Shop: {createModalShop.customer.companyName || createModalShop.customer.fullName}
            </h3>
            <div>
              <label className="block text-xs font-bold text-gray-700 mb-1">
                Tài khoản nhận tiền (đã VERIFIED)
              </label>
              <select
                value={createBankId}
                onChange={(e) => setCreateBankId(e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
              >
                {createModalShop.allBankAccounts
                  .filter((b) => b.verificationStatus === 'VERIFIED')
                  .map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.bankCode} • {b.accountNumber} ({b.accountHolder})
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold text-gray-700 mb-1">
                Điều chỉnh / Clawback (VND, mặc định 0)
              </label>
              <input
                type="number"
                value={createAdjustment}
                onChange={(e) => setCreateAdjustment(e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-gray-700 mb-1">Ghi chú đợt đối soát</label>
              <textarea
                rows={2}
                value={createNote}
                onChange={(e) => setCreateNote(e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setCreateModalShop(null)}
                className="px-4 py-2 text-sm font-semibold border border-gray-300 rounded-lg cursor-pointer"
              >
                Hủy
              </button>
              <button
                disabled={createSubmitting}
                onClick={handleCreateSettlement}
                className="px-4 py-2 text-sm font-semibold bg-emerald-600 text-white rounded-lg cursor-pointer disabled:opacity-50"
              >
                {createSubmitting ? 'Đang chốt...' : 'Xác nhận chốt đợt'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: SETTLEMENT DETAIL */}
      {detailSettlement && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="p-5 bg-[#161D25] text-white flex justify-between items-center">
              <div>
                <h3 className="font-bold text-base">Chi Tiết Đợt Đối Soát: {detailSettlement.code}</h3>
                <p className="text-xs text-gray-300">
                  {detailSettlement.bankCodeSnapshot} • {detailSettlement.accountNumberSnapshot} ({detailSettlement.accountHolderSnapshot})
                </p>
              </div>
              <button onClick={() => setDetailSettlement(null)} className="text-gray-300 hover:text-white cursor-pointer">
                ✕
              </button>
            </div>
            <div className="p-5 overflow-y-auto space-y-4 text-xs">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 bg-gray-50 p-3 rounded-xl border border-gray-200">
                <div>
                  <span className="text-gray-400 block">Tổng COD thu hộ</span>
                  <span className="font-bold text-sm">{formatVND(detailSettlement.grossCodAmount)}</span>
                </div>
                <div>
                  <span className="text-gray-400 block">Khấu trừ cước / Nợ cũ</span>
                  <span className="font-bold text-sm text-amber-700">
                    -{formatVND(
                      Number(detailSettlement.deductedShippingAmount) +
                        Number(detailSettlement.carryForwardInAmount)
                    )}
                  </span>
                </div>
                <div>
                  <span className="text-gray-400 block">Thực chuyển cho Shop</span>
                  <span className="font-extrabold text-sm text-[#bc0100]">
                    {formatVND(detailSettlement.netPayoutAmount)}
                  </span>
                </div>
                <div>
                  <span className="text-gray-400 block">Trạng thái</span>
                  <div className="mt-0.5">{getSettlementBadge(detailSettlement.status)}</div>
                </div>
              </div>

              {detailLoading ? (
                <div className="py-8 text-center text-gray-400">Đang tải danh sách đơn...</div>
              ) : (
                <table className="w-full text-left border border-gray-200 rounded-lg overflow-hidden">
                  <thead className="bg-gray-100 text-gray-700 uppercase">
                    <tr>
                      <th className="py-2 px-3">Mã đơn</th>
                      <th className="py-2 px-3">Người nhận</th>
                      <th className="py-2 px-3">COD thu hộ</th>
                      <th className="py-2 px-3">Trừ cước</th>
                      <th className="py-2 px-3">Thực nhận Shop</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {(detailSettlement.items || []).map((it) => (
                      <tr key={it.id}>
                        <td className="py-2 px-3 font-mono font-bold">{it.orderPayment?.order?.orderCode}</td>
                        <td className="py-2 px-3">{it.orderPayment?.order?.receiverName}</td>
                        <td className="py-2 px-3 font-semibold">{formatVND(it.grossCodAmount)}</td>
                        <td className="py-2 px-3 text-amber-700">
                          {Number(it.deductedShippingAmount) > 0
                            ? `-${formatVND(it.deductedShippingAmount)}`
                            : '0 đ'}
                        </td>
                        <td className="py-2 px-3 font-bold text-emerald-700">{formatVND(it.netAmount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}

      {/* MODAL: CONFIRM PAID */}
      {payModalSettlement && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md p-6 space-y-4">
            <h3 className="text-base font-bold text-gray-900">
              Xác nhận đã chuyển khoản {payModalSettlement.code}
            </h3>
            <div className="bg-emerald-50 p-3 rounded-xl text-xs border border-emerald-200">
              <div>Ngân hàng: <b>{payModalSettlement.bankCodeSnapshot} • {payModalSettlement.accountNumberSnapshot}</b></div>
              <div>Chủ TK: <b>{payModalSettlement.accountHolderSnapshot}</b></div>
              <div className="mt-1 text-sm font-extrabold text-[#bc0100]">
                Số tiền chuyển: {formatVND(payModalSettlement.netPayoutAmount)}
              </div>
            </div>
            <div>
              <label className="block text-xs font-bold text-gray-700 mb-1">
                Mã giao dịch / UNC ngân hàng *
              </label>
              <input
                type="text"
                value={payTransferRef}
                onChange={(e) => setPayTransferRef(e.target.value)}
                placeholder="VD: FT243390012345"
                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-gray-700 mb-1">Ghi chú thêm</label>
              <textarea
                rows={2}
                value={payNote}
                onChange={(e) => setPayNote(e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setPayModalSettlement(null)}
                className="px-4 py-2 text-sm border border-gray-300 rounded-lg cursor-pointer"
              >
                Đóng
              </button>
              <button
                disabled={paySubmitting}
                onClick={handleConfirmPaid}
                className="px-4 py-2 text-sm font-semibold bg-emerald-600 text-white rounded-lg cursor-pointer"
              >
                {paySubmitting ? 'Đang lưu...' : 'Xác nhận đã chuyển'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: CANCEL SETTLEMENT */}
      {cancelModalSettlement && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md p-6 space-y-4">
            <h3 className="text-base font-bold text-rose-700">
              Hủy đợt đối soát {cancelModalSettlement.code}
            </h3>
            <p className="text-xs text-gray-600">
              Toàn bộ đơn hàng trong đợt này sẽ được trả về trạng thái chưa đối soát (UNSETTLED) để chốt lại ở đợt sau.
            </p>
            <textarea
              rows={3}
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="Nhập lý do hủy đợt đối soát..."
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setCancelModalSettlement(null)}
                className="px-4 py-2 text-sm border border-gray-300 rounded-lg cursor-pointer"
              >
                Đóng
              </button>
              <button
                disabled={cancelSubmitting}
                onClick={handleCancelSettlement}
                className="px-4 py-2 text-sm font-semibold bg-rose-600 text-white rounded-lg cursor-pointer"
              >
                Xác nhận hủy
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: REJECT BANK ACCOUNT */}
      {rejectBankModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md p-6 space-y-4">
            <h3 className="text-base font-bold text-rose-700">
              Từ chối TK {rejectBankModal.bankCode} • {rejectBankModal.accountNumber}
            </h3>
            <textarea
              rows={3}
              value={rejectBankReason}
              onChange={(e) => setRejectBankReason(e.target.value)}
              placeholder="Nhập lý do từ chối..."
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setRejectBankModal(null)}
                className="px-4 py-2 text-sm border border-gray-300 rounded-lg cursor-pointer"
              >
                Đóng
              </button>
              <button
                disabled={bankSubmitting}
                onClick={handleRejectBankSubmit}
                className="px-4 py-2 text-sm font-semibold bg-rose-600 text-white rounded-lg cursor-pointer"
              >
                Từ chối tài khoản
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default ShopSettlementTab;
