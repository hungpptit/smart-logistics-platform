import { api } from './api';

export interface CodRemittanceOrder {
  orderId: string;
  orderCode: string;
  receiverName: string;
  receiverPhone: string;
  deliveryAddressText?: string;
  amount: number | string;
  codAmount?: number | string;
  shippingAmount?: number | string;
  includesCod?: boolean;
  includesShipping?: boolean;
  isLegacyItem?: boolean;
  expectedCodAmount?: number | string;
  expectedShippingAmount?: number | string;
  feePayer?: string;
  shippingPaymentTiming?: string;
  finalCodAmount?: number | string;
  actualCodCollected?: number | string | null;
  codCollectionNote?: string | null;
  codCollectionStatus?: string | null;
  codCollectedAt?: string | null;
  finalShippingFee?: number | string;
  finalInsuranceFee?: number | string;
  actualShippingCollected?: number | string | null;
  shippingCollectionNote?: string | null;
  shippingCollectionStatus?: string | null;
  shippingCollectedAt?: string | null;
}

export interface CodRemittanceItem {
  id: string;
  orderPaymentId: string;
  amount?: number | string;
  codAmount?: number | string;
  shippingAmount?: number | string;
  orderPayment?: {
    id: string;
    finalCodAmount: number | string;
    actualCodCollected?: number | string | null;
    codCollectionNote?: string | null;
    finalShippingFee?: number | string;
    finalInsuranceFee?: number | string;
    actualShippingCollected?: number | string | null;
    shippingCollectionNote?: string | null;
    order: {
      id: string;
      orderCode: string;
      receiverName: string;
      receiverPhone: string;
      deliveryAddressText: string;
      status: string;
    };
  };
}

export interface CodRemittance {
  id: string;
  code: string;
  shipperId: string;
  facilityId: string;
  expectedAmount: number | string;
  codAmount?: number | string;
  shippingAmount?: number | string;
  actualAmount?: number | string | null;
  difference?: number | string | null;
  status: 'PENDING' | 'CONFIRMED' | 'REJECTED';
  note?: string | null;
  rejectReason?: string | null;
  confirmedById?: string | null;
  confirmedAt?: string | null;
  createdAt: string;
  updatedAt?: string;
  shipper?: {
    id: string;
    fullName: string;
    phone?: string;
    employeeCode: string;
    user?: {
      username: string;
    };
  };
  facility?: {
    id: string;
    facilityCode: string;
    facilityName: string;
  };
  confirmedBy?: {
    id: string;
    fullName: string;
    employeeCode: string;
  } | null;
  ordersCount?: number;
  orders?: CodRemittanceOrder[];
  items?: CodRemittanceItem[];
}

export interface GetRemittancesParams {
  status?: string;
  facilityId?: string;
  shipperId?: string;
  fromDate?: string;
  toDate?: string;
  page?: number;
  limit?: number;
}

export interface RemittancesResponse {
  items: CodRemittance[];
  pagination: {
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  };
}

export interface CodReportOverview {
  totalOrdersWithCod: number;
  autoFallbackCount: number;
  totalPendingCollection: number | string;
  totalHolding: number | string;
  totalInRemittance: number | string;
  totalRemitted: number | string;
  remittedCash: number | string;
  paidOnline: number | string;
  totalNetCollected: number | string;
  totalDifference: {
    orderDifference: number | string;
    remittanceDifference: number | string;
  };
}

export interface CodReportByShipper {
  shipperId: string;
  fullName: string;
  employeeCode: string;
  phone: string;
  holdingAmount: number | string;
  inRemittanceAmount: number | string;
  remittedAmount: number | string;
  difference?: number | string;
  ordersCount: number;
}

export interface CodReportByFacility {
  facilityId: string;
  facilityCode: string;
  facilityName: string;
  holdingAmount: number | string;
  inRemittanceAmount: number | string;
  remittedAmount: number | string;
  ordersCount: number;
}

export interface CodReportData {
  overview: CodReportOverview;
  byShipper: CodReportByShipper[];
  byFacility: CodReportByFacility[];
}

export interface ConfirmRemittancePayload {
  actualAmount: number;
  note?: string;
}

export interface RejectRemittancePayload {
  rejectReason: string;
}

export const codService = {
  getRemittances: async (params?: GetRemittancesParams): Promise<RemittancesResponse> => {
    const res = await api.get<CodRemittance[]>('/cod/remittances', params);
    return {
      items: Array.isArray(res.data) ? res.data : [],
      pagination: res.pagination || {
        page: params?.page || 1,
        limit: params?.limit || 10,
        total: Array.isArray(res.data) ? res.data.length : 0,
        totalPages: 1,
      },
    };
  },

  getRemittanceById: async (id: string) => {
    const res = await api.get<CodRemittance>(`/cod/remittances/${id}`);
    return res.data;
  },

  confirmRemittance: async (id: string, body: ConfirmRemittancePayload) => {
    const res = await api.patch<CodRemittance>(`/cod/remittances/${id}/confirm`, body);
    return res;
  },

  rejectRemittance: async (id: string, body: RejectRemittancePayload) => {
    const res = await api.patch<CodRemittance>(`/cod/remittances/${id}/reject`, body);
    return res;
  },

  getCodReport: async (params?: { fromDate?: string; toDate?: string; facilityId?: string; shipperId?: string; groupBy?: 'facility' | 'shipper' }) => {
    const res = await api.get<CodReportData>('/cod/report', params);
    return res.data;
  },
};
