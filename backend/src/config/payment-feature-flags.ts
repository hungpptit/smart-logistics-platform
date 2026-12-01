/**
 * Cờ cấu hình phía Server cho luồng thu tiền tài xế (Phase A.2 / B2).
 *
 * Mặc định TẮT (`false`) ở production để tương thích app tài xế bản cũ:
 * khi app cũ chưa truyền số tiền thực thu, hệ thống dùng `AUTO_FALLBACK` (kèm cảnh báo).
 * Chỉ bật (`ENABLE_STRICT_DRIVER_CASH_COLLECTION=true`) sau khi Mobile B2 đã phát hành rộng rãi.
 */
export function isStrictDriverCashCollectionEnabled(): boolean {
  return process.env.ENABLE_STRICT_DRIVER_CASH_COLLECTION === 'true';
}
