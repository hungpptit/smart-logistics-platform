/**
 * Pure helpers for the logistics control-tower dashboard.
 *
 * Everything here is side-effect free so it can be unit tested without a DB:
 * period resolution, Vietnam-time bucketing, pipeline stage mapping and the
 * delivery KPIs (success rate, on-time rate, lead time).
 */

export type TimeRange = 'today' | '7d' | '30d' | '90d' | 'year';
export type Bucket = 'hour' | 'day' | 'week' | 'month';

/** Vietnam has no DST, so a fixed +07:00 offset is exact. */
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface Period {
  timeRange: TimeRange;
  start: Date;
  end: Date;
  previousStart: Date;
  previousEnd: Date;
  bucket: Bucket;
}

export const TIME_RANGES: TimeRange[] = ['today', '7d', '30d', '90d', 'year'];

export function normalizeTimeRange(value: unknown): TimeRange {
  return TIME_RANGES.includes(value as TimeRange) ? (value as TimeRange) : '30d';
}

/** Midnight (Vietnam time) of the day containing `date`, as a UTC instant. */
export function startOfVnDay(date: Date): Date {
  const shifted = date.getTime() + VN_OFFSET_MS;
  return new Date(shifted - (shifted % DAY_MS) - VN_OFFSET_MS);
}

/**
 * Current period plus an equal-length previous period for deltas.
 * Day-based ranges are aligned to Vietnam midnight so buckets are whole days.
 */
export function resolvePeriod(timeRange: TimeRange, now: Date = new Date()): Period {
  const end = now;
  const today = startOfVnDay(now);
  let start: Date;
  let bucket: Bucket;

  switch (timeRange) {
    case 'today':
      start = today;
      bucket = 'hour';
      break;
    case '7d':
      start = new Date(today.getTime() - 6 * DAY_MS);
      bucket = 'day';
      break;
    case '90d':
      start = new Date(today.getTime() - 89 * DAY_MS);
      bucket = 'week';
      break;
    case 'year': {
      const vnNow = new Date(now.getTime() + VN_OFFSET_MS);
      start = new Date(Date.UTC(vnNow.getUTCFullYear(), 0, 1) - VN_OFFSET_MS);
      bucket = 'month';
      break;
    }
    case '30d':
    default:
      start = new Date(today.getTime() - 29 * DAY_MS);
      bucket = 'day';
  }

  const length = end.getTime() - start.getTime();
  return {
    timeRange,
    start,
    end,
    previousStart: new Date(start.getTime() - length),
    previousEnd: start,
    bucket,
  };
}

/** Day of week (0 = Monday … 6 = Sunday) and hour (0-23) in Vietnam time. */
export function vnWeekdayHour(date: Date): { weekday: number; hour: number } {
  const vn = new Date(date.getTime() + VN_OFFSET_MS);
  return { weekday: (vn.getUTCDay() + 6) % 7, hour: vn.getUTCHours() };
}

/** Stable bucket key (Vietnam time) for a timestamp. */
export function bucketKey(date: Date, bucket: Bucket): string {
  const vn = new Date(date.getTime() + VN_OFFSET_MS);
  const y = vn.getUTCFullYear();
  const m = String(vn.getUTCMonth() + 1).padStart(2, '0');
  const d = String(vn.getUTCDate()).padStart(2, '0');
  if (bucket === 'hour') return `${y}-${m}-${d}T${String(vn.getUTCHours()).padStart(2, '0')}`;
  if (bucket === 'month') return `${y}-${m}`;
  if (bucket === 'week') {
    // ISO-style week start (Monday) in Vietnam time.
    const weekday = (vn.getUTCDay() + 6) % 7;
    const monday = new Date(Date.UTC(y, vn.getUTCMonth(), vn.getUTCDate() - weekday));
    return `${monday.getUTCFullYear()}-${String(monday.getUTCMonth() + 1).padStart(2, '0')}-${String(monday.getUTCDate()).padStart(2, '0')}`;
  }
  return `${y}-${m}-${d}`;
}

export interface BucketSlot {
  key: string;
  label: string;
}

/** Ordered, gap-free list of buckets covering [start, end]. */
export function buildBuckets(period: Pick<Period, 'start' | 'end' | 'bucket'>): BucketSlot[] {
  const slots: BucketSlot[] = [];
  const seen = new Set<string>();
  const stepMs = period.bucket === 'hour' ? 60 * 60 * 1000 : DAY_MS;
  for (let t = period.start.getTime(); t <= period.end.getTime(); t += stepMs) {
    const date = new Date(t);
    const key = bucketKey(date, period.bucket);
    if (seen.has(key)) continue;
    seen.add(key);
    slots.push({ key, label: bucketLabel(key, period.bucket) });
  }
  return slots;
}

function bucketLabel(key: string, bucket: Bucket): string {
  if (bucket === 'hour') return `${key.slice(11, 13)}h`;
  if (bucket === 'month') return `T${Number(key.slice(5, 7))}`;
  const [, m, d] = key.split('-');
  return `${d}/${m}`;
}

// ---------------------------------------------------------------------------
// Order pipeline
// ---------------------------------------------------------------------------

export type PipelineStage =
  | 'AWAITING_PICKUP'
  | 'FIRST_MILE'
  | 'LINE_HAUL'
  | 'LAST_MILE'
  | 'DELIVERED'
  | 'FAILED'
  | 'RETURNS'
  | 'CANCELLED';

export const PIPELINE_STAGES: Array<{ key: PipelineStage; label: string; statuses: string[] }> = [
  { key: 'AWAITING_PICKUP', label: 'Chờ lấy hàng', statuses: ['CREATED', 'READY_FOR_PICKUP', 'PICKUP_ASSIGNED', 'PICKING'] },
  { key: 'FIRST_MILE', label: 'Nhập kho gốc', statuses: ['PICKED_UP', 'ARRIVED_ORIGIN_FACILITY', 'READY_FOR_DISPATCH'] },
  { key: 'LINE_HAUL', label: 'Trung chuyển', statuses: ['IN_TRANSIT', 'AT_HUB'] },
  { key: 'LAST_MILE', label: 'Đang giao', statuses: ['OUT_FOR_DELIVERY'] },
  { key: 'DELIVERED', label: 'Giao thành công', statuses: ['DELIVERED', 'COMPLETED'] },
  { key: 'FAILED', label: 'Giao / lấy thất bại', statuses: ['DELIVERY_FAILED', 'PICK_FAILED'] },
  { key: 'RETURNS', label: 'Hoàn hàng', statuses: ['RETURNING', 'RETURNED'] },
  { key: 'CANCELLED', label: 'Đã hủy', statuses: ['CANCELLED'] },
];

export const OPEN_STATUSES = PIPELINE_STAGES
  .filter(s => ['AWAITING_PICKUP', 'FIRST_MILE', 'LINE_HAUL', 'LAST_MILE'].includes(s.key))
  .flatMap(s => s.statuses);
export const DELIVERED_STATUSES = ['DELIVERED', 'COMPLETED'];
/** Orders that reached a terminal "not delivered" outcome (cancellations excluded). */
export const UNSUCCESSFUL_STATUSES = ['DELIVERY_FAILED', 'RETURNING', 'RETURNED'];

export function stageOf(status: string): PipelineStage {
  return PIPELINE_STAGES.find(s => s.statuses.includes(status))?.key ?? 'AWAITING_PICKUP';
}

// ---------------------------------------------------------------------------
// Delivery KPIs
// ---------------------------------------------------------------------------

export interface DeliveryInput {
  status: string;
  createdAt: Date;
  deliveredAt: Date | null;
  promisedAt: Date | null;
}

export interface DeliveryKpis {
  delivered: number;
  unsuccessful: number;
  /** delivered / (delivered + failed + returned); null when nothing finished. */
  successRate: number | null;
  /** Share of delivered orders with a promise date that arrived on or before it. */
  onTimeRate: number | null;
  onTimeMeasured: number;
  /** Mean hours from order creation to delivery; null when no delivery timestamps. */
  avgLeadTimeHours: number | null;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

export function computeDeliveryKpis(orders: DeliveryInput[]): DeliveryKpis {
  let delivered = 0;
  let unsuccessful = 0;
  let onTime = 0;
  let onTimeMeasured = 0;
  let leadSum = 0;
  let leadCount = 0;

  for (const o of orders) {
    if (DELIVERED_STATUSES.includes(o.status)) {
      delivered++;
      if (o.deliveredAt) {
        leadSum += (o.deliveredAt.getTime() - o.createdAt.getTime()) / 3_600_000;
        leadCount++;
        if (o.promisedAt) {
          onTimeMeasured++;
          if (o.deliveredAt.getTime() <= o.promisedAt.getTime()) onTime++;
        }
      }
    } else if (UNSUCCESSFUL_STATUSES.includes(o.status)) {
      unsuccessful++;
    }
  }

  const finished = delivered + unsuccessful;
  return {
    delivered,
    unsuccessful,
    successRate: finished > 0 ? round1((delivered / finished) * 100) : null,
    onTimeRate: onTimeMeasured > 0 ? round1((onTime / onTimeMeasured) * 100) : null,
    onTimeMeasured,
    avgLeadTimeHours: leadCount > 0 ? round1(leadSum / leadCount) : null,
  };
}

/** Percentage change, or null when there is no baseline to compare against. */
export function percentChange(current: number | null, previous: number | null): number | null {
  if (current === null || previous === null || previous === 0) return null;
  return round1(((current - previous) / previous) * 100);
}

export const FAILURE_REASON_LABELS: Record<string, string> = {
  RECIPIENT_UNAVAILABLE: 'Không liên lạc được người nhận',
  INCORRECT_ADDRESS: 'Sai / thiếu địa chỉ',
  RECIPIENT_REJECTED: 'Người nhận từ chối',
  FORCE_MAJEURE: 'Bất khả kháng (thời tiết, sự cố)',
  OTHER: 'Lý do khác',
};
