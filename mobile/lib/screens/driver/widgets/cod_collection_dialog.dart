import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_styles.dart';
import '../../../core/utils/currency_formatter.dart';
import '../../../services/zalopay_sdk_service.dart';
import '../../../widgets/zalopay_payment_dialog.dart';
import '../utils/driver_payment_helper.dart';

class CodCollectionDialogResult {
  final bool paidViaZaloPay;
  final double? actualCodCollected;
  final String? codCollectionNote;
  final double? actualShippingCollected;
  final String? shippingCollectionNote;
  final String requestId;

  const CodCollectionDialogResult({
    required this.paidViaZaloPay,
    this.actualCodCollected,
    this.codCollectionNote,
    this.actualShippingCollected,
    this.shippingCollectionNote,
    required this.requestId,
  });
}

Future<CodCollectionDialogResult?> showCodCollectionDialog({
  required BuildContext context,
  required String orderId,
  required String orderCode,
  required double expectedCodAmount,
  required double expectedShippingAmount,
  ZaloPaySdkService? sdkService,
  CreateZaloPayOrderFn? createOrderFn,
  QueryZaloPayStatusFn? queryStatusFn,
  LaunchExternalUrlFn? launchUrlFn,
}) {
  return showDialog<CodCollectionDialogResult>(
    context: context,
    barrierDismissible: false,
    builder: (_) => CodCollectionDialog(
      orderId: orderId,
      orderCode: orderCode,
      expectedCodAmount: expectedCodAmount,
      expectedShippingAmount: expectedShippingAmount,
      sdkService: sdkService,
      createOrderFn: createOrderFn,
      queryStatusFn: queryStatusFn,
      launchUrlFn: launchUrlFn,
    ),
  );
}

class CodCollectionDialog extends StatefulWidget {
  final String orderId;
  final String orderCode;
  final double expectedCodAmount;
  final double expectedShippingAmount;
  final ZaloPaySdkService? sdkService;
  final CreateZaloPayOrderFn? createOrderFn;
  final QueryZaloPayStatusFn? queryStatusFn;
  final LaunchExternalUrlFn? launchUrlFn;

  const CodCollectionDialog({
    super.key,
    required this.orderId,
    required this.orderCode,
    required this.expectedCodAmount,
    required this.expectedShippingAmount,
    this.sdkService,
    this.createOrderFn,
    this.queryStatusFn,
    this.launchUrlFn,
  });

  @override
  State<CodCollectionDialog> createState() => _CodCollectionDialogState();
}

class _CodCollectionDialogState extends State<CodCollectionDialog> {
  late final TextEditingController _codController;
  late final TextEditingController _shippingController;
  final TextEditingController _noteController = TextEditingController();
  late final String _requestId;
  String? _validationError;

  bool get _hasCod => widget.expectedCodAmount > 0;
  bool get _hasShipping => widget.expectedShippingAmount > 0;
  double get _expectedTotal =>
      widget.expectedCodAmount + widget.expectedShippingAmount;

  @override
  void initState() {
    super.initState();
    _requestId = buildDriverStatusRequestId(widget.orderCode, 'DELIVERED');
    _codController = TextEditingController(
      text: widget.expectedCodAmount.round().toString(),
    );
    _shippingController = TextEditingController(
      text: widget.expectedShippingAmount.round().toString(),
    );
  }

  @override
  void dispose() {
    _codController.dispose();
    _shippingController.dispose();
    _noteController.dispose();
    super.dispose();
  }

  double _parseField(TextEditingController c) {
    final cleaned = c.text.replaceAll(RegExp(r'[^0-9.]'), '');
    if (cleaned.isEmpty) return -1;
    return double.tryParse(cleaned) ?? -1;
  }

  double get _actualCod => _hasCod ? _parseField(_codController) : 0;
  double get _actualShipping =>
      _hasShipping ? _parseField(_shippingController) : 0;

  bool get _hasMismatch {
    if (_actualCod < 0 || _actualShipping < 0) return false;
    final codDiff =
        _hasCod && (_actualCod.round() - widget.expectedCodAmount.round()) != 0;
    final shipDiff = _hasShipping &&
        (_actualShipping.round() - widget.expectedShippingAmount.round()) != 0;
    return codDiff || shipDiff;
  }

  void _submitCash() {
    if (_hasCod && _actualCod < 0) {
      setState(() => _validationError = 'Vui lòng nhập số tiền COD hợp lệ.');
      return;
    }
    if (_hasShipping && _actualShipping < 0) {
      setState(() => _validationError = 'Vui lòng nhập tiền cước hợp lệ.');
      return;
    }

    final note = _noteController.text.trim();
    if (_hasMismatch && note.isEmpty) {
      setState(() {
        _validationError =
            'Tổng thực thu lệch kỳ vọng — bắt buộc nhập ghi chú giải trình.';
      });
      return;
    }

    Navigator.pop(
      context,
      CodCollectionDialogResult(
        paidViaZaloPay: false,
        actualCodCollected: _hasCod ? _actualCod : null,
        codCollectionNote:
            _hasCod ? (note.isNotEmpty ? note : 'Thu tiền mặt COD tại điểm giao') : null,
        actualShippingCollected: _hasShipping ? _actualShipping : null,
        shippingCollectionNote: _hasShipping
            ? (note.isNotEmpty ? note : 'Thu tiền mặt cước vận chuyển tại điểm giao')
            : null,
        requestId: _requestId,
      ),
    );
  }

  Future<void> _payWithZaloPayQr() async {
    final paid = await showZaloPayPaymentDialog(
      context: context,
      orderId: widget.orderId.isNotEmpty ? widget.orderId : widget.orderCode,
      orderCode: widget.orderCode,
      transactionType: 'COD_COLLECTION',
      qrOnlyMode: true,
      expectedAmount: _expectedTotal,
      sdkService: widget.sdkService,
      createOrderFn: widget.createOrderFn,
      queryStatusFn: widget.queryStatusFn,
      launchUrlFn: widget.launchUrlFn,
    );

    if (paid == true && mounted) {
      Navigator.pop(
        context,
        CodCollectionDialogResult(
          paidViaZaloPay: true,
          requestId: _requestId,
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final double actualTotal =
        (_actualCod >= 0 ? _actualCod : 0) + (_actualShipping >= 0 ? _actualShipping : 0);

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
                      color: const Color(0xFFFEF2F2),
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: const Icon(
                      Icons.receipt_long_rounded,
                      color: AppColors.logisticsRed,
                      size: 22,
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text(
                          'Thu tiền khi giao hàng',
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
              // Bảng tách 2 dòng COD + Cước = Tổng phải thu
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  color: AppColors.cloudGray,
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: AppColors.surfaceContainerHighest),
                ),
                child: Column(
                  children: [
                    _BreakdownRow(
                      label: 'Tiền thu hộ COD:',
                      value: formatCurrency(widget.expectedCodAmount),
                    ),
                    const SizedBox(height: 8),
                    _BreakdownRow(
                      label: 'Cước vận chuyển thu hộ:',
                      value: _hasShipping
                          ? formatCurrency(widget.expectedShippingAmount)
                          : '0 đ (Đã trả / Miễn thu)',
                    ),
                    const Divider(height: 18),
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        const Text(
                          'Tổng phải thu:',
                          style: TextStyle(
                            fontSize: 13.5,
                            fontWeight: FontWeight.w800,
                            color: AppColors.deepOnyx,
                          ),
                        ),
                        Text(
                          formatCurrency(_expectedTotal),
                          style: const TextStyle(
                            fontSize: 17,
                            fontWeight: FontWeight.w900,
                            color: Color(0xFF15803D),
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 14),
              if (_hasCod) ...[
                TextField(
                  controller: _codController,
                  keyboardType: TextInputType.number,
                  inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                  onChanged: (_) => setState(() => _validationError = null),
                  decoration: InputDecoration(
                    labelText: 'Tiền COD thực thu (VNĐ)',
                    prefixIcon: const Icon(Icons.payments_outlined, size: 18),
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(10),
                    ),
                  ),
                ),
                const SizedBox(height: 10),
              ],
              if (_hasShipping) ...[
                TextField(
                  controller: _shippingController,
                  keyboardType: TextInputType.number,
                  inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                  onChanged: (_) => setState(() => _validationError = null),
                  decoration: InputDecoration(
                    labelText: 'Tiền cước thực thu (VNĐ)',
                    prefixIcon: const Icon(Icons.local_shipping_outlined, size: 18),
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(10),
                    ),
                  ),
                ),
                const SizedBox(height: 10),
              ],
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  const Text(
                    'Tổng tiền mặt thực thu:',
                    style: TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.w600,
                      color: AppColors.secondary,
                    ),
                  ),
                  Text(
                    formatCurrency(actualTotal),
                    style: TextStyle(
                      fontSize: 13,
                      fontWeight: FontWeight.bold,
                      color: _hasMismatch
                          ? const Color(0xFFB45309)
                          : AppColors.deepOnyx,
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 10),
              TextField(
                controller: _noteController,
                maxLines: 2,
                onChanged: (_) => setState(() => _validationError = null),
                decoration: InputDecoration(
                  labelText: _hasMismatch
                      ? 'Ghi chú giải trình (Bắt buộc do thu lệch)'
                      : 'Ghi chú thu tiền (Tùy chọn)',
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
                    onPressed: _submitCash,
                    icon: const Icon(Icons.check_circle_outline, size: 18),
                    label: const Text(
                      'XÁC NHẬN THU TIỀN MẶT',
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
              const SizedBox(height: 10),
              SizedBox(
                width: double.infinity,
                child: ConstrainedBox(
                  constraints: const BoxConstraints(minHeight: 46),
                  child: OutlinedButton.icon(
                    onPressed: _payWithZaloPayQr,
                    icon: const Icon(Icons.qr_code_2, size: 20),
                    label: const Text(
                      'Thu qua QR ZaloPay',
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
            ],
          ),
        ),
      ),
    );
  }
}

class _BreakdownRow extends StatelessWidget {
  final String label;
  final String value;

  const _BreakdownRow({required this.label, required this.value});

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisAlignment: MainAxisAlignment.spaceBetween,
      children: [
        Expanded(
          child: Text(
            label,
            style: const TextStyle(
              fontSize: 12.5,
              color: AppColors.secondary,
              fontWeight: FontWeight.w500,
            ),
          ),
        ),
        Text(
          value,
          style: const TextStyle(
            fontSize: 13,
            fontWeight: FontWeight.bold,
            color: AppColors.deepOnyx,
          ),
        ),
      ],
    );
  }
}
