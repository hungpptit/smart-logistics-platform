import 'dart:async';
import 'dart:math' as math;
import 'package:flutter/foundation.dart';
import 'package:geolocator/geolocator.dart';
import 'package:latlong2/latlong.dart';
import 'nav_config.dart';
import 'off_route_detector.dart';
import 'polyline_codec.dart';
import 'route_model.dart';
import 'route_snapper.dart';
import 'speed_limit_info.dart';
import 'speed_processor.dart';
import 'traffic_camera.dart';
import 'voice_guide.dart';
import '../services/camera_service.dart';
import '../services/speed_limit_service.dart';

/// State emitted by NavigationEngine on every position update or state transition
class NavState {
  final LatLng snappedPosition;
  final LatLng rawGpsPosition;
  final double bearing; // 0..360 deg
  final double progressMeters;
  final double totalRouteMeters;
  final double remainingRouteMeters;
  final int currentStepIndex;
  final NavStep? currentStep;
  final NavStep? nextStep;
  final double distanceToNextTurnMeters;
  final String formattedDistanceToTurn;
  final bool isArrived;
  final bool isOffRoute;
  final bool isRerouting;
  final double speedKmh;
  final List<LatLng> remainingPolyline;
  final bool isHeadUpMode;

  // Traffic Enforcement Camera Alert State
  final TrafficCamera? nearbyAlertCamera;
  final double? distanceToCameraMeters;

  // Speed Limit Alert State (Thông tư 38/2024/TT-BGTVT & OSM)
  final int? currentSpeedLimitKmh;
  final String? currentRoadName;
  final bool isOverSpeed;
  final bool isMotorcycleForbidden;
  final SpeedLimitInfo? currentSpeedLimitInfo;

  const NavState({
    required this.snappedPosition,
    required this.rawGpsPosition,
    required this.bearing,
    required this.progressMeters,
    required this.totalRouteMeters,
    required this.remainingRouteMeters,
    required this.currentStepIndex,
    this.currentStep,
    this.nextStep,
    required this.distanceToNextTurnMeters,
    required this.formattedDistanceToTurn,
    required this.isArrived,
    required this.isOffRoute,
    required this.isRerouting,
    required this.speedKmh,
    required this.remainingPolyline,
    required this.isHeadUpMode,
    this.nearbyAlertCamera,
    this.distanceToCameraMeters,
    this.currentSpeedLimitKmh,
    this.currentRoadName,
    this.isOverSpeed = false,
    this.isMotorcycleForbidden = false,
    this.currentSpeedLimitInfo,
  });

  factory NavState.initial() => NavState(
        snappedPosition: const LatLng(10.7725, 106.6980),
        rawGpsPosition: const LatLng(10.7725, 106.6980),
        bearing: 0.0,
        progressMeters: 0.0,
        totalRouteMeters: 0.0,
        remainingRouteMeters: 0.0,
        currentStepIndex: 0,
        distanceToNextTurnMeters: 0.0,
        formattedDistanceToTurn: 'Đang chuẩn bị',
        isArrived: false,
        isOffRoute: false,
        isRerouting: false,
        speedKmh: 0.0,
        remainingPolyline: const [],
        isHeadUpMode: true,
        nearbyAlertCamera: null,
        distanceToCameraMeters: null,
        currentSpeedLimitKmh: null,
        currentRoadName: null,
        isOverSpeed: false,
        isMotorcycleForbidden: false,
        currentSpeedLimitInfo: null,
      );
}

typedef RerouteCallback = Future<RouteModel?> Function(LatLng origin, LatLng destination);

/// Pure Dart Navigation Engine: Snapping, step progression, bearing smoothing, off-route & TTS
class NavigationEngine extends ChangeNotifier {
  RouteModel _route;
  final RouteSnapper _snapper = RouteSnapper();
  final OffRouteDetector _offRouteDetector = OffRouteDetector();
  final VoiceGuide _voiceGuide = VoiceGuide();
  final CameraService _cameraService = CameraService();
  final SpeedLimitService _speedLimitService = SpeedLimitService();
  final SpeedFilter _speedFilter = SpeedFilter();
  final SpeedSmoother _speedSmoother = SpeedSmoother();
  final SpeedAlert _speedAlert = SpeedAlert();
  DateTime _lastValidGpsTime = DateTime.fromMillisecondsSinceEpoch(0);
  int? _lastAnnouncedSpeedLimit;
  DateTime? _lastSpeedLimitAnnouncedTime;

  SpeedAlert get speedAlert => _speedAlert;
  SpeedSmoother get speedSmoother => _speedSmoother;
  SpeedFilter get speedFilter => _speedFilter;

  TrafficCamera? _activeAlertCamera;

  RerouteCallback? onRerouteRequested;
  LatLng? destination;

  String _vehicleType = 'MOTORCYCLE';
  double _truckWeightTons = 3.5;

  String get vehicleType => _vehicleType;
  double get truckWeightTons => _truckWeightTons;

  void setVehicleType(String type, {double? truckWeightTons}) {
    _vehicleType = type;
    if (truckWeightTons != null) _truckWeightTons = truckWeightTons;
    _prefetchSpeedLimits();
  }

  int _currentStepIndex = 0;
  double _currentBearing = 0.0;
  bool _isHeadUpMode = true;
  bool _isArrived = false;
  bool _isFirstPosition = true;
  bool _isStarted = false;

  // Strictly opt-in Simulation State (only active after user triggers inside NavigationScreen)
  bool _isSimulationActive = false;
  Timer? _simulationTimer;
  LatLng? _simulatedCoord;
  double? _simulatedSpeedTargetKmh;
  int? _simulatedSpeedLimitFallbackKmh;

  bool get isSimulationActive => _isSimulationActive;
  double? get simulatedSpeedTargetKmh => _simulatedSpeedTargetKmh;
  int? get simulatedSpeedLimitFallbackKmh => _simulatedSpeedLimitFallbackKmh;
  bool get isSimulatingSpeed =>
      _isSimulationActive && _simulatedSpeedTargetKmh != null;

  Future<void> start() async {
    if (_isStarted) return;
    _isStarted = true;

    await _voiceGuide.init();
    await _cameraService.loadCameras();
    _cameraService.resetAnnouncements();

    // Nạp giới hạn tốc độ đường bộ từ OSM & Thông tư 38/2024
    _prefetchSpeedLimits();

    // Giữ một nhịp nghỉ ngắn để TTS engine trên Android sẵn sàng
    await Future.delayed(const Duration(milliseconds: 300));

    if (_route.steps.isNotEmpty) {
      final firstStep = _route.steps.first;
      firstStep.announcedFar = true;
      final distStr = firstStep.endDist > 0 
          ? ', ${_voiceGuide.isVietnamese ? VoiceGuide.roundDistanceToSpokenVietnamese(firstStep.endDist) : "distance ${firstStep.endDist < 1000 ? "${firstStep.endDist.round()} meters" : "${(firstStep.endDist / 1000).toStringAsFixed(1)} kilometers"}"}' 
          : '';
      final prefix = _voiceGuide.isVietnamese ? 'Bắt đầu điều hướng$distStr.' : 'Navigation started$distStr.';
      await _voiceGuide.speakInstruction(firstStep.instruction, prefix: prefix);
    } else {
      await _voiceGuide.speakInstruction(_voiceGuide.isVietnamese ? 'Bắt đầu di chuyển đến điểm tiếp theo' : 'Proceed to destination');
    }
  }

  /// Nạp trước tốc độ cho toàn bộ lộ trình
  Future<void> _prefetchSpeedLimits() async {
    if (_route.steps.isEmpty) return;
    try {
      final speedMap = await _speedLimitService.prefetchForRoute(
        _route.steps,
        _vehicleType,
        truckWeightTons: _truckWeightTons,
      );
      for (final step in _route.steps) {
        if (speedMap.containsKey(step.index)) {
          final info = speedMap[step.index];
          step.speedLimitInfo = info;
          step.speedLimitKmh = info?.speedLimit;
        }
      }
      _updateState();
    } catch (e) {
      debugPrint('⚠️ [NavigationEngine] Lỗi nạp tốc độ giới hạn: $e');
    }
  }

  Future<void> speakCurrentInstruction() async {
    if (_currentStepIndex < _route.steps.length) {
      final step = _route.steps[_currentStepIndex];
      final distStr = step.endDist > 0 
          ? ', ${_voiceGuide.isVietnamese ? VoiceGuide.roundDistanceToSpokenVietnamese(step.endDist) : "distance ${step.endDist < 1000 ? "${step.endDist.round()} meters" : "${(step.endDist / 1000).toStringAsFixed(1)} kilometers"}"}' 
          : '';
      final prefix = _voiceGuide.isVietnamese ? 'Chỉ dẫn tiếp theo$distStr.' : 'Next direction$distStr.';
      await _voiceGuide.speakInstruction(step.instruction, prefix: prefix);
    } else {
      await _voiceGuide.testSpeak();
    }
  }

  NavState _currentState = NavState.initial();
  NavState get state => _currentState;

  VoiceGuide get voiceGuide => _voiceGuide;
  bool get isHeadUpMode => _isHeadUpMode;
  RouteModel get route => _route;

  NavigationEngine({
    required RouteModel initialRoute,
    this.onRerouteRequested,
    this.destination,
    String vehicleType = 'MOTORCYCLE',
    double truckWeightTons = 3.5,
  })  : _route = initialRoute,
        _vehicleType = vehicleType,
        _truckWeightTons = truckWeightTons {
    _voiceGuide.init();
    if (_route.isNotEmpty) {
      _initFromRoute();
    }
  }

  void setHeadUpMode(bool headUp) {
    _isHeadUpMode = headUp;
    _updateState(bearing: _currentBearing);
  }

  void toggleHeadUpMode() {
    setHeadUpMode(!_isHeadUpMode);
  }

  void setMute(bool muted) {
    _voiceGuide.isEnabled = !muted;
    if (muted) _voiceGuide.stop();
    notifyListeners();
  }

  void _initFromRoute() {
    stopSimulation(notify: false);
    _isFirstPosition = true;
    _snapper.reset();
    _offRouteDetector.reset();
    _speedFilter.reset();
    _speedSmoother.reset();
    _speedAlert.reset();
    _lastValidGpsTime = DateTime.fromMillisecondsSinceEpoch(0);
    _lastAnnouncedSpeedLimit = null;
    _lastSpeedLimitAnnouncedTime = null;
    _currentStepIndex = 0;
    _isArrived = false;

    for (final s in _route.steps) {
      s.resetAnnouncements();
    }

    if (_route.points.length >= 2) {
      _currentBearing = _calculateLookAheadBearing(0.0);
    }

    _updateState(
      snapped: _route.points.isNotEmpty ? _route.points.first : const LatLng(0, 0),
      raw: _route.points.isNotEmpty ? _route.points.first : const LatLng(0, 0),
      bearing: _currentBearing,
      progress: 0.0,
    );
  }

  /// Update active route (e.g. after successful reroute)
  void updateRoute(RouteModel newRoute) {
    _route = newRoute;
    _offRouteDetector.onRerouteSuccess();
    _initFromRoute();
    _prefetchSpeedLimits();
    _voiceGuide.speakRerouting();
  }

  /// Entry point for live hardware GPS stream from DriverDashboard.
  /// Automatically ignored when opt-in Simulation Mode is active so real GPS
  /// cannot overwrite simulated test speed/position.
  void processLiveGpsPosition(Position position) {
    if (_isSimulationActive) return;
    processPosition(position);
  }

  /// Main processing entry point: processes each incoming GPS position
  void processPosition(Position position) {
    if (_route.isEmpty) return;

    // 1. Áp dụng bộ lọc chất lượng GPS (SpeedFilter theo Plan Lấy tốc độ hiện tại)
    final sample = _speedFilter.process(position);
    if (sample == null) {
      // Watchdog: Nếu quá 4s không có mẫu tốt thì reset bộ làm mượt và cảnh báo
      if (_lastValidGpsTime.millisecondsSinceEpoch > 0 &&
          DateTime.now().difference(_lastValidGpsTime).inSeconds > NavConfig.gpsWatchdogTimeoutSeconds) {
        _speedSmoother.reset();
        _speedAlert.reset();
        _updateState(speedKmh: 0.0);
      }
      return;
    }

    _lastValidGpsTime = DateTime.now();

    // 2. Làm mượt tốc độ bằng Moving Average cửa sổ 3 mẫu (SpeedSmoother)
    final smoothedSpeedKmh = _speedSmoother.add(sample.kmh);
    final speedMps = smoothedSpeedKmh / 3.6;

    final rawGps = LatLng(position.latitude, position.longitude);

    // 3. Snap to route
    final snap = _snapper.snap(rawGps, _route);

    // 4. Evaluate Off-route
    final isOffRouteNow = _offRouteDetector.evaluate(
      offRouteMeters: snap.offRouteMeters,
      accuracyMeters: position.accuracy,
      speedMps: speedMps,
      progressMeters: snap.progressMeters,
      timestamp: position.timestamp,
    );

    if (!_isSimulationActive && isOffRouteNow && !_offRouteDetector.isRerouting) {
      _triggerReroute(rawGps);
    }

    // 5. Calculate Bearing
    double targetBearing = _currentBearing;
    if (snap.offRouteMeters > NavConfig.offRouteMinDistanceMeters) {
      // Off-route: Use GPS heading if moving
      if (speedMps > NavConfig.minSpeedForGpsHeadingMps && position.heading >= 0) {
        targetBearing = position.heading;
      }
    } else {
      // On-route: Look ahead on polyline for smooth bearing
      targetBearing = _calculateLookAheadBearing(snap.progressMeters);
    }
    if (_isFirstPosition) {
      _isFirstPosition = false;
      _currentBearing = targetBearing;
    } else {
      _currentBearing = smoothAngle(_currentBearing, targetBearing, NavConfig.smoothAngleFactor);
    }

    // 6. Advance Steps
    _evaluateStepProgress(snap.progressMeters, speedMps);

    // 7. Voice Guidance
    if (_currentStepIndex < _route.steps.length) {
      final currentStep = _route.steps[_currentStepIndex];
      final nextStep = (_currentStepIndex + 1 < _route.steps.length) ? _route.steps[_currentStepIndex + 1] : null;
      final distToTurn = (currentStep.endDist - snap.progressMeters).clamp(0.0, double.infinity);

      _voiceGuide.evaluateAndSpeak(
        currentStep: currentStep,
        nextStep: nextStep,
        distanceToTurnMeters: distToTurn,
        speedMps: speedMps,
      );

      // 7.1 Xử lý cảnh báo vượt tốc độ (SpeedAlert với Hysteresis & Debounce)
      final speedLimit = currentStep.speedLimitKmh ??
          (_isSimulationActive ? _simulatedSpeedLimitFallbackKmh : null);
      final shouldAlert = _speedAlert.update(
        smoothedSpeedKmh,
        speedLimit,
        now: position.timestamp,
      );
      if (shouldAlert && speedLimit != null) {
        _voiceGuide.speakSpeedAlert(
          speedLimit: speedLimit,
          currentSpeed: smoothedSpeedKmh,
        );
      }

      // 7.2 Thông báo khi tốc độ giới hạn thay đổi giữa 2 chặng đường
      if (speedLimit != null && speedLimit != _lastAnnouncedSpeedLimit) {
        final now = DateTime.now();
        if (_lastSpeedLimitAnnouncedTime == null ||
            now.difference(_lastSpeedLimitAnnouncedTime!).inSeconds >= NavConfig.speedLimitChangeAnnounceCooldown) {
          _lastAnnouncedSpeedLimit = speedLimit;
          _lastSpeedLimitAnnouncedTime = now;
          _voiceGuide.speakSpeedLimitChanged(
            newLimit: speedLimit,
            roadName: currentStep.speedLimitInfo?.roadName ?? '',
          );
        }
      }

      // 7.3 Cảnh báo đường cấm xe máy (Cao tốc)
      if (_vehicleType == 'MOTORCYCLE' && currentStep.speedLimitInfo?.motorcycleForbidden == true) {
        if (!currentStep.announcedFar) {
          _voiceGuide.speakMotorcycleForbidden();
        }
      }
    }

    // 7.5. 🎯 Quét phát hiện Camera phạt nguội gần nhất (2 tầng: Bounding Box + WGS-84)
    final camResult = _cameraService.findNearbyAlertCamera(
      currentPosition: rawGps,
      searchRadiusMeters: 450.0,
    );

    if (camResult != null) {
      final cam = camResult.camera;
      if (camResult.distanceMeters <= cam.warningDistance) {
        _activeAlertCamera = cam;
        if (!cam.isAnnounced) {
          cam.isAnnounced = true;
          debugPrint('🚨 [NavigationEngine] Cảnh báo camera phạt nguội: ${cam.name} (${camResult.distanceMeters.toStringAsFixed(0)}m)');
          _voiceGuide.speakCameraAlert(
            cameraName: cam.name,
            distanceMeters: camResult.distanceMeters,
          );
        }
      }
    } else {
      if (_activeAlertCamera != null) {
        _activeAlertCamera = null;
      }
    }

    // 8. Check Arrival
    final remaining = math.max(0.0, _route.totalMeters - snap.progressMeters);
    if (!_isArrived && remaining <= NavConfig.arrivalDistanceMeters && _currentStepIndex >= _route.steps.length - 1) {
      _isArrived = true;
      _voiceGuide.speakArrival();
    }

    // 9. Emit State
    final LatLng displaySnapped =
        (_isSimulationActive && snap.offRouteMeters > NavConfig.maxSnapDistanceMeters)
            ? rawGps
            : snap.point;
    _updateState(
      snapped: displaySnapped,
      raw: rawGps,
      bearing: _currentBearing,
      progress: snap.progressMeters,
      speedKmh: smoothedSpeedKmh,
      isOffRoute: !_isSimulationActive && snap.offRouteMeters > NavConfig.offRouteMinDistanceMeters,
    );
  }

  void _evaluateStepProgress(double progressMeters, double speedMps) {
    if (_route.steps.isEmpty) return;

    final double turnThreshold = math.max(
      NavConfig.minStepTurnThresholdMeters,
      speedMps * 2.0,
    );

    while (_currentStepIndex < _route.steps.length - 1) {
      final step = _route.steps[_currentStepIndex];
      if (progressMeters >= step.endDist - turnThreshold) {
        // Advance at most 1 step per cycle
        _currentStepIndex++;
        break;
      } else {
        break;
      }
    }
  }

  double _calculateLookAheadBearing(double currentProgressMeters) {
    final p0 = _route.getCoordinateAtDistance(currentProgressMeters);
    final p1 = _route.getCoordinateAtDistance(currentProgressMeters + NavConfig.bearingLookAheadMeters);
    return _calculateBearingBetween(p0, p1);
  }

  static double _calculateBearingBetween(LatLng start, LatLng end) {
    final lat1 = start.latitude * PolylineCodec.degToRad;
    final lat2 = end.latitude * PolylineCodec.degToRad;
    final dLon = (end.longitude - start.longitude) * PolylineCodec.degToRad;

    final y = math.sin(dLon) * math.cos(lat2);
    final x = math.cos(lat1) * math.sin(lat2) - math.sin(lat1) * math.cos(lat2) * math.cos(dLon);
    final rad = math.atan2(y, x);
    return (rad * (180.0 / math.pi) + 360.0) % 360.0;
  }

  /// Shortest-path angle smoothing to avoid full 360 spinning at 359 -> 1
  static double smoothAngle(double current, double target, double factor) {
    final diff = ((target - current + 540) % 360) - 180;
    return (current + diff * factor + 360) % 360;
  }

  static String formatDistance(double meters) {
    if (meters >= 1000) {
      return '${(meters / 1000.0).toStringAsFixed(1)} km';
    } else if (meters >= 200) {
      final rounded = ((meters / 50.0).round() * 50).toInt();
      return '$rounded m';
    } else {
      final rounded = ((meters / 10.0).round() * 10).toInt();
      return '$rounded m';
    }
  }

  Future<void> _triggerReroute(LatLng currentGps) async {
    if (onRerouteRequested == null || destination == null) return;
    _offRouteDetector.setRerouting(true);
    _voiceGuide.speakRerouting();
    notifyListeners();

    try {
      final newRoute = await onRerouteRequested!(currentGps, destination!);
      if (newRoute != null && newRoute.isNotEmpty) {
        updateRoute(newRoute);
      } else {
        _offRouteDetector.onRerouteFailed();
      }
    } catch (_) {
      _offRouteDetector.onRerouteFailed();
    }
    notifyListeners();
  }

  void _updateState({
    LatLng? snapped,
    LatLng? raw,
    double? bearing,
    double? progress,
    double? speedKmh,
    bool? isOffRoute,
  }) {
    final pSnapped = snapped ?? _currentState.snappedPosition;
    final pRaw = raw ?? _currentState.rawGpsPosition;
    final curBearing = bearing ?? _currentState.bearing;
    final curProgress = progress ?? _currentState.progressMeters;
    final curSpeed = speedKmh ?? _currentState.speedKmh;
    final curOffRoute = isOffRoute ?? _currentState.isOffRoute;

    final curStep = (_currentStepIndex < _route.steps.length) ? _route.steps[_currentStepIndex] : null;
    final nextSt = (_currentStepIndex + 1 < _route.steps.length) ? _route.steps[_currentStepIndex + 1] : null;

    final distToTurn = curStep != null ? math.max(0.0, curStep.endDist - curProgress) : 0.0;
    final remainingRoute = math.max(0.0, _route.totalMeters - curProgress);

    // Remaining points from current progress
    List<LatLng> remainingPoly = [];
    if (_route.points.isNotEmpty) {
      final segIdx = _snapper.lastSegmentIndex.clamp(0, _route.points.length - 1);
      remainingPoly = [pSnapped, ..._route.points.skip(segIdx + 1)];
    }

    final curLimit = curStep?.speedLimitKmh ??
        (_isSimulationActive ? _simulatedSpeedLimitFallbackKmh : null);
    final curRoad = curStep?.speedLimitInfo?.roadName ??
        (_isSimulationActive &&
                curStep?.speedLimitKmh == null &&
                _simulatedSpeedLimitFallbackKmh != null
            ? 'Đoạn đường mô phỏng'
            : null);
    // Vượt tốc độ giới hạn chuẩn xác có Hysteresis từ SpeedAlert
    final isOver = _speedAlert.isActive;
    final isMotoForbidden = (_vehicleType == 'MOTORCYCLE' && curStep?.speedLimitInfo?.motorcycleForbidden == true);

    _currentState = NavState(
      snappedPosition: pSnapped,
      rawGpsPosition: pRaw,
      bearing: curBearing,
      progressMeters: curProgress,
      totalRouteMeters: _route.totalMeters,
      remainingRouteMeters: remainingRoute,
      currentStepIndex: _currentStepIndex,
      currentStep: curStep,
      nextStep: nextSt,
      distanceToNextTurnMeters: distToTurn,
      formattedDistanceToTurn: formatDistance(distToTurn),
      isArrived: _isArrived,
      isOffRoute: curOffRoute,
      isRerouting: _offRouteDetector.isRerouting,
      speedKmh: curSpeed,
      remainingPolyline: remainingPoly,
      isHeadUpMode: _isHeadUpMode,
      nearbyAlertCamera: _activeAlertCamera,
      distanceToCameraMeters: _activeAlertCamera?.currentDistanceMeters,
      currentSpeedLimitKmh: curLimit,
      currentRoadName: curRoad,
      isOverSpeed: isOver,
      isMotorcycleForbidden: isMotoForbidden,
      currentSpeedLimitInfo: curStep?.speedLimitInfo,
    );

    notifyListeners();
  }

  // ------ Opt-in Navigation Simulation Controls (No impact when inactive) ------

  Position _buildSyntheticPosition(
    LatLng coord,
    double speedKmh, {
    DateTime? timestamp,
  }) {
    return Position(
      longitude: coord.longitude,
      latitude: coord.latitude,
      timestamp: timestamp ?? DateTime.now(),
      accuracy: 5.0,
      altitude: 0.0,
      altitudeAccuracy: 1.0,
      heading: _currentBearing,
      headingAccuracy: 1.0,
      speed: speedKmh / 3.6,
      speedAccuracy: 0.5,
    );
  }

  int _findSegmentIndexForDistance(double distanceMeters) {
    if (_route.cumDist.length < 2) return 0;
    int low = 0;
    int high = _route.cumDist.length - 1;
    while (low < high - 1) {
      final mid = (low + high) ~/ 2;
      if (_route.cumDist[mid] <= distanceMeters) {
        low = mid;
      } else {
        high = mid;
      }
    }
    return low;
  }

  void _ensureSimulationTimer() {
    _simulationTimer?.cancel();
    _simulationTimer = Timer.periodic(
      const Duration(milliseconds: 700),
      (_) => simulateStepTick(),
    );
  }

  /// Emits one synthetic navigation position tick while simulation mode is active.
  void simulateStepTick({DateTime? now}) {
    if (!_isSimulationActive) return;
    final coord = _simulatedCoord ?? _currentState.snappedPosition;
    final speed = _simulatedSpeedTargetKmh ?? 0.0;
    processPosition(_buildSyntheticPosition(coord, speed, timestamp: now));
  }

  /// Activates opt-in speed simulation (30 / 50 / 70 / 90 km/h).
  /// Uses a fallback speed limit only if the current road lacks OSM maxspeed metadata.
  void startSpeedSimulation(
    double targetKmh, {
    int fallbackLimitKmh = 50,
    bool enableTimer = true,
    DateTime? now,
  }) {
    _isSimulationActive = true;
    _simulatedCoord ??= _currentState.snappedPosition;
    _simulatedSpeedTargetKmh = targetKmh;
    _simulatedSpeedLimitFallbackKmh = fallbackLimitKmh;
    _speedFilter.reset();
    _speedAlert.reset();

    simulateStepTick(now: now);
    if (enableTimer) {
      _ensureSimulationTimer();
    }
  }

  /// Jumps the simulated driver position into the warning zone (~160m) of the nearest
  /// active traffic camera so HUD banner and voice alert can be verified in place.
  Future<TrafficCamera?> simulateMoveToNearestCamera({
    bool enableTimer = true,
    DateTime? now,
  }) async {
    if (_cameraService.cameras.isEmpty) {
      await _cameraService.loadCameras();
    }
    final activeCameras = _cameraService.cameras.where((c) => c.isActive).toList();
    if (activeCameras.isEmpty) return null;

    final LatLng refPos = _currentState.snappedPosition;
    TrafficCamera? bestCam;
    double bestScore = double.infinity;
    int? bestRouteIdx;

    for (final cam in activeCameras) {
      double distToRoute = Geolocator.distanceBetween(
        refPos.latitude,
        refPos.longitude,
        cam.latitude,
        cam.longitude,
      );
      int? closestIdx;
      if (_route.points.isNotEmpty) {
        for (int i = 0; i < _route.points.length; i += 3) {
          final d = PolylineCodec.fastDistanceMeters(
            _route.points[i],
            LatLng(cam.latitude, cam.longitude),
          );
          if (d < distToRoute) {
            distToRoute = d;
            closestIdx = i;
          }
        }
      }
      if (distToRoute < bestScore) {
        bestScore = distToRoute;
        bestCam = cam;
        bestRouteIdx = closestIdx;
      }
    }

    if (bestCam == null) return null;

    // Position ~160m (or inside 60% warningDistance) away from camera
    final double offsetMeters = math.min(180.0, bestCam.warningDistance * 0.6);
    const double metersPerDegLat = 111320.0;
    final double dLat = -offsetMeters / metersPerDegLat;
    LatLng camApproachPos = LatLng(
      bestCam.latitude + dLat,
      bestCam.longitude,
    );
    double? routeApproachDist;

    if (bestRouteIdx != null &&
        _route.cumDist.length > bestRouteIdx &&
        bestScore <= bestCam.warningDistance * 0.8) {
      final double camDistOnRoute = _route.cumDist[bestRouteIdx];
      final double candidateDist =
          (camDistOnRoute - 120.0).clamp(0.0, _route.totalMeters);
      final LatLng candidatePt = _route.getCoordinateAtDistance(candidateDist);
      final double distToCam = Geolocator.distanceBetween(
        candidatePt.latitude,
        candidatePt.longitude,
        bestCam.latitude,
        bestCam.longitude,
      );
      if (distToCam <= bestCam.warningDistance * 0.9) {
        camApproachPos = candidatePt;
        routeApproachDist = candidateDist;
      }
    }

    bestCam.isAnnounced = false;
    _isSimulationActive = true;
    _simulatedCoord = camApproachPos;
    _simulatedSpeedTargetKmh ??= 40.0;
    _simulatedSpeedLimitFallbackKmh ??= 50;
    _offRouteDetector.reset();
    _speedFilter.reset();

    if (routeApproachDist != null) {
      _snapper.reset(
        initialProgress: routeApproachDist,
        initialSegment: _findSegmentIndexForDistance(routeApproachDist),
      );
    } else if (_route.points.isNotEmpty) {
      _snapper.reset(initialProgress: _currentState.progressMeters, initialSegment: 0);
    }

    simulateStepTick(now: now);
    if (enableTimer) {
      _ensureSimulationTimer();
    }
    return bestCam;
  }

  /// Advances simulated position to the next navigation step (or arrival on final step)
  /// so turn-by-turn banner, remaining distance, map bearing, and TTS instructions update.
  bool simulateAdvanceToNextStep({
    bool enableTimer = true,
    DateTime? now,
  }) {
    if (_route.isEmpty) return false;

    double targetDist;
    if (_route.steps.isNotEmpty && _currentStepIndex < _route.steps.length - 1) {
      final nextStep = _route.steps[_currentStepIndex + 1];
      final double offsetInsideStep =
          math.min(15.0, math.max(2.0, nextStep.stepLengthMeters * 0.25));
      targetDist = (nextStep.startDist + offsetInsideStep)
          .clamp(0.0, math.max(0.0, _route.totalMeters - 2.0));
    } else {
      targetDist = math.max(0.0, _route.totalMeters - 5.0);
    }

    final int segIdx = _findSegmentIndexForDistance(targetDist);
    final LatLng targetCoord = _route.getCoordinateAtDistance(targetDist);

    _isSimulationActive = true;
    _simulatedCoord = targetCoord;
    _simulatedSpeedTargetKmh ??= 35.0;
    _simulatedSpeedLimitFallbackKmh ??= 50;
    _offRouteDetector.reset();
    _speedFilter.reset();
    _snapper.reset(initialProgress: targetDist, initialSegment: segIdx);

    simulateStepTick(now: now);
    if (enableTimer) {
      _ensureSimulationTimer();
    }

    if (!_isArrived && _currentStepIndex < _route.steps.length && _voiceGuide.isEnabled) {
      speakCurrentInstruction();
    }
    return true;
  }

  /// Turns off simulation mode completely and restores normal live GPS operation.
  void stopSimulation({bool notify = true}) {
    _simulationTimer?.cancel();
    _simulationTimer = null;
    final bool wasActive = _isSimulationActive;
    _isSimulationActive = false;
    _simulatedCoord = null;
    _simulatedSpeedTargetKmh = null;
    _simulatedSpeedLimitFallbackKmh = null;

    if (wasActive) {
      _speedFilter.reset();
      _speedSmoother.reset();
      _speedAlert.reset();
      _activeAlertCamera = null;
      _updateState(speedKmh: 0.0);
    } else if (notify) {
      notifyListeners();
    }
  }

  @override
  void dispose() {
    _simulationTimer?.cancel();
    _simulationTimer = null;
    _voiceGuide.stop();
    super.dispose();
  }
}
