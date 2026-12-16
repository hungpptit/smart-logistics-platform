import 'package:flutter/material.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_styles.dart';
import '../../../core/theme/app_typography.dart';

class OrderRouteChecklistCard extends StatefulWidget {
  final List<dynamic> checklist;
  final List<dynamic> statusHistory;
  final String title;

  const OrderRouteChecklistCard({
    super.key,
    required this.checklist,
    this.statusHistory = const [],
    this.title = 'Lộ trình hành trình đơn hàng',
  });

  @override
  State<OrderRouteChecklistCard> createState() => _OrderRouteChecklistCardState();
}

class _OrderRouteChecklistCardState extends State<OrderRouteChecklistCard> {
  bool _showRawHistory = false;

  String _formatTime(dynamic raw) {
    if (raw == null) return '';
    final parsed = DateTime.tryParse(raw.toString())?.toLocal();
    if (parsed == null) return raw.toString();
    final hh = parsed.hour.toString().padLeft(2, '0');
    final mm = parsed.minute.toString().padLeft(2, '0');
    final dd = parsed.day.toString().padLeft(2, '0');
    final mo = parsed.month.toString().padLeft(2, '0');
    return '$hh:$mm $dd/$mo/${parsed.year}';
  }

  String _translateStatus(String status) {
    switch (status) {
      case 'CREATED':
        return 'Đã tạo đơn';
      case 'READY_FOR_PICKUP':
        return 'Chờ lấy hàng';
      case 'PICKUP_ASSIGNED':
        return 'Đã phân công lấy hàng';
      case 'PICKING':
        return 'Đang lấy hàng';
      case 'PICK_FAILED':
        return 'Lấy hàng thất bại';
      case 'PICKED_UP':
        return 'Đã lấy hàng';
      case 'ARRIVED_ORIGIN_FACILITY':
        return 'Đã đến bưu cục gửi';
      case 'READY_FOR_DISPATCH':
        return 'Sẵn sàng trung chuyển';
      case 'IN_TRANSIT':
        return 'Đang trung chuyển giữa các kho';
      case 'AT_HUB':
        return 'Tại kho phân loại';
      case 'OUT_FOR_DELIVERY':
        return 'Đang giao hàng';
      case 'DELIVERED':
        return 'Giao hàng thành công';
      case 'DELIVERY_FAILED':
        return 'Giao hàng thất bại';
      case 'RETURNING':
        return 'Đang chuyển hoàn';
      case 'RETURNED':
        return 'Đã hoàn trả';
      case 'COMPLETED':
        return 'Đã hoàn thành';
      case 'CANCELLED':
        return 'Đơn hàng đã hủy';
      default:
        return status;
    }
  }

  @override
  Widget build(BuildContext context) {
    final steps = widget.checklist.whereType<Map>().toList();
    final doneCount = steps.where((s) => s['isDone'] == true).length;

    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(20.0),
      decoration: BoxDecoration(
        color: AppColors.pureWhite,
        borderRadius: AppStyles.roundedXl,
        border: Border.all(color: AppColors.surfaceContainerHighest),
        boxShadow: AppStyles.ambientShadow,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Expanded(
                child: Text(
                  widget.title,
                  style: AppTypography.headlineMd.copyWith(
                    fontWeight: FontWeight.bold,
                    color: AppColors.deepOnyx,
                  ),
                ),
              ),
              if (steps.isNotEmpty)
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 8.0, vertical: 3.0),
                  decoration: BoxDecoration(
                    color: AppColors.surfaceContainerLow,
                    borderRadius: BorderRadius.circular(12.0),
                  ),
                  child: Text(
                    '$doneCount/${steps.length} chặng',
                    style: AppTypography.labelMd.copyWith(
                      color: AppColors.secondary,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
            ],
          ),
          const SizedBox(height: 18.0),
          if (steps.isEmpty)
            Text(
              'Chưa có thông tin cập nhật hành trình.',
              style: AppTypography.bodyMd.copyWith(color: AppColors.secondary),
            )
          else
            Column(
              children: List.generate(steps.length, (idx) {
                final step = steps[idx];
                final isLast = idx == steps.length - 1;
                final state = step['state']?.toString() ?? 'upcoming';
                final isCurrent = state == 'current';
                final isCompleted = state == 'completed';
                final isUpcoming = state == 'upcoming';
                final isDone = step['isDone'] == true;
                final isDeliveredSuccess = isCurrent && step['key'] == 'DELIVERED';
                final isBranch = isCurrent && step['isBranchStep'] == true;

                final Color accentColor = isDeliveredSuccess
                    ? AppColors.emeraldSuccess
                    : isBranch
                        ? Colors.amber.shade700
                        : AppColors.logisticsRed;

                return IntrinsicHeight(
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Column(
                        children: [
                          Container(
                            width: 22.0,
                            height: 22.0,
                            margin: const EdgeInsets.only(top: 2.0),
                            decoration: BoxDecoration(
                              color: isCurrent
                                  ? accentColor
                                  : isCompleted
                                      ? Colors.grey.shade200
                                      : AppColors.pureWhite,
                              shape: BoxShape.circle,
                              border: Border.all(
                                color: isCurrent
                                    ? accentColor
                                    : isCompleted
                                        ? Colors.grey.shade400
                                        : Colors.grey.shade300,
                                width: isUpcoming ? 1.8 : 1.0,
                              ),
                            ),
                            child: isDone
                                ? Icon(
                                    isBranch ? Icons.warning_amber_rounded : Icons.check,
                                    size: 13.0,
                                    color: isCurrent ? Colors.white : Colors.grey.shade600,
                                  )
                                : null,
                          ),
                          if (!isLast)
                            Expanded(
                              child: Container(
                                width: 2.0,
                                margin: const EdgeInsets.symmetric(vertical: 4.0),
                                color: isUpcoming ? Colors.grey.shade200 : Colors.grey.shade300,
                              ),
                            ),
                        ],
                      ),
                      const SizedBox(width: 12.0),
                      Expanded(
                        child: Container(
                          margin: EdgeInsets.only(bottom: isLast ? 0.0 : 14.0),
                          padding: isCurrent ? const EdgeInsets.all(12.0) : EdgeInsets.zero,
                          decoration: isCurrent
                              ? BoxDecoration(
                                  color: isDeliveredSuccess
                                      ? const Color(0xFFECFDF5)
                                      : isBranch
                                          ? const Color(0xFFFFFBEB)
                                          : const Color(0xFFFEF2F2),
                                  borderRadius: BorderRadius.circular(10.0),
                                  border: Border.all(
                                    color: accentColor.withValues(alpha: 0.35),
                                  ),
                                )
                              : null,
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Row(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Expanded(
                                    child: Text(
                                      step['title']?.toString() ?? '',
                                      style: AppTypography.bodyMd.copyWith(
                                        fontWeight: isCurrent ? FontWeight.bold : FontWeight.w600,
                                        color: isCurrent
                                            ? accentColor
                                            : isCompleted
                                                ? Colors.grey.shade600
                                                : Colors.grey.shade400,
                                      ),
                                    ),
                                  ),
                                  if (isCurrent) ...[
                                    const SizedBox(width: 6.0),
                                    Container(
                                      padding: const EdgeInsets.symmetric(horizontal: 6.0, vertical: 2.0),
                                      decoration: BoxDecoration(
                                        color: accentColor,
                                        borderRadius: BorderRadius.circular(4.0),
                                      ),
                                      child: Text(
                                        isDeliveredSuccess ? 'HOÀN TẤT' : 'HIỆN TẠI',
                                        style: const TextStyle(
                                          color: Colors.white,
                                          fontSize: 9.0,
                                          fontWeight: FontWeight.w800,
                                        ),
                                      ),
                                    ),
                                  ],
                                ],
                              ),
                              if ((step['subtitle']?.toString() ?? '').isNotEmpty) ...[
                                const SizedBox(height: 4.0),
                                Text(
                                  step['subtitle'].toString(),
                                  style: AppTypography.labelLg.copyWith(
                                    color: isCurrent
                                        ? AppColors.deepOnyx
                                        : isCompleted
                                            ? Colors.grey.shade500
                                            : Colors.grey.shade400,
                                    fontStyle: isUpcoming ? FontStyle.normal : FontStyle.italic,
                                  ),
                                ),
                              ],
                              if (step['timestamp'] != null && !isUpcoming) ...[
                                const SizedBox(height: 4.0),
                                Text(
                                  _formatTime(step['timestamp']),
                                  style: AppTypography.labelMd.copyWith(
                                    color: isCurrent ? Colors.grey.shade700 : Colors.grey.shade500,
                                  ),
                                ),
                              ],
                              if ((step['actor']?.toString() ?? '').isNotEmpty && !isUpcoming) ...[
                                const SizedBox(height: 2.0),
                                Text(
                                  'Thực hiện bởi: ${step['actor']}',
                                  style: TextStyle(
                                    fontSize: 10.0,
                                    fontWeight: FontWeight.w600,
                                    color: Colors.grey.shade500,
                                  ),
                                ),
                              ],
                            ],
                          ),
                        ),
                      ),
                    ],
                  ),
                );
              }),
            ),
          if (widget.statusHistory.isNotEmpty) ...[
            const SizedBox(height: 8.0),
            const Divider(height: 16.0),
            InkWell(
              onTap: () => setState(() => _showRawHistory = !_showRawHistory),
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: 4.0),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(
                      _showRawHistory ? Icons.expand_less : Icons.expand_more,
                      size: 18.0,
                      color: AppColors.secondary,
                    ),
                    const SizedBox(width: 4.0),
                    Text(
                      _showRawHistory
                          ? 'Ẩn nhật ký sự kiện chi tiết'
                          : 'Xem nhật ký sự kiện chi tiết (${widget.statusHistory.length})',
                      style: AppTypography.labelMd.copyWith(
                        color: AppColors.secondary,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ],
                ),
              ),
            ),
            if (_showRawHistory) ...[
              const SizedBox(height: 10.0),
              ...List.generate(widget.statusHistory.length, (i) {
                final h = widget.statusHistory[widget.statusHistory.length - 1 - i];
                final st = h['status']?.toString() ?? '';
                final rsn = (h['reason']?.toString() ?? '')
                    .replaceAll(
                      RegExp(r'\s*\[(?:Cảnh báo GPS|req):[^\]]*\]', caseSensitive: false),
                      '',
                    )
                    .trim();
                final tm = _formatTime(h['createdAt']);
                return Padding(
                  padding: const EdgeInsets.only(bottom: 10.0, left: 6.0),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          Expanded(
                            child: Text(
                              _translateStatus(st),
                              style: AppTypography.labelLg.copyWith(
                                fontWeight: FontWeight.w700,
                                color: AppColors.deepOnyx,
                              ),
                            ),
                          ),
                          Text(
                            tm,
                            style: AppTypography.labelMd.copyWith(color: AppColors.secondary),
                          ),
                        ],
                      ),
                      if (rsn.isNotEmpty)
                        Padding(
                          padding: const EdgeInsets.only(top: 2.0),
                          child: Text(
                            '"$rsn"',
                            style: AppTypography.labelMd.copyWith(
                              color: AppColors.secondary,
                              fontStyle: FontStyle.italic,
                            ),
                          ),
                        ),
                    ],
                  ),
                );
              }),
            ],
          ],
        ],
      ),
    );
  }
}
