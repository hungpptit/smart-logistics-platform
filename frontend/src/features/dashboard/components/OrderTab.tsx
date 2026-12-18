import React, { useState, useEffect } from 'react';
import { io } from 'socket.io-client';
import { useAuth } from '../../../context/AuthContext';
import { CONFIG } from '../../../config';
import { CreateOrderModal } from './CreateOrderModal';
import { BulkOrderUploadModal } from './BulkOrderUploadModal';
import { RouteOptimizationModal } from './RouteOptimizationModal';
import { OrderRouteChecklist, type RouteChecklistStep } from './OrderRouteChecklist';
import { ZaloPayPaymentModal } from '../../../features/payment/components/ZaloPayPaymentModal';
import { paymentService, type ZaloPayCreateOrderData } from '../../../services/payment.service';
import { formatVND } from '../../../lib/utils';
import { downloadBulkOrderQrSheet } from './bulkQrExport';
import {
  Search,
  Filter,
  RefreshCw,
  Eye,
  Package,
  MapPin,
  ChevronLeft,
  ChevronRight,
  AlertTriangle,
  Bot,
  Printer,
  FileSpreadsheet,
  CheckCircle,
  AlertCircle,
  CreditCard,
  RotateCcw,
  Banknote,
  Clock,
  Pencil,
  Zap,
  QrCode,
  X
} from 'lucide-react';

interface PackageItem {
  id: string;
  packageCode: string;
  weight: number;
  length: number;
  width: number;
  height: number;
  volume: number;
  isFragile: boolean;
  temperatureRequirement?: string;
  currentFacilityId?: string | null;
}

interface OrderPayment {
  id: string;
  shippingFee: number;
  insuranceFee: number;
  codAmount: number;
  finalShippingFee?: number;
  finalInsuranceFee?: number;
  finalCodAmount?: number;
  feePayer: 'SENDER' | 'RECEIVER';
  paymentMethod: 'CASH' | 'BANK_TRANSFER' | 'E_WALLET' | 'COD';
  paymentStatus: 'UNPAID' | 'PAID' | 'REFUNDED';
  shippingPaymentStatus?: 'UNPAID' | 'PAID' | 'REFUNDED';
  shippingCollectionStatus?: string;
  codCollectionStatus?: string;
}

interface OrderStatusHistory {
  id: string;
  status: string;
  reason?: string;
  createdAt: string;
  changedBy?: {
    username: string;
    email: string;
    staff?: { fullName?: string | null } | null;
    customer?: { fullName?: string | null } | null;
  };
}

interface Order {
  id: string;
  orderCode: string;
  status: string;
  pickupType: 'PICKUP' | 'DROP_OFF';
  scheduledPickupAt?: string | null;
  originFacilityId?: string | null;
  destinationFacilityId?: string | null;
  estimatedShippingFee?: number;
  senderName?: string;
  senderPhone?: string;
  pickupAddressText: string;
  pickupLatitude: number;
  pickupLongitude: number;
  receiverName: string;
  receiverPhone: string;
  deliveryAddressText: string;
  deliveryLatitude: number;
  deliveryLongitude: number;
  shippingFee: number;
  insuranceFee: number;
  codAmount: number;
  totalAmount: number;
  estimatedDistance?: number;
  estimatedDuration?: number;
  estimatedDeliveryDate?: string;
  canPrepayShipping?: boolean;
  deliveryFailedCount?: number;
  collectedShippingAmount?: number;
  refundedShippingAmount?: number;
  refundableShippingAmount?: number;
  hasSuccessfulRefund?: boolean;
  hasPendingRefund?: boolean;
  hasPendingNeedRefundFlag?: boolean;
  createdAt: string;
  updatedAt: string;
  package?: PackageItem | null;
  service: {
    serviceCode: string;
    serviceName: string;
  };
  customer?: {
    id: string;
    fullName?: string;
    phone?: string;
    companyName?: string;
    user?: {
      username?: string;
      email?: string;
    };
  };
  packages: PackageItem[];
  payment: OrderPayment;
  statusHistory?: OrderStatusHistory[];
  routeChecklist?: RouteChecklistStep[];
  activeExpressDriver?: {
    driverId?: string | null;
    driverName: string;
    driverPhone?: string | null;
    vehiclePlate?: string | null;
    routeCode?: string | null;
    routeStatus?: string | null;
    isReturnToSenderStop?: boolean;
  } | null;
  expressReturnFeeBreakdown?: {
    outboundShippingTotal: number;
    expressReturnShippingFee: number;
    isOutboundShippingSettledOrCollected: boolean;
    isExpressReturnSettledOrCollected: boolean;
    outboundUnpaidToCollect: number;
    expressReturnUnpaidToCollect: number;
    totalReturnCashToCollect: number;
  } | null;
  originFacility?: {
    id: string;
    facilityCode: string;
    facilityName: string;
  };
  destinationFacility?: {
    id: string;
    facilityCode: string;
    facilityName: string;
  };
}

const STATUS_MAP: Record<string, { label: string; color: string; bg: string }> = {
  CREATED: { label: 'Đã tạo đơn', color: '#2563eb', bg: '#eff6ff' },
  READY_FOR_PICKUP: { label: 'Chờ lấy hàng', color: '#d97706', bg: '#fef3c7' },
  PICKUP_ASSIGNED: { label: 'Đã phân công lấy hàng', color: '#4f46e5', bg: '#e0e7ff' },
  PICKING: { label: 'Đang lấy hàng', color: '#0891b2', bg: '#ecfeff' },
  PICK_FAILED: { label: 'Lấy hàng thất bại', color: '#dc2626', bg: '#fef2f2' },
  PICKED_UP: { label: 'Đã lấy hàng', color: '#16a34a', bg: '#f0fdf4' },
  ARRIVED_ORIGIN_FACILITY: { label: 'Đến kho gửi', color: '#059669', bg: '#ecfdf5' },
  READY_FOR_DISPATCH: { label: 'Sẵn sàng giao hàng', color: '#7c3aed', bg: '#f5f3ff' },
  IN_TRANSIT: { label: 'Đang trung chuyển', color: '#2563eb', bg: '#eff6ff' },
  AT_HUB: { label: 'Tại kho bưu cục', color: '#f59e0b', bg: '#fef3c7' },
  ARRIVED_DEST_FACILITY: { label: 'Đã đến kho đích', color: '#10b981', bg: '#d1fae5' },
  OUT_FOR_DELIVERY: { label: 'Đang giao hàng', color: '#0284c7', bg: '#e0f2fe' },
  DELIVERED: { label: 'Giao hàng thành công', color: '#10b981', bg: '#d1fae5' },
  DELIVERY_FAILED: { label: 'Giao hàng thất bại', color: '#ef4444', bg: '#fee2e2' },
  RETURNING: { label: 'Đang chuyển hoàn', color: '#8b5cf6', bg: '#ede9fe' },
  RETURNED: { label: 'Đã hoàn trả', color: '#6b7280', bg: '#f3f4f6' },
  COMPLETED: { label: 'Đã hoàn thành', color: '#111827', bg: '#e5e7eb' },
  CANCELLED: { label: 'Đã hủy đơn', color: '#9ca3af', bg: '#f3f4f6' },
};

export const OrderTab: React.FC = () => {
  const { token, user } = useAuth();
  const [orders, setOrders] = useState<Order[]>([]);
  const [pagination, setPagination] = useState({
    total: 0,
    page: 1,
    limit: 10,
    totalPages: 1
  });
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const isCustomerDisabled = !!error && (
    error.includes('Hồ sơ khách hàng') ||
    error.includes('ngưng hoạt động') ||
    error.includes('bị khóa')
  );

  // Filter & Search states
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [pickFailedPaidCount, setPickFailedPaidCount] = useState<number>(0);
  const [filterScope, setFilterScope] = useState<string>('CURRENT');
  const [driverFilter, setDriverFilter] = useState<string>('');
  const [driversForFilter, setDriversForFilter] = useState<Array<{ id: string; fullName: string }>>([]);
  const [currentPage, setCurrentPage] = useState<number>(1);

  // Detail & Update Status states
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
  const [detailLoading, setDetailLoading] = useState<boolean>(false);
  const [showPrintLabel, setShowPrintLabel] = useState<boolean>(false);
  const [showCreateModal, setShowCreateModal] = useState<boolean>(false);
  const [editingOrder, setEditingOrder] = useState<any | null>(null);
  const [showBulkUploadModal, setShowBulkUploadModal] = useState<boolean>(false);
  const [isOptimizationModalOpen, setIsOptimizationModalOpen] = useState<boolean>(false);
  const [selectedAiRouteType, setSelectedAiRouteType] = useState<'ALL' | 'PICKUP' | 'DELIVERY'>('DELIVERY');
  const [actionLoading, setActionLoading] = useState<boolean>(false);
  const [exportingQr, setExportingQr] = useState<boolean>(false);
  const [optimizing] = useState<boolean>(false);

  // ZaloPay Payment state
  const [isZaloPayModalOpen, setIsZaloPayModalOpen] = useState<boolean>(false);
  const [zaloPayCreateData, setZaloPayCreateData] = useState<ZaloPayCreateOrderData | null>(null);
  const [payingOrder, setPayingOrder] = useState<Order | null>(null);

  // Manual Refund Modal State (Staff hoàn tiền cước thủ công)
  const [manualRefundModal, setManualRefundModal] = useState<{
    isOpen: boolean;
    order: Order | null;
    refundChannel: 'CASH' | 'BANK_TRANSFER' | 'OTHER';
    amount: string;
    referenceCode: string;
    reason: string;
  }>({
    isOpen: false,
    order: null,
    refundChannel: 'CASH',
    amount: '',
    referenceCode: '',
    reason: '',
  });

  // Reschedule Pickup Modal State (Hẹn lấy lại cho đơn PICK_FAILED)
  const [reschedulePickupModal, setReschedulePickupModal] = useState<{
    isOpen: boolean;
    order: Order | null;
    mode: 'NEAREST' | 'CUSTOM';
    dateOption: 'TODAY' | 'TOMORROW';
    shiftOption: 'MORNING' | 'AFTERNOON';
    reason: string;
  }>({
    isOpen: false,
    order: null,
    mode: 'CUSTOM',
    dateOption: 'TOMORROW',
    shiftOption: 'MORNING',
    reason: '',
  });

  // Custom Confirmation & Notification Popup State
  const [confirmDialog, setConfirmDialog] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    type?: 'warning' | 'danger' | 'info' | 'success';
    confirmText?: string;
    cancelText?: string;
    onConfirm: () => void;
  }>({
    isOpen: false,
    title: '',
    message: '',
    onConfirm: () => { },
  });

  const [popupAlert, setPopupAlert] = useState<{
    isOpen: boolean;
    type: 'success' | 'error' | 'info';
    title: string;
    message: string;
  }>({
    isOpen: false,
    type: 'info',
    title: '',
    message: '',
  });

  const showAlert = (title: string, message: string, type: 'success' | 'error' | 'info' = 'info') => {
    setPopupAlert({
      isOpen: true,
      title,
      message,
      type,
    });
  };

  const isAdminOrStaff = user?.roles.includes('ADMIN') || user?.roles.includes('STAFF');
  const isAdmin = user?.roles.includes('ADMIN');
  const isStaff = user?.roles.includes('STAFF') && !user?.roles.includes('ADMIN');
  const isCustomer = user?.roles.includes('CUSTOMER') && !isAdminOrStaff;
  const isStaffWithoutFacility = isStaff && !user?.staffProfile?.assignedFacilityId;

  const [facilities, setFacilities] = useState<any[]>([]);
  const [facilityFilter, setFacilityFilter] = useState<string>(user?.staffProfile?.assignedFacilityId || '');

  const isStaffOnly = isStaff;
  const userAssignedFacilityId = user?.staffProfile?.assignedFacilityId;
  const staffAllowedFacilityIds = [
    ...(userAssignedFacilityId ? [userAssignedFacilityId] : []),
    ...((user?.managedFacilities || []).map((f: any) => f.id).filter(Boolean)),
  ];
  const canOperateOnCurrentFacility =
    isAdmin || (isStaffOnly && Boolean(facilityFilter) && staffAllowedFacilityIds.includes(facilityFilter));
  const canOperateOriginFacility = (originFacilityId?: string | null) =>
    isAdmin || (isStaffOnly && Boolean(originFacilityId) && staffAllowedFacilityIds.includes(originFacilityId!));
  const getPhysicalFacilityId = (order?: Order | null): string | null =>
    order?.package?.currentFacilityId ??
    order?.packages?.[0]?.currentFacilityId ??
    order?.destinationFacilityId ??
    null;
  const canOperatePhysicalFacility = (order?: Order | null) => {
    if (isAdmin) return true;
    const targetFac = getPhysicalFacilityId(order);
    return Boolean(isStaffOnly && targetFac && staffAllowedFacilityIds.includes(targetFac));
  };
  const canOperateRefundFacility = (order?: Order | null) => {
    if (!order) return false;
    if (isAdmin) return true;
    if (order.status === 'PICK_FAILED' || order.status === 'CANCELLED') {
      return canOperateOriginFacility(order.originFacilityId);
    }
    return canOperatePhysicalFacility(order);
  };
  const isManualRefundEligibleOrder = (order?: Order | null) => {
    if (!order || (order.refundableShippingAmount ?? 0) <= 0) return false;
    if (order.hasSuccessfulRefund || order.hasPendingRefund) return false;
    // Không hoàn cước chiều đi khi đơn đã chạy giao thất bại / chuyển hoàn / hoàn trả
    return ['PICK_FAILED', 'CANCELLED'].includes(order.status);
  };
  const [returnOtpModal, setReturnOtpModal] = useState<{
    isOpen: boolean;
    order: Order | null;
    otpCode: string;
    sending: boolean;
    confirming: boolean;
    sentInfo: string | null;
    error: string | null;
  }>({
    isOpen: false,
    order: null,
    otpCode: '',
    sending: false,
    confirming: false,
    sentInfo: null,
    error: null,
  });

  const handleSendReturnOtp = async (targetOrder: Order) => {
    if (!token) return;
    setReturnOtpModal((prev) => ({ ...prev, sending: true, error: null }));
    try {
      const response = await fetch(`${CONFIG.API_BASE_URL}/orders/${targetOrder.id}/standard-return/send-otp`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
      });
      const data = await response.json();
      if (response.ok && data.success) {
        setReturnOtpModal((prev) => ({
          ...prev,
          sending: false,
          sentInfo: data.message || `Đã gửi mã OTP về email ${data.data?.maskedEmail || 'người gửi'}.`,
        }));
      } else {
        setReturnOtpModal((prev) => ({
          ...prev,
          sending: false,
          error: data.message || 'Không thể gửi mã OTP hoàn hàng.',
        }));
      }
    } catch {
      setReturnOtpModal((prev) => ({
        ...prev,
        sending: false,
        error: 'Không thể kết nối máy chủ để gửi mã OTP.',
      }));
    }
  };

  const handleConfirmReturnWithOtp = async () => {
    if (!token || !returnOtpModal.order) return;
    const cleanedOtp = returnOtpModal.otpCode.trim();
    if (!cleanedOtp) {
      setReturnOtpModal((prev) => ({ ...prev, error: 'Vui lòng nhập mã OTP 6 chữ số từ email người gửi.' }));
      return;
    }
    const targetOrder = returnOtpModal.order;
    const returnFee = getStandardReturnFee(targetOrder);
    setReturnOtpModal((prev) => ({ ...prev, confirming: true, error: null }));
    try {
      const response = await fetch(`${CONFIG.API_BASE_URL}/orders/${targetOrder.id}/status`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          status: 'RETURNED',
          returnOtp: cleanedOtp,
          reason: `Đã hoàn trả hàng cho người gửi tại bưu cục gốc (xác thực OTP email). Không hoàn cước chiều đi; phí hoàn chiều về (70% cước gốc) cần thu người gửi: ${returnFee.toLocaleString('vi-VN')} đ.`,
        }),
      });
      const data = await response.json();
      if (response.ok && data.success) {
        setReturnOtpModal({
          isOpen: false,
          order: null,
          otpCode: '',
          sending: false,
          confirming: false,
          sentInfo: null,
          error: null,
        });
        showAlert(
          'XÁC NHẬN HOÀN TRẢ THÀNH CÔNG',
          'Đã xác thực OTP và hoàn tất trả hàng cho người gửi.',
          'success'
        );
        if (selectedOrder?.id === targetOrder.id) {
          fetchOrderDetail(targetOrder.id);
        }
        fetchOrders(currentPage);
      } else {
        setReturnOtpModal((prev) => ({
          ...prev,
          confirming: false,
          error: data.message || 'Mã OTP không hợp lệ hoặc đã hết hạn.',
        }));
      }
    } catch {
      setReturnOtpModal((prev) => ({
        ...prev,
        confirming: false,
        error: 'Không thể kết nối máy chủ để xác nhận hoàn trả.',
      }));
    }
  };

  const isStandardOrder = (order?: Order | null) =>
    Boolean(order && order.service?.serviceCode !== 'EXPRESS');
  const getStandardReturnFee = (order?: Order | null) => {
    const baseFee = Number(order?.payment?.finalShippingFee ?? order?.estimatedShippingFee ?? 0);
    if (!Number.isFinite(baseFee) || baseFee <= 0) return 0;
    return Math.round(baseFee * 0.7);
  };
  const isPackageBackAtOrigin = (order?: Order | null) =>
    Boolean(
      order?.originFacilityId &&
        getPhysicalFacilityId(order) === order.originFacilityId
    );
  const canConfirmStandardReturnAtOrigin = (order?: Order | null) =>
    Boolean(
      isStandardOrder(order) &&
        order?.status === 'RETURNING' &&
        (order.deliveryFailedCount ?? 0) >= 3 &&
        isPackageBackAtOrigin(order) &&
        canOperateOriginFacility(order?.originFacilityId)
    );
  const isPickFailedPaidOrder = (order: Order) =>
    order.status === 'PICK_FAILED' && order.payment?.shippingPaymentStatus === 'PAID';

  const handleRunAiOptimization = (type: 'ALL' | 'PICKUP' | 'DELIVERY' = 'DELIVERY') => {
    setSelectedAiRouteType(type);
    setIsOptimizationModalOpen(true);
  };





  useEffect(() => {
    if (user?.staffProfile?.assignedFacilityId && !facilityFilter) {
      setFacilityFilter(user.staffProfile.assignedFacilityId);
    }
  }, [user]);

  useEffect(() => {
    const fetchFacilitiesForFilter = async () => {
      if (!token || !isAdminOrStaff) return;
      try {
        const response = await fetch(`${CONFIG.API_BASE_URL}/facilities?limit=100`, {
          method: 'GET',
          headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json'
          }
        });
        const data = await response.json();
        if (response.ok && data.success) {
          setFacilities(data.data || []);
        }
      } catch (err) {
        console.error('Error fetching facilities for filter:', err);
      }
    };
    fetchFacilitiesForFilter();
  }, [token, isAdminOrStaff]);

  useEffect(() => {
    const fetchDriversForFilter = async () => {
      if (!token || !isAdminOrStaff) return;
      try {
        const facParam = facilityFilter ? `&facilityId=${encodeURIComponent(facilityFilter)}` : '';
        const response = await fetch(`${CONFIG.API_BASE_URL}/drivers?limit=100${facParam}`, {
          method: 'GET',
          headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
        });
        const data = await response.json();
        if (response.ok && data.success) {
          setDriversForFilter(data.data || []);
        }
      } catch (err) {
        console.error('Error fetching drivers for filter:', err);
      }
    };
    fetchDriversForFilter();
  }, [token, isAdminOrStaff, facilityFilter]);

  const fetchPickFailedPaidCount = async (effectiveFacilityId: string) => {
    if (!token || !isAdminOrStaff) return;
    try {
      const countUrl = `${CONFIG.API_BASE_URL}/orders?page=1&limit=1&status=PICK_FAILED&shippingPaymentStatus=PAID&facilityId=${encodeURIComponent(effectiveFacilityId)}`;
      const res = await fetch(countUrl, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
      });
      const data = await res.json();
      if (res.ok && data.success) {
        const total =
          typeof data.pagination?.total === 'number'
            ? data.pagination.total
            : Array.isArray(data.data)
              ? data.data.length
              : 0;
        setPickFailedPaidCount(total);
      }
    } catch (err) {
      console.error('Error fetching PICK_FAILED + PAID count:', err);
    }
  };

  const fetchOrders = async (page: number = 1) => {
    if (!token) return;
    setLoading(true);
    setError(null);
    try {
      const effectiveFacilityId = facilityFilter || user?.staffProfile?.assignedFacilityId || user?.managedFacilities?.[0]?.id || '';
      const isPickFailedPaidFilter = statusFilter === 'PICK_FAILED_PAID';
      const effectiveStatus = isPickFailedPaidFilter ? 'PICK_FAILED' : statusFilter;
      const shippingPaymentQuery = isPickFailedPaidFilter ? '&shippingPaymentStatus=PAID' : '';
      const driverQuery = isAdminOrStaff && driverFilter ? `&driverId=${encodeURIComponent(driverFilter)}` : '';
      const url = `${CONFIG.API_BASE_URL}/orders?page=${page}&limit=10&search=${encodeURIComponent(searchTerm)}&status=${encodeURIComponent(effectiveStatus)}${shippingPaymentQuery}&facilityId=${encodeURIComponent(effectiveFacilityId)}&filterScope=${encodeURIComponent(filterScope)}${driverQuery}`;

      if (isAdminOrStaff && !isPickFailedPaidFilter) {
        void fetchPickFailedPaidCount(effectiveFacilityId);
      }

      const response = await fetch(url, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        }
      });
      const data = await response.json();
      if (response.ok && data.success) {
        setOrders(data.data || []);
        if (data.pagination) {
          setPagination(data.pagination);
          if (isAdminOrStaff && isPickFailedPaidFilter && typeof data.pagination.total === 'number') {
            setPickFailedPaidCount(data.pagination.total);
          }
        }
      } else {
        setError(data.message || 'Không thể lấy danh sách đơn hàng.');
      }
    } catch (err) {
      console.error(err);
      setError('Lỗi kết nối máy chủ backend.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchOrders(currentPage);
  }, [currentPage, statusFilter, facilityFilter, filterScope, driverFilter, token, user]);

  // Real-time socket & periodic background refresh for Order status changes
  useEffect(() => {
    if (!token) return;

    const socketUrl = CONFIG.API_BASE_URL.replace('/api/v1', '');
    const socket = io(socketUrl, {
      transports: ['websocket'],
      auth: { token }
    });

    socket.on('connect', () => {
      socket.emit('join:admin');
    });

    const handleRefetch = () => {
      fetchOrders(currentPage);
    };

    socket.on('routes_updated', handleRefetch);
    socket.on('driver:duty_status_changed', handleRefetch);
    socket.on('route:assigned', handleRefetch);
    socket.on('route:reset', handleRefetch);

    return () => {
      socket.emit('leave:admin');
      socket.disconnect();
    };
  }, [token, currentPage, statusFilter, filterScope, facilityFilter, searchTerm]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (currentPage === 1) {
      fetchOrders(1);
    } else {
      setCurrentPage(1);
    }
  };

  const fetchOrderDetail = async (orderId: string) => {
    if (!token) return;
    setDetailLoading(true);
    try {
      const response = await fetch(`${CONFIG.API_BASE_URL}/orders/${orderId}`, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        }
      });
      const data = await response.json();
      if (response.ok && data.success) {
        setSelectedOrder(data.data);
      } else {
        alert(data.message || 'Không thể lấy thông tin chi tiết đơn hàng.');
      }
    } catch (err) {
      console.error(err);
      alert('Không thể kết nối máy chủ để xem chi tiết.');
    } finally {
      setDetailLoading(false);
    }
  };

  const handleOpenEditOrder = async (orderId: string) => {
    if (!token) return;
    setActionLoading(true);
    try {
      const response = await fetch(`${CONFIG.API_BASE_URL}/orders/${orderId}`, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        }
      });
      const data = await response.json();
      if (response.ok && data.success && data.data) {
        setEditingOrder(data.data);
        setShowCreateModal(true);
      } else {
        showAlert('KHÔNG THỂ CHỈNH SỬA', data.message || 'Không tải được chi tiết đơn hàng.', 'error');
      }
    } catch (err) {
      console.error(err);
      showAlert('LỖI KẾT NỐI', 'Không thể kết nối máy chủ để tải đơn hàng.', 'error');
    } finally {
      setActionLoading(false);
    }
  };

  const PREPAY_ALLOWED_STATUSES = new Set([
    'CREATED',
    'READY_FOR_PICKUP',
    'PICKUP_ASSIGNED',
    'PICKING',
    'PICK_FAILED',
    'PICKED_UP',
    'ARRIVED_ORIGIN_FACILITY',
    'READY_FOR_DISPATCH',
    'IN_TRANSIT',
    'AT_HUB',
    'OUT_FOR_DELIVERY',
  ]);

  const isUnpaidShipping = (order: Order) => {
    if (typeof order.canPrepayShipping === 'boolean') {
      return order.canPrepayShipping;
    }
    if (!PREPAY_ALLOWED_STATUSES.has(order.status)) return false;
    if (order.payment?.feePayer && order.payment.feePayer !== 'SENDER') return false;
    if (order.payment?.shippingPaymentStatus) {
      return order.payment.shippingPaymentStatus === 'UNPAID';
    }
    if (order.payment?.paymentStatus) {
      return order.payment.paymentStatus === 'UNPAID';
    }
    return false;
  };

  const getShippingPayAmount = (order: Order) => {
    if (order.payment?.finalShippingFee != null) {
      return Number(order.payment.finalShippingFee || 0) + Number(order.payment.finalInsuranceFee || 0);
    }
    return Number(order.shippingFee || 0) + Number(order.insuranceFee || 0);
  };

  const handleOpenZaloPay = async (order: Order) => {
    try {
      setActionLoading(true);
      const res = await paymentService.createZaloPayOrder({
        orderId: order.id,
        transactionType: 'PREPAY_SHIPPING',
        description: `Thanh toán cước đơn ${order.orderCode}`,
      });

      if (res.data) {
        setPayingOrder(order);
        setZaloPayCreateData(res.data);
        setIsZaloPayModalOpen(true);

        if (res.data.orderUrl) {
          window.open(res.data.orderUrl, '_blank');
        }
      }
    } catch (err: any) {
      showAlert('Lỗi thanh toán ZaloPay', err.message || 'Không thể tạo phiên thanh toán ZaloPay', 'error');
    } finally {
      setActionLoading(false);
    }
  };

  const handleZaloPaySuccess = () => {
    showAlert('Thanh toán thành công', 'Cước đơn hàng đã được thanh toán thành công qua ZaloPay!', 'success');
    fetchOrders(currentPage);
    if (selectedOrder) {
      fetchOrderDetail(selectedOrder.id);
    }
  };

  const handleCancelOrder = (orderId: string) => {
    if (!token) return;
    setConfirmDialog({
      isOpen: true,
      title: 'XÁC NHẬN HỦY VẬN ĐƠN',
      message: 'Bạn có chắc chắn muốn hủy đơn hàng này không? Thao tác này sẽ dừng vận chuyển và không thể hoàn tác.',
      type: 'danger',
      confirmText: 'Xác nhận Hủy Đơn',
      cancelText: 'Quay lại',
      onConfirm: async () => {
        setConfirmDialog(prev => ({ ...prev, isOpen: false }));
        setActionLoading(true);
        try {
          const response = await fetch(`${CONFIG.API_BASE_URL}/orders/${orderId}/cancel`, {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${token}`,
              'Content-Type': 'application/json'
            }
          });
          const data = await response.json();
          if (response.ok && data.success) {
            showAlert('HỦY ĐƠN THÀNH CÔNG', 'Đơn hàng đã được hủy thành công trên hệ thống.', 'success');
            if (selectedOrder?.id === orderId) {
              fetchOrderDetail(orderId);
            }
            fetchOrders(currentPage);
          } else {
            showAlert('LỖI HỦY ĐƠN', data.message || 'Hủy đơn hàng thất bại.', 'error');
          }
        } catch (err) {
          console.error(err);
          showAlert('LỖI KẾT NỐI', 'Không thể kết nối đến máy chủ API.', 'error');
        } finally {
          setActionLoading(false);
        }
      }
    });
  };

  const handleReadyForPickup = (orderId: string, fromPickFailed: boolean = false) => {
    if (!token) return;
    setConfirmDialog({
      isOpen: true,
      title: fromPickFailed ? 'CHUYỂN VỀ SẴN SÀNG LẤY HÀNG' : 'SẴN SÀNG LẤY HÀNG',
      message: fromPickFailed
        ? 'Xác nhận chuyển đơn lấy hàng thất bại này về trạng thái Sẵn sàng lấy hàng để điều phối viên xếp chuyến lấy lại?'
        : 'Báo cho Shipper biết đơn hàng này đã được đóng gói xong và SẴN SÀNG LẤY HÀNG?',
      type: 'info',
      confirmText: 'Xác nhận sẵn sàng',
      cancelText: 'Hủy bỏ',
      onConfirm: async () => {
        setConfirmDialog(prev => ({ ...prev, isOpen: false }));
        setActionLoading(true);
        try {
          const response = await fetch(`${CONFIG.API_BASE_URL}/orders/${orderId}/status`, {
            method: 'PUT',
            headers: {
              'Authorization': `Bearer ${token}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              status: 'READY_FOR_PICKUP',
              ...(fromPickFailed
                ? { reason: 'Điều phối viên chuyển đơn lấy thất bại về Sẵn sàng lấy hàng' }
                : {}),
            })
          });
          const data = await response.json();
          if (response.ok && data.success) {
            showAlert(
              'THÔNG BÁO THÀNH CÔNG',
              fromPickFailed
                ? 'Đã chuyển đơn hàng về Sẵn sàng lấy hàng. Điều phối viên có thể xếp chuyến lấy lại.'
                : 'Đã báo trạng thái Sẵn sàng lấy hàng! Hệ thống đã thông báo cho Shipper khu vực.',
              'success'
            );
            if (selectedOrder?.id === orderId) {
              fetchOrderDetail(orderId);
            }
            fetchOrders(currentPage);
          } else {
            showAlert('LỖI CẬP NHẬT', data.message || 'Không thể cập nhật trạng thái đơn hàng.', 'error');
          }
        } catch (err) {
          console.error(err);
          showAlert('LỖI KẾT NỐI', 'Lỗi kết nối máy chủ khi báo sẵn sàng lấy hàng.', 'error');
        } finally {
          setActionLoading(false);
        }
      }
    });
  };

  const handleBulkExportQrImages = async () => {
    if (orders.length === 0) {
      alert('Không có đơn hàng nào trong danh sách hiện tại để tải mã QR.');
      return;
    }
    setExportingQr(true);
    try {
      await downloadBulkOrderQrSheet(orders);
    } catch (err: any) {
      console.error('Lỗi tải mã QR hàng loạt:', err);
      alert(err?.message || 'Không thể tạo ảnh mã QR hàng loạt.');
    } finally {
      setExportingQr(false);
    }
  };

  const handleBulkReadyForPickup = () => {
    if (!token) return;
    setConfirmDialog({
      isOpen: true,
      title: 'SẴN SÀNG LẤY HÀNG HÀNG LOẠT',
      message:
        'Chuyển toàn bộ đơn Lấy tận nơi đang ở trạng thái Đã tạo đơn sang Sẵn sàng lấy hàng để hệ thống điều phối tài xế? (Các đơn Gửi tại kho sẽ được giữ nguyên).',
      type: 'info',
      confirmText: 'Xác nhận hàng loạt',
      cancelText: 'Hủy bỏ',
      onConfirm: async () => {
        setConfirmDialog((prev) => ({ ...prev, isOpen: false }));
        setActionLoading(true);
        try {
          const response = await fetch(`${CONFIG.API_BASE_URL}/orders/bulk-ready-for-pickup`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({}),
          });
          const data = await response.json();
          if (response.ok && data.success && data.data) {
            const { updatedCount, failedCount, totalMatched } = data.data;
            if (totalMatched === 0) {
              showAlert(
                'KHÔNG CÓ ĐƠN PHÙ HỢP',
                'Hiện không có đơn Lấy tận nơi nào ở trạng thái Đã tạo đơn.',
                'info'
              );
            } else if (failedCount > 0) {
              showAlert(
                'HOÀN TẤT MỘT PHẦN',
                `Đã chuyển ${updatedCount}/${totalMatched} đơn sang Sẵn sàng lấy hàng (${failedCount} đơn không thể cập nhật).`,
                'info'
              );
            } else {
              showAlert(
                'THÔNG BÁO THÀNH CÔNG',
                `Đã chuyển ${updatedCount} đơn hàng sang trạng thái Sẵn sàng lấy hàng!`,
                'success'
              );
            }
            if (selectedOrder) {
              fetchOrderDetail(selectedOrder.id);
            }
            fetchOrders(currentPage);
          } else {
            showAlert('LỖI CẬP NHẬT', data.message || 'Không thể cập nhật trạng thái hàng loạt.', 'error');
          }
        } catch (err) {
          console.error(err);
          showAlert('LỖI KẾT NỐI', 'Lỗi kết nối máy chủ khi cập nhật hàng loạt.', 'error');
        } finally {
          setActionLoading(false);
        }
      },
    });
  };

  const handleDispatchExpressOrder = async (order: Order, ignorePreviousRejections = false) => {
    if (!token) return;
    setActionLoading(true);
    try {
      const response = await fetch(`${CONFIG.API_BASE_URL}/routes/dispatch-express/${order.id}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          forceExtendRadius: true,
          ignorePreviousRejections,
        }),
      });
      const data = await response.json();
      if (response.ok && data.success) {
        showAlert(
          'ĐIỀU PHỐI HỎA TỐC THÀNH CÔNG',
          data.message || `Đã gán tài xế Hỏa tốc cho đơn ${order.orderCode}.`,
          'success'
        );
        if (selectedOrder?.id === order.id) {
          fetchOrderDetail(order.id);
        }
        fetchOrders(currentPage);
      } else if (data?.data?.allDriversRejected && !ignorePreviousRejections) {
        setConfirmDialog({
          isOpen: true,
          type: 'warning',
          title: 'TẤT CẢ TÀI XẾ ĐÃ TỪ CHỐI ĐƠN NÀY',
          message:
            (data.message ||
              `Tất cả tài xế Hỏa tốc đang trực tuyến đều đã từ chối nhận đơn ${order.orderCode} trước đó.`) +
            ' Bạn có muốn ép gửi lại yêu cầu điều phối cho cả các tài xế đã từ chối không?',
          confirmText: 'Gửi lại cho tất cả tài xế',
          cancelText: 'Đóng',
          onConfirm: () => {
            setConfirmDialog((prev) => ({ ...prev, isOpen: false }));
            void handleDispatchExpressOrder(order, true);
          },
        });
      } else {
        showAlert(
          'CHƯA THỂ ĐIỀU PHỐI',
          data.message || 'Hiện chưa tìm thấy tài xế Hỏa tốc (ON_DEMAND) khả dụng.',
          'error'
        );
      }
    } catch (err) {
      console.error(err);
      showAlert('LỖI KẾT NỐI', 'Không thể kết nối máy chủ khi điều phối Hỏa tốc.', 'error');
    } finally {
      setActionLoading(false);
    }
  };

  const handleTransitionRecoveryStatus = (
    order: Order,
    targetStatus: 'AT_HUB' | 'RETURNING' | 'RETURNED',
    title: string,
    message: string,
    defaultReason: string
  ) => {
    if (!token) return;
    setConfirmDialog({
      isOpen: true,
      title,
      message,
      type: targetStatus === 'AT_HUB' ? 'info' : 'warning',
      confirmText: 'Xác nhận thực hiện',
      cancelText: 'Hủy bỏ',
      onConfirm: async () => {
        setConfirmDialog((prev) => ({ ...prev, isOpen: false }));
        setActionLoading(true);
        try {
          const response = await fetch(`${CONFIG.API_BASE_URL}/orders/${order.id}/status`, {
            method: 'PUT',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              status: targetStatus,
              reason: defaultReason,
            }),
          });
          const data = await response.json();
          if (response.ok && data.success) {
            showAlert(
              'CẬP NHẬT THÀNH CÔNG',
              targetStatus === 'AT_HUB'
                ? 'Đã chuyển đơn hàng về trạng thái Sẵn sàng giao lại (AT_HUB) và tạm gỡ cờ hoàn tiền nếu có.'
                : targetStatus === 'RETURNING'
                  ? 'Đã chuyển đơn hàng sang Đang chuyển hoàn về người gửi.'
                  : 'Đã xác nhận hoàn trả đơn hàng cho người gửi thành công.',
              'success'
            );
            if (selectedOrder?.id === order.id) {
              fetchOrderDetail(order.id);
            }
            fetchOrders(currentPage);
          } else {
            showAlert('KHÔNG THỂ CẬP NHẬT', data.message || 'Thao tác không hợp lệ.', 'error');
          }
        } catch (err) {
          console.error(err);
          showAlert('LỖI KẾT NỐI', 'Lỗi kết nối máy chủ khi cập nhật trạng thái đơn hàng.', 'error');
        } finally {
          setActionLoading(false);
        }
      },
    });
  };

  const openManualRefundDialog = (order: Order) => {
    setManualRefundModal({
      isOpen: true,
      order,
      refundChannel: 'CASH',
      amount: String(order.refundableShippingAmount ?? 0),
      referenceCode: '',
      reason: `Hoàn tiền cước thủ công cho đơn ${order.orderCode}`,
    });
  };

  const handleSubmitManualRefund = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !manualRefundModal.order) return;
    const numericAmount = Number(manualRefundModal.amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      showAlert('DỮ LIỆU KHÔNG HỢP LỆ', 'Vui lòng nhập số tiền hoàn hợp lệ lớn hơn 0.', 'error');
      return;
    }
    if (!manualRefundModal.reason.trim()) {
      showAlert('THIẾU LÝ DO', 'Vui lòng nhập lý do/ghi chú hoàn tiền thủ công.', 'error');
      return;
    }

    setActionLoading(true);
    try {
      const targetOrder = manualRefundModal.order;
      const response = await fetch(`${CONFIG.API_BASE_URL}/orders/${targetOrder.id}/manual-refund`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          refundChannel: manualRefundModal.refundChannel,
          amount: numericAmount,
          referenceCode: manualRefundModal.referenceCode.trim() || undefined,
          reason: manualRefundModal.reason.trim(),
        }),
      });
      const data = await response.json();
      if (response.ok && data.success) {
        setManualRefundModal((prev) => ({ ...prev, isOpen: false, order: null }));
        showAlert(
          'HOÀN TIỀN THỦ CÔNG THÀNH CÔNG',
          `Đã ghi nhận hoàn ${numericAmount.toLocaleString('vi-VN')} đ tiền cước cho đơn ${targetOrder.orderCode}. Đơn hàng đã được khóa giao lại.`,
          'success'
        );
        if (selectedOrder?.id === targetOrder.id) {
          fetchOrderDetail(targetOrder.id);
        }
        fetchOrders(currentPage);
      } else {
        showAlert('LỖI HOÀN TIỀN', data.message || 'Không thể xác nhận hoàn tiền thủ công.', 'error');
      }
    } catch (err) {
      console.error(err);
      showAlert('LỖI KẾT NỐI', 'Lỗi kết nối máy chủ khi ghi nhận hoàn tiền.', 'error');
    } finally {
      setActionLoading(false);
    }
  };

  const openReschedulePickupModal = (order: Order, defaultMode: 'NEAREST' | 'CUSTOM' = 'CUSTOM') => {
    const vnNow = new Date(Date.now() + 7 * 60 * 60 * 1000);
    const vnHourDec = vnNow.getUTCHours() + vnNow.getUTCMinutes() / 60;
    const defaultDate: 'TODAY' | 'TOMORROW' = vnHourDec >= 17 ? 'TOMORROW' : 'TODAY';
    const defaultShift: 'MORNING' | 'AFTERNOON' =
      defaultDate === 'TODAY' && vnHourDec >= 10.5 ? 'AFTERNOON' : 'MORNING';

    setReschedulePickupModal({
      isOpen: true,
      order,
      mode: defaultMode,
      dateOption: defaultDate,
      shiftOption: defaultShift,
      reason: 'Người gửi hẹn lấy lại sau lần lấy trước chưa thành công',
    });
  };

  const handleReschedulePickupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !reschedulePickupModal.order) return;

    const targetOrder = reschedulePickupModal.order;
    const trimmedReason = reschedulePickupModal.reason.trim();
    if (!trimmedReason) {
      showAlert('THIẾU LÝ DO', 'Vui lòng nhập ghi chú/lý do hẹn lấy lại để khách hàng và điều phối viên nắm rõ.', 'error');
      return;
    }

    const vnNow = new Date(Date.now() + 7 * 60 * 60 * 1000);
    const dayOffset = reschedulePickupModal.dateOption === 'TOMORROW' ? 1 : 0;
    const targetHour = reschedulePickupModal.shiftOption === 'MORNING' ? 11 : 17;
    const customScheduledIso = new Date(
      Date.UTC(vnNow.getUTCFullYear(), vnNow.getUTCMonth(), vnNow.getUTCDate() + dayOffset, targetHour, 0, 0, 0) -
        7 * 60 * 60 * 1000
    ).toISOString();

    const payload =
      reschedulePickupModal.mode === 'NEAREST'
        ? {
            status: 'READY_FOR_PICKUP',
            reason: trimmedReason,
          }
        : {
            status: 'CREATED',
            scheduledPickupAt: customScheduledIso,
            reason: `${trimmedReason} (${reschedulePickupModal.shiftOption === 'MORNING' ? 'Ca Sáng 10:30-12:00' : 'Ca Chiều 16:00-18:00'} ${reschedulePickupModal.dateOption === 'TOMORROW' ? 'Ngày mai' : 'Hôm nay'})`,
          };

    setActionLoading(true);
    try {
      const response = await fetch(`${CONFIG.API_BASE_URL}/orders/${targetOrder.id}/status`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
      const data = await response.json();
      if (response.ok && data.success) {
        setReschedulePickupModal((prev) => ({ ...prev, isOpen: false, order: null }));
        showAlert(
          'ĐÃ CẬP NHẬT LỊCH LẤY LẠI',
          reschedulePickupModal.mode === 'NEAREST'
            ? `Đơn ${targetOrder.orderCode} đã chuyển sang Sẵn sàng lấy lại ở ca gần nhất.`
            : `Đơn ${targetOrder.orderCode} đã được hẹn lấy lại theo lịch mới.`,
          'success'
        );
        if (selectedOrder?.id === targetOrder.id) {
          fetchOrderDetail(targetOrder.id);
        }
        fetchOrders(currentPage);
      } else {
        showAlert('LỖI CẬP NHẬT', data.message || 'Không thể cập nhật lịch hẹn lấy lại.', 'error');
      }
    } catch (err) {
      console.error(err);
      showAlert('LỖI KẾT NỐI', 'Lỗi kết nối máy chủ khi hẹn lấy lại.', 'error');
    } finally {
      setActionLoading(false);
    }
  };

  const formatPrice = (value: any) => {
    return formatVND(value);
  };

  const getOrderTotalAmount = (ord: any) => {
    if (!ord) return 25000;
    if (ord.payment?.totalAmount && Number(ord.payment.totalAmount) > 0) {
      return Number(ord.payment.totalAmount);
    }
    if (ord.totalAmount && Number(ord.totalAmount) > 0) {
      return Number(ord.totalAmount);
    }
    const shipping = Number(ord.estimatedShippingFee ?? ord.shippingFee ?? 25000);
    const cod = Number(ord.estimatedCodAmount ?? ord.codAmount ?? 0);
    const insurance = Number(ord.estimatedInsuranceFee ?? ord.insuranceFee ?? 0);
    const sum = shipping + cod + insurance;
    return sum > 0 ? sum : 25000;
  };

  const formatDate = (dateString?: string) => {
    if (!dateString) return '--';
    const date = new Date(dateString);
    return date.toLocaleString('vi-VN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    });
  };

  const formatScheduledPickupLabel = (scheduledPickupAt?: string | null) => {
    if (!scheduledPickupAt) return 'Chưa hẹn ca cụ thể';
    const raw = new Date(scheduledPickupAt);
    if (Number.isNaN(raw.getTime())) return 'Chưa hẹn ca cụ thể';

    const vnTime = new Date(raw.getTime() + 7 * 60 * 60 * 1000);
    const dd = String(vnTime.getUTCDate()).padStart(2, '0');
    const mm = String(vnTime.getUTCMonth() + 1).padStart(2, '0');
    const yyyy = vnTime.getUTCFullYear();
    const shiftText = vnTime.getUTCHours() < 12 ? 'Ca Sáng (10:30 - 12:00)' : 'Ca Chiều (16:00 - 18:00)';
    return `${shiftText} · ${dd}/${mm}/${yyyy}`;
  };
  const getGroupedOrders = () => {
    if (facilityFilter) {
      const originOrders: Order[] = [];
      const destOrders: Order[] = [];
      const transitOrders: Order[] = [];
      const selectedFacName = facilities.find(f => f.id === facilityFilter)?.facilityName || 'Kho đang chọn';

      orders.forEach((order) => {
        if (order.originFacilityId === facilityFilter) {
          originOrders.push(order);
        } else if (order.destinationFacilityId === facilityFilter) {
          destOrders.push(order);
        } else {
          transitOrders.push(order);
        }
      });

      const result = [];
      if (originOrders.length > 0) {
        result.push({
          facilityName: `📤 Đơn xuất phát từ ${selectedFacName}`,
          list: originOrders
        });
      }
      if (transitOrders.length > 0) {
        result.push({
          facilityName: `📦 Đơn đang phân loại / lưu sọt tại ${selectedFacName}`,
          list: transitOrders
        });
      }
      if (destOrders.length > 0) {
        result.push({
          facilityName: `📥 Đơn gửi đến ${selectedFacName}`,
          list: destOrders
        });
      }
      return result;
    } else {
      const groups: Record<string, Order[]> = {};
      orders.forEach((order) => {
        const facilityName = order.originFacility?.facilityName || 'Chưa phân kho';
        if (!groups[facilityName]) {
          groups[facilityName] = [];
        }
        groups[facilityName].push(order);
      });
      return Object.entries(groups).map(([facilityName, list]) => ({
        facilityName: `Kho gửi: ${facilityName}`,
        list
      }));
    }
  };

  return (
    <div className="flex flex-col gap-4 relative font-montserrat">
      {/* Orders List Container */}
      <div className="w-full flex flex-col gap-4">
        {isStaffWithoutFacility && (
          <div className="bg-amber-50 border border-amber-200 text-amber-800 p-4 rounded-lg flex items-start gap-3 shadow-sm">
            <AlertTriangle className="text-amber-500 shrink-0 mt-0.5" size={18} />
            <div className="text-xs">
              <p className="font-bold uppercase tracking-wider mb-0.5 text-amber-900">Cảnh báo: Chưa được phân công kho làm việc</p>
              <p className="text-amber-700 leading-relaxed font-medium">
                Tài khoản nhân viên của bạn hiện chưa được liên kết với bất kỳ kho bãi/hub nào.
                Do đó, bạn chỉ có thể xem và quản lý các đơn hàng do chính bạn tạo.
                Vui lòng liên hệ Quản trị viên (Admin) để được phân công kho làm việc.
              </p>
            </div>
          </div>
        )}
        <div className="bg-white p-4 rounded-lg border border-[#e2e8f0] shadow-soft flex flex-wrap items-center justify-between gap-3">
          {/* Search bar */}
          <form onSubmit={handleSearchSubmit} className="min-w-[240px] flex-1 flex gap-2">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-3 text-gray-400" size={16} />
              <input
                type="text"
                placeholder="Tìm mã đơn, địa chỉ gửi/nhận..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full pl-9 pr-4 py-2 border border-[#e2e8f0] rounded text-xs focus:outline-none focus:border-[#bc0100] transition-colors"
              />
            </div>
            <button type="submit" className="bg-[#bc0100] hover:bg-[#bc0100]/90 text-white px-4 py-2 rounded text-xs font-bold uppercase tracking-wider transition-colors whitespace-nowrap shrink-0 cursor-pointer">
              Tìm kiếm
            </button>
          </form>

          {/* Filters */}
          <div className="flex flex-wrap items-center gap-2">
            <Filter size={14} className="text-gray-400" />
            <select
              value={filterScope}
              onChange={(e) => {
                setFilterScope(e.target.value);
                setCurrentPage(1);
              }}
              className="px-3 py-2 border border-[#e2e8f0] rounded text-xs focus:outline-none bg-white font-semibold text-indigo-700 shadow-sm"
            >
              <option value="CURRENT">Hàng đang ở trong kho</option>
              <option value="ALL">Tất cả lịch sử đơn kho</option>
            </select>

            {isAdmin && (
              <select
                value={facilityFilter}
                onChange={(e) => {
                  setFacilityFilter(e.target.value);
                  setDriverFilter('');
                  setCurrentPage(1);
                }}
                className="px-3 py-2 border border-[#e2e8f0] rounded text-xs focus:outline-none bg-white font-medium max-w-[150px] truncate"
              >
                <option value="">Tất cả kho bãi</option>
                {facilities.map((fac) => (
                  <option key={fac.id} value={fac.id}>
                    {fac.facilityName}
                  </option>
                ))}
              </select>
            )}

            {isAdminOrStaff && (
              <select
                value={driverFilter}
                onChange={(e) => {
                  setDriverFilter(e.target.value);
                  setCurrentPage(1);
                }}
                className="px-3 py-2 border border-[#e2e8f0] rounded text-xs focus:outline-none bg-white font-medium max-w-[175px] truncate"
                title="Lọc đơn hàng đã phân công tài xế lấy hoặc giao"
              >
                <option value="">Tất cả tài xế</option>
                <option value="ASSIGNED">Đã phân công tài xế</option>
                {driversForFilter.map((drv) => (
                  <option key={drv.id} value={drv.id}>
                    {drv.fullName}
                  </option>
                ))}
              </select>
            )}

            <div className="relative inline-flex items-center">
              <select
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setCurrentPage(1);
                }}
                className={`px-3 py-2 border rounded text-xs focus:outline-none font-medium transition-colors ${
                  statusFilter === 'PICK_FAILED_PAID'
                    ? 'border-amber-500 bg-amber-50 text-amber-900 font-bold'
                    : isAdminOrStaff && pickFailedPaidCount > 0
                      ? 'border-red-400 bg-white text-slate-800 pr-5'
                      : 'border-[#e2e8f0] bg-white'
                }`}
                title={
                  isAdminOrStaff && pickFailedPaidCount > 0
                    ? `Có ${pickFailedPaidCount} đơn lấy hàng thất bại đã trả cước tại bưu cục hiện tại`
                    : undefined
                }
              >
                <option value="">Tất cả trạng thái</option>
                {isAdminOrStaff && (
                  <option value="PICK_FAILED_PAID">
                    {pickFailedPaidCount > 0
                      ? `● Lấy hàng thất bại • Đã trả cước (${pickFailedPaidCount})`
                      : 'Lấy hàng thất bại • Đã trả cước (0)'}
                  </option>
                )}
                {Object.entries(STATUS_MAP).map(([key, val]) => (
                  <option key={key} value={key}>{val.label}</option>
                ))}
              </select>

              {isAdminOrStaff && pickFailedPaidCount > 0 && statusFilter !== 'PICK_FAILED_PAID' && (
                <span
                  className="pointer-events-none absolute -top-2 -right-2 flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-red-600 text-white text-[10px] font-extrabold shadow-sm ring-2 ring-white"
                  aria-label={`${pickFailedPaidCount} đơn lấy hàng thất bại đã trả cước`}
                >
                  <span className="absolute inset-0 rounded-full bg-red-500 opacity-75 animate-ping" />
                  <span className="relative">
                    {pickFailedPaidCount > 99 ? '99+' : pickFailedPaidCount}
                  </span>
                </span>
              )}
            </div>

            <button
              onClick={() => fetchOrders(currentPage)}
              disabled={loading}
              className="px-3 py-2 border border-[#e2e8f0] rounded hover:bg-gray-100 text-gray-700 font-semibold text-xs transition-colors flex items-center gap-1.5 cursor-pointer shadow-sm bg-white whitespace-nowrap shrink-0"
              title="Làm mới lại danh sách đơn hàng"
            >
              <RefreshCw size={14} className={loading ? 'animate-spin text-[#bc0100]' : 'text-gray-600'} />
              <span>Làm mới</span>
            </button>

            {isStaffOnly && facilityFilter !== userAssignedFacilityId && (
              <span className="text-[10px] text-amber-700 bg-amber-50 px-2.5 py-1.5 rounded border border-amber-200 font-bold flex items-center gap-1 shrink-0" title="Tài khoản nhân viên chỉ được thực hiện thao tác quản lý/gom cụm tại bưu cục được phân công.">
                🔒 Xem bưu cục khác (Chỉ đọc)
              </span>
            )}

            {isAdminOrStaff && canOperateOnCurrentFacility && (
              <>
                <button
                  onClick={() => handleRunAiOptimization('DELIVERY')}
                  disabled={optimizing}
                  className="bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white px-3.5 py-2 rounded text-xs font-bold uppercase tracking-wider transition-colors flex items-center gap-1.5 cursor-pointer shadow-sm whitespace-nowrap shrink-0"
                  title="Kích hoạt thuật toán AI K-Means & VRP gom cụm lộ trình phân đơn cho tài xế"
                >
                  <Bot size={16} className={optimizing ? 'animate-bounce' : ''} />
                  <span>{optimizing ? 'Đang gom...' : 'AI Gom Cụm'}</span>
                </button>
              </>
            )}

            {!isAdmin && (
              <>
                <button
                  onClick={() => {
                    if (isCustomerDisabled) {
                      alert(error || 'Tài khoản của bạn đang bị khóa hoặc ngưng hoạt động. Không thể tạo đơn.');
                      return;
                    }
                    setEditingOrder(null);
                    setShowCreateModal(true);
                  }}
                  disabled={isCustomerDisabled}
                  className={`text-white px-4 py-2 rounded text-xs font-bold uppercase tracking-wider transition-colors flex items-center gap-1 whitespace-nowrap shrink-0 ${isCustomerDisabled
                    ? 'bg-gray-400 opacity-50 cursor-not-allowed'
                    : 'bg-[#bc0100] hover:bg-[#bc0100]/90 cursor-pointer'
                    }`}
                  title={isCustomerDisabled ? (error || 'Hồ sơ đang bị khóa hoặc ngưng hoạt động') : 'Tạo đơn hàng đơn lẻ'}
                >
                  Tạo đơn lẻ
                </button>

                <button
                  onClick={() => {
                    if (isCustomerDisabled) {
                      alert(error || 'Tài khoản của bạn đang bị khóa hoặc ngưng hoạt động. Không thể tạo đơn.');
                      return;
                    }
                    setShowBulkUploadModal(true);
                  }}
                  disabled={isCustomerDisabled}
                  className={`text-white px-3.5 py-2 rounded text-xs font-bold uppercase tracking-wider transition-colors flex items-center gap-1.5 shadow-sm whitespace-nowrap shrink-0 ${isCustomerDisabled
                    ? 'bg-gray-400 opacity-50 cursor-not-allowed'
                    : 'bg-emerald-700 hover:bg-emerald-800 cursor-pointer'
                    }`}
                  title="Upload đơn hàng loạt từ file Excel mẫu"
                >
                  <FileSpreadsheet size={16} />
                  <span>Tạo Đơn Loạt (Excel)</span>
                </button>

                {isCustomer && (
                  <>
                    <button
                      onClick={handleBulkReadyForPickup}
                      disabled={isCustomerDisabled || actionLoading}
                      className={`text-white px-3.5 py-2 rounded text-xs font-bold uppercase tracking-wider transition-colors flex items-center gap-1.5 shadow-sm whitespace-nowrap shrink-0 ${
                        isCustomerDisabled || actionLoading
                          ? 'bg-gray-400 opacity-50 cursor-not-allowed'
                          : 'bg-teal-600 hover:bg-teal-700 cursor-pointer'
                      }`}
                      title="Chuyển toàn bộ đơn Lấy tận nơi (Đã tạo đơn) sang Sẵn sàng lấy hàng"
                    >
                      <CheckCircle size={16} />
                      <span>Sẵn sàng lấy hàng</span>
                    </button>

                    <button
                      onClick={handleBulkExportQrImages}
                      disabled={exportingQr || orders.length === 0}
                      className={`text-white px-3.5 py-2 rounded text-xs font-bold uppercase tracking-wider transition-colors flex items-center gap-1.5 shadow-sm whitespace-nowrap shrink-0 ${
                        exportingQr || orders.length === 0
                          ? 'bg-gray-400 opacity-50 cursor-not-allowed'
                          : 'bg-slate-800 hover:bg-slate-900 cursor-pointer'
                      }`}
                      title="Tải 1 ảnh PNG tổng hợp toàn bộ mã QR đơn hàng đang hiển thị để gửi Zalo / in dán test"
                    >
                      <QrCode size={16} />
                      <span>{exportingQr ? 'Đang tạo QR...' : 'Tải QR hàng loạt'}</span>
                    </button>
                  </>
                )}
              </>
            )}
          </div>
        </div>

        {/* Orders Table */}
        <div className="bg-white rounded-lg border border-[#e2e8f0] shadow-soft overflow-hidden">
          {loading ? (
            <div className="py-20 flex flex-col items-center justify-center text-gray-400 gap-3">
              <RefreshCw size={36} className="animate-spin text-[#bc0100]" />
              <p className="text-xs uppercase font-bold tracking-wider">Đang tải danh sách đơn hàng...</p>
            </div>
          ) : error ? (
            <div className="py-16 text-center text-red-500 flex flex-col items-center gap-2">
              <AlertTriangle size={36} />
              <p className="text-xs font-bold uppercase tracking-wider">{error}</p>
            </div>
          ) : orders.length === 0 ? (
            <div className="py-20 text-center text-gray-400 flex flex-col items-center gap-3">
              <Package size={48} className="text-gray-300" />
              <p className="text-xs font-bold uppercase tracking-wider">Không tìm thấy đơn hàng nào trong hệ thống</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-gray-100 text-xs">
                <thead className="bg-[#F4F4F4] text-gray-500 font-bold uppercase tracking-wider">
                  <tr>
                    <th className="px-6 py-4 text-left">Mã Đơn</th>
                    <th className="px-6 py-4 text-left">Hình Thức Gửi</th>
                    <th className="px-6 py-4 text-left">Gói Dịch Vụ</th>
                    <th className="px-6 py-4 text-left">Địa Chỉ Nhận</th>
                    <th className="px-6 py-4 text-left">Tổng Chi Phí</th>
                    <th className="px-6 py-4 text-left">Trạng Thái</th>
                    <th className="px-6 py-4 text-center">Hành Động</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 bg-white">
                  {getGroupedOrders().map((group) => (
                    <React.Fragment key={group.facilityName}>
                      {/* Facility Group Header Row */}
                      <tr className="bg-[#bc0100]/5 border-y border-[#bc0100]/10">
                        <td colSpan={7} className="px-6 py-3 text-xs font-bold text-[#bc0100] select-none align-middle">
                          <div className="flex items-center gap-1.5">
                            <span className="inline-block w-1.5 h-3 bg-[#bc0100] rounded-sm"></span>
                            <span>{group.facilityName}</span>
                            <span className="text-[10px] bg-[#bc0100]/10 text-[#bc0100] px-2 py-0.5 rounded-full font-medium ml-1">
                              {group.list.length} đơn hàng
                            </span>
                          </div>
                        </td>
                      </tr>
                      {group.list.map((order) => {
                        const statusInfo = STATUS_MAP[order.status] || { label: order.status, color: '#374151', bg: '#f3f4f6' };
                        return (
                          <tr key={order.id} className="hover:bg-gray-50 transition-colors">
                            <td className="px-6 py-4 font-mono font-bold text-[#161D25]">{order.orderCode}</td>
                            <td className="px-6 py-4 font-medium">
                              {order.pickupType === 'PICKUP' ? (
                                <span className="text-blue-600 font-bold bg-blue-50 px-2 py-0.5 rounded text-[10px]">Lấy tận nơi</span>
                              ) : (
                                <span className="text-amber-600 font-bold bg-amber-50 px-2 py-0.5 rounded text-[10px]">Gửi tại kho</span>
                              )}
                            </td>
                            <td className="px-6 py-4 font-medium text-gray-600">{order.service?.serviceName || 'N/A'}</td>
                            <td className="px-6 py-4 text-gray-500 max-w-[200px] truncate" title={order.deliveryAddressText}>
                              {order.deliveryAddressText}
                            </td>
                            <td className="px-6 py-4 font-bold text-[#bc0100]">
                              {formatPrice(getOrderTotalAmount(order))}
                            </td>
                            <td className="px-6 py-4">
                              <div className="flex flex-col items-start gap-1">
                                <span
                                  className="px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider inline-block"
                                  style={{ color: statusInfo.color, backgroundColor: statusInfo.bg }}
                                >
                                  {statusInfo.label}
                                </span>
                                {isPickFailedPaidOrder(order) && (
                                  <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-300">
                                    Đã trả cước, cần xem xét lấy lại
                                  </span>
                                )}
                                {(order.status === 'DELIVERY_FAILED' ||
                                  ((order.status === 'AT_HUB' || order.status === 'OUT_FOR_DELIVERY') &&
                                    (order.deliveryFailedCount ?? 0) > 0)) && (
                                  <span
                                    className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold border ${
                                      (order.deliveryFailedCount ?? 1) >= 3
                                        ? 'bg-purple-50 text-purple-800 border-purple-300'
                                        : 'bg-sky-50 text-sky-800 border-sky-300'
                                    }`}
                                  >
                                    {(order.deliveryFailedCount ?? 1) >= 3
                                      ? `Lần ${order.deliveryFailedCount}/3 • Đủ ĐK chuyển hoàn`
                                      : `Giao thất bại ${order.deliveryFailedCount ?? 1}/3 • Bắt buộc giao lại`}
                                  </span>
                                )}
                                {order.hasSuccessfulRefund && (
                                  <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-300">
                                    Đã hoàn tiền cước
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-6 py-4 text-center flex items-center justify-center gap-2">
                              {isCustomer && isUnpaidShipping(order) && (
                                <button
                                  onClick={() => handleOpenZaloPay(order)}
                                  disabled={actionLoading}
                                  className="bg-[#0068FF] hover:bg-[#0055d4] text-white px-2.5 py-1.5 rounded text-[11px] font-bold flex items-center gap-1 transition-colors shadow-xs cursor-pointer whitespace-nowrap disabled:opacity-50"
                                  title="Thanh toán cước qua ZaloPay"
                                >
                                  <CreditCard size={12} />
                                  <span>Thanh toán ZaloPay</span>
                                </button>
                              )}
                              {order.status === 'CREATED' && (isCustomer || canOperateOriginFacility(order.originFacilityId)) && (
                                <button
                                  onClick={() => handleOpenEditOrder(order.id)}
                                  disabled={actionLoading}
                                  className="bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-300 p-1.5 rounded transition-colors cursor-pointer disabled:opacity-50"
                                  title="Chỉnh sửa đơn hàng (trước khi Sẵn sàng lấy hàng)"
                                >
                                  <Pencil size={12} />
                                </button>
                              )}
                              <button
                                onClick={() => fetchOrderDetail(order.id)}
                                className="bg-[#161D25] hover:bg-gray-800 text-white p-1.5 rounded transition-colors cursor-pointer"
                                title="Xem chi tiết"
                              >
                                <Eye size={12} />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </React.Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Pagination Footer */}
          {pagination.totalPages > 1 && (
            <div className="bg-[#F4F4F4] px-6 py-4 flex flex-col sm:flex-row items-center justify-between gap-3 border-t border-gray-100 font-montserrat">
              <span className="text-gray-500 text-xs font-medium">
                Hiển thị trang <strong className="text-[#161D25]">{pagination.page}</strong> / <strong>{pagination.totalPages}</strong> ({pagination.total} đơn hàng)
              </span>
              <div className="flex items-center gap-2">
                {/* Direct Page Select Dropdown */}
                <div className="flex items-center gap-1.5 text-xs text-gray-500 mr-2">
                  <span className="font-semibold">Trang:</span>
                  <select
                    value={currentPage}
                    onChange={(e) => setCurrentPage(Number(e.target.value))}
                    className="px-2 py-1 border border-gray-300 rounded bg-white text-xs font-bold text-[#161D25] focus:outline-none focus:border-[#bc0100] cursor-pointer"
                  >
                    {Array.from({ length: pagination.totalPages }, (_, i) => i + 1).map((p) => (
                      <option key={p} value={p}>
                        Trang {p}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Page Number Buttons with Ellipsis Windowing */}
                <div className="flex items-center gap-1">
                  <button
                    disabled={currentPage === 1}
                    onClick={() => setCurrentPage(currentPage - 1)}
                    className="p-1.5 border border-gray-300 rounded bg-white hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                    title="Trang trước"
                  >
                    <ChevronLeft size={16} />
                  </button>

                  {(() => {
                    const total = pagination.totalPages;
                    const current = currentPage;
                    const pages: (number | string)[] = [];

                    if (total <= 5) {
                      for (let i = 1; i <= total; i++) pages.push(i);
                    } else {
                      pages.push(1);
                      if (current > 3) pages.push('...');

                      const start = Math.max(2, current - 1);
                      const end = Math.min(total - 1, current + 1);
                      for (let i = start; i <= end; i++) pages.push(i);

                      if (current < total - 2) pages.push('...');
                      pages.push(total);
                    }

                    return pages.map((p, idx) => {
                      if (typeof p === 'string') {
                        return (
                          <span key={`ellipsis-${idx}`} className="px-1.5 text-gray-400 font-bold select-none">
                            ...
                          </span>
                        );
                      }
                      return (
                        <button
                          key={p}
                          onClick={() => setCurrentPage(p)}
                          className={`min-w-[32px] h-[32px] px-2 text-xs font-bold rounded border transition-colors ${p === currentPage
                            ? 'bg-[#bc0100] text-white border-[#bc0100] shadow-sm'
                            : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-50'
                            }`}
                        >
                          {p}
                        </button>
                      );
                    });
                  })()}

                  <button
                    disabled={currentPage === pagination.totalPages}
                    onClick={() => setCurrentPage(currentPage + 1)}
                    className="p-1.5 border border-gray-300 rounded bg-white hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                    title="Trang kế tiếp"
                  >
                    <ChevronRight size={16} />
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Order Detail Centered Modal (matching Waybill Label modal style) */}
      {(selectedOrder || detailLoading) && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm"
          onClick={() => setSelectedOrder(null)}
        >
          <div
            className="bg-white rounded-xl shadow-2xl max-w-xl w-full max-h-[90vh] border border-slate-200 flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="p-4 border-b border-gray-100 bg-[#161D25] text-white flex justify-between items-center shrink-0">
            <div>
              <span className="text-[9px] uppercase font-bold text-gray-400">Chi tiết vận đơn</span>
              <h3 className="text-sm font-mono font-bold tracking-widest">{selectedOrder?.orderCode || '...'}</h3>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setShowPrintLabel(true)}
                className="bg-[#bc0100] hover:bg-red-700 text-white text-[10px] font-bold px-2.5 py-1.5 rounded flex items-center gap-1 cursor-pointer transition-colors"
                title="In nhãn Vận đơn (Barcode 1D Code 128 + 2D QR Code)"
              >
                <Printer size={12} />
                <span>In nhãn</span>
              </button>
              <button
                onClick={() => setSelectedOrder(null)}
                className="text-gray-400 hover:text-white p-1 cursor-pointer"
              >
                Đóng
              </button>
            </div>
          </div>

          {detailLoading ? (
            <div className="flex-1 flex flex-col items-center justify-center py-20 text-gray-400 gap-3">
              <RefreshCw size={24} className="animate-spin text-[#bc0100]" />
              <p className="text-[10px] uppercase font-bold tracking-wider">Đang tải chi tiết đơn hàng...</p>
            </div>
          ) : selectedOrder ? (
            <>
              {/* Detail Body */}
              <div className="p-5 flex-1 overflow-y-auto flex flex-col gap-6 text-xs text-gray-600">
                {/* Tracking Code Banner */}
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 flex items-center justify-between">
                  <div>
                    <span className="text-[10px] text-gray-500 uppercase font-bold tracking-wider block">Mã Tra cứu Hành trình</span>
                    <span className="font-mono font-bold text-sm text-[#bc0100]">{selectedOrder.orderCode}</span>
                  </div>
                  <button
                    onClick={() => {
                      navigator.clipboard.writeText(selectedOrder.orderCode);
                      alert(`Đã sao chép mã tra cứu ${selectedOrder.orderCode}!`);
                    }}
                    className="bg-white hover:bg-gray-100 text-gray-700 text-[10px] font-bold px-2.5 py-1.5 rounded border border-gray-300 shadow-xs flex items-center gap-1 cursor-pointer transition-all"
                    title="Sao chép mã tra cứu"
                  >
                    <span>Sao chép mã</span>
                  </button>
                </div>

                {/* Pick Failed + Paid Alert Banner */}
                {isPickFailedPaidOrder(selectedOrder) && (
                  <div className="bg-amber-50 border border-amber-300 rounded-lg p-3 flex items-start gap-2.5 text-amber-900">
                    <AlertTriangle size={16} className="text-amber-600 shrink-0 mt-0.5" />
                    <div className="space-y-0.5">
                      <p className="font-extrabold text-[11px] uppercase tracking-wide">
                        Đã trả cước, cần xem xét lấy lại
                      </p>
                      <p className="text-[11px] text-amber-800 leading-relaxed">
                        Khách hàng đã thanh toán cước trực tuyến sau khi đơn báo lấy thất bại. Vui lòng kiểm tra lý do bên dưới trước khi chuyển thủ công về Sẵn sàng lấy hàng.
                      </p>
                    </div>
                  </div>
                )}

                {/* Delivery Failed / Returning Recovery & Refund Summary Banner */}
                {selectedOrder.service?.serviceCode === 'EXPRESS' &&
                (selectedOrder.status === 'DELIVERY_FAILED' ||
                  selectedOrder.status === 'RETURNING' ||
                  selectedOrder.status === 'RETURNED') ? (
                  <div className="rounded-lg p-3 border bg-purple-50 border-purple-300 text-purple-950 flex flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="font-extrabold text-[11px] uppercase tracking-wide flex items-center gap-1.5">
                        <RotateCcw size={14} />
                        <span>
                          {selectedOrder.status === 'RETURNED'
                            ? 'HỎA TỐC 2H — ĐÃ HOÀN TRẢ TRỰC TIẾP NGƯỜI GỬI'
                            : 'HỎA TỐC 2H — ĐANG HOÀN TRẢ TRỰC TIẾP NGƯỜI GỬI'}
                        </span>
                      </span>
                      {selectedOrder.expressReturnFeeBreakdown && (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-white border border-purple-200">
                          Phí hoàn 70%: {formatPrice(selectedOrder.expressReturnFeeBreakdown.expressReturnShippingFee)}
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] leading-relaxed text-purple-900">
                      Đơn Hỏa tốc không quay về kho hay giao lại 3 lần như đơn thường. Shipper chạy thẳng về trả tận tay Người gửi
                      {selectedOrder.expressReturnFeeBreakdown &&
                      selectedOrder.expressReturnFeeBreakdown.outboundUnpaidToCollect > 0
                        ? ` và thu từ Người gửi: ${formatPrice(selectedOrder.expressReturnFeeBreakdown.outboundUnpaidToCollect)} (100% cước chiều đi) + ${formatPrice(selectedOrder.expressReturnFeeBreakdown.expressReturnShippingFee)} (70% cước hoàn).`
                        : selectedOrder.expressReturnFeeBreakdown
                          ? ` và thu thêm ${formatPrice(selectedOrder.expressReturnFeeBreakdown.expressReturnShippingFee)} (70% cước hoàn về).`
                          : '.'}
                    </p>
                  </div>
                ) : (selectedOrder.status === 'DELIVERY_FAILED' ||
                  selectedOrder.status === 'RETURNING' ||
                  selectedOrder.status === 'RETURNED' ||
                  selectedOrder.hasSuccessfulRefund) && (
                  <div
                    className={`rounded-lg p-3 border flex flex-col gap-1.5 ${
                      selectedOrder.hasSuccessfulRefund
                        ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                        : (selectedOrder.deliveryFailedCount ?? 1) >= 3 || selectedOrder.status !== 'DELIVERY_FAILED'
                          ? 'bg-purple-50 border-purple-300 text-purple-900'
                          : 'bg-sky-50 border-sky-300 text-sky-900'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="font-extrabold text-[11px] uppercase tracking-wide flex items-center gap-1.5">
                        <RotateCcw size={14} />
                        <span>
                          {selectedOrder.hasSuccessfulRefund
                            ? 'Đã xác nhận hoàn tiền cước thủ công'
                            : selectedOrder.status === 'DELIVERY_FAILED'
                              ? `Giao thất bại lần ${selectedOrder.deliveryFailedCount ?? 1}/3`
                              : selectedOrder.status === 'RETURNING'
                                ? `Đang chuyển hoàn (đã giao thất bại ${selectedOrder.deliveryFailedCount ?? 3} lần)`
                                : 'Đơn hàng đã hoàn trả người gửi'}
                        </span>
                      </span>
                      {!selectedOrder.hasSuccessfulRefund &&
                      ((selectedOrder.status === 'DELIVERY_FAILED' && (selectedOrder.deliveryFailedCount ?? 1) >= 3) ||
                        selectedOrder.status === 'RETURNING' ||
                        selectedOrder.status === 'RETURNED') ? (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-white/80 border border-current/20">
                          {(() => {
                            const retFee = getStandardReturnFee(selectedOrder);
                            const pay = selectedOrder.payment;
                            const isOutboundPaidOrCollected =
                              pay?.shippingPaymentStatus === 'PAID' ||
                              pay?.shippingCollectionStatus === 'COLLECTED' ||
                              pay?.shippingCollectionStatus === 'REMITTED';
                            const outboundUnpaid = !isOutboundPaidOrCollected
                              ? Number(pay?.finalShippingFee ?? selectedOrder.estimatedShippingFee ?? 0)
                              : 0;
                            return outboundUnpaid > 0
                              ? `Cần thu: ${formatPrice(outboundUnpaid + retFee)}`
                              : `Phí hoàn 70%: ${formatPrice(retFee)}`;
                          })()}
                        </span>
                      ) : (selectedOrder.collectedShippingAmount ?? 0) > 0 && (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-white/80 border border-current/20">
                          Cước khả hoàn: {formatPrice(selectedOrder.refundableShippingAmount ?? 0)}
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] leading-relaxed">
                      {selectedOrder.hasSuccessfulRefund
                        ? 'Khoản cước trả trước của đơn hàng này đã được hoàn thủ công. Hệ thống đã khóa không cho đi giao lại.'
                        : selectedOrder.status === 'DELIVERY_FAILED' && (selectedOrder.deliveryFailedCount ?? 1) < 3
                          ? 'Theo quy định bắt buộc giao lại tối thiểu 2 lần (tổng 3 lần thất bại), hiện chưa được phép chuyển hoàn. Chỉ kho đang giữ hàng được bấm Cho đi giao lại.'
                          : (() => {
                              const retFee = getStandardReturnFee(selectedOrder);
                              const pay = selectedOrder.payment;
                              const isOutboundPaidOrCollected =
                                pay?.shippingPaymentStatus === 'PAID' ||
                                pay?.shippingCollectionStatus === 'COLLECTED' ||
                                pay?.shippingCollectionStatus === 'REMITTED';
                              const outboundUnpaid = !isOutboundPaidOrCollected
                                ? Number(pay?.finalShippingFee ?? selectedOrder.estimatedShippingFee ?? 0)
                                : 0;
                              const feeSentence =
                                outboundUnpaid > 0
                                  ? `Chiều đi chưa thu (${formatPrice(outboundUnpaid)}) + phí hoàn 70% (${formatPrice(retFee)}) = Tổng cần thu người gửi: ${formatPrice(outboundUnpaid + retFee)}.`
                                  : `Cước chiều đi đã thanh toán/đã thu (không hoàn lại); phí hoàn 70% cần thu người gửi: ${formatPrice(retFee)}.`;
                              if (selectedOrder.status === 'RETURNING' && !isPackageBackAtOrigin(selectedOrder)) {
                                return `Đơn đang luân chuyển ngược chiều về bưu cục gốc (chưa về tới kho gốc nên chưa thể chốt hoàn trả). ${feeSentence}`;
                              }
                              if (selectedOrder.status === 'RETURNING' && isPackageBackAtOrigin(selectedOrder)) {
                                return `Kiện hàng đã về tới bưu cục gốc, sẵn sàng bàn giao trả lại người gửi. ${feeSentence}`;
                              }
                              return feeSentence;
                            })()}
                    </p>
                  </div>
                )}

                {/* Quick Summary Row */}
                <div className="flex items-center justify-between border-b border-gray-100 pb-3">
                  <div>
                    <span className="text-[10px] text-gray-400 block font-medium">Gói dịch vụ</span>
                    <span className="font-bold text-[#161D25]">{selectedOrder.service?.serviceName}</span>
                  </div>
                  <div>
                    <span className="text-[10px] text-gray-400 block font-medium">Hình thức gửi</span>
                    <span className="font-bold text-[#161D25]">
                      {selectedOrder.pickupType === 'PICKUP' ? 'Lấy tận nơi' : 'Gửi tại kho'}
                    </span>
                  </div>
                  <div className="text-right">
                    <span className="text-[10px] text-gray-400 block font-medium">Trạng thái</span>
                    <span
                      className="px-2.5 py-0.5 rounded-full text-[9px] font-bold uppercase tracking-wider inline-block"
                      style={{
                        color: (STATUS_MAP[selectedOrder.status] || { color: '#000' }).color,
                        backgroundColor: (STATUS_MAP[selectedOrder.status] || { bg: '#fff' }).bg
                      }}
                    >
                      {(STATUS_MAP[selectedOrder.status] || { label: selectedOrder.status }).label}
                    </span>
                  </div>
                </div>

                {/* Pickup Schedule / Actual Pickup Time */}
                {selectedOrder.service?.serviceCode === 'EXPRESS' ? (
                  <div className="rounded-lg px-3.5 py-2.5 border bg-emerald-50/80 border-emerald-200 flex flex-col gap-1.5">
                    <div className="flex items-center gap-2">
                      <Zap size={14} className="shrink-0 text-emerald-600" />
                      <div>
                        <span className="text-[10px] font-bold uppercase tracking-wider block text-emerald-800">
                          HỎA TỐC 2H — ĐIỀU PHỐI TỨC THỜI (POINT-TO-POINT)
                        </span>
                        <span className="font-bold text-[#161D25] text-xs">
                          {selectedOrder.status === 'READY_FOR_PICKUP'
                            ? 'Đang tìm tài xế Hỏa tốc gần nhất để lấy & giao thẳng'
                            : selectedOrder.status === 'CREATED'
                              ? 'Bấm Sẵn sàng lấy hàng để hệ thống điều phối tài xế ngay'
                              : 'Lấy tận nơi và giao thẳng tới người nhận (không qua ca kho)'}
                        </span>
                      </div>
                    </div>
                    {selectedOrder.activeExpressDriver ? (
                      <div className="mt-1 pt-1.5 border-t border-emerald-200/80 pl-5 text-xs text-emerald-950 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="font-bold text-emerald-800">Tài xế phụ trách:</span>
                        <span className="font-extrabold">
                          {selectedOrder.activeExpressDriver.driverName}
                        </span>
                        {selectedOrder.activeExpressDriver.driverPhone && (
                          <span className="text-emerald-900">
                            ({selectedOrder.activeExpressDriver.driverPhone})
                          </span>
                        )}
                        {selectedOrder.activeExpressDriver.vehiclePlate && (
                          <span className="px-1.5 py-0.5 rounded bg-white border border-emerald-300 text-[10px] font-bold font-mono text-emerald-900">
                            {selectedOrder.activeExpressDriver.vehiclePlate}
                          </span>
                        )}
                        {selectedOrder.activeExpressDriver.routeCode && (
                          <span className="text-[10px] font-mono text-emerald-700">
                            • Chuyến {selectedOrder.activeExpressDriver.routeCode}
                          </span>
                        )}
                      </div>
                    ) : (
                      selectedOrder.status === 'READY_FOR_PICKUP' && (
                        <div className="mt-0.5 pl-5 text-[11px] text-amber-800 font-semibold">
                          Chưa có tài xế nào nhận chuyến — đơn đang ở hàng chờ Sẵn sàng lấy hàng.
                        </div>
                      )
                    )}
                  </div>
                ) : !['RETURNING', 'RETURNED', 'DELIVERED', 'COMPLETED', 'CANCELLED'].includes(selectedOrder.status) &&
                  (selectedOrder.pickupType === 'PICKUP' || selectedOrder.scheduledPickupAt) && (() => {
                  const histories = selectedOrder.statusHistory || [];
                  const pickedUpEvent = histories.find((h) => h.status === 'PICKED_UP');
                  const hasPickFailedHistory = histories.some((h) => h.status === 'PICK_FAILED');
                  const isRescheduledAfterFail = !pickedUpEvent && hasPickFailedHistory;
                  const latestRescheduleEvent = isRescheduledAfterFail
                    ? [...histories].reverse().find(
                        (h) =>
                          (h.status === 'CREATED' || h.status === 'READY_FOR_PICKUP') &&
                          Boolean(h.reason?.trim())
                      )
                    : undefined;

                  return (
                    <div
                      className={`rounded-lg px-3.5 py-2.5 border flex flex-col gap-1.5 ${
                        isRescheduledAfterFail
                          ? 'bg-orange-50/90 border-orange-300'
                          : 'bg-amber-50/70 border-amber-200/80'
                      }`}
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Clock
                            size={14}
                            className={`shrink-0 ${isRescheduledAfterFail ? 'text-orange-600' : 'text-amber-600'}`}
                          />
                          <div>
                            <span
                              className={`text-[10px] font-bold uppercase tracking-wider block ${
                                isRescheduledAfterFail ? 'text-orange-800' : 'text-amber-800/80'
                              }`}
                            >
                              {isRescheduledAfterFail
                                ? 'Lịch hẹn lấy lại (Do người gửi hẹn lại)'
                                : selectedOrder.status === 'READY_FOR_PICKUP' && !pickedUpEvent
                                  ? 'Thời điểm lấy hàng dự kiến (Ca gần nhất)'
                                  : 'Thời điểm lấy hàng dự kiến'}
                            </span>
                            <span className="font-bold text-[#161D25] text-xs">
                              {formatScheduledPickupLabel(selectedOrder.scheduledPickupAt)}
                            </span>
                          </div>
                        </div>
                        {pickedUpEvent && (
                          <div className="sm:text-right border-t sm:border-t-0 pt-1.5 sm:pt-0 border-amber-200/70">
                            <span className="text-[10px] text-emerald-700 font-bold uppercase tracking-wider block">
                              Đã lấy thực tế
                            </span>
                            <span className="font-semibold text-emerald-800 text-xs">
                              {formatDate(pickedUpEvent.createdAt)}
                            </span>
                          </div>
                        )}
                      </div>
                      {isRescheduledAfterFail && (
                        <p className="text-[11px] text-orange-800/90 leading-snug pl-5">
                          {latestRescheduleEvent?.reason ||
                            'Lịch lấy đã được điều chỉnh theo yêu cầu hẹn lấy lại sau lần lấy trước chưa thành công.'}
                        </p>
                      )}
                    </div>
                  );
                })()}

                {/* Path details */}
                <div className="flex flex-col gap-4">
                  <div className="flex gap-3 items-start">
                    <MapPin className="text-[#bc0100] shrink-0 mt-0.5" size={14} />
                    <div>
                      <span className="text-gray-400 font-bold block text-[9px] uppercase tracking-wider mb-0.5">Người gửi & Điểm lấy</span>
                      <p className="font-bold text-[#161D25]">{selectedOrder.senderName || selectedOrder.customer?.fullName || 'Người gửi'} ({selectedOrder.senderPhone || selectedOrder.customer?.phone || 'N/A'})</p>
                      <p className="text-gray-500 mt-0.5 leading-relaxed">{selectedOrder.pickupAddressText}</p>
                      {selectedOrder.service?.serviceCode !== 'EXPRESS' ? (
                        selectedOrder.originFacility && (
                          <p className="text-blue-600 font-bold text-[10px] mt-1.5 flex items-center gap-1">
                            Kho xử lý gửi: {selectedOrder.originFacility.facilityName}
                          </p>
                        )
                      ) : selectedOrder.activeExpressDriver ? (
                        <p className="text-emerald-700 font-bold text-[10px] mt-1.5 flex items-center gap-1">
                          Tài xế nhận chuyến: {selectedOrder.activeExpressDriver.driverName}
                          {selectedOrder.activeExpressDriver.driverPhone
                            ? ` (${selectedOrder.activeExpressDriver.driverPhone})`
                            : ''}
                        </p>
                      ) : (
                        <p className="text-amber-700 font-semibold text-[10px] mt-1.5">
                          Điều phối trực tiếp tài xế Hỏa tốc (không qua bưu cục)
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="border-l-2 border-dashed border-[#bc0100]/30 h-4 ml-1.5 my-[-8px]"></div>

                  <div className="flex gap-3 items-start">
                    <MapPin className="text-green-600 shrink-0 mt-0.5" size={14} />
                    <div>
                      <span className="text-gray-400 font-bold block text-[9px] uppercase tracking-wider mb-0.5">Người nhận & Điểm giao</span>
                      <p className="font-bold text-[#161D25]">{selectedOrder.receiverName} ({selectedOrder.receiverPhone})</p>
                      <p className="text-gray-500 mt-0.5 leading-relaxed">{selectedOrder.deliveryAddressText}</p>
                      {selectedOrder.service?.serviceCode !== 'EXPRESS' && selectedOrder.destinationFacility && (
                        <p className="text-green-600 font-bold text-[10px] mt-1.5 flex items-center gap-1">
                          Kho xử lý nhận: {selectedOrder.destinationFacility.facilityName}
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                {/* Financial Card */}
                <div className="bg-[#F4F4F4] p-4 rounded border border-gray-200/60 flex flex-col gap-2">
                  <div className="flex justify-between items-center text-[10px] font-medium text-gray-500 uppercase">
                    <span>Mục thanh toán</span>
                    <span>Số tiền</span>
                  </div>
                  <div className="border-b border-gray-300/40 my-1"></div>
                  <div className="flex justify-between">
                    <span>Cước vận chuyển gốc</span>
                    <span className="font-semibold">{formatPrice(selectedOrder.shippingFee ?? (selectedOrder as any).estimatedShippingFee)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Phí bảo hiểm khai giá</span>
                    <span className="font-semibold">{formatPrice(selectedOrder.insuranceFee ?? (selectedOrder as any).estimatedInsuranceFee)}</span>
                  </div>
                  {(selectedOrder.codAmount > 0 || (selectedOrder as any).estimatedCodAmount > 0) && (
                    <div className="flex justify-between text-amber-600">
                      <span>Tiền thu hộ COD</span>
                      <span className="font-semibold">{formatPrice(selectedOrder.codAmount ?? (selectedOrder as any).estimatedCodAmount)}</span>
                    </div>
                  )}
                  <div className="border-b border-gray-300/40 my-1"></div>
                  <div className="flex justify-between font-bold text-[#bc0100] text-sm">
                    <span>Tổng chi phí đơn</span>
                    <span>{formatPrice(getOrderTotalAmount(selectedOrder))}</span>
                  </div>
                  <div className="text-[9px] text-gray-400 mt-1 uppercase font-bold tracking-wider flex items-center justify-between flex-wrap gap-1">
                    <span>Thanh toán bởi: {selectedOrder.payment?.feePayer === 'SENDER' ? 'Người gửi' : 'Người nhận'} ({selectedOrder.payment?.paymentMethod})</span>
                    {selectedOrder.payment?.shippingPaymentStatus && (() => {
                      const pay = selectedOrder.payment!;
                      const isPaid =
                        pay.shippingPaymentStatus === 'PAID' ||
                        pay.shippingCollectionStatus === 'REMITTED';
                      const isCollectedCash = !isPaid && pay.shippingCollectionStatus === 'COLLECTED';
                      return (
                        <span
                          className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                            isPaid
                              ? 'bg-emerald-100 text-emerald-700'
                              : isCollectedCash
                                ? 'bg-teal-100 text-teal-800'
                                : 'bg-amber-100 text-amber-700'
                          }`}
                        >
                          {isPaid
                            ? 'CƯỚC: ĐÃ THANH TOÁN'
                            : isCollectedCash
                              ? 'CƯỚC: ĐÃ THU TIỀN MẶT'
                              : 'CƯỚC: CHƯA THANH TOÁN'}
                        </span>
                      );
                    })()}
                  </div>
                  {isCustomer && isUnpaidShipping(selectedOrder) && (
                    <div className="mt-2 pt-2 border-t border-gray-200">
                      <button
                        onClick={() => handleOpenZaloPay(selectedOrder)}
                        disabled={actionLoading}
                        className="w-full bg-[#0068FF] hover:bg-[#0055d4] text-white py-2 px-3 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-colors shadow-xs cursor-pointer uppercase tracking-wider disabled:opacity-50"
                      >
                        <CreditCard size={14} />
                        <span>Thanh toán ZaloPay ({formatPrice(getShippingPayAmount(selectedOrder))})</span>
                      </button>
                    </div>
                  )}
                </div>

                {/* Packages list */}
                <div>
                  <h4 className="font-bold text-[#161D25] uppercase tracking-wider border-b border-gray-100 pb-2 mb-2 flex items-center gap-1.5">
                    <Package size={14} className="text-[#bc0100]" />
                    Chi tiết kiện hàng ({selectedOrder.packages?.length || 0})
                  </h4>
                  <div className="flex flex-col gap-2">
                    {selectedOrder.packages?.map((pkg) => (
                      <div key={pkg.id} className="p-3 bg-white border border-[#e2e8f0] rounded flex justify-between items-center">
                        <div>
                          <p className="font-bold font-mono text-[#161D25]">{pkg.packageCode}</p>
                          <p className="text-gray-400 text-[10px] mt-0.5">Kích thước: {pkg.length} x {pkg.width} x {pkg.height} cm</p>
                        </div>
                        <div className="text-right">
                          <span className="font-bold text-gray-600 block">{pkg.weight} kg</span>
                          {pkg.isFragile && (
                            <span className="text-[9px] font-bold bg-red-100 text-red-600 px-1.5 py-0.5 rounded uppercase">Dễ vỡ</span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Route Checklist & History Timeline */}
                <OrderRouteChecklist
                  checklist={selectedOrder.routeChecklist}
                  statusHistory={selectedOrder.statusHistory}
                  statusMap={STATUS_MAP}
                  formatDate={formatDate}
                />
              </div>

              {/* Customer Sticky Footer Actions */}
              {isCustomer && (selectedOrder.status === 'CREATED' || selectedOrder.status === 'DRAFT' || selectedOrder.status === 'PENDING') && (
                <div className="p-4 border-t border-slate-200 bg-slate-50 flex gap-2 shrink-0">
                  <button
                    onClick={() => handleReadyForPickup(selectedOrder.id)}
                    disabled={actionLoading}
                    className="flex-1 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs py-2.5 px-4 rounded-lg flex items-center justify-center gap-2 shadow-sm transition-all cursor-pointer uppercase tracking-wider"
                  >
                    <CheckCircle size={16} />
                    <span>SẴN SÀNG LẤY HÀNG</span>
                  </button>
                  {selectedOrder.status === 'CREATED' && (
                    <button
                      onClick={() => handleOpenEditOrder(selectedOrder.id)}
                      disabled={actionLoading}
                      className="border border-amber-500 text-amber-700 bg-amber-50 hover:bg-amber-100 font-bold text-xs py-2.5 px-3 rounded-lg flex items-center gap-1.5 transition-colors cursor-pointer uppercase tracking-wider"
                    >
                      <Pencil size={14} />
                      <span>CHỈNH SỬA</span>
                    </button>
                  )}
                  <button
                    onClick={() => handleCancelOrder(selectedOrder.id)}
                    disabled={actionLoading}
                    className="border border-red-500 text-red-600 hover:bg-red-50 font-bold text-xs py-2.5 px-3 rounded-lg transition-colors cursor-pointer uppercase tracking-wider"
                  >
                    HỦY ĐƠN
                  </button>
                </div>
              )}

              {isCustomer && selectedOrder.status === 'PICK_FAILED' && !selectedOrder.hasSuccessfulRefund && (
                <div className="p-4 border-t border-orange-200 bg-orange-50/70 flex flex-wrap gap-2 shrink-0">
                  <button
                    onClick={() => openReschedulePickupModal(selectedOrder, 'NEAREST')}
                    disabled={actionLoading}
                    className="flex-1 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs py-2.5 px-4 rounded-lg flex items-center justify-center gap-2 shadow-sm transition-all cursor-pointer uppercase tracking-wider disabled:opacity-50"
                  >
                    <CheckCircle size={16} />
                    <span>Lấy lại ngay (Ca gần nhất)</span>
                  </button>
                  <button
                    onClick={() => openReschedulePickupModal(selectedOrder, 'CUSTOM')}
                    disabled={actionLoading}
                    className="bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs py-2.5 px-4 rounded-lg flex items-center justify-center gap-2 shadow-sm transition-all cursor-pointer uppercase tracking-wider disabled:opacity-50"
                  >
                    <Clock size={16} />
                    <span>Hẹn ngày / ca lấy lại</span>
                  </button>
                </div>
              )}

              {/* Dispatcher Manual Recovery Action for PICK_FAILED (Origin Facility Only) */}
              {isAdminOrStaff && selectedOrder.status === 'PICK_FAILED' && (
                <div className="p-4 border-t border-amber-200 bg-amber-50/70 flex flex-wrap gap-2 shrink-0">
                  {canOperateOriginFacility(selectedOrder.originFacilityId) && !selectedOrder.hasSuccessfulRefund && (
                    <>
                      <button
                        onClick={() => handleReadyForPickup(selectedOrder.id, true)}
                        disabled={actionLoading}
                        className="flex-1 bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs py-2.5 px-4 rounded-lg flex items-center justify-center gap-2 shadow-sm transition-all cursor-pointer uppercase tracking-wider disabled:opacity-50"
                      >
                        <CheckCircle size={16} />
                        <span>Lấy lại ngay (Ca gần nhất)</span>
                      </button>
                      <button
                        onClick={() => openReschedulePickupModal(selectedOrder, 'CUSTOM')}
                        disabled={actionLoading}
                        className="bg-orange-600 hover:bg-orange-700 text-white font-bold text-xs py-2.5 px-4 rounded-lg flex items-center justify-center gap-2 shadow-sm transition-all cursor-pointer uppercase tracking-wider disabled:opacity-50"
                      >
                        <Clock size={16} />
                        <span>Hẹn lại ngày / ca</span>
                      </button>
                    </>
                  )}
                  {isManualRefundEligibleOrder(selectedOrder) && canOperateRefundFacility(selectedOrder) && (
                    <button
                      onClick={() => openManualRefundDialog(selectedOrder)}
                      disabled={actionLoading}
                      className="bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs py-2.5 px-4 rounded-lg flex items-center justify-center gap-2 shadow-sm transition-all cursor-pointer uppercase tracking-wider disabled:opacity-50"
                    >
                      <Banknote size={16} />
                      <span>Hoàn cước thủ công ({formatPrice(selectedOrder.refundableShippingAmount ?? 0)})</span>
                    </button>
                  )}
                </div>
              )}

              {/* Dispatcher Recovery & Manual Refund Actions for DELIVERY_FAILED / RETURNING / RETURNED (Physical Facility Lock) */}
              {isAdminOrStaff &&
                !(
                  selectedOrder.service?.serviceCode === 'EXPRESS' &&
                  (selectedOrder.status === 'DELIVERY_FAILED' ||
                    selectedOrder.status === 'RETURNING' ||
                    selectedOrder.status === 'RETURNED')
                ) &&
                (selectedOrder.status === 'DELIVERY_FAILED' ||
                  selectedOrder.status === 'RETURNING' ||
                  selectedOrder.status === 'RETURNED' ||
                  selectedOrder.status === 'CANCELLED') &&
                canOperateRefundFacility(selectedOrder) && (
                  <div className="p-4 border-t border-slate-200 bg-slate-50 flex flex-wrap gap-2 shrink-0">
                    {selectedOrder.status === 'DELIVERY_FAILED' &&
                      !selectedOrder.hasSuccessfulRefund &&
                      !selectedOrder.hasPendingRefund && (
                        <button
                          onClick={() =>
                            handleTransitionRecoveryStatus(
                              selectedOrder,
                              'AT_HUB',
                              'CHO ĐƠN HÀNG ĐI GIAO LẠI',
                              `Xác nhận chuyển đơn ${selectedOrder.orderCode} (thất bại ${selectedOrder.deliveryFailedCount ?? 1}/3 lần) sang AT_HUB để AI Gom Cụm xếp chuyến giao lại? Cờ hoàn tiền (nếu có) sẽ được tạm gỡ.`,
                              `Điều phối viên cho đi giao lại (sau lần giao thất bại #${selectedOrder.deliveryFailedCount ?? 1})`
                            )
                          }
                          disabled={actionLoading}
                          className="flex-1 bg-sky-600 hover:bg-sky-700 text-white font-bold text-xs py-2.5 px-4 rounded-lg flex items-center justify-center gap-2 shadow-sm transition-all cursor-pointer uppercase tracking-wider disabled:opacity-50"
                        >
                          <RotateCcw size={15} />
                          <span>Cho đi giao lại (AT_HUB)</span>
                        </button>
                      )}

                    {selectedOrder.status === 'DELIVERY_FAILED' && (selectedOrder.deliveryFailedCount ?? 1) >= 3 && (
                      <button
                        onClick={() =>
                          handleTransitionRecoveryStatus(
                            selectedOrder,
                            'RETURNING',
                            'CHUYỂN HOÀN VỀ NGƯỜI GỬI',
                            `Đơn ${selectedOrder.orderCode} đã giao thất bại đủ ${selectedOrder.deliveryFailedCount ?? 3} lần. Xác nhận chuyển sang Đang chuyển hoàn (RETURNING)?`,
                            `Chuyển hoàn về người gửi sau ${selectedOrder.deliveryFailedCount ?? 3} lần giao thất bại`
                          )
                        }
                        disabled={actionLoading}
                        className="flex-1 bg-purple-700 hover:bg-purple-800 text-white font-bold text-xs py-2.5 px-4 rounded-lg flex items-center justify-center gap-2 shadow-sm transition-all cursor-pointer uppercase tracking-wider disabled:opacity-50"
                      >
                        <Package size={15} />
                        <span>Chuyển hoàn (RETURNING)</span>
                      </button>
                    )}

                    {selectedOrder.status === 'RETURNING' &&
                      (canConfirmStandardReturnAtOrigin(selectedOrder) ? (
                        <button
                          onClick={() => {
                            if (isAdmin) {
                              const returnFee = getStandardReturnFee(selectedOrder);
                              handleTransitionRecoveryStatus(
                                selectedOrder,
                                'RETURNED',
                                'XÁC NHẬN ĐÃ HOÀN TRẢ NGƯỜI GỬI',
                                `Xác nhận đã bàn giao trả lại kiện hàng ${selectedOrder.orderCode} cho người gửi tại bưu cục gốc? Không hoàn cước chiều đi; phí hoàn 70% cần thu người gửi: ${formatPrice(returnFee)}.`,
                                `Đã hoàn trả hàng cho người gửi tại bưu cục gốc. Không hoàn cước chiều đi; phí hoàn chiều về (70% cước gốc) cần thu người gửi: ${returnFee.toLocaleString('vi-VN')} đ.`
                              );
                            } else {
                              setReturnOtpModal({
                                isOpen: true,
                                order: selectedOrder,
                                otpCode: '',
                                sending: false,
                                confirming: false,
                                sentInfo: null,
                                error: null,
                              });
                            }
                          }}
                          disabled={actionLoading}
                          className="flex-1 bg-slate-800 hover:bg-slate-900 text-white font-bold text-xs py-2.5 px-4 rounded-lg flex items-center justify-center gap-2 shadow-sm transition-all cursor-pointer uppercase tracking-wider disabled:opacity-50"
                        >
                          <CheckCircle size={15} />
                          <span>Xác nhận đã hoàn trả người gửi</span>
                        </button>
                      ) : (
                        <div className="flex-1 bg-slate-200/80 text-slate-600 font-semibold text-xs py-2.5 px-4 rounded-lg flex items-center justify-center gap-2 border border-slate-300">
                          <Package size={15} />
                          <span>Chờ hàng về đúng bưu cục gốc để chốt hoàn trả</span>
                        </div>
                      ))}

                    {isManualRefundEligibleOrder(selectedOrder) && (
                      <button
                        onClick={() => openManualRefundDialog(selectedOrder)}
                        disabled={actionLoading}
                        className="flex-1 bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs py-2.5 px-4 rounded-lg flex items-center justify-center gap-2 shadow-sm transition-all cursor-pointer uppercase tracking-wider disabled:opacity-50"
                      >
                        <Banknote size={16} />
                        <span>Hoàn cước thủ công ({formatPrice(selectedOrder.refundableShippingAmount ?? 0)})</span>
                      </button>
                    )}
                  </div>
                )}

              {/* Express On-Demand Re-Dispatch Button for Staff/Admin */}
              {isAdminOrStaff &&
                selectedOrder.service?.serviceCode === 'EXPRESS' &&
                selectedOrder.status === 'READY_FOR_PICKUP' && (
                  <div className="p-4 border-t border-emerald-200 bg-emerald-50/80 flex flex-wrap gap-2 shrink-0">
                    <button
                      onClick={() => handleDispatchExpressOrder(selectedOrder)}
                      disabled={actionLoading}
                      className="flex-1 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs py-2.5 px-4 rounded-lg flex items-center justify-center gap-2 shadow-sm transition-all cursor-pointer uppercase tracking-wider disabled:opacity-50"
                    >
                      <Zap size={16} />
                      <span>Điều phối tài xế Hỏa tốc ngay</span>
                    </button>
                  </div>
                )}
            </>
          ) : null}
          </div>
        </div>
      )}

      {/* Waybill Print Label Modal (Barcode 1D Code 128 + 2D QR Code) */}
      {showPrintLabel && selectedOrder && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-lg w-full max-h-[90vh] overflow-y-auto p-6 border border-slate-200 space-y-4">
            <div className="flex justify-between items-center border-b border-slate-100 pb-3">
              <div>
                <h3 className="font-extrabold text-slate-800 text-sm flex items-center gap-2">
                  <Printer size={16} className="text-[#bc0100]" />
                  <span>NHÃN IN VẬN ĐƠN (WAYBILL LABEL)</span>
                </h3>
                <p className="text-[10px] text-slate-400">Dán lên bưu kiện để Shipper quét Barcode / QR Code</p>
              </div>
              <button
                onClick={() => setShowPrintLabel(false)}
                className="text-slate-400 hover:text-slate-600 text-xs font-bold cursor-pointer"
              >
                ✕ Đóng
              </button>
            </div>

            {/* Label Content Printable Box */}
            <div className="border-2 border-dashed border-slate-300 p-5 rounded-lg bg-slate-50 space-y-4 text-center">
              <div className="flex justify-between items-center border-b border-slate-200 pb-2 text-left">
                <div>
                  <span className="text-[9px] text-slate-400 font-extrabold uppercase tracking-wider block">SMART LOGISTICS PLATFORM</span>
                  <span className="font-mono font-bold text-slate-900 text-base">{selectedOrder.orderCode}</span>
                </div>
                <span className="bg-red-100 text-[#bc0100] text-[9px] font-extrabold px-2 py-0.5 rounded uppercase">
                  {selectedOrder.service?.serviceName || 'STANDARD'}
                </span>
              </div>

              {/* 1D Barcode Code 128 */}
              <div className="bg-white p-2 border border-slate-200 rounded flex flex-col items-center">
                <img
                  src={`https://bwipjs-api.metafloor.com/?bcid=code128&text=${selectedOrder.orderCode}&scale=2&height=12`}
                  alt="1D Barcode Code 128"
                  className="h-14 object-contain"
                  onError={(e) => {
                    (e.target as HTMLElement).style.display = 'none';
                  }}
                />
                <span className="font-mono text-[10px] font-bold text-slate-600 mt-1">{selectedOrder.orderCode}</span>
              </div>

              {/* 2D QR Code & Waybill Details */}
              {(() => {
                const packageCode =
                  selectedOrder.packages?.[0]?.packageCode ||
                  (selectedOrder as any).package?.packageCode ||
                  selectedOrder.orderCode.replace('ORD-', 'PKG-');

                const senderNameDisp = selectedOrder.senderName || selectedOrder.customer?.fullName || 'Người gửi';
                const senderPhoneDisp = selectedOrder.senderPhone || selectedOrder.customer?.phone || 'N/A';
                const codDisp = selectedOrder.payment?.finalCodAmount ?? selectedOrder.codAmount ?? (selectedOrder as any).estimatedCodAmount ?? 0;

                return (
                  <div className="bg-white p-3 border border-slate-200 rounded-lg space-y-2 text-left">
                    <div className="flex items-start gap-3 border-b border-slate-100 pb-2">
                      <div className="flex flex-col items-center shrink-0">
                        <img
                          src={`https://api.qrserver.com/v1/create-qr-code/?size=140x140&data=${packageCode}`}
                          alt="2D QR Code Package"
                          className="w-24 h-24 object-contain"
                        />
                        <span className="font-mono text-[9px] font-extrabold text-amber-800 mt-1">{packageCode}</span>
                      </div>

                      <div className="flex-1 text-[10px] space-y-1 text-slate-700 min-w-0">
                        <p className="truncate">
                          <strong className="text-slate-900">Mã kiện:</strong>{' '}
                          <span className="font-mono text-amber-800 font-bold">{packageCode}</span>
                        </p>

                        <div className="border-t border-slate-100 pt-1">
                          <p className="break-words leading-snug">
                            <strong className="text-slate-900">Từ (Người gửi):</strong>{' '}
                            <span className="font-semibold text-slate-900">{senderNameDisp}</span> ({senderPhoneDisp})
                          </p>
                          <p className="text-[9.5px] text-slate-500 leading-snug break-words mt-0.5">
                            📍 {selectedOrder.pickupAddressText || 'Địa chỉ lấy hàng'}
                          </p>
                        </div>

                        <div className="border-t border-slate-100 pt-1">
                          <p className="break-words leading-snug">
                            <strong className="text-slate-900">Đến (Người nhận):</strong>{' '}
                            <span className="font-semibold text-slate-900">{selectedOrder.receiverName || 'N/A'}</span> ({selectedOrder.receiverPhone || 'N/A'})
                          </p>
                          <p className="text-[9.5px] text-slate-500 leading-snug break-words mt-0.5">
                            📍 {selectedOrder.deliveryAddressText || 'Địa chỉ giao hàng'}
                          </p>
                        </div>
                      </div>
                    </div>

                    {/* Routing Facilities & Meta */}
                    {selectedOrder.service?.serviceCode === 'EXPRESS' ? (
                      <div className="text-[9.5px] bg-emerald-50 p-2 rounded border border-emerald-200">
                        <span className="text-emerald-700 font-bold block text-[8.5px] uppercase">
                          Giao thẳng Hỏa tốc 2h (Point-to-Point)
                        </span>
                        <span className="font-bold text-emerald-900 leading-snug break-words block mt-0.5">
                          {selectedOrder.activeExpressDriver
                            ? `Tài xế nhận: ${selectedOrder.activeExpressDriver.driverName}${
                                selectedOrder.activeExpressDriver.vehiclePlate
                                  ? ` • ${selectedOrder.activeExpressDriver.vehiclePlate}`
                                  : ''
                              }`
                            : 'Chờ điều phối tài xế Hỏa tốc (không qua bưu cục)'}
                        </span>
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 gap-2 text-[9.5px] bg-slate-50 p-2 rounded border border-slate-100">
                        <div>
                          <span className="text-slate-400 font-bold block text-[8.5px] uppercase">Kho xử lý gửi</span>
                          <span className="font-bold text-blue-700 leading-snug break-words block">
                            {selectedOrder.originFacility?.facilityName || selectedOrder.originFacility?.facilityCode || 'Bưu cục gửi'}
                          </span>
                        </div>

                        <div>
                          <span className="text-slate-400 font-bold block text-[8.5px] uppercase">Kho xử lý nhận</span>
                          <span className="font-bold text-emerald-700 leading-snug break-words block">
                            {selectedOrder.destinationFacility?.facilityName || selectedOrder.destinationFacility?.facilityCode || 'Bưu cục nhận'}
                          </span>
                        </div>
                      </div>
                    )}

                    <div className="flex items-center justify-between pt-1 text-xs">
                      <span className="text-slate-600 font-semibold text-[10px]">
                        Số lượng: <strong>{selectedOrder.packages?.length || 1} kiện</strong>
                      </span>
                      <span className="text-red-600 font-extrabold text-sm">
                        COD: {formatVND(Number(codDisp))}
                      </span>
                    </div>
                  </div>
                );
              })()}
            </div>

            {/* Actions */}
            <div className="flex gap-2 justify-end pt-2">
              <button
                onClick={() => window.print()}
                className="bg-[#bc0100] hover:bg-red-700 text-white px-4 py-2 rounded text-xs font-bold flex items-center gap-1.5 shadow transition-colors cursor-pointer"
              >
                <Printer size={14} />
                <span>In nhãn Vận đơn</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Create / Edit Order Modal */}
      <CreateOrderModal
        isOpen={showCreateModal}
        onClose={() => {
          setShowCreateModal(false);
          setEditingOrder(null);
        }}
        onSuccess={() => {
          const editedId = editingOrder?.id;
          setShowCreateModal(false);
          setEditingOrder(null);
          if (editedId) {
            fetchOrders(currentPage);
            if (selectedOrder?.id === editedId) {
              fetchOrderDetail(editedId);
            }
          } else {
            setCurrentPage(1);
            fetchOrders(1);
          }
        }}
        token={token}
        isAdminOrStaff={!!isAdminOrStaff}
        editingOrder={editingOrder}
      />

      {/* Bulk Order Upload Excel Modal */}
      <BulkOrderUploadModal
        isOpen={showBulkUploadModal}
        onClose={() => setShowBulkUploadModal(false)}
        onSuccess={() => {
          setCurrentPage(1);
          fetchOrders(1);
        }}
        token={token}
      />

      {/* AI Route Optimization Modal */}
      <RouteOptimizationModal
        isOpen={isOptimizationModalOpen}
        onClose={() => {
          setIsOptimizationModalOpen(false);
          fetchOrders(currentPage);
        }}
        onSuccess={() => {
          fetchOrders(currentPage);
        }}
        token={token}
        facilityId={isAdmin ? (facilityFilter || undefined) : (userAssignedFacilityId || facilityFilter || undefined)}
        assignedFacility={user?.staffProfile?.assignedFacility || null}
        facilities={facilities}
        isAdmin={isAdmin}
        initialRouteType={selectedAiRouteType}
      />

      {/* Custom Confirmation Popup Modal */}
      {returnOtpModal.isOpen && returnOtpModal.order && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs z-50 flex items-center justify-center p-4 animate-fade-in">
          <div className="bg-white rounded-2xl shadow-2xl max-w-md w-full p-6 border border-slate-100 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-extrabold text-slate-900 uppercase tracking-wide">
                  Xác thực OTP nhận hàng hoàn
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Đơn <strong className="text-slate-800">{returnOtpModal.order.orderCode}</strong> · Phí hoàn 70%:{' '}
                  <strong className="text-purple-700">{formatPrice(getStandardReturnFee(returnOtpModal.order))}</strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReturnOtpModal((prev) => ({ ...prev, isOpen: false }))}
                className="text-slate-400 hover:text-slate-600 p-1 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-900 leading-relaxed">
              Để chống xác nhận khống, vui lòng gửi mã OTP 6 số về email của người gửi và nhập mã người gửi cung cấp tại quầy.
            </div>

            <button
              type="button"
              disabled={returnOtpModal.sending || returnOtpModal.confirming}
              onClick={() => handleSendReturnOtp(returnOtpModal.order!)}
              className="w-full py-2 px-3 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
            >
              {returnOtpModal.sending
                ? 'Đang gửi OTP về email người gửi...'
                : returnOtpModal.sentInfo
                  ? 'Gửi lại mã OTP mới'
                  : '1. Gửi mã OTP về Email người gửi'}
            </button>

            {returnOtpModal.sentInfo && (
              <div className="text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
                {returnOtpModal.sentInfo}
              </div>
            )}

            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700 block">
                2. Nhập mã OTP 6 chữ số từ người gửi
              </label>
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={returnOtpModal.otpCode}
                onChange={(e) =>
                  setReturnOtpModal((prev) => ({
                    ...prev,
                    otpCode: e.target.value.replace(/\D/g, '').slice(0, 6),
                    error: null,
                  }))
                }
                placeholder="Nhập 6 số OTP..."
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-center font-mono text-lg font-extrabold tracking-[0.4em] focus:outline-none focus:ring-2 focus:ring-[#bc0100]"
              />
            </div>

            {returnOtpModal.error && (
              <div className="text-xs font-semibold text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                {returnOtpModal.error}
              </div>
            )}

            <div className="flex gap-2.5 pt-1">
              <button
                type="button"
                disabled={returnOtpModal.confirming}
                onClick={() => setReturnOtpModal((prev) => ({ ...prev, isOpen: false }))}
                className="flex-1 px-4 py-2.5 rounded-xl border border-slate-300 text-slate-700 hover:bg-slate-100 text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                Hủy bỏ
              </button>
              <button
                type="button"
                disabled={returnOtpModal.confirming || returnOtpModal.otpCode.trim().length < 6}
                onClick={handleConfirmReturnWithOtp}
                className="flex-1 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {returnOtpModal.confirming ? 'Đang xác nhận...' : 'Xác nhận hoàn trả'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Custom Confirmation Popup Modal */}
      {confirmDialog.isOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs z-50 flex items-center justify-center p-4 animate-fade-in">
          <div className="bg-white rounded-2xl shadow-2xl max-w-md w-full p-6 border border-slate-100 space-y-5 text-center">
            <div className="flex flex-col items-center">
              <div className={`p-3 rounded-full mb-3 ${confirmDialog.type === 'danger' ? 'bg-red-100 text-red-600' :
                  confirmDialog.type === 'warning' ? 'bg-amber-100 text-amber-600' :
                    confirmDialog.type === 'success' ? 'bg-emerald-100 text-emerald-600' :
                      'bg-blue-100 text-blue-600'
                }`}>
                {confirmDialog.type === 'danger' ? <AlertCircle size={28} /> :
                  confirmDialog.type === 'warning' ? <AlertCircle size={28} /> :
                    confirmDialog.type === 'success' ? <CheckCircle size={28} /> :
                      <Package size={28} />}
              </div>

              <h3 className="text-base font-extrabold text-slate-800 uppercase tracking-wide">
                {confirmDialog.title}
              </h3>
              <p className="text-xs text-slate-600 mt-2 leading-relaxed px-2">
                {confirmDialog.message}
              </p>
            </div>

            <div className="flex gap-3 pt-2">
              <button
                type="button"
                onClick={() => setConfirmDialog(prev => ({ ...prev, isOpen: false }))}
                className="flex-1 px-4 py-2.5 rounded-xl border border-slate-300 text-slate-700 hover:bg-slate-100 text-xs font-bold transition-colors cursor-pointer"
              >
                {confirmDialog.cancelText || 'Hủy bỏ'}
              </button>
              <button
                type="button"
                onClick={confirmDialog.onConfirm}
                className={`flex-1 px-4 py-2.5 rounded-xl text-white text-xs font-bold transition-colors shadow-sm cursor-pointer ${confirmDialog.type === 'danger' ? 'bg-red-600 hover:bg-red-700' :
                    confirmDialog.type === 'warning' ? 'bg-amber-600 hover:bg-amber-700' :
                      confirmDialog.type === 'success' ? 'bg-emerald-600 hover:bg-emerald-700' :
                        'bg-indigo-600 hover:bg-indigo-700'
                  }`}
              >
                {confirmDialog.confirmText || 'Xác nhận'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Custom Popup Alert Notification Modal */}
      {popupAlert.isOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs z-50 flex items-center justify-center p-4 animate-fade-in">
          <div className="bg-white rounded-2xl shadow-2xl max-w-sm w-full p-6 border border-slate-100 space-y-4 text-center">
            <div className="flex flex-col items-center">
              <div className={`p-3 rounded-full mb-2 ${popupAlert.type === 'error' ? 'bg-red-100 text-red-600' :
                  popupAlert.type === 'success' ? 'bg-emerald-100 text-emerald-600' :
                    'bg-blue-100 text-blue-600'
                }`}>
                {popupAlert.type === 'error' ? <AlertCircle size={28} /> :
                  popupAlert.type === 'success' ? <CheckCircle size={28} /> :
                    <Package size={28} />}
              </div>
              <h3 className="text-sm font-extrabold text-slate-800 uppercase tracking-wide">
                {popupAlert.title}
              </h3>
              <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                {popupAlert.message}
              </p>
            </div>

            <button
              type="button"
              onClick={() => setPopupAlert(prev => ({ ...prev, isOpen: false }))}
              className="w-full px-4 py-2.5 bg-slate-800 hover:bg-slate-900 text-white text-xs font-bold rounded-xl transition-colors cursor-pointer shadow-sm"
            >
              Đã hiểu
            </button>
          </div>
        </div>
      )}

      {/* ZaloPay Payment Modal */}
      {isZaloPayModalOpen && payingOrder && (
        <ZaloPayPaymentModal
          isOpen={isZaloPayModalOpen}
          onClose={() => setIsZaloPayModalOpen(false)}
          orderCode={payingOrder.orderCode}
          orderId={payingOrder.id}
          amount={getShippingPayAmount(payingOrder)}
          createData={zaloPayCreateData}
          onPaymentSuccess={handleZaloPaySuccess}
          onRetryPayment={() => handleOpenZaloPay(payingOrder)}
        />
      )}

      {/* Reschedule Pickup Modal (Hẹn lấy lại cho đơn PICK_FAILED) */}
      {reschedulePickupModal.isOpen && reschedulePickupModal.order && (() => {
        const vnNow = new Date(Date.now() + 7 * 60 * 60 * 1000);
        const vnHourDec = vnNow.getUTCHours() + vnNow.getUTCMinutes() / 60;
        const canPickToday = vnHourDec < 17;
        const canPickMorning = reschedulePickupModal.dateOption === 'TOMORROW' || vnHourDec < 10.5;
        return (
          <div
            onClick={() => setReschedulePickupModal((prev) => ({ ...prev, isOpen: false, order: null }))}
            className="fixed inset-0 bg-black/60 z-[70] flex items-center justify-center p-4"
          >
            <form
              onSubmit={handleReschedulePickupSubmit}
              onClick={(e) => e.stopPropagation()}
              className="bg-white rounded-2xl shadow-2xl max-w-md w-full p-6 border border-slate-200 space-y-4"
            >
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <div className="flex items-center gap-2">
                  <div className="p-2 rounded-lg bg-orange-100 text-orange-700">
                    <Clock size={18} />
                  </div>
                  <div>
                    <h3 className="text-sm font-extrabold text-slate-800 uppercase">
                      Hẹn lịch lấy hàng lại
                    </h3>
                    <p className="text-[11px] font-mono text-slate-500">
                      Đơn {reschedulePickupModal.order.orderCode}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setReschedulePickupModal((prev) => ({ ...prev, isOpen: false, order: null }))}
                  className="text-xs font-bold text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  Đóng
                </button>
              </div>

              <div className="space-y-3 text-xs">
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setReschedulePickupModal((prev) => ({ ...prev, mode: 'NEAREST' }))}
                    className={`p-2.5 rounded-lg border text-left transition-all cursor-pointer ${
                      reschedulePickupModal.mode === 'NEAREST'
                        ? 'border-emerald-600 bg-emerald-50 text-emerald-950 font-bold'
                        : 'border-slate-200 bg-white text-slate-700'
                    }`}
                  >
                    <span className="block">Lấy lại ngay</span>
                    <span className="text-[10px] font-normal text-slate-500">Gom vào ca gần nhất</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setReschedulePickupModal((prev) => ({ ...prev, mode: 'CUSTOM' }))}
                    className={`p-2.5 rounded-lg border text-left transition-all cursor-pointer ${
                      reschedulePickupModal.mode === 'CUSTOM'
                        ? 'border-orange-600 bg-orange-50 text-orange-950 font-bold'
                        : 'border-slate-200 bg-white text-slate-700'
                    }`}
                  >
                    <span className="block">Hẹn ngày / ca khác</span>
                    <span className="text-[10px] font-normal text-slate-500">Tới ca hẹn mới gom</span>
                  </button>
                </div>

                {reschedulePickupModal.mode === 'CUSTOM' && (
                  <div className="grid grid-cols-2 gap-2 bg-orange-50/70 border border-orange-200 rounded-lg p-3">
                    <div>
                      <label className="block font-bold text-slate-700 mb-1 text-[11px]">Ngày lấy lại</label>
                      <select
                        value={reschedulePickupModal.dateOption}
                        onChange={(e) => {
                          const nextDate = e.target.value as 'TODAY' | 'TOMORROW';
                          setReschedulePickupModal((prev) => ({
                            ...prev,
                            dateOption: nextDate,
                            shiftOption: nextDate === 'TODAY' && vnHourDec >= 10.5 ? 'AFTERNOON' : prev.shiftOption,
                          }));
                        }}
                        className="w-full border border-orange-300 rounded-lg px-2.5 py-2 bg-white font-semibold"
                      >
                        {canPickToday && <option value="TODAY">Hôm nay</option>}
                        <option value="TOMORROW">Ngày mai</option>
                      </select>
                    </div>
                    <div>
                      <label className="block font-bold text-slate-700 mb-1 text-[11px]">Ca lấy lại</label>
                      <select
                        value={reschedulePickupModal.shiftOption}
                        onChange={(e) =>
                          setReschedulePickupModal((prev) => ({
                            ...prev,
                            shiftOption: e.target.value as 'MORNING' | 'AFTERNOON',
                          }))
                        }
                        className="w-full border border-orange-300 rounded-lg px-2.5 py-2 bg-white font-semibold"
                      >
                        {canPickMorning && <option value="MORNING">Ca Sáng (10:30 - 12:00)</option>}
                        <option value="AFTERNOON">Ca Chiều (16:00 - 18:00)</option>
                      </select>
                    </div>
                  </div>
                )}

                <div>
                  <label className="block font-bold text-slate-700 mb-1">Ghi chú hẹn lấy lại</label>
                  <textarea
                    rows={2}
                    maxLength={300}
                    required
                    value={reschedulePickupModal.reason}
                    onChange={(e) => setReschedulePickupModal((prev) => ({ ...prev, reason: e.target.value }))}
                    className="w-full border border-slate-300 rounded-lg px-3 py-2"
                  />
                </div>
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setReschedulePickupModal((prev) => ({ ...prev, isOpen: false, order: null }))}
                  className="flex-1 px-4 py-2.5 rounded-xl border border-slate-300 text-slate-700 hover:bg-slate-100 text-xs font-bold cursor-pointer"
                >
                  Hủy bỏ
                </button>
                <button
                  type="submit"
                  disabled={actionLoading}
                  className="flex-1 px-4 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                >
                  {actionLoading ? 'Đang lưu...' : 'Xác nhận hẹn lấy lại'}
                </button>
              </div>
            </form>
          </div>
        );
      })()}

      {/* Manual Refund Modal (Staff hoàn tiền cước thủ công) */}
      {manualRefundModal.isOpen && manualRefundModal.order && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs z-50 flex items-center justify-center p-4 animate-fade-in">
          <form
            onSubmit={handleSubmitManualRefund}
            className="bg-white rounded-2xl shadow-2xl max-w-md w-full p-6 border border-slate-200 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <div className="p-2 rounded-lg bg-emerald-100 text-emerald-700">
                  <Banknote size={18} />
                </div>
                <div>
                  <h3 className="text-sm font-extrabold text-slate-800 uppercase">
                    Xác nhận hoàn tiền cước thủ công
                  </h3>
                  <p className="text-[11px] font-mono text-slate-500">
                    Đơn {manualRefundModal.order.orderCode}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setManualRefundModal((prev) => ({ ...prev, isOpen: false, order: null }))}
                className="text-xs font-bold text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                Đóng
              </button>
            </div>

            <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3 text-xs text-emerald-900 space-y-1">
              <div className="flex justify-between font-bold">
                <span>Tiền cước thực thu tối đa có thể hoàn:</span>
                <span>{formatPrice(manualRefundModal.order.refundableShippingAmount ?? 0)}</span>
              </div>
              <p className="text-[11px] text-emerald-800">
                Chỉ hoàn phần cước trả trước đã thu (không bao gồm COD). Sau khi xác nhận, đơn hàng sẽ khóa không cho đi giao lại.
              </p>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-bold text-slate-700 mb-1">Hình thức hoàn tiền</label>
                <select
                  value={manualRefundModal.refundChannel}
                  onChange={(e) =>
                    setManualRefundModal((prev) => ({
                      ...prev,
                      refundChannel: e.target.value as 'CASH' | 'BANK_TRANSFER' | 'OTHER',
                    }))
                  }
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 bg-white font-semibold"
                >
                  <option value="CASH">Tiền mặt tại quầy / bưu cục</option>
                  <option value="BANK_TRANSFER">Chuyển khoản ngân hàng / ví</option>
                  <option value="OTHER">Hình thức thủ công khác</option>
                </select>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Số tiền đã hoàn (VNĐ)</label>
                <input
                  type="number"
                  min={1}
                  max={manualRefundModal.order.refundableShippingAmount ?? 0}
                  value={manualRefundModal.amount}
                  onChange={(e) => setManualRefundModal((prev) => ({ ...prev, amount: e.target.value }))}
                  required
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 font-mono font-bold"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Mã tham chiếu / Số phiếu chi (nếu có)</label>
                <input
                  type="text"
                  maxLength={100}
                  placeholder="VD: PC-20261204-01 hoặc mã GD ngân hàng"
                  value={manualRefundModal.referenceCode}
                  onChange={(e) => setManualRefundModal((prev) => ({ ...prev, referenceCode: e.target.value }))}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Lý do & Ghi chú hoàn tiền</label>
                <textarea
                  rows={2}
                  maxLength={500}
                  required
                  value={manualRefundModal.reason}
                  onChange={(e) => setManualRefundModal((prev) => ({ ...prev, reason: e.target.value }))}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2"
                />
              </div>
            </div>

            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={() => setManualRefundModal((prev) => ({ ...prev, isOpen: false, order: null }))}
                className="flex-1 px-4 py-2.5 rounded-xl border border-slate-300 text-slate-700 hover:bg-slate-100 text-xs font-bold cursor-pointer"
              >
                Hủy bỏ
              </button>
              <button
                type="submit"
                disabled={actionLoading}
                className="flex-1 px-4 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {actionLoading ? 'Đang xử lý...' : 'Xác nhận đã hoàn tiền'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
