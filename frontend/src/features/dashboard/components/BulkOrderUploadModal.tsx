import React, { useState, useRef, useEffect } from 'react';
import {
  X,
  Upload,
  FileSpreadsheet,
  Download,
  Trash2,
  Pencil,
  CheckCircle2,
  AlertCircle,
  Loader2,
  ArrowRight,
  AlertTriangle,
  ChevronDown,
  MapPin,
  Plus,
  Check,
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { CONFIG } from '../../../config';
import { formatCurrency } from '../../../lib/utils';
import { useAuth } from '../../../context/AuthContext';
import { AddressModal } from './customer/AddressModal';
import { BulkOrderRowEditModal } from './BulkOrderRowEditModal';
import {
  parseBulkOrderSheetRows,
  resolveReceiverAdminFromDb,
  type BulkStorageType,
  type ParsedOrderRow,
} from './bulkOrderParser';
import {
  downloadBulkOrderExcelTemplate,
  fetchAllProvincesAndWards,
  type DbProvinceItem,
  type DbWardItem,
} from './bulkOrderExcelTemplate';

interface BulkOrderUploadModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  token: string | null;
}

interface SavedSenderAddress {
  addressId: string;
  contactName: string;
  contactPhone: string;
  isDefault: boolean;
  addressText: string;
  wardCode?: string;
  latitude?: number;
  longitude?: number;
}

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Number((R * c).toFixed(2));
}

const STORAGE_TYPE_LABELS_VI: Record<BulkStorageType, string> = {
  NORMAL: 'Thường (TH)',
  FRAGILE: 'Dễ vỡ (DV)',
  FROZEN: 'Đông lạnh (DL)',
};

const SERVICE_CODE_LABELS_VI: Record<ParsedOrderRow['serviceCode'], string> = {
  STANDARD: 'Giao hàng Tiêu chuẩn',
  SAVING: 'Giao hàng Tiết kiệm',
  EXPRESS: 'Giao hàng Hỏa tốc 2h',
  COLD_CHAIN: 'Vận chuyển Đông lạnh',
};

const STORAGE_TYPE_BADGE_CLS: Record<BulkStorageType, string> = {
  NORMAL: 'bg-slate-100 text-slate-800 border-slate-300',
  FRAGILE: 'bg-orange-100 text-orange-800 border-orange-300',
  FROZEN: 'bg-sky-100 text-sky-800 border-sky-300',
};

export const BulkOrderUploadModal: React.FC<BulkOrderUploadModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  token,
}) => {
  const { user } = useAuth();
  const isAdminOrStaff = user?.role === 'ADMIN' || user?.role === 'STAFF';
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragActive, setDragActive] = useState(false);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [progress, setProgress] = useState({ current: 0, total: 0 });
  const [customers, setCustomers] = useState<Array<{ id: string; fullName: string; phone: string }>>([]);
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('');
  const [savedSenderAddresses, setSavedSenderAddresses] = useState<SavedSenderAddress[]>([]);
  const [defaultSenderAddress, setDefaultSenderAddress] = useState<SavedSenderAddress | null>(null);
  const [loadingSenderAddress, setLoadingSenderAddress] = useState(false);
  const [isAddAddressOpen, setIsAddAddressOpen] = useState(false);
  const [addingAddressLoading, setAddingAddressLoading] = useState(false);
  const [pendingRowIdxForAddress, setPendingRowIdxForAddress] = useState<number | null>(null);
  const [openAddressRowIdx, setOpenAddressRowIdx] = useState<number | null>(null);
  const [dropdownCoords, setDropdownCoords] = useState<{
    left: number;
    top?: number;
    bottom?: number;
  } | null>(null);
  const [rowEstimatedFees, setRowEstimatedFees] = useState<
    Record<number, { loading: boolean; totalFee: number | null }>
  >({});
  const geocodeCacheRef = useRef<Record<string, { latitude: number; longitude: number }>>({});
  const [newAddressForm, setNewAddressForm] = useState({
    id: '',
    addressLine1: '',
    addressLine2: '',
    ward: '',
    province: '',
    country: 'Vietnam',
    latitude: 10.7769,
    longitude: 106.7009,
    addressType: 'WAREHOUSE' as 'HOME' | 'OFFICE' | 'WAREHOUSE' | 'RETURN',
    isDefault: false,
    provinceCode: '',
    wardCode: '',
    contactName: '',
    contactPhone: '',
  });
  const [dbProvinces, setDbProvinces] = useState<DbProvinceItem[]>([]);
  const [dbWardsByProvince, setDbWardsByProvince] = useState<Record<string, DbWardItem[]>>({});
  const [loadingAdminData, setLoadingAdminData] = useState(false);

  const [parsedRows, setParsedRows] = useState<ParsedOrderRow[]>([]);
  const [editingRowIdx, setEditingRowIdx] = useState<number | null>(null);
  const [pendingDeleteRowIdx, setPendingDeleteRowIdx] = useState<number | null>(null);
  const [createdOrderCodes, setCreatedOrderCodes] = useState<string[]>([]);
  const [showSuccessModal, setShowSuccessModal] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setParsedRows([]);
      setCreatedOrderCodes([]);
      setShowSuccessModal(false);
      setErrorMessage(null);
      setRowEstimatedFees({});
      setOpenAddressRowIdx(null);
      setEditingRowIdx(null);
      setPendingDeleteRowIdx(null);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !token) return;
    if (dbProvinces.length > 0) return;
    setLoadingAdminData(true);
    fetchAllProvincesAndWards(token)
      .then(({ provinces, wardsByProvince }) => {
        setDbProvinces(provinces);
        setDbWardsByProvince(wardsByProvince);
      })
      .catch((err) => console.error('Lỗi tải danh mục hành chính:', err))
      .finally(() => setLoadingAdminData(false));
  }, [isOpen, token, dbProvinces.length]);

  useEffect(() => {
    if (!isOpen || !isAdminOrStaff || !token) return;
    fetch(`${CONFIG.API_BASE_URL}/customers?limit=100`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((res) => res.json())
      .then((data) => {
        if (data.success && Array.isArray(data.data)) {
          setCustomers(data.data);
          if (data.data.length > 0 && !selectedCustomerId) {
            setSelectedCustomerId(data.data[0].id);
          }
        }
      })
      .catch((err) => console.error('Lỗi tải danh sách khách hàng:', err));
  }, [isOpen, isAdminOrStaff, token]);

  const loadCustomerAddresses = async (preferredAddressId?: string) => {
    if (!token) return;
    if (isAdminOrStaff && !selectedCustomerId) {
      setSavedSenderAddresses([]);
      setDefaultSenderAddress(null);
      return;
    }

    const endpoint = isAdminOrStaff
      ? `${CONFIG.API_BASE_URL}/customers/${selectedCustomerId}/addresses`
      : `${CONFIG.API_BASE_URL}/customers/me/addresses`;

    setLoadingSenderAddress(true);
    try {
      const res = await fetch(endpoint, { headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json();
      const rawList = data.success && Array.isArray(data.data) ? data.data : [];
      const mapped: SavedSenderAddress[] = rawList.map((item: any) => {
        const addr = item.address || item;
        const wardName = addr.wardRelation?.fullName || addr.wardRelation?.name || '';
        const provName = addr.wardRelation?.province?.fullName || addr.wardRelation?.province?.name || '';
        const addressText = [addr.addressLine1, wardName, provName].filter(Boolean).join(', ');
        return {
          addressId: item.addressId || addr.id,
          contactName: item.contactName || user?.customerProfile?.fullName || user?.username || 'Khách hàng',
          contactPhone: item.contactPhone || user?.customerProfile?.phone || user?.phone || '0900000000',
          isDefault: Boolean(item.isDefault),
          addressText,
          wardCode: addr.wardCode || addr.wardRelation?.code || undefined,
          latitude: typeof addr.latitude === 'number' ? addr.latitude : undefined,
          longitude: typeof addr.longitude === 'number' ? addr.longitude : undefined,
        };
      });

      const defaultPicked = mapped.find((a) => a.isDefault) || mapped[0] || null;
      setSavedSenderAddresses(mapped);
      setDefaultSenderAddress(defaultPicked);

      const validIds = new Set(mapped.map((a) => a.addressId));
      setParsedRows((prev) =>
        prev.map((row, idx) => {
          if (preferredAddressId && pendingRowIdxForAddress === idx && validIds.has(preferredAddressId)) {
            return { ...row, pickupAddressId: preferredAddressId };
          }
          if (row.pickupAddressId && validIds.has(row.pickupAddressId)) {
            return row;
          }
          return { ...row, pickupAddressId: defaultPicked?.addressId || '' };
        })
      );
    } catch (err) {
      console.error('Lỗi tải địa chỉ khách hàng:', err);
      setSavedSenderAddresses([]);
      setDefaultSenderAddress(null);
    } finally {
      setLoadingSenderAddress(false);
    }
  };

  useEffect(() => {
    if (!isOpen) {
      setParsedRows([]);
      setCreatedOrderCodes([]);
      setShowSuccessModal(false);
      setErrorMessage(null);
      setRowEstimatedFees({});
      setOpenAddressRowIdx(null);
      setEditingRowIdx(null);
      setPendingDeleteRowIdx(null);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !token) return;
    loadCustomerAddresses();
  }, [isOpen, token, isAdminOrStaff, selectedCustomerId, user]);

  const estimateRowFee = async (row: ParsedOrderRow, senderOverride?: SavedSenderAddress | null) => {
    if (!token || row.rowError) return;
    const sender =
      senderOverride ||
      savedSenderAddresses.find((a) => a.addressId === row.pickupAddressId) ||
      defaultSenderAddress;
    if (!sender) return;

    setRowEstimatedFees((prev) => ({
      ...prev,
      [row.excelRowNumber]: { loading: true, totalFee: prev[row.excelRowNumber]?.totalFee ?? null },
    }));

    try {
      const fullDelivery = [row.deliveryAddressText, row.receiverWard, row.receiverProvince]
        .filter(Boolean)
        .join(', ');
      let delCoords = geocodeCacheRef.current[fullDelivery];
      if (!delCoords) {
        const geoRes = await fetch(
          `${CONFIG.API_BASE_URL}/locations/geocode?address=${encodeURIComponent(fullDelivery)}`,
          { headers: { Authorization: `Bearer ${token}` } }
        );
        const geoData = await geoRes.json();
        if (geoData.success && geoData.data?.latitude && geoData.data?.longitude) {
          delCoords = {
            latitude: Number(geoData.data.latitude),
            longitude: Number(geoData.data.longitude),
          };
          geocodeCacheRef.current[fullDelivery] = delCoords;
        }
      }

      const pLat = sender.latitude ?? 10.7769;
      const pLng = sender.longitude ?? 106.7009;
      const dLat = delCoords?.latitude ?? pLat;
      const dLng = delCoords?.longitude ?? pLng;
      const distanceKm = delCoords ? Math.max(0.5, haversineKm(pLat, pLng, dLat, dLng)) : 5;
      const dimWeight = (row.length * row.width * row.height) / 5000;
      const totalWeightKg = Math.max(row.weight, Number.isFinite(dimWeight) ? dimWeight : 0);

      const priceRes = await fetch(`${CONFIG.API_BASE_URL}/orders/calculate-pricing`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          serviceCode: row.serviceCode,
          distanceKm,
          totalWeightKg,
          isFragile: row.isFragile,
          codAmount: row.codAmount,
          pickupWardCode: sender.wardCode,
          deliveryWardCode: row.receiverWardCode,
          pickupCoordinates: { lat: pLat, lng: pLng },
          deliveryCoordinates: { lat: dLat, lng: dLng },
        }),
      });
      const priceData = await priceRes.json();
      if (priceRes.ok && priceData.success && priceData.data) {
        const fee =
          Number(priceData.data.shippingFee || 0) + Number(priceData.data.insuranceFee || 0);
        setRowEstimatedFees((prev) => ({
          ...prev,
          [row.excelRowNumber]: { loading: false, totalFee: fee },
        }));
        return;
      }
    } catch (err) {
      console.warn('Lỗi ước tính cước dòng Excel:', err);
    }

    setRowEstimatedFees((prev) => ({
      ...prev,
      [row.excelRowNumber]: { loading: false, totalFee: null },
    }));
  };

  // Tự động tính cước tạm tính cho các dòng hợp lệ khi nạp file, sửa dòng hoặc đổi khách hàng
  const feeCalcKey = parsedRows
    .map(
      (r) =>
        `${r.excelRowNumber}:${r.pickupAddressId || ''}:${r.receiverWardCode || ''}:${r.deliveryAddressText}:${r.serviceCode}:${r.weight}:${r.length}x${r.width}x${r.height}:${r.isFragile ? 1 : 0}:${r.codAmount}:${r.rowError ? 1 : 0}`
    )
    .join('|');
  useEffect(() => {
    if (!isOpen || !token || parsedRows.length === 0 || !defaultSenderAddress) return;
    let cancelled = false;
    (async () => {
      for (const row of parsedRows) {
        if (cancelled) break;
        await estimateRowFee(row);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isOpen, token, feeCalcKey, defaultSenderAddress?.addressId]);

  const handleOpenAddAddressModal = (rowIdx: number | null) => {
    setPendingRowIdxForAddress(rowIdx);
    setNewAddressForm({
      id: '',
      addressLine1: '',
      addressLine2: '',
      ward: '',
      province: '',
      country: 'Vietnam',
      latitude: 10.7769,
      longitude: 106.7009,
      addressType: 'WAREHOUSE',
      isDefault: savedSenderAddresses.length === 0,
      provinceCode: '',
      wardCode: '',
      contactName: defaultSenderAddress?.contactName || user?.customerProfile?.fullName || '',
      contactPhone: defaultSenderAddress?.contactPhone || user?.customerProfile?.phone || '',
    });
    setIsAddAddressOpen(true);
  };

  const handleCreateNewAddressSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    if (isAdminOrStaff && !selectedCustomerId) {
      setErrorMessage('Vui lòng chọn Khách hàng trước khi thêm địa chỉ mới.');
      return;
    }

    const endpoint = isAdminOrStaff
      ? `${CONFIG.API_BASE_URL}/customers/${selectedCustomerId}/addresses`
      : `${CONFIG.API_BASE_URL}/customers/me/addresses`;

    setAddingAddressLoading(true);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          addressLine1: newAddressForm.addressLine1,
          addressLine2: newAddressForm.addressLine2 || undefined,
          ward: newAddressForm.ward,
          province: newAddressForm.province,
          country: newAddressForm.country || 'Vietnam',
          wardCode: newAddressForm.wardCode || undefined,
          latitude: newAddressForm.latitude,
          longitude: newAddressForm.longitude,
          addressType: newAddressForm.addressType,
          isDefault: newAddressForm.isDefault,
          contactName: newAddressForm.contactName || undefined,
          contactPhone: newAddressForm.contactPhone || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setErrorMessage(data.message || 'Không thể thêm địa chỉ mới.');
        return;
      }
      const createdAddrId = data.data?.addressId || data.data?.address?.id || data.data?.id;
      setIsAddAddressOpen(false);
      await loadCustomerAddresses(createdAddrId);
      setPendingRowIdxForAddress(null);
    } catch (err) {
      console.error('Lỗi thêm địa chỉ mới:', err);
      setErrorMessage('Lỗi kết nối khi thêm địa chỉ mới.');
    } finally {
      setAddingAddressLoading(false);
    }
  };

  if (!isOpen) return null;

  const handleDownloadTemplate = async () => {
    let provinces = dbProvinces;
    let wardsByProvince = dbWardsByProvince;
    if (provinces.length === 0 && token) {
      setLoadingAdminData(true);
      try {
        const fetched = await fetchAllProvincesAndWards(token);
        provinces = fetched.provinces;
        wardsByProvince = fetched.wardsByProvince;
        setDbProvinces(provinces);
        setDbWardsByProvince(wardsByProvince);
      } finally {
        setLoadingAdminData(false);
      }
    }
    await downloadBulkOrderExcelTemplate({ provinces, wardsByProvince });
  };

  const handleDrag = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'dragenter' || e.type === 'dragover') {
      setDragActive(true);
    } else if (e.type === 'dragleave') {
      setDragActive(false);
    }
  };

  const processFile = (file: File) => {
    setLoading(true);
    setErrorMessage(null);

    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const data = new Uint8Array(e.target?.result as ArrayBuffer);
        const workbook = XLSX.read(data, { type: 'array' });
        const firstSheetName = workbook.SheetNames[0];
        const worksheet = workbook.Sheets[firstSheetName];

        const jsonRows: any[][] = XLSX.utils.sheet_to_json(worksheet, { header: 1 });
        if (!jsonRows || jsonRows.length <= 1) {
          setErrorMessage('File Excel không có dữ liệu hoặc sai định dạng mẫu.');
          setLoading(false);
          return;
        }

        const { rows } = parseBulkOrderSheetRows(jsonRows);

        const validatedRows = rows.map((row) => {
          if (row.rowError || dbProvinces.length === 0) return row;
          const resolvedAdmin = resolveReceiverAdminFromDb({
            provinceInput: row.receiverProvince,
            wardInput: row.receiverWard,
            provinces: dbProvinces,
            wardsByProvince: dbWardsByProvince,
          });
          if (resolvedAdmin.error) {
            return { ...row, rowError: resolvedAdmin.error };
          }
          return {
            ...row,
            pickupAddressId: defaultSenderAddress?.addressId || savedSenderAddresses[0]?.addressId || '',
            receiverProvince: resolvedAdmin.matchedProvinceName || row.receiverProvince,
            receiverWard: resolvedAdmin.matchedWardName || row.receiverWard,
            receiverWardCode: resolvedAdmin.matchedWardCode,
          };
        });

        if (validatedRows.length === 0) {
          setErrorMessage('Không tìm thấy dòng đơn hàng hợp lệ nào trong file Excel.');
        } else {
          setParsedRows(validatedRows);
        }
      } catch {
        setErrorMessage('Lỗi đọc file Excel: Vui lòng dùng đúng định dạng file mẫu .xlsx / .csv');
      } finally {
        setLoading(false);
      }
    };

    reader.readAsArrayBuffer(file);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      processFile(e.dataTransfer.files[0]);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      processFile(e.target.files[0]);
    }
  };

  const handleConfirmDeleteRow = () => {
    if (pendingDeleteRowIdx === null) return;
    const targetRow = parsedRows[pendingDeleteRowIdx];
    setParsedRows((prev) => prev.filter((_, i) => i !== pendingDeleteRowIdx));
    if (targetRow) {
      setRowEstimatedFees((prev) => {
        const next = { ...prev };
        delete next[targetRow.excelRowNumber];
        return next;
      });
    }
    setPendingDeleteRowIdx(null);
  };

  const handleSaveEditedRow = (updatedRow: ParsedOrderRow) => {
    if (editingRowIdx === null) return;
    setParsedRows((prev) => prev.map((r, i) => (i === editingRowIdx ? updatedRow : r)));
    setEditingRowIdx(null);
    setErrorMessage(null);
  };

  const invalidRows = parsedRows.filter((r) => Boolean(r.rowError));
  const inferredRowsCount = parsedRows.filter((r) => !r.rowError && r.storageTypeInferred).length;

  const handleBulkSubmit = async () => {
    if (parsedRows.length === 0 || !token) return;
    if (isAdminOrStaff && !selectedCustomerId) {
      setErrorMessage('Vui lòng chọn Khách hàng chủ đơn trước khi tạo đơn hàng loạt.');
      return;
    }
    if (!defaultSenderAddress) {
      setErrorMessage('Khách hàng chưa có địa chỉ lấy hàng mặc định trong Sổ địa chỉ. Vui lòng thêm địa chỉ trước khi nhập Excel.');
      return;
    }
    if (invalidRows.length > 0) {
      setErrorMessage(
        `Có ${invalidRows.length} dòng bị lỗi dữ liệu (ví dụ Loại bảo quản hoặc Phường/Xã không hợp lệ). Vui lòng xóa dòng lỗi hoặc sửa file Excel và tải lại.`
      );
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);
    setProgress({ current: 0, total: parsedRows.length });
    const codes: string[] = [];
    const failedMessages: string[] = [];
    const succeededRowNumbers = new Set<number>();

    for (let i = 0; i < parsedRows.length; i++) {
      const row = parsedRows[i];
      setProgress({ current: i + 1, total: parsedRows.length });

      const chosenSender =
        savedSenderAddresses.find((a) => a.addressId === row.pickupAddressId) || defaultSenderAddress;
      if (!chosenSender) {
        failedMessages.push(`Dòng ${row.excelRowNumber}: Chưa chọn địa chỉ lấy hàng hợp lệ.`);
        continue;
      }

      const payload = {
        customerId: isAdminOrStaff ? selectedCustomerId : undefined,
        serviceCode: row.serviceCode,
        feePayer: row.feePayer,
        paymentMethod: row.paymentMethod,
        pickupType: row.pickupType,
        scheduledPickupAt: row.pickupType === 'DROP_OFF' ? null : row.scheduledPickupAt,
        codAmount: row.codAmount,
        pickupAddressId: chosenSender.addressId,
        senderContact: {
          fullName: chosenSender.contactName,
          phone: chosenSender.contactPhone,
        },
        receiverContact: {
          fullName: row.receiverName,
          phone: row.receiverPhone,
        },
        deliveryAddress: {
          addressLine1: row.deliveryAddressText,
          province: row.receiverProvince || 'Thành phố Hồ Chí Minh',
          ward: row.receiverWard,
          wardCode: row.receiverWardCode,
          country: 'Vietnam',
        },
        packages: [
          {
            weight: row.weight,
            length: row.length,
            width: row.width,
            height: row.height,
            isFragile: row.isFragile,
            storageType: row.storageType,
            keepUpright: row.keepUpright,
            description: row.description,
            declaredValue: row.declaredValue,
            temperatureRequirement: row.temperatureRequirement,
          },
        ],
      };

      try {
        const res = await fetch(`${CONFIG.API_BASE_URL}/orders`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(payload),
        });

        const data = await res.json();
        if (res.ok && data.success && data.data) {
          const code = data.data.orderCode || data.data.trackingCode || data.data.id;
          codes.push(code);
          succeededRowNumbers.add(row.excelRowNumber);
        } else {
          failedMessages.push(`Dòng ${row.excelRowNumber}: ${data.message || 'Lỗi tạo đơn'}`);
        }
      } catch (err) {
        console.error('Lỗi khi tạo đơn hàng loạt:', err);
        failedMessages.push(`Dòng ${row.excelRowNumber}: Lỗi kết nối máy chủ`);
      }
    }

    setSubmitting(false);

    if (succeededRowNumbers.size > 0) {
      setParsedRows((prev) => prev.filter((r) => !succeededRowNumbers.has(r.excelRowNumber)));
      setRowEstimatedFees((prev) => {
        const next = { ...prev };
        succeededRowNumbers.forEach((rn) => {
          delete next[rn];
        });
        return next;
      });
    }

    if (failedMessages.length > 0 && codes.length === 0) {
      setErrorMessage(failedMessages.slice(0, 3).join(' | '));
      return;
    }
    if (failedMessages.length > 0) {
      onSuccess();
      setErrorMessage(
        `Đã tạo thành công ${codes.length} đơn (đã dọn khỏi danh sách), còn ${failedMessages.length} đơn lỗi: ${failedMessages.slice(0, 2).join(' | ')}`
      );
      return;
    }
    setCreatedOrderCodes(codes);
    setShowSuccessModal(true);
  };

  const totalWeight = parsedRows.reduce((acc, r) => acc + r.weight, 0);
  const totalCOD = parsedRows.reduce((acc, r) => acc + r.codAmount, 0);
  const totalEstimatedShippingFee = parsedRows.reduce(
    (acc, r) => acc + (rowEstimatedFees[r.excelRowNumber]?.totalFee ?? 0),
    0
  );
  const isEstimatingAnyFee = parsedRows.some((r) => rowEstimatedFees[r.excelRowNumber]?.loading);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 overflow-y-auto animate-fade-in">
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-2xl border border-gray-100 dark:border-gray-800 w-full max-w-[96vw] xl:max-w-[1440px] overflow-hidden flex flex-col max-h-[92vh]">
        {/* Modal Header */}
        <div className="shrink-0 flex items-center justify-between px-6 py-4 border-b border-gray-100 dark:border-gray-800 bg-gray-50/50 dark:bg-gray-800/50">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 bg-red-100 dark:bg-red-950/50 text-red-600 dark:text-red-400 rounded-xl">
              <FileSpreadsheet className="w-6 h-6" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-gray-900 dark:text-white">
                Tải Lên Đơn Hàng Loạt Bằng Excel
              </h2>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                Nhập nhiều đơn hàng cùng lúc từ file Excel, hỗ trợ chọn loại hàng Thường, Dễ vỡ hoặc Đông lạnh.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-xl transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Pinned Top Alerts & Progress Strip (Always visible without scrolling) */}
        {(errorMessage || submitting) && (
          <div className="shrink-0 px-6 pt-3 pb-1 space-y-2 border-b border-gray-100 dark:border-gray-800 bg-white dark:bg-gray-900">
            {errorMessage && (
              <div className="p-3 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/50 rounded-xl flex items-start justify-between gap-3 text-red-700 dark:text-red-300 text-xs">
                <div className="flex items-start gap-2.5 min-w-0 max-h-24 overflow-y-auto">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span className="leading-relaxed break-words">{errorMessage}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setErrorMessage(null)}
                  className="p-1 text-red-400 hover:text-red-700 rounded-lg shrink-0 cursor-pointer"
                  title="Đóng thông báo"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {submitting && (
              <div className="p-3 bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900/50 rounded-xl space-y-1.5">
                <div className="flex justify-between text-xs font-bold text-blue-700 dark:text-blue-300">
                  <span>Đang xử lý tạo đơn hàng...</span>
                  <span>
                    {progress.current} / {progress.total} đơn
                  </span>
                </div>
                <div className="w-full bg-blue-200 dark:bg-blue-900 rounded-full h-2 overflow-hidden">
                  <div
                    className="bg-blue-600 h-2 rounded-full transition-all duration-300"
                    style={{ width: `${(progress.current / progress.total) * 100}%` }}
                  ></div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Modal Body */}
        <div className="p-6 overflow-y-auto flex-1 space-y-5">
          {/* Download Template Banner */}
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between p-4 bg-gradient-to-r from-blue-50 to-indigo-50 dark:from-blue-950/30 dark:to-indigo-950/30 rounded-xl border border-blue-100 dark:border-blue-900/50 gap-4">
            <div className="flex items-center space-x-3">
              <div className="p-2 bg-blue-600 text-white rounded-lg">
                <Download className="w-5 h-5" />
              </div>
              <div>
                <h4 className="text-sm font-bold text-gray-900 dark:text-white">
                  Tải xuống File Excel Mẫu
                </h4>
                <p className="text-xs text-gray-600 dark:text-gray-300">
                  Không cần nhập thông tin người gửi (hệ thống tự dùng địa chỉ mặc định). Cột <strong>Tỉnh/TP</strong> và <strong>Phường/Xã</strong> nhận có sẵn danh sách chọn.
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={loadingAdminData}
              onClick={handleDownloadTemplate}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-bold rounded-lg shadow-sm transition-colors flex items-center space-x-2 shrink-0 cursor-pointer"
            >
              {loadingAdminData ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
              <span>{loadingAdminData ? 'ĐANG TẢI DANH MỤC...' : 'TẢI MẪU EXCEL (.XLSX)'}</span>
            </button>
          </div>

          {/* Default Sender Address Banner */}
          <div className={`p-3.5 rounded-xl border text-xs flex items-start justify-between gap-3 ${
            defaultSenderAddress
              ? 'bg-emerald-50/70 border-emerald-200 text-emerald-950'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}>
            <div>
              <span className="font-bold uppercase tracking-wide text-[11px] block mb-0.5">
                {defaultSenderAddress
                  ? `Địa chỉ lấy hàng mặc định sẽ áp dụng${defaultSenderAddress.isDefault ? ' (Mặc định)' : ''}`
                  : 'Chưa có địa chỉ lấy hàng trong Sổ địa chỉ'}
              </span>
              {loadingSenderAddress ? (
                <span className="text-slate-500">Đang tải địa chỉ mặc định...</span>
              ) : defaultSenderAddress ? (
                <span>
                  <strong>{defaultSenderAddress.contactName}</strong> ({defaultSenderAddress.contactPhone}) — {defaultSenderAddress.addressText}
                </span>
              ) : (
                <span>Khách hàng cần thêm ít nhất 1 địa chỉ trong Sổ địa chỉ trước khi tạo đơn hàng loạt.</span>
              )}
            </div>
          </div>

          {isAdminOrStaff && (
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-xs">
                <span className="font-bold text-slate-800 block">Khách hàng chủ đơn (bắt buộc cho Nhân viên/Admin)</span>
                <span className="text-slate-500">Toàn bộ đơn trong file Excel sẽ được gắn cho khách hàng này.</span>
              </div>
              <select
                value={selectedCustomerId}
                onChange={(e) => setSelectedCustomerId(e.target.value)}
                className="px-3 py-2 text-xs font-medium bg-white border border-slate-300 rounded-lg min-w-[260px] outline-none focus:border-red-500"
              >
                <option value="">-- Chọn khách hàng --</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.fullName} ({c.phone})
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Inferred StorageType Info Banner (legacy Excel or blank storageType cells) */}
          {inferredRowsCount > 0 && (
            <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl flex items-start gap-2.5 text-xs text-amber-900">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <span>
                Có <strong>{inferredRowsCount} dòng</strong> được tự động nhận diện loại bảo quản (từ gói <strong>Vận chuyển Đông lạnh</strong>, yêu cầu nhiệt độ hoặc hàng dễ vỡ). Vui lòng kiểm tra cột <strong>Hàng hóa &amp; Bảo quản</strong> bên dưới trước khi tạo đơn.
              </span>
            </div>
          )}

          {/* Row-level validation errors banner */}
          {invalidRows.length > 0 && (
            <div className="p-4 bg-red-50 border border-red-300 rounded-xl space-y-2 text-xs text-red-800">
              <div className="flex items-center gap-2 font-black text-red-700">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>Phát hiện {invalidRows.length} dòng bị lỗi giá trị trong file Excel:</span>
              </div>
              <ul className="list-disc pl-5 space-y-1 max-h-28 overflow-y-auto">
                {invalidRows.map((r, idx) => (
                  <li key={idx}>
                    <strong>Dòng {r.excelRowNumber}</strong> ({r.receiverName}): {r.rowError}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Upload Dropzone */}
          {parsedRows.length === 0 ? (
            <div
              onDragEnter={handleDrag}
              onDragLeave={handleDrag}
              onDragOver={handleDrag}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
              className={`border-2 border-dashed rounded-2xl p-8 text-center cursor-pointer transition-all ${
                dragActive
                  ? 'border-red-500 bg-red-50/50 dark:bg-red-950/20'
                  : 'border-gray-300 dark:border-gray-700 hover:border-red-400 dark:hover:border-red-500 bg-gray-50/30 dark:bg-gray-800/30'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx, .xls, .csv"
                onChange={handleFileChange}
                className="hidden"
              />

              {loading ? (
                <div className="flex flex-col items-center space-y-3 py-6">
                  <Loader2 className="w-10 h-10 text-red-600 animate-spin" />
                  <p className="text-sm font-semibold text-gray-700 dark:text-gray-300">
                    Đang đọc dữ liệu từ file Excel...
                  </p>
                </div>
              ) : (
                <div className="flex flex-col items-center space-y-3 py-4">
                  <div className="w-14 h-14 bg-red-100 dark:bg-red-950/50 rounded-full flex items-center justify-center text-red-600 dark:text-red-400">
                    <Upload className="w-7 h-7" />
                  </div>
                  <div>
                    <p className="text-sm font-bold text-gray-900 dark:text-white">
                      Kéo thả File Excel vào đây hoặc <span className="text-red-600 underline">bấm để chọn file</span>
                    </p>
                    <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                      Hỗ trợ các định dạng .XLSX, .XLS và .CSV
                    </p>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {/* Metrics Summary */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="p-3.5 bg-gray-50 dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700">
                  <p className="text-xs text-gray-500 dark:text-gray-400">Tổng số đơn nạp:</p>
                  <p className="text-lg font-bold text-gray-900 dark:text-white mt-1">
                    {parsedRows.length} đơn hàng
                    {invalidRows.length > 0 && (
                      <span className="ml-2 text-xs font-extrabold text-red-600">
                        ({invalidRows.length} lỗi)
                      </span>
                    )}
                  </p>
                </div>
                <div className="p-3.5 bg-gray-50 dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700">
                  <p className="text-xs text-gray-500 dark:text-gray-400">Tổng trọng lượng:</p>
                  <p className="text-lg font-bold text-blue-600 dark:text-blue-400 mt-1">{totalWeight.toFixed(2)} kg</p>
                </div>
                <div className="p-3.5 bg-gray-50 dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700">
                  <p className="text-xs text-gray-500 dark:text-gray-400">Tổng tiền thu hộ COD:</p>
                  <p className="text-lg font-bold text-emerald-600 dark:text-emerald-400 mt-1">{formatCurrency(totalCOD)}</p>
                </div>
                <div className="p-3.5 bg-amber-50/70 rounded-xl border border-amber-200">
                  <p className="text-xs text-amber-800 font-medium flex items-center gap-1.5">
                    <span>Tổng cước tạm tính:</span>
                    {isEstimatingAnyFee && <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-600" />}
                  </p>
                  <p className="text-lg font-black text-red-600 mt-1">
                    {isEstimatingAnyFee && totalEstimatedShippingFee === 0
                      ? 'Đang tính...'
                      : formatCurrency(totalEstimatedShippingFee)}
                  </p>
                </div>
              </div>

              {/* Table Quick Toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-gray-700 dark:text-gray-300">
                  Danh sách chi tiết ({parsedRows.length} đơn)
                </span>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => {
                    setParsedRows([]);
                    setErrorMessage(null);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-gray-700 dark:text-gray-200 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 hover:border-red-300 hover:text-red-600 rounded-lg shadow-xs disabled:opacity-50 transition-colors cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Hủy & Chọn lại File Excel khác</span>
                </button>
              </div>

              {/* Data Table */}
              <div className="border border-gray-200 dark:border-gray-800 rounded-xl overflow-visible">
                <div className="max-h-[440px] overflow-y-auto overflow-x-auto rounded-xl">
                <table className="w-full text-left text-xs">
                  <thead className="bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 sticky top-0 z-30 text-[11px] uppercase tracking-tight font-bold">
                    <tr>
                      <th className="px-2.5 py-3 whitespace-nowrap">Dòng</th>
                      <th className="px-2.5 py-3 whitespace-nowrap min-w-[235px]">Địa chỉ gửi (Sổ địa chỉ)</th>
                      <th className="px-2.5 py-3 whitespace-nowrap min-w-[145px]">Người nhận &amp; SĐT</th>
                      <th className="px-2.5 py-3 whitespace-nowrap min-w-[195px]">Địa chỉ giao hàng</th>
                      <th className="px-2.5 py-3 whitespace-nowrap min-w-[155px]">Hàng hóa &amp; Bảo quản</th>
                      <th className="px-2.5 py-3 whitespace-nowrap">Cân nặng</th>
                      <th className="px-2.5 py-3 whitespace-nowrap min-w-[120px]">Dịch vụ</th>
                      <th className="px-2.5 py-3 whitespace-nowrap">Cước tạm tính</th>
                      <th className="px-2.5 py-3 whitespace-nowrap">COD</th>
                      <th className="px-3 py-3 text-center whitespace-nowrap sticky right-0 z-30 bg-gray-100 dark:bg-gray-800 border-l border-gray-200 dark:border-gray-700">
                        Thao tác
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 dark:divide-gray-800 text-gray-800 dark:text-gray-200">
                    {parsedRows.map((row, idx) => {
                      const selectedSender =
                        savedSenderAddresses.find((a) => a.addressId === row.pickupAddressId) ||
                        defaultSenderAddress;
                      const isMenuOpen = openAddressRowIdx === idx;
                      return (
                      <tr
                        key={idx}
                        className={
                          row.rowError
                            ? 'bg-red-50/90 hover:bg-red-100/80'
                            : 'hover:bg-gray-50/50 dark:hover:bg-gray-800/50'
                        }
                      >
                        <td className="p-3 font-mono font-bold text-gray-500 whitespace-nowrap">#{row.excelRowNumber}</td>
                        <td className="p-3 min-w-[290px] max-w-[330px]">
                          <button
                            type="button"
                            onClick={(e) => {
                              if (isMenuOpen) {
                                setOpenAddressRowIdx(null);
                                setDropdownCoords(null);
                                return;
                              }
                              const rect = e.currentTarget.getBoundingClientRect();
                              const spaceBelow = window.innerHeight - rect.bottom;
                              const openUp = spaceBelow < 290 && rect.top > 290;
                              setDropdownCoords({
                                left: Math.max(12, Math.min(rect.left, window.innerWidth - 436)),
                                ...(openUp
                                  ? { bottom: window.innerHeight - rect.top + 6 }
                                  : { top: rect.bottom + 6 }),
                              });
                              setOpenAddressRowIdx(idx);
                            }}
                            className={`w-full text-left px-2.5 py-2 rounded-xl border bg-white transition-all flex items-center justify-between gap-2 cursor-pointer shadow-xs ${
                              isMenuOpen
                                ? 'border-red-500 ring-2 ring-red-500/15'
                                : 'border-slate-300 hover:border-slate-400'
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              {selectedSender ? (
                                <>
                                  <div className="flex items-center gap-1.5">
                                    <span className="font-bold text-slate-900 truncate text-[11px]">
                                      {selectedSender.contactName}
                                    </span>
                                    {selectedSender.isDefault && (
                                      <span className="shrink-0 px-1.5 py-0.5 text-[9px] font-extrabold uppercase rounded bg-red-100 text-red-700 border border-red-200">
                                        Mặc định
                                      </span>
                                    )}
                                  </div>
                                  <p className="text-[11px] text-slate-500 truncate mt-0.5">
                                    {selectedSender.addressText}
                                  </p>
                                </>
                              ) : (
                                <span className="text-slate-400 text-[11px]">-- Chưa có địa chỉ gửi --</span>
                              )}
                            </div>
                            <ChevronDown
                              className={`w-4 h-4 text-slate-400 shrink-0 transition-transform ${
                                isMenuOpen ? 'rotate-180 text-red-600' : ''
                              }`}
                            />
                          </button>

                          {isMenuOpen && dropdownCoords && (
                            <>
                              <div
                                className="fixed inset-0 z-[65]"
                                onClick={() => {
                                  setOpenAddressRowIdx(null);
                                  setDropdownCoords(null);
                                }}
                              />
                              <div
                                style={{
                                  left: `${dropdownCoords.left}px`,
                                  top: dropdownCoords.top !== undefined ? `${dropdownCoords.top}px` : undefined,
                                  bottom: dropdownCoords.bottom !== undefined ? `${dropdownCoords.bottom}px` : undefined,
                                }}
                                className="fixed z-[70] w-[420px] max-w-[calc(100vw-24px)] bg-white rounded-xl border border-slate-200 shadow-2xl overflow-hidden"
                              >
                                <div className="max-h-60 overflow-y-auto divide-y divide-slate-100">
                                  {savedSenderAddresses.length === 0 ? (
                                    <div className="p-3 text-center text-slate-400 text-[11px]">
                                      Chưa có địa chỉ nào trong Sổ địa chỉ
                                    </div>
                                  ) : (
                                    savedSenderAddresses.map((addr) => {
                                      const isSelected = addr.addressId === selectedSender?.addressId;
                                      return (
                                        <button
                                          key={addr.addressId}
                                          type="button"
                                          onClick={() => {
                                            setParsedRows((prev) =>
                                              prev.map((r, rIdx) =>
                                                rIdx === idx ? { ...r, pickupAddressId: addr.addressId } : r
                                              )
                                            );
                                            setOpenAddressRowIdx(null);
                                            setDropdownCoords(null);
                                          }}
                                          className={`w-full text-left px-3 py-2.5 flex items-start gap-2.5 transition-colors cursor-pointer ${
                                            isSelected
                                              ? 'bg-red-50/90 text-red-950'
                                              : 'hover:bg-slate-50 text-slate-800'
                                          }`}
                                        >
                                          <MapPin
                                            className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${
                                              isSelected ? 'text-red-600' : 'text-slate-400'
                                            }`}
                                          />
                                          <div className="flex-1 min-w-0">
                                            <div className="flex items-center gap-1.5 flex-wrap">
                                              <span className="font-bold text-[11px]">{addr.contactName}</span>
                                              <span className="text-[10px] text-slate-500">({addr.contactPhone})</span>
                                              {addr.isDefault && (
                                                <span className="px-1.5 py-0.2 text-[9px] font-extrabold uppercase rounded bg-red-100 text-red-700">
                                                  Mặc định
                                                </span>
                                              )}
                                            </div>
                                            <p className="text-[11px] text-slate-600 leading-snug mt-0.5">
                                              {addr.addressText}
                                            </p>
                                          </div>
                                          {isSelected && <Check className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />}
                                        </button>
                                      );
                                    })
                                  )}
                                </div>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOpenAddressRowIdx(null);
                                    setDropdownCoords(null);
                                    handleOpenAddAddressModal(idx);
                                  }}
                                  className="w-full px-3 py-2.5 bg-slate-50 hover:bg-red-50 text-red-600 font-bold text-[11px] border-t border-slate-200 flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                                >
                                  <Plus className="w-3.5 h-3.5" />
                                  <span>Thêm địa chỉ mới vào sổ</span>
                                </button>
                              </div>
                            </>
                          )}
                        </td>
                        <td className="p-3">
                          <p className="font-bold text-gray-900 dark:text-white">{row.receiverName}</p>
                          <p className="text-gray-500">{row.receiverPhone}</p>
                        </td>
                        <td
                          className="p-3 min-w-[230px] max-w-[300px]"
                          title={`${row.deliveryAddressText}, ${row.receiverWard}, ${row.receiverProvince}`}
                        >
                          <p className="font-medium text-slate-800 line-clamp-2 leading-relaxed">
                            {row.deliveryAddressText}, {row.receiverWard}, {row.receiverProvince}
                          </p>
                        </td>
                        <td className="p-3 space-y-1">
                          <p className="font-semibold">{row.description}</p>
                          {row.rowError ? (
                            <span className="text-[10px] font-bold text-red-700 block">{row.rowError}</span>
                          ) : (
                            <div className="flex flex-wrap items-center gap-1">
                              <span
                                className={`text-[10px] px-1.5 py-0.5 rounded border font-extrabold ${
                                  STORAGE_TYPE_BADGE_CLS[row.storageType]
                                }`}
                              >
                                {STORAGE_TYPE_LABELS_VI[row.storageType]}
                              </span>
                              {row.storageTypeInferred && (
                                <span
                                  className="text-[10px] bg-amber-50 text-amber-800 border border-amber-300 px-1.5 py-0.5 rounded font-bold"
                                  title="Tự suy luận từ dịch vụ/nhiệt độ/hàng dễ vỡ (file cũ hoặc ô trống)"
                                >
                                  Tự suy luận
                                </span>
                              )}
                              {row.keepUpright && (
                                <span className="text-[10px] bg-sky-50 text-sky-700 border border-sky-200 px-1.5 py-0.5 rounded font-bold">
                                  Thẳng đứng
                                </span>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="p-3 font-semibold font-mono whitespace-nowrap">{row.weight} kg</td>
                        <td className="p-3 font-bold text-blue-600">
                          {SERVICE_CODE_LABELS_VI[row.serviceCode] || row.serviceCode}
                        </td>
                        <td className="p-3 font-extrabold text-red-600 whitespace-nowrap">
                          {row.rowError ? (
                            <span className="text-slate-400 font-normal">--</span>
                          ) : rowEstimatedFees[row.excelRowNumber]?.loading ? (
                            <span className="inline-flex items-center gap-1 text-slate-400 font-medium text-[11px]">
                              <Loader2 className="w-3 h-3 animate-spin" />
                              Đang tính
                            </span>
                          ) : rowEstimatedFees[row.excelRowNumber]?.totalFee !== null &&
                            rowEstimatedFees[row.excelRowNumber]?.totalFee !== undefined ? (
                            formatCurrency(rowEstimatedFees[row.excelRowNumber].totalFee!)
                          ) : (
                            <span className="text-slate-400 font-normal">--</span>
                          )}
                        </td>
                        <td className="p-3 font-bold text-emerald-600 whitespace-nowrap">{formatCurrency(row.codAmount)}</td>
                        <td
                          className={`p-3 text-center sticky right-0 z-10 border-l border-gray-200 dark:border-gray-700 ${
                            row.rowError ? 'bg-red-50' : 'bg-white dark:bg-gray-900'
                          }`}
                        >
                          <div className="inline-flex items-center justify-end gap-1">
                            <button
                              type="button"
                              onClick={() => setEditingRowIdx(idx)}
                              className="p-1.5 text-blue-600 hover:bg-blue-50 rounded-lg transition-colors cursor-pointer"
                              title="Sửa thông tin dòng này"
                            >
                              <Pencil className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setPendingDeleteRowIdx(idx)}
                              className="p-1.5 text-red-500 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
                              title="Xóa dòng này"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                      );
                    })}
                  </tbody>
                </table>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="shrink-0 px-6 py-4 border-t border-gray-100 dark:border-gray-800 bg-gray-50/50 dark:bg-gray-800/50 flex flex-wrap items-center justify-between gap-3">
          <div>
            {parsedRows.length > 0 && (
              <button
                type="button"
                disabled={submitting}
                onClick={() => {
                  setParsedRows([]);
                  setErrorMessage(null);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-gray-700 dark:text-gray-200 bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-700 hover:border-red-400 hover:text-red-600 rounded-xl disabled:opacity-50 transition-colors cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Hủy & Chọn lại File Excel khác</span>
              </button>
            )}
          </div>

          <div className="flex items-center space-x-3">
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2.5 text-xs font-bold text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700 rounded-xl transition-colors cursor-pointer"
            >
              HỦY BỎ
            </button>

            {parsedRows.length > 0 && (
              <button
                type="button"
                onClick={handleBulkSubmit}
                disabled={submitting || invalidRows.length > 0}
                className="px-6 py-2.5 text-xs font-bold text-white bg-red-600 hover:bg-red-700 disabled:opacity-50 rounded-xl shadow-lg shadow-red-600/30 transition-all flex items-center space-x-2 cursor-pointer"
              >
                {submitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>ĐANG TẠO {parsedRows.length} ĐƠN...</span>
                  </>
                ) : invalidRows.length > 0 ? (
                  <span>SỬA / XÓA {invalidRows.length} DÒNG LỖI TRƯỚC KHI TẠO</span>
                ) : (
                  <>
                    <span>XÁC NHẬN TẠO {parsedRows.length} ĐƠN HÀNG</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Success Dialog Popup */}
      {showSuccessModal && (
        <div className="fixed inset-0 z-60 flex items-center justify-center bg-black/70 p-4">
          <div className="bg-white dark:bg-gray-900 rounded-2xl p-6 max-w-md w-full text-center space-y-4 border border-gray-100 dark:border-gray-800 shadow-2xl animate-scale-up">
            <div className="w-16 h-16 bg-emerald-100 text-emerald-600 rounded-full flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-10 h-10" />
            </div>
            <h3 className="text-lg font-black text-gray-900 dark:text-white">TẠO LOẠT ĐƠN HÀNG THÀNH CÔNG!</h3>
            <p className="text-xs text-gray-500">
              Đã khởi tạo thành công <strong className="text-emerald-600 font-bold">{createdOrderCodes.length} đơn hàng</strong> vào CSDL hệ thống Smart Logistics Platform.
            </p>
            <div className="p-3 bg-gray-50 dark:bg-gray-800 rounded-xl text-left max-h-36 overflow-y-auto font-mono text-xs space-y-1 text-gray-700 dark:text-gray-300">
              {createdOrderCodes.map((code, idx) => (
                <div key={idx} className="flex justify-between">
                  <span>Mã đơn #{idx + 1}:</span>
                  <span className="font-bold text-red-600">{code}</span>
                </div>
              ))}
            </div>
            <button
              type="button"
              onClick={() => {
                setShowSuccessModal(false);
                setParsedRows([]);
                setErrorMessage(null);
                setRowEstimatedFees({});
                onSuccess();
                onClose();
              }}
              className="w-full py-3 bg-gray-900 text-white font-bold text-xs rounded-xl hover:bg-black transition-colors cursor-pointer"
            >
              HOÀN TẤT
            </button>
          </div>
        </div>
      )}

      {/* Modal thêm địa chỉ mới ngay từ dropdown địa chỉ gửi */}
      <AddressModal
        isOpen={isAddAddressOpen}
        onClose={() => {
          setIsAddAddressOpen(false);
          setPendingRowIdxForAddress(null);
        }}
        isEditing={false}
        addressFormData={newAddressForm}
        setAddressFormData={setNewAddressForm}
        onSubmit={handleCreateNewAddressSubmit}
        actionLoading={addingAddressLoading}
      />

      {/* Modal sửa nhanh 1 dòng đơn hàng */}
      <BulkOrderRowEditModal
        row={editingRowIdx !== null ? parsedRows[editingRowIdx] ?? null : null}
        provinces={dbProvinces}
        wardsByProvince={dbWardsByProvince}
        onClose={() => setEditingRowIdx(null)}
        onSave={handleSaveEditedRow}
      />

      {/* Hộp thoại xác nhận xóa 1 dòng đơn hàng */}
      {pendingDeleteRowIdx !== null && parsedRows[pendingDeleteRowIdx] && (
        <div className="fixed inset-0 z-[75] flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
          <div className="bg-white dark:bg-gray-900 rounded-2xl max-w-sm w-full border border-slate-200 dark:border-gray-700 shadow-2xl overflow-hidden">
            <div className="px-5 py-3.5 bg-red-50 border-b border-red-200 flex items-center gap-2 text-red-900">
              <AlertTriangle className="w-5 h-5 text-red-600 shrink-0" />
              <h4 className="font-extrabold text-sm">
                Xác nhận xóa dòng #{parsedRows[pendingDeleteRowIdx].excelRowNumber}?
              </h4>
            </div>
            <div className="p-5 space-y-4 text-xs text-slate-700 dark:text-gray-300">
              <p className="leading-relaxed">
                Đơn của người nhận{' '}
                <span className="font-bold text-slate-900 dark:text-white">
                  {parsedRows[pendingDeleteRowIdx].receiverName}
                </span>{' '}
                sẽ bị xóa khỏi danh sách tải lên lần này (file Excel gốc trên máy không bị thay đổi).
              </p>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-gray-800">
                <button
                  type="button"
                  onClick={() => setPendingDeleteRowIdx(null)}
                  className="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 font-bold text-slate-700 cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="button"
                  onClick={handleConfirmDeleteRow}
                  className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white font-black shadow cursor-pointer"
                >
                  Xác nhận xóa
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
