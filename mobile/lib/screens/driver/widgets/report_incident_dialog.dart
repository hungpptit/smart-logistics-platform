import 'package:flutter/material.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_styles.dart';

typedef IncidentStopSubmitCallback = Future<
    ({
      bool success,
      String? message,
      bool autoCompleted,
      int requiredHandoverCount,
    })> Function(String reason);

class ReportIncidentDialog extends StatefulWidget {
  final bool isPickupRoute;
  final IncidentStopSubmitCallback? onConfirmIncidentStop;

  const ReportIncidentDialog({
    super.key,
    this.isPickupRoute = false,
    this.onConfirmIncidentStop,
  });

  static Future<bool?> show(
    BuildContext context, {
    bool isPickupRoute = false,
    IncidentStopSubmitCallback? onConfirmIncidentStop,
  }) {
    return showDialog<bool>(
      context: context,
      barrierDismissible: false,
      builder: (context) => ReportIncidentDialog(
        isPickupRoute: isPickupRoute,
        onConfirmIncidentStop: onConfirmIncidentStop,
      ),
    );
  }

  @override
  State<ReportIncidentDialog> createState() => _ReportIncidentDialogState();
}

class _ReportIncidentDialogState extends State<ReportIncidentDialog> {
  String _selectedReason = 'Sự cố xe / Thủng lốp';
  final TextEditingController _noteController = TextEditingController();
  bool _isSubmitting = false;
  String? _errorMessage;

  @override
  void dispose() {
    _noteController.dispose();
    super.dispose();
  }

  String _composeFullReason() {
    final note = _noteController.text.trim();
    if (note.isEmpty) return _selectedReason;
    return '$_selectedReason - $note';
  }

  Future<void> _submitIncident() async {
    if (_isSubmitting) return;
    if (widget.onConfirmIncidentStop == null) {
      Navigator.pop(context, false);
      return;
    }

    setState(() {
      _isSubmitting = true;
      _errorMessage = null;
    });

    final result = await widget.onConfirmIncidentStop!(_composeFullReason());
    if (!mounted) return;

    if (result.success) {
      Navigator.pop(context, true);
      return;
    }

    setState(() {
      _isSubmitting = false;
      _errorMessage =
          result.message ?? 'Không thể gửi báo cáo sự cố. Vui lòng thử lại.';
    });
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      backgroundColor: AppColors.pureWhite,
      shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedXl),
      title: const Row(
        children: [
          Icon(Icons.report_problem, color: AppColors.logisticsRed, size: 24),
          SizedBox(width: 8),
          Expanded(
            child: Text(
              'Báo Sự Cố & Dừng Tuyến',
              style: TextStyle(fontWeight: FontWeight.bold, fontSize: 15),
            ),
          ),
        ],
      ),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
              'Chọn loại sự cố gặp phải:',
              style: TextStyle(fontSize: 12, fontWeight: FontWeight.bold),
            ),
            const SizedBox(height: 8),
            DropdownButtonFormField<String>(
              initialValue: _selectedReason,
              isExpanded: true,
              decoration: InputDecoration(
                contentPadding:
                    const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                border:
                    OutlineInputBorder(borderRadius: BorderRadius.circular(8)),
              ),
              items: const [
                DropdownMenuItem(
                  value: 'Sự cố xe / Thủng lốp',
                  child: Text('Sự cố xe / Thủng lốp'),
                ),
                DropdownMenuItem(
                  value: 'Tài xế gặp vấn đề sức khỏe / Mệt',
                  child: Text('Tài xế gặp vấn đề sức khỏe / Mệt'),
                ),
                DropdownMenuItem(
                  value: 'Kẹt xe nghiêm trọng',
                  child: Text('Kẹt xe nghiêm trọng'),
                ),
                DropdownMenuItem(
                  value: 'Thời tiết xấu / Ngập nước',
                  child: Text('Thời tiết xấu / Ngập nước'),
                ),
                DropdownMenuItem(
                  value: 'Sự cố khác',
                  child: Text('Sự cố khác'),
                ),
              ],
              onChanged: _isSubmitting
                  ? null
                  : (val) {
                      if (val != null) setState(() => _selectedReason = val);
                    },
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _noteController,
              enabled: !_isSubmitting,
              maxLines: 2,
              decoration: InputDecoration(
                labelText: 'Ghi chú thêm (không bắt buộc)',
                labelStyle: const TextStyle(fontSize: 11),
                border:
                    OutlineInputBorder(borderRadius: BorderRadius.circular(8)),
              ),
            ),
            const SizedBox(height: 12),
            Container(
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(
                color: const Color(0xFFFFFBEB),
                borderRadius: BorderRadius.circular(8),
                border: Border.all(color: const Color(0xFFFDE68A)),
              ),
              child: Text(
                widget.isPickupRoute
                    ? 'Các đơn chưa lấy sẽ trả về kho để điều phối tài xế khác (không ghi nhận lấy thất bại). Các đơn đã lấy sẽ mở mã QR chuyến để bạn bàn giao về bưu cục.'
                    : 'Các đơn chưa giao sẽ mở mã QR hoàn kho cùng các đơn giao thất bại để nhân viên bưu cục quét nhận lại (không tính lượt giao thất bại cho khách).',
                style: const TextStyle(
                  fontSize: 11,
                  color: Color(0xFF92400E),
                  height: 1.35,
                ),
              ),
            ),
            if (_errorMessage != null) ...[
              const SizedBox(height: 10),
              Text(
                _errorMessage!,
                style: const TextStyle(
                  fontSize: 11.5,
                  color: AppColors.error,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ],
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: _isSubmitting ? null : () => Navigator.pop(context, false),
          child: const Text('Hủy', style: TextStyle(color: AppColors.secondary)),
        ),
        ElevatedButton.icon(
          onPressed: _isSubmitting ? null : _submitIncident,
          icon: _isSubmitting
              ? const SizedBox(
                  width: 14,
                  height: 14,
                  child: CircularProgressIndicator(
                    strokeWidth: 2,
                    color: Colors.white,
                  ),
                )
              : const Icon(Icons.qr_code_2, size: 16),
          label: Text(
            _isSubmitting ? 'Đang xử lý...' : 'Dừng tuyến & Bàn giao QR',
            style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 12),
          ),
          style: ElevatedButton.styleFrom(
            backgroundColor: AppColors.logisticsRed,
            foregroundColor: AppColors.pureWhite,
          ),
        ),
      ],
    );
  }
}
