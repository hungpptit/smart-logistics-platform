import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:geolocator/geolocator.dart';
import 'package:image_picker/image_picker.dart';
import 'package:latlong2/latlong.dart';
import '../../core/config/feature_flags.dart';
import '../../core/theme/app_colors.dart';
import '../../core/theme/app_typography.dart';
import '../../core/theme/app_styles.dart';
import '../../core/utils/app_snackbar.dart';
import '../../core/utils/delivery_location_guard.dart';
import '../../core/constants/app_constants.dart';
import '../../services/alert_sound_service.dart';
import '../../services/auth_service.dart';
import '../../services/camera_service.dart';
import '../../services/driver_chat_service.dart';
import '../../services/driver_service.dart';
import '../../services/socket_service.dart';
import 'driver_cod_wallet_screen.dart';
import 'utils/driver_payment_helper.dart';
import 'widgets/cod_collection_dialog.dart';
import 'widgets/pickup_cash_collection_dialog.dart';
import 'widgets/report_failure_dialog.dart';
import 'widgets/dashboard/ai_assistant_fab.dart';
import 'widgets/dashboard/dashboard_app_bar.dart';
import 'widgets/dashboard/delivery_scan_banner.dart';
import 'widgets/dashboard/driver_drawer.dart';
import 'widgets/dashboard/empty_routes_placeholder.dart';
import 'widgets/dashboard/finish_route_success_dialog.dart';
import 'widgets/dashboard/location_mismatch_proof_dialog.dart';
import 'widgets/dashboard/location_permission_dialog.dart';
import 'widgets/dashboard/location_service_dialog.dart';
import 'widgets/dashboard/pickup_assignment_banner.dart';
import 'widgets/dashboard/route_scan_reminder_dialog.dart';
import 'widgets/dashboard/tote_scan_button.dart';
import 'widgets/duty_status_card.dart';
import 'widgets/stats_bento_card.dart';
import 'widgets/map_preview_card.dart';
import 'widgets/finish_route_card.dart';
import 'widgets/stop_card.dart';
import 'widgets/navigation_screen.dart';
import 'widgets/report_incident_dialog.dart';
import '../../navigation/navigation_engine.dart';
import '../../navigation/route_model.dart';
import '../../navigation/polyline_codec.dart';
import '../../services/speed_limit_service.dart';
import 'widgets/stop_details_dialog.dart';
import 'widgets/qr_scanner_dialog.dart';
import 'widgets/shipment_qr_modal.dart';
import 'widgets/tote_detail_dialog.dart';
import 'widgets/pickup_assignment_dialog.dart';
import 'widgets/reject_route_dialog.dart';
import 'widgets/route_handover_qr_dialog.dart';
import 'driver_chat_screen.dart';
import 'mappers/driver_route_mapper.dart';

/// Driver Dashboard - Main screen for drivers.
/// All UI widgets extracted to screens/driver/widgets/ directory.
/// This file only contains: State, data-fetching logic, business callbacks.
class DriverDashboard extends StatefulWidget {
  const DriverDashboard({super.key});

  @override
  State<DriverDashboard> createState() => _DriverDashboardState();
}

class _DriverDashboardState extends State<DriverDashboard> with WidgetsBindingObserver {
  // ------ State ------
  bool _isDutyActive = true;
  bool _isDutyLoading = false;
  bool _isRouteFinished = false;
  bool _isRouteStarted = false;
  bool _isNavigating = false;
  Timer? _routeRefreshTimer;
  bool _isFetchingRoutes = false;
  int _unreadChatCount = 0;

  bool _isLinehaulRoute = false;
  bool _isDirectExpressRoute = false;
  bool _isLinehaulDriverProfile = false;
  int _loadedTotesCount = 0;
  int _totalPackageCount = 0;
  List<String> _loadedTotes = [];

  final List<Map<String, dynamic>> _driverStops = [];
  final Map<String, Map<String, dynamic>> _localStopProgressCache = {};
  String _driverName = 'Tài xế';
  String _driverEmail = 'driver@velocity.vn';
  String? _activeRouteId;
  String? _activeRouteCode;
  DriverFacilityInfo? _managingFacility;
  double? _plannedDistanceKm;
  int? _plannedDurationMin;
  String? _lastShownPickupDialogRouteId;
  String? _awaitingHandoverRouteId;
  List<LatLng> _roadPolylinePoints = [];

  // GPS
  StreamSubscription<Position>? _positionSubscription;
  StreamSubscription<ServiceStatus>? _serviceStatusSubscription;
  LatLng _currentLocation = AppConstants.defaultHcmLocation;
  bool _hasRealGpsFix = false;
  DateTime? _lastGpsFixAt;
  bool _isInitLocationRunning = false;
  bool _isLocationPromptOpen = false;
  final MapController _mapController = MapController();
  final MapController _navMapController = MapController();
  NavigationEngine? _navigationEngine;

  void _handleRoutesUpdatedSocket() {
    if (mounted) _initSocketAndFetchRoutes();
  }

  void _handleCamerasUpdatedSocket() {
    if (mounted) {
      CameraService().loadCameras(forceRefresh: true);
    }
  }

  void _handleChatUnreadSocket(int count) {
    if (!mounted) return;
    setState(() {
      _unreadChatCount = count < 0 ? 0 : count;
    });
  }

  void _handleChatNewMessageSocket(Map<String, dynamic> payload) {
    if (!mounted) return;
    final bool isUser = payload['isUser'] == true ||
        payload['role']?.toString().toUpperCase() == 'USER';
    if (isUser) return;
    AlertSoundService().playAlert(NavAlertSoundType.newMessageAlert, loop: false);
  }

  Future<void> _refreshUnreadChatCount() async {
    final count = await DriverChatService.getUnreadCount();
    if (!mounted) return;
    setState(() {
      _unreadChatCount = count;
    });
  }

  Future<void> _openDriverChat() async {
    await Navigator.push(
      context,
      MaterialPageRoute(builder: (_) => const DriverChatScreen()),
    );
    await _refreshUnreadChatCount();
  }

  // ------ Helpers ------
  String _formatCurrency(num amount) {
    final int value = amount.round();
    final String str = value.toString();
    final RegExp reg = RegExp(r'(\d{1,3})(?=(\d{3})+(?!\d))');
    final String result = str.replaceAllMapped(reg, (Match m) => '${m[1]}.');
    return '$result d';
  }

  // ------ Lifecycle ------
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _loadDriverProfile();
    _initSocketAndFetchRoutes();
    _refreshUnreadChatCount();
    _initLocationService();
    SocketService().onRoutesUpdated(_handleRoutesUpdatedSocket);
    SocketService().onCamerasUpdated(_handleCamerasUpdatedSocket);
    SocketService().onChatUnreadUpdated(_handleChatUnreadSocket);
    SocketService().onChatNewMessage(_handleChatNewMessageSocket);
    _routeRefreshTimer = Timer.periodic(const Duration(seconds: 15), (_) {
      if (mounted && !_isDutyLoading) _initSocketAndFetchRoutes();
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && mounted) {
      _refreshUnreadChatCount();
      if (!_isLocationPromptOpen && !_isInitLocationRunning) {
        _initLocationService();
      }
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _routeRefreshTimer?.cancel();
    _positionSubscription?.cancel();
    _serviceStatusSubscription?.cancel();
    _navigationEngine?.dispose();
    SocketService().removeRoutesUpdatedListener(_handleRoutesUpdatedSocket);
    SocketService().removeCamerasUpdatedListener(_handleCamerasUpdatedSocket);
    SocketService().removeChatUnreadUpdatedListener(_handleChatUnreadSocket);
    SocketService().removeChatNewMessageListener(_handleChatNewMessageSocket);
    SocketService().disconnect();
    super.dispose();
  }

  // ------ Data Fetching ------
  Future<void> _initSocketAndFetchRoutes({bool force = false}) async {
    if (_isFetchingRoutes && !force) return;
    _isFetchingRoutes = true;
    try {
      final token = await AuthService.getToken();
      if (token != null && token.isNotEmpty) {
        SocketService().connect(token: token);
      }
      final routes = await DriverService.fetchMyRoutes();
      if (routes.isNotEmpty && mounted) {
        final activeRoutes = routes.where((r) {
          final st = (r['status']?.toString() ?? '').toUpperCase();
          return st == 'IN_PROGRESS' || st == 'ASSIGNED' || st == 'PLANNED' || st == 'PENDING';
        }).toList();

        final bool awaitingPickupRouteCompleted = _awaitingHandoverRouteId != null &&
            !activeRoutes.any(
              (r) => r['id']?.toString() == _awaitingHandoverRouteId,
            );

        if (activeRoutes.isEmpty) {
          // Tài xế đã chốt xong toàn bộ chuyến đi và không còn chuyến nào đang chạy!
          final bool showAutoCompletedDialog = awaitingPickupRouteCompleted;
          setState(() {
            _activeRouteId = null;
            _activeRouteCode = null;
            _managingFacility = null;
            _plannedDistanceKm = null;
            _plannedDurationMin = null;
            _awaitingHandoverRouteId = null;
            _driverStops.clear();
            _localStopProgressCache.clear();
            _roadPolylinePoints.clear();
            _isRouteFinished = false;
            _isRouteStarted = false;
            _isDirectExpressRoute = false;
            _loadedTotesCount = 0;
            _totalPackageCount = 0;
            _loadedTotes.clear();
          });
          if (showAutoCompletedDialog && mounted) {
            WidgetsBinding.instance.addPostFrameCallback((_) {
              if (mounted) {
                FinishRouteSuccessDialog.show(
                  context,
                  success: true,
                  onConfirm: () {},
                );
              }
            });
          }
          return;
        }

        if (awaitingPickupRouteCompleted && mounted) {
          _awaitingHandoverRouteId = null;
          WidgetsBinding.instance.addPostFrameCallback((_) {
            if (mounted) {
              FinishRouteSuccessDialog.show(
                context,
                success: true,
                onConfirm: () {},
              );
            }
          });
        }

        final prevRouteId = _activeRouteId;
        final firstRoute = activeRoutes.firstWhere(
          (r) => (r['status']?.toString() ?? '').toUpperCase() == 'IN_PROGRESS',
          orElse: () => activeRoutes.first,
        );
        final firstStatus = (firstRoute['status']?.toString() ?? '').toUpperCase();
        _isRouteFinished = false;
        _isRouteStarted = (firstStatus == 'IN_PROGRESS');
        _activeRouteId = firstRoute['id']?.toString();
        _activeRouteCode = firstRoute['routeCode']?.toString() ?? _activeRouteId;
        if (prevRouteId != _activeRouteId) {
          _roadPolylinePoints.clear();
        }
        final parsedDistKm = num.tryParse(firstRoute['plannedDistanceKm']?.toString() ?? '')?.toDouble();
        final parsedDurMin = num.tryParse(firstRoute['plannedDurationMin']?.toString() ?? '')?.round();
        if (_activeRouteId != null) {
          SocketService().joinRoute(_activeRouteId!);
          List stopsRaw = (firstRoute['stops'] ?? firstRoute['routeStops'] ?? []);
          if (stopsRaw.isEmpty) {
            final routeDetail = await DriverService.fetchRouteDetail(_activeRouteId!);
            if (routeDetail != null) {
              stopsRaw = (routeDetail['stops'] ?? routeDetail['routeStops'] ?? []);
            }
          }
          if (stopsRaw.isNotEmpty) {
            final result = mapRouteToStops(
              firstRoute: firstRoute,
              stopsRaw: stopsRaw,
              isLinehaulDriverProfile: _isLinehaulDriverProfile,
              isRouteStarted: _isRouteStarted,
              prevLoadedTotesCount: _loadedTotesCount,
            );
            final mappedStops = result.mappedStops;
            final isLinehaul = result.isLinehaul;
            final isDirectExpress = result.isDirectExpress;
            final loadedTotesCount = result.loadedTotesCount;
            final loadedToteCodes = result.loadedToteCodes;
            final totalPkgCount = result.totalPkgCount;
            if (mappedStops.isNotEmpty && mounted) {
              final bool hasPickupStop = mappedStops.any(
                (s) => s['stopType'] == 'PICKUP' || s['isPickup'] == true,
              );
              final bool isLastMilePickupStarted =
                  !isLinehaul &&
                  !isDirectExpress &&
                  hasPickupStop &&
                  _isRouteStarted;

              final bool isLastMileDeliveryStarted =
                  !isLinehaul &&
                  (!hasPickupStop || isDirectExpress) &&
                  _isRouteStarted;

              if (isLastMilePickupStarted && _activeRouteId != null) {
                final bool allStopsCheckedIn = mappedStops.every(
                  (s) =>
                      s['isCheckedIn'] == true ||
                      s['status'] == 'ĐÃ LẤY HÀNG' ||
                      s['status'] == 'LẤY THẤT BẠI' ||
                      s['status'] == 'ĐÃ HỦY',
                );
                final progress = computePickupHandoverProgress(mappedStops);
                if (allStopsCheckedIn && !progress.allHandedOver) {
                  _awaitingHandoverRouteId = _activeRouteId;
                } else if (progress.allHandedOver &&
                    _awaitingHandoverRouteId == _activeRouteId) {
                  _awaitingHandoverRouteId = null;
                }
              } else if (isLastMileDeliveryStarted && _activeRouteId != null) {
                final bool allDeliveryStopsDone = mappedStops.every(isStopCompletedOrStopped);
                final delivProgress =
                    computeDeliveryReturnProgress(mappedStops);
                if (allDeliveryStopsDone && !delivProgress.allReturned) {
                  _awaitingHandoverRouteId = _activeRouteId;
                } else if (delivProgress.allReturned &&
                    _awaitingHandoverRouteId == _activeRouteId) {
                  _awaitingHandoverRouteId = null;
                }
              }

              mergePreservedStopProgress(
                previousStops: _driverStops,
                freshStops: mappedStops,
                progressCache: _localStopProgressCache,
              );

              setState(() {
                _driverStops.clear();
            _localStopProgressCache.clear();
                _driverStops.addAll(mappedStops);
                _managingFacility = result.managingFacility;
                _plannedDistanceKm = parsedDistKm;
                _plannedDurationMin = parsedDurMin;
                _isLinehaulRoute = isLinehaul;
                _isDirectExpressRoute = isDirectExpress;
                _loadedTotesCount = loadedTotesCount;
                _totalPackageCount = totalPkgCount;
                _loadedTotes = loadedToteCodes;
              });
              Future.microtask(() => _updateGoongPolyline(force: true));

              // Tự động bật Popup + phát chuông thông báo khi có lộ trình Last-Mile mới (cả LẤY HÀNG và GIAO HÀNG)
              if (!isLinehaul &&
                  !_isRouteStarted &&
                  _activeRouteId != null &&
                  _lastShownPickupDialogRouteId != _activeRouteId) {
                _lastShownPickupDialogRouteId = _activeRouteId;
                WidgetsBinding.instance.addPostFrameCallback((_) {
                  if (mounted && !_isRouteStarted && _activeRouteId != null && !_isLinehaulRoute) {
                    _showPickupAssignmentDialog();
                  }
                });
              }
            }
          }
        }
      } else if (mounted) {
        setState(() {
          _activeRouteId = null;
          _activeRouteCode = null;
          _managingFacility = null;
          _plannedDistanceKm = null;
          _plannedDurationMin = null;
          _driverStops.clear();
          _roadPolylinePoints.clear();
          _isLinehaulRoute = false;
          _isDirectExpressRoute = false;
          _lastShownPickupDialogRouteId = null;
        });
      }
    } finally {
      _isFetchingRoutes = false;
    }
  }

  Future<void> _loadDriverProfile() async {
    final name = await AuthService.getStoredUsername();
    final email = await AuthService.getStoredEmail();
    final isLinehaul = await AuthService.isLinehaulDriver();
    if (mounted) {
      setState(() {
        if (name != null) _driverName = name;
        if (email != null) _driverEmail = email;
        _isLinehaulDriverProfile = isLinehaul;
      });
    }
    // Đồng bộ nền loại tài xế từ GET /api/v1/auth/me (fail-safe: giữ cache nếu lỗi mạng)
    unawaited(
      AuthService.refreshProfileFromServer().then((freshIsLinehaul) {
        if (freshIsLinehaul != null &&
            mounted &&
            freshIsLinehaul != _isLinehaulDriverProfile) {
          setState(() {
            _isLinehaulDriverProfile = freshIsLinehaul;
          });
        }
      }),
    );
  }

  // ------ Location Service ------
  Future<void> _showMandatoryLocationServiceDialog() async {
    if (!mounted || _isLocationPromptOpen) return;
    _isLocationPromptOpen = true;
    try {
      await LocationServiceDialog.show(context, onRetryInit: _initLocationService);
    } finally {
      _isLocationPromptOpen = false;
    }
  }

  Future<void> _showMandatoryLocationPermissionDialog({required bool permanent}) async {
    if (!mounted || _isLocationPromptOpen) return;
    _isLocationPromptOpen = true;
    try {
      await LocationPermissionDialog.show(
        context,
        permanent: permanent,
        onRetryInit: _initLocationService,
      );
    } finally {
      _isLocationPromptOpen = false;
    }
  }

  void _applyGpsPosition(Position position, {bool moveMap = false}) {
    if (!mounted) return;
    if (!position.latitude.isFinite || !position.longitude.isFinite) return;
    final LatLng next = LatLng(position.latitude, position.longitude);
    setState(() {
      _currentLocation = next;
      _hasRealGpsFix = true;
      _lastGpsFixAt = DateTime.now();
    });
    if (moveMap) {
      try {
        _mapController.move(next, 14.5);
      } catch (_) {}
      if (_isNavigating) {
        try {
          _navMapController.move(next, 15.0);
        } catch (_) {}
      }
      _updateGoongPolyline(force: true);
    }
  }

  void _ensureServiceStatusListener() {
    if (_serviceStatusSubscription != null) return;
    _serviceStatusSubscription = Geolocator.getServiceStatusStream().listen((ServiceStatus status) {
      if (!mounted) return;
      if (status == ServiceStatus.disabled) {
        setState(() => _hasRealGpsFix = false);
        _showMandatoryLocationServiceDialog();
      } else if (status == ServiceStatus.enabled) {
        _initLocationService();
      }
    });
  }

  Future<bool> _initLocationService() async {
    if (_isInitLocationRunning) return _hasRealGpsFix;
    _isInitLocationRunning = true;
    try {
      _ensureServiceStatusListener();

      bool serviceEnabled = await Geolocator.isLocationServiceEnabled();
      if (!serviceEnabled) {
        _hasRealGpsFix = false;
        await _showMandatoryLocationServiceDialog();
        return false;
      }

      LocationPermission permission = await Geolocator.checkPermission();
      if (permission == LocationPermission.denied) {
        permission = await Geolocator.requestPermission();
        if (permission == LocationPermission.denied) {
          _hasRealGpsFix = false;
          await _showMandatoryLocationPermissionDialog(permanent: false);
          return false;
        }
      }
      if (permission == LocationPermission.deniedForever) {
        _hasRealGpsFix = false;
        await _showMandatoryLocationPermissionDialog(permanent: true);
        return false;
      }

      // 1. Lấy nhanh vị trí gần nhất của thiết bị để thay thế ngay tọa độ fallback TP.HCM
      if (!_hasRealGpsFix) {
        try {
          final lastKnown = await Geolocator.getLastKnownPosition();
          if (lastKnown != null) {
            _applyGpsPosition(lastKnown, moveMap: true);
          }
        } catch (e) {
          debugPrint('Loi doc lastKnownPosition: $e');
        }
      }

      // 2. Lấy tọa độ GPS mới nhất (có timeout tránh treo mãi khi ở trong nhà)
      try {
        final position = await Geolocator.getCurrentPosition(
          locationSettings: const LocationSettings(accuracy: LocationAccuracy.high),
        ).timeout(const Duration(seconds: 6));
        _applyGpsPosition(position, moveMap: true);
      } catch (e) {
        debugPrint('Loi lay vi tri ban dau: $e');
      }

      await _positionSubscription?.cancel();
      _positionSubscription = Geolocator.getPositionStream(
        locationSettings: const LocationSettings(
          accuracy: LocationAccuracy.bestForNavigation,
          distanceFilter: 0,
        ),
      ).listen((Position position) {
        if (!mounted) return;
        final bool isNavSimulating =
            _isNavigating && (_navigationEngine?.isSimulationActive ?? false);
        if (!isNavSimulating) {
          setState(() {
            _currentLocation = LatLng(position.latitude, position.longitude);
            _hasRealGpsFix = true;
            _lastGpsFixAt = DateTime.now();
          });
          if (_activeRouteId != null && _activeRouteId!.isNotEmpty) {
            SocketService().emitLocation(
              routeId: _activeRouteId!,
              latitude: position.latitude,
              longitude: position.longitude,
              speedMps: position.speed,
              headingDegrees: position.heading,
              accuracyMeters: position.accuracy,
            );
          } else if (_isDutyActive) {
            SocketService().emitIdleLocation(
              latitude: position.latitude,
              longitude: position.longitude,
            );
          }
        }
        if (_isNavigating && _navigationEngine != null) {
          _navigationEngine!.processLiveGpsPosition(position);
        } else {
          try {
            _mapController.move(_currentLocation, 14.0);
          } catch (_) {}
        }
      });

      return _hasRealGpsFix;
    } finally {
      _isInitLocationRunning = false;
    }
  }

  /// Đảm bảo đã có GPS thật trước khi kiểm tra ngưỡng 100 m (tránh dùng nhầm tọa độ mặc định TP.HCM gây lệch 17.4 km).
  Future<bool> _ensureFreshGpsBeforeStopCheck() async {
    final bool serviceEnabled = await Geolocator.isLocationServiceEnabled();
    if (!serviceEnabled) {
      _hasRealGpsFix = false;
      await _showMandatoryLocationServiceDialog();
      return false;
    }
    final LocationPermission permission = await Geolocator.checkPermission();
    if (permission == LocationPermission.denied) {
      _hasRealGpsFix = false;
      await _showMandatoryLocationPermissionDialog(permanent: false);
      return false;
    }
    if (permission == LocationPermission.deniedForever) {
      _hasRealGpsFix = false;
      await _showMandatoryLocationPermissionDialog(permanent: true);
      return false;
    }

    final bool isStale = _lastGpsFixAt == null ||
        DateTime.now().difference(_lastGpsFixAt!) > const Duration(seconds: 10);

    if (!_hasRealGpsFix || isStale) {
      try {
        final freshPos = await Geolocator.getCurrentPosition(
          locationSettings: const LocationSettings(accuracy: LocationAccuracy.high),
        ).timeout(const Duration(seconds: 4));
        _applyGpsPosition(freshPos);
      } catch (_) {
        if (!_hasRealGpsFix) {
          try {
            final lastKnown = await Geolocator.getLastKnownPosition();
            if (lastKnown != null) {
              _applyGpsPosition(lastKnown);
            }
          } catch (_) {}
        }
      }
    }

    if (!_hasRealGpsFix) {
      if (mounted) {
        AppSnackBar.show(
          context,
          content: const Text(
            'Chưa lấy được tọa độ GPS thực tế của thiết bị. Vui lòng chờ vài giây ở nơi thoáng sóng rồi thử lại.',
          ),
          backgroundColor: AppColors.logisticsRed,
        );
      }
      unawaited(_initLocationService());
      return false;
    }
    return true;
  }

  Future<void> _updateGoongPolyline({bool force = false}) async {
    if (_driverStops.isEmpty) return;
    if (!force && _roadPolylinePoints.isNotEmpty) {
      final double startDistance = Geolocator.distanceBetween(
        _currentLocation.latitude, _currentLocation.longitude,
        _roadPolylinePoints.first.latitude, _roadPolylinePoints.first.longitude,
      );
      if (startDistance < 300) return;
    }
    final bool isDirectExpress = _isDirectExpressRoute;
    final bool isPickupRoute = !_isLinehaulRoute &&
        !isDirectExpress &&
        _driverStops.any((s) => s['stopType'] == 'PICKUP' || s['isPickup'] == true);
    final LatLng? hubLoc = _managingFacility?.location;

    final List<LatLng> stopLatLngs = _driverStops.map((s) {
      final double lat = double.tryParse(s['latitude']?.toString() ?? '') ?? _currentLocation.latitude;
      final double lng = double.tryParse(s['longitude']?.toString() ?? '') ?? _currentLocation.longitude;
      return LatLng(lat, lng);
    }).toList();

    if (stopLatLngs.isEmpty) return;

    // Tuyến LẤY HÀNG: Tài xế -> Điểm 1 -> 2 -> 3 -> Kho đích
    // Tuyến HỎA TỐC TRỰC TIẾP: Tài xế -> Điểm lấy (#1) -> Điểm giao (#2) (không vòng về kho trừ khi hoàn hàng)
    // Tuyến GIAO HÀNG: Kho xuất phát -> Điểm 1 -> 2 -> 3
    final LatLng startPoint =
        (!isPickupRoute && !isDirectExpress && hubLoc != null) ? hubLoc : _currentLocation;
    final bool expressNeedsReturn = isDirectExpress &&
        computeDeliveryReturnProgress(_driverStops).requiredCount > 0;
    final List<LatLng> waypoints = [
      ...stopLatLngs,
      if ((isPickupRoute || expressNeedsReturn) && hubLoc != null) hubLoc,
    ];

    try {
      final fullRoute = await DriverService.fetchFullSequentialRoute(
        driverLocation: startPoint,
        stopLatLngs: waypoints,
      ).timeout(const Duration(seconds: 9));
      if (mounted && fullRoute.length >= 2) {
        setState(() => _roadPolylinePoints = fullRoute);
      }
    } catch (_) {}
  }

  // ------ Duty Status ------
  Future<void> _toggleDutyStatus(bool newValue) async {
    if (_isDutyLoading) return;
    setState(() => _isDutyLoading = true);
    final targetStatus = newValue ? 'ACTIVE' : 'OFFLINE';
    final success = await DriverService.updateDutyStatus(targetStatus);
    if (mounted) {
      setState(() {
        _isDutyLoading = false;
        if (success) _isDutyActive = newValue;
      });
      ScaffoldMessenger.of(context).clearSnackBars();
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            success
                ? (newValue ? 'Đã bật ca làm việc' : 'Đã kết thúc ca làm việc')
                : 'Không thể thay đổi trạng thái ca làm việc',
            style: AppTypography.labelLg.copyWith(color: AppColors.pureWhite),
          ),
          backgroundColor: success ? (newValue ? Colors.green.shade800 : AppColors.deepOnyx) : AppColors.error,
          behavior: SnackBarBehavior.floating,
          shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedLg),
          margin: const EdgeInsets.all(16.0),
          duration: const Duration(seconds: 2),
        ),
      );
    }
  }

  Future<void> _startNavigation() async {
    final bool allCompleted =
        _driverStops.isNotEmpty && _driverStops.every(isStopCompletedOrStopped);

    final bool effectiveRouteStarted = _isRouteStarted ||
        allCompleted ||
        _isLinehaulRoute ||
        _driverStops.any((s) => s['isCheckedIn'] == true);

    if (!effectiveRouteStarted) {
      final bool isPickup = _driverStops.any((s) => s['stopType'] == 'PICKUP' || s['isPickup'] == true);
      if (isPickup) {
        _showPickupAssignmentDialog();
        return;
      }

      RouteScanReminderDialog.show(
        context,
        onScanNow: () => _showQRScanner(null, 'ROUTE'),
      );
      return;
    }

    // Determine target destination stop (fall back to managing facility when returning to hub)
    final incomplete = _driverStops.where((s) => s['isCheckedIn'] != true);
    final activeStop = incomplete.isNotEmpty ? incomplete.first : null;

    LatLng dest = _currentLocation;
    if (activeStop != null) {
      final double targetLat = double.tryParse(activeStop['latitude']?.toString() ?? '') ?? _currentLocation.latitude;
      final double targetLng = double.tryParse(activeStop['longitude']?.toString() ?? '') ?? _currentLocation.longitude;
      dest = LatLng(targetLat, targetLng);
    } else if (_managingFacility?.location != null) {
      dest = _managingFacility!.location!;
    } else if (_driverStops.isNotEmpty) {
      final firstStop = _driverStops.first;
      final double targetLat = double.tryParse(firstStop['latitude']?.toString() ?? '') ?? _currentLocation.latitude;
      final double targetLng = double.tryParse(firstStop['longitude']?.toString() ?? '') ?? _currentLocation.longitude;
      dest = LatLng(targetLat, targetLng);
    }

    // Fetch full Goong RouteModel
    RouteModel? routeModel;
    try {
      routeModel = await DriverService.fetchGoongRouteModel(
        origin: _currentLocation,
        destination: dest,
      );
    } catch (_) {}

    // Fallback if both Goong and OSRM failed or offline: build basic straight leg for active stop
    if (routeModel == null || routeModel.isEmpty) {
      final pts = [_currentLocation, dest];
      final cum = PolylineCodec.computeCumulativeDistances(pts);
      routeModel = RouteModel(
        points: pts,
        cumDist: cum,
        steps: [
          NavStep(
            index: 0,
            instruction: activeStop?['address']?.toString() ?? 'Tiếp tục di chuyển đến điểm dừng',
            maneuver: 'straight',
            startDist: 0.0,
            endDist: cum.isNotEmpty ? cum.last : 100.0,
            startLocation: _currentLocation,
            endLocation: dest,
          ),
        ],
      );
    } else {
      // Đồng bộ đoạn đầu của đường tổng quan (màu tím) trùng khít với đường dẫn active (màu đỏ)
      // rồi nối phần đường thật của các điểm dừng kế tiếp + Kho đích để không bị tách đôi hay nối chim bay.
      final bool isNavPickup = !_isLinehaulRoute &&
          !_isLinehaulRoute &&
          !_isDirectExpressRoute &&
          _driverStops.any((s) => s['stopType'] == 'PICKUP' || s['isPickup'] == true);
      final LatLng? hubLoc = _managingFacility?.location;
      final remainingStops = incomplete.skip(1).map((s) {
        final double sLat = double.tryParse(s['latitude']?.toString() ?? '') ?? dest.latitude;
        final double sLng = double.tryParse(s['longitude']?.toString() ?? '') ?? dest.longitude;
        return LatLng(sLat, sLng);
      }).toList();
      final List<LatLng> tailTargets = [
        ...remainingStops,
        if (isNavPickup && hubLoc != null && activeStop != null) hubLoc,
      ];
      final List<LatLng> activeLegPoints = List<LatLng>.from(routeModel.points);
      if (tailTargets.isEmpty) {
        if (mounted) {
          setState(() => _roadPolylinePoints = activeLegPoints);
        }
      } else {
        DriverService.fetchFullSequentialRoute(
          driverLocation: dest,
          stopLatLngs: tailTargets,
        ).timeout(const Duration(seconds: 9)).then((tailPoints) {
          if (!mounted || tailPoints.length < 2) return;
          final bool shareJunction =
              (activeLegPoints.last.latitude - tailPoints.first.latitude).abs() < 1e-6 &&
              (activeLegPoints.last.longitude - tailPoints.first.longitude).abs() < 1e-6;
          final merged = <LatLng>[
            ...activeLegPoints,
            ...(shareJunction ? tailPoints.skip(1) : tailPoints),
          ];
          setState(() => _roadPolylinePoints = merged);
        }).catchError((_) {});
      }
    }

    _navigationEngine?.dispose();
    _navigationEngine = NavigationEngine(
      initialRoute: routeModel,
      destination: dest,
      vehicleType: _isLinehaulRoute ? 'TRUCK' : 'MOTORCYCLE',
      onRerouteRequested: (orig, target) async {
        return await DriverService.fetchGoongRouteModel(origin: orig, destination: target);
      },
    );

    _navigationEngine!.onSimulatedPositionEmit = (Position simPos) {
      if (!mounted) return;
      final simCoord = LatLng(simPos.latitude, simPos.longitude);
      setState(() {
        _currentLocation = simCoord;
      });
      if (_activeRouteId != null && _activeRouteId!.isNotEmpty) {
        SocketService().emitLocation(
          routeId: _activeRouteId!,
          latitude: simPos.latitude,
          longitude: simPos.longitude,
          speedMps: simPos.speed,
          headingDegrees: simPos.heading,
          accuracyMeters: simPos.accuracy,
          isSimulated: true,
        );
      }
    };

    _navigationEngine!.onViolationDetected = (DriverViolationEvent violation) {
      final routeId = _activeRouteId;
      if (routeId == null || routeId.isEmpty) return;
      DriverService.reportTrafficViolation(
        routeId: routeId,
        violationType: violation.violationType,
        severity: violation.severity,
        recordedSpeedKmh: violation.recordedSpeedKmh,
        speedLimitKmh: violation.speedLimitKmh,
        latitude: violation.location.latitude,
        longitude: violation.location.longitude,
        cameraCode: violation.cameraCode,
        addressText: violation.cameraName,
        description: violation.description,
        isSimulated: violation.isSimulated,
        occurredAt: DateTime.now(),
      );
    };

    // Kích hoạt động cơ điều hướng, tải camera và phát âm thanh mở đầu
    _navigationEngine!.start();

    if (mounted) {
      setState(() {
        _isNavigating = true;
      });
    }
  }

  void _stopNavigation() {
    _navigationEngine?.dispose();
    _navigationEngine = null;
    setState(() {
      _isNavigating = false;
    });
  }

  // ------ Stop Actions ------
  void _showStopDetailsDialog(Map<String, dynamic> stop) {
    if (_isLinehaulRoute) {
      // Đối với tuyến trung chuyển: Bấm vào stop là mở trực tiếp Mã QR Chuyến xe cho kho quét
      _showShipmentQRModal();
      return;
    }

    if (isIncidentSkippedStop(
      stop['stopStatus']?.toString(),
      stop['orderStatus']?.toString(),
    )) {
      return;
    }

    hydrateStopFromLocalCache(cache: _localStopProgressCache, stop: stop);

    StopDetailsDialog.show(
      context,
      stop: stop,
      formatCurrency: _formatCurrency,
      onCapturePhoto: _simulateCameraCapture,
      onCompleteStop: _completeStop,
      onShowQRScanner: () => _showQRScanner(stop),
      onShowShipmentQR: _showShipmentQRModal,
      onFailureConfirmed: () {
        final bool isPickupStop =
            stop['stopType'] == 'PICKUP' || stop['isPickup'] == true;
        _discardPendingStopDraft(stop);
        setState(() {
          stop['isCheckedIn'] = true;
          stop['stopStatus'] = 'FAILED';
          if (isPickupStop) {
            stop['status'] = 'LẤY THẤT BẠI';
            stop['orderStatus'] = 'PICK_FAILED';
            if (_isDirectExpressRoute) {
              final int curIdx = stop['index'] as int;
              final String? oid = stop['orderId']?.toString();
              for (final s in _driverStops) {
                if ((s['index'] as int?) != curIdx &&
                    s['stopType'] == 'DELIVERY' &&
                    oid != null &&
                    s['orderId']?.toString() == oid &&
                    s['isCheckedIn'] != true) {
                  s['isCheckedIn'] = true;
                  s['stopStatus'] = 'SKIPPED';
                  s['orderStatus'] = 'PICK_FAILED';
                  s['status'] = 'ĐÃ BỎ QUA (LẤY THẤT BẠI)';
                  s['isActive'] = false;
                }
              }
              if (_activeRouteId != null) {
                final progress = computeDeliveryReturnProgress(_driverStops);
                _awaitingHandoverRouteId =
                    progress.allReturned ? null : _activeRouteId;
              }
            } else if (!_isLinehaulRoute &&
                _activeRouteId != null) {
              final progress = computePickupHandoverProgress(_driverStops);
              _awaitingHandoverRouteId =
                  progress.allHandedOver ? null : _activeRouteId;
            }
          } else {
            stop['status'] = 'GIAO THẤT BẠI';
            stop['orderStatus'] = 'DELIVERY_FAILED';
            if (_isDirectExpressRoute) {
              if (_activeRouteId != null) {
                final progress = computeDeliveryReturnProgress(_driverStops);
                _awaitingHandoverRouteId =
                    progress.allReturned ? null : _activeRouteId;
              }
              unawaited(_initSocketAndFetchRoutes(force: true));
            } else if (!_isLinehaulRoute &&
                _activeRouteId != null) {
              _awaitingHandoverRouteId = _activeRouteId;
            }
          }
          stop['isActive'] = false;
          syncActiveStopInList(_driverStops, isRouteStarted: true);
        });
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Text('Đã báo THẤT BẠI đơn hàng ${stop['orderCode']}!'),
              backgroundColor: AppColors.logisticsRed,
              behavior: SnackBarBehavior.floating,
            ),
          );
        }
      },
    );
  }

  void _showQRScanner([Map<String, dynamic>? stop, String scanMode = 'ROUTE']) {
    final bool canScanTote = _isLinehaulDriverProfile || _isLinehaulRoute;
    if (scanMode == 'TOTE' && !canScanTote) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Chỉ Tài xế trung chuyển (Linehaul) mới có quyền quét nhận Thùng hàng!'),
          backgroundColor: AppColors.error,
          behavior: SnackBarBehavior.floating,
        ),
      );
      return;
    }
    final bool isLinehaul = scanMode == 'TOTE' ? true : _isLinehaulRoute;

    final allowedOrderCodes = _driverStops
        .expand((s) => [
              (s['orderCode'] ?? '').toString().toUpperCase().trim(),
              (s['packageCode'] ?? '').toString().toUpperCase().trim(),
            ])
        .where((c) => c.isNotEmpty)
        .toSet();

    QrScannerDialog.show(
      context,
      stop: isLinehaul ? null : stop,
      activeRouteCode: _activeRouteCode,
      activeRouteId: _activeRouteId,
      scanMode: scanMode,
      isLinehaulRoute: isLinehaul,
      allowedOrderCodes: allowedOrderCodes,
      onRouteCodeUpdated: (newCode) {
        if (newCode != null && newCode.isNotEmpty) {
          setState(() {
            _activeRouteCode = newCode;
            _activeRouteId = newCode;
            _isRouteStarted = true;
          });
        }
      },
      onRefreshRoutes: () => _initSocketAndFetchRoutes(force: true),
      onStopCheckedIn: (scannedStop) {
        if (mounted) {
          setState(() {
            saveLocalStopProgress(
              cache: _localStopProgressCache,
              stop: scannedStop,
              activeStops: _driverStops,
              isQrVerified: true,
            );
          });
        } else {
          saveLocalStopProgress(
            cache: _localStopProgressCache,
            stop: scannedStop,
            activeStops: _driverStops,
            isQrVerified: true,
          );
        }
        _completeStop(scannedStop);
      },
    );
  }

  void _showShipmentQRModal() {
    ShipmentQrModal.show(context, activeRouteCode: _activeRouteCode, activeRouteId: _activeRouteId);
  }

  void _showToteDetailDialog() {
    if (!_isLinehaulDriverProfile && !_isLinehaulRoute) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Chức năng này chỉ dành cho Tài xế trung chuyển thùng hàng!'),
          backgroundColor: AppColors.error,
          behavior: SnackBarBehavior.floating,
        ),
      );
      return;
    }
    ToteDetailDialog.show(
      context,
      loadedTotes: _loadedTotes,
      totalPackageCount: _totalPackageCount,
      shipmentIdOrCode: _activeRouteId ?? _activeRouteCode,
    );
  }

  Future<void> _simulateCameraCapture(Map<String, dynamic> stop, VoidCallback onCaptured) async {
    try {
      final ImagePicker picker = ImagePicker();
      final XFile? image = await picker.pickImage(
        source: ImageSource.camera, maxWidth: 1024, maxHeight: 1024, imageQuality: 80,
      );
      if (image != null) {
        setState(() {
          saveLocalStopProgress(
            cache: _localStopProgressCache,
            stop: stop,
            activeStops: _driverStops,
            photo: image.path,
          );
        });
        onCaptured();
        return;
      }
    } catch (e) {
      debugPrint('[Camera] Loi may anh thiet bi: $e');
    }
    setState(() {
      saveLocalStopProgress(
        cache: _localStopProgressCache,
        stop: stop,
        activeStops: _driverStops,
        photo: 'captured_photo_url',
      );
    });
    onCaptured();
  }

  void _advanceToNextStopInUi(
    Map<String, dynamic> stop, {
    required bool isPickupStop,
    required String nextStatus,
  }) {
    setState(() {
      stop['isCheckedIn'] = true;
      clearLocalStopProgress(
        cache: _localStopProgressCache,
        stop: stop,
        activeStops: _driverStops,
      );
      stop['status'] = isPickupStop
          ? 'ĐÃ LẤY HÀNG'
          : (nextStatus == 'RETURNED' ? 'ĐÃ HOÀN NGƯỜI GỬI' : 'ĐÃ GIAO');
      stop['orderStatus'] = nextStatus;
      stop['isActive'] = false;
      if (isPickupStop &&
          !_isDirectExpressRoute &&
          !_isLinehaulRoute &&
          _activeRouteId != null) {
        _awaitingHandoverRouteId = _activeRouteId;
      }
      syncActiveStopInList(_driverStops, isRouteStarted: true);
    });
  }

  void _openCodWallet() {
    Navigator.push(
      context,
      MaterialPageRoute(builder: (_) => const DriverCodWalletScreen()),
    );
  }

  void _discardPendingStopDraft(Map<String, dynamic> stop) {
    hydrateStopFromLocalCache(cache: _localStopProgressCache, stop: stop);
    final String? pendingPublicId = stop['proofPublicId']?.toString();
    final String? pendingFileUrl = stop['proofFileUrl']?.toString();
    final String? orderCode = stop['orderCode']?.toString();

    if (mounted) {
      setState(() {
        clearLocalStopProgress(
          cache: _localStopProgressCache,
          stop: stop,
          activeStops: _driverStops,
        );
      });
    } else {
      clearLocalStopProgress(
        cache: _localStopProgressCache,
        stop: stop,
        activeStops: _driverStops,
      );
    }

    debugPrint('🧹 [_discardPendingStopDraft] order=$orderCode, publicId=$pendingPublicId');
    if (pendingPublicId != null &&
        pendingPublicId.isNotEmpty &&
        orderCode != null &&
        orderCode.isNotEmpty) {
      unawaited(
        DriverService.deleteProofPhoto(
          orderCode,
          publicId: pendingPublicId,
          fileUrl: pendingFileUrl,
        ),
      );
    }
  }

  Future<void> _completeStop(Map<String, dynamic> stop) async {
    final bool isLinehaul = _isLinehaulRoute;
    if (isLinehaul) {
      // Tài xế trung chuyển: Bật Mã QR chuyến xe để nhân viên kho quét duyệt trên Web
      _showShipmentQRModal();
      return;
    }

    // Luồng Shipper Chặng Cuối (Last-Mile)
    final orderCode = stop['orderCode'];
    final bool isExpressHandoffStop = stop['isExpressDriverHandoff'] == true;
    final bool isExpressReturnStop = stop['isExpressReturnToSender'] == true;
    final bool isStandardReturnStop =
        !isExpressReturnStop &&
        isExpressReturnAddressSnapshot(
          (stop['address'] ?? stop['addressSnapshot'])?.toString(),
        );
    final bool isReturnDeliveryStop = isExpressReturnStop || isStandardReturnStop;
    if (isExpressHandoffStop) {
      if (_activeRouteId == null || orderCode == null) return;
      final handoffRes = await DriverService.confirmExpressHandoffScan(
        routeId: _activeRouteId!,
        orderCode: orderCode.toString(),
        latitude: _currentLocation.latitude,
        longitude: _currentLocation.longitude,
      );
      if (!mounted) return;
      ScaffoldMessenger.of(context).clearSnackBars();
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            handoffRes.message,
            style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 12.5),
          ),
          backgroundColor: handoffRes.success ? Colors.green.shade700 : AppColors.error,
          behavior: SnackBarBehavior.floating,
          duration: const Duration(seconds: 4),
        ),
      );
      if (handoffRes.success) {
        _advanceToNextStopInUi(
          stop,
          isPickupStop: true,
          nextStatus: 'PICKED_UP',
        );
        unawaited(_initSocketAndFetchRoutes(force: true));
      }
      return;
    }

    final bool isPickupStop = !isReturnDeliveryStop &&
        (stop['isPickup'] == true ||
            stop['stopType'] == 'PICKUP' ||
            stop['title']?.toString().toLowerCase().contains('lay hang') == true ||
            stop['status'] == 'PICKING' ||
            stop['status'] == 'READY_FOR_PICKUP' ||
            stop['status'] == 'PICKUP_ASSIGNED');

    final String nextStatus = isPickupStop
        ? 'PICKED_UP'
        : (isReturnDeliveryStop ? 'RETURNED' : 'DELIVERED');
    String reason = isPickupStop
        ? 'Shipper đã xác nhận lấy hàng từ người gửi thành công'
        : (isExpressReturnStop
            ? 'Shipper Hỏa tốc đã hoàn trả kiện hàng tận tay cho Người gửi'
            : isStandardReturnStop
                ? 'Shipper đã giao trả hàng hoàn tận tay cho Người gửi'
                : 'Shipper đã hoàn thành giao hàng cho người nhận');

    // Kiểm tra khoảng cách GPS với điểm lấy/giao (ngưỡng 100m) cho luồng Last-Mile
    final bool hasReadyGps = await _ensureFreshGpsBeforeStopCheck();
    if (!hasReadyGps || !mounted) {
      _discardPendingStopDraft(stop);
      return;
    }

    final double? stopLat = double.tryParse((stop['latitude'] ?? stop['lat'])?.toString() ?? '');
    final double? stopLng = double.tryParse((stop['longitude'] ?? stop['lng'])?.toString() ?? '');
    final locationCheck = DeliveryLocationGuard.evaluate(
      driverLat: _currentLocation.latitude,
      driverLng: _currentLocation.longitude,
      stopLat: stopLat,
      stopLng: stopLng,
    );

    hydrateStopFromLocalCache(cache: _localStopProgressCache, stop: stop);

    String? proofFileUrl = stop['proofFileUrl']?.toString();
    if (locationCheck.isOutOfRange && (proofFileUrl == null || proofFileUrl.isEmpty)) {
      // Đợi dialog QR (nếu có) đóng hoàn tất trước khi mở hộp thoại cảnh báo vị trí
      await Future<void>.delayed(const Duration(milliseconds: 50));
      if (!mounted) return;

      final proofResult = await LocationMismatchProofDialog.show(
        context,
        orderCode: orderCode?.toString() ?? 'N/A',
        address: stop['address']?.toString() ?? 'Điểm dừng',
        isPickupStop: isPickupStop,
        formattedDistance: locationCheck.formattedDistance,
      );
      if (proofResult == null) {
        _discardPendingStopDraft(stop);
        return; // Tài xế bấm Hủy: reset bước check-in & dọn ảnh tạm (nếu có)
      }
      if (!mounted) return;
      proofFileUrl = proofResult['fileUrl'];
      setState(() {
        saveLocalStopProgress(
          cache: _localStopProgressCache,
          stop: stop,
          activeStops: _driverStops,
          photo: proofResult['localPath'],
          proofFileUrl: proofFileUrl,
          proofPublicId: proofResult['publicId'],
        );
      });
    } else if ((proofFileUrl == null || proofFileUrl.isEmpty) &&
        stop['photo'] != null &&
        stop['photo'].toString().isNotEmpty &&
        stop['photo'].toString() != 'captured_photo_url' &&
        orderCode != null &&
        orderCode.toString().isNotEmpty) {
      // Nếu tài xế đã chủ động chụp ảnh ở bước chi tiết điểm dừng, tự động upload lên Cloudinary
      final uploadRes = await DriverService.uploadProofPhoto(
        orderCode.toString(),
        stop['photo'].toString(),
      );
      if (uploadRes.success && uploadRes.fileUrl != null) {
        proofFileUrl = uploadRes.fileUrl;
        if (mounted) {
          setState(() {
            saveLocalStopProgress(
              cache: _localStopProgressCache,
              stop: stop,
              activeStops: _driverStops,
              proofFileUrl: proofFileUrl,
              proofPublicId: uploadRes.publicId,
            );
          });
        } else {
          saveLocalStopProgress(
            cache: _localStopProgressCache,
            stop: stop,
            activeStops: _driverStops,
            proofFileUrl: proofFileUrl,
            proofPublicId: uploadRes.publicId,
          );
        }
      }
    }

    if (!mounted) return;

    // Bước thu tiền B2 (chỉ bật khi AppConfig.enableMobileDriverCashCollection = true)
    double? actualCodCollected;
    String? codCollectionNote;
    double? actualShippingCollected;
    String? shippingCollectionNote;
    double? actualExpressReturnCollected;
    String? expressReturnCollectionNote;
    String? requestId;

    if (AppFeatureFlags.enableMobileDriverCashCollection &&
        orderCode != null &&
        orderCode.toString().isNotEmpty) {
      if (isReturnDeliveryStop) {
        final double expectedReturnCash =
            (stop['totalExpressReturnToCollect'] as num? ?? stop['totalToCollect'] as num? ?? 0).toDouble();
        final double outboundUnpaid =
            (stop['outboundUnpaidAtReturn'] as num? ?? 0).toDouble();
        final double return70 =
            (stop['expressReturnShippingFee'] as num? ?? 0).toDouble();
        if (expectedReturnCash > 0) {
          final bool? confirmedCash = await showDialog<bool>(
            context: context,
            barrierDismissible: false,
            builder: (dialogCtx) => AlertDialog(
              title: Text(
                isExpressReturnStop ? 'Thu cước hoàn trả Hỏa tốc' : 'Thu cước hoàn trả Người gửi',
                style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 16),
              ),
              content: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('Đơn hàng: $orderCode'),
                  const SizedBox(height: 8),
                  if (outboundUnpaid > 0)
                    Text('• Cước chiều đi chưa thu (100%): ${_formatCurrency(outboundUnpaid)}'),
                  if (return70 > 0)
                    Text('• Phí hoàn trả (70%): ${_formatCurrency(return70)}'),
                  const Divider(height: 16),
                  Text(
                    'Tổng cần thu tiền mặt từ Người gửi: ${_formatCurrency(expectedReturnCash)}',
                    style: const TextStyle(
                      fontWeight: FontWeight.w800,
                      color: Color(0xFF166534),
                    ),
                  ),
                ],
              ),
              actions: [
                TextButton(
                  onPressed: () => Navigator.pop(dialogCtx, false),
                  child: const Text('Hủy'),
                ),
                ElevatedButton(
                  onPressed: () => Navigator.pop(dialogCtx, true),
                  style: ElevatedButton.styleFrom(
                    backgroundColor: const Color(0xFF166534),
                    foregroundColor: Colors.white,
                  ),
                  child: const Text('Đã thu đủ tiền mặt'),
                ),
              ],
            ),
          );
          if (confirmedCash != true) {
            _discardPendingStopDraft(stop);
            return;
          }
          if (!mounted) return;
          actualExpressReturnCollected = expectedReturnCash;
          expressReturnCollectionNote =
              'Tài xế Hỏa tốc đã thu đủ tiền mặt cước hoàn (${_formatCurrency(expectedReturnCash)}) từ Người gửi';
          requestId = buildDriverStatusRequestId(orderCode.toString(), 'RETURNED');
        }
      } else if (isPickupStop &&
          stop['requiresPickupCashCollection'] == true &&
          !shouldSkipPickupPaymentDialogOnCrashRecovery(stop) &&
          stop['isPickupOnlineSettled'] != true) {
        final double expectedShip =
            (stop['pickupShippingToCollect'] as num? ?? stop['totalToCollect'] as num? ?? 0)
                .toDouble();
        if (expectedShip > 0) {
          final pickupCash = await showPickupCashCollectionDialog(
            context: context,
            orderId: stop['orderId']?.toString() ?? orderCode.toString(),
            orderCode: orderCode.toString(),
            expectedShippingFee: expectedShip,
            isUnpaidPrepaidPlanA: stop['isUnpaidPrepaidPlanA'] == true,
          );
          if (pickupCash == null) {
            _discardPendingStopDraft(stop);
            return;
          }
          if (!mounted) return;
          if (pickupCash.isFailureReported) {
            ReportFailureDialog.show(
              context,
              stop: stop,
              onConfirmed: () {
                _discardPendingStopDraft(stop);
                _initSocketAndFetchRoutes(force: true);
              },
            );
            return;
          }
          requestId = pickupCash.requestId;
          if (!pickupCash.paidViaZaloPay) {
            actualShippingCollected = pickupCash.actualShippingCollected;
            shippingCollectionNote = pickupCash.shippingCollectionNote;
          } else {
            reason = 'Người gửi đã thanh toán cước vận chuyển trực tuyến qua ZaloPay tại điểm lấy hàng';
          }
        }
      } else if (!isPickupStop &&
          stop['requiresDeliveryCollection'] == true &&
          !shouldSkipDeliveryPaymentDialogOnCrashRecovery(stop) &&
          stop['isDeliveryOnlineSettled'] != true) {
        final double expectedCod = (stop['deliveryCodToCollect'] as num? ?? 0).toDouble();
        final double expectedShip = (stop['deliveryShippingToCollect'] as num? ?? 0).toDouble();
        if (expectedCod + expectedShip > 0) {
          final deliveryRes = await showCodCollectionDialog(
            context: context,
            orderId: stop['orderId']?.toString() ?? orderCode.toString(),
            orderCode: orderCode.toString(),
            expectedCodAmount: expectedCod,
            expectedShippingAmount: expectedShip,
          );
          if (deliveryRes == null) {
            _discardPendingStopDraft(stop);
            return;
          }
          if (!mounted) return;
          requestId = deliveryRes.requestId;
          if (!deliveryRes.paidViaZaloPay) {
            actualCodCollected = deliveryRes.actualCodCollected;
            codCollectionNote = deliveryRes.codCollectionNote;
            actualShippingCollected = deliveryRes.actualShippingCollected;
            shippingCollectionNote = deliveryRes.shippingCollectionNote;
          } else {
            reason = 'Đã thu hộ COD trực tuyến qua ZaloPay và hoàn tất giao hàng';
          }
        }
      }
    }

    if (orderCode != null && orderCode.toString().isNotEmpty) {
      final apiRes = await DriverService.updateOrderStatusWithDetail(
        orderCode.toString(),
        nextStatus,
        reason: reason,
        fileUrl: proofFileUrl,
        verifiedLatitude: _currentLocation.latitude,
        verifiedLongitude: _currentLocation.longitude,
        actualCodCollected: actualCodCollected,
        codCollectionNote: codCollectionNote,
        actualShippingCollected: actualShippingCollected,
        shippingCollectionNote: shippingCollectionNote,
        actualExpressReturnCollected: actualExpressReturnCollected,
        expressReturnCollectionNote: expressReturnCollectionNote,
        requestId: requestId ?? buildDriverStatusRequestId(orderCode.toString(), nextStatus),
      );

      if (!mounted) return;
      if (!apiRes.success) {
        ScaffoldMessenger.of(context).clearSnackBars();
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              apiRes.message ?? 'Không thể xác nhận hoàn tất đơn hàng [$orderCode].',
              style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 12.5),
            ),
            backgroundColor: apiRes.statusCode == 409 ? const Color(0xFFB45309) : AppColors.error,
            behavior: SnackBarBehavior.floating,
            duration: const Duration(seconds: 4),
          ),
        );
        if (apiRes.statusCode == 400) {
          unawaited(_initSocketAndFetchRoutes(force: true));
        }
        return;
      }
    }

    _advanceToNextStopInUi(
      stop,
      isPickupStop: isPickupStop,
      nextStatus: nextStatus,
    );

    if (!mounted) return;
    _updateGoongPolyline(force: true);

    ScaffoldMessenger.of(context).clearSnackBars();
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Row(
          children: [
            const Icon(Icons.check_circle, color: Colors.white, size: 22),
            const SizedBox(width: 10),
            Expanded(
              child: Text(
                isPickupStop
                    ? 'Đã lấy hàng [${stop['orderCode'] ?? ''}] thành công!'
                    : (nextStatus == 'RETURNED'
                        ? 'Đã hoàn trả [${stop['orderCode'] ?? ''}] cho Người gửi!'
                        : 'Đã giao hàng [${stop['orderCode'] ?? ''}] thành công!'),
                style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 13),
              ),
            ),
          ],
        ),
        backgroundColor: const Color(0xFF15803D),
        behavior: SnackBarBehavior.floating,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
        margin: const EdgeInsets.all(16),
        duration: const Duration(seconds: 2),
      ),
    );
  }

  Future<void> _handleFinishRouteAndShift() async {
    if (_activeRouteId == null && _activeRouteCode == null) return;
    if (_isRouteFinished) return;
    final routeIdToComplete = _activeRouteId ?? _activeRouteCode!;
    setState(() => _isDutyLoading = true);
    final result = await DriverService.completeRouteWithDetail(routeIdToComplete);
    if (!mounted) return;

    setState(() {
      _isDutyLoading = false;
      if (result.success) {
        _activeRouteId = null;
        _activeRouteCode = null;
        _managingFacility = null;
        _awaitingHandoverRouteId = null;
        _driverStops.clear();
        _roadPolylinePoints.clear();
        _loadedTotesCount = 0;
        _totalPackageCount = 0;
        _loadedTotes.clear();
        _isRouteFinished = false;
        _isRouteStarted = false;
        _isDirectExpressRoute = false;
        _lastShownPickupDialogRouteId = null;
      }
    });

    if (result.success) {
      FinishRouteSuccessDialog.show(
        context,
        success: true,
        onConfirm: () => _initSocketAndFetchRoutes(force: true),
      );
    } else {
      ScaffoldMessenger.of(context).clearSnackBars();
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Row(
            children: [
              const Icon(Icons.error_outline, color: Colors.white, size: 22),
              const SizedBox(width: 10),
              Expanded(
                child: Text(
                  result.message ?? 'Chưa thể chốt hoàn thành chuyến đi lúc này.',
                  style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 12.5),
                ),
              ),
            ],
          ),
          backgroundColor: AppColors.error,
          behavior: SnackBarBehavior.floating,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
          margin: const EdgeInsets.all(16),
          duration: const Duration(seconds: 4),
        ),
      );
    }
  }

  // ------ Last-Mile Route Assignment Handlers (Pickup & Delivery) ------
  void _showPickupAssignmentDialog() {
    // CHẶN BẢO VỆ: Chỉ áp dụng cho tài xế giao hàng chặng cuối (Last-Mile Shipper), tuyệt đối không hiển thị cho Linehaul
    if (_isLinehaulRoute) return;
    if (_activeRouteCode == null && _activeRouteId == null) return;
    if (_driverStops.isEmpty) return;

    final bool isDeliveryRoute = !_isDirectExpressRoute &&
        !_driverStops.any(
          (s) => s['stopType'] == 'PICKUP' || s['isPickup'] == true,
        );

    PickupAssignmentDialog.show(
      context,
      routeCode: _activeRouteCode ?? _activeRouteId ?? '',
      stops: _driverStops,
      isDeliveryRoute: isDeliveryRoute,
      isDirectExpress: _isDirectExpressRoute,
      onAccept: isDeliveryRoute ? () => _showQRScanner(null, 'ROUTE') : _handleAcceptPickupRoute,
      onReject: _showRejectPickupRouteDialog,
    );
  }

  Future<void> _handleAcceptPickupRoute() async {
    if (_activeRouteId == null && _activeRouteCode == null) return;
    final routeIdToStart = _activeRouteId ?? _activeRouteCode!;

    setState(() => _isDutyLoading = true);
    final success = await DriverService.startRoute(routeIdToStart);
    if (mounted) {
      setState(() {
        _isDutyLoading = false;
        if (success) {
          _isRouteStarted = true;
        }
      });
      _initSocketAndFetchRoutes(force: true);

      AppSnackBar.show(
        context,
        immediateClear: true,
        content: Row(
          children: [
            const Icon(Icons.check_circle, color: Colors.white, size: 22),
            const SizedBox(width: 10),
            Expanded(
              child: Text(
                'Đã nhận Lộ trình gom hàng [$routeIdToStart] thành công! Đang bắt đầu chuyến...',
                style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 13),
              ),
            ),
          ],
        ),
        backgroundColor: const Color(0xFF15803D),
      );
    }
  }

  void _showRejectPickupRouteDialog() {
    if (_activeRouteCode == null && _activeRouteId == null) return;
    final routeId = _activeRouteId ?? _activeRouteCode!;

    RejectRouteDialog.show(
      context,
      routeCode: _activeRouteCode ?? routeId,
      onConfirmReject: (reason) async {
        setState(() => _isDutyLoading = true);
        final success = await DriverService.rejectRoute(routeId, reason);
        if (mounted) {
          setState(() {
            _isDutyLoading = false;
            if (success) {
              _activeRouteId = null;
              _activeRouteCode = null;
              _managingFacility = null;
              _driverStops.clear();
            _localStopProgressCache.clear();
              _roadPolylinePoints.clear();
              _isRouteStarted = false;
              _isRouteFinished = false;
              _isDirectExpressRoute = false;
              _lastShownPickupDialogRouteId = null;
            }
          });
          _initSocketAndFetchRoutes(force: true);

          AppSnackBar.show(
            context,
            immediateClear: true,
            content: Row(
              children: [
                const Icon(Icons.info_outline, color: Colors.white, size: 22),
                const SizedBox(width: 10),
                Expanded(
                  child: Text(
                    success
                        ? 'Đã từ chối lộ trình [$routeId] và gửi báo cáo về bưu cục điều phối.'
                        : 'Không thể gửi yêu cầu từ chối lộ trình. Vui lòng thử lại.',
                    style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 13),
                  ),
                ),
              ],
            ),
            backgroundColor: success ? AppColors.deepOnyx : AppColors.error,
          );
        }
      },
    );
  }

  Future<
      ({
        bool success,
        String? message,
        bool autoCompleted,
        int requiredHandoverCount,
      })> _handleReportIncidentStop(String reason) async {
    final routeId = _activeRouteId ?? _activeRouteCode;
    if (routeId == null || routeId.isEmpty) {
      return (
        success: false,
        message: 'Không tìm thấy mã chuyến đi đang hoạt động.',
        autoCompleted: false,
        requiredHandoverCount: 0,
      );
    }

    setState(() => _isDutyLoading = true);
    final res = await DriverService.reportIncidentStop(routeId, reason: reason);
    if (!mounted) return res;

    if (res.success) {
      if (_isNavigating) {
        _stopNavigation();
      }
      if (res.autoCompleted) {
        _awaitingHandoverRouteId = _activeRouteId;
      }
      _localStopProgressCache.clear();
      setState(() => _isDutyLoading = false);
      await _initSocketAndFetchRoutes(force: true);

      if (mounted && !res.autoCompleted) {
        AppSnackBar.show(
          context,
          immediateClear: true,
          content: Row(
            children: [
              const Icon(Icons.qr_code_2, color: Colors.white, size: 22),
              const SizedBox(width: 10),
              Expanded(
                child: Text(
                  res.message ??
                      'Đã dừng tuyến sự cố. Vui lòng hiện mã QR chuyến để kho kiểm đếm bàn giao.',
                  style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 12.5),
                ),
              ),
            ],
          ),
          backgroundColor: const Color(0xFFB45309),
        );
      }
    } else {
      setState(() => _isDutyLoading = false);
    }

    return res;
  }

  // ------ Build ------
  @override
  Widget build(BuildContext context) {
    // If navigating: show full-screen GPS navigation
    if (_isNavigating && _navigationEngine != null) {
      final bool isNavPickupRoute = !_isLinehaulRoute &&
          _driverStops.any((s) => s['stopType'] == 'PICKUP' || s['isPickup'] == true);
      return NavigationScreen(
        navMapController: _navMapController,
        engine: _navigationEngine!,
        currentLocation: _currentLocation,
        stops: _driverStops,
        overviewPolylinePoints: _roadPolylinePoints,
        facility: _managingFacility,
        isPickupRoute: isNavPickupRoute,
        onStopNavigation: _stopNavigation,
        onReportIncidentStop: _handleReportIncidentStop,
      );
    }

    final bool allCompleted =
        _driverStops.isNotEmpty && _driverStops.every(isStopCompletedOrStopped);
    final bool hasIncidentStop = _driverStops.any(
      (s) =>
          isIncidentSkippedStop(
            s['stopStatus']?.toString(),
            s['orderStatus']?.toString(),
          ) ||
          s['status'] == kIncidentStopDisplayStatus,
    );

    final bool effectiveRouteStarted = _isRouteStarted ||
        allCompleted ||
        _driverStops.any((s) =>
            s['isCheckedIn'] == true ||
            s['status'] == 'DA GIAO' ||
            s['status'] == 'ĐÃ GIAO' ||
            s['status'] == 'DA LAY HANG' ||
            s['status'] == 'ĐÃ LẤY HÀNG' ||
            s['status'] == 'ĐÃ HOÀN NGƯỜI GỬI' ||
            s['status'] == 'COMPLETED');

    final bool isPickupRoute = _driverStops.isNotEmpty &&
        _driverStops.any((s) => s['stopType'] == 'PICKUP' || s['isPickup'] == true);

    final bool isLastMilePickupRoute =
        isPickupRoute && !_isDirectExpressRoute && !_isLinehaulRoute;

    final bool isLastMileDeliveryRoute = (!isPickupRoute || _isDirectExpressRoute) &&
        !_isLinehaulRoute &&
        _driverStops.isNotEmpty;

    final PickupHandoverProgress? pickupHandoverProgress =
        (isLastMilePickupRoute && allCompleted)
            ? computePickupHandoverProgress(_driverStops)
            : null;

    final DeliveryReturnProgress? deliveryReturnProgress =
        (isLastMileDeliveryRoute && allCompleted)
            ? computeDeliveryReturnProgress(_driverStops)
            : null;

    final bool needsReturnToHub = _isLinehaulRoute
        ? true
        : isLastMilePickupRoute
            ? (pickupHandoverProgress != null &&
                !pickupHandoverProgress.allHandedOver)
            : isLastMileDeliveryRoute
                ? (deliveryReturnProgress != null &&
                    !deliveryReturnProgress.allReturned)
                : false;

    final bool showPickupAssignmentBanner = !effectiveRouteStarted &&
        _activeRouteCode != null &&
        !_isRouteFinished &&
        _driverStops.isNotEmpty &&
        !allCompleted &&
        !_isLinehaulRoute &&
        (isPickupRoute || _isDirectExpressRoute);

    final bool showDeliveryScanBanner = !effectiveRouteStarted &&
        _activeRouteCode != null &&
        !_isRouteFinished &&
        _driverStops.isNotEmpty &&
        !allCompleted &&
        !_isLinehaulRoute &&
        !_isDirectExpressRoute &&
        !isPickupRoute;

    final bool showToteActions =
        _isLinehaulRoute || (_isLinehaulDriverProfile && _activeRouteId == null);

    return Scaffold(
      backgroundColor: AppColors.cloudGray,
      appBar: const DashboardAppBar(),
      drawer: DriverDrawer(
        name: _driverName,
        email: _driverEmail,
        onOpenChat: () {
          Navigator.pop(context);
          _openDriverChat();
        },
        onOpenCodWallet: () {
          Navigator.pop(context);
          _openCodWallet();
        },
        onLogout: () async {
          SpeedLimitService().clearCache();
          await AuthService.clearAuthData();
          if (context.mounted) Navigator.pushReplacementNamed(context, '/');
        },
      ),
      body: RefreshIndicator(
        onRefresh: () async => _initSocketAndFetchRoutes(),
        child: SingleChildScrollView(
          physics: const AlwaysScrollableScrollPhysics(parent: BouncingScrollPhysics()),
          padding: const EdgeInsets.all(AppStyles.marginMobile),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              // 1. Duty Status Toggle Card ("Trạng thái: Trực tuyến")
              DutyStatusCard(
                isDutyActive: _isDutyActive,
                isDutyLoading: _isDutyLoading,
                onToggle: _toggleDutyStatus,
              ),
              // 2. Quick Action ("Quét Nhận Thùng Hàng") - Only for Linehaul Driver
              if (showToteActions) ...[
                ToteScanButton(
                  onPressed: () {
                    final activeStop = _driverStops.firstWhere(
                      (s) => s['isCheckedIn'] != true,
                      orElse: () => _driverStops.isNotEmpty ? _driverStops.first : <String, dynamic>{},
                    );
                    _showQRScanner(activeStop, 'TOTE');
                  },
                ),
                const SizedBox(height: 20.0),
              ],

              // 3A. Pickup Assignment Banner (when a Pickup route is assigned to Last-mile driver)
              if (showPickupAssignmentBanner)
                PickupAssignmentBanner(
                  routeCode: _activeRouteCode ?? '',
                  stopCount: _driverStops.length,
                  isDirectExpress: _isDirectExpressRoute,
                  onReject: _showRejectPickupRouteDialog,
                  onView: _showPickupAssignmentDialog,
                ),

              // 3B. Delivery Scan Banner (when a Hub Delivery route is assigned with Hub Tote)
              if (showDeliveryScanBanner)
                DeliveryScanBanner(
                  routeCode: _activeRouteCode ?? '',
                  onScan: () => _showQRScanner(null, 'ROUTE'),
                ),

              // 4. Stats Bento Card
              StatsBentoCard(
                stops: _driverStops,
                isRouteStarted: effectiveRouteStarted,
                currentLocation: _currentLocation,
                isLinehaul: _isLinehaulRoute,
                loadedTotesCount: _loadedTotesCount,
                totalPackageCount: _totalPackageCount,
                plannedDistanceKm: _plannedDistanceKm,
                plannedDurationMin: _plannedDurationMin,
              ),
              const SizedBox(height: 16.0),

              if (!_isLinehaulRoute &&
                  effectiveRouteStarted &&
                  !_isRouteFinished &&
                  !allCompleted &&
                  (_activeRouteId != null || _activeRouteCode != null)) ...[
                SizedBox(
                  width: double.infinity,
                  child: OutlinedButton.icon(
                    onPressed: _isDutyLoading
                        ? null
                        : () {
                            final bool hasOpenPickup = _driverStops.any(
                              (s) =>
                                  (s['stopType'] == 'PICKUP' || s['isPickup'] == true) &&
                                  !isStopCompletedOrStopped(s),
                            );
                            ReportIncidentDialog.show(
                              context,
                              isPickupRoute: _isDirectExpressRoute ? hasOpenPickup : isPickupRoute,
                              onConfirmIncidentStop: _handleReportIncidentStop,
                            );
                          },
                    icon: const Icon(
                      Icons.report_problem_outlined,
                      size: 18,
                      color: AppColors.logisticsRed,
                    ),
                    label: const Text(
                      'Báo sự cố & Dừng tuyến bàn giao QR',
                      style: TextStyle(
                        fontWeight: FontWeight.w800,
                        fontSize: 12.5,
                      ),
                    ),
                    style: OutlinedButton.styleFrom(
                      foregroundColor: AppColors.logisticsRed,
                      backgroundColor: Colors.red.shade50,
                      side: BorderSide(
                        color: AppColors.logisticsRed.withValues(alpha: 0.35),
                      ),
                      padding: const EdgeInsets.symmetric(vertical: 11),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(12),
                      ),
                    ),
                  ),
                ),
                const SizedBox(height: 16.0),
              ],

              // 4. Finish Route Card (visible when all stops done = 100%)
              if (allCompleted)
                FinishRouteCard(
                  isDutyLoading: _isDutyLoading,
                  isFinished: _isRouteFinished,
                  onFinish: _handleFinishRouteAndShift,
                  isPickupHandover: isLastMilePickupRoute,
                  isDeliveryReturnHandover: isLastMileDeliveryRoute,
                  hasIncidentStop: hasIncidentStop,
                  handedOverCount: isLastMileDeliveryRoute
                      ? (deliveryReturnProgress?.returnedCount ?? 0)
                      : (pickupHandoverProgress?.handedOverCount ?? 0),
                  requiredHandoverCount: isLastMileDeliveryRoute
                      ? (deliveryReturnProgress?.requiredCount ?? 0)
                      : (pickupHandoverProgress?.requiredCount ?? 0),
                  pendingOrderCodes: isLastMileDeliveryRoute
                      ? (deliveryReturnProgress?.pendingOrderCodes ?? const [])
                      : (pickupHandoverProgress?.pendingOrderCodes ?? const []),
                  onShowRouteQr: (isLastMilePickupRoute || isLastMileDeliveryRoute)
                      ? () {
                          final routeCodeDisplay =
                              _activeRouteCode ?? _activeRouteId ?? '';
                          if (routeCodeDisplay.isEmpty) return;
                          RouteHandoverQrDialog.show(
                            context,
                            routeCode: routeCodeDisplay,
                            handedOverCount: isLastMileDeliveryRoute
                                ? (deliveryReturnProgress?.returnedCount ?? 0)
                                : (pickupHandoverProgress?.handedOverCount ?? 0),
                            requiredHandoverCount: isLastMileDeliveryRoute
                                ? (deliveryReturnProgress?.requiredCount ?? 0)
                                : (pickupHandoverProgress?.requiredCount ?? 0),
                            pendingOrderCodes: isLastMileDeliveryRoute
                                ? (deliveryReturnProgress?.pendingOrderCodes ??
                                    const [])
                                : (pickupHandoverProgress?.pendingOrderCodes ??
                                    const []),
                            isDeliveryReturn: isLastMileDeliveryRoute,
                            onRefresh: () =>
                                _initSocketAndFetchRoutes(force: true),
                          );
                        }
                      : null,
                  onRefreshStatus: (isLastMilePickupRoute || isLastMileDeliveryRoute)
                      ? () => _initSocketAndFetchRoutes(force: true)
                      : null,
                ),

              // 5. Live Map Preview Card
              MapPreviewCard(
                mapController: _mapController,
                currentLocation: _currentLocation,
                stops: _driverStops,
                roadPolylinePoints: _roadPolylinePoints,
                onStartNavigation: _startNavigation,
                isRouteStarted: effectiveRouteStarted,
                isLinehaul: _isLinehaulRoute,
                needsReturnToHub: needsReturnToHub,
                isDeliveryReturn: isLastMileDeliveryRoute,
                isPickupRoute: isLastMilePickupRoute,
                isDirectExpress: _isDirectExpressRoute,
                facility: _managingFacility,
              ),
              const SizedBox(height: 24.0),

              // 6. Route List
              Text(
                'Lộ trình trong ngày',
                style: AppTypography.headlineMd.copyWith(fontWeight: FontWeight.bold, color: AppColors.deepOnyx),
              ),
              const SizedBox(height: 12.0),
              if (_driverStops.isEmpty)
                const EmptyRoutesPlaceholder()
              else
                Column(
                  children: _driverStops.map((stop) {
                    return Column(
                      children: [
                        StopCard(
                          stop: stop,
                          onTap: () => _showStopDetailsDialog(stop),
                          onShowToteDetails: _showToteDetailDialog,
                        ),
                        const SizedBox(height: 12.0),
                      ],
                    );
                  }).toList(),
                ),
            ],
          ),
        ),
      ),
      floatingActionButton: AiAssistantFab(
        unreadCount: _unreadChatCount,
        onPressed: _openDriverChat,
      ),
    );
  }
}
