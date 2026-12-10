import 'package:flutter/material.dart';
import '../../../core/config/app_config.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:geolocator/geolocator.dart';
import 'package:latlong2/latlong.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_typography.dart';
import '../../../core/theme/app_styles.dart';
import '../mappers/driver_route_mapper.dart';
import '../mappers/driver_stop_cluster_helper.dart';
import 'map_stop_pin.dart';

class MapPreviewCard extends StatelessWidget {
  final MapController mapController;
  final LatLng currentLocation;
  final List<Map<String, dynamic>> stops;
  final List<LatLng> roadPolylinePoints;
  final VoidCallback onStartNavigation;
  final bool isRouteStarted;
  final bool isLinehaul;
  final bool needsReturnToHub;
  final bool isDeliveryReturn;
  final bool isPickupRoute;
  final bool isDirectExpress;
  final DriverFacilityInfo? facility;

  const MapPreviewCard({
    super.key,
    required this.mapController,
    required this.currentLocation,
    required this.stops,
    required this.roadPolylinePoints,
    required this.onStartNavigation,
    this.isRouteStarted = true,
    this.isLinehaul = false,
    this.needsReturnToHub = true,
    this.isDeliveryReturn = false,
    this.isPickupRoute = false,
    this.isDirectExpress = false,
    this.facility,
  });

  String _formatMinutes(int minutes) {
    if (minutes < 60) {
      return '$minutes Phút';
    }
    final int h = minutes ~/ 60;
    final int m = minutes % 60;
    if (m == 0) return '$h giờ';
    return '$h giờ $m p';
  }

  @override
  Widget build(BuildContext context) {
    final bool isLinehaulMode = isLinehaul || (stops.isNotEmpty && stops.first['isLinehaul'] == true);
    final double avgSpeedKmh = isLinehaulMode ? 60.0 : 25.0;
    final List<DriverStopLocationGroup> groupedStops =
        groupDriverStopsByLocation(stops, fallbackLocation: currentLocation);
    final DriverStopLocationGroup? nextGroup = findActiveStopGroup(
      groupedStops,
      isRouteStarted: true,
    );
    final DriverStopLocationGroup? activeStopGroup = findActiveStopGroup(
      groupedStops,
      isRouteStarted: isRouteStarted,
    );
    final List<DriverStopLocationGroup> orderedStopGroups =
        sortStopGroupsForMapPaint(
      groupedStops,
      activeGroup: activeStopGroup,
    );

    final bool allCompleted = stops.isNotEmpty &&
        stops.every((s) =>
            s['isCheckedIn'] == true ||
            s['status'] == 'DA GIAO' ||
            s['status'] == 'ĐÃ GIAO' ||
            s['status'] == 'DA LAY HANG' ||
            s['status'] == 'ĐÃ LẤY HÀNG' ||
            s['status'] == 'LẤY THẤT BẠI' ||
            s['status'] == 'GIAO THẤT BẠI' ||
            s['status'] == 'THẤT BẠI' ||
            s['status'] == 'THAT BAI' ||
            s['status'] == 'ĐÃ HỦY' ||
            s['status'] == 'COMPLETED');

    final LatLng? hubLoc = facility?.location;
    final String hubDisplayName = (facility?.name.isNotEmpty == true)
        ? facility!.name
        : 'Bưu cục quản lý';

    final List<LatLng> fallbackWaypoints = isDirectExpress
        ? [
            currentLocation,
            ...groupedStops.map((g) => g.point),
            if (needsReturnToHub) ?hubLoc,
          ]
        : isPickupRoute && !isLinehaulMode
            ? [
                currentLocation,
                ...groupedStops.map((g) => g.point),
                ?hubLoc,
              ]
            : [
                hubLoc ?? currentLocation,
                ...groupedStops.map((g) => g.point),
                if (needsReturnToHub) ?hubLoc,
              ];

    double distanceKm = 0.0;
    int estimatedMinutes = 0;

    if (stops.isEmpty) {
      distanceKm = 0.0;
      estimatedMinutes = 0;
    } else if (allCompleted && hubLoc != null && needsReturnToHub) {
      final double distanceMeters = Geolocator.distanceBetween(
        currentLocation.latitude, currentLocation.longitude,
        hubLoc.latitude, hubLoc.longitude,
      );
      distanceKm = distanceMeters / 1000.0;
      estimatedMinutes = (distanceKm / avgSpeedKmh * 60).round();
      if (estimatedMinutes < 2) estimatedMinutes = 2;
    } else if (!allCompleted) {
      final activeStop = stops.firstWhere(
        (s) => s['isCheckedIn'] != true,
        orElse: () => stops.isNotEmpty ? stops.first : <String, dynamic>{},
      );

      if (activeStop.isNotEmpty) {
        final double lat = double.tryParse(activeStop['latitude']?.toString() ?? '') ?? currentLocation.latitude;
        final double lng = double.tryParse(activeStop['longitude']?.toString() ?? '') ?? currentLocation.longitude;
        final double distanceMeters = Geolocator.distanceBetween(
          currentLocation.latitude, currentLocation.longitude, lat, lng,
        );
        distanceKm = distanceMeters / 1000.0;
        estimatedMinutes = (distanceKm / avgSpeedKmh * 60).round();
        if (estimatedMinutes < 2) estimatedMinutes = 2;
      }
    }

    return Container(
      height: 220.0,
      width: double.infinity,
      clipBehavior: Clip.antiAlias,
      decoration: BoxDecoration(
        borderRadius: AppStyles.roundedXl,
        border: Border.all(color: AppColors.surfaceContainer),
      ),
      child: Stack(
            children: [
              Positioned.fill(
                child: FlutterMap(
                  mapController: mapController,
                  options: MapOptions(
                    initialCenter: currentLocation,
                    initialZoom: 13.0,
                  ),
                  children: [
                    TileLayer(
                      urlTemplate: AppConfig.mapTileUrl,
                      userAgentPackageName: 'com.velocity.slp.velocity_mobile',
                      maxZoom: 20.0,
                      maxNativeZoom: 18,
                    ),
                    PolylineLayer(
                      polylines: [
                        Polyline(
                          points: roadPolylinePoints.isNotEmpty
                              ? roadPolylinePoints
                              : fallbackWaypoints,
                          strokeWidth: 3.5,
                          color: AppColors.logisticsRed,
                        ),
                      ],
                    ),
                    MarkerLayer(
                      markers: [
                        if (hubLoc != null && (!isDirectExpress || needsReturnToHub))
                          Marker(
                            point: hubLoc,
                            width: 205.0,
                            height: 36.0,
                            child: MapHubPin(
                              code: facility?.code ?? 'KHO',
                              isPickupHub: isPickupRoute && !isLinehaulMode,
                              isHighlighted: allCompleted && needsReturnToHub,
                              compact: true,
                              onTap: () => showDriverFacilitySheet(
                                context,
                                name: hubDisplayName,
                                code: facility?.code ?? '',
                                address: facility?.address ?? '',
                                latitude: hubLoc.latitude,
                                longitude: hubLoc.longitude,
                                isPickupHub: isPickupRoute && !isLinehaulMode,
                              ),
                            ),
                          ),
                        ...orderedStopGroups.map((group) {
                          final bool isGroupActive =
                              activeStopGroup != null &&
                                  group.pointIndex == activeStopGroup.pointIndex;
                          return Marker(
                            point: group.point,
                            width: group.hasMultipleOrders ? 104.0 : 36.0,
                            height: 36.0,
                            child: MapStopPin(
                              label: '${group.pointIndex}',
                              orderCount: group.orderCount,
                              isActive: isGroupActive,
                              isAllCompleted: group.isAllCompleted,
                              isPartial: group.isPartial,
                              compact: true,
                              onTap: () => showDriverStopGroupSheet(
                                context,
                                group,
                                isActiveGroup: isGroupActive,
                              ),
                            ),
                          );
                        }),
                        Marker(
                          point: currentLocation,
                          width: 30.0,
                          height: 30.0,
                          child: const Icon(
                            Icons.my_location,
                            color: AppColors.logisticsRed,
                            size: 24.0,
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
          Positioned.fill(
            child: IgnorePointer(
              child: Container(
                decoration: BoxDecoration(
                  gradient: LinearGradient(
                    begin: Alignment.topCenter,
                    end: Alignment.bottomCenter,
                    colors: [
                      Colors.transparent,
                      AppColors.deepOnyx.withValues(alpha: 0.5),
                    ],
                  ),
                ),
              ),
            ),
          ),
          Positioned(
            left: 16.0,
            right: 16.0,
            bottom: 16.0,
            child: Container(
              padding: const EdgeInsets.all(12.0),
              decoration: BoxDecoration(
                color: AppColors.pureWhite.withValues(alpha: 0.95),
                borderRadius: AppStyles.roundedLg,
                border: Border.all(
                  color: allCompleted ? Colors.green.shade400 : AppColors.surfaceContainerHighest,
                  width: allCompleted ? 1.5 : 1.0,
                ),
              ),
              child: Row(
                children: [
                  Container(
                    width: 36.0,
                    height: 36.0,
                    decoration: BoxDecoration(
                      color: allCompleted
                          ? MapStopPin.completedGreen
                          : isRouteStarted
                              ? MapStopPin.activeBlue
                              : MapStopPin.upcomingSlate,
                      shape: BoxShape.circle,
                    ),
                    child: Icon(
                      allCompleted
                          ? (needsReturnToHub ? Icons.warehouse_rounded : Icons.check_circle_rounded)
                          : Icons.navigation,
                      color: AppColors.pureWhite,
                      size: 18.0,
                    ),
                  ),
                  const SizedBox(width: 12.0),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(
                          stops.isEmpty
                              ? 'Chưa có lộ trình phân công'
                              : (allCompleted
                                  ? (needsReturnToHub
                                      ? (isDeliveryReturn
                                          ? 'Quay về Bưu cục trả hàng giao thất bại'
                                          : 'Quay về Bưu cục bàn giao thùng hàng')
                                      : 'Đã hoàn thành các điểm dừng')
                                  : (nextGroup != null
                                      ? 'Tới Điểm #${nextGroup.pointIndex}${nextGroup.hasMultipleOrders ? ' (${nextGroup.orderCount} đơn)' : ''}: ${nextGroup.shortAddress}'
                                      : 'Dự kiến điểm dừng tiếp')),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: AppTypography.labelMd.copyWith(
                            color: stops.isEmpty
                                ? AppColors.secondary
                                : (allCompleted
                                    ? Colors.green.shade900
                                    : (isRouteStarted
                                        ? MapStopPin.activeBlue
                                        : MapStopPin.upcomingSlate)),
                            fontWeight: FontWeight.bold,
                          ),
                        ),
                        Text(
                          stops.isEmpty
                              ? 'Chờ nhận chuyến từ Bưu cục (0.0 km)'
                              : (allCompleted
                                  ? (needsReturnToHub
                                      ? (hubLoc != null
                                          ? '$hubDisplayName (${_formatMinutes(estimatedMinutes)} - ${distanceKm.toStringAsFixed(1)} km)'
                                          : hubDisplayName)
                                      : 'Không có kiện hàng cần quay về bưu cục')
                                  : '${_formatMinutes(estimatedMinutes)} (${distanceKm.toStringAsFixed(1)} km)'),
                          style: AppTypography.bodyMd.copyWith(
                            fontWeight: FontWeight.bold,
                            color: AppColors.deepOnyx,
                          ),
                        ),
                      ],
                    ),
                  ),
                  if (allCompleted ? needsReturnToHub : isRouteStarted)
                    ElevatedButton(
                      onPressed: onStartNavigation,
                      style: ElevatedButton.styleFrom(
                        backgroundColor: allCompleted ? Colors.green.shade800 : AppColors.deepOnyx,
                        foregroundColor: AppColors.pureWhite,
                        shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedLg),
                        padding: const EdgeInsets.symmetric(horizontal: 14.0),
                      ),
                      child: Text(allCompleted ? 'Về bưu cục' : 'Dẫn đường'),
                    ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}
