import type { ZaloPayQueryStatusData } from '../../../services/payment.service';

export interface ZaloPayRedirectInfo {
  appTransId: string;
  appId?: string;
  pmcId?: string;
  bankCode?: string;
  amount?: number;
  discountAmount?: number;
  status?: string;
  checksum?: string;
}

export type ZaloPayEvaluatedOutcome =
  | 'success'
  | 'processing'
  | 'failed'
  | 'expired'
  | 'unlinked';

export interface EvaluateZaloPayOptions {
  context?: 'result_page' | 'payment_modal';
  redirectStatus?: string;
  checksumValid?: boolean | null;
}

const SUB_CODE_MESSAGES: Record<number, string> = {
  [-54]: 'Giao dịch đã hết hạn thanh toán (mã -54). Vui lòng tạo giao dịch mới.',
  [-49]: 'Giao dịch đã bị hủy hoặc chưa được thực hiện trên ZaloPay (mã -49).',
  [-7032]: 'Giao dịch không hợp lệ hoặc đã quá thời gian chờ thanh toán (mã -7032).',
  [-993]: 'Hệ thống đang có lỗi, vui lòng thử lại sau (mã -993).',
  [-63]: 'Số dư ví ZaloPay không đủ để thanh toán (mã -63).',
  [-217]: 'Thẻ hoặc tài khoản ngân hàng bị từ chối / gặp lỗi kết nối (mã -217).',
  [-332]: 'Giao dịch không đáp ứng điều kiện chương trình khuyến mãi (mã -332).',
  [-333]: 'Giao dịch không đáp ứng điều kiện chương trình khuyến mãi (mã -333).',
  [-1330]: 'Tài khoản đã vượt hạn mức thanh toán trong ngày (mã -1330).',
  [-1331]: 'Tài khoản đã vượt hạn mức thanh toán trong ngày (mã -1331).',
  [-1332]: 'Tài khoản đã vượt hạn mức thanh toán trong ngày (mã -1332).',
  [-1333]: 'Tài khoản đã vượt hạn mức thanh toán trong ngày (mã -1333).',
  [-1340]: 'Tài khoản đã vượt hạn mức thanh toán trong tháng (mã -1340).',
  [-1341]: 'Tài khoản đã vượt hạn mức thanh toán trong tháng (mã -1341).',
  [-1342]: 'Tài khoản đã vượt hạn mức thanh toán trong tháng (mã -1342).',
  [-1343]: 'Tài khoản đã vượt hạn mức thanh toán trong tháng (mã -1343).',
  [-7202]: 'Token/thẻ thanh toán không hợp lệ hoặc bị từ chối (mã -7202).',
  [-7217]: 'Trạng thái thẻ/token không hợp lệ để thanh toán (mã -7217).',
  [-92]: 'Mã giao dịch (app_trans_id) không đúng định dạng (mã -92).',
  [-101]: 'Không tìm thấy giao dịch trên hệ thống ZaloPay (mã -101).',
  [-401]: 'Tham số yêu cầu gửi sang ZaloPay không hợp lệ (mã -401).',
  [-402]: 'Sai thông tin ứng dụng hoặc chữ ký xác thực MAC (mã -402).',
  [-429]: 'Vượt quá giới hạn tần suất gọi API ZaloPay (mã -429).',
  [-500]: 'Lỗi hệ thống từ cổng thanh toán ZaloPay (mã -500).',
  [-999]: 'Hệ thống ZaloPay đang bảo trì (mã -999).',
};

/**
 * Chuyển đổi mã lỗi chi tiết ZaloPay (sub_return_code hoặc redirect status âm)
 * sang thông báo tiếng Việt dễ hiểu, kèm fallback chuẩn "Thanh toán không thành công (mã ...)".
 */
export function getZaloPayFailureMessage(
  code?: number | string | null,
  fallbackMessage?: string | null
): string {
  const hasCode = code !== undefined && code !== null && String(code).trim() !== '';
  const numCode = hasCode ? Number(code) : NaN;
  const codeStr = hasCode ? String(code).trim() : '';

  if (!Number.isNaN(numCode) && SUB_CODE_MESSAGES[numCode]) {
    return SUB_CODE_MESSAGES[numCode];
  }

  const cleanFallback = typeof fallbackMessage === 'string' ? fallbackMessage.trim() : '';
  if (cleanFallback) {
    if (hasCode && !cleanFallback.includes(codeStr)) {
      return `${cleanFallback} (mã ${codeStr})`;
    }
    return cleanFallback;
  }

  return hasCode
    ? `Thanh toán không thành công (mã ${codeStr})`
    : 'Thanh toán không hoàn tất hoặc đã bị hủy.';
}

/**
 * Trích xuất các tham số ZaloPay gắn kèm trên Redirect URL.
 * Chỉ dùng để hiển thị sơ bộ và gửi lên backend xác minh checksum,
 * không dùng để ghi DB thay cho kết quả /v2/query.
 */
export function parseZaloPayRedirectParams(search: string): ZaloPayRedirectInfo {
  const params = new URLSearchParams(search);
  const appTransId =
    params.get('apptransid') ||
    params.get('app_trans_id') ||
    params.get('merchantTransCode') ||
    params.get('transId') ||
    '';

  const rawAmount = params.get('amount');
  const rawDiscount = params.get('discountamount');
  const parsedAmount =
    rawAmount !== null && rawAmount !== '' && !Number.isNaN(Number(rawAmount))
      ? Number(rawAmount)
      : undefined;
  const parsedDiscount =
    rawDiscount !== null && rawDiscount !== '' && !Number.isNaN(Number(rawDiscount))
      ? Number(rawDiscount)
      : undefined;

  return {
    appTransId,
    appId: params.get('appid') || undefined,
    pmcId: params.get('pmcid') || undefined,
    bankCode: params.get('bankcode') || undefined,
    amount: parsedAmount,
    discountAmount: parsedDiscount,
    status: params.get('status') ?? undefined,
    checksum: params.get('checksum') || undefined,
  };
}

export function isNegativeRedirectStatus(
  status?: string,
  checksumValid?: boolean | null
): boolean {
  if (!status || status.trim() === '') return false;
  if (checksumValid !== true) return false;
  const numericStatus = Number(status.trim());
  return !Number.isNaN(numericStatus) && numericStatus < 0;
}

export function isRedirectCancelledStatus(
  status?: string,
  checksumValid?: boolean | null
): boolean {
  if (!status || status.trim() === '') return false;
  if (checksumValid === false) return false;
  return status.trim() !== '1';
}

export function toRedirectQueryPayload(
  info: ZaloPayRedirectInfo
): Record<string, string> | undefined {
  const payload: Record<string, string> = {};
  if (info.appId !== undefined) payload.appid = info.appId;
  if (info.appTransId) payload.apptransid = info.appTransId;
  if (info.pmcId !== undefined) payload.pmcid = info.pmcId;
  if (info.bankCode !== undefined) payload.bankcode = info.bankCode;
  if (info.amount !== undefined) payload.amount = String(info.amount);
  if (info.discountAmount !== undefined) payload.discountamount = String(info.discountAmount);
  if (info.status !== undefined) payload.status = info.status;
  if (info.checksum !== undefined) payload.checksum = info.checksum;
  return Object.keys(payload).length > 0 ? payload : undefined;
}

/**
 * Đánh giá thống nhất kết quả tra cứu ZaloPay cho cả PaymentResultPage và ZaloPayPaymentModal.
 * - Chỉ returnCode === 3 mới là đang xử lý; returnCode === 2 luôn là thất bại ngay (kể cả nếu ZaloPay gửi is_processing=true).
 * - Khi redirect status âm và checksum hợp lệ trên result_page: hiển thị thất bại sớm không xoay chờ.
 */
export function evaluateZaloPayQueryStatus(
  data: ZaloPayQueryStatusData,
  options: EvaluateZaloPayOptions = {}
): ZaloPayEvaluatedOutcome {
  const context = options.context ?? 'result_page';
  const code = data.returnCode ?? data.return_code;
  const subCode = data.subReturnCode ?? data.sub_return_code;
  const localStatus = data.localTransaction?.transactionStatus;
  const isUnlinked = Boolean(data.needSupport || data.statusText === 'PAID_UNLINKED');

  if (isUnlinked) {
    return 'unlinked';
  }

  if (code === 1 || localStatus === 'SUCCESS') {
    return 'success';
  }

  if (code === 2) {
    if (context === 'payment_modal' && subCode === -54) {
      return 'expired';
    }
    return 'failed';
  }

  // Redirect status âm và checksum hợp lệ -> hiển thị thất bại sớm trên trang kết quả
  if (
    context === 'result_page' &&
    isNegativeRedirectStatus(options.redirectStatus, options.checksumValid)
  ) {
    return 'failed';
  }

  if (code === 3) {
    return 'processing';
  }

  if (
    context === 'result_page' &&
    isRedirectCancelledStatus(options.redirectStatus, options.checksumValid)
  ) {
    return 'failed';
  }

  if (localStatus === 'PENDING') {
    return 'processing';
  }

  if (localStatus === 'FAILED' || localStatus === 'CANCELLED') {
    return 'failed';
  }

  return 'processing';
}
