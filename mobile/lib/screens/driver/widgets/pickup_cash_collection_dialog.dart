import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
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
  late final TextEditingController _amountController;
  final TextEditingController _noteController = TextEditingController();
  String? _validationError;

  @override
  void initState() {
    super.initState();
    _amountController = TextEditingController(
      text: widget.expectedShippingFee.round().toString(),
    );
  }

  @override
  void dispose() {
    _amountController.dispose();
    _noteController.dispose();
    super.dispose();
  }

  double? get _parsedAmount {
    final cleaned = _amountController.text.replaceAll(RegExp(r'[^0-9.]'), '');
    if (cleaned.isEmpty) return null;
    return double.tryParse(cleaned);
  }

  bool get _hasDifference {
    final actual = _parsedAmount;
    if (actual == null) return false;
    return (actual.round() - widget.expectedShippingFee.round()).abs() > 0;
  }

  void _confirmCash() {
    final actual = _parsedAmount;
    if (actual == null || actual < 0) {
      setState(() => _validationError = 'Vui lòng nhập số tiền cước hợp lệ.');
      return;
    }

    final note = _noteController.text.trim();
    if (_hasDifference && note.isEmpty) {
      setState(() {
        _validationError =
            'Số tiền thu lệch cước kỳ vọng — bắt buộc nhập ghi chú giải trình.';
      });
      return;
    }

    Navigator.pop(
      context,
      PickupCollectionDialogResult(
        isFailureReported: false,
        actualShippingCollected: actual,
        shippingCollectionNote: note.isNotEmpty
            ? note
            : (widget.isUnpaidPrepaidPlanA
                ? 'Thu tiền mặt cước vận chuyển thay thế lúc lấy hàng'
                : 'Thu tiền mặt cước vận chuyển tại điểm lấy'),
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
      insetPadding: const EdgeInsets.symmetric(horizontal: 18, vertical: 24),
      backgroundColor: AppColors.pureWhite,
      shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedXl),
      child: SingleChildScrollView(
        child: Padding(
          padding: const EdgeInsets.all(20.0),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Container(
                    padding: const EdgeInsets.all(8),
                    decoration: BoxDecoration(
                      color: const Color(0xFFDCFCE7),
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: const Icon(
                      Icons.payments_outlined,
                      color: Color(0xFF15803D),
                      size: 22,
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
                            fontSize: 15,
                            fontWeight: FontWeight.bold,
                            color: AppColors.deepOnyx,
                          ),
                        ),
                        Text(
                          'Đơn ${widget.orderCode}',
                          style: const TextStyle(
                            fontSize: 12,
                            color: AppColors.logisticsRed,
                            fontWeight: FontWeight.bold,
                            fontFamily: 'monospace',
                          ),
                        ),
                      ],
                    ),
                  ),
                  IconButton(
                    icon: const Icon(Icons.close, color: AppColors.secondary),
                    onPressed: () => Navigator.pop(context),
                  ),
                ],
              ),
              const SizedBox(height: 12),
              if (widget.isUnpaidPrepaidPlanA)
                Container(
                  width: double.infinity,
                  margin: const EdgeInsets.only(bottom: 12),
                  padding: const EdgeInsets.all(10),
                  decoration: BoxDecoration(
                    color: const Color(0xFFFEF3C7),
                    borderRadius: BorderRadius.circular(8),
                    border: Border.all(color: const Color(0xFFF59E0B)),
                  ),
                  child: const Text(
                    'Đơn SENDER chọn trả trước (PREPAID) nhưng chưa thanh toán ZaloPay. Bạn có thể thu tiền mặt thay thế ngay lúc lấy hàng, hoặc mở mã QR ZaloPay cho khách quét thanh toán trực tiếp.',
                    style: TextStyle(
                      fontSize: 11.5,
                      color: Color(0xFF92400E),
                      height: 1.35,
                    ),
                  ),
                ),
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: AppColors.cloudGray,
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(color: AppColors.surfaceContainerHighest),
                ),
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    const Text(
                      'Cước vận chuyển phải thu:',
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
              TextField(
                controller: _amountController,
                keyboardType: TextInputType.number,
                inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                onChanged: (_) => setState(() => _validationError = null),
                decoration: InputDecoration(
                  labelText: 'Số tiền cước thực thu (VNĐ)',
                  prefixIcon: const Icon(Icons.attach_money, size: 18),
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(10),
                  ),
                ),
              ),
              const SizedBox(height: 12),
              TextField(
                controller: _noteController,
                maxLines: 2,
                onChanged: (_) => setState(() => _validationError = null),
                decoration: InputDecoration(
                  labelText: _hasDifference
                      ? 'Ghi chú giải trình (Bắt buộc do thu lệch)'
                      : 'Ghi chú (Tùy chọn)',
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(10),
                  ),
                ),
              ),
              if (_validationError != null) ...[
                const SizedBox(height: 8),
                Text(
                  _validationError!,
                  style: const TextStyle(
                    fontSize: 12,
                    color: AppColors.error,
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ],
              const SizedBox(height: 16),
              SizedBox(
                width: double.infinity,
                child: ConstrainedBox(
                  constraints: const BoxConstraints(minHeight: 46),
                  child: ElevatedButton.icon(
                    onPressed: _confirmCash,
                    icon: const Icon(Icons.check_circle_outline, size: 18),
                    label: const Text(
                      'Thu tiền mặt & Lấy hàng',
                      textAlign: TextAlign.center,
                      style: TextStyle(fontWeight: FontWeight.bold, fontSize: 13),
                    ),
                    style: ElevatedButton.styleFrom(
                      backgroundColor: const Color(0xFF15803D),
                      foregroundColor: Colors.white,
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(10),
                      ),
                    ),
                  ),
                ),
              ),
              const SizedBox(height: 8),
              SizedBox(
                width: double.infinity,
                child: ConstrainedBox(
                  constraints: const BoxConstraints(minHeight: 46),
                  child: OutlinedButton.icon(
                    onPressed: _payWithZaloPayQr,
                    icon: const Icon(Icons.qr_code_2, size: 20),
                    label: const Text(
                      'Khách quét QR ZaloPay',
                      textAlign: TextAlign.center,
                      style: TextStyle(fontWeight: FontWeight.bold, fontSize: 13),
                    ),
                    style: OutlinedButton.styleFrom(
                      foregroundColor: const Color(0xFF0068FF),
                      side: const BorderSide(color: Color(0xFF0068FF), width: 1.4),
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(10),
                      ),
                    ),
                  ),
                ),
              ),
              const SizedBox(height: 8),
              SizedBox(
                width: double.infinity,
                child: ConstrainedBox(
                  constraints: const BoxConstraints(minHeight: 44),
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
                      size: 18,
                      color: AppColors.error,
                    ),
                    label: const Text(
                      'Người gửi không trả cước (Báo lấy thất bại)',
                      textAlign: TextAlign.center,
                      style: TextStyle(
                        fontWeight: FontWeight.bold,
                        fontSize: 11.5,
                        color: AppColors.error,
                      ),
                    ),
                    style: OutlinedButton.styleFrom(
                      side: const BorderSide(color: AppColors.error),
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(10),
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
