import { TransactionStatus } from '@prisma/client';

/**
 * Tài liệu tham khảo mã lỗi chính thức ZaloPay v2:
 * https://docs.zalopay.vn/docs/developer-tools/knowledge-base/status-codes
 */
export const ZALOPAY_STATUS_CODES_DOC_URL =
  'https://docs.zalopay.vn/docs/developer-tools/knowledge-base/status-codes';

interface SubCodeMapping {
  status: TransactionStatus;
  message: string;
}

const SUB_RETURN_CODE_MAP: Record<number, SubCodeMapping> = {
  // Hết hạn / Khách hủy
  [-54]: {
    status: TransactionStatus.CANCELLED,
    message: 'Giao dịch đã hết hạn thanh toán (mã -54). Vui lòng tạo giao dịch mới.',
  },
  [-49]: {
    status: TransactionStatus.CANCELLED,
    message: 'Giao dịch đã bị hủy hoặc chưa được thực hiện trên ZaloPay (mã -49).',
  },
  [-7032]: {
    status: TransactionStatus.CANCELLED,
    message: 'Giao dịch không hợp lệ hoặc đã quá thời gian chờ thanh toán (mã -7032).',
  },

  // Lỗi phía cổng thanh toán ZaloPay (trang kết quả ZaloPay hiển thị: "Hệ thống đang có lỗi, vui lòng thử lại sau")
  [-993]: {
    status: TransactionStatus.FAILED,
    message: 'Hệ thống đang có lỗi, vui lòng thử lại sau (mã -993).',
  },

  // Số dư / Thẻ / Ngân hàng / Hạn mức / Khuyến mãi
  [-63]: {
    status: TransactionStatus.FAILED,
    message: 'Số dư ví ZaloPay không đủ để thanh toán (mã -63).',
  },
  [-217]: {
    status: TransactionStatus.FAILED,
    message: 'Thẻ hoặc tài khoản ngân hàng bị từ chối / gặp lỗi kết nối (mã -217).',
  },
  [-332]: {
    status: TransactionStatus.FAILED,
    message: 'Giao dịch không đáp ứng điều kiện chương trình khuyến mãi (mã -332).',
  },
  [-333]: {
    status: TransactionStatus.FAILED,
    message: 'Giao dịch không đáp ứng điều kiện chương trình khuyến mãi (mã -333).',
  },
  [-1330]: {
    status: TransactionStatus.FAILED,
    message: 'Tài khoản đã vượt hạn mức thanh toán trong ngày (mã -1330).',
  },
  [-1331]: {
    status: TransactionStatus.FAILED,
    message: 'Tài khoản đã vượt hạn mức thanh toán trong ngày (mã -1331).',
  },
  [-1332]: {
    status: TransactionStatus.FAILED,
    message: 'Tài khoản đã vượt hạn mức thanh toán trong ngày (mã -1332).',
  },
  [-1333]: {
    status: TransactionStatus.FAILED,
    message: 'Tài khoản đã vượt hạn mức thanh toán trong ngày (mã -1333).',
  },
  [-1340]: {
    status: TransactionStatus.FAILED,
    message: 'Tài khoản đã vượt hạn mức thanh toán trong tháng (mã -1340).',
  },
  [-1341]: {
    status: TransactionStatus.FAILED,
    message: 'Tài khoản đã vượt hạn mức thanh toán trong tháng (mã -1341).',
  },
  [-1342]: {
    status: TransactionStatus.FAILED,
    message: 'Tài khoản đã vượt hạn mức thanh toán trong tháng (mã -1342).',
  },
  [-1343]: {
    status: TransactionStatus.FAILED,
    message: 'Tài khoản đã vượt hạn mức thanh toán trong tháng (mã -1343).',
  },
  [-7202]: {
    status: TransactionStatus.FAILED,
    message: 'Token/thẻ thanh toán không hợp lệ hoặc bị từ chối (mã -7202).',
  },
  [-7217]: {
    status: TransactionStatus.FAILED,
    message: 'Trạng thái thẻ/token không hợp lệ để thanh toán (mã -7217).',
  },

  // Lỗi tham số / hệ thống ZaloPay
  [-92]: {
    status: TransactionStatus.FAILED,
    message: 'Mã giao dịch (app_trans_id) không đúng định dạng (mã -92).',
  },
  [-101]: {
    status: TransactionStatus.FAILED,
    message: 'Không tìm thấy giao dịch trên hệ thống ZaloPay (mã -101).',
  },
  [-401]: {
    status: TransactionStatus.FAILED,
    message: 'Tham số yêu cầu gửi sang ZaloPay không hợp lệ (mã -401).',
  },
  [-402]: {
    status: TransactionStatus.FAILED,
    message: 'Sai thông tin ứng dụng hoặc chữ ký xác thực MAC (mã -402).',
  },
  [-429]: {
    status: TransactionStatus.FAILED,
    message: 'Vượt quá giới hạn tần suất gọi API ZaloPay (mã -429).',
  },
  [-500]: {
    status: TransactionStatus.FAILED,
    message: 'Lỗi hệ thống từ cổng thanh toán ZaloPay (mã -500).',
  },
  [-999]: {
    status: TransactionStatus.FAILED,
    message: 'Hệ thống ZaloPay đang bảo trì (mã -999).',
  },
};

export interface ResolvedZaloPayFailure {
  transactionStatus: TransactionStatus;
  failureCode: string;
  failureMessage: string;
}

/**
 * Chuyển đổi mã sub_return_code (hoặc return_code) khi ZaloPay báo thất bại sang
 * trạng thái DB (FAILED / CANCELLED) và thông báo tiếng Việt dễ hiểu.
 */
export function resolveZaloPayFailure(
  subReturnCode?: number | string | null,
  gatewayMessage?: string | null,
  returnCode: number = 2
): ResolvedZaloPayFailure {
  const hasSubCode = subReturnCode !== undefined && subReturnCode !== null && subReturnCode !== '';
  const numericSubCode = hasSubCode ? Number(subReturnCode) : NaN;
  const codeStr = hasSubCode ? String(subReturnCode) : String(returnCode);

  if (!Number.isNaN(numericSubCode) && SUB_RETURN_CODE_MAP[numericSubCode]) {
    const mapped = SUB_RETURN_CODE_MAP[numericSubCode];
    return {
      transactionStatus: mapped.status,
      failureCode: codeStr,
      failureMessage: mapped.message,
    };
  }

  const cleanGatewayMsg = typeof gatewayMessage === 'string' ? gatewayMessage.trim() : '';
  const fallbackMessage = cleanGatewayMsg
    ? `${cleanGatewayMsg} (mã ${codeStr})`
    : `Thanh toán không thành công (mã ${codeStr})`;

  return {
    transactionStatus: TransactionStatus.FAILED,
    failureCode: codeStr,
    failureMessage: fallbackMessage,
  };
}
