import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  CheckCircle2,
  XCircle,
  Clock,
  RefreshCw,
  Home,
  Package,
  ShieldCheck,
  AlertTriangle,
} from 'lucide-react';
import { paymentService, type ZaloPayQueryStatusData } from '../../../services/payment.service';
import { formatVND, formatVietnamDateTime } from '../../../lib/utils';
import {
  parseZaloPayRedirectParams,
  toRedirectQueryPayload,
  evaluateZaloPayQueryStatus,
  getZaloPayFailureMessage,
  isNegativeRedirectStatus,
  type ZaloPayRedirectInfo,
} from '../utils/zalopayStatus';

interface PaymentResultPageProps {
  onGoHome?: () => void;
  onGoDashboard?: () => void;
}

type PaymentResultState = 'verifying' | 'success' | 'failed' | 'timeout' | 'unlinked';

const POLL_INTERVAL_MS = 2500;
const MAX_VERIFY_DURATION_MS = 60000;

export const PaymentResultPage: React.FC<PaymentResultPageProps> = ({
  onGoHome,
  onGoDashboard,
}) => {
  const [redirectInfo] = useState<ZaloPayRedirectInfo>(() =>
    parseZaloPayRedirectParams(typeof window !== 'undefined' ? window.location.search : '')
  );
  const appTransId = redirectInfo.appTransId;

  const [resultState, setResultState] = useState<PaymentResultState>(() =>
    appTransId ? 'verifying' : 'failed'
  );
  const [statusData, setStatusData] = useState<ZaloPayQueryStatusData | null>(null);
  const [error, setError] = useState<string | null>(() =>
    appTransId ? null : 'Không tìm thấy thông tin mã giao dịch (apptransid) trong đường dẫn.'
  );
  const [isRetryingPayment, setIsRetryingPayment] = useState<boolean>(false);
  const [retryError, setRetryError] = useState<string | null>(null);

  const pollTimerRef = useRef<number | null>(null);
  const pollStartedAtRef = useRef<number>(Date.now());
  const verificationRunIdRef = useRef<number>(0);

  const clearPollTimer = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const startVerification = useCallback(() => {
    if (!appTransId) {
      setResultState('failed');
      setError('Không tìm thấy thông tin mã giao dịch (apptransid) trong đường dẫn.');
      return;
    }

    clearPollTimer();
    const currentRunId = ++verificationRunIdRef.current;
    pollStartedAtRef.current = Date.now();
    setResultState('verifying');
    setError(null);

    const redirectPayload = toRedirectQueryPayload(redirectInfo);

    const pollOnce = async () => {
      if (currentRunId !== verificationRunIdRef.current) return;

      try {
        const data = await paymentService.queryZaloPayStatus(appTransId, redirectPayload);
        if (currentRunId !== verificationRunIdRef.current) return;

        setStatusData(data);
        const outcome = evaluateZaloPayQueryStatus(data, {
          context: 'result_page',
          redirectStatus: redirectInfo.status,
          checksumValid: data.redirectVerification?.checksumValid,
        });

        if (outcome === 'success') {
          setResultState('success');
          return;
        }

        if (outcome === 'failed') {
          setResultState('failed');
          return;
        }

        if (outcome === 'unlinked') {
          setResultState('unlinked');
          return;
        }

        // outcome === 'processing': giữ verifying và poll lại mỗi 2.5s tối đa 60s
        if (Date.now() - pollStartedAtRef.current >= MAX_VERIFY_DURATION_MS) {
          setResultState('timeout');
          return;
        }

        pollTimerRef.current = window.setTimeout(pollOnce, POLL_INTERVAL_MS);
      } catch (err: any) {
        if (currentRunId !== verificationRunIdRef.current) return;

        const errStatus = err?.status;
        const errMsg = err?.message || 'Không thể tra cứu trạng thái giao dịch từ ZaloPay';

        // Lỗi phân quyền / chưa đăng nhập (401/403): dừng polling ngay, không treo spinner 60s
        if (errStatus === 401) {
          setError('Phiên đăng nhập đã hết hạn hoặc bạn chưa đăng nhập. Vui lòng đăng nhập lại rồi bấm "Kiểm tra lại".');
          setResultState('unlinked');
          return;
        }

        if (errStatus === 403) {
          setError(errMsg || 'Bạn không có quyền tra cứu giao dịch này.');
          setResultState('failed');
          return;
        }

        const isNotFound =
          errStatus === 404 ||
          errMsg.toLowerCase().includes('không tìm thấy') ||
          errMsg.toLowerCase().includes('not found') ||
          errMsg.toLowerCase().includes('404');

        if (isNotFound) {
          setError(errMsg);
          setResultState('unlinked');
          return;
        }

        // Lỗi mạng tạm thời (5xx / network): tiếp tục thử lại cho đến hết 60s
        if (Date.now() - pollStartedAtRef.current >= MAX_VERIFY_DURATION_MS) {
          setError(errMsg);
          setResultState('timeout');
          return;
        }

        pollTimerRef.current = window.setTimeout(pollOnce, POLL_INTERVAL_MS);
      }
    };

    void pollOnce();
  }, [appTransId, clearPollTimer, redirectInfo]);

  useEffect(() => {
    if (!appTransId) return;
    startVerification();
    return () => {
      verificationRunIdRef.current += 1;
      clearPollTimer();
    };
  }, [appTransId, clearPollTimer, startVerification]);

  const zpTransId = statusData?.zpTransId || statusData?.zp_trans_id;
  const subReturnCode = statusData?.subReturnCode ?? statusData?.sub_return_code;
  const returnCode = statusData?.returnCode ?? statusData?.return_code;
  const checksumStatus = statusData?.redirectVerification;
  const negativeRedirectCode = isNegativeRedirectStatus(
    redirectInfo.status,
    checksumStatus?.checksumValid
  )
    ? redirectInfo.status
    : undefined;

  const failureReason =
    error ||
    statusData?.localTransaction?.failureMessage ||
    getZaloPayFailureMessage(
      subReturnCode ?? negativeRedirectCode ?? (returnCode === 2 ? returnCode : undefined),
      statusData?.subReturnMessage || statusData?.returnMessage || statusData?.return_message
    );

  const transactionTime =
    statusData?.serverTime || statusData?.server_time || statusData?.localTransaction?.paidAt;
  const displayAmount = statusData?.amount ?? redirectInfo.amount;
  const displayDiscount = statusData?.discountAmount ?? redirectInfo.discountAmount;

  const retryOrderCode = statusData?.localTransaction?.orderCode;
  const retryTransactionType =
    statusData?.localTransaction?.transactionType || 'PREPAY_SHIPPING';

  const handleRetryPayment = async () => {
    if (!retryOrderCode || retryOrderCode === 'CHƯA_GẮN_ĐƠN') {
      if (onGoDashboard) {
        onGoDashboard();
      } else {
        window.location.href = '/';
      }
      return;
    }

    setIsRetryingPayment(true);
    setRetryError(null);
    try {
      const res = await paymentService.createZaloPayOrder({
        orderId: retryOrderCode,
        transactionType: retryTransactionType,
      });
      if (res.data?.orderUrl) {
        window.location.href = res.data.orderUrl;
        return;
      }
      setRetryError('Không nhận được liên kết thanh toán mới từ ZaloPay.');
    } catch (err: any) {
      setRetryError(err?.message || 'Không thể tạo phiên thanh toán mới. Vui lòng thử lại từ danh sách đơn hàng.');
    } finally {
      setIsRetryingPayment(false);
    }
  };

  const isVerifying = resultState === 'verifying';
  const isSuccess = resultState === 'success';
  const isTimeoutOrUnlinked = resultState === 'timeout' || resultState === 'unlinked';

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4 font-montserrat">
      <div className="bg-white rounded-3xl shadow-xl max-w-lg w-full border border-gray-100 overflow-hidden animate-fade-in">
        {/* Header */}
        <div
          className={`p-6 text-white text-center transition-colors ${
            isSuccess
              ? 'bg-gradient-to-b from-emerald-600 to-emerald-700'
              : isVerifying
              ? 'bg-gradient-to-b from-[#0068FF] to-[#004bb5]'
              : isTimeoutOrUnlinked
              ? 'bg-gradient-to-b from-amber-500 to-amber-600'
              : 'bg-gradient-to-b from-rose-600 to-rose-700'
          }`}
        >
          <div className="w-20 h-20 rounded-full bg-white/20 mx-auto flex items-center justify-center mb-3 backdrop-blur-md">
            {isVerifying ? (
              <RefreshCw size={36} className="animate-spin text-white" />
            ) : isSuccess ? (
              <CheckCircle2 size={44} className="text-white" />
            ) : isTimeoutOrUnlinked ? (
              <Clock size={40} className="text-white" />
            ) : (
              <XCircle size={44} className="text-white" />
            )}
          </div>

          <h2 className="text-2xl font-black tracking-tight">
            {isVerifying
              ? 'Đang xác minh thanh toán...'
              : isSuccess
              ? 'Thanh Toán Thành Công!'
              : resultState === 'timeout'
              ? 'Đang xử lý, vui lòng kiểm tra lại sau'
              : resultState === 'unlinked'
              ? 'Đang Xác Minh Giao Dịch'
              : 'Thanh Toán Thất Bại'}
          </h2>

          <p className="text-xs text-white/85 mt-1 max-w-sm mx-auto">
            {isVerifying
              ? 'Hệ thống đang xác thực kết quả giao dịch với máy chủ ZaloPay Gateway...'
              : isSuccess
              ? 'Giao dịch thanh toán cước vận chuyển đã được xác nhận thành công.'
              : resultState === 'timeout'
              ? 'Quá 60 giây chờ xác nhận từ cổng thanh toán. Giao dịch có thể vẫn đang được xử lý, vui lòng bấm kiểm tra lại.'
              : resultState === 'unlinked'
              ? statusData?.supportMessage ||
                error ||
                `Đang xác minh giao dịch, vui lòng kiểm tra lại hoặc liên hệ hỗ trợ kèm mã ${appTransId || 'giao dịch'}.`
              : failureReason}
          </p>
        </div>

        {/* Content Details */}
        <div className="p-6 space-y-4">
          {(appTransId || displayAmount !== undefined) && (
            <div className="bg-gray-50 rounded-2xl p-4 border border-gray-200 text-sm space-y-2.5">
              {appTransId && (
                <div className="flex justify-between items-center py-1 border-b border-gray-200">
                  <span className="text-gray-500 text-xs">Mã giao dịch (AppTransId):</span>
                  <span className="font-mono font-bold text-gray-900 text-xs">{appTransId}</span>
                </div>
              )}

              {displayAmount !== undefined && (
                <div className="flex justify-between items-center py-1 border-b border-gray-200">
                  <span className="text-gray-500 text-xs">
                    {statusData?.amount !== undefined ? 'Số tiền thanh toán:' : 'Số tiền (sơ bộ từ redirect):'}
                  </span>
                  <span className="font-extrabold text-base text-[#bc0100]">
                    {formatVND(displayAmount)}
                  </span>
                </div>
              )}

              {displayDiscount !== undefined && displayDiscount > 0 && (
                <div className="flex justify-between items-center py-1 border-b border-gray-200">
                  <span className="text-gray-500 text-xs">Giảm giá:</span>
                  <span className="font-semibold text-xs text-emerald-700">
                    -{formatVND(displayDiscount)}
                  </span>
                </div>
              )}

              {zpTransId ? (
                <div className="flex justify-between items-center py-1 border-b border-gray-200">
                  <span className="text-gray-500 text-xs">Mã giao dịch ZaloPay:</span>
                  <span className="font-mono text-xs text-gray-700">{zpTransId}</span>
                </div>
              ) : null}

              {redirectInfo.status !== undefined && (
                <div className="flex justify-between items-center py-1 border-b border-gray-200">
                  <span className="text-gray-500 text-xs">Trạng thái redirect sơ bộ:</span>
                  <span className="text-xs font-medium text-gray-700">
                    {redirectInfo.status === '1'
                      ? 'Hoàn tất trên cổng (status=1)'
                      : `Chưa hoàn tất (status=${redirectInfo.status})`}
                  </span>
                </div>
              )}

              {checksumStatus?.hasChecksum && (
                <div className="flex justify-between items-center py-1 border-b border-gray-200">
                  <span className="text-gray-500 text-xs">Xác thực checksum redirect:</span>
                  {checksumStatus.checksumValid ? (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                      <ShieldCheck size={14} />
                      <span>Hợp lệ (key2)</span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700">
                      <AlertTriangle size={14} />
                      <span>Không khớp — chỉ tin kết quả query</span>
                    </span>
                  )}
                </div>
              )}

              {transactionTime && (
                <div className="flex justify-between items-center py-1">
                  <span className="text-gray-500 text-xs">Thời gian giao dịch:</span>
                  <span className="text-xs text-gray-600">
                    {formatVietnamDateTime(new Date(transactionTime))}
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Action Buttons */}
          <div className="pt-2 flex flex-col gap-2.5">
            {resultState === 'failed' && (
              <>
                {retryError && (
                  <p className="text-xs text-rose-600 text-center font-medium">{retryError}</p>
                )}
                <button
                  onClick={handleRetryPayment}
                  disabled={isRetryingPayment}
                  className="w-full py-3 px-4 rounded-xl font-bold text-sm bg-[#0068FF] hover:bg-[#0052cc] text-white shadow-md flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-60"
                >
                  <RefreshCw size={16} className={isRetryingPayment ? 'animate-spin' : ''} />
                  <span>{isRetryingPayment ? 'Đang tạo liên kết...' : 'Thanh toán lại'}</span>
                </button>
              </>
            )}

            {isTimeoutOrUnlinked && appTransId && (
              <button
                onClick={startVerification}
                className="w-full py-3 px-4 rounded-xl font-bold text-sm bg-amber-500 hover:bg-amber-600 text-white shadow-md flex items-center justify-center gap-2 transition-all cursor-pointer"
              >
                <RefreshCw size={16} />
                <span>Kiểm tra lại</span>
              </button>
            )}

            <button
              onClick={() => {
                if (onGoDashboard) {
                  onGoDashboard();
                } else {
                  window.location.href = '/';
                }
              }}
              className="w-full py-3 px-4 rounded-xl font-bold text-sm bg-[#161D25] hover:bg-black text-white shadow-md flex items-center justify-center gap-2 transition-all cursor-pointer"
            >
              <Package size={16} />
              <span>Xem danh sách đơn hàng</span>
            </button>

            <button
              onClick={() => {
                if (onGoHome) {
                  onGoHome();
                } else {
                  window.location.href = '/';
                }
              }}
              className="w-full py-2.5 px-4 rounded-xl font-semibold text-xs text-gray-600 hover:bg-gray-100 flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <Home size={14} />
              <span>Về trang chủ</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default PaymentResultPage;
