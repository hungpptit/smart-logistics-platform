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
