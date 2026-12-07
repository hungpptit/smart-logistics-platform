import 'package:flutter/material.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_typography.dart';
import '../../../core/theme/app_styles.dart';
import '../../../services/external_map_service.dart';
import '../mappers/driver_stop_cluster_helper.dart';

class MapStopPin extends StatelessWidget {
  static const Color activeBlue = Color(0xFF1D4ED8);
  static const Color upcomingSlate = Color(0xFF475569);
  static const Color partialAmber = Color(0xFFD97706);
  static const Color completedGreen = Color(0xFF15803D);

  final String label;
  final int orderCount;
  final bool isActive;
  final bool isAllCompleted;
  final bool isPartial;
  final bool compact;
  final VoidCallback? onTap;

  const MapStopPin({
    super.key,
    required this.label,
    this.orderCount = 1,
    this.isActive = false,
    this.isAllCompleted = false,
    this.isPartial = false,
    this.compact = false,
    this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final bool highlightActive = isActive && !isAllCompleted;
    // Active stops always keep Royal Blue even when partially done so drivers
    // don't confuse them with amber speed-camera pins mid-stop.
    final Color pinColor = isAllCompleted
        ? completedGreen
        : highlightActive
            ? activeBlue
            : isPartial
                ? partialAmber
                : upcomingSlate;
    final bool hasMultiple = orderCount > 1;
    final double borderWidth = highlightActive ? 2.5 : 2.0;
    final double circleSize = compact
        ? (highlightActive ? 28.0 : 24.0)
        : (highlightActive ? 34.0 : 30.0);

    final Widget pin = Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Container(
          padding: EdgeInsets.symmetric(
            horizontal: hasMultiple ? (compact ? 7.0 : 8.0) : 0.0,
            vertical: hasMultiple
                ? (compact ? (highlightActive ? 3.5 : 3.0) : (highlightActive ? 4.5 : 4.0))
                : 0.0,
          ),
          constraints: hasMultiple
              ? BoxConstraints(minHeight: compact ? (highlightActive ? 26.0 : 24.0) : (highlightActive ? 30.0 : 28.0))
              : BoxConstraints.tightFor(
                  width: circleSize,
                  height: circleSize,
                ),
          decoration: BoxDecoration(
            color: pinColor,
            borderRadius: hasMultiple ? BorderRadius.circular(14.0) : null,
            shape: hasMultiple ? BoxShape.rectangle : BoxShape.circle,
            border: Border.all(color: AppColors.pureWhite, width: borderWidth),
            boxShadow: highlightActive
                ? [
                    BoxShadow(
                      color: activeBlue.withValues(alpha: 0.42),
                      blurRadius: 8.0,
                      offset: const Offset(0, 2),
                    ),
                    ...AppStyles.softShadow,
                  ]
                : AppStyles.softShadow,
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

void showDriverFacilitySheet(
  BuildContext context, {
  required String name,
  required String code,
  required String address,
  required double latitude,
  required double longitude,
  required bool isPickupHub,
}) {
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
                  Container(
                    padding: const EdgeInsets.all(8.0),
                    decoration: BoxDecoration(
                      color: const Color(0xFFEFF6FF),
                      borderRadius: BorderRadius.circular(10.0),
                    ),
                    child: const Icon(
                      Icons.warehouse_rounded,
                      color: Color(0xFF312E81),
                      size: 20.0,
                    ),
                  ),
                  const SizedBox(width: 10.0),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          isPickupHub
                              ? 'Bưu cục quản lý (Kho đích bàn giao)'
                              : 'Bưu cục xuất phát giao hàng',
                          style: TextStyle(
                            fontSize: 11.0,
                            fontWeight: FontWeight.w700,
                            color: Colors.indigo.shade700,
                          ),
                        ),
                        Text(
                          name.isNotEmpty ? name : 'Bưu cục ($code)',
                          style: AppTypography.bodyMd.copyWith(
                            fontWeight: FontWeight.w800,
                            color: AppColors.deepOnyx,
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
              if (code.isNotEmpty) ...[
                const SizedBox(height: 8.0),
                Text(
                  'Mã bưu cục: $code',
                  style: const TextStyle(
                    fontSize: 12.0,
                    fontWeight: FontWeight.w600,
                    color: AppColors.secondary,
                  ),
                ),
              ],
              if (address.isNotEmpty) ...[
                const SizedBox(height: 6.0),
                Text(
                  '📍 $address',
                  style: AppTypography.bodyMd.copyWith(color: AppColors.secondary),
                ),
              ],
              const SizedBox(height: 12.0),
              SizedBox(
                width: double.infinity,
                child: OutlinedButton.icon(
                  onPressed: () => ExternalMapService.openGoogleMapsDirections(
                    latitude: latitude,
                    longitude: longitude,
                    address: address.isNotEmpty ? address : name,
                  ),
                  icon: const Icon(Icons.directions_rounded, size: 18.0),
                  label: const Text('Mở chỉ đường đến Bưu cục'),
                ),
              ),
            ],
          ),
        ),
      );
    },
  );
}

class MapHubPin extends StatelessWidget {
  static const Color hubIndigo = Color(0xFF312E81);
  final String code;
  final bool isPickupHub;
  final bool isHighlighted;
  final bool compact;
  final VoidCallback? onTap;

  const MapHubPin({
    super.key,
    required this.code,
    this.isPickupHub = false,
    this.isHighlighted = false,
    this.compact = false,
    this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final String prefix = isPickupHub ? 'KHO ĐÍCH' : 'KHO';
    final Widget pin = Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Container(
          padding: EdgeInsets.symmetric(
            horizontal: compact ? 7.0 : 9.0,
            vertical: compact ? 3.5 : 4.5,
          ),
          decoration: BoxDecoration(
            color: hubIndigo,
            borderRadius: BorderRadius.circular(14.0),
            border: Border.all(
              color: isHighlighted ? Colors.amber.shade300 : AppColors.pureWhite,
              width: isHighlighted ? 2.5 : 2.0,
            ),
            boxShadow: AppStyles.softShadow,
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(
                Icons.warehouse_rounded,
                color: Colors.amber.shade300,
                size: compact ? 12.0 : 14.0,
              ),
              const SizedBox(width: 4.0),
              Flexible(
                child: Text(
                  '$prefix: $code',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    color: AppColors.pureWhite,
                    fontWeight: FontWeight.w800,
                    fontSize: compact ? 9.5 : 10.5,
                  ),
                ),
              ),
            ],
          ),
        ),
        if (!compact)
          Container(
            width: 3.0,
            height: 6.0,
            color: hubIndigo,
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

class RouteLegStrip extends StatelessWidget {
  final List<DriverRouteLeg> legs;
  final bool isPickupRoute;
  final ValueChanged<DriverRouteLeg>? onTapLeg;

  const RouteLegStrip({
    super.key,
    required this.legs,
    required this.isPickupRoute,
    this.onTapLeg,
  });

  @override
  Widget build(BuildContext context) {
    if (legs.isEmpty) return const SizedBox.shrink();
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.fromLTRB(12.0, 10.0, 12.0, 12.0),
      decoration: BoxDecoration(
        color: AppColors.pureWhite,
        borderRadius: AppStyles.roundedXl,
        border: Border.all(color: AppColors.surfaceContainerHighest),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(
            isPickupRoute
                ? 'Lộ trình lấy hàng (Tài xế → Điểm lấy → Kho đích)'
                : 'Lộ trình giao hàng (Kho xuất phát → Điểm giao)',
            style: const TextStyle(
              fontSize: 11.0,
              fontWeight: FontWeight.w800,
              color: AppColors.deepOnyx,
            ),
          ),
          const SizedBox(height: 8.0),
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(
              children: [
                for (int i = 0; i < legs.length; i++) ...[
                  if (i > 0)
                    const Padding(
                      padding: EdgeInsets.symmetric(horizontal: 4.0),
                      child: Icon(
                        Icons.arrow_forward_rounded,
                        size: 13.0,
                        color: AppColors.secondary,
                      ),
                    ),
                  _buildLegChip(legs[i]),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildLegChip(DriverRouteLeg leg) {
    final bool isHub = leg.kind == 'DEPOT' || leg.kind == 'RETURN';
    final bool isDriver = leg.kind == 'DRIVER';
    final Color bg = leg.isActive
        ? MapStopPin.activeBlue
        : leg.isCompleted
            ? const Color(0xFFECFDF5)
            : isHub
                ? const Color(0xFFEEF2FF)
                : isDriver
                    ? const Color(0xFFF0FDF4)
                    : const Color(0xFFF8FAFC);
    final Color border = leg.isActive
        ? MapStopPin.activeBlue
        : leg.isCompleted
            ? Colors.green.shade300
            : isHub
                ? Colors.indigo.shade200
                : const Color(0xFFCBD5E1);
    final Color fg = leg.isActive
        ? AppColors.pureWhite
        : leg.isCompleted
            ? Colors.green.shade800
            : isHub
                ? const Color(0xFF312E81)
                : AppColors.deepOnyx;

    return GestureDetector(
      onTap: onTapLeg != null ? () => onTapLeg!(leg) : null,
      child: Container(
        constraints: const BoxConstraints(maxWidth: 136.0),
        padding: const EdgeInsets.symmetric(horizontal: 8.0, vertical: 6.0),
        decoration: BoxDecoration(
          color: bg,
          borderRadius: BorderRadius.circular(10.0),
          border: Border.all(color: border),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              leg.label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontSize: 10.5,
                fontWeight: FontWeight.w800,
                color: fg,
              ),
            ),
            if (leg.sublabel != null && leg.sublabel!.trim().isNotEmpty)
              Text(
                leg.sublabel!,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  fontSize: 9.0,
                  color: leg.isActive
                      ? Colors.white.withValues(alpha: 0.85)
                      : AppColors.secondary,
                ),
              ),
          ],
        ),
      ),
    );
  }
}

void showDriverRouteLegsSheet(
  BuildContext context, {
  required List<DriverRouteLeg> legs,
  required bool isPickupRoute,
  ValueChanged<DriverRouteLeg>? onSelectLeg,
}) {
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
              Text(
                isPickupRoute
                    ? 'Chi tiết lộ trình lấy hàng'
                    : 'Chi tiết lộ trình giao hàng',
                style: AppTypography.bodyMd.copyWith(
                  fontWeight: FontWeight.w800,
                  color: AppColors.deepOnyx,
                ),
              ),
              const SizedBox(height: 10.0),
              ConstrainedBox(
                constraints: const BoxConstraints(maxHeight: 320.0),
                child: ListView.separated(
                  shrinkWrap: true,
                  itemCount: legs.length,
                  separatorBuilder: (context, index) => const SizedBox(height: 8.0),
                  itemBuilder: (_, idx) {
                    final leg = legs[idx];
                    final IconData icon = leg.kind == 'DRIVER'
                        ? Icons.my_location_rounded
                        : (leg.kind == 'DEPOT' || leg.kind == 'RETURN')
                            ? Icons.warehouse_rounded
                            : (leg.isCompleted
                                ? Icons.check_circle_rounded
                                : Icons.flag_rounded);
                    final Color color = leg.isActive
                        ? MapStopPin.activeBlue
                        : leg.isCompleted
                            ? MapStopPin.completedGreen
                            : (leg.kind == 'DEPOT' || leg.kind == 'RETURN')
                                ? MapHubPin.hubIndigo
                                : MapStopPin.upcomingSlate;
                    return InkWell(
                      borderRadius: BorderRadius.circular(10.0),
                      onTap: onSelectLeg != null
                          ? () {
                              Navigator.pop(ctx);
                              onSelectLeg(leg);
                            }
                          : null,
                      child: Container(
                        padding: const EdgeInsets.all(10.0),
                        decoration: BoxDecoration(
                          color: leg.isActive
                              ? const Color(0xFFEFF6FF)
                              : AppColors.surfaceContainerLow,
                          borderRadius: BorderRadius.circular(10.0),
                          border: Border.all(
                            color: leg.isActive
                                ? const Color(0xFFBFDBFE)
                                : AppColors.surfaceContainerHighest,
                          ),
                        ),
                        child: Row(
                          children: [
                            Icon(icon, color: color, size: 18.0),
                            const SizedBox(width: 10.0),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    'Chặng ${idx + 1}: ${leg.label}',
                                    style: TextStyle(
                                      fontSize: 12.5,
                                      fontWeight: FontWeight.w700,
                                      color: color,
                                    ),
                                  ),
                                  if (leg.sublabel != null &&
                                      leg.sublabel!.trim().isNotEmpty)
                                    Text(
                                      leg.sublabel!,
                                      maxLines: 2,
                                      overflow: TextOverflow.ellipsis,
                                      style: const TextStyle(
                                        fontSize: 11.0,
                                        color: AppColors.secondary,
                                      ),
                                    ),
                                ],
                              ),
                            ),
                            if (leg.point != null && onSelectLeg != null)
                              const Icon(
                                Icons.center_focus_strong_rounded,
                                size: 16.0,
                                color: AppColors.secondary,
                              ),
                          ],
                        ),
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

void showDriverStopGroupSheet(
  BuildContext context,
  DriverStopLocationGroup group, {
  bool? isActiveGroup,
}) {
  final bool isGroupActive = (isActiveGroup ?? group.isActive) && !group.isAllCompleted;
  final Color groupAccentColor = group.isAllCompleted
      ? MapStopPin.completedGreen
      : isGroupActive
          ? MapStopPin.activeBlue
          : group.isPartial
              ? MapStopPin.partialAmber
              : MapStopPin.upcomingSlate;
  final Color groupBadgeBg = group.isAllCompleted
      ? Colors.green.shade50
      : isGroupActive
          ? const Color(0xFFEFF6FF)
          : group.isPartial
              ? Colors.amber.shade50
              : const Color(0xFFF1F5F9);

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
                  Icon(
                    Icons.flag_rounded,
                    color: groupAccentColor,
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
                      color: groupBadgeBg,
                      borderRadius: BorderRadius.circular(10.0),
                    ),
                    child: Text(
                      '${group.completedCount}/${group.orderCount} xong',
                      style: TextStyle(
                        fontSize: 11.0,
                        fontWeight: FontWeight.bold,
                        color: groupAccentColor,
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
                    final bool itemActive = !done && item['isActive'] == true;
                    final Color itemColor = done
                        ? MapStopPin.completedGreen
                        : itemActive
                            ? MapStopPin.activeBlue
                            : MapStopPin.upcomingSlate;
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
                            : itemActive
                                ? const Color(0xFFEFF6FF)
                                : AppColors.surfaceContainer,
                        borderRadius: BorderRadius.circular(10.0),
                        border: Border.all(
                          color: done
                              ? Colors.green.shade200
                              : itemActive
                                  ? const Color(0xFFBFDBFE)
                                  : AppColors.surfaceContainerHighest,
                        ),
                      ),
                      child: Row(
                        children: [
                          CircleAvatar(
                            radius: 12.0,
                            backgroundColor: itemColor,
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
                              color: itemColor,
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
