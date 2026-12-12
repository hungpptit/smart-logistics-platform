const nf = new Intl.NumberFormat('vi-VN');

/** 1.284 · 12,9 N · 4,2 Tr · 1,3 Tỷ */
export function compact(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  const abs = Math.abs(n);
  const fmt = (v: number) => nf.format(Math.round(v * 10) / 10);
  if (abs >= 1e9) return `${fmt(n / 1e9)} Tỷ`;
  if (abs >= 1e6) return `${fmt(n / 1e6)} Tr`;
  if (abs >= 1e4) return `${fmt(n / 1e3)} N`;
  return fmt(n);
}

export const int = (n: number | null | undefined) =>
  n === null || n === undefined ? '—' : nf.format(Math.round(n));

export const vnd = (n: number | null | undefined) => (n === null || n === undefined ? '—' : `${compact(n)} đ`);

export const percent = (n: number | null | undefined) =>
  n === null || n === undefined ? '—' : `${nf.format(n)}%`;

/** Lead time: under 48h in hours, otherwise in days. */
export function duration(hours: number | null | undefined): string {
  if (hours === null || hours === undefined) return '—';
  if (hours < 1) return `${Math.round(hours * 60)} phút`;
  if (hours < 48) return `${nf.format(Math.round(hours * 10) / 10)} giờ`;
  return `${nf.format(Math.round((hours / 24) * 10) / 10)} ngày`;
}

export const dateTime = (iso: string) =>
  new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
  }).format(new Date(iso));

export const date = (iso: string) =>
  new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit', year: 'numeric' }).format(
    new Date(iso)
  );

export const ORDER_STATUS_LABELS: Record<string, string> = {
  CREATED: 'Mới tạo',
  READY_FOR_PICKUP: 'Chờ lấy',
  PICKUP_ASSIGNED: 'Đã gán lấy',
  PICKING: 'Đang lấy',
  PICKED_UP: 'Đã lấy',
  ARRIVED_ORIGIN_FACILITY: 'Tại kho gốc',
  READY_FOR_DISPATCH: 'Chờ xuất kho',
  IN_TRANSIT: 'Trung chuyển',
  AT_HUB: 'Tại hub',
  OUT_FOR_DELIVERY: 'Đang giao',
};

/** Clean "nice" axis maximum: 1, 2, 5 × 10^n. */
export function niceMax(value: number): number {
  if (value <= 0) return 4;
  const exp = Math.pow(10, Math.floor(Math.log10(value)));
  const f = value / exp;
  const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10;
  return Math.max(nice * exp, 4);
}
