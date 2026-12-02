import 'package:flutter/material.dart';
import '../../../../core/theme/app_colors.dart';

class ToolBadgesRow extends StatelessWidget {
  final List<String> toolsUsed;

  const ToolBadgesRow({super.key, required this.toolsUsed});

  static const Map<String, ({String label, IconData icon})> _toolMeta = {
    'track_order': (label: 'Tra cứu lộ trình', icon: Icons.search_rounded),
    'get_customer_orders': (label: 'Danh sách đơn', icon: Icons.inventory_2_outlined),
    'get_order_details': (label: 'Chi tiết cước & kiện', icon: Icons.receipt_long_outlined),
    'get_assigned_shipper': (label: 'Thông tin shipper', icon: Icons.local_shipping_outlined),
    'estimate_shipping_fee': (label: 'Ước tính cước', icon: Icons.calculate_outlined),
    'find_nearest_station': (label: 'Bưu cục gần nhất', icon: Icons.store_mall_directory_outlined),
    'cancel_order': (label: 'Yêu cầu hủy đơn', icon: Icons.cancel_outlined),
    'update_delivery_info': (label: 'Đổi thông tin giao', icon: Icons.edit_location_alt_outlined),
    'reschedule_delivery': (label: 'Hẹn lại ngày giao', icon: Icons.event_repeat_outlined),
    'create_draft_order': (label: 'Tạo đơn nháp', icon: Icons.add_box_outlined),
    'escalate_to_human': (label: 'Tổng đài CSKH', icon: Icons.headset_mic_outlined),
  };

  @override
  Widget build(BuildContext context) {
    if (toolsUsed.isEmpty) return const SizedBox.shrink();

    return Padding(
      padding: const EdgeInsets.only(bottom: 8.0),
      child: Wrap(
        spacing: 6.0,
        runSpacing: 6.0,
        children: toolsUsed.map((tool) {
          final meta = _toolMeta[tool];
          return Container(
            padding: const EdgeInsets.symmetric(horizontal: 8.0, vertical: 3.0),
            decoration: BoxDecoration(
              color: const Color(0xFFFEF2F2),
              borderRadius: BorderRadius.circular(6.0),
              border: Border.all(color: AppColors.logisticsRed.withValues(alpha: 0.25)),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(
                  meta?.icon ?? Icons.bolt_rounded,
                  size: 12.0,
                  color: AppColors.logisticsRed,
                ),
                const SizedBox(width: 4.0),
                Text(
                  meta?.label ?? tool,
                  style: const TextStyle(
                    fontSize: 10.5,
                    fontWeight: FontWeight.w700,
                    color: AppColors.logisticsRed,
                  ),
                ),
              ],
            ),
          );
        }).toList(),
      ),
    );
  }
}
