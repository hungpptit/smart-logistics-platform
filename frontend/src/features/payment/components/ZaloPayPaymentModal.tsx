import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  ExternalLink,
  RefreshCw,
  CheckCircle2,
  XCircle,
  Clock,
  ShieldCheck,
} from 'lucide-react';
import { paymentService, type ZaloPayCreateOrderData } from '../../../services/payment.service';
import { formatVND } from '../../../lib/utils';
import { evaluateZaloPayQueryStatus, getZaloPayFailureMessage } from '../utils/zalopayStatus';

interface ZaloPayPaymentModalProps {
  isOpen: boolean;
  onClose: () => void;
  orderCode: string;
  orderId?: string;
  amount: number;
  createData: ZaloPayCreateOrderData | null;
  onPaymentSuccess: () => void;
  onRetryPayment?: () => void | Promise<void>;
}

export const ZaloPayPaymentModal: React.FC<ZaloPayPaymentModalProps> = ({
  isOpen,
  onClose,
  orderCode,
  orderId,
  amount,
  createData,
  onPaymentSuccess,
  onRetryPayment,
}) => {
  // Trạng thái: 'WAITING' | 'SUCCESS' | 'EXPIRED' | 'FAILED'
  const [paymentStatus, setPaymentStatus] = useState<'WAITING' | 'SUCCESS' | 'EXPIRED' | 'FAILED'>('WAITING');
  const [secondsRemaining, setSecondsRemaining] = useState<number>(300); // 5 phút = 300 giây
  const [isChecking, setIsChecking] = useState<boolean>(false);
  const [isRetrying, setIsRetrying] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<string>('Đang chờ bạn quét mã hoặc thanh toán trên ZaloPay...');

  const timerRef = useRef<any>(null);
  const pollRef = useRef<any>(null);
  const paymentStatusRef = useRef<'WAITING' | 'SUCCESS' | 'EXPIRED' | 'FAILED'>('WAITING');

  const updatePaymentStatus = (nextStatus: 'WAITING' | 'SUCCESS' | 'EXPIRED' | 'FAILED') => {
    paymentStatusRef.current = nextStatus;
    setPaymentStatus(nextStatus);
  };

  const merchantTransCode = createData?.merchantTransCode;

  // Kiểm tra trạng thái thanh toán từ backend
  const checkStatus = useCallback(async (showLoading: boolean = false) => {
    if (!merchantTransCode || paymentStatusRef.current !== 'WAITING') return;

    if (showLoading) setIsChecking(true);
    try {
      const res = await paymentService.queryZaloPayStatus(merchantTransCode);
      if (paymentStatusRef.current !== 'WAITING') return;

      const outcome = evaluateZaloPayQueryStatus(res, { context: 'payment_modal' });
      const returnCode = res.returnCode ?? res.return_code;
      const subCode = res.subReturnCode ?? res.sub_return_code;

      if (outcome === 'success') {
        updatePaymentStatus('SUCCESS');
        setStatusMessage('Thanh toán thành công! Hệ thống đã ghi nhận cước vận chuyển.');
        if (pollRef.current) clearInterval(pollRef.current);
        if (timerRef.current) clearInterval(timerRef.current);

        setTimeout(() => {
          onPaymentSuccess();
          onClose();
        }, 2500);
      } else if (outcome === 'expired') {
        updatePaymentStatus('EXPIRED');
        setStatusMessage(
          res.localTransaction?.failureMessage ||
            getZaloPayFailureMessage(
              subCode ?? -54,
              res.subReturnMessage || res.returnMessage || res.return_message
            )
        );
        if (pollRef.current) clearInterval(pollRef.current);
        if (timerRef.current) clearInterval(timerRef.current);
      } else if (outcome === 'failed') {
        // returnCode=2 -> hiện thất bại ngay với lý do rõ ràng, không xoay chờ
        updatePaymentStatus('FAILED');
        setStatusMessage(
          res.localTransaction?.failureMessage ||
            getZaloPayFailureMessage(
              subCode ?? (returnCode === 2 ? returnCode : undefined),
              res.subReturnMessage || res.returnMessage || res.return_message
            )
        );
        if (pollRef.current) clearInterval(pollRef.current);
        if (timerRef.current) clearInterval(timerRef.current);
      } else {
        // Chỉ return_code=3 / PENDING mới giữ WAITING
        setStatusMessage(
          res.returnMessage || res.return_message || 'Đang xác minh thanh toán với ZaloPay Gateway...'
        );
      }
    } catch (err: any) {
      const errStatus = err?.status;
      if (errStatus === 401) {
        if (pollRef.current) clearInterval(pollRef.current);
        if (timerRef.current) clearInterval(timerRef.current);
        updatePaymentStatus('EXPIRED');
        setStatusMessage('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại và kiểm tra trạng thái đơn.');
        return;
      }
      if (errStatus === 403 || errStatus === 404) {
        if (pollRef.current) clearInterval(pollRef.current);
        if (timerRef.current) clearInterval(timerRef.current);
        updatePaymentStatus('FAILED');
        setStatusMessage(
          err?.message || 'Không tìm thấy giao dịch hoặc bạn không có quyền tra cứu giao dịch này.'
        );
        return;
      }
      // Lỗi mạng tạm thời: giữ trạng thái WAITING, không báo failed
      console.warn('Query ZaloPay status error:', err.message);
    } finally {
      if (showLoading) setIsChecking(false);
    }
  }, [merchantTransCode, onClose, onPaymentSuccess]);

  useEffect(() => {
    if (!isOpen || !merchantTransCode) return;

    updatePaymentStatus('WAITING');
    setSecondsRemaining(300);
    setStatusMessage('Đang chờ bạn quét mã hoặc thanh toán trên ZaloPay...');

    // Đếm lùi 5 phút
    timerRef.current = setInterval(() => {
      setSecondsRemaining((prev) => {
        if (prev <= 1) {
          if (timerRef.current) clearInterval(timerRef.current);
          if (pollRef.current) clearInterval(pollRef.current);
          updatePaymentStatus('EXPIRED');
          setStatusMessage('Phiên thanh toán đã hết hạn (5 phút). Bạn có thể bấm tạo lại giao dịch mới.');
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    // Polling tự động mỗi 3 giây
    pollRef.current = setInterval(() => {
      void checkStatus(false);
    }, 3000);

    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [isOpen, merchantTransCode, checkStatus]);

  const handleRetry = async () => {
    setIsRetrying(true);
    try {
      if (onRetryPayment) {
        await onRetryPayment();
        return;
      }
      const targetOrder = orderId || orderCode;
      if (targetOrder) {
        const res = await paymentService.createZaloPayOrder({
          orderId: targetOrder,
          transactionType: 'PREPAY_SHIPPING',
        });
        if (res.data?.orderUrl) {
          window.open(res.data.orderUrl, '_blank', 'noopener,noreferrer');
        }
      }
    } catch (err: any) {
      setStatusMessage(err?.message || 'Không thể tạo phiên thanh toán mới. Vui lòng thử lại.');
    } finally {
      setIsRetrying(false);
    }
  };

  if (!isOpen) return null;

  const minutes = Math.floor(secondsRemaining / 60);
  const seconds = secondsRemaining % 60;
  const timeFormatted = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-fade-in">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden border border-gray-100 flex flex-col">
        {/* Header với thương hiệu ZaloPay */}
        <div className="p-5 bg-gradient-to-r from-[#0068FF] to-[#004bb5] text-white flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-white/20 flex items-center justify-center text-white font-black text-sm">
              Z
            </div>
            <div>
              <h3 className="font-bold text-base font-montserrat">Thanh Toán Qua ZaloPay</h3>
              <p className="text-xs text-blue-100">Cổng thanh toán điện tử ZaloPay Gateway</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-white/80 hover:text-white p-1 rounded-lg hover:bg-white/10 transition-colors cursor-pointer"
          >
            ✕
          </button>
        </div>

        {/* Content Body */}
        <div className="p-6 space-y-5 text-center">
          {paymentStatus === 'SUCCESS' ? (
            <div className="py-6 space-y-3">
              <div className="w-16 h-16 rounded-full bg-emerald-100 text-emerald-600 mx-auto flex items-center justify-center animate-bounce">
                <CheckCircle2 size={40} />
              </div>
              <h4 className="text-lg font-bold text-gray-900">Thanh Toán Thành Công!</h4>
              <p className="text-sm text-gray-600">
                Đơn hàng <span className="font-mono font-bold text-[#bc0100]">{orderCode}</span> đã được ghi nhận thanh toán cước.
              </p>
              <span className="text-xs text-gray-400 block">Đang tự động cập nhật trạng thái đơn hàng...</span>
            </div>
          ) : paymentStatus === 'EXPIRED' ? (
            <div className="py-6 space-y-3">
              <div className="w-16 h-16 rounded-full bg-amber-100 text-amber-600 mx-auto flex items-center justify-center">
                <Clock size={36} />
              </div>
              <h4 className="text-base font-bold text-gray-900">Hết Hạn Phiên Thanh Toán</h4>
              <p className="text-xs text-gray-500 max-w-xs mx-auto">
                {statusMessage || 'Phiên thanh toán đã hết hạn. Bạn có thể bấm "Thanh toán lại" để tạo giao dịch mới.'}
              </p>
            </div>
          ) : paymentStatus === 'FAILED' ? (
            <div className="py-6 space-y-3">
              <div className="w-16 h-16 rounded-full bg-rose-100 text-rose-600 mx-auto flex items-center justify-center">
                <XCircle size={36} />
              </div>
              <h4 className="text-base font-bold text-gray-900">Giao Dịch Thất Bại</h4>
              <p className="text-xs text-gray-500 max-w-xs mx-auto">{statusMessage}</p>
            </div>
          ) : (
            <>
              {/* Order amount summary */}
              <div className="bg-blue-50 p-4 rounded-xl border border-blue-100 space-y-1">
                <div className="text-xs text-blue-700">Đơn hàng cần thanh toán cước:</div>
                <div className="font-mono font-bold text-base text-gray-900">{orderCode}</div>
                <div className="text-2xl font-black text-[#bc0100] font-montserrat pt-1">
                  {formatVND(createData?.amount != null ? createData.amount : amount)}
                </div>
              </div>

              {/* Payment Link / App Button */}
              <div className="bg-gray-50 p-4 rounded-xl border border-gray-200 space-y-3">
                <div className="flex items-center justify-center gap-2 text-xs font-semibold text-gray-700">
                  <ExternalLink size={16} className="text-[#0068FF]" />
                  <span>Mở cổng thanh toán ZaloPay Gateway</span>
                </div>

                {createData?.orderUrl && (
                  <a
                    href={createData.orderUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-full inline-flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-[#0068FF] hover:bg-[#0052cc] text-white font-bold text-sm shadow-md transition-all cursor-pointer"
                  >
                    <span>Mở trang thanh toán ZaloPay</span>
                    <ExternalLink size={16} />
                  </a>
                )}

                <div className="text-[11px] text-gray-500">
                  Mã giao dịch: <span className="font-mono font-semibold text-gray-800">{merchantTransCode}</span>
                </div>
              </div>

              {/* Countdown timer & Polling status */}
              <div className="space-y-2 pt-1">
                <div className="flex items-center justify-center gap-2 text-xs font-semibold text-gray-600">
                  <Clock size={14} className="text-amber-500" />
                  <span>Thời gian còn lại:</span>
                  <span className="font-mono font-bold text-sm text-amber-600 bg-amber-50 px-2 py-0.5 rounded border border-amber-200">
                    {timeFormatted}
                  </span>
                </div>

                <div className="flex items-center justify-center gap-2 text-xs text-gray-500">
                  <RefreshCw size={13} className="animate-spin text-[#0068FF]" />
                  <span>{statusMessage}</span>
                </div>
              </div>
            </>
          )}
        </div>

        {/* Footer Actions */}
        <div className="p-4 bg-gray-50 border-t border-gray-200 flex items-center justify-between shrink-0">
          <button
            onClick={onClose}
            className="px-4 py-2 text-sm font-semibold text-gray-600 bg-white border border-gray-300 rounded-lg hover:bg-gray-100 cursor-pointer"
          >
            Đóng
          </button>

          {(paymentStatus === 'FAILED' || paymentStatus === 'EXPIRED') && (
            <button
              onClick={handleRetry}
              disabled={isRetrying}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-bold text-white bg-[#0068FF] hover:bg-[#0052cc] rounded-lg transition-colors cursor-pointer shadow-sm disabled:opacity-50"
            >
              <RefreshCw size={14} className={isRetrying ? 'animate-spin' : ''} />
              <span>{isRetrying ? 'Đang tạo lại...' : 'Thanh toán lại'}</span>
            </button>
          )}

          {paymentStatus === 'WAITING' && (
            <button
              onClick={() => checkStatus(true)}
              disabled={isChecking}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg transition-colors cursor-pointer shadow-sm disabled:opacity-50"
            >
              {isChecking ? (
                <>
                  <RefreshCw size={14} className="animate-spin" />
                  <span>Đang kiểm tra...</span>
                </>
              ) : (
                <>
                  <ShieldCheck size={16} />
                  <span>Tôi đã thanh toán</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default ZaloPayPaymentModal;
