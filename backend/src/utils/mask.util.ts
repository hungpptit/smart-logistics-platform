/**
 * Che thông tin đăng nhập (username / password) trong URL kết nối (ví dụ: amqps://***@armadillo.rmq.cloudamqp.com)
 */
export const maskUrlCredentials = (rawUrl: string): string => {
  if (!rawUrl) return '';
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username || parsed.password) {
      return `${parsed.protocol}//***@${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}${parsed.search}`;
    }
    return rawUrl;
  } catch {
    return rawUrl.replace(/\/\/[^@\s]+@/g, '//***@');
  }
};

/**
 * Xóa thông tin nhạy cảm trong error message (nếu có chứa URL dạng user:pass@host)
 */
export const sanitizeLogMessage = (message: string): string => {
  if (!message) return '';
  return message.replace(/\/\/[^@\s]+@/g, '//***@');
};

/**
 * Che số điện thoại cho các API công khai (VD: 0981000001 → 098****001).
 * Giữ 3 số đầu + 3 số cuối để người dùng vẫn đối chiếu được.
 */
export const maskPhone = (phone?: string | null): string => {
  if (!phone) return '';
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 7) return '***';
  return `${digits.slice(0, 3)}${'*'.repeat(digits.length - 6)}${digits.slice(-3)}`;
};

/**
 * Làm tròn toạ độ về 3 chữ số thập phân (~110m) để không lộ vị trí chính xác
 * nhà người gửi/nhận trên trang tra cứu công khai.
 */
export const coarsenCoordinate = (value: number): number => Math.round(value * 1000) / 1000;
