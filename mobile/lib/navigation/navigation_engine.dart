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

/// Bản ghi vi phạm giao thông phát sinh trong hành trình (thật hoặc mô phỏng)
class DriverViolationEvent {
  final String id;
  final String violationType; // OVERSPEED, SPEED_CAMERA, RED_LIGHT, FORBIDDEN_ROAD, OFF_ROUTE
  final String severity; // WARNING, CRITICAL
  final double? recordedSpeedKmh;
  final int? speedLimitKmh;
  final LatLng location;
  final String? cameraCode;
  final String? cameraName;
  final String description;
  final DateTime occurredAt;
  final bool isSimulated;

  const DriverViolationEvent({
    required this.id,
    required this.violationType,
    this.severity = 'WARNING',
    this.recordedSpeedKmh,
    this.speedLimitKmh,
    required this.location,
    this.cameraCode,
    this.cameraName,
    required this.description,
    required this.occurredAt,
    this.isSimulated = false,
  });
}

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

  // Auto-Drive Simulation & Violation HUD State
  final bool isAutoDriving;
  final bool isSimPaused;
  final double simulationTimeScale;
  final double simulationProgressRatio;
  final DriverViolationEvent? activeViolation;
  final List<DriverViolationEvent> sessionViolations;
  final bool isSimulatedRedLightActive;
  final TrafficCamera? pendingRedLightCamera;
  final bool isSimulatedForbiddenRoadActive;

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
    this.isAutoDriving = false,
    this.isSimPaused = false,
    this.simulationTimeScale = 1.0,
    this.simulationProgressRatio = 0.0,
    this.activeViolation,
    this.sessionViolations = const [],
    this.isSimulatedRedLightActive = false,
    this.pendingRedLightCamera,
    this.isSimulatedForbiddenRoadActive = false,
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
        isAutoDriving: false,
        isSimPaused: false,
        simulationTimeScale: 1.0,
        simulationProgressRatio: 0.0,
        activeViolation: null,
        sessionViolations: const [],
        isSimulatedRedLightActive: false,
        pendingRedLightCamera: null,
        isSimulatedForbiddenRoadActive: false,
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
  List<({TrafficCamera camera, double routeProgressMeters, double offsetMeters})>
      _routeCameras = const [];

  void _refreshRouteCameras() {
    if (_route.isEmpty || _cameraService.cameras.isEmpty) {
      _routeCameras = const [];
      return;
    }
    _routeCameras = _cameraService.findCamerasAlongRoute(
      routePoints: _route.points,
      cumDist: _route.cumDist,
      corridorMeters: 25.0,
    );
  }

  CameraNearbyResult? _findRouteMatchedCamera({
    required LatLng rawGps,
    required double progressMeters,
    required double offRouteMeters,
    required double speedKmh,
  }) {
    final bool isOffRoute =
        offRouteMeters > NavConfig.offRouteMinDistanceMeters ||
            _simulatedOffRouteOffsetMeters > 0;

    if (isOffRoute) {
      return _cameraService.findNearbyAlertCamera(
        currentPosition: rawGps,
        searchRadiusMeters: 450.0,
        vehicleBearingDegrees:
            (_isAutoDriving || speedKmh > NavConfig.minMovingSpeedKmh)
                ? _currentBearing
                : null,
        maxBearingDiffDegrees: 115.0,
      );
    }

    if (_routeCameras.isEmpty) return null;

    TrafficCamera? closestCam;
    double minDistance = double.infinity;
    final bool checkBearing =
        _isAutoDriving || speedKmh > NavConfig.minMovingSpeedKmh;

    for (final entry in _routeCameras) {
      final cam = entry.camera;
      if (!cam.isActive) continue;

      final double aheadMeters = entry.routeProgressMeters - progressMeters;
      // Chỉ xét camera đang ở phía trước trên tuyến (cho phép trễ nhẹ -15m do sai số GPS)
      if (aheadMeters < -15.0 || aheadMeters > 450.0) continue;

      if (checkBearing && cam.bearing != null) {
        final diff = ((cam.bearing! - _currentBearing + 540) % 360) - 180;
        if (diff.abs() > 115.0) continue;
      }

      final double distance = Geolocator.distanceBetween(
        rawGps.latitude,
        rawGps.longitude,
        cam.latitude,
        cam.longitude,
      );
      cam.currentDistanceMeters = distance;

      if (distance <= 450.0 && distance < minDistance) {
        minDistance = distance;
        closestCam = cam;
      }
    }

    if (closestCam != null) {
      return CameraNearbyResult(camera: closestCam, distanceMeters: minDistance);
    }
    return null;
  }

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
  static const List<double> kTimeScalePresets = [1.0, 5.0, 10.0, 20.0];

  bool _isSimulationActive = false;
  bool _isAutoDriving = false;
  bool _isSimPaused = false;
  bool _smoothAcceleration = true;
  double _simulationTimeScale = 10.0; // Mặc định 10x (2s thật = 20s mô phỏng)
  double _simDistanceMeters = 0.0;
  double _currentSimSpeedKmh = 0.0;
  DateTime? _simulatedClock;
  DateTime? _lastRealTickAt;
  DateTime _lastSocketEmitAt = DateTime.fromMillisecondsSinceEpoch(0);
  Timer? _simulationTimer;
  LatLng? _simulatedCoord;
  double? _simulatedSpeedTargetKmh;
  int? _simulatedSpeedLimitFallbackKmh;

  // Simulation Violation Triggers & Telemetry State
  bool _isSimulatedRedLightActive = false;
  TrafficCamera? _armedRedLightCamera;
  bool _simulatedForbiddenRoadOverride = false;
  double _simulatedOffRouteOffsetMeters = 0.0;
  DateTime? _forbiddenSustainedSinceSim;
  DriverViolationEvent? _activeViolation;
  DateTime? _activeViolationRealTime;
  final List<DriverViolationEvent> _sessionViolations = [];
  final Map<String, DateTime> _violationSimCooldowns = {};

  void Function(Position simulatedPosition)? onSimulatedPositionEmit;
  void Function(DriverViolationEvent violation)? onViolationDetected;

  bool get isSimulationActive => _isSimulationActive;
  bool get isAutoDriving => _isAutoDriving;
  bool get isSimPaused => _isSimPaused;
  bool get smoothAcceleration => _smoothAcceleration;
  double get simulationTimeScale => _simulationTimeScale;
  double? get simulatedSpeedTargetKmh => _simulatedSpeedTargetKmh;
  int? get simulatedSpeedLimitFallbackKmh => _simulatedSpeedLimitFallbackKmh;
  bool get isSimulatingSpeed =>
      _isSimulationActive && _simulatedSpeedTargetKmh != null;
  bool get isSimulatedRedLightActive => _isSimulatedRedLightActive;
  bool get isSimulatedForbiddenRoadActive => _simulatedForbiddenRoadOverride;
  bool get isSimulatedOffRouteActive => _simulatedOffRouteOffsetMeters > 0;
  List<DriverViolationEvent> get sessionViolations =>
      List.unmodifiable(_sessionViolations);

  Future<void> start() async {
    if (_isStarted) return;
    _isStarted = true;

    await _voiceGuide.init();
    await _cameraService.loadCameras();
    _cameraService.resetAnnouncements();
    _refreshRouteCameras();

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
    _refreshRouteCameras();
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
  void processPosition(Position position, {DateTime? evaluationNow}) {
    if (_route.isEmpty) return;

    // 1. Áp dụng bộ lọc chất lượng GPS (SpeedFilter theo Plan Lấy tốc độ hiện tại)
    final sample = _speedFilter.process(position, now: evaluationNow);
    if (sample == null) {
      // Watchdog: Nếu quá 4s không có mẫu tốt thì reset bộ làm mượt và cảnh báo
      if (_lastValidGpsTime.millisecondsSinceEpoch > 0 &&
          (evaluationNow ?? DateTime.now()).difference(_lastValidGpsTime).inSeconds > NavConfig.gpsWatchdogTimeoutSeconds) {
        _speedSmoother.reset();
        _speedAlert.reset();
        _updateState(speedKmh: 0.0);
      }
      return;
    }

    _lastValidGpsTime = evaluationNow ?? DateTime.now();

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

    if ((!_isSimulationActive || _simulatedOffRouteOffsetMeters > 0) &&
        isOffRouteNow &&
        !_offRouteDetector.isRerouting) {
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
    int? resolvedLimitForViolations = _isSimulationActive ? _simulatedSpeedLimitFallbackKmh : null;
    bool resolvedForbiddenForViolations = _isSimulationActive && _simulatedForbiddenRoadOverride;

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
      resolvedLimitForViolations = speedLimit;
      final shouldAlert = _speedAlert.update(
        smoothedSpeedKmh,
        speedLimit,
        now: evaluationNow ?? position.timestamp,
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
      final bool isForbiddenStep = (_vehicleType == 'MOTORCYCLE' &&
              currentStep.speedLimitInfo?.motorcycleForbidden == true) ||
          (_isSimulationActive && _simulatedForbiddenRoadOverride);
      resolvedForbiddenForViolations = isForbiddenStep;
      if (isForbiddenStep && !currentStep.announcedFar) {
        _voiceGuide.speakMotorcycleForbidden();
      }
    }

    // 7.5. 🎯 Quét phát hiện Camera phạt nguội theo đúng tuyến đường (chỉ cảnh báo cam phía trước trên tuyến; fallback bán kính nếu đang lệch tuyến)
    final camResult = _findRouteMatchedCamera(
      rawGps: rawGps,
      progressMeters: snap.progressMeters,
      offRouteMeters: snap.offRouteMeters,
      speedKmh: smoothedSpeedKmh,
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

    // 7.6. 🚨 Đánh giá vi phạm giao thông (Camera tốc độ, Vượt đèn đỏ, Đường cấm, Lệch tuyến, Quá tốc)
    _evaluateTrafficViolations(
      simNow: evaluationNow ?? position.timestamp,
      position: rawGps,
      speedKmh: smoothedSpeedKmh,
      routeSpeedLimitKmh: resolvedLimitForViolations,
      cameraResult: camResult,
      isForbiddenNow: resolvedForbiddenForViolations,
      isOffRouteNow: (!_isSimulationActive || _simulatedOffRouteOffsetMeters > 0) &&
          snap.offRouteMeters > NavConfig.offRouteMinDistanceMeters,
    );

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
      isOffRoute: (!_isSimulationActive || _simulatedOffRouteOffsetMeters > 0) &&
          snap.offRouteMeters > NavConfig.offRouteMinDistanceMeters,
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
    if (!start.latitude.isFinite ||
        !start.longitude.isFinite ||
        !end.latitude.isFinite ||
        !end.longitude.isFinite) {
      return 0.0;
    }
    final lat1 = start.latitude * PolylineCodec.degToRad;
    final lat2 = end.latitude * PolylineCodec.degToRad;
    final dLon = (end.longitude - start.longitude) * PolylineCodec.degToRad;

    final y = math.sin(dLon) * math.cos(lat2);
    final x = math.cos(lat1) * math.sin(lat2) - math.sin(lat1) * math.cos(lat2) * math.cos(dLon);
    final rad = math.atan2(y, x);
    if (!rad.isFinite) return 0.0;
    return (rad * (180.0 / math.pi) + 360.0) % 360.0;
  }

  /// Shortest-path angle smoothing to avoid full 360 spinning at 359 -> 1
  static double smoothAngle(double current, double target, double factor) {
    if (!target.isFinite) return current.isFinite ? current : 0.0;
    if (!current.isFinite) return target;
    final diff = ((target - current + 540) % 360) - 180;
    final next = (current + diff * factor + 360) % 360;
    return next.isFinite ? next : 0.0;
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
    final pSnappedRaw = snapped ?? _currentState.snappedPosition;
    final pSnapped = (pSnappedRaw.latitude.isFinite && pSnappedRaw.longitude.isFinite)
        ? pSnappedRaw
        : _currentState.snappedPosition;
    final pRawCandidate = raw ?? _currentState.rawGpsPosition;
    final pRaw = (pRawCandidate.latitude.isFinite && pRawCandidate.longitude.isFinite)
        ? pRawCandidate
        : _currentState.rawGpsPosition;
    final rawBearing = bearing ?? _currentState.bearing;
    final curBearing = rawBearing.isFinite ? rawBearing : 0.0;
    final rawProgress = progress ?? _currentState.progressMeters;
    final curProgress = rawProgress.isFinite ? rawProgress : 0.0;
    final rawSpeed = speedKmh ?? _currentState.speedKmh;
    final curSpeed = rawSpeed.isFinite ? rawSpeed : 0.0;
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
    final isMotoForbidden = (_vehicleType == 'MOTORCYCLE' && curStep?.speedLimitInfo?.motorcycleForbidden == true) ||
        (_isSimulationActive && _simulatedForbiddenRoadOverride);

    if (_activeViolation != null &&
        _activeViolationRealTime != null &&
        DateTime.now().difference(_activeViolationRealTime!).inSeconds >= 4) {
      _activeViolation = null;
      _activeViolationRealTime = null;
    }

    final double simRatio = _route.totalMeters > 0
        ? ((_isAutoDriving ? _simDistanceMeters : curProgress) / _route.totalMeters).clamp(0.0, 1.0)
        : 0.0;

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
      isAutoDriving: _isAutoDriving,
      isSimPaused: _isSimPaused,
      simulationTimeScale: _simulationTimeScale,
      simulationProgressRatio: simRatio,
      activeViolation: _activeViolation,
      sessionViolations: List.unmodifiable(_sessionViolations),
      isSimulatedRedLightActive: _isSimulatedRedLightActive,
      pendingRedLightCamera: _armedRedLightCamera,
      isSimulatedForbiddenRoadActive: _simulatedForbiddenRoadOverride,
    );

    notifyListeners();
  }

  // ------ Traffic Violation Detection & Recording ------

  bool _canRecordViolation(String key, DateTime simNow, int cooldownSimSeconds) {
    final prev = _violationSimCooldowns[key];
    if (prev == null) return true;
    return simNow.difference(prev).inSeconds.abs() >= cooldownSimSeconds;
  }

  void _recordViolationEvent({
    required String cooldownKey,
    required DateTime simNow,
    required String violationType,
    required String severity,
    required LatLng position,
    required String description,
    double? recordedSpeedKmh,
    int? speedLimitKmh,
    TrafficCamera? camera,
  }) {
    _violationSimCooldowns[cooldownKey] = simNow;
    final event = DriverViolationEvent(
      id: '${simNow.millisecondsSinceEpoch}_${_sessionViolations.length}',
      violationType: violationType,
      severity: severity,
      recordedSpeedKmh: recordedSpeedKmh,
      speedLimitKmh: speedLimitKmh,
      location: position,
      cameraCode: camera?.code,
      cameraName: camera?.name,
      description: description,
      occurredAt: simNow,
      isSimulated: _isSimulationActive,
    );
    _sessionViolations.insert(0, event);
    if (_sessionViolations.length > 50) {
      _sessionViolations.removeRange(50, _sessionViolations.length);
    }
    _activeViolation = event;
    _activeViolationRealTime = DateTime.now();

    _voiceGuide.speakViolationRecorded(
      violationType: violationType,
      cameraName: camera?.name,
      recordedSpeedKmh: recordedSpeedKmh?.round(),
      speedLimitKmh: speedLimitKmh,
    );
    onViolationDetected?.call(event);
  }

  void _evaluateTrafficViolations({
    required DateTime simNow,
    required LatLng position,
    required double speedKmh,
    required int? routeSpeedLimitKmh,
    required CameraNearbyResult? cameraResult,
    required bool isForbiddenNow,
    required bool isOffRouteNow,
  }) {
    // Chỉ chủ động ghi vi phạm camera/đèn đỏ/đường cấm/lệch tuyến khi đang di chuyển thực tế (> 5 km/h)
    bool speedCameraTriggeredNow = false;

    // 1. Dính Camera phạt nguội tốc độ (trong vùng chụp lõi <= 85m)
    if (cameraResult != null &&
        cameraResult.camera.enforcesSpeed &&
        cameraResult.distanceMeters <= 85.0 &&
        speedKmh > NavConfig.minMovingSpeedKmh) {
      final cam = cameraResult.camera;
      final int camLimit = routeSpeedLimitKmh != null
          ? math.min(cam.speedLimitKmh, routeSpeedLimitKmh)
          : cam.speedLimitKmh;
      if (speedKmh > camLimit + NavConfig.speedAlertToleranceKmh) {
        final key = 'SPEED_CAMERA:${cam.code}';
        if (_canRecordViolation(key, simNow, 60)) {
          speedCameraTriggeredNow = true;
          _recordViolationEvent(
            cooldownKey: key,
            simNow: simNow,
            violationType: 'SPEED_CAMERA',
            severity: 'CRITICAL',
            position: position,
            recordedSpeedKmh: speedKmh,
            speedLimitKmh: camLimit,
            camera: cam,
            description:
                'Chạy ${speedKmh.round()} km/h vượt giới hạn $camLimit km/h tại ${cam.name}',
          );
        }
      }
    }

    // 2. Vượt đèn đỏ tại chốt Camera (khi bật pha đèn đỏ mô phỏng)
    if (_isSimulatedRedLightActive) {
      final TrafficCamera? redCam = _armedRedLightCamera ??
          ((cameraResult != null && cameraResult.camera.enforcesRedLight)
              ? cameraResult.camera
              : null);
      if (redCam != null) {
        final double dist = Geolocator.distanceBetween(
          position.latitude,
          position.longitude,
          redCam.latitude,
          redCam.longitude,
        );
        if (dist <= 55.0 && speedKmh > 5.0) {
          final key = 'RED_LIGHT:${redCam.code}';
          if (_canRecordViolation(key, simNow, 60)) {
            _recordViolationEvent(
              cooldownKey: key,
              simNow: simNow,
              violationType: 'RED_LIGHT',
              severity: 'CRITICAL',
              position: position,
              recordedSpeedKmh: speedKmh,
              speedLimitKmh: redCam.speedLimitKmh,
              camera: redCam,
              description:
                  'Không chấp hành tín hiệu đèn đỏ (${speedKmh.round()} km/h) tại ${redCam.name}',
            );
          }
          _isSimulatedRedLightActive = false;
          _armedRedLightCamera = null;
        }
      }
    }

    // 3. Đi vào đường cấm (duy trì > 4 giây mô phỏng khi đang di chuyển)
    if (isForbiddenNow && speedKmh > 5.0) {
      _forbiddenSustainedSinceSim ??= simNow;
      if (simNow.difference(_forbiddenSustainedSinceSim!).inSeconds >= 4) {
        if (_canRecordViolation('FORBIDDEN_ROAD', simNow, 30)) {
          _recordViolationEvent(
            cooldownKey: 'FORBIDDEN_ROAD',
            simNow: simNow,
            violationType: 'FORBIDDEN_ROAD',
            severity: 'CRITICAL',
            position: position,
            recordedSpeedKmh: speedKmh,
            speedLimitKmh: routeSpeedLimitKmh,
            description: 'Đi vào đoạn đường cấm phương tiện đang lưu thông',
          );
        }
      }
    } else {
      _forbiddenSustainedSinceSim = null;
    }

    // 4. Lệch lộ trình điều phối
    if (isOffRouteNow && speedKmh > 5.0) {
      if (_canRecordViolation('OFF_ROUTE', simNow, 30)) {
        _recordViolationEvent(
          cooldownKey: 'OFF_ROUTE',
          simNow: simNow,
          violationType: 'OFF_ROUTE',
          severity: 'WARNING',
          position: position,
          recordedSpeedKmh: speedKmh,
          description: 'Phương tiện đi chệch khỏi lộ trình giao nhận được phân công',
        );
      }
    }

    // 5. Quá tốc độ kéo dài ngoài chốt camera (chỉ ghi nếu chưa bị phạt camera ngay tích tắc này)
    if (_speedAlert.isActive && !speedCameraTriggeredNow && speedKmh > 5.0) {
      if (_canRecordViolation('OVERSPEED', simNow, 30)) {
        _recordViolationEvent(
          cooldownKey: 'OVERSPEED',
          simNow: simNow,
          violationType: 'OVERSPEED',
          severity: 'WARNING',
          position: position,
          recordedSpeedKmh: speedKmh,
          speedLimitKmh: routeSpeedLimitKmh,
          description:
              'Duy trì tốc độ ${speedKmh.round()} km/h vượt giới hạn ${routeSpeedLimitKmh ?? 50} km/h',
        );
      }
    }
  }

  void clearActiveViolationBanner() {
    if (_activeViolation != null) {
      _activeViolation = null;
      _activeViolationRealTime = null;
      _updateState();
    }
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

  LatLng _applyOffRouteOffset(LatLng baseCoord, double bearingDeg, double offsetMeters) {
    if (offsetMeters <= 0.1) return baseCoord;
    final double perpRad = ((bearingDeg + 90.0) % 360.0) * PolylineCodec.degToRad;
    final double cosLat = math.max(0.1, math.cos(baseCoord.latitude * PolylineCodec.degToRad));
    final double dLat = (offsetMeters * math.cos(perpRad)) / 111320.0;
    final double dLng = (offsetMeters * math.sin(perpRad)) / (111320.0 * cosLat);
    return LatLng(baseCoord.latitude + dLat, baseCoord.longitude + dLng);
  }

  void _ensureSimulationTimer() {
    _simulationTimer?.cancel();
    _lastRealTickAt = DateTime.now();
    _simulationTimer = Timer.periodic(
      Duration(milliseconds: _isAutoDriving ? 250 : 700),
      (_) => simulateStepTick(),
    );
  }

  void _emitThrottledSimulatedGps(Position pos, {bool force = false}) {
    if (onSimulatedPositionEmit == null) return;
    final now = DateTime.now();
    if (force || now.difference(_lastSocketEmitAt).inMilliseconds >= 750) {
      _lastSocketEmitAt = now;
      onSimulatedPositionEmit!(pos);
    }
  }

  /// Emits one synthetic navigation position tick while simulation mode is active.
  /// When [_isAutoDriving] is enabled, advances along [_route] scaled by [_simulationTimeScale].
  void simulateStepTick({DateTime? now, Duration? fixedRealDt}) {
    if (!_isSimulationActive) return;

    final DateTime realNow = DateTime.now();
    double realDtSec;
    if (fixedRealDt != null) {
      realDtSec = (fixedRealDt.inMilliseconds / 1000.0).clamp(0.05, 5.0);
    } else if (_lastRealTickAt != null) {
      realDtSec = (realNow.difference(_lastRealTickAt!).inMilliseconds / 1000.0).clamp(0.05, 0.8);
    } else {
      realDtSec = _isAutoDriving ? 0.25 : 0.7;
    }
    _lastRealTickAt = realNow;

    final double simDtSec =
        (_isAutoDriving && !_isSimPaused) ? realDtSec * _simulationTimeScale : realDtSec;

    if (now != null) {
      _simulatedClock = now;
    } else {
      final baseClock = _simulatedClock ?? realNow;
      _simulatedClock = baseClock.add(Duration(milliseconds: (simDtSec * 1000).round()));
    }

    double speedToEmit;
    if (_isAutoDriving) {
      final double targetKmh = _isSimPaused ? 0.0 : (_simulatedSpeedTargetKmh ?? 45.0);
      if (_isSimPaused) {
        _currentSimSpeedKmh = 0.0;
      } else if (!_smoothAcceleration) {
        _currentSimSpeedKmh = targetKmh;
      } else {
        const double maxAccelKmhPerSimSec = 25.0;
        final double maxDelta = maxAccelKmhPerSimSec * math.max(0.1, simDtSec);
        final double diff = targetKmh - _currentSimSpeedKmh;
        if (diff.abs() <= maxDelta) {
          _currentSimSpeedKmh = targetKmh;
        } else {
          _currentSimSpeedKmh += diff.sign * maxDelta;
        }
      }
      speedToEmit = _currentSimSpeedKmh;

      if (!_isSimPaused && _route.isNotEmpty) {
        final double stepMeters = (speedToEmit / 3.6) * simDtSec;
        _simDistanceMeters =
            (_simDistanceMeters + stepMeters).clamp(0.0, _route.totalMeters);
        final LatLng onRoad = _route.getCoordinateAtDistance(_simDistanceMeters);
        _simulatedCoord = _simulatedOffRouteOffsetMeters > 0
            ? _applyOffRouteOffset(onRoad, _currentBearing, _simulatedOffRouteOffsetMeters)
            : onRoad;

        // Tự dừng khi tới đích tuyến đường
        if (_route.totalMeters > 0 &&
            _simDistanceMeters >= _route.totalMeters - (NavConfig.arrivalDistanceMeters * 0.4)) {
          _isSimPaused = true;
          _currentSimSpeedKmh = 0.0;
          _simulatedSpeedTargetKmh = 0.0;
          speedToEmit = 0.0;
        }
      }
    } else {
      speedToEmit = _simulatedSpeedTargetKmh ?? 0.0;
    }

    final coord = _simulatedCoord ?? _currentState.snappedPosition;
    final pos = _buildSyntheticPosition(
      coord,
      speedToEmit,
      timestamp: _simulatedClock,
    );
    processPosition(pos, evaluationNow: _simulatedClock);
    _emitThrottledSimulatedGps(pos, force: _isArrived);
  }

  /// Bắt đầu chế độ TỰ LÁI MÔ PHỎNG DỌC TUYẾN ĐƯỜNG (mặc định 10x: 2s thực = 20s mô phỏng).
  void startAutoDriveSimulation({
    double initialSpeedKmh = 45.0,
    double timeScale = 10.0,
    int fallbackLimitKmh = 50,
    bool resetToStartIfFar = true,
    bool enableTimer = true,
    DateTime? now,
  }) {
    if (_route.isEmpty) return;

    final bool wasFarFromRoute =
        _currentState.progressMeters <= 1.0 && _route.points.isNotEmpty &&
        Geolocator.distanceBetween(
              _currentState.snappedPosition.latitude,
              _currentState.snappedPosition.longitude,
              _route.points.first.latitude,
              _route.points.first.longitude,
            ) >
            500.0;

    if (!_isAutoDriving) {
      if (resetToStartIfFar && (wasFarFromRoute || _isArrived)) {
        _simDistanceMeters = 0.0;
        _isArrived = false;
        _currentStepIndex = 0;
        for (final s in _route.steps) {
          s.resetAnnouncements();
        }
      } else {
        _simDistanceMeters = _currentState.progressMeters.clamp(0.0, _route.totalMeters);
      }
    }

    _isSimulationActive = true;
    _isAutoDriving = true;
    _isSimPaused = false;
    _simulationTimeScale = timeScale.clamp(1.0, 40.0);
    _simulatedSpeedTargetKmh = initialSpeedKmh;
    _currentSimSpeedKmh = initialSpeedKmh;
    _simulatedSpeedLimitFallbackKmh = fallbackLimitKmh;
    _simulatedClock = now ?? DateTime.now();
    _lastRealTickAt = DateTime.now();

    final LatLng startPt = _route.getCoordinateAtDistance(_simDistanceMeters);
    _simulatedCoord = _simulatedOffRouteOffsetMeters > 0
        ? _applyOffRouteOffset(startPt, _currentBearing, _simulatedOffRouteOffsetMeters)
        : startPt;
    _snapper.reset(
      initialProgress: _simDistanceMeters,
      initialSegment: _findSegmentIndexForDistance(_simDistanceMeters),
    );
    _offRouteDetector.reset();
    _speedFilter.reset();
    _speedAlert.reset();

    final pos = _buildSyntheticPosition(_simulatedCoord!, initialSpeedKmh, timestamp: _simulatedClock);
    processPosition(pos, evaluationNow: _simulatedClock);
    _emitThrottledSimulatedGps(pos, force: true);

    if (enableTimer) {
      _ensureSimulationTimer();
    }
  }

  void pauseAutoDrive() {
    if (!_isAutoDriving) return;
    _isSimPaused = true;
    _currentSimSpeedKmh = 0.0;
    simulateStepTick(fixedRealDt: const Duration(milliseconds: 250));
  }

  void resumeAutoDrive({double? speedKmh}) {
    if (!_isAutoDriving) {
      startAutoDriveSimulation(
        initialSpeedKmh: speedKmh ?? 45.0,
        timeScale: _simulationTimeScale,
      );
      return;
    }
    _isSimPaused = false;
    if (speedKmh != null) {
      _simulatedSpeedTargetKmh = speedKmh;
    } else if ((_simulatedSpeedTargetKmh ?? 0.0) <= 0.0) {
      _simulatedSpeedTargetKmh = 45.0;
    }
    _lastRealTickAt = DateTime.now();
    _ensureSimulationTimer();
  }

  void setSimulationTimeScale(double timeScale) {
    _simulationTimeScale = timeScale.clamp(1.0, 40.0);
    _updateState();
  }

  void setSmoothAcceleration(bool enabled) {
    _smoothAcceleration = enabled;
    notifyListeners();
  }

  void setSimulatedSpeedLimitFallback(int limitKmh) {
    _simulatedSpeedLimitFallbackKmh = limitKmh.clamp(20, 120);
    _updateState();
  }

  /// Tua nhanh vị trí xe tới tỷ lệ tiến độ [0.0 .. 1.0] trên lộ trình.
  void seekSimulationProgress(double ratio, {bool enableTimer = true}) {
    if (_route.isEmpty) return;
    final double clamped = ratio.clamp(0.0, 1.0);
    final double targetDist = _route.totalMeters * clamped;

    _isSimulationActive = true;
    _isAutoDriving = true;
    _simDistanceMeters = targetDist;
    _isArrived = false;
    _simulatedClock ??= DateTime.now();
    _simulatedSpeedLimitFallbackKmh ??= 50;
    _simulatedSpeedTargetKmh ??= 45.0;
    _currentSimSpeedKmh = _isSimPaused ? 0.0 : (_simulatedSpeedTargetKmh ?? 45.0);

    final int segIdx = _findSegmentIndexForDistance(targetDist);
    final LatLng targetPt = _route.getCoordinateAtDistance(targetDist);
    _simulatedCoord = _simulatedOffRouteOffsetMeters > 0
        ? _applyOffRouteOffset(targetPt, _currentBearing, _simulatedOffRouteOffsetMeters)
        : targetPt;

    // Đồng bộ step index theo targetDist
    _currentStepIndex = 0;
    for (int i = 0; i < _route.steps.length; i++) {
      if (targetDist >= _route.steps[i].startDist) {
        _currentStepIndex = i;
      }
      _route.steps[i].resetAnnouncements();
    }

    _snapper.reset(initialProgress: targetDist, initialSegment: segIdx);
    _offRouteDetector.reset();
    _speedFilter.reset();

    final pos = _buildSyntheticPosition(
      _simulatedCoord!,
      _currentSimSpeedKmh,
      timestamp: _simulatedClock,
    );
    processPosition(pos, evaluationNow: _simulatedClock);
    _emitThrottledSimulatedGps(pos, force: true);

    if (enableTimer) {
      _ensureSimulationTimer();
    }
  }

  /// Activates opt-in speed simulation (30 / 50 / 70 / 90 km/h).
  /// Nếu Auto-Drive đang chạy thì đổi vận tốc mục tiêu ngay trên đường đang đi.
  void startSpeedSimulation(
    double targetKmh, {
    int fallbackLimitKmh = 50,
    bool enableTimer = true,
    DateTime? now,
    double? timeScale,
  }) {
    _isSimulationActive = true;
    if (timeScale != null) {
      _simulationTimeScale = timeScale.clamp(1.0, 40.0);
    }
    _simulatedCoord ??= _currentState.snappedPosition;
    _simulatedSpeedTargetKmh = targetKmh;
    if (_isAutoDriving) {
      _isSimPaused = targetKmh <= 0.0;
      if (!_smoothAcceleration || targetKmh <= 0.0) {
        _currentSimSpeedKmh = targetKmh;
      }
    }
    _simulatedSpeedLimitFallbackKmh = fallbackLimitKmh;
    _simulatedClock = now ?? _simulatedClock ?? DateTime.now();
    _lastRealTickAt = DateTime.now();
    _speedFilter.reset();
    if (!_isAutoDriving) {
      _speedAlert.reset();
    }

    final pos = _buildSyntheticPosition(
      _simulatedCoord!,
      _isAutoDriving ? _currentSimSpeedKmh : targetKmh,
      timestamp: _simulatedClock,
    );
    processPosition(pos, evaluationNow: _simulatedClock);
    _emitThrottledSimulatedGps(pos, force: true);
    if (enableTimer) {
      _ensureSimulationTimer();
    }
  }

  /// Kịch bản 1 chạm: Đưa xe tới trước chốt Camera tốc độ gần nhất (~220m) với vận tốc vượt ngưỡng
  /// để demo cảnh báo sớm -> băng qua vùng chụp phạt nguội -> flash & bắn biên bản lên Web.
  Future<TrafficCamera?> triggerSpeedCameraViolationDemo({
    double overspeedDeltaKmh = 22.0,
    bool enableTimer = true,
  }) async {
    if (_cameraService.cameras.isEmpty) {
      await _cameraService.loadCameras();
    }
    final along = _cameraService.findCamerasAlongRoute(
      routePoints: _route.points,
      cumDist: _route.cumDist,
      corridorMeters: 25.0,
      cameraTypeFilter: 'SPEED',
    );

    if (along.isNotEmpty) {
      final chosen = along.firstWhere(
        (m) => m.routeProgressMeters >= _simDistanceMeters - 30.0,
        orElse: () => along.first,
      );
      final cam = chosen.camera;
      cam.isAnnounced = false;
      _violationSimCooldowns.remove('SPEED_CAMERA:${cam.code}');

      final double startDist = (chosen.routeProgressMeters - 220.0).clamp(0.0, _route.totalMeters);
      final double targetSpeed = (cam.speedLimitKmh + overspeedDeltaKmh).clamp(60.0, 120.0);

      _isSimulationActive = true;
      _isAutoDriving = true;
      _isSimPaused = false;
      _simulatedOffRouteOffsetMeters = 0.0;
      _simDistanceMeters = startDist;
      _currentSimSpeedKmh = targetSpeed;
      _simulatedSpeedTargetKmh = targetSpeed;
      _simulatedSpeedLimitFallbackKmh = cam.speedLimitKmh;
      _simulatedClock = DateTime.now();

      final LatLng pt = _route.getCoordinateAtDistance(startDist);
      _simulatedCoord = pt;
      _snapper.reset(initialProgress: startDist, initialSegment: _findSegmentIndexForDistance(startDist));
      _speedFilter.reset();

      final pos = _buildSyntheticPosition(pt, targetSpeed, timestamp: _simulatedClock);
      processPosition(pos, evaluationNow: _simulatedClock);
      _emitThrottledSimulatedGps(pos, force: true);
      if (enableTimer) _ensureSimulationTimer();
      return cam;
    }

    // Fallback nếu tuyến hiện tại không nằm gần camera nào: nhảy tới camera gần nhất ngoài tuyến
    final cam = await simulateMoveToNearestCamera(enableTimer: enableTimer);
    if (cam != null) {
      _violationSimCooldowns.remove('SPEED_CAMERA:${cam.code}');
      startSpeedSimulation(
        (cam.speedLimitKmh + overspeedDeltaKmh).clamp(60.0, 120.0),
        fallbackLimitKmh: cam.speedLimitKmh,
        enableTimer: enableTimer,
      );
    }
    return cam;
  }

  /// Kịch bản 1 chạm: Bật đèn đỏ tại Camera ngã tư sắp tới (cách 180m).
  /// Nếu tài xế không nhấn 0 km/h (Đèn đỏ) trước vạch sẽ bị ghi nhận vi phạm vượt đèn đỏ.
  Future<TrafficCamera?> triggerRedLightViolationDemo({
    bool enableTimer = true,
  }) async {
    if (_cameraService.cameras.isEmpty) {
      await _cameraService.loadCameras();
    }
    final along = _cameraService.findCamerasAlongRoute(
      routePoints: _route.points,
      cumDist: _route.cumDist,
      corridorMeters: 25.0,
      cameraTypeFilter: 'RED_LIGHT',
    );

    TrafficCamera? cam;
    double? camRouteProgress;
    if (along.isNotEmpty) {
      final chosen = along.firstWhere(
        (m) => m.routeProgressMeters >= _simDistanceMeters - 30.0,
        orElse: () => along.first,
      );
      cam = chosen.camera;
      camRouteProgress = chosen.routeProgressMeters;
    } else {
      final fallbackCam = await simulateMoveToNearestCamera(enableTimer: false);
      cam = fallbackCam;
    }

    if (cam == null) return null;

    cam.isAnnounced = false;
    _violationSimCooldowns.remove('RED_LIGHT:${cam.code}');
    _isSimulatedRedLightActive = true;
    _armedRedLightCamera = cam;

    if (camRouteProgress != null) {
      final double startDist = (camRouteProgress - 180.0).clamp(0.0, _route.totalMeters);
      _isSimulationActive = true;
      _isAutoDriving = true;
      _isSimPaused = false;
      _simulatedOffRouteOffsetMeters = 0.0;
      _simDistanceMeters = startDist;
      _currentSimSpeedKmh = 45.0;
      _simulatedSpeedTargetKmh = 45.0;
      _simulatedSpeedLimitFallbackKmh ??= cam.speedLimitKmh;
      _simulatedClock = DateTime.now();

      final LatLng pt = _route.getCoordinateAtDistance(startDist);
      _simulatedCoord = pt;
      _snapper.reset(initialProgress: startDist, initialSegment: _findSegmentIndexForDistance(startDist));
      _speedFilter.reset();
      final pos = _buildSyntheticPosition(pt, 45.0, timestamp: _simulatedClock);
      processPosition(pos, evaluationNow: _simulatedClock);
      _emitThrottledSimulatedGps(pos, force: true);
      if (enableTimer) _ensureSimulationTimer();
    } else {
      startSpeedSimulation(45.0, fallbackLimitKmh: cam.speedLimitKmh, enableTimer: enableTimer);
    }
    return cam;
  }

  void toggleSimulatedRedLight(bool enabled) {
    _isSimulatedRedLightActive = enabled;
    if (!enabled) _armedRedLightCamera = null;
    _updateState();
  }

  void toggleSimulatedForbiddenRoad(bool enabled, {bool enableTimer = true}) {
    _isSimulationActive = true;
    _simulatedForbiddenRoadOverride = enabled;
    if (!enabled) {
      _forbiddenSustainedSinceSim = null;
    } else {
      _violationSimCooldowns.remove('FORBIDDEN_ROAD');
      if (!_isAutoDriving) {
        startAutoDriveSimulation(initialSpeedKmh: 45.0, timeScale: _simulationTimeScale, enableTimer: enableTimer);
        return;
      }
    }
    _updateState();
  }

  void toggleSimulatedOffRoute(bool enabled, {double offsetMeters = 65.0, bool enableTimer = true}) {
    _isSimulationActive = true;
    _simulatedOffRouteOffsetMeters = enabled ? offsetMeters : 0.0;
    if (!enabled) {
      _offRouteDetector.reset();
    } else {
      _violationSimCooldowns.remove('OFF_ROUTE');
      if (!_isAutoDriving) {
        startAutoDriveSimulation(initialSpeedKmh: 40.0, timeScale: _simulationTimeScale, enableTimer: enableTimer);
        return;
      }
    }
    simulateStepTick(fixedRealDt: const Duration(milliseconds: 250));
    if (enableTimer) _ensureSimulationTimer();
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
          (camDistOnRoute - 200.0).clamp(0.0, _route.totalMeters);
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
    _simulatedSpeedLimitFallbackKmh ??= bestCam.speedLimitKmh;
    if (routeApproachDist != null) {
      _simDistanceMeters = routeApproachDist;
    }
    _simulatedClock = now ?? _simulatedClock ?? DateTime.now();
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

    simulateStepTick(now: _simulatedClock);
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
    _simDistanceMeters = targetDist;
    _simulatedCoord = targetCoord;
    _simulatedSpeedTargetKmh ??= 35.0;
    _simulatedSpeedLimitFallbackKmh ??= 50;
    _simulatedClock = now ?? _simulatedClock ?? DateTime.now();
    _offRouteDetector.reset();
    _speedFilter.reset();
    _snapper.reset(initialProgress: targetDist, initialSegment: segIdx);

    simulateStepTick(now: _simulatedClock);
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
    _isAutoDriving = false;
    _isSimPaused = false;
    _simDistanceMeters = 0.0;
    _currentSimSpeedKmh = 0.0;
    _simulatedClock = null;
    _lastRealTickAt = null;
    _simulatedCoord = null;
    _simulatedSpeedTargetKmh = null;
    _simulatedSpeedLimitFallbackKmh = null;
    _isSimulatedRedLightActive = false;
    _armedRedLightCamera = null;
    _simulatedForbiddenRoadOverride = false;
    _simulatedOffRouteOffsetMeters = 0.0;
    _forbiddenSustainedSinceSim = null;
    _activeViolation = null;
    _activeViolationRealTime = null;
    _violationSimCooldowns.clear();

    if (wasActive) {
      _speedFilter.reset();
      _speedSmoother.reset();
      _speedAlert.reset();
      _offRouteDetector.reset();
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
