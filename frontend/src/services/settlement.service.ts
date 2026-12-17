import { api } from './api';

export interface CustomerBankAccount {
  id: string;
  customerId: string;
  bankCode: string;
  bankName: string;
  accountNumber: string;
  accountHolder: string;
  branchName?: string | null;
  isDefault: boolean;
  verificationStatus: 'PENDING_REVIEW' | 'VERIFIED' | 'REJECTED';
  nameMatchesCustomer: boolean;
  verifiedAt?: string | null;
  rejectReason?: string | null;
  createdAt: string;
  customer?: {
    id: string;
    customerCode: string;
    fullName: string;
    companyName?: string | null;
    customerType: string;
    phone?: string | null;
  };
}

export interface ReadySettlementOrder {
  orderPaymentId: string;
  orderId: string;
  orderCode: string;
  receiverName: string;
  feePayer: 'SENDER' | 'RECEIVER';
  shippingPaymentStatus: string;
  shippingCollectionStatus?: string;
  deliveredAt: string;
  grossCodAmount: number | string;
  deductedShippingAmount: number | string;
  netAmount: number | string;
}

export interface ReadyShopSettlementGroup {
  customer: {
    id: string;
    customerCode: string;
    fullName: string;
    companyName?: string | null;
    customerType: 'INDIVIDUAL' | 'BUSINESS';
    phone?: string | null;
  };
  verifiedBankAccount: CustomerBankAccount | null;
  allBankAccounts: CustomerBankAccount[];
  pendingSettlement: { id: string; code: string } | null;
  ordersCount: number;
  grossCodAmount: number | string;
  deductedShippingAmount: number | string;
  carryForwardInAmount: number | string;
  netPayoutAmount: number | string;
  carryForwardOutAmount: number | string;
  orders: ReadySettlementOrder[];
}

export interface ShopSettlementItem {
  id: string;
  orderPaymentId: string;
  grossCodAmount: number | string;
  deductedShippingAmount: number | string;
  netAmount: number | string;
  deliveredAt?: string | null;
  isActive: boolean;
  orderPayment?: {
    id: string;
    feePayer: string;
    shippingPaymentStatus: string;
    shippingCollectionStatus?: string;
    order?: {
      id: string;
      orderCode: string;
      receiverName: string;
    };
  };
}

export interface ShopSettlement {
  id: string;
  code: string;
  customerId: string;
  bankAccountId?: string | null;
  bankCodeSnapshot: string;
  bankNameSnapshot: string;
  accountNumberSnapshot: string;
  accountHolderSnapshot: string;
  grossCodAmount: number | string;
  deductedShippingAmount: number | string;
  carryForwardInAmount: number | string;
  carryForwardOutAmount: number | string;
  adjustmentAmount: number | string;
  netPayoutAmount: number | string;
  status: 'PENDING' | 'PAID' | 'CANCELLED';
  bankTransferRef?: string | null;
  note?: string | null;
  cancelReason?: string | null;
  paidAt?: string | null;
  cancelledAt?: string | null;
  createdAt: string;
  ordersCount?: number;
  customer?: {
    id: string;
    customerCode: string;
    fullName: string;
    companyName?: string | null;
    customerType: string;
    phone?: string | null;
  };
  items?: ShopSettlementItem[];
}

export interface CustomerSettlementOverview {
  customer: {
    id: string;
    customerCode: string;
    fullName: string;
    companyName?: string | null;
    customerType: string;
  };
  holdingDays: number;
  summary: {
    readyOrdersCount: number;
    readyGrossCodAmount: number | string;
    readyDeductedShippingAmount: number | string;
    carryForwardInAmount: number | string;
    readyNetPayoutAmount: number | string;
    pendingAmount: number | string;
    settledAmount: number | string;
  };
  readyOrders: ReadySettlementOrder[];
  settlements: ShopSettlement[];
  bankAccounts: CustomerBankAccount[];
}

export const settlementService = {
  // ---- CUSTOMER ----
  getMyOverview: async (): Promise<CustomerSettlementOverview> => {
    const res = await api.get<CustomerSettlementOverview>('/cod/settlements/my');
    return res.data!;
  },

  upsertMyBankAccount: async (payload: {
    id?: string;
    bankCode: string;
    bankName: string;
    accountNumber: string;
    accountHolder: string;
    branchName?: string;
    isDefault?: boolean;
  }): Promise<CustomerBankAccount> => {
    const res = await api.post<CustomerBankAccount>('/customers/bank-accounts/my', payload);
    return res.data!;
  },

  deleteMyBankAccount: async (id: string) => {
    return await api.delete(`/customers/bank-accounts/my/${id}`);
  },

  // ---- ADMIN ----
  getReadyToSettle: async (params?: {
    holdingDays?: number;
    customerId?: string;
  }): Promise<{ holdingDays: number; shops: ReadyShopSettlementGroup[] }> => {
    const res = await api.get<{ holdingDays: number; shops: ReadyShopSettlementGroup[] }>(
      '/cod/settlements/ready',
      params
    );
    return res.data!;
  },

  createSettlement: async (payload: {
    customerId: string;
    bankAccountId?: string;
    orderPaymentIds?: string[];
    adjustmentAmount?: number;
    holdingDays?: number;
    note?: string;
  }): Promise<ShopSettlement> => {
    const res = await api.post<ShopSettlement>('/cod/settlements', payload);
    return res.data!;
  },

  getSettlements: async (params?: {
    status?: string;
    customerId?: string;
    page?: number;
    limit?: number;
  }) => {
    const res = await api.get<ShopSettlement[]>('/cod/settlements', params);
    return {
      items: res.data || [],
      pagination: res.pagination || { page: 1, limit: 20, total: 0, totalPages: 1 },
    };
  },

  getSettlementById: async (id: string): Promise<ShopSettlement> => {
    const res = await api.get<ShopSettlement>(`/cod/settlements/${id}`);
    return res.data!;
  },

  confirmSettlementPaid: async (
    id: string,
    payload: { bankTransferRef: string; note?: string }
  ): Promise<ShopSettlement> => {
    const res = await api.patch<ShopSettlement>(`/cod/settlements/${id}/pay`, payload);
    return res.data!;
  },

  cancelSettlement: async (id: string, payload: { reason: string }): Promise<ShopSettlement> => {
    const res = await api.patch<ShopSettlement>(`/cod/settlements/${id}/cancel`, payload);
    return res.data!;
  },

  listBankAccountsForAdmin: async (status?: string): Promise<CustomerBankAccount[]> => {
    const res = await api.get<CustomerBankAccount[]>('/customers/bank-accounts', { status });
    return res.data || [];
  },

  verifyBankAccount: async (
    id: string,
    payload: { status: 'VERIFIED' | 'REJECTED'; rejectReason?: string }
  ): Promise<CustomerBankAccount> => {
    const res = await api.patch<CustomerBankAccount>(
      `/customers/bank-accounts/${id}/verify`,
      payload
    );
    return res.data!;
  },
};
