import 'package:flutter/material.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_styles.dart';
import '../../../core/utils/currency_formatter.dart';
import '../../../services/zalopay_sdk_service.dart';
import '../../../widgets/zalopay_payment_dialog.dart';
import '../utils/driver_payment_helper.dart';

class PickupCollectionDialogResult {
  final bool isFailureReported;
  final bool paidViaZaloPay;
  final double? actualShippingCollected;
  final String? shippingCollectionNote;
  final String? requestId;

  const PickupCollectionDialogResult({
    this.isFailureReported = false,
    this.paidViaZaloPay = false,
    this.actualShippingCollected,
    this.shippingCollectionNote,
    this.requestId,
  });
}

Future<PickupCollectionDialogResult?> showPickupCashCollectionDialog({
  required BuildContext context,
  String? orderId,
  required String orderCode,
  required double expectedShippingFee,
  bool isUnpaidPrepaidPlanA = false,
  ZaloPaySdkService? sdkService,
  CreateZaloPayOrderFn? createOrderFn,
  QueryZaloPayStatusFn? queryStatusFn,
  LaunchExternalUrlFn? launchUrlFn,
}) {
  return showDialog<PickupCollectionDialogResult>(
    context: context,
    barrierDismissible: false,
    builder: (_) => PickupCashCollectionDialog(
      orderId: orderId,
      orderCode: orderCode,
      expectedShippingFee: expectedShippingFee,
      isUnpaidPrepaidPlanA: isUnpaidPrepaidPlanA,
      sdkService: sdkService,
      createOrderFn: createOrderFn,
      queryStatusFn: queryStatusFn,
      launchUrlFn: launchUrlFn,
    ),
  );
}

class PickupCashCollectionDialog extends StatefulWidget {
  final String? orderId;
  final String orderCode;
  final double expectedShippingFee;
  final bool isUnpaidPrepaidPlanA;
  final ZaloPaySdkService? sdkService;
  final CreateZaloPayOrderFn? createOrderFn;
  final QueryZaloPayStatusFn? queryStatusFn;
  final LaunchExternalUrlFn? launchUrlFn;

  const PickupCashCollectionDialog({
    super.key,
    this.orderId,
    required this.orderCode,
    required this.expectedShippingFee,
    this.isUnpaidPrepaidPlanA = false,
    this.sdkService,
    this.createOrderFn,
    this.queryStatusFn,
    this.launchUrlFn,
  });

  @override
  State<PickupCashCollectionDialog> createState() =>
      _PickupCashCollectionDialogState();
}

class _PickupCashCollectionDialogState
    extends State<PickupCashCollectionDialog> {
  void _confirmCash() {
    Navigator.pop(
      context,
      PickupCollectionDialogResult(
        isFailureReported: false,
        actualShippingCollected: widget.expectedShippingFee,
        shippingCollectionNote: widget.isUnpaidPrepaidPlanA
            ? 'Thu tiền mặt cước vận chuyển thay thế lúc lấy hàng'
            : 'Thu tiền mặt cước vận chuyển tại điểm lấy',
        requestId: buildDriverStatusRequestId(widget.orderCode, 'PICKED_UP'),
      ),
    );
  }

  Future<void> _payWithZaloPayQr() async {
    final targetId = (widget.orderId != null && widget.orderId!.trim().isNotEmpty)
        ? widget.orderId!.trim()
        : widget.orderCode;
    final paid = await showZaloPayPaymentDialog(
      context: context,
      orderId: targetId,
      orderCode: widget.orderCode,
      transactionType: 'PREPAY_SHIPPING',
      initiatedBy: 'DRIVER_AT_PICKUP',
      qrOnlyMode: true,
      description: 'Thu cuoc van chuyen tai diem lay hang don ${widget.orderCode}',
      expectedAmount: widget.expectedShippingFee,
      sdkService: widget.sdkService,
      createOrderFn: widget.createOrderFn,
      queryStatusFn: widget.queryStatusFn,
      launchUrlFn: widget.launchUrlFn,
    );

    if (paid == true && mounted) {
      Navigator.pop(
        context,
        PickupCollectionDialogResult(
          paidViaZaloPay: true,
          requestId: buildDriverStatusRequestId(widget.orderCode, 'PICKED_UP'),
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    return Dialog(
      insetPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 16),
      backgroundColor: AppColors.pureWhite,
      shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedXl),
      child: SingleChildScrollView(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Container(
                    padding: const EdgeInsets.all(7),
                    decoration: BoxDecoration(
                      color: const Color(0xFFDCFCE7),
                      borderRadius: BorderRadius.circular(9),
                    ),
                    child: const Icon(
                      Icons.payments_outlined,
                      color: Color(0xFF15803D),
                      size: 19,
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text(
                          'Thu cước tại điểm lấy hàng',
                          style: TextStyle(
                            fontSize: 14.5,
                            fontWeight: FontWeight.bold,
                            color: AppColors.deepOnyx,
                          ),
                        ),
                        Text(
                          'Đơn ${widget.orderCode}',
                          style: const TextStyle(
                            fontSize: 11.5,
                            color: AppColors.logisticsRed,
                            fontWeight: FontWeight.bold,
                            fontFamily: 'monospace',
                          ),
                        ),
                      ],
                    ),
                  ),
                  IconButton(
                    icon: const Icon(Icons.close, color: AppColors.secondary, size: 20),
                    padding: const EdgeInsets.all(4),
                    constraints: const BoxConstraints(),
                    onPressed: () => Navigator.pop(context),
                  ),
                ],
              ),
              const SizedBox(height: 10),
              if (widget.isUnpaidPrepaidPlanA)
                Container(
                  width: double.infinity,
                  margin: const EdgeInsets.only(bottom: 10),
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  decoration: BoxDecoration(
                    color: const Color(0xFFFEF3C7),
                    borderRadius: BorderRadius.circular(8),
                    border: Border.all(color: const Color(0xFFF59E0B)),
                  ),
                  child: const Text(
                    'Đơn SENDER chọn trả trước (PREPAID) nhưng chưa thanh toán ZaloPay. Bạn có thể thu tiền mặt thay thế hoặc mở QR ZaloPay cho khách quét trực tiếp.',
                    style: TextStyle(
                      fontSize: 11,
                      color: Color(0xFF92400E),
                      height: 1.3,
                    ),
                  ),
                ),
              Container(
                width: double.infinity,
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
                decoration: BoxDecoration(
                  color: AppColors.cloudGray,
                  borderRadius: BorderRadius.circular(9),
                  border: Border.all(color: AppColors.surfaceContainerHighest),
                ),
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    const Text(
                      'Cước phải thu:',
                      style: TextStyle(
                        fontSize: 12.5,
                        fontWeight: FontWeight.w600,
                        color: AppColors.deepOnyx,
                      ),
                    ),
                    Text(
                      formatCurrency(widget.expectedShippingFee),
                      style: const TextStyle(
                        fontSize: 15,
                        fontWeight: FontWeight.w900,
                        color: Color(0xFF15803D),
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 14),
              SizedBox(
                width: double.infinity,
                child: ConstrainedBox(
                  constraints: const BoxConstraints(minHeight: 41),
                  child: ElevatedButton.icon(
                    onPressed: _confirmCash,
                    icon: const Icon(Icons.check_circle_outline, size: 17),
                    label: const Text(
                      'Thu tiền mặt & Lấy hàng',
                      textAlign: TextAlign.center,
                      style: TextStyle(fontWeight: FontWeight.bold, fontSize: 13),
                    ),
                    style: ElevatedButton.styleFrom(
                      backgroundColor: const Color(0xFF15803D),
                      foregroundColor: Colors.white,
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(9),
                      ),
                    ),
                  ),
                ),
              ),
              const SizedBox(height: 6),
              SizedBox(
                width: double.infinity,
                child: ConstrainedBox(
                  constraints: const BoxConstraints(minHeight: 41),
                  child: OutlinedButton.icon(
                    onPressed: _payWithZaloPayQr,
                    icon: const Icon(Icons.qr_code_2, size: 18),
                    label: const Text(
                      'Khách quét QR ZaloPay',
                      textAlign: TextAlign.center,
                      style: TextStyle(fontWeight: FontWeight.bold, fontSize: 13),
                    ),
                    style: OutlinedButton.styleFrom(
                      foregroundColor: const Color(0xFF0068FF),
                      side: const BorderSide(color: Color(0xFF0068FF), width: 1.3),
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(9),
                      ),
                    ),
                  ),
                ),
              ),
              const SizedBox(height: 6),
              SizedBox(
                width: double.infinity,
                child: ConstrainedBox(
                  constraints: const BoxConstraints(minHeight: 38),
                  child: OutlinedButton.icon(
                    onPressed: () {
                      Navigator.pop(
                        context,
                        const PickupCollectionDialogResult(
                          isFailureReported: true,
                        ),
                      );
                    },
                    icon: const Icon(
                      Icons.warning_amber_rounded,
                      size: 16,
                      color: AppColors.error,
                    ),
                    label: const Text(
                      'Người gửi không trả cước (Báo thất bại)',
                      textAlign: TextAlign.center,
                      style: TextStyle(
                        fontWeight: FontWeight.bold,
                        fontSize: 11.5,
                        color: AppColors.error,
                      ),
                    ),
                    style: OutlinedButton.styleFrom(
                      side: const BorderSide(color: AppColors.error),
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(9),
                      ),
                    ),
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
