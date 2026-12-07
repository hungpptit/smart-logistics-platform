import 'dart:async';
import 'dart:math' as math;
import 'package:flutter/material.dart';
import 'package:geolocator/geolocator.dart';
import '../../../core/config/app_config.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:latlong2/latlong.dart' hide Path;
import 'package:wakelock_plus/wakelock_plus.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_typography.dart';
import '../../../core/theme/app_styles.dart';
import '../../../navigation/nav_config.dart';
import '../../../navigation/navigation_engine.dart';
import '../../../navigation/route_model.dart';
import '../../../../services/camera_service.dart';
import '../../../../services/socket_service.dart';
import '../mappers/driver_route_mapper.dart';
import '../mappers/driver_stop_cluster_helper.dart';
import 'map_stop_pin.dart';
import 'floating_nav_btn.dart';
import 'nav_simulation_sheet.dart';
import 'nav_stat_item.dart';
import 'report_incident_dialog.dart';
import 'speed_limit_badge.dart';

class NavigationScreen extends StatefulWidget {
  final MapController navMapController;
  final NavigationEngine engine;
  final LatLng currentLocation;
  final List<Map<String, dynamic>> stops;
  final List<LatLng> overviewPolylinePoints;
  final DriverFacilityInfo? facility;
  final bool isPickupRoute;
  final VoidCallback onStopNavigation;
  final IncidentStopSubmitCallback? onReportIncidentStop;

  const NavigationScreen({
    super.key,
    required this.navMapController,
    required this.engine,
    required this.currentLocation,
    required this.stops,
    this.overviewPolylinePoints = const [],
    this.facility,
    this.isPickupRoute = false,
    required this.onStopNavigation,
    this.onReportIncidentStop,
  });

  @override
  State<NavigationScreen> createState() => _NavigationScreenState();
}

class _NavigationScreenState extends State<NavigationScreen> {
  bool _isFollowing = true;
  int? _previewStepIndex;
  Timer? _previewTimer;

  Map<String, dynamic> get _activeStop {
    final incomplete = widget.stops.where((s) => s['isCheckedIn'] != true && !isDriverStopDone(s));
    if (incomplete.isNotEmpty) {
      return incomplete.first;
    }
    final hubLoc = widget.facility?.location ?? widget.currentLocation;
    return {
      'title': widget.facility?.name.isNotEmpty == true ? widget.facility!.name : 'Bưu cục quản lý',
      'address': widget.facility?.address.isNotEmpty == true
          ? widget.facility!.address
          : (widget.facility?.name ?? 'Bưu cục bàn giao đơn hàng'),
      'latitude': hubLoc.latitude,
      'longitude': hubLoc.longitude,
      'orderCode': widget.facility?.code ?? 'KHO',
      'stopType': 'HUB',
      'isCheckedIn': false,
    };
  }

  void _handleCamerasUpdatedSocket() {
    CameraService().loadCameras(forceRefresh: true).then((_) {
      if (mounted) setState(() {});
    });
  }

  @override
  void initState() {
    super.initState();
    // Keep screen awake while driving
    WakelockPlus.enable();
    widget.engine.addListener(_onEngineUpdate);
    SocketService().onCamerasUpdated(_handleCamerasUpdatedSocket);
    widget.engine.start(); // Khởi tạo động cơ giọng nói và nạp camera
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _recenter();
    });
  }

  @override
  void dispose() {
    WakelockPlus.disable();
    _previewTimer?.cancel();
    SocketService().removeCamerasUpdatedListener(_handleCamerasUpdatedSocket);
    widget.engine.removeListener(_onEngineUpdate);
    super.dispose();
  }

  static bool _isValidLatLng(LatLng p) {
    return p.latitude.isFinite &&
        p.longitude.isFinite &&
        p.latitude >= -85.0 &&
        p.latitude <= 85.0 &&
        p.longitude >= -180.0 &&
        p.longitude <= 180.0;
  }

  void _onEngineUpdate() {
    if (!mounted) return;
    final state = widget.engine.state;

    // Auto-follow camera logic
    if (_isFollowing && _isValidLatLng(state.snappedPosition)) {
      final double safeBearing = state.bearing.isFinite ? state.bearing : 0.0;
      final double bearingRad = safeBearing * (math.pi / 180.0);
      final double offsetM = NavConfig.cameraForwardOffsetMeters;
      final double latOffset = (offsetM / 111132.9) * math.cos(bearingRad);
      final double cosLat =
          math.cos(state.snappedPosition.latitude * (math.pi / 180.0)).abs().clamp(0.1, 1.0);
      final double lngOffset = (offsetM / (111132.9 * cosLat)) * math.sin(bearingRad);

      final center = state.isHeadUpMode
          ? LatLng(
              (state.snappedPosition.latitude + latOffset).clamp(-85.0, 85.0),
              (state.snappedPosition.longitude + lngOffset).clamp(-180.0, 180.0),
            )
          : state.snappedPosition;

      final double safeSpeed = state.speedKmh.isFinite ? state.speedKmh : 0.0;
      final double zoom =
          (17.2 - (safeSpeed / 90.0)).clamp(NavConfig.minNavZoom, NavConfig.maxNavZoom);
      final double rotation = state.isHeadUpMode ? -safeBearing : 0.0;

      if (_isValidLatLng(center) && zoom.isFinite && rotation.isFinite) {
        try {
          widget.navMapController.moveAndRotate(center, zoom, rotation);
        } catch (_) {}
      }
    }
    setState(() {});
  }

  void _recenter() {
    setState(() => _isFollowing = true);
    _onEngineUpdate();
  }

  IconData _getManeuverIcon(String maneuver) {
    final m = maneuver.toLowerCase();
    if (m.contains('left')) return Icons.turn_left;
    if (m.contains('right')) return Icons.turn_right;
    if (m.contains('uturn')) return Icons.u_turn_left;
    if (m.contains('straight')) return Icons.straight;
    return Icons.navigation;
  }

  void _previewNextStep() {
    final steps = widget.engine.route.steps;
    if (steps.isEmpty) return;

    final curIdx = _previewStepIndex ?? widget.engine.state.currentStepIndex;
    final nextIdx = (curIdx + 1) % steps.length;

    setState(() => _previewStepIndex = nextIdx);

    _previewTimer?.cancel();
    _previewTimer = Timer(const Duration(seconds: 6), () {
      if (mounted) setState(() => _previewStepIndex = null);
    });
  }

  @override
  Widget build(BuildContext context) {
    final navState = widget.engine.state;
    final activeStop = _activeStop;
    final String targetAddress = activeStop['address']?.toString() ?? 'Chưa xác định điểm dừng';
    final dynamic rawIndex = activeStop['index'] ?? activeStop['sequence'] ?? 1;
    final int targetIndex = rawIndex is int ? rawIndex : (int.tryParse(rawIndex.toString()) ?? 1);
    final String targetTitle = activeStop['title']?.toString() ?? 'Khách hàng';

    final List<DriverStopLocationGroup> groupedStops =
        groupDriverStopsByLocation(
      widget.stops,
      fallbackLocation: widget.currentLocation,
    );
    final DriverStopLocationGroup? activeStopGroup = findActiveStopGroup(
      groupedStops,
      isRouteStarted: true,
    );
    final List<DriverStopLocationGroup> orderedStopGroups =
        sortStopGroupsForMapPaint(
      groupedStops,
      activeGroup: activeStopGroup,
    );
    final LatLng? hubLoc = widget.facility?.location;

    // Step to display (either preview or current live step)
    final NavStep? displayedStep = (_previewStepIndex != null && _previewStepIndex! < widget.engine.route.steps.length)
        ? widget.engine.route.steps[_previewStepIndex!]
        : navState.currentStep;

    final int stepDisplayIndex = _previewStepIndex ?? navState.currentStepIndex;
    final int totalSteps = widget.engine.route.steps.length;

    final double remainingKm = navState.remainingRouteMeters / 1000.0;
    final int navDurationMin = (remainingKm / 25.0 * 60.0).round().clamp(1, 180);

    return Scaffold(
      body: Stack(
        children: [
          // 1. Full Screen Map
          Positioned.fill(
            child: FlutterMap(
              mapController: widget.navMapController,
              options: MapOptions(
                initialCenter: _isValidLatLng(navState.snappedPosition)
                    ? navState.snappedPosition
                    : (_isValidLatLng(widget.currentLocation)
                        ? widget.currentLocation
                        : const LatLng(10.8465, 106.7865)),
                initialZoom: 16.5,
                minZoom: 3.0,
                maxZoom: 20.0,
                cameraConstraint: CameraConstraint.containLatitude(),
                interactionOptions: const InteractionOptions(
                  // Chặn lỗi fling 0/0 -> Offset(NaN, NaN) trong flutter_map 8.3.1 trên MIUI/Android
                  flags: InteractiveFlag.all & ~InteractiveFlag.flingAnimation,
                ),
                initialRotation:
                    (navState.isHeadUpMode && navState.bearing.isFinite) ? -navState.bearing : 0.0,
                onPositionChanged: (cam, hasGesture) {
                  if (hasGesture && _isFollowing) {
                    setState(() => _isFollowing = false);
                  }
                },
              ),
              children: [
                TileLayer(
                  urlTemplate: AppConfig.mapTileUrl,
                  userAgentPackageName: 'com.velocity.slp.velocity_mobile',
                  maxZoom: 20.0,
                  maxNativeZoom: 18,
                ),

                // Polyline Layer
                PolylineLayer(
                  polylines: [
                    // Full overview route polyline (Kho -> Điểm giao 1-2-3 OR Tài xế -> Điểm lấy 1-2-3 -> Kho đích)
                    if (widget.overviewPolylinePoints.length >= 2)
                      Polyline(
                        points: widget.overviewPolylinePoints,
                        strokeWidth: 4.5,
                        color: const Color(0xFF4F46E5).withValues(alpha: 0.45),
                      ),
                    // Entire active leg route background polyline (grey)
                    if (widget.engine.route.points.isNotEmpty)
                      Polyline(
                        points: widget.engine.route.points,
                        strokeWidth: 5.5,
                        color: Colors.grey.shade400.withValues(alpha: 0.6),
                      ),
                    // Remaining active route polyline (vibrant red)
                    if (navState.remainingPolyline.isNotEmpty)
                      Polyline(
                        points: navState.remainingPolyline,
                        strokeWidth: 6.0,
                        color: AppColors.logisticsRed,
                      ),
                  ],
                ),

                // Warning Radius CircleLayer cho Camera đang cảnh báo gần
                if (navState.nearbyAlertCamera != null)
                  CircleLayer(
                    circles: [
                      CircleMarker(
                        point: LatLng(
                          navState.nearbyAlertCamera!.latitude,
                          navState.nearbyAlertCamera!.longitude,
                        ),
                        radius: navState.nearbyAlertCamera!.warningDistance,
                        useRadiusInMeter: true,
                        color: const Color(0xFFD32F2F).withValues(alpha: 0.12),
                        borderColor: const Color(0xFFD32F2F).withValues(alpha: 0.55),
                        borderStrokeWidth: 1.8,
                      ),
                    ],
                  ),

                // Marker Layer
                MarkerLayer(
                  markers: [
                    // 📷 Camera Phạt Nguội Markers (tách icon theo loại: Tốc độ / Đèn đỏ / Kết hợp)
                    ...CameraService().cameras.where((c) => c.isActive).map((cam) {
                      final bool isNear = navState.nearbyAlertCamera?.code == cam.code;
                      final bool isRedLight = cam.cameraType == 'RED_LIGHT';
                      final bool isSpeedOnly = cam.cameraType == 'SPEED';
                      return Marker(
                        point: LatLng(cam.latitude, cam.longitude),
                        width: isNear ? 52.0 : 40.0,
                        height: isNear ? 52.0 : 40.0,
                        child: GestureDetector(
                          onTap: () {
                            final double d = Geolocator.distanceBetween(
                              navState.snappedPosition.latitude,
                              navState.snappedPosition.longitude,
                              cam.latitude,
                              cam.longitude,
                            );
                            final String dStr = d < 1000 ? '${d.toStringAsFixed(0)}m' : '${(d / 1000).toStringAsFixed(1)}km';
                            ScaffoldMessenger.of(context).hideCurrentSnackBar();
                            ScaffoldMessenger.of(context).showSnackBar(
                              SnackBar(
                                content: Text('📷 ${cam.name} • ${cam.speedLimitKmh} km/h (cách $dStr)'),
                                duration: const Duration(seconds: 2),
                                backgroundColor: const Color(0xFFD32F2F),
                              ),
                            );
                          },
                          child: Container(
                            decoration: BoxDecoration(
                              shape: BoxShape.circle,
                              color: isNear
                                  ? const Color(0xFFD32F2F)
                                  : (isRedLight
                                      ? const Color(0xFFB91C1C)
                                      : (isSpeedOnly ? const Color(0xFF1D4ED8) : const Color(0xFFE65100))),
                              border: Border.all(color: Colors.white, width: isNear ? 2.5 : 1.5),
                              boxShadow: [
                                BoxShadow(
                                  color: (isNear ? Colors.red : Colors.black).withValues(alpha: 0.35),
                                  blurRadius: isNear ? 8 : 4,
                                  offset: const Offset(0, 2),
                                ),
                              ],
                            ),
                            child: Stack(
                              alignment: Alignment.center,
                              children: [
                                Icon(
                                  isRedLight
                                      ? Icons.traffic_rounded
                                      : (isSpeedOnly ? Icons.speed_rounded : Icons.videocam_rounded),
                                  color: Colors.white,
                                  size: isNear ? 22.0 : 17.0,
                                ),
                                Positioned(
                                  bottom: 1,
                                  right: 1,
                                  child: Container(
                                    padding: const EdgeInsets.symmetric(horizontal: 3, vertical: 0.5),
                                    decoration: BoxDecoration(
                                      color: Colors.white,
                                      borderRadius: BorderRadius.circular(6),
                                    ),
                                    child: Text(
                                      '${cam.speedLimitKmh}',
                                      style: const TextStyle(
                                        fontSize: 7.5,
                                        fontWeight: FontWeight.w900,
                                        color: Color(0xFF0F172A),
                                      ),
                                    ),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      );
                    }),

                    // Managing Facility Pin (Bưu cục quản lý đơn hàng)
                    if (hubLoc != null)
                      Marker(
                        point: hubLoc,
                        width: 225.0,
                        height: 48.0,
                        child: MapHubPin(
                          code: widget.facility?.code ?? 'KHO',
                          isPickupHub: widget.isPickupRoute,
                          isHighlighted: activeStop['stopType'] == 'HUB',
                          onTap: () => showDriverFacilitySheet(
                            context,
                            name: widget.facility?.name ?? 'Bưu cục quản lý',
                            code: widget.facility?.code ?? '',
                            address: widget.facility?.address ?? '',
                            latitude: hubLoc.latitude,
                            longitude: hubLoc.longitude,
                            isPickupHub: widget.isPickupRoute,
                          ),
                        ),
                      ),

                    // Grouped Delivery/Pickup stops (gom đơn trùng tọa độ thành 1 cờ lộ trình rõ ràng)
                    ...orderedStopGroups.map((group) {
                      final bool isGroupActive =
                          activeStopGroup != null &&
                              group.pointIndex == activeStopGroup.pointIndex;
                      return Marker(
                        point: group.point,
                        width: group.hasMultipleOrders ? 114.0 : 44.0,
                        height: 54.0,
                        child: MapStopPin(
                          label: '${group.pointIndex}',
                          orderCount: group.orderCount,
                          isActive: isGroupActive,
                          isAllCompleted: group.isAllCompleted,
                          isPartial: group.isPartial,
                          onTap: () => showDriverStopGroupSheet(
                            context,
                            group,
                            isActiveGroup: isGroupActive,
                          ),
                        ),
                      );
                    }),

                    // Driver Location with dynamic heading
                    Marker(
                      point: navState.snappedPosition,
                      width: 80.0,
                      height: 80.0,
                      rotate: true,
                      child: Stack(
                        alignment: Alignment.center,
                        children: [
                          // Pulsing radar ripple
                          TweenAnimationBuilder<double>(
                            tween: Tween(begin: 1.0, end: 2.0),
                            duration: const Duration(seconds: 2),
                            builder: (context, value, child) {
                              return Container(
                                width: 38.0 * value,
                                height: 38.0 * value,
                                decoration: BoxDecoration(
                                  shape: BoxShape.circle,
                                  color: AppColors.logisticsRed.withValues(alpha: 0.3 * (2.0 - value)),
                                ),
                              );
                            },
                          ),
                          // In Head-Up mode: map is rotated to travel direction, so vehicle points straight UP (0.0).
                          // In North-Up mode: map is fixed north (0), so vehicle rotates by +bearing.
                          Transform.rotate(
                            angle: navState.isHeadUpMode ? 0.0 : navState.bearing * (math.pi / 180.0),
                            child: Container(
                              width: 38.0,
                              height: 38.0,
                              decoration: BoxDecoration(
                                color: AppColors.logisticsRed,
                                shape: BoxShape.circle,
                                border: Border.all(color: AppColors.pureWhite, width: 2.5),
                                boxShadow: [
                                  BoxShadow(
                                    color: Colors.black.withValues(alpha: 0.35),
                                    blurRadius: 6.0,
                                    offset: const Offset(0, 2),
                                  ),
                                ],
                              ),
                              child: Center(
                                child: CustomPaint(
                                  size: const Size(16.0, 18.0),
                                  painter: const NavArrowPainter(color: Colors.white),
                                ),
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),

          // 2. Top Turn-by-Turn Navigation Direction Banner
          Positioned(
            top: MediaQuery.of(context).padding.top + 12.0,
            left: 16.0,
            right: 16.0,
            child: GestureDetector(
              onTap: () {
                _previewNextStep();
                widget.engine.speakCurrentInstruction();
              },
              child: AnimatedContainer(
                duration: const Duration(milliseconds: 300),
                padding: const EdgeInsets.all(14.0),
                decoration: BoxDecoration(
                  color: navState.isRerouting
                      ? const Color(0xFFC2410C)
                      : (navState.isArrived ? const Color(0xFF15803D) : AppColors.deepOnyx),
                  borderRadius: AppStyles.roundedXl,
                  border: Border(
                    left: BorderSide(
                      color: navState.isRerouting ? Colors.amberAccent : AppColors.logisticsRed,
                      width: 5.0,
                    ),
                  ),
                  boxShadow: AppStyles.softShadow,
                ),
                child: Row(
                  children: [
                    Container(
                      padding: const EdgeInsets.all(10.0),
                      decoration: BoxDecoration(
                        color: Colors.white.withValues(alpha: 0.15),
                        borderRadius: AppStyles.roundedLg,
                      ),
                      child: Icon(
                        navState.isRerouting
                            ? Icons.sync
                            : (navState.isArrived
                                ? Icons.check_circle_outline
                                : _getManeuverIcon(displayedStep?.maneuver ?? 'straight')),
                        size: 30.0,
                        color: Colors.white,
                      ),
                    ),
                    const SizedBox(width: 14.0),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Row(
                            children: [
                              Container(
                                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                                decoration: BoxDecoration(
                                  color: Colors.white.withValues(alpha: 0.2),
                                  borderRadius: BorderRadius.circular(4),
                                ),
                                child: Text(
                                  navState.isRerouting
                                      ? 'LỆCH TUYẾN'
                                      : (navState.isArrived ? 'ĐÃ ĐẾN NƠI' : 'ĐIỂM DỪNG #$targetIndex'),
                                  style: const TextStyle(
                                    color: Colors.white,
                                    fontSize: 9,
                                    fontWeight: FontWeight.bold,
                                  ),
                                ),
                              ),
                              const SizedBox(width: 8.0),
                              Expanded(
                                child: Text(
                                  navState.isRerouting
                                      ? 'ĐANG TÍNH LẠI LỘ TRÌNH...'
                                      : (_previewStepIndex != null
                                          ? 'XEM TRƯỚC (${stepDisplayIndex + 1}/$totalSteps)'
                                          : (displayedStep != null
                                              ? 'BƯỚC ${stepDisplayIndex + 1}/$totalSteps'
                                              : targetTitle.toUpperCase())),
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: AppTypography.labelMd.copyWith(color: Colors.white70),
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: 4.0),
                          Text(
                            navState.isRerouting
                                ? 'Đang tự động tìm đường mới phù hợp'
                                : (navState.isArrived
                                    ? 'Đã tới địa chỉ điểm giao nhận'
                                    : (displayedStep?.instruction ?? targetAddress)),
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: AppTypography.headlineMd.copyWith(
                              color: AppColors.pureWhite,
                              fontSize: 13.5,
                              height: 1.25,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                          if (!navState.isRerouting && !navState.isArrived && displayedStep != null) ...[
                            const SizedBox(height: 3.0),
                            Text(
                              _previewStepIndex != null
                                  ? 'Khoảng cách chặng: ${displayedStep.distanceText ?? ""} • Chạm để xem tiếp'
                                  : 'Còn ${navState.formattedDistanceToTurn} • Chạm xem trước bước tiếp',
                              style: const TextStyle(color: Colors.amberAccent, fontSize: 10.5, fontWeight: FontWeight.w600),
                            ),
                          ],
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),

          // 3. Floating action controls (right-side)
          Positioned(
            right: 16.0,
            top: 230.0,
            child: Column(
              children: [
                // Compass Button: Head-Up vs North-Up Mode
                GestureDetector(
                  onTap: () {
                    widget.engine.toggleHeadUpMode();
                    _recenter();
                  },
                  child: Container(
                    width: 50.0,
                    height: 50.0,
                    decoration: BoxDecoration(
                      color: AppColors.pureWhite,
                      shape: BoxShape.circle,
                      boxShadow: AppStyles.softShadow,
                      border: Border.all(
                        color: navState.isHeadUpMode ? AppColors.logisticsRed : Colors.transparent,
                        width: 1.5,
                      ),
                    ),
                    child: Center(
                      child: Transform.rotate(
                        angle: -navState.bearing * (math.pi / 180.0),
                        child: const Icon(
                          Icons.explore,
                          size: 26.0,
                          color: AppColors.logisticsRed,
                        ),
                      ),
                    ),
                  ),
                ),
                const SizedBox(height: 12.0),

                // Unified Sound & Voice Guidance Toggle Button
                FloatingNavBtn(
                  icon: widget.engine.voiceGuide.isEnabled ? Icons.volume_up : Icons.volume_off,
                  onPressed: () {
                    final willEnable = !widget.engine.voiceGuide.isEnabled;
                    widget.engine.setMute(!willEnable);
                    if (willEnable) {
                      widget.engine.speakCurrentInstruction();
                      ScaffoldMessenger.of(context).hideCurrentSnackBar();
                      ScaffoldMessenger.of(context).showSnackBar(
                        const SnackBar(
                          content: Text('🔊 Đã bật giọng nói dẫn đường và cảnh báo camera'),
                          duration: Duration(seconds: 2),
                          backgroundColor: Colors.green,
                        ),
                      );
                    } else {
                      widget.engine.voiceGuide.stop();
                      ScaffoldMessenger.of(context).hideCurrentSnackBar();
                      ScaffoldMessenger.of(context).showSnackBar(
                        const SnackBar(
                          content: Text('🔇 Đã tắt âm thanh cảnh báo'),
                          duration: Duration(seconds: 2),
                          backgroundColor: Colors.grey,
                        ),
                      );
                    }
                    setState(() {});
                  },
                  color: widget.engine.voiceGuide.isEnabled ? AppColors.logisticsRed : Colors.grey,
                ),
                const SizedBox(height: 12.0),

                // Opt-in Navigation Simulation Trigger Button
                FloatingNavBtn(
                  icon: Icons.science_outlined,
                  onPressed: () {
                    NavSimulationSheet.show(
                      context,
                      engine: widget.engine,
                      onSimulatedStepMoved: () {
                        if (mounted) {
                          setState(() => _previewStepIndex = null);
                          _recenter();
                        }
                      },
                    );
                  },
                  color: widget.engine.isSimulationActive
                      ? Colors.green.shade700
                      : AppColors.deepOnyx,
                ),
                const SizedBox(height: 12.0),

                // Recenter Button (when user drags map away)
                if (!_isFollowing)
                  FloatingNavBtn(
                    icon: Icons.my_location,
                    onPressed: _recenter,
                    color: AppColors.logisticsRed,
                  ),
              ],
            ),
          ),

          // 🚨 Camera Phạt Nguội HUD Warning Card
          if (navState.nearbyAlertCamera != null)
            Positioned(
              top: MediaQuery.of(context).padding.top + 90.0,
              left: 16.0,
              right: 16.0,
              child: Material(
                elevation: 6,
                borderRadius: BorderRadius.circular(14),
                color: const Color(0xFFD32F2F),
                child: InkWell(
                  borderRadius: BorderRadius.circular(14),
                  onTap: () {
                    widget.engine.voiceGuide.speakCameraAlert(
                      cameraName: navState.nearbyAlertCamera!.name,
                      distanceMeters: navState.distanceToCameraMeters,
                    );
                  },
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 14.0, vertical: 10.0),
                    child: Row(
                      children: [
                        Container(
                          padding: const EdgeInsets.all(8),
                          decoration: BoxDecoration(
                            color: Colors.white.withValues(alpha: 0.2),
                            shape: BoxShape.circle,
                          ),
                          child: const Icon(
                            Icons.videocam_rounded,
                            color: Colors.white,
                            size: 24,
                          ),
                        ),
                        const SizedBox(width: 12),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Row(
                                children: [
                                  const Text(
                                    '⚠️ CẢNH BÁO PHẠT NGUỘI',
                                    style: TextStyle(
                                      color: Colors.yellowAccent,
                                      fontSize: 11,
                                      fontWeight: FontWeight.bold,
                                      letterSpacing: 0.5,
                                    ),
                                  ),
                                  const Spacer(),
                                  Text(
                                    navState.distanceToCameraMeters != null
                                        ? '${navState.distanceToCameraMeters!.toStringAsFixed(0)}m'
                                        : '< 350m',
                                    style: const TextStyle(
                                      color: Colors.white,
                                      fontSize: 15,
                                      fontWeight: FontWeight.w900,
                                    ),
                                  ),
                                ],
                              ),
                              const SizedBox(height: 2),
                              Text(
                                navState.nearbyAlertCamera!.name,
                                style: const TextStyle(
                                  color: Colors.white,
                                  fontSize: 13,
                                  fontWeight: FontWeight.w600,
                                ),
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),

          // 🚨 Cảnh báo đoạn đường cấm xe máy (Thông tư 38/2024/TT-BGTVT)
          if (navState.isMotorcycleForbidden)
            Positioned(
              top: MediaQuery.of(context).padding.top + (navState.nearbyAlertCamera != null ? 165.0 : 90.0),
              left: 16.0,
              right: 16.0,
              child: Material(
                elevation: 6,
                borderRadius: BorderRadius.circular(14),
                color: const Color(0xFFB71C1C),
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 14.0, vertical: 10.0),
                  child: Row(
                    children: [
                      Container(
                        padding: const EdgeInsets.all(8),
                        decoration: BoxDecoration(
                          color: Colors.white.withValues(alpha: 0.2),
                          shape: BoxShape.circle,
                        ),
                        child: const Icon(
                          Icons.block,
                          color: Colors.white,
                          size: 24,
                        ),
                      ),
                      const SizedBox(width: 12),
                      const Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              '⛔ ĐOẠN ĐƯỜNG CẤM XE MÁY',
                              style: TextStyle(
                                color: Colors.yellowAccent,
                                fontSize: 11,
                                fontWeight: FontWeight.bold,
                                letterSpacing: 0.5,
                              ),
                            ),
                            SizedBox(height: 2),
                            Text(
                              'Đường cao tốc / cầu cấm xe mô tô, xe gắn máy!',
                              style: TextStyle(
                                color: Colors.white,
                                fontSize: 13,
                                fontWeight: FontWeight.w600,
                              ),
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),

          // 🚨 Flash + Banner Ghi Nhận Vi Phạm Phạt Nguội / Giao Thông (4s)
          if (navState.activeViolation != null)
            Positioned(
              top: MediaQuery.of(context).padding.top + 92.0,
              left: 16.0,
              right: 16.0,
              child: Material(
                elevation: 10,
                borderRadius: BorderRadius.circular(14),
                color: const Color(0xFF7F1D1D),
                child: InkWell(
                  borderRadius: BorderRadius.circular(14),
                  onTap: () => widget.engine.clearActiveViolationBanner(),
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 14.0, vertical: 10.0),
                    decoration: BoxDecoration(
                      borderRadius: BorderRadius.circular(14),
                      border: Border.all(color: Colors.yellowAccent, width: 1.8),
                    ),
                    child: Row(
                      children: [
                        const Icon(Icons.flash_on_rounded, color: Colors.yellowAccent, size: 26),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              const Text(
                                '📸 ĐÃ GHI NHẬN VI PHẠM',
                                style: TextStyle(
                                  color: Colors.yellowAccent,
                                  fontSize: 11,
                                  fontWeight: FontWeight.w900,
                                  letterSpacing: 0.4,
                                ),
                              ),
                              const SizedBox(height: 2),
                              Text(
                                navState.activeViolation!.description,
                                style: const TextStyle(
                                  color: Colors.white,
                                  fontSize: 12.5,
                                  fontWeight: FontWeight.w700,
                                ),
                                maxLines: 2,
                                overflow: TextOverflow.ellipsis,
                              ),
                            ],
                          ),
                        ),
                        const Icon(Icons.close, color: Colors.white70, size: 18),
                      ],
                    ),
                  ),
                ),
              ),
            ),

          // 🚦 Thanh Đèn Đỏ Phía Trước (khi bật kịch bản Vượt đèn đỏ) + nút Phanh 0 km/h
          if (navState.isSimulatedRedLightActive && navState.activeViolation == null)
            Positioned(
              top: MediaQuery.of(context).padding.top +
                  (navState.nearbyAlertCamera != null ? 165.0 : 92.0),
              left: 16.0,
              right: 16.0,
              child: Material(
                elevation: 6,
                borderRadius: BorderRadius.circular(14),
                color: const Color(0xFF991B1B),
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 12.0, vertical: 8.0),
                  child: Row(
                    children: [
                      const Icon(Icons.traffic_rounded, color: Colors.redAccent, size: 24),
                      const SizedBox(width: 10),
                      Expanded(
                        child: Text(
                          'ĐÈN ĐỎ PHÍA TRƯỚC (${navState.pendingRedLightCamera?.name ?? "Ngã tư"}): giảm về 0 km/h để tránh phạt nguội!',
                          style: const TextStyle(
                            color: Colors.white,
                            fontSize: 11.5,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                      ),
                      const SizedBox(width: 8),
                      ElevatedButton(
                        onPressed: () => widget.engine.startSpeedSimulation(0.0),
                        style: ElevatedButton.styleFrom(
                          backgroundColor: Colors.white,
                          foregroundColor: const Color(0xFF991B1B),
                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                          minimumSize: Size.zero,
                        ),
                        child: const Text('Phanh 0', style: TextStyle(fontSize: 11, fontWeight: FontWeight.w900)),
                      ),
                    ],
                  ),
                ),
              ),
            ),

          // Subtle active simulation badge + Violation counter + Arrived check-in shortcut
          if (widget.engine.isSimulationActive || navState.isArrived || navState.sessionViolations.isNotEmpty)
            Positioned(
              bottom: 215.0,
              right: 16.0,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.end,
                mainAxisSize: MainAxisSize.min,
                children: [
                  if (navState.isArrived)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 6.0),
                      child: Material(
                        color: const Color(0xFF15803D),
                        borderRadius: BorderRadius.circular(20.0),
                        elevation: 5,
                        child: InkWell(
                          borderRadius: BorderRadius.circular(20.0),
                          onTap: widget.onStopNavigation,
                          child: Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 12.0, vertical: 7.0),
                            child: Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                const Icon(Icons.check_circle_rounded, size: 15.0, color: Colors.white),
                                const SizedBox(width: 5.0),
                                Text(
                                  'Tới Điểm #$targetIndex • Check-in',
                                  style: const TextStyle(
                                    color: Colors.white,
                                    fontSize: 11.5,
                                    fontWeight: FontWeight.w800,
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ),
                    ),
                  if (navState.sessionViolations.isNotEmpty)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 6.0),
                      child: Material(
                        color: const Color(0xFFB91C1C),
                        borderRadius: BorderRadius.circular(20.0),
                        elevation: 4,
                        child: InkWell(
                          borderRadius: BorderRadius.circular(20.0),
                          onTap: () => NavSimulationSheet.show(
                            context,
                            engine: widget.engine,
                            onSimulatedStepMoved: () {
                              if (mounted) {
                                setState(() => _previewStepIndex = null);
                                _recenter();
                              }
                            },
                          ),
                          child: Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 10.0, vertical: 5.0),
                            child: Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                const Icon(Icons.warning_rounded, size: 14.0, color: Colors.yellowAccent),
                                const SizedBox(width: 4.0),
                                Text(
                                  'Vi phạm: ${navState.sessionViolations.length}',
                                  style: const TextStyle(
                                    color: Colors.white,
                                    fontSize: 11.0,
                                    fontWeight: FontWeight.w800,
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ),
                    ),
                  if (widget.engine.isSimulationActive)
                    Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        if (widget.engine.isAutoDriving)
                          Padding(
                            padding: const EdgeInsets.only(right: 6.0),
                            child: Material(
                              color: const Color(0xFF0F172A),
                              borderRadius: BorderRadius.circular(20.0),
                              elevation: 4,
                              child: InkWell(
                                borderRadius: BorderRadius.circular(20.0),
                                onTap: () {
                                  if (widget.engine.isSimPaused) {
                                    widget.engine.resumeAutoDrive();
                                  } else {
                                    widget.engine.pauseAutoDrive();
                                  }
                                },
                                child: Padding(
                                  padding: const EdgeInsets.symmetric(horizontal: 10.0, vertical: 6.0),
                                  child: Icon(
                                    widget.engine.isSimPaused ? Icons.play_arrow_rounded : Icons.pause_rounded,
                                    size: 16.0,
                                    color: Colors.white,
                                  ),
                                ),
                              ),
                            ),
                          ),
                        Material(
                          color: Colors.green.shade800,
                          borderRadius: BorderRadius.circular(20.0),
                          elevation: 4,
                          child: InkWell(
                            borderRadius: BorderRadius.circular(20.0),
                            onTap: () => widget.engine.stopSimulation(),
                            child: Padding(
                              padding: const EdgeInsets.symmetric(horizontal: 10.0, vertical: 6.0),
                              child: Row(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  const Icon(Icons.science_outlined, size: 14.0, color: Colors.white),
                                  const SizedBox(width: 4.0),
                                  Text(
                                    widget.engine.isAutoDriving
                                        ? 'Auto ${widget.engine.simulationTimeScale.round()}x • Tắt'
                                        : 'Mô phỏng • Tắt',
                                    style: const TextStyle(
                                      color: Colors.white,
                                      fontSize: 11.0,
                                      fontWeight: FontWeight.w700,
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ),
                        ),
                      ],
                    ),
                ],
              ),
            ),

          // 4. Speed Limit & Current Speed Badge
          Positioned(
            bottom: 215.0,
            left: 16.0,
            child: SpeedLimitBadge(
              speedLimitKmh: navState.currentSpeedLimitKmh,
              currentSpeedKmh: navState.speedKmh,
              roadName: navState.currentRoadName,
              isOverSpeed: navState.isOverSpeed,
              isMotorcycleForbidden: navState.isMotorcycleForbidden,
              onTap: () {
                if (navState.currentSpeedLimitKmh != null) {
                  widget.engine.voiceGuide.speakSpeedLimitChanged(
                    newLimit: navState.currentSpeedLimitKmh!,
                    roadName: navState.currentRoadName ?? '',
                  );
                }
              },
            ),
          ),

          // 5. Bottom GPS Stats Panel & Primary Control
          Positioned(
            bottom: 0.0,
            left: 0.0,
            right: 0.0,
            child: Container(
              padding: const EdgeInsets.only(left: 16.0, right: 16.0, bottom: 24.0),
              decoration: const BoxDecoration(
                gradient: LinearGradient(
                  begin: Alignment.topCenter,
                  end: Alignment.bottomCenter,
                  colors: [Colors.transparent, Colors.white70, Colors.white],
                ),
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Container(
                    padding: const EdgeInsets.symmetric(vertical: 16.0),
                    decoration: BoxDecoration(
                      color: AppColors.pureWhite,
                      borderRadius: const BorderRadius.only(
                        topLeft: Radius.circular(16.0),
                        topRight: Radius.circular(16.0),
                      ),
                      border: const Border(bottom: BorderSide(color: AppColors.surfaceContainer)),
                      boxShadow: [
                        BoxShadow(
                          color: Colors.black.withValues(alpha: 0.05),
                          blurRadius: 10.0,
                          offset: const Offset(0, -5),
                        )
                      ],
                    ),
                    child: Row(
                      mainAxisAlignment: MainAxisAlignment.spaceAround,
                      children: [
                        NavStatItem(
                          label: 'Thời gian',
                          value: '$navDurationMin',
                          unit: 'phút',
                          isRed: true,
                        ),
                        const SizedBox(
                          child: ColoredBox(
                            color: AppColors.surfaceContainer,
                            child: SizedBox(width: 1.0, height: 40.0),
                          ),
                        ),
                        NavStatItem(
                          label: 'Khoảng cách',
                          value: remainingKm.toStringAsFixed(1),
                          unit: 'km',
                        ),
                        const SizedBox(
                          child: ColoredBox(
                            color: AppColors.surfaceContainer,
                            child: SizedBox(width: 1.0, height: 40.0),
                          ),
                        ),
                        TweenAnimationBuilder<double>(
                          tween: Tween<double>(
                            begin: 0.0,
                            end: navState.speedKmh.clamp(0.0, 200.0),
                          ),
                          duration: const Duration(milliseconds: 700),
                          curve: Curves.easeOutCubic,
                          builder: (context, val, child) {
                            return NavStatItem(
                              label: 'Vận tốc',
                              value: val.round().toString(),
                              unit: 'km/h',
                            );
                          },
                        ),
                      ],
                    ),
                  ),

                  Container(
                    padding: const EdgeInsets.all(10.0),
                    decoration: BoxDecoration(
                      color: AppColors.pureWhite,
                      borderRadius: const BorderRadius.only(
                        bottomLeft: Radius.circular(16.0),
                        bottomRight: Radius.circular(16.0),
                      ),
                      boxShadow: [
                        BoxShadow(
                          color: Colors.black.withValues(alpha: 0.05),
                          blurRadius: 10.0,
                          offset: const Offset(0, 5),
                        )
                      ],
                    ),
                    child: Row(
                      children: [
                        ElevatedButton.icon(
                          onPressed: () async {
                            final confirmed = await ReportIncidentDialog.show(
                              context,
                              isPickupRoute: widget.isPickupRoute,
                              onConfirmIncidentStop: widget.onReportIncidentStop,
                            );
                            if (confirmed == true && mounted) {
                              widget.onStopNavigation();
                            }
                          },
                          icon: const Icon(Icons.warning_amber_rounded, size: 16.0, color: AppColors.logisticsRed),
                          label: const Text('Báo sự cố', style: TextStyle(fontSize: 11.0, fontWeight: FontWeight.bold)),
                          style: ElevatedButton.styleFrom(
                            backgroundColor: Colors.red.shade50,
                            foregroundColor: AppColors.logisticsRed,
                            padding: const EdgeInsets.symmetric(horizontal: 10.0, vertical: 12.0),
                            shape: RoundedRectangleBorder(
                              borderRadius: AppStyles.roundedLg,
                              side: BorderSide(color: AppColors.logisticsRed.withValues(alpha: 0.3)),
                            ),
                            elevation: 0,
                          ),
                        ),
                        const SizedBox(width: 8.0),

                        Expanded(
                          child: SizedBox(
                            height: 44.0,
                            child: ElevatedButton.icon(
                              onPressed: widget.onStopNavigation,
                              icon: const Icon(Icons.stop_rounded, size: 20.0),
                              label: const Text(
                                'THOÁT DẪN ĐƯỜNG',
                                style: TextStyle(
                                  fontSize: 12.0,
                                  fontWeight: FontWeight.w800,
                                  letterSpacing: 0.5,
                                ),
                              ),
                              style: ElevatedButton.styleFrom(
                                backgroundColor: AppColors.deepOnyx,
                                foregroundColor: AppColors.pureWhite,
                                shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedLg),
                                elevation: 2,
                              ),
                            ),
                          ),
                        ),
                        const SizedBox(width: 8.0),

                        GestureDetector(
                          onTap: widget.onStopNavigation,
                          child: Container(
                            width: 44.0,
                            height: 44.0,
                            decoration: BoxDecoration(
                              color: AppColors.surfaceContainerHigh,
                              borderRadius: AppStyles.roundedLg,
                            ),
                            child: const Icon(Icons.close, color: AppColors.secondary, size: 22.0),
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 12.0),

                  // Route completion progress bar
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 8.0),
                    child: LinearProgressIndicator(
                      value: widget.engine.route.totalMeters > 0
                          ? (navState.progressMeters / widget.engine.route.totalMeters).clamp(0.0, 1.0)
                          : 0.0,
                      minHeight: 6.0,
                      backgroundColor: AppColors.surfaceContainerHighest,
                      color: AppColors.logisticsRed,
                      borderRadius: BorderRadius.circular(4.0),
                    ),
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


/// Vector Chevron Arrow Painter for turn-by-turn navigation puck (points strictly 12 o'clock UP)
class NavArrowPainter extends CustomPainter {
  final Color color;
  const NavArrowPainter({this.color = Colors.white});

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = color
      ..style = PaintingStyle.fill;

    final path = Path()
      ..moveTo(size.width * 0.5, 0.0) // Apex top center
      ..lineTo(size.width, size.height) // Bottom right wing
      ..lineTo(size.width * 0.5, size.height * 0.72) // Notched tail center
      ..lineTo(0.0, size.height) // Bottom left wing
      ..close();

    canvas.drawPath(path, paint);
  }

  @override
  bool shouldRepaint(covariant CustomPainter oldDelegate) => false;
}
