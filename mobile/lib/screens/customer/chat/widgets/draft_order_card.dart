import 'package:flutter/material.dart';
import '../../../../core/theme/app_colors.dart';
import '../../../../core/utils/currency_formatter.dart';

class DraftOrderCard extends StatelessWidget {
  final Map<String, dynamic> actionData;
  final VoidCallback? onOpenCreateForm;

  const DraftOrderCard({
    super.key,
    required this.actionData,
    this.onOpenCreateForm,
  });

  static String formatServiceName(String? code, String? name) {
    final upperName = (name ?? '').toUpperCase();
    if (name != null &&
        name.trim().isNotEmpty &&
        !['STANDARD', 'EXPRESS', 'SAVING', 'COLD_CHAIN'].contains(upperName)) {
      return name;
    }
    switch ((code ?? '').toUpperCase()) {
      case 'EXPRESS':
        return 'Giao hàng Hỏa tốc 2h';
      case 'SAVING':
        return 'Giao hàng Tiết kiệm';
      case 'COLD_CHAIN':
        return 'Vận chuyển Đông lạnh';
      case 'STANDARD':
      default:
        return 'Giao hàng Tiêu chuẩn';
    }
  }

  static String formatPickupType(String? type, String? text) {
    final upper = (text ?? '').toUpperCase();
    if (text != null && text.trim().isNotEmpty && !['PICKUP', 'DROP_OFF'].contains(upper)) {
      return text;
    }
    return (type ?? '').toUpperCase() == 'DROP_OFF' ? 'Gửi tại bưu cục' : 'Lấy tận nơi';
  }

  static String formatFeePayer(String? payer, String? text) {
    final upper = (text ?? '').toUpperCase();
    if (text != null && text.trim().isNotEmpty && !['SENDER', 'RECEIVER'].contains(upper)) {
      return text;
    }
    return (payer ?? '').toUpperCase() == 'RECEIVER' ? 'Người nhận trả cước' : 'Người gửi trả cước';
  }

  static String formatStorageType(String? storageType, dynamic isFragile, String? serviceCode) {
    final raw = (storageType ?? '').toUpperCase();
    final isCold = (serviceCode ?? '').toUpperCase() == 'COLD_CHAIN';
    final fragileBool = isFragile == true || isFragile?.toString().toLowerCase() == 'true';
    final resolved = (raw == 'FROZEN' || (raw != 'FRAGILE' && raw != 'NORMAL' && isCold))
        ? 'FROZEN'
        : (raw == 'FRAGILE' || (raw != 'NORMAL' && fragileBool))
            ? 'FRAGILE'
            : 'NORMAL';
    switch (resolved) {
      case 'FROZEN':
        return 'Đông lạnh (DL)';
      case 'FRAGILE':
        return 'Dễ vỡ (DV)';
      case 'NORMAL':
      default:
        return 'Thường (TH)';
    }
  }

  @override
  Widget build(BuildContext context) {
    final rawDraft = actionData['draftData'];
    if (rawDraft is! Map) return const SizedBox.shrink();
    final draft = rawDraft.map((k, v) => MapEntry(k.toString(), v));

    final num totalShippingFee = num.tryParse(
          (draft['totalShippingFee'] ?? draft['estimatedTotalFee'] ?? draft['estimatedShippingFee'] ?? 0)
              .toString(),
        ) ??
        0;
    final num codAmount = num.tryParse(draft['codAmount']?.toString() ?? '0') ?? 0;
    final num totalOrderAmount =
        num.tryParse(draft['totalOrderAmount']?.toString() ?? '') ?? (totalShippingFee + codAmount);

    return Container(
      margin: const EdgeInsets.only(top: 10.0),
      padding: const EdgeInsets.all(12.0),
      decoration: BoxDecoration(
        color: const Color(0xFFECFDF5),
        borderRadius: BorderRadius.circular(12.0),
        border: Border.all(color: AppColors.emeraldSuccess.withValues(alpha: 0.45)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Row(
            children: [
              Icon(Icons.inventory_rounded, size: 17.0, color: AppColors.emeraldSuccess),
              SizedBox(width: 6.0),
              Expanded(
                child: Text(
                  'BẢN XEM TRƯỚC ĐƠN HÀNG NHÁP',
                  style: TextStyle(
                    fontSize: 11.5,
                    fontWeight: FontWeight.w800,
                    color: Color(0xFF065F46),
                    letterSpacing: 0.3,
                  ),
                ),
              ),
            ],
          ),
          const Divider(height: 14.0, color: Color(0xFFA7F3D0)),
          _infoRow('Người nhận', '${draft['receiverName'] ?? ''} (${draft['receiverPhone'] ?? ''})', boldValue: true),
          _infoRow('Địa chỉ giao', draft['deliveryAddress']?.toString() ?? ''),
          _infoRow(
            'Hình thức gửi',
            formatPickupType(draft['pickupType']?.toString(), draft['pickupTypeText']?.toString()),
          ),
          _infoRow(
            'Gói dịch vụ',
            formatServiceName(draft['serviceCode']?.toString(), draft['serviceName']?.toString()),
          ),
          _infoRow(
            'Khối lượng',
            '${draft['weightKg'] ?? 1} kg • ${formatStorageType(draft['storageType']?.toString(), draft['isFragile'], draft['serviceCode']?.toString())}',
          ),
          if (draft['feePayer'] != null)
            _infoRow(
              'Thanh toán cước',
              formatFeePayer(draft['feePayer']?.toString(), draft['feePayerText']?.toString()),
            ),
          _infoRow(
            'Cước vận chuyển',
            '${formatCurrency(totalShippingFee)}${draft['formattedEta'] != null ? ' (${draft['formattedEta']})' : ''}',
            boldValue: true,
          ),
          if (codAmount > 0)
            _infoRow('Tiền thu hộ COD', formatCurrency(codAmount), valueColor: Colors.amber.shade800),
          const Divider(height: 12.0, color: Color(0xFFA7F3D0)),
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              const Text(
                'Tổng chi phí dự kiến:',
                style: TextStyle(fontSize: 12.0, fontWeight: FontWeight.bold, color: AppColors.deepOnyx),
              ),
              Text(
                formatCurrency(totalOrderAmount),
                style: const TextStyle(
                  fontSize: 13.5,
                  fontWeight: FontWeight.w800,
                  color: AppColors.logisticsRed,
                ),
              ),
            ],
          ),
          if (onOpenCreateForm != null) ...[
            const SizedBox(height: 10.0),
            SizedBox(
              width: double.infinity,
              child: OutlinedButton.icon(
                style: OutlinedButton.styleFrom(
                  foregroundColor: const Color(0xFF047857),
                  side: const BorderSide(color: AppColors.emeraldSuccess),
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8.0)),
                ),
                onPressed: onOpenCreateForm,
                icon: const Icon(Icons.open_in_new_rounded, size: 15.0),
                label: const Text('Mở form tạo đơn đầy đủ', style: TextStyle(fontSize: 12.0, fontWeight: FontWeight.bold)),
              ),
            ),
          ],
        ],
      ),
    );
  }

  Widget _infoRow(String label, String value, {bool boldValue = false, Color? valueColor}) {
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
                fontWeight: boldValue ? FontWeight.w700 : FontWeight.w500,
                color: valueColor ?? AppColors.deepOnyx,
              ),
            ),
          ],
        ),
      ),
    );
  }
}
