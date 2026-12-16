/** Shape of GET /analytics/dashboard (see backend/src/services/analytics/dashboard.service.ts). */

export type TimeRange = 'today' | '7d' | '30d' | '90d' | 'year';

export interface Kpi {
  value: number | null;
  previous: number | null;
  changePercent: number | null;
}

export interface TrendPoint {
  key: string;
  label: string;
  created: number;
  delivered: number;
  failed: number;
  revenue: number;
}

export interface DashboardData {
  generatedAt: string;
  period: {
    timeRange: TimeRange;
    bucket: 'hour' | 'day' | 'week' | 'month';
    start: string;
    end: string;
    previousStart: string;
  };
  facilityId: string;
  kpis: {
    orders: Kpi;
    revenue: Kpi;
    delivered: Kpi;
    successRate: Kpi;
    onTimeRate: Kpi & { measured: number };
    avgLeadTimeHours: Kpi;
    cancelRate: Kpi;
    avgRevenuePerOrder: Kpi;
  };
  trend: TrendPoint[];
  pipeline: Array<{ key: string; label: string; count: number; live: number }>;
  exceptions: {
    openOrders: number;
    overdue: number;
    stuck48h: number;
    failedInPeriod: number;
    returning: number;
    overdueOrders: Array<{
      orderCode: string;
      status: string;
      promisedAt: string | null;
      hoursLate: number;
      destination: string | null;
      area: string;
    }>;
    failureReasons: Array<{ reason: string; count: number }>;
  };
  fleet: {
    vehicles: { total: number; active: number; maintenance: number; retired: number };
    drivers: { total: number; active: number; online: number; onRoute: number };
    routes: { total: number; PLANNED: number; ASSIGNED: number; IN_PROGRESS: number; COMPLETED: number; CANCELLED: number };
    totalKm: number;
    avgKmPerRoute: number | null;
    avgStopsPerRoute: number | null;
    revenuePerKm: number | null;
  };
  serviceMix: Array<{ code: string; name: string; orders: number; revenue: number; delivered: number }>;
  facilities: Array<{
    id: string;
    code: string;
    name: string;
    status: string;
    outbound: number;
    inbound: number;
    backlog: number;
    successRate: number | null;
  }>;
  lanes: Array<{ from: string; to: string; orders: number; revenue: number; successRate: number | null }>;
  heatmap: number[][];
  cod: {
    orders: number;
    total: number;
    collected: number;
    remitted: number;
    pendingCollection: number;
    heldByDrivers: number;
    pendingRemittances: { count: number; amount: number };
  };
  shippingCashflow?: {
    orders: number;
    total: number;
    remitted: number;
    heldByDrivers: number;
    pendingCollection: number;
  };
  topDrivers: Array<{
    id: string;
    name: string;
    code: string;
    delivered: number;
    failed: number;
    successRate: number | null;
    routes: number;
    distanceKm: number;
    online: boolean;
  }>;
}
