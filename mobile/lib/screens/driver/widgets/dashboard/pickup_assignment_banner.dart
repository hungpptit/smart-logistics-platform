import 'package:flutter/material.dart';

class PickupAssignmentBanner extends StatelessWidget {
  final String routeCode;
  final int stopCount;
  final bool isDirectExpress;
  final VoidCallback onReject;
  final VoidCallback onView;

  const PickupAssignmentBanner({
    super.key,
    required this.routeCode,
    required this.stopCount,
    this.isDirectExpress = false,
    required this.onReject,
    required this.onView,
  });

  @override
  Widget build(BuildContext context) {
    return Container(
      margin: const EdgeInsets.only(bottom: 20.0),
      padding: const EdgeInsets.all(14.0),
      decoration: BoxDecoration(
        color: isDirectExpress ? const Color(0xFFECFDF5) : const Color(0xFFEFF6FF),
        borderRadius: BorderRadius.circular(12.0),
        border: Border.all(
          color: isDirectExpress ? const Color(0xFF10B981) : const Color(0xFF3B82F6),
          width: 1.5,
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(
                isDirectExpress ? Icons.bolt : Icons.electric_moped,
                color: isDirectExpress ? const Color(0xFF047857) : const Color(0xFF1D4ED8),
                size: 24,
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  isDirectExpress
                      ? '⚡ Điều phối Chuyến Hỏa Tốc 2h [$routeCode]'
                      : 'Bưu cục điều phối Lộ Trình Gom Hàng [$routeCode]',
                  style: TextStyle(
                    fontWeight: FontWeight.bold,
                    fontSize: 13,
                    color: isDirectExpress ? const Color(0xFF065F46) : const Color(0xFF1E40AF),
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 6),
          Text(
            isDirectExpress
                ? 'Chuyến giao Hỏa tốc trực tiếp ($stopCount điểm dừng: lấy tận nơi và giao thẳng cho người nhận trong 2h). Bấm bên dưới để nhận chuyến hoặc từ chối.'
                : 'Có $stopCount điểm lấy hàng cần gom từ nhà khách/shop. Vui lòng bấm bên dưới để xem chi tiết và xác nhận nhận chuyến hoặc từ chối.',
            style: TextStyle(
              fontSize: 11,
              color: isDirectExpress ? const Color(0xFF065F46) : const Color(0xFF1E3A8A),
              height: 1.3,
            ),
          ),
          const SizedBox(height: 12),
          Row(
            children: [
              Expanded(
                flex: 2,
                child: OutlinedButton(
                  onPressed: onReject,
                  style: OutlinedButton.styleFrom(
                    side: const BorderSide(color: Color(0xFFEF4444), width: 1.2),
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
                    padding: const EdgeInsets.symmetric(vertical: 10),
                  ),
                  child: const Text(
                    'TỪ CHỐI',
                    style: TextStyle(
                      color: Color(0xFFDC2626),
                      fontWeight: FontWeight.bold,
                      fontSize: 12,
                    ),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                flex: 3,
                child: ElevatedButton.icon(
                  onPressed: onView,
                  icon: const Icon(Icons.assignment_turned_in, size: 16),
                  label: const Text(
                    'XEM & NHẬN LỘ TRÌNH',
                    style: TextStyle(fontWeight: FontWeight.bold, fontSize: 12),
                  ),
                  style: ElevatedButton.styleFrom(
                    backgroundColor: const Color(0xFF16A34A),
                    foregroundColor: Colors.white,
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
                    padding: const EdgeInsets.symmetric(vertical: 10),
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
