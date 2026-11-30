import 'package:flutter/material.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_typography.dart';
import '../../../core/theme/app_styles.dart';
import '../../../services/external_map_service.dart';
import '../mappers/driver_stop_cluster_helper.dart';

class MapStopPin extends StatelessWidget {
  final String label;
  final int orderCount;
  final bool isAllCompleted;
  final bool isPartial;
  final bool compact;
  final VoidCallback? onTap;

  const MapStopPin({
    super.key,
    required this.label,
    this.orderCount = 1,
    this.isAllCompleted = false,
    this.isPartial = false,
    this.compact = false,
    this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final Color pinColor = isAllCompleted
        ? Colors.green.shade700
        : isPartial
            ? Colors.amber.shade700
            : AppColors.logisticsRed;
    final bool hasMultiple = orderCount > 1;

    final Widget pin = Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Container(
          padding: EdgeInsets.symmetric(
            horizontal: hasMultiple ? (compact ? 7.0 : 8.0) : 0.0,
            vertical: hasMultiple ? (compact ? 3.0 : 4.0) : 0.0,
          ),
          constraints: hasMultiple
              ? BoxConstraints(minHeight: compact ? 24.0 : 28.0)
              : BoxConstraints.tightFor(
                  width: compact ? 26.0 : 30.0,
                  height: compact ? 26.0 : 30.0,
                ),
          decoration: BoxDecoration(
            color: pinColor,
            borderRadius: hasMultiple ? BorderRadius.circular(14.0) : null,
            shape: hasMultiple ? BoxShape.rectangle : BoxShape.circle,
            border: Border.all(color: AppColors.pureWhite, width: 2.0),
            boxShadow: AppStyles.softShadow,
          ),
          alignment: Alignment.center,
          child: hasMultiple
              ? Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      '#$label',
                      style: AppTypography.labelMd.copyWith(
                        color: AppColors.pureWhite,
                        fontWeight: FontWeight.w800,
                        fontSize: compact ? 10.0 : 11.0,
                      ),
                    ),
                    const SizedBox(width: 4.0),
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 4.0,
                        vertical: 1.0,
                      ),
                      decoration: BoxDecoration(
                        color: AppColors.deepOnyx,
                        borderRadius: BorderRadius.circular(8.0),
                      ),
                      child: Text(
                        '$orderCount đơn',
                        style: TextStyle(
                          color: Colors.amber.shade300,
                          fontWeight: FontWeight.w900,
                          fontSize: compact ? 8.5 : 9.5,
                        ),
                      ),
                    ),
                  ],
                )
              : Text(
                  label,
                  style: AppTypography.labelMd.copyWith(
                    color: AppColors.pureWhite,
                    fontWeight: FontWeight.bold,
                    fontSize: compact ? 10.5 : 12.0,
                  ),
                ),
        ),
        if (!compact)
          Container(
            width: 3.0,
            height: 6.0,
            color: pinColor,
          ),
      ],
    );

    if (onTap == null) return pin;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: pin,
    );
  }
}

void showDriverStopGroupSheet(
  BuildContext context,
  DriverStopLocationGroup group,
) {
  showModalBottomSheet<void>(
    context: context,
    backgroundColor: AppColors.pureWhite,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(18.0)),
    ),
    builder: (ctx) {
      return SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16.0, 14.0, 16.0, 18.0),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  const Icon(
                    Icons.flag_rounded,
                    color: AppColors.logisticsRed,
                    size: 20.0,
                  ),
                  const SizedBox(width: 8.0),
                  Expanded(
                    child: Text(
                      'Điểm dừng #${group.pointIndex} • ${group.orderCount} đơn hàng',
                      style: AppTypography.bodyMd.copyWith(
                        fontWeight: FontWeight.w800,
                        color: AppColors.deepOnyx,
                      ),
                    ),
                  ),
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 8.0,
                      vertical: 3.0,
                    ),
                    decoration: BoxDecoration(
                      color: group.isAllCompleted
                          ? Colors.green.shade50
                          : Colors.red.shade50,
                      borderRadius: BorderRadius.circular(10.0),
                    ),
                    child: Text(
                      '${group.completedCount}/${group.orderCount} xong',
                      style: TextStyle(
                        fontSize: 11.0,
                        fontWeight: FontWeight.bold,
                        color: group.isAllCompleted
                            ? Colors.green.shade800
                            : AppColors.logisticsRed,
                      ),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 6.0),
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Expanded(
                    child: Text(
                      '📍 ${group.address}',
                      style: AppTypography.bodyMd.copyWith(
                        color: AppColors.secondary,
                      ),
                    ),
                  ),
                  if (group.stops.any((s) => s['isActive'] == true && !isDriverStopDone(s))) ...[
                    const SizedBox(width: 8.0),
                    Tooltip(
                      message: 'Chỉ đường Google Maps',
                      child: Material(
                        color: const Color(0xFFF0F7FF),
                        shape: const CircleBorder(
                          side: BorderSide(color: Color(0xFFBFDBFE)),
                        ),
                        child: InkWell(
                          customBorder: const CircleBorder(),
                          onTap: () => ExternalMapService.openGoogleMapsDirections(
                            latitude: group.point.latitude,
                            longitude: group.point.longitude,
                            address: group.address,
                          ),
                          child: const SizedBox(
                            width: 34.0,
                            height: 34.0,
                            child: Icon(
                              Icons.directions_rounded,
                              size: 18.0,
                              color: Color(0xFF1A73E8),
                            ),
                          ),
                        ),
                      ),
                    ),
                  ],
                ],
              ),
              const SizedBox(height: 12.0),
              ConstrainedBox(
                constraints: const BoxConstraints(maxHeight: 260.0),
                child: ListView.separated(
                  shrinkWrap: true,
                  itemCount: group.stops.length,
                  separatorBuilder: (context, index) => const SizedBox(height: 8.0),
                  itemBuilder: (_, idx) {
                    final item = group.stops[idx];
                    final bool done = isDriverStopDone(item);
                    final String orderCode =
                        item['orderCode']?.toString() ?? 'Đơn #${idx + 1}';
                    final String status =
                        item['status']?.toString() ?? 'CHỜ THỰC HIỆN';
                    final String stopLabel =
                        item['stopType'] == 'PICKUP' || item['isPickup'] == true
                            ? 'Lấy hàng'
                            : 'Giao hàng';
                    final String customer =
                        item['receiverName']?.toString() ?? '';

                    return Container(
                      padding: const EdgeInsets.all(10.0),
                      decoration: BoxDecoration(
                        color: done
                            ? Colors.green.shade50.withValues(alpha: 0.6)
                            : AppColors.surfaceContainer,
                        borderRadius: BorderRadius.circular(10.0),
                        border: Border.all(
                          color: done
                              ? Colors.green.shade200
                              : AppColors.surfaceContainerHighest,
                        ),
                      ),
                      child: Row(
                        children: [
                          CircleAvatar(
                            radius: 12.0,
                            backgroundColor: done
                                ? Colors.green.shade700
                                : AppColors.logisticsRed,
                            child: Text(
                              '${item['index'] ?? (idx + 1)}',
                              style: const TextStyle(
                                color: Colors.white,
                                fontSize: 10.0,
                                fontWeight: FontWeight.bold,
                              ),
                            ),
                          ),
                          const SizedBox(width: 10.0),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  '$orderCode • $stopLabel',
                                  style: const TextStyle(
                                    fontWeight: FontWeight.w700,
                                    fontSize: 12.5,
                                    color: AppColors.deepOnyx,
                                  ),
                                ),
                                if (customer.isNotEmpty)
                                  Text(
                                    customer,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: const TextStyle(
                                      fontSize: 11.0,
                                      color: AppColors.secondary,
                                    ),
                                  ),
                              ],
                            ),
                          ),
                          const SizedBox(width: 8.0),
                          Text(
                            status,
                            style: TextStyle(
                              fontSize: 10.0,
                              fontWeight: FontWeight.bold,
                              color: done
                                  ? Colors.green.shade800
                                  : AppColors.logisticsRed,
                            ),
                          ),
                        ],
                      ),
                    );
                  },
                ),
              ),
            ],
          ),
        ),
      );
    },
  );
}
