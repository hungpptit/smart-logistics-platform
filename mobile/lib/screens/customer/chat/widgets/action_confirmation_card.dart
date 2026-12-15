import 'dart:async';
import 'dart:math' as math;
import 'package:flutter/material.dart';
import '../../../../core/theme/app_colors.dart';
import '../../../../core/utils/currency_formatter.dart';
import 'chat_location_picker_dialog.dart';
import 'draft_order_card.dart';

enum _ConfirmationUiState { pending, confirming, confirmed, cancelled, expired, error }

typedef ConfirmActionCallback = Future<Map<String, dynamic>> Function({
  required String actionToken,
  required String actionType,
  Map<String, double>? customCoordinates,
});

typedef CancelActionCallback = Future<void> Function(String actionToken);

class ActionConfirmationCard extends StatefulWidget {
  final Map<String, dynamic> actionData;
  final DateTime? messageCreatedAt;
  final ConfirmActionCallback onConfirm;
  final CancelActionCallback onCancel;

  const ActionConfirmationCard({
    super.key,
    required this.actionData,
    required this.onConfirm,
    required this.onCancel,
    this.messageCreatedAt,
  });

  @override
  State<ActionConfirmationCard> createState() => _ActionConfirmationCardState();
}

class _ActionConfirmationCardState extends State<ActionConfirmationCard> {
  Timer? _countdownTimer;
  late int _secondsLeft;
  late _ConfirmationUiState _uiState;
  String _resultMessage = '';

  double _customLat = 10.8231;
  double _customLng = 106.6297;
  bool _hasCustomLocation = false;

  Map<String, dynamic>? get _details {
    final raw = widget.actionData['details'];
    if (raw is Map<String, dynamic>) return raw;
    if (raw is Map) return raw.map((k, v) => MapEntry(k.toString(), v));
    return null;
  }

  String get _actionType => widget.actionData['actionType']?.toString() ?? '';
  String get _confirmationToken => widget.actionData['confirmationToken']?.toString() ?? '';

  @override
  void initState() {
    super.initState();
    final int initialTtl = int.tryParse(widget.actionData['expiresInSeconds']?.toString() ?? '') ?? 300;
    final DateTime? createdAt = widget.messageCreatedAt;
    if (createdAt != null) {
      final int elapsed = DateTime.now().difference(createdAt).inSeconds;
      _secondsLeft = math.max(0, initialTtl - elapsed);
    } else {
      _secondsLeft = math.max(0, initialTtl);
    }

    _customLat = num.tryParse(_details?['deliveryLatitude']?.toString() ?? '')?.toDouble() ?? 10.8231;
    _customLng = num.tryParse(_details?['deliveryLongitude']?.toString() ?? '')?.toDouble() ?? 106.6297;

    if (_secondsLeft <= 0 || _confirmationToken.isEmpty) {
      _uiState = _ConfirmationUiState.expired;
    } else {
      _uiState = _ConfirmationUiState.pending;
      _startCountdown();
    }
  }

  @override
  void dispose() {
    _countdownTimer?.cancel();
    super.dispose();
  }

  void _startCountdown() {
    _countdownTimer?.cancel();
    _countdownTimer = Timer.periodic(const Duration(seconds: 1), (timer) {
      if (!mounted) {
        timer.cancel();
        return;
      }
      if (_secondsLeft <= 1) {
        timer.cancel();
        setState(() {
          _secondsLeft = 0;
          if (_uiState == _ConfirmationUiState.pending) {
            _uiState = _ConfirmationUiState.expired;
          }
        });
      } else {
        setState(() => _secondsLeft -= 1);
      }
    });
  }

  String _formatTimer(int totalSeconds) {
    final mins = (totalSeconds ~/ 60).toString().padLeft(2, '0');
    final secs = (totalSeconds % 60).toString().padLeft(2, '0');
    return '$mins:$secs';
  }

  Future<void> _handleConfirm() async {
    if (_confirmationToken.isEmpty || _actionType.isEmpty) return;
    if (_uiState != _ConfirmationUiState.pending && _uiState != _ConfirmationUiState.error) return;

    setState(() => _uiState = _ConfirmationUiState.confirming);

    final Map<String, double>? coords = _actionType == 'CONFIRM_CREATE_ORDER'
        ? {'lat': _customLat, 'lng': _customLng}
        : null;

    final res = await widget.onConfirm(
      actionToken: _confirmationToken,
      actionType: _actionType,
      customCoordinates: coords,
    );

    if (!mounted) return;
    if (res['success'] == true) {
      _countdownTimer?.cancel();
      setState(() {
        _uiState = _ConfirmationUiState.confirmed;
        _resultMessage = res['message']?.toString() ?? 'Hành động đã được thực hiện thành công.';
      });
    } else {
      setState(() {
        _uiState = _ConfirmationUiState.error;
        _resultMessage = res['message']?.toString() ?? 'Không thể xác nhận hành động lúc này.';
      });
    }
  }

  Future<void> _handleCancel() async {
    if (_confirmationToken.isEmpty || _uiState != _ConfirmationUiState.pending) return;
    _countdownTimer?.cancel();
    setState(() {
      _uiState = _ConfirmationUiState.cancelled;
      _resultMessage = 'Quý khách đã hủy bỏ yêu cầu này.';
    });
    await widget.onCancel(_confirmationToken);
  }

  Future<void> _openLocationPicker() async {
    final picked = await ChatLocationPickerDialog.show(
      context,
      initialLat: _customLat,
      initialLng: _customLng,
      deliveryAddress: _details?['deliveryAddress']?.toString(),
    );
    if (picked != null && mounted) {
      setState(() {
        _customLat = picked.lat;
        _customLng = picked.lng;
        _hasCustomLocation = true;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = _resolveTheme(_actionType);
    final String? orderCode = widget.actionData['orderCode']?.toString();

    return Container(
      margin: const EdgeInsets.only(top: 10.0),
      padding: const EdgeInsets.all(12.0),
      decoration: BoxDecoration(
        color: theme.bgColor,
        borderRadius: BorderRadius.circular(12.0),
        border: Border.all(color: theme.borderColor),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(theme.icon, size: 17.0, color: theme.accentColor),
              const SizedBox(width: 6.0),
              Expanded(
                child: Text(
                  theme.title,
                  style: TextStyle(
                    fontSize: 11.5,
                    fontWeight: FontWeight.w800,
                    color: theme.accentColor,
                  ),
                ),
              ),
              if (_uiState == _ConfirmationUiState.pending)
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 7.0, vertical: 3.0),
                  decoration: BoxDecoration(
                    color: Colors.white,
                    borderRadius: BorderRadius.circular(6.0),
                    border: Border.all(color: const Color(0xFFD1D5DB)),
                  ),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      const Icon(Icons.timer_outlined, size: 12.0, color: AppColors.logisticsRed),
                      const SizedBox(width: 3.0),
                      Text(
                        _formatTimer(_secondsLeft),
                        style: const TextStyle(
                          fontSize: 11.0,
                          fontWeight: FontWeight.bold,
                          color: AppColors.deepOnyx,
                        ),
                      ),
                    ],
                  ),
                ),
            ],
          ),
          const Divider(height: 14.0, color: Color(0xFFE5E7EB)),
          if (orderCode != null && orderCode.isNotEmpty) _line('Mã đơn hàng', orderCode, bold: true),
          ..._buildDetailsBody(),
          const SizedBox(height: 8.0),
          _buildStateFooter(theme),
        ],
      ),
    );
  }

  List<Widget> _buildDetailsBody() {
    if (_actionType == 'CANCEL_ORDER') {
      return [
        if (widget.actionData['currentStatus'] != null)
          _line('Trạng thái hiện tại', widget.actionData['currentStatus'].toString()),
        _line(
          'Lý do hủy',
          widget.actionData['reason']?.toString() ?? 'Khách yêu cầu hủy qua Chat AI',
          valueColor: AppColors.logisticsRed,
        ),
      ];
    }

    if (_actionType == 'UPDATE_DELIVERY_INFO') {
      return [
        if (widget.actionData['newReceiverPhone'] != null || widget.actionData['newPhone'] != null)
          _line(
            'SĐT nhận mới',
            (widget.actionData['newReceiverPhone'] ?? widget.actionData['newPhone']).toString(),
            bold: true,
          ),
        if (widget.actionData['newDeliveryAddress'] != null || widget.actionData['newAddress'] != null)
          _line(
            'Địa chỉ mới',
            (widget.actionData['newDeliveryAddress'] ?? widget.actionData['newAddress']).toString(),
          ),
        if (widget.actionData['note'] != null)
          _line('Ghi chú', widget.actionData['note'].toString()),
      ];
    }

    if (_actionType == 'RESCHEDULE_DELIVERY') {
      return [
        if (widget.actionData['newDeliveryDate'] != null)
          _line('Ngày hẹn mới', widget.actionData['newDeliveryDate'].toString(), bold: true),
        if (widget.actionData['note'] != null)
          _line('Ghi chú hẹn', widget.actionData['note'].toString()),
      ];
    }

    if (_actionType == 'CONFIRM_CREATE_ORDER' && _details != null) {
      final d = _details!;
      final num shipping = num.tryParse(d['totalShippingFee']?.toString() ?? '0') ?? 0;
      final num cod = num.tryParse(d['codAmount']?.toString() ?? '0') ?? 0;
      final num total = num.tryParse(d['totalOrderAmount']?.toString() ?? '') ?? shipping;

      return [
        if (d['senderName'] != null)
          _line('Người gửi', '${d['senderName']} (${d['senderPhone'] ?? ''})'),
        if (d['pickupAddressText'] != null)
          _line('Điểm lấy', d['pickupAddressText'].toString()),
        _line('Người nhận', '${d['receiverName'] ?? ''} (${d['receiverPhone'] ?? ''})', bold: true),
        Container(
          margin: const EdgeInsets.symmetric(vertical: 6.0),
          padding: const EdgeInsets.all(8.0),
          decoration: BoxDecoration(
            color: Colors.white.withValues(alpha: 0.85),
            borderRadius: BorderRadius.circular(8.0),
            border: Border.all(color: AppColors.emeraldSuccess.withValues(alpha: 0.3)),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              _line('Địa chỉ giao', d['deliveryAddress']?.toString() ?? ''),
              if (_hasCustomLocation || _uiState == _ConfirmationUiState.pending) ...[
                const SizedBox(height: 6.0),
                Row(
                  children: [
                    Expanded(
                      child: _hasCustomLocation
                          ? Text(
                              'Tọa độ: ${_customLat.toStringAsFixed(5)}, ${_customLng.toStringAsFixed(5)}',
                              style: const TextStyle(
                                fontSize: 11.0,
                                color: AppColors.emeraldSuccess,
                                fontWeight: FontWeight.w600,
                              ),
                              overflow: TextOverflow.ellipsis,
                            )
                          : const SizedBox.shrink(),
                    ),
                    if (_uiState == _ConfirmationUiState.pending)
                      TextButton.icon(
                        style: TextButton.styleFrom(
                          padding: const EdgeInsets.symmetric(horizontal: 8.0, vertical: 4.0),
                          minimumSize: Size.zero,
                          tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                          foregroundColor: AppColors.emeraldSuccess,
                          backgroundColor: AppColors.emeraldSuccess.withValues(alpha: 0.1),
                          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(6.0)),
                        ),
                        onPressed: _openLocationPicker,
                        icon: const Icon(Icons.pin_drop_outlined, size: 13.0),
                        label: Text(
                          _hasCustomLocation ? 'Đã ghim vị trí' : 'Chỉnh định vị',
                          style: const TextStyle(fontSize: 11.0, fontWeight: FontWeight.w600),
                        ),
                      ),
                  ],
                ),
              ],
            ],
          ),
        ),
        _line('Hình thức gửi', DraftOrderCard.formatPickupType(d['pickupType']?.toString(), d['pickupTypeText']?.toString())),
        _line('Gói dịch vụ', DraftOrderCard.formatServiceName(d['serviceCode']?.toString(), d['serviceName']?.toString())),
        _line(
          'Kiện hàng',
          '${d['description'] ?? 'Hàng hóa'} (${d['weightKg'] ?? 1} kg • ${DraftOrderCard.formatStorageType(d['storageType']?.toString(), d['isFragile'], d['serviceCode']?.toString())})',
        ),
        _line(
          'Cước vận chuyển',
          '${formatCurrency(shipping)}${d['formattedEta'] != null ? ' (${d['formattedEta']})' : ''}',
          bold: true,
        ),
        if (cod > 0) _line('Tiền thu hộ COD', formatCurrency(cod), valueColor: Colors.amber.shade800),
        _line('Tổng chi phí dự kiến', formatCurrency(total), bold: true, valueColor: AppColors.logisticsRed),
      ];
    }

    return const [];
  }

  Widget _buildStateFooter(_ActionTheme theme) {
    switch (_uiState) {
      case _ConfirmationUiState.pending:
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            OutlinedButton(
              style: OutlinedButton.styleFrom(
                foregroundColor: AppColors.deepOnyx,
                backgroundColor: Colors.white,
                side: const BorderSide(color: Color(0xFFD1D5DB)),
                padding: const EdgeInsets.symmetric(horizontal: 12.0, vertical: 10.0),
                minimumSize: const Size(0, 38),
                tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8.0)),
              ),
              onPressed: _handleCancel,
              child: const Text('Hủy bỏ', style: TextStyle(fontSize: 12.0, fontWeight: FontWeight.w600)),
            ),
            const SizedBox(height: 8.0),
            ElevatedButton.icon(
              style: ElevatedButton.styleFrom(
                backgroundColor: theme.btnColor,
                foregroundColor: Colors.white,
                padding: const EdgeInsets.symmetric(horizontal: 12.0, vertical: 10.0),
                minimumSize: const Size(0, 40),
                tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8.0)),
              ),
              onPressed: _handleConfirm,
              icon: const Icon(Icons.check, size: 15.0),
              label: Text(
                theme.confirmText,
                style: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.bold),
                textAlign: TextAlign.center,
              ),
            ),
          ],
        );

      case _ConfirmationUiState.confirming:
        return const Padding(
          padding: EdgeInsets.symmetric(vertical: 6.0),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              SizedBox(
                width: 15.0,
                height: 15.0,
                child: CircularProgressIndicator(strokeWidth: 2.0, color: AppColors.logisticsRed),
              ),
              SizedBox(width: 8.0),
              Text(
                'Đang xác nhận và lưu vào hệ thống...',
                style: TextStyle(fontSize: 12.0, fontWeight: FontWeight.w600, color: AppColors.secondary),
              ),
            ],
          ),
        );

      case _ConfirmationUiState.confirmed:
        return _statusBanner(
          icon: Icons.check_circle_rounded,
          color: AppColors.emeraldSuccess,
          title: 'Đã hoàn tất thành công!',
          subtitle: _resultMessage,
        );

      case _ConfirmationUiState.cancelled:
        return _statusBanner(
          icon: Icons.cancel_rounded,
          color: Colors.grey.shade600,
          title: 'Yêu cầu đã bị hủy bỏ',
          subtitle: _resultMessage,
        );

      case _ConfirmationUiState.expired:
        return _statusBanner(
          icon: Icons.timer_off_outlined,
          color: Colors.amber.shade800,
          title: 'Yêu cầu đã hết hạn sau 5 phút',
          subtitle: 'Quý khách vui lòng gửi lại yêu cầu trong khung chat nếu vẫn muốn thực hiện.',
        );

      case _ConfirmationUiState.error:
        return Container(
          padding: const EdgeInsets.all(8.0),
          decoration: BoxDecoration(
            color: const Color(0xFFFEF2F2),
            borderRadius: BorderRadius.circular(8.0),
            border: Border.all(color: Colors.red.shade200),
          ),
          child: Row(
            children: [
              const Icon(Icons.error_outline, size: 18.0, color: AppColors.logisticsRed),
              const SizedBox(width: 8.0),
              Expanded(
                child: Text(
                  _resultMessage,
                  style: const TextStyle(fontSize: 11.5, color: AppColors.logisticsRed, fontWeight: FontWeight.w600),
                ),
              ),
              TextButton(
                onPressed: _handleConfirm,
                child: const Text('Thử lại', style: TextStyle(fontWeight: FontWeight.bold)),
              ),
            ],
          ),
        );
    }
  }

  Widget _statusBanner({
    required IconData icon,
    required Color color,
    required String title,
    required String subtitle,
  }) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(8.0),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(8.0),
        border: Border.all(color: color.withValues(alpha: 0.3)),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon, size: 18.0, color: color),
          const SizedBox(width: 8.0),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title, style: TextStyle(fontSize: 12.0, fontWeight: FontWeight.bold, color: color)),
                if (subtitle.isNotEmpty)
                  Text(subtitle, style: const TextStyle(fontSize: 11.5, color: AppColors.deepOnyx)),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _line(String label, String value, {bool bold = false, Color? valueColor}) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 4.0),
      child: RichText(
        text: TextSpan(
          style: const TextStyle(fontSize: 12.0, color: AppColors.deepOnyx, height: 1.35),
          children: [
            TextSpan(text: '$label: ', style: const TextStyle(color: AppColors.secondary)),
            TextSpan(
              text: value,
              style: TextStyle(
                fontWeight: bold ? FontWeight.bold : FontWeight.w500,
                color: valueColor ?? AppColors.deepOnyx,
              ),
            ),
          ],
        ),
      ),
    );
  }

  _ActionTheme _resolveTheme(String type) {
    switch (type) {
      case 'CANCEL_ORDER':
        return _ActionTheme(
          title: 'XÁC NHẬN HỦY ĐƠN HÀNG',
          icon: Icons.warning_amber_rounded,
          accentColor: AppColors.logisticsRed,
          bgColor: const Color(0xFFFEF2F2),
          borderColor: Colors.red.shade200,
          btnColor: AppColors.logisticsRed,
          confirmText: 'Xác nhận hủy đơn',
        );
      case 'UPDATE_DELIVERY_INFO':
        return _ActionTheme(
          title: 'XÁC NHẬN ĐỔI THÔNG TIN GIAO',
          icon: Icons.edit_location_alt_outlined,
          accentColor: Colors.amber.shade900,
          bgColor: const Color(0xFFFFFBEB),
          borderColor: Colors.amber.shade300,
          btnColor: Colors.amber.shade700,
          confirmText: 'Xác nhận cập nhật',
        );
      case 'RESCHEDULE_DELIVERY':
        return _ActionTheme(
          title: 'XÁC NHẬN HẸN LẠI NGÀY GIAO',
          icon: Icons.calendar_month_outlined,
          accentColor: Colors.blue.shade800,
          bgColor: const Color(0xFFEFF6FF),
          borderColor: Colors.blue.shade200,
          btnColor: Colors.blue.shade700,
          confirmText: 'Xác nhận hẹn ngày',
        );
      case 'CONFIRM_CREATE_ORDER':
        return _ActionTheme(
          title: 'XÁC NHẬN ĐẶT ĐƠN VẬN CHUYỂN',
          icon: Icons.local_shipping_outlined,
          accentColor: const Color(0xFF065F46),
          bgColor: const Color(0xFFECFDF5),
          borderColor: AppColors.emeraldSuccess.withValues(alpha: 0.45),
          btnColor: AppColors.emeraldSuccess,
          confirmText: 'Xác nhận đặt đơn hàng',
        );
      default:
        return _ActionTheme(
          title: 'XÁC NHẬN HÀNH ĐỘNG',
          icon: Icons.verified_user_outlined,
          accentColor: AppColors.deepOnyx,
          bgColor: const Color(0xFFF9FAFB),
          borderColor: const Color(0xFFD1D5DB),
          btnColor: AppColors.deepOnyx,
          confirmText: 'Xác nhận thực hiện',
        );
    }
  }
}

class _ActionTheme {
  final String title;
  final IconData icon;
  final Color accentColor;
  final Color bgColor;
  final Color borderColor;
  final Color btnColor;
  final String confirmText;

  const _ActionTheme({
    required this.title,
    required this.icon,
    required this.accentColor,
    required this.bgColor,
    required this.borderColor,
    required this.btnColor,
    required this.confirmText,
  });
}
