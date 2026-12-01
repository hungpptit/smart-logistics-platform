import { api } from './api';

export interface CreateZaloPayOrderPayload {
  orderId: string;
  transactionType: 'PREPAY_SHIPPING' | 'COD_COLLECTION';
  description?: string;
  amount?: number;
}

export interface ZaloPayCreateOrderData {
  merchantTransCode: string;
  orderUrl?: string;
  zpTransToken?: string;
  qrCode?: string;
  returnCode: number;
  returnMessage: string;
  paymentTransactionId: string;
  amount?: number;
}

export interface ZaloPayRedirectVerification {
  hasChecksum: boolean;
  checksumValid: boolean | null;
  appIdValid: boolean;
  redirectStatus?: string;
  reason?: string;
}

export interface ZaloPayQueryStatusData {
  success?: boolean;
  returnCode?: number;
  returnMessage?: string;
  subReturnCode?: number;
  subReturnMessage?: string;
  isProcessing?: boolean;
  amount?: number;
  zpTransId?: string | number;
  discountAmount?: number;
  serverTime?: number | string;
  needSupport?: boolean;
  supportMessage?: string;
  statusText?: string;
  redirectVerification?: ZaloPayRedirectVerification;
  localTransaction?: {
    id: string;
    merchantTransCode: string;
    transactionStatus: 'PENDING' | 'SUCCESS' | 'FAILED' | 'CANCELLED';
    transactionType: 'PREPAY_SHIPPING' | 'COD_COLLECTION';
    orderCode: string;
    paidAt?: string | null;
    failureCode?: string | null;
    failureMessage?: string | null;
  };
  return_code?: number;
  return_message?: string;
  sub_return_code?: number;
  sub_return_message?: string;
  is_processing?: boolean;
  zp_trans_id?: string | number;
  server_time?: number | string;
  app_trans_id?: string;
  paymentStatus?: string;
}

export type RefundReasonCode =
  | 'OVERPAID'
  | 'DUPLICATE_PAYMENT'
  | 'CUSTOMER_CANCEL'
  | 'LATE_PAYMENT_AFTER_CANCEL'
  | 'DELIVERY_FAILED_REFUND'
  | 'OTHER';

export interface RefundZaloPayPayload {
  paymentTransactionId: string;
  amount: number;
  reasonCode: RefundReasonCode;
  reason?: string;
}

export interface RefundZaloPayData {
  success?: boolean;
  mRefundId?: string;
  merchantRefundCode?: string;
  refundTransactionId: string;
  refundStatus?: string;
  status?: string;
  returnCode: number;
  returnMessage: string;
  amount?: number;
  gatewayRefundId?: string;
}

export interface QueryRefundStatusData {
  success?: boolean;
  returnCode: number;
  returnMessage: string;
  refundAmount?: number;
  status?: string;
  merchantRefundCode?: string;
  mRefundId?: string;
  paymentTransactionId?: string;
  error?: string;
}

export interface NeedRefundTransaction {
  id: string;
  orderPaymentId?: string | null;
  merchantTransCode: string;
  gatewayTransCode?: string | null;
  amount: number;
  shippingAmount?: number | null;
  codAmount?: number | null;
  transactionType: string;
  transactionStatus: string;
  failureCode?: string | null;
  failureMessage?: string | null;
  paidAt?: string | null;
  createdAt: string;
  updatedAt: string;
  orderPayment?: {
    id: string;
    finalShippingFee: number;
    finalCodAmount: number;
    paymentStatus: string;
    shippingPaymentStatus: string;
    order?: {
      id: string;
      orderCode: string;
      receiverName: string;
      receiverPhone: string;
      status: string;
      customer?: {
        fullName?: string;
        phone?: string;
      };
    };
  };
}

export const paymentService = {
  createZaloPayOrder: async (body: CreateZaloPayOrderPayload) => {
    const res = await api.post<ZaloPayCreateOrderData>('/payments/zalopay/create', body);
    return res;
  },

  queryZaloPayStatus: async (appTransId: string, redirectParams?: Record<string, string | undefined>) => {
    const res = await api.get<ZaloPayQueryStatusData>(
      `/payments/zalopay/query/${encodeURIComponent(appTransId)}`,
      redirectParams
    );
    return res.data;
  },

  refundPayment: async (body: RefundZaloPayPayload) => {
    const res = await api.post<RefundZaloPayData>('/payments/zalopay/refund', body);
    return res;
  },

  queryRefundStatus: async (mRefundId: string) => {
    const res = await api.get<QueryRefundStatusData>(`/payments/zalopay/refund/query/${encodeURIComponent(mRefundId)}`);
    return res.data;
  },

  getNeedRefundTransactions: async (type?: 'NEED_REFUND' | 'NEED_REVIEW') => {
    const res = await api.get<NeedRefundTransaction[]>('/payments/admin/need-refund', { type });
    return res.data;
  },
};
