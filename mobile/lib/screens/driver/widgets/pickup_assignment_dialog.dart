import 'package:flutter/material.dart';
import '../../../core/theme/app_colors.dart';
import '../../../services/alert_sound_service.dart';

class PickupAssignmentDialog extends StatefulWidget {
  final String routeCode;
  final List<Map<String, dynamic>> stops;
  final VoidCallback onAccept;
  final VoidCallback onReject;
  final bool isDeliveryRoute;
  final bool isDirectExpress;

  const PickupAssignmentDialog({
    super.key,
    required this.routeCode,
    required this.stops,
    required this.onAccept,
    required this.onReject,
    this.isDeliveryRoute = false,
    this.isDirectExpress = false,
  });

  static Future<void> show(
    BuildContext context, {
    required String routeCode,
    required List<Map<String, dynamic>> stops,
    required VoidCallback onAccept,
    required VoidCallback onReject,
    bool isDeliveryRoute = false,
    bool isDirectExpress = false,
  }) async {
    return showDialog(
      context: context,
      barrierDismissible: true,
      builder: (ctx) => PickupAssignmentDialog(
        routeCode: routeCode,
        stops: stops,
        onAccept: onAccept,
        onReject: onReject,
        isDeliveryRoute: isDeliveryRoute,
        isDirectExpress: isDirectExpress,
      ),
    );
  }

  @override
  State<PickupAssignmentDialog> createState() => _PickupAssignmentDialogState();
}

class _PickupAssignmentDialogState extends State<PickupAssignmentDialog> {
  @override
  void initState() {
    super.initState();
    AlertSoundService().playAlert(NavAlertSoundType.newOrderAlert, loop: true);
  }

  @override
  void dispose() {
    AlertSoundService().stopAlert();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final bool isDelivery = widget.isDeliveryRoute;
    final bool isExpress = widget.isDirectExpress;
    final int matchedCount = widget.stops
        .where((s) => isExpress
            ? true
            : isDelivery
                ? (s['stopType'] == 'DELIVERY' || s['isPickup'] == false)
                : (s['isPickup'] == true || s['stopType'] == 'PICKUP'))
        .length;
    final int totalCount = widget.stops.length;
    final int displayStopCount = matchedCount > 0 ? matchedCount : totalCount;

    return Dialog(
      backgroundColor: AppColors.pureWhite,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
      insetPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 24),
      child: Container(
        constraints: const BoxConstraints(maxWidth: 420),
        padding: const EdgeInsets.all(20.0),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            // Top Badge & Close button
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                  decoration: BoxDecoration(
                    color: isDelivery ? const Color(0xFFFFFBEB) : const Color(0xFFEFF6FF),
                    borderRadius: BorderRadius.circular(8),
                    border: Border.all(
                      color: isDelivery ? const Color(0xFFFDE68A) : const Color(0xFFBFDBFE),
                    ),
                  ),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(
                        isExpress
                            ? Icons.bolt
                            : (isDelivery ? Icons.local_shipping_outlined : Icons.electric_moped),
                        color: isExpress
                            ? const Color(0xFF059669)
                            : (isDelivery ? const Color(0xFFD97706) : const Color(0xFF2563EB)),
                        size: 16,
                      ),
                      const SizedBox(width: 6),
                      Text(
                        isExpress
                            ? 'HỎA TỐC 2H TRỰC TIẾP'
                            : (isDelivery ? 'ĐIỀU PHỐI GIAO HÀNG' : 'ĐIỀU PHỐI LẤY HÀNG'),
                        style: TextStyle(
                          fontSize: 11,
                          fontWeight: FontWeight.bold,
                          color: isExpress
                              ? const Color(0xFF065F46)
                              : (isDelivery ? const Color(0xFFB45309) : const Color(0xFF1E40AF)),
                          letterSpacing: 0.5,
                        ),
                      ),
                    ],
                  ),
                ),
                IconButton(
                  icon: const Icon(Icons.close, color: AppColors.secondary, size: 20),
                  padding: EdgeInsets.zero,
                  constraints: const BoxConstraints(),
                  onPressed: () {
                    AlertSoundService().stopAlert();
                    Navigator.pop(context);
                  },
                ),
              ],
            ),
            const SizedBox(height: 12),

            // Title
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        isExpress
                            ? 'Có Chuyến Giao Hỏa Tốc Mới!'
                            : (isDelivery ? 'Có Lộ Trình Giao Hàng Mới!' : 'Có Lộ Trình Gom Hàng Mới!'),
                        style: const TextStyle(
                          fontSize: 18,
                          fontWeight: FontWeight.w900,
                          color: AppColors.deepOnyx,
                        ),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        'Mã chuyến: ${widget.routeCode}',
                        style: const TextStyle(
                          fontSize: 12,
                          fontWeight: FontWeight.w600,
                          color: Color(0xFFD97706),
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
            const SizedBox(height: 14),

            // Stat Summary Cards
            Container(
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: const Color(0xFFF8FAFC),
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: const Color(0xFFE2E8F0)),
              ),
              child: Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          isDelivery ? 'Điểm cần giao' : 'Điểm cần lấy',
                          style: const TextStyle(fontSize: 11, color: AppColors.secondary),
                        ),
                        const SizedBox(height: 2),
                        Text(
                          '$displayStopCount địa điểm',
                          style: const TextStyle(fontSize: 14, fontWeight: FontWeight.bold, color: AppColors.deepOnyx),
                        ),
                      ],
                    ),
                  ),
                  Container(width: 1, height: 30, color: const Color(0xFFCBD5E1)),
                  const SizedBox(width: 12),
                  const Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text('Thời gian dự kiến', style: TextStyle(fontSize: 11, color: AppColors.secondary)),
                        SizedBox(height: 2),
                        Text(
                          '~15 - 30 phút',
                          style: TextStyle(fontSize: 14, fontWeight: FontWeight.bold, color: Color(0xFF166534)),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 14),

            // Stop List Preview
            Text(
              isDelivery ? 'Danh sách điểm giao hàng:' : 'Danh sách điểm lấy hàng:',
              style: const TextStyle(fontSize: 12, fontWeight: FontWeight.bold, color: AppColors.deepOnyx),
            ),
            const SizedBox(height: 8),

            Flexible(
              child: Container(
                constraints: const BoxConstraints(maxHeight: 180),
                decoration: BoxDecoration(
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(color: const Color(0xFFF1F5F9)),
                ),
                child: ListView.separated(
                  shrinkWrap: true,
                  itemCount: widget.stops.length,
                  separatorBuilder: (_, index) => const Divider(height: 1, color: Color(0xFFF1F5F9)),
                  itemBuilder: (ctx, idx) {
                    final stop = widget.stops[idx];
                    final orderCode = stop['orderCode'] ?? 'ORD-$idx';
                    final address = stop['address'] ?? 'Địa chỉ lấy hàng';
                    final receiverName = stop['receiverName'] ?? 'Người gửi';

                    return Padding(
                      padding: const EdgeInsets.symmetric(vertical: 8.0, horizontal: 4.0),
                      child: Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Container(
                            width: 22,
                            height: 22,
                            alignment: Alignment.center,
                            decoration: BoxDecoration(
                              color: const Color(0xFF2563EB),
                              borderRadius: BorderRadius.circular(6),
                            ),
                            child: Text(
                              '${idx + 1}',
                              style: const TextStyle(color: Colors.white, fontSize: 11, fontWeight: FontWeight.bold),
                            ),
                          ),
                          const SizedBox(width: 10),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Row(
                                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                  children: [
                                    Text(
                                      orderCode,
                                      style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 12, color: AppColors.deepOnyx),
                                    ),
                                    const SizedBox(width: 8),
                                    Expanded(
                                      child: Text(
                                        receiverName,
                                        style: const TextStyle(fontSize: 11, color: AppColors.secondary, fontWeight: FontWeight.w500),
                                        overflow: TextOverflow.ellipsis,
                                        textAlign: TextAlign.end,
                                      ),
                                    ),
                                  ],
                                ),
                                const SizedBox(height: 2),
                                Text(
                                  address,
                                  style: const TextStyle(fontSize: 11, color: Color(0xFF64748B), height: 1.3),
                                  maxLines: 2,
                                  overflow: TextOverflow.ellipsis,
                                ),
                              ],
                            ),
                          ),
                        ],
                      ),
                    );
                  },
                ),
              ),
            ),
            const SizedBox(height: 18),

            // Action Buttons
            Row(
              children: [
                Expanded(
                  flex: 2,
                  child: OutlinedButton(
                    onPressed: () {
                      AlertSoundService().stopAlert();
                      Navigator.pop(context);
                      widget.onReject();
                    },
                    style: OutlinedButton.styleFrom(
                      padding: const EdgeInsets.symmetric(vertical: 12),
                      side: const BorderSide(color: Color(0xFFEF4444), width: 1.2),
                      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                    ),
                    child: const Text(
                      'TỪ CHỐI',
                      style: TextStyle(
                        fontWeight: FontWeight.bold,
                        fontSize: 13,
                        color: Color(0xFFDC2626),
                      ),
                    ),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  flex: 3,
                  child: ElevatedButton.icon(
                    onPressed: () {
                      AlertSoundService().stopAlert();
                      Navigator.pop(context);
                      widget.onAccept();
                    },
                    icon: Icon(
                      isDelivery ? Icons.qr_code_scanner : Icons.check_circle_outline,
                      size: 18,
                    ),
                    label: Text(
                      isDelivery ? 'QUÉT NHẬN CHUYẾN XE' : 'NHẬN LỘ TRÌNH',
                      style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 13, letterSpacing: 0.3),
                    ),
                    style: ElevatedButton.styleFrom(
                      backgroundColor: isDelivery ? const Color(0xFFD97706) : const Color(0xFF16A34A),
                      foregroundColor: AppColors.pureWhite,
                      padding: const EdgeInsets.symmetric(vertical: 12),
                      elevation: 2,
                      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                    ),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
