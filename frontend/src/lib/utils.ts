import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/**
 * Định dạng tiền tệ VND chuẩn: nhận number hoặc chuỗi Decimal từ backend (VD: "22000", "22000.00", 22000)
 * Chuyển bằng Number(value) (KHÔNG replace dấu chấm), làm tròn và hiển thị theo locale 'vi-VN' (VD: 22.000 đ).
 */
export function formatVND(amount: number | string | null | undefined): string {
  if (amount === null || amount === undefined || amount === '') return '0 đ';
  const numVal = typeof amount === 'number' ? amount : Number(amount);
  if (isNaN(numVal)) return '0 đ';
  const rounded = Math.round(numVal);
  return new Intl.NumberFormat('vi-VN').format(rounded) + ' đ';
}

/**
 * Giữ formatCurrency alias về formatVND để tương thích
 */
export const formatCurrency = formatVND;

/**
 * Chuyển đổi giá trị người dùng nhập từ ô input (hỗ trợ nhập 750.000, 750,000 hoặc 750000) thành số nguyên dương (750000).
 */
export function parseCurrencyInput(input: string | number | null | undefined): number {
  if (input === null || input === undefined || input === '') return 0;
  if (typeof input === 'number') return Math.max(0, Math.round(input));
  // Loại bỏ khoảng trắng và các ký tự phân cách hàng nghìn (dấu chấm, dấu phẩy, chữ đ)
  const cleaned = String(input).trim().replace(/[^\d]/g, '');
  const parsed = parseInt(cleaned, 10);
  return isNaN(parsed) ? 0 : Math.max(0, parsed);
}

export function formatVietnamDateTime(date: string | Date | null | undefined): string {
  if (!date) return '-';
  const d = new Date(date);
  if (isNaN(d.getTime())) return '-';
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(d);
}

export function formatVietnamDate(date: string | Date | null | undefined): string {
  if (!date) return '-';
  const d = new Date(date);
  if (isNaN(d.getTime())) return '-';
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(d);
}

/** Strip spaces, dots, dashes and parentheses from a phone number (e.g. "090 123-4567" → "0901234567"). */
export function normalizePhone(phone: string | null | undefined): string {
  return (phone || '').replace(/[\s.()-]/g, '');
}
