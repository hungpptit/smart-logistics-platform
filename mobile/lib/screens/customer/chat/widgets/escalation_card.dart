import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../../../../core/theme/app_colors.dart';
import '../../../../core/utils/app_snackbar.dart';

class EscalationCard extends StatelessWidget {
  final Map<String, dynamic> actionData;

  const EscalationCard({super.key, required this.actionData});

  Future<void> _copyToClipboard(BuildContext context, String value, String label) async {
    await Clipboard.setData(ClipboardData(text: value));
    if (!context.mounted) return;
    AppSnackBar.show(
      context,
      content: Text('Đã sao chép $label: $value'),
      backgroundColor: AppColors.deepOnyx,
      duration: const Duration(seconds: 2),
    );
  }

  @override
  Widget build(BuildContext context) {
    final String hotlineRaw = actionData['hotline']?.toString() ?? '1900-6868 (Phím 1)';
    final String zaloUrl = actionData['zaloOA']?.toString() ?? 'https://zalo.me/velocity_logistics';
    final String message = actionData['message']?.toString() ??
        'Chuyên viên CSKH trực ca luôn sẵn sàng giải quyết các trường hợp phát sinh hoặc khiếu nại bồi thường cho Quý khách.';

    return Container(
      margin: const EdgeInsets.only(top: 10.0),
      padding: const EdgeInsets.all(12.0),
      decoration: BoxDecoration(
        color: const Color(0xFFFEF2F2),
        borderRadius: BorderRadius.circular(12.0),
        border: Border.all(color: AppColors.logisticsRed.withValues(alpha: 0.35)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Row(
            children: [
              Icon(Icons.headset_mic_rounded, size: 17.0, color: AppColors.logisticsRed),
              SizedBox(width: 6.0),
              Expanded(
                child: Text(
                  'KẾT NỐI TỔNG ĐÀI CSKH VELOCITY 24/7',
                  style: TextStyle(
                    fontSize: 11.5,
                    fontWeight: FontWeight.w800,
                    color: AppColors.logisticsRed,
                    letterSpacing: 0.3,
                  ),
                ),
              ),
            ],
          ),
          const Divider(height: 14.0, color: Color(0xFFFECACA)),
          Text(
            message,
            style: const TextStyle(fontSize: 12.0, color: AppColors.deepOnyx, height: 1.4),
          ),
          const SizedBox(height: 10.0),
          Row(
            children: [
              Expanded(
                child: ElevatedButton.icon(
                  style: ElevatedButton.styleFrom(
                    backgroundColor: AppColors.logisticsRed,
                    foregroundColor: Colors.white,
                    padding: const EdgeInsets.symmetric(vertical: 10.0, horizontal: 8.0),
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8.0)),
                  ),
                  onPressed: () => _copyToClipboard(context, '19006868', 'Hotline CSKH'),
                  icon: const Icon(Icons.phone_outlined, size: 15.0),
                  label: Text(
                    hotlineRaw.contains('1900') ? '1900-6868' : hotlineRaw,
                    style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.bold),
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
              ),
              const SizedBox(width: 8.0),
              Expanded(
                child: ElevatedButton.icon(
                  style: ElevatedButton.styleFrom(
                    backgroundColor: const Color(0xFF2563EB),
                    foregroundColor: Colors.white,
                    padding: const EdgeInsets.symmetric(vertical: 10.0, horizontal: 8.0),
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8.0)),
                  ),
                  onPressed: () => _copyToClipboard(context, zaloUrl, 'link Zalo OA'),
                  icon: const Icon(Icons.chat_bubble_outline_rounded, size: 15.0),
                  label: const Text(
                    'Zalo OA Velocity',
                    style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.bold),
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
