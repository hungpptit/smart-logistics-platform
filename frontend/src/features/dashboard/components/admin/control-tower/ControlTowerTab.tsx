import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, ArrowDownRight, ArrowUpRight, Banknote, Boxes, Building2, CalendarClock, CheckCircle2,
  Clock, Download, Gauge, Hourglass, Layers, Loader2, MapPinned, Minus, Package, PackageX, RefreshCw,
  Route as RouteIcon, Table2, Timer, TrendingUp, Truck, Undo2, UserCheck, Wallet, Waypoints, XCircle,
} from 'lucide-react';
import { api } from '../../../../../services/api';
import { useAuth } from '../../../../../context/AuthContext';
import type { DashboardData, Kpi, TimeRange } from './types';
import { BarList, Card, EmptyState, Heatmap, Legend, LineChart, SegmentBar, Sparkline } from './charts';
import { VIZ } from './palette';
import { ORDER_STATUS_LABELS, compact, date, dateTime, duration, int, percent, vnd } from './format';

const RANGES: Array<{ id: TimeRange; label: string }> = [
  { id: 'today', label: 'Hôm nay' },
  { id: '7d', label: '7 ngày' },
  { id: '30d', label: '30 ngày' },
  { id: '90d', label: '90 ngày' },
  { id: 'year', label: 'Năm nay' },
];

const AUTO_REFRESH_MS = 60_000;

// ---------------------------------------------------------------------------
// KPI tile
// ---------------------------------------------------------------------------

type DeltaMode = 'relative' | 'points';

const Delta: React.FC<{ kpi: Kpi; higherIsBetter: boolean; mode?: DeltaMode }> = ({ kpi, higherIsBetter, mode = 'relative' }) => {
  const diff =
    mode === 'points'
      ? kpi.value !== null && kpi.previous !== null
        ? Math.round((kpi.value - kpi.previous) * 10) / 10
        : null
      : kpi.changePercent;
  if (diff === null) return <span className="text-[11px] text-slate-400">Chưa có kỳ trước để so sánh</span>;
  const flat = Math.abs(diff) < 0.05;
  const good = flat ? null : diff > 0 === higherIsBetter;
  const Icon = flat ? Minus : diff > 0 ? ArrowUpRight : ArrowDownRight;
  const tone = good === null ? 'text-slate-500 bg-slate-100' : good ? 'text-emerald-700 bg-emerald-50' : 'text-red-700 bg-red-50';
  return (
    <span className="flex items-center gap-1.5 text-[11px] text-slate-500">
      <span className={`inline-flex items-center gap-0.5 font-semibold rounded px-1.5 py-0.5 tabular-nums ${tone}`}>
        <Icon size={12} />
        {diff > 0 ? '+' : ''}
        {diff.toLocaleString('vi-VN')}
        {mode === 'points' ? ' đ%' : '%'}
      </span>
      so với kỳ trước
    </span>
  );
};

const KpiTile: React.FC<{
  label: string;
  value: string;
  icon: React.ReactNode;
  kpi: Kpi;
  higherIsBetter?: boolean;
  mode?: DeltaMode;
  hint?: string;
  spark?: number[];
  sparkColor?: string;
}> = ({ label, value, icon, kpi, higherIsBetter = true, mode, hint, spark, sparkColor }) => (
  <div className="bg-white rounded-xl border border-slate-200/80 p-4 flex flex-col gap-2 shadow-[0_1px_2px_rgba(22,29,37,0.04)]" title={hint}>
    <div className="flex items-center justify-between">
      <span className="text-[12px] font-medium text-slate-500">{label}</span>
      <span className="w-7 h-7 rounded-lg bg-slate-50 text-slate-500 flex items-center justify-center">{icon}</span>
    </div>
    <div className="text-[26px] leading-none font-bold text-slate-900 tracking-tight tabular-nums">{value}</div>
    <Delta kpi={kpi} higherIsBetter={higherIsBetter} mode={mode} />
    {spark && spark.length > 1 && <Sparkline values={spark} color={sparkColor} />}
  </div>
);

// ---------------------------------------------------------------------------
// Small building blocks
// ---------------------------------------------------------------------------

const AlertStat: React.FC<{
  label: string;
  value: number;
  icon: React.ReactNode;
  tone: keyof typeof VIZ.status;
  hint: string;
}> = ({ label, value, icon, tone, hint }) => {
  const active = value > 0;
  return (
    <div
      className={`rounded-lg border p-3 flex items-start gap-3 ${active ? 'border-slate-200 bg-white' : 'border-slate-100 bg-slate-50/60'}`}
      title={hint}
    >
      <span
        className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 text-white"
        style={{ background: active ? VIZ.status[tone] : '#cbd5e1' }}
      >
        {icon}
      </span>
      <div className="min-w-0">
        <div className="text-xl font-bold text-slate-900 tabular-nums leading-tight">{int(value)}</div>
        <div className="text-[11px] text-slate-500 leading-snug">{label}</div>
      </div>
    </div>
  );
};

const Stat: React.FC<{ label: string; value: string; icon?: React.ReactNode }> = ({ label, value, icon }) => (
  <div className="min-w-0">
    <div className="text-[11px] text-slate-500 flex items-center gap-1">
      {icon}
      {label}
    </div>
    <div className="text-base font-bold text-slate-900 tabular-nums mt-0.5 truncate">{value}</div>
  </div>
);

const RateBadge: React.FC<{ value: number | null }> = ({ value }) => {
  if (value === null) return <span className="text-slate-400">—</span>;
  const tone = value >= 95 ? 'good' : value >= 85 ? 'warning' : 'critical';
  const Icon = tone === 'good' ? CheckCircle2 : tone === 'warning' ? AlertTriangle : XCircle;
  return (
    <span className="inline-flex items-center gap-1 font-semibold text-slate-800 tabular-nums">
      <Icon size={13} style={{ color: VIZ.status[tone] }} />
      {percent(value)}
    </span>
  );
};

function downloadCsv(data: DashboardData) {
  const rows: Array<Array<string | number>> = [
    ['Chỉ số', 'Kỳ này', 'Kỳ trước'],
    ['Tổng đơn', data.kpis.orders.value ?? '', data.kpis.orders.previous ?? ''],
    ['Doanh thu cước (VND)', data.kpis.revenue.value ?? '', data.kpis.revenue.previous ?? ''],
    ['Đơn giao thành công', data.kpis.delivered.value ?? '', data.kpis.delivered.previous ?? ''],
    ['Tỷ lệ giao thành công (%)', data.kpis.successRate.value ?? '', data.kpis.successRate.previous ?? ''],
    ['Tỷ lệ đúng hạn OTD (%)', data.kpis.onTimeRate.value ?? '', data.kpis.onTimeRate.previous ?? ''],
    ['Lead time TB (giờ)', data.kpis.avgLeadTimeHours.value ?? '', data.kpis.avgLeadTimeHours.previous ?? ''],
    ['Tỷ lệ hủy (%)', data.kpis.cancelRate.value ?? '', data.kpis.cancelRate.previous ?? ''],
    [],
    ['Mốc', 'Đơn tạo', 'Giao thành công', 'Thất bại', 'Doanh thu (VND)'],
    ...data.trend.map(t => [t.label, t.created, t.delivered, t.failed, Math.round(t.revenue)]),
  ];
  const csv = rows.map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
  const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `bao-cao-van-hanh-${data.period.timeRange}-${data.generatedAt.slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

// ---------------------------------------------------------------------------
// Main tab
// ---------------------------------------------------------------------------

export const ControlTowerTab: React.FC = () => {
  const { user } = useAuth();
  const isAdmin = !!user?.roles.includes('ADMIN');
  const [timeRange, setTimeRange] = useState<TimeRange>('30d');
  const [facilityId, setFacilityId] = useState('ALL');
  const [facilities, setFacilities] = useState<Array<{ id: string; facilityCode: string; facilityName: string }>>([]);
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [showTable, setShowTable] = useState(false);

  useEffect(() => {
    if (!isAdmin) return;
    api
      .get('/facilities', { limit: 200 })
      .then(res => Array.isArray(res.data) && setFacilities(res.data))
      .catch(() => setFacilities([]));
  }, [isAdmin]);

  const load = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      setError(null);
      try {
        const res = await api.get<DashboardData>('/analytics/dashboard', { timeRange, facilityId });
        setData(res.data);
      } catch (err: any) {
        setError(err?.message || 'Không thể tải dữ liệu dashboard.');
      } finally {
        setLoading(false);
      }
    },
    [timeRange, facilityId]
  );

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (!autoRefresh) return;
    const id = window.setInterval(() => document.visibilityState === 'visible' && load(true), AUTO_REFRESH_MS);
    return () => window.clearInterval(id);
  }, [autoRefresh, load]);

  const trend = data?.trend ?? [];
  const labels = trend.map(t => t.label);
  const facilityName = useMemo(() => {
    if (!data || data.facilityId === 'ALL') return 'Toàn mạng lưới';
    const f = facilities.find(x => x.id === data.facilityId);
    return f ? `${f.facilityName} (${f.facilityCode})` : user?.staffProfile?.assignedFacility?.facilityName || 'Bưu cục được phân công';
  }, [data, facilities, user]);

  const k = data?.kpis;
  const ex = data?.exceptions;
  const fleet = data?.fleet;
  const cod = data?.cod;
  const livePipeline = (data?.pipeline ?? []).filter(p => ['AWAITING_PICKUP', 'FIRST_MILE', 'LINE_HAUL', 'LAST_MILE'].includes(p.key));
  const outcomePipeline = (data?.pipeline ?? []).filter(p => !['AWAITING_PICKUP', 'FIRST_MILE', 'LINE_HAUL', 'LAST_MILE'].includes(p.key));
  const liveMax = Math.max(...livePipeline.map(p => p.live), 1);
  const outcomeTotal = outcomePipeline.reduce((a, p) => a + p.count, 0);
  const OUTCOME_COLORS: Record<string, string> = {
    DELIVERED: VIZ.status.good,
    FAILED: VIZ.status.critical,
    RETURNS: VIZ.status.serious,
    CANCELLED: '#94a3b8',
  };

  return (
    <div className="space-y-5 pb-10 animate-fade-in">
      {/* ------------------------------------------------------------ Header */}
      <div className="flex flex-col min-[1800px]:flex-row min-[1800px]:items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-[11px] font-semibold text-[#bc0100] uppercase tracking-wider">
            <span className="relative flex h-2 w-2">
              {autoRefresh && <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#bc0100] opacity-60" />}
              <span className="relative inline-flex rounded-full h-2 w-2 bg-[#bc0100]" />
            </span>
            Trung tâm điều hành vận hành
          </div>
          <h1 className="text-2xl font-bold text-slate-900 mt-1">Tổng quan vận hành logistics</h1>
          <p className="text-xs text-slate-500 mt-1">
            {facilityName}
            {data && (
              <>
                {' · '}
                {date(data.period.start)} – {date(data.period.end)}
                {' · '}cập nhật {dateTime(data.generatedAt)}
              </>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isAdmin && (
            <label className="flex items-center gap-2 bg-white border border-slate-200 rounded-lg pl-3 pr-2 h-9 text-xs">
              <Building2 size={14} className="text-slate-400" />
              <select
                value={facilityId}
                onChange={e => setFacilityId(e.target.value)}
                className="bg-transparent font-semibold text-slate-800 focus:outline-none cursor-pointer max-w-[220px]"
                aria-label="Lọc theo kho / bưu cục"
              >
                <option value="ALL">Toàn mạng lưới</option>
                {facilities.map(f => (
                  <option key={f.id} value={f.id}>
                    {f.facilityName} ({f.facilityCode})
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="bg-white border border-slate-200 p-0.5 rounded-lg flex h-9" role="tablist" aria-label="Khoảng thời gian">
            {RANGES.map(r => (
              <button
                key={r.id}
                role="tab"
                aria-selected={timeRange === r.id}
                onClick={() => setTimeRange(r.id)}
                className={`px-3 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                  timeRange === r.id ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {r.label}
              </button>
            ))}
          </div>
          <button
            onClick={() => setAutoRefresh(v => !v)}
            className={`h-9 px-3 rounded-lg border text-xs font-semibold cursor-pointer ${
              autoRefresh ? 'border-[#bc0100]/30 bg-red-50 text-[#bc0100]' : 'border-slate-200 bg-white text-slate-600'
            }`}
            title="Tự động làm mới mỗi 60 giây"
          >
            Live {autoRefresh ? 'BẬT' : 'TẮT'}
          </button>
          <button
            onClick={() => load()}
            className="h-9 w-9 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 flex items-center justify-center cursor-pointer"
            title="Tải lại"
            aria-label="Tải lại"
          >
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
          </button>
          <button
            onClick={() => data && downloadCsv(data)}
            disabled={!data}
            className="h-9 px-3 rounded-lg bg-[#bc0100] hover:bg-[#930100] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Download size={14} /> Xuất CSV
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 bg-red-50 border border-red-200 text-red-700 rounded-lg text-xs font-medium flex items-center gap-2">
          <AlertTriangle size={14} /> {error}
        </div>
      )}

      {!data && loading ? (
        <div className="h-96 flex items-center justify-center text-slate-400 text-sm gap-2">
          <Loader2 className="animate-spin" size={18} /> Đang tải dữ liệu vận hành…
        </div>
      ) : data && k && ex && fleet && cod ? (
        <div className={`space-y-5 transition-opacity ${loading ? 'opacity-60' : ''}`}>
          {/* ------------------------------------------------------------ KPI rows */}
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <KpiTile
              label="Tổng đơn tạo mới"
              value={int(k.orders.value)}
              icon={<Package size={15} />}
              kpi={k.orders}
              spark={trend.map(t => t.created)}
              sparkColor={VIZ.created}
            />
            <KpiTile
              label="Doanh thu cước"
              value={vnd(k.revenue.value)}
              icon={<Wallet size={15} />}
              kpi={k.revenue}
              spark={trend.map(t => t.revenue)}
              sparkColor={VIZ.created}
              hint="Tổng cước vận chuyển của đơn tạo trong kỳ (không tính đơn hủy)"
            />
            <KpiTile
              label="Đơn giao thành công"
              value={int(k.delivered.value)}
              icon={<CheckCircle2 size={15} />}
              kpi={k.delivered}
              spark={trend.map(t => t.delivered)}
              sparkColor={VIZ.delivered}
            />
            <KpiTile
              label="Tỷ lệ giao thành công"
              value={percent(k.successRate.value)}
              icon={<Gauge size={15} />}
              kpi={k.successRate}
              mode="points"
              hint="Giao thành công / (giao thành công + thất bại + hoàn). Không tính đơn còn đang xử lý hoặc đã hủy."
            />
            <KpiTile
              label="Giao đúng hạn (OTD)"
              value={percent(k.onTimeRate.value)}
              icon={<CalendarClock size={15} />}
              kpi={k.onTimeRate}
              mode="points"
              hint={`Đơn giao trước hoặc đúng ngày giao dự kiến. Đo trên ${k.onTimeRate.measured} đơn có mốc giao & ngày hẹn.`}
            />
            <KpiTile
              label="Thời gian giao TB (lead time)"
              value={duration(k.avgLeadTimeHours.value)}
              icon={<Timer size={15} />}
              kpi={k.avgLeadTimeHours}
              higherIsBetter={false}
              hint="Từ lúc tạo đơn đến lúc giao thành công"
            />
            <KpiTile
              label="Doanh thu bình quân / đơn"
              value={vnd(k.avgRevenuePerOrder.value)}
              icon={<TrendingUp size={15} />}
              kpi={k.avgRevenuePerOrder}
            />
            <KpiTile
              label="Tỷ lệ hủy đơn"
              value={percent(k.cancelRate.value)}
              icon={<PackageX size={15} />}
              kpi={k.cancelRate}
              higherIsBetter={false}
              mode="points"
            />
          </div>

          {/* ------------------------------------------------------------ Trend + live pipeline */}
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
            <Card
              className="xl:col-span-2"
              title="Sản lượng đơn theo thời gian"
              subtitle={`Đơn tạo mới, giao thành công và giao thất bại theo ${
                { hour: 'giờ', day: 'ngày', week: 'tuần', month: 'tháng' }[data.period.bucket]
              }`}
              icon={<TrendingUp size={15} />}
              action={
                <button
                  onClick={() => setShowTable(v => !v)}
                  className="text-[11px] font-semibold text-slate-600 hover:text-slate-900 flex items-center gap-1 cursor-pointer"
                >
                  <Table2 size={13} /> {showTable ? 'Xem biểu đồ' : 'Xem bảng'}
                </button>
              }
            >
              {showTable ? (
                <div className="max-h-[300px] overflow-auto">
                  <table className="w-full text-xs">
                    <thead className="sticky top-0 bg-white text-slate-500">
                      <tr className="border-b border-slate-100">
                        <th className="text-left font-medium py-2">Mốc</th>
                        <th className="text-right font-medium">Đơn tạo</th>
                        <th className="text-right font-medium">Giao TC</th>
                        <th className="text-right font-medium">Thất bại</th>
                        <th className="text-right font-medium">Doanh thu</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-50 tabular-nums">
                      {trend.map(t => (
                        <tr key={t.key}>
                          <td className="py-1.5 text-slate-700">{t.label}</td>
                          <td className="text-right">{int(t.created)}</td>
                          <td className="text-right">{int(t.delivered)}</td>
                          <td className="text-right">{int(t.failed)}</td>
                          <td className="text-right">{vnd(t.revenue)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="space-y-3">
                  <Legend
                    items={[
                      { label: 'Đơn tạo mới', color: VIZ.created },
                      { label: 'Giao thành công', color: VIZ.delivered },
                      { label: 'Giao thất bại', color: VIZ.failed },
                    ]}
                  />
                  <LineChart
                    labels={labels}
                    series={[
                      { key: 'created', label: 'Đơn tạo mới', color: VIZ.created, values: trend.map(t => t.created) },
                      { key: 'delivered', label: 'Giao thành công', color: VIZ.delivered, values: trend.map(t => t.delivered) },
                      { key: 'failed', label: 'Giao thất bại', color: VIZ.failed, values: trend.map(t => t.failed) },
                    ]}
                    extraTooltip={i => (
                      <div className="flex justify-between gap-4 mt-1 pt-1 border-t border-white/15 text-slate-300">
                        <span>Doanh thu</span>
                        <span className="font-semibold text-white">{vnd(trend[i].revenue)}</span>
                      </div>
                    )}
                  />
                </div>
              )}
            </Card>

            <Card
              title="Đơn đang lưu chuyển (real-time)"
              subtitle={`${int(ex.openOrders)} đơn chưa hoàn tất trên mạng lưới`}
              icon={<Waypoints size={15} />}
            >
              <ol className="space-y-3">
                {livePipeline.map((p, i) => (
                  <li key={p.key}>
                    <div className="flex items-baseline justify-between text-xs mb-1">
                      <span className="text-slate-700 flex items-center gap-2">
                        <span className="w-4 h-4 rounded-full bg-slate-100 text-[9px] font-bold text-slate-500 flex items-center justify-center">
                          {i + 1}
                        </span>
                        {p.label}
                      </span>
                      <span className="font-semibold text-slate-900 tabular-nums">{int(p.live)}</span>
                    </div>
                    <div className="h-2.5 bg-slate-100 rounded-sm overflow-hidden">
                      <div
                        className="h-full rounded-r transition-[width] duration-500"
                        style={{ width: `${(p.live / liveMax) * 100}%`, background: VIZ.ordinal[i + 1] }}
                      />
                    </div>
                  </li>
                ))}
              </ol>
              <div className="mt-5 pt-4 border-t border-slate-100">
                <div className="text-[11px] font-medium text-slate-500 mb-2">
                  Kết quả các đơn đã kết thúc trong kỳ ({int(outcomeTotal)} đơn)
                </div>
                <SegmentBar
                  segments={outcomePipeline.map(p => ({ label: p.label, value: p.count, color: OUTCOME_COLORS[p.key] }))}
                />
                <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 mt-3">
                  {outcomePipeline.map(p => (
                    <div key={p.key} className="flex items-center justify-between text-[11px]">
                      <span className="flex items-center gap-1.5 text-slate-600">
                        <span className="w-2 h-2 rounded-full" style={{ background: OUTCOME_COLORS[p.key] }} />
                        {p.label}
                      </span>
                      <span className="font-semibold text-slate-800 tabular-nums">
                        {outcomeTotal ? Math.round((p.count / outcomeTotal) * 100) : 0}%
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </Card>
          </div>

          {/* ------------------------------------------------------------ Exceptions */}
          <Card
            title="Cảnh báo & ngoại lệ vận hành"
            subtitle="Các đơn cần xử lý ngay để giữ cam kết giao hàng"
            icon={<AlertTriangle size={15} />}
          >
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <AlertStat label="Đơn trễ hạn giao" value={ex.overdue} icon={<Clock size={16} />} tone="critical" hint="Đơn chưa giao đã quá ngày giao dự kiến" />
              <AlertStat label="Đơn đứng yên > 48 giờ" value={ex.stuck48h} icon={<Hourglass size={16} />} tone="serious" hint="Đơn đang xử lý nhưng không có cập nhật trạng thái trong 48 giờ" />
              <AlertStat label="Lượt giao / lấy thất bại" value={ex.failedInPeriod} icon={<XCircle size={16} />} tone="warning" hint="Số lần chuyển sang trạng thái thất bại trong kỳ" />
              <AlertStat label="Đơn hoàn / chuyển hoàn" value={ex.returning} icon={<Undo2 size={16} />} tone="serious" hint="Đơn tạo trong kỳ đang hoàn hoặc đã hoàn" />
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-5 gap-5 mt-5">
              <div className="lg:col-span-3">
                <div className="text-[11px] font-medium text-slate-500 mb-2">Đơn trễ hạn lâu nhất</div>
                {ex.overdueOrders.length === 0 ? (
                  <EmptyState text="Không có đơn trễ hạn — mọi đơn đang trong cam kết giao." className="border border-dashed border-slate-200 rounded-lg" />
                ) : (
                  <table className="w-full text-xs">
                    <thead className="text-slate-500">
                      <tr className="border-b border-slate-100">
                        <th className="text-left font-medium py-2">Mã đơn</th>
                        <th className="text-left font-medium">Trạng thái</th>
                        <th className="text-left font-medium hidden md:table-cell">Khu vực giao</th>
                        <th className="text-right font-medium">Trễ</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-50">
                      {ex.overdueOrders.map(o => (
                        <tr key={o.orderCode}>
                          <td className="py-2 font-mono font-semibold text-slate-800">{o.orderCode}</td>
                          <td className="text-slate-600">{ORDER_STATUS_LABELS[o.status] || o.status}</td>
                          <td className="text-slate-500 hidden md:table-cell max-w-[220px] truncate">{o.area}</td>
                          <td className="text-right font-semibold tabular-nums text-red-700">{duration(o.hoursLate)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
              <div className="lg:col-span-2">
                <div className="text-[11px] font-medium text-slate-500 mb-2">Nguyên nhân thất bại hàng đầu</div>
                {ex.failureReasons.length === 0 ? (
                  <EmptyState text="Chưa ghi nhận lượt giao thất bại trong kỳ." className="border border-dashed border-slate-200 rounded-lg" />
                ) : (
                  <BarList rows={ex.failureReasons.map(r => ({ label: r.reason, value: r.count }))} color={VIZ.status.serious} />
                )}
              </div>
            </div>
          </Card>

          {/* ------------------------------------------------------------ Fleet */}
          <Card title="Đội xe & tuyến vận chuyển" subtitle="Năng lực vận tải và hiệu quả tuyến trong kỳ" icon={<Truck size={15} />}>
              <div className="grid grid-cols-2 gap-5">
                <div>
                  <div className="flex items-baseline justify-between text-xs mb-2">
                    <span className="text-slate-500">Phương tiện sẵn sàng</span>
                    <span className="font-semibold text-slate-900 tabular-nums">
                      {int(fleet.vehicles.active)}/{int(fleet.vehicles.total)}
                    </span>
                  </div>
                  <SegmentBar
                    segments={[
                      { label: 'Hoạt động', value: fleet.vehicles.active, color: VIZ.status.good },
                      { label: 'Bảo dưỡng', value: fleet.vehicles.maintenance, color: VIZ.status.warning },
                      { label: 'Ngừng sử dụng', value: fleet.vehicles.retired, color: '#94a3b8' },
                    ]}
                  />
                  <div className="flex gap-3 mt-2 text-[10px] text-slate-500">
                    <span>● Hoạt động {fleet.vehicles.active}</span>
                    <span>● Bảo dưỡng {fleet.vehicles.maintenance}</span>
                    <span>● Ngừng {fleet.vehicles.retired}</span>
                  </div>
                </div>
                <div>
                  <div className="flex items-baseline justify-between text-xs mb-2">
                    <span className="text-slate-500">Tài xế trực tuyến</span>
                    <span className="font-semibold text-slate-900 tabular-nums">
                      {int(fleet.drivers.online)}/{int(fleet.drivers.active)}
                    </span>
                  </div>
                  <SegmentBar
                    segments={[
                      { label: 'Đang chạy tuyến', value: fleet.drivers.onRoute, color: VIZ.created },
                      { label: 'Online, rảnh', value: Math.max(fleet.drivers.online - fleet.drivers.onRoute, 0), color: VIZ.ordinal[0] },
                      { label: 'Offline', value: Math.max(fleet.drivers.active - fleet.drivers.online, 0), color: '#e2e8f0' },
                    ]}
                  />
                  <div className="flex gap-3 mt-2 text-[10px] text-slate-500">
                    <span>Chạy tuyến {fleet.drivers.onRoute}</span>
                    <span>Online {fleet.drivers.online}</span>
                    <span>Tổng {fleet.drivers.total}</span>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mt-6 pt-5 border-t border-slate-100">
                <Stat label="Tổng quãng đường" value={`${compact(fleet.totalKm)} km`} icon={<RouteIcon size={11} />} />
                <Stat label="Km TB / tuyến" value={fleet.avgKmPerRoute === null ? '—' : `${fleet.avgKmPerRoute} km`} />
                <Stat label="Điểm dừng TB / tuyến" value={fleet.avgStopsPerRoute === null ? '—' : String(fleet.avgStopsPerRoute)} />
                <Stat label="Doanh thu / km" value={vnd(fleet.revenuePerKm)} />
              </div>

              <div className="mt-5">
                <div className="flex items-baseline justify-between text-xs mb-2">
                  <span className="text-slate-500">Trạng thái tuyến ({int(fleet.routes.total)} tuyến)</span>
                </div>
                <SegmentBar
                  height={8}
                  segments={[
                    { label: 'Đã lập', value: fleet.routes.PLANNED, color: VIZ.ordinal[0] },
                    { label: 'Đã gán tài xế', value: fleet.routes.ASSIGNED, color: VIZ.ordinal[2] },
                    { label: 'Đang chạy', value: fleet.routes.IN_PROGRESS, color: VIZ.ordinal[4] },
                    { label: 'Hoàn thành', value: fleet.routes.COMPLETED, color: VIZ.status.good },
                    { label: 'Hủy', value: fleet.routes.CANCELLED, color: '#cbd5e1' },
                  ]}
                />
                <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2 text-[10px] text-slate-500">
                  <span>Đã lập {fleet.routes.PLANNED}</span>
                  <span>Đã gán {fleet.routes.ASSIGNED}</span>
                  <span>Đang chạy {fleet.routes.IN_PROGRESS}</span>
                  <span>Hoàn thành {fleet.routes.COMPLETED}</span>
                  <span>Hủy {fleet.routes.CANCELLED}</span>
                </div>
              </div>
            </Card>

          {/* ------------------------------------------------------------ Cashflow (Shipping Fee + COD) */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
            {(() => {
              const ship = data.shippingCashflow ?? {
                orders: 0,
                total: 0,
                remitted: 0,
                heldByDrivers: 0,
                pendingCollection: 0,
              };
              return (
                <Card
                  title="Dòng tiền cước vận chuyển"
                  subtitle={`${int(ship.orders)} đơn phát sinh cước (gồm bảo hiểm & phí hoàn) trong kỳ`}
                  icon={<Wallet size={15} />}
                >
                  <div className="text-[11px] text-slate-500">Tổng doanh thu cước ghi nhận</div>
                  <div className="text-2xl font-bold text-slate-900 tabular-nums">{vnd(ship.total)}</div>
                  <div className="mt-4">
                    <SegmentBar
                      height={12}
                      segments={[
                        { label: 'Thực tế đã về công ty', value: ship.remitted, color: VIZ.status.good },
                        { label: 'Tài xế đang giữ', value: ship.heldByDrivers, color: VIZ.status.warning },
                        { label: 'Chưa thu', value: ship.pendingCollection, color: '#e2e8f0' },
                      ]}
                    />
                  </div>
                  <div className="grid grid-cols-3 gap-3 mt-4">
                    {[
                      { label: 'Thực tế đã về công ty', value: ship.remitted, color: VIZ.status.good },
                      { label: 'Tài xế đang giữ', value: ship.heldByDrivers, color: VIZ.status.warning },
                      { label: 'Chưa thu', value: ship.pendingCollection, color: '#cbd5e1' },
                    ].map(s => (
                      <div key={s.label}>
                        <div className="text-[11px] text-slate-500 flex items-center gap-1.5">
                          <span className="w-2 h-2 rounded-full" style={{ background: s.color }} />
                          {s.label}
                        </div>
                        <div className="text-sm font-bold text-slate-900 tabular-nums mt-0.5">{vnd(s.value)}</div>
                        <div className="text-[10px] text-slate-400 tabular-nums">
                          {ship.total > 0 ? `${Math.round((s.value / ship.total) * 100)}%` : '—'}
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="mt-5 rounded-lg p-3 flex items-center gap-3 text-xs bg-slate-50 text-slate-600">
                    <Wallet size={16} className="text-slate-400 shrink-0" />
                    <span>
                      Bao gồm cước vận chuyển, phí bảo hiểm và phí hoàn trả 70%; tách riêng tiền mặt tài xế đang giữ chưa nộp về bưu cục.
                    </span>
                  </div>
                </Card>
              );
            })()}

            <Card title="Dòng tiền COD" subtitle={`${int(cod.orders)} đơn cần thu hộ trong kỳ (đã loại đơn hủy/hoàn)`} icon={<Banknote size={15} />}>
              <div className="text-[11px] text-slate-500">Tổng giá trị thu hộ</div>
              <div className="text-2xl font-bold text-slate-900 tabular-nums">{vnd(cod.total)}</div>
              <div className="mt-4">
                <SegmentBar
                  height={12}
                  segments={[
                    { label: 'Đã nộp về công ty', value: cod.remitted, color: VIZ.status.good },
                    { label: 'Tài xế đang giữ', value: cod.heldByDrivers, color: VIZ.status.warning },
                    { label: 'Chưa thu', value: cod.pendingCollection, color: '#e2e8f0' },
                  ]}
                />
              </div>
              <div className="grid grid-cols-3 gap-3 mt-4">
                {[
                  { label: 'Đã nộp về công ty', value: cod.remitted, color: VIZ.status.good },
                  { label: 'Tài xế đang giữ', value: cod.heldByDrivers, color: VIZ.status.warning },
                  { label: 'Chưa thu', value: cod.pendingCollection, color: '#cbd5e1' },
                ].map(s => (
                  <div key={s.label}>
                    <div className="text-[11px] text-slate-500 flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-full" style={{ background: s.color }} />
                      {s.label}
                    </div>
                    <div className="text-sm font-bold text-slate-900 tabular-nums mt-0.5">{vnd(s.value)}</div>
                    <div className="text-[10px] text-slate-400 tabular-nums">
                      {cod.total > 0 ? `${Math.round((s.value / cod.total) * 100)}%` : '—'}
                    </div>
                  </div>
                ))}
              </div>
              <div
                className={`mt-5 rounded-lg p-3 flex items-center gap-3 text-xs ${
                  cod.pendingRemittances.count > 0 ? 'bg-amber-50 text-amber-900' : 'bg-slate-50 text-slate-600'
                }`}
              >
                {cod.pendingRemittances.count > 0 ? (
                  <AlertTriangle size={16} style={{ color: '#b7791f' }} />
                ) : (
                  <CheckCircle2 size={16} style={{ color: VIZ.status.good }} />
                )}
                <span>
                  {cod.pendingRemittances.count > 0 ? (
                    <>
                      <strong>{cod.pendingRemittances.count}</strong> phiếu nộp tiền chờ bưu cục xác nhận ·{' '}
                      <strong>{vnd(cod.pendingRemittances.amount)}</strong>
                    </>
                  ) : (
                    'Không có phiếu nộp tiền COD nào đang chờ xác nhận.'
                  )}
                </span>
              </div>
            </Card>
          </div>

          {/* ------------------------------------------------------------ Facilities + lanes */}
          <div className="grid grid-cols-1 xl:grid-cols-5 gap-5">
            <Card className="xl:col-span-3" title="Hiệu suất kho / bưu cục" subtitle="Sản lượng đi – đến trong kỳ, tồn kho hiện tại và tỷ lệ giao thành công" icon={<Building2 size={15} />}>
              {data.facilities.length === 0 ? (
                <EmptyState text="Chưa có đơn đi qua kho/bưu cục nào trong kỳ." />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="text-slate-500">
                      <tr className="border-b border-slate-100">
                        <th className="text-left font-medium py-2">Kho / bưu cục</th>
                        <th className="text-right font-medium">Đơn đi</th>
                        <th className="text-right font-medium">Đơn đến</th>
                        <th className="text-right font-medium">Tồn kho</th>
                        <th className="text-right font-medium">Giao TC</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-50 tabular-nums">
                      {data.facilities.map(f => (
                        <tr key={f.id} className="hover:bg-slate-50/70">
                          <td className="py-2.5">
                            <div className="font-semibold text-slate-800 truncate max-w-[260px]">{f.name}</div>
                            <div className="text-[10px] text-slate-400 font-mono">{f.code}</div>
                          </td>
                          <td className="text-right text-slate-700">{int(f.outbound)}</td>
                          <td className="text-right text-slate-700">{int(f.inbound)}</td>
                          <td className="text-right">
                            <span className={f.backlog > 0 ? 'font-semibold text-slate-900' : 'text-slate-400'}>{int(f.backlog)}</span>
                          </td>
                          <td className="text-right">
                            <RateBadge value={f.successRate} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>

            <Card className="xl:col-span-2" title="Tuyến hàng (lane) sản lượng cao" subtitle="Cặp kho gửi → kho phát nhiều đơn nhất" icon={<MapPinned size={15} />}>
              {data.lanes.length === 0 ? (
                <EmptyState text="Chưa có dữ liệu tuyến hàng trong kỳ." />
              ) : (
                <BarList
                  rows={data.lanes.map(l => ({
                    label: `${l.from} → ${l.to}`,
                    value: l.orders,
                    hint: `${vnd(l.revenue)} · giao TC ${percent(l.successRate)}`,
                  }))}
                  formatValue={v => `${int(v)} đơn`}
                />
              )}
            </Card>
          </div>

          {/* ------------------------------------------------------------ Demand heatmap + service mix */}
          <div className="grid grid-cols-1 xl:grid-cols-5 gap-5">
            <Card className="xl:col-span-3" title="Mật độ đơn theo giờ trong tuần" subtitle="Giúp bố trí ca lấy hàng, nhân sự kho và tài xế theo giờ cao điểm" icon={<Layers size={15} />}>
              <Heatmap matrix={data.heatmap} />
            </Card>
            <Card className="xl:col-span-2" title="Cơ cấu dịch vụ" subtitle="Số đơn và doanh thu theo gói dịch vụ" icon={<Boxes size={15} />}>
              {data.serviceMix.length === 0 ? (
                <EmptyState text="Chưa có đơn trong kỳ." />
              ) : (
                <ul className="space-y-4">
                  {data.serviceMix.map(s => {
                    const share = k.orders.value ? (s.orders / k.orders.value) * 100 : 0;
                    return (
                      <li key={s.code}>
                        <div className="flex items-baseline justify-between text-xs mb-1">
                          <span className="font-semibold text-slate-800">{s.name}</span>
                          <span className="text-slate-500 tabular-nums">
                            <strong className="text-slate-900">{int(s.orders)}</strong> đơn · {vnd(s.revenue)}
                          </span>
                        </div>
                        <div className="h-2 bg-slate-100 rounded-sm overflow-hidden">
                          <div className="h-full rounded-r" style={{ width: `${share}%`, background: VIZ.created }} />
                        </div>
                        <div className="text-[10px] text-slate-400 mt-0.5 tabular-nums">{Math.round(share)}% sản lượng</div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </Card>
          </div>

          {/* ------------------------------------------------------------ Drivers */}
          <Card title="Năng suất tài xế" subtitle="Xếp theo số đơn giao thành công trong kỳ" icon={<UserCheck size={15} />}>
            {data.topDrivers.length === 0 ? (
              <EmptyState text="Chưa có tài xế hoàn tất lượt giao hoặc chạy tuyến trong kỳ." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="text-slate-500">
                    <tr className="border-b border-slate-100">
                      <th className="text-left font-medium py-2 w-10">#</th>
                      <th className="text-left font-medium">Tài xế</th>
                      <th className="text-right font-medium">Giao TC</th>
                      <th className="text-right font-medium">Thất bại</th>
                      <th className="text-right font-medium">Tỷ lệ TC</th>
                      <th className="text-right font-medium">Số tuyến</th>
                      <th className="text-right font-medium">Quãng đường</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-50 tabular-nums">
                    {data.topDrivers.map((d, i) => (
                      <tr key={d.id} className="hover:bg-slate-50/70">
                        <td className="py-2.5 text-slate-400 font-semibold">{i + 1}</td>
                        <td>
                          <div className="flex items-center gap-2">
                            <span
                              className={`w-2 h-2 rounded-full ${d.online ? '' : 'bg-slate-300'}`}
                              style={d.online ? { background: VIZ.status.good } : undefined}
                              title={d.online ? 'Đang online' : 'Offline'}
                            />
                            <span className="font-semibold text-slate-800">{d.name}</span>
                            <span className="text-[10px] text-slate-400 font-mono">{d.code}</span>
                          </div>
                        </td>
                        <td className="text-right font-semibold text-slate-900">{int(d.delivered)}</td>
                        <td className="text-right text-slate-600">{int(d.failed)}</td>
                        <td className="text-right">
                          <RateBadge value={d.successRate} />
                        </td>
                        <td className="text-right text-slate-600">{int(d.routes)}</td>
                        <td className="text-right text-slate-600">{compact(d.distanceKm)} km</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <p className="text-[10px] text-slate-400 leading-relaxed">
            Ghi chú: chỉ số theo đơn tạo trong kỳ; “giao thành công / thất bại” trên biểu đồ xu hướng tính theo thời điểm sự kiện.
            Tỷ lệ thay đổi so với kỳ liền trước cùng độ dài; với các chỉ số tỷ lệ, chênh lệch hiển thị theo điểm phần trăm (đ%).
          </p>
        </div>
      ) : null}
    </div>
  );
};

export default ControlTowerTab;
