import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import '../../../core/config/app_config.dart';
import '../../../core/constants/api_constants.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:geolocator/geolocator.dart';
import 'package:latlong2/latlong.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_typography.dart';
import '../../../core/theme/app_styles.dart';
import '../../../services/order_service.dart';
import '../widgets/order_route_checklist_card.dart';

class TrackingTab extends StatefulWidget {
  const TrackingTab({super.key});

  @override
  State<TrackingTab> createState() => _TrackingTabState();
}

class _TrackingTabState extends State<TrackingTab> {
  final _searchController = TextEditingController();
  String _selectedCode = '';
  final MapController _mapController = MapController();

  Map<String, dynamic>? _activeShipment;
  List<Map<String, dynamic>> _myRealOrders = [];
  List<LatLng> _trackingRoadPoints = [];
  final Map<String, List<LatLng>> _roadPolylineCache = {};
  bool _isLoading = false;
  bool _isSearching = false;
  String? _errorMessage;

  LatLng? _parseLatLng(dynamic latRaw, dynamic lngRaw) {
    final lat = double.tryParse(latRaw?.toString() ?? '');
    final lng = double.tryParse(lngRaw?.toString() ?? '');
    if (lat == null || lng == null || !lat.isFinite || !lng.isFinite || lat == 0 || lng == 0) {
      return null;
    }
    return LatLng(lat, lng);
  }

  Future<void> _loadTrackingRoadPolyline(
    String code,
    List<LatLng> waypoints,
  ) async {
    if (waypoints.length < 2) {
      if (mounted) setState(() => _trackingRoadPoints = []);
      return;
    }
    final key = waypoints
        .map((p) => '${p.latitude.toStringAsFixed(4)},${p.longitude.toStringAsFixed(4)}')
        .join(';');
    final cached = _roadPolylineCache[key];
    if (cached != null) {
      if (mounted && _selectedCode == code) {
        setState(() => _trackingRoadPoints = cached);
      }
      return;
    }

    try {
      final url = Uri.parse(ApiConstants.osrmRoutingUrl(
        waypoints.map((p) => '${p.longitude},${p.latitude}').join(';'),
      ));
      final res = await http.get(url).timeout(const Duration(seconds: 2));
      if (res.statusCode == 200) {
        final data = jsonDecode(res.body);
        if (data['code'] == 'Ok' &&
            data['routes'] is List &&
            (data['routes'] as List).isNotEmpty) {
          final coords = data['routes'][0]?['geometry']?['coordinates'];
          if (coords is List && coords.length >= 2) {
            final pts = <LatLng>[
              for (final c in coords)
                if (c is List && c.length >= 2)
                  LatLng((c[1] as num).toDouble(), (c[0] as num).toDouble()),
            ];
            if (pts.length >= 2) {
              _roadPolylineCache[key] = pts;
              if (mounted && _selectedCode == code) {
                setState(() => _trackingRoadPoints = pts);
              }
              return;
            }
          }
        }
      }
    } catch (_) {}

    if (mounted && _selectedCode == code) {
      setState(() => _trackingRoadPoints = waypoints);
    }
  }

  @override
  void initState() {
    super.initState();
    _loadInitialOrder();
  }

  @override
  void dispose() {
    _searchController.dispose();
    super.dispose();
  }

  Future<void> _loadInitialOrder() async {
    setState(() {
      _isLoading = true;
      _errorMessage = null;
    });

    final list = await OrderService.fetchOrders();
    if (list.isNotEmpty) {
      setState(() {
        _myRealOrders = list.map((o) {
          final code = o['orderCode'] ?? '';
          final status = o['status'] ?? 'PENDING';
          final dest = o['deliveryAddressText'] ?? 'Chưa xác định';
          return {
            'code': code,
            'status': _translateStatus(status),
            'statusRaw': status,
            'destination': dest,
            'rawData': o,
          };
        }).toList();
      });

      final firstCode = _myRealOrders.first['code'];
      _searchController.text = firstCode;
      await _fetchTrackingData(firstCode);
    }

    setState(() {
      _isLoading = false;
    });
  }

  Future<void> _fetchTrackingData(String code) async {
    setState(() {
      _isSearching = true;
      _errorMessage = null;
    });

    final order = await OrderService.trackOrder(code);
    if (order != null) {
      final mapped = _mapRealOrderToShipment(order);
      setState(() {
        _selectedCode = code;
        _activeShipment = mapped;
        _trackingRoadPoints = const [];
        _isSearching = false;
      });

      final List<LatLng> mapPoints = List<LatLng>.from(mapped['allMapPoints'] as List);
      final List<LatLng> phaseWaypoints = List<LatLng>.from(mapped['phaseWaypoints'] as List);
      _loadTrackingRoadPolyline(code, phaseWaypoints);

      WidgetsBinding.instance.addPostFrameCallback((_) {
        try {
          if (mapPoints.length >= 2) {
            final lats = mapPoints.map((p) => p.latitude);
            final lngs = mapPoints.map((p) => p.longitude);
            final latSpan = lats.reduce((a, b) => a > b ? a : b) - lats.reduce((a, b) => a < b ? a : b);
            final lngSpan = lngs.reduce((a, b) => a > b ? a : b) - lngs.reduce((a, b) => a < b ? a : b);
            if (latSpan > 0.0002 || lngSpan > 0.0002) {
              _mapController.fitCamera(
                CameraFit.bounds(
                  bounds: LatLngBounds.fromPoints(mapPoints),
                  padding: const EdgeInsets.all(42.0),
                ),
              );
              return;
            }
          }
          final fallbackPt = mapPoints.isNotEmpty
              ? mapPoints.first
              : LatLng(mapped['latitude'] as double, mapped['longitude'] as double);
          _mapController.move(fallbackPt, 14.0);
        } catch (e) {
          debugPrint('⚠️ [TrackingTab] Không thể di chuyển bản đồ: $e');
        }
      });
    } else {
      setState(() {
        _errorMessage = 'Không tìm thấy thông tin vận đơn: $code';
        _isSearching = false;
        _activeShipment = null;
      });
    }
  }

  void _onSearchSubmit() {
    final query = _searchController.text.trim().toUpperCase();
    if (query.isNotEmpty) {
      _fetchTrackingData(query);
    }
  }

  Map<String, dynamic> _mapRealOrderToShipment(Map<String, dynamic> o) {
    final destination = o['deliveryAddressText'] ?? 'Chưa xác định';
    final statusStr = o['status'] ?? 'PENDING';
    final status = _translateStatus(statusStr);

    final eta = o['estimatedDeliveryDate'] != null
        ? o['estimatedDeliveryDate'].toString().split('T')[0]
        : 'Chưa có thông tin';

    double totalWeight = 0.0;
    int packageCount = 0;
    if (o['packages'] != null && o['packages'] is List) {
      final pkgs = o['packages'] as List;
      packageCount = pkgs.length;
      for (final p in pkgs) {
        if (p['weight'] != null) {
          totalWeight += double.tryParse(p['weight'].toString()) ?? 0.0;
        }
      }
    }
    final weight = '${totalWeight.toStringAsFixed(1)} kg';

    final serviceObj = o['service'] ?? {};
    final service = serviceObj['name'] ?? 'Chuyển phát tiêu chuẩn';

    final carrier = 'Velocity Express';
    final items = '$packageCount kiện hàng';

    final history = o['statusHistory'] != null ? List<dynamic>.from(o['statusHistory']) : [];
    final List<Map<String, dynamic>> timeline = [];

    if (history.isNotEmpty) {
      for (int i = history.length - 1; i >= 0; i--) {
        final h = history[i];
        final hStatus = h['status'] ?? 'PENDING';
        final isDone = true;
        final isActive = i == history.length - 1;
        final timeStr = h['createdAt'] != null
            ? h['createdAt'].toString().split('T')[0]
            : '';
        final note = h['note'] ?? _getStatusDescription(hStatus);

        timeline.add({
          'title': _translateStatus(hStatus),
          'time': timeStr,
          'desc': note,
          'isDone': isDone,
          'isActive': isActive,
          'icon': _getStatusIcon(hStatus),
        });
      }
    } else if (o['publicTimeline'] is List && (o['publicTimeline'] as List).isNotEmpty) {
      final pub = o['publicTimeline'] as List;
      for (int i = pub.length - 1; i >= 0; i--) {
        final t = pub[i];
        timeline.add({
          'title': t['title']?.toString() ?? _translateStatus(statusStr),
          'time': t['timestamp']?.toString() ?? '',
          'desc': t['subtitle']?.toString() ?? '',
          'isDone': true,
          'isActive': i == pub.length - 1,
          'icon': _getStatusIcon(t['status']?.toString() ?? statusStr),
        });
      }
    } else {
      timeline.add({
        'title': _translateStatus(statusStr),
        'time': o['createdAt'] != null ? o['createdAt'].toString().split('T')[0] : '',
        'desc': _getStatusDescription(statusStr),
        'isDone': true,
        'isActive': true,
        'icon': _getStatusIcon(statusStr),
      });
    }

    final coordsMap = o['coordinates'] is Map
        ? Map<String, dynamic>.from(o['coordinates'])
        : const <String, dynamic>{};
    final LatLng? senderPoint =
        _parseLatLng(o['pickupLatitude'], o['pickupLongitude']) ??
            _parseLatLng(coordsMap['sender']?['lat'], coordsMap['sender']?['lng']);
    final LatLng? receiverPoint =
        _parseLatLng(o['deliveryLatitude'], o['deliveryLongitude']) ??
            _parseLatLng(coordsMap['receiver']?['lat'], coordsMap['receiver']?['lng']);

    final originFac = o['originFacility'] is Map ? o['originFacility'] as Map : null;
    final destFac = o['destinationFacility'] is Map ? o['destinationFacility'] as Map : null;
    final LatLng? originHubPoint = _parseLatLng(
          originFac?['address']?['latitude'],
          originFac?['address']?['longitude'],
        ) ??
        _parseLatLng(coordsMap['originFacility']?['lat'], coordsMap['originFacility']?['lng']);
    final LatLng? destHubPoint = _parseLatLng(
          destFac?['address']?['latitude'],
          destFac?['address']?['longitude'],
        ) ??
        _parseLatLng(coordsMap['destFacility']?['lat'], coordsMap['destFacility']?['lng']);

    final bool hasDistinctDestHub = originHubPoint != null &&
        destHubPoint != null &&
        Geolocator.distanceBetween(
              originHubPoint.latitude,
              originHubPoint.longitude,
              destHubPoint.latitude,
              destHubPoint.longitude,
            ) >
            25.0;

    final String originHubName = originFac?['facilityName']?.toString() ??
        coordsMap['originFacility']?['name']?.toString() ??
        'Bưu cục gửi';
    final String destHubName = destFac?['facilityName']?.toString() ??
        coordsMap['destFacility']?['name']?.toString() ??
        'Bưu cục phát';

    final liveGpsMap = o['liveGps'] is Map ? o['liveGps'] as Map : null;
    final LatLng? driverPoint = liveGpsMap != null
        ? _parseLatLng(liveGpsMap['latitude'], liveGpsMap['longitude'])
        : null;

    final String upperStatus = statusStr.toString().toUpperCase();
    final bool isPickupPhase = const {
      'DRAFT',
      'CREATED',
      'PENDING',
      'READY_FOR_PICKUP',
      'PICKUP_ASSIGNED',
      'PICKING',
      'PICK_FAILED',
    }.contains(upperStatus);
    final bool isDeliveryPhase = const {
      'ARRIVED_DEST_FACILITY',
      'AT_DEST_HUB',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
      'DELIVERY_FAILED',
      'RETURNING',
      'RETURNED',
      'COMPLETED',
    }.contains(upperStatus);
    final bool isDriverActive = const {
      'PICKUP_ASSIGNED',
      'PICKING',
      'OUT_FOR_DELIVERY',
    }.contains(upperStatus);

    final List<LatLng> phaseWaypoints = [];
    void pushWaypoint(LatLng? p) {
      if (p == null) return;
      if (phaseWaypoints.isEmpty ||
          Geolocator.distanceBetween(
                phaseWaypoints.last.latitude,
                phaseWaypoints.last.longitude,
                p.latitude,
                p.longitude,
              ) >
              15.0) {
        phaseWaypoints.add(p);
      }
    }

    if (isPickupPhase) {
      if (driverPoint != null && (upperStatus == 'PICKUP_ASSIGNED' || upperStatus == 'PICKING')) {
        pushWaypoint(driverPoint);
      }
      pushWaypoint(senderPoint);
      if (originHubPoint != null) {
        pushWaypoint(originHubPoint);
      }
    } else if (!isDeliveryPhase) {
      if (senderPoint != null) pushWaypoint(senderPoint);
      if (originHubPoint != null) pushWaypoint(originHubPoint);
      if (hasDistinctDestHub) pushWaypoint(destHubPoint);
      if (receiverPoint != null) pushWaypoint(receiverPoint);
    } else {
      final LatLng? activeDeliveryHub = hasDistinctDestHub ? destHubPoint : originHubPoint;
      if (activeDeliveryHub != null) pushWaypoint(activeDeliveryHub);
      if (driverPoint != null && upperStatus == 'OUT_FOR_DELIVERY') {
        pushWaypoint(driverPoint);
      }
      if (receiverPoint != null) pushWaypoint(receiverPoint);
    }

    final List<LatLng> allMapPoints = [
      ?senderPoint,
      ?originHubPoint,
      if (hasDistinctDestHub) destHubPoint,
      ?receiverPoint,
      if (isDriverActive) ?driverPoint,
    ];

    final LatLng fallbackCenter = receiverPoint ??
        originHubPoint ??
        senderPoint ??
        const LatLng(10.7725, 106.6980);

    return {
      'destination': destination,
      'status': status,
      'statusRaw': upperStatus,
      'eta': eta,
      'weight': weight,
      'service': service,
      'carrier': carrier,
      'items': items,
      'timeline': timeline,
      'routeChecklist': o['routeChecklist'] is List ? List<dynamic>.from(o['routeChecklist']) : const [],
      'statusHistory': history,
      'latitude': fallbackCenter.latitude,
      'longitude': fallbackCenter.longitude,
      'senderPoint': senderPoint,
      'originHubPoint': originHubPoint,
      'destHubPoint': hasDistinctDestHub ? destHubPoint : null,
      'receiverPoint': receiverPoint,
      'driverPoint': isDriverActive ? driverPoint : null,
      'originHubName': originHubName,
      'destHubName': destHubName,
      'isPickupPhase': isPickupPhase,
      'phaseWaypoints': phaseWaypoints,
      'allMapPoints': allMapPoints,
    };
  }

  String _translateStatus(String status) {
    switch (status) {
      case 'DRAFT': return 'Đơn nháp';
      case 'PENDING': return 'Chờ xử lý';
      case 'READY_FOR_PICKUP': return 'Sẵn sàng gom';
      case 'PICKED_UP': return 'Đã thu gom';
      case 'IN_TRANSIT': return 'Đang vận chuyển';
      case 'AT_HUB': return 'Đã nhập kho trung chuyển';
      case 'OUT_FOR_DELIVERY': return 'Đang giao hàng';
      case 'DELIVERED': return 'Đã giao thành công';
      case 'CANCELLED': return 'Đã hủy';
      default: return status;
    }
  }

  String _getStatusDescription(String status) {
    switch (status) {
      case 'PENDING': return 'Đơn hàng mới được tạo và đang chờ xác nhận.';
      case 'READY_FOR_PICKUP': return 'Tài xế đang trên đường đến lấy hàng.';
      case 'PICKED_UP': return 'Kiện hàng đã được tài xế lấy thành công.';
      case 'IN_TRANSIT': return 'Đơn hàng đang được vận chuyển giữa các bưu cục.';
      case 'AT_HUB': return 'Lô hàng đã được tiếp nhận và phân loại tại bưu cục.';
      case 'OUT_FOR_DELIVERY': return 'Shipper đang trên đường giao hàng tới người nhận.';
      case 'DELIVERED': return 'Đơn hàng đã được giao nhận thành công.';
      case 'CANCELLED': return 'Đơn hàng đã bị hủy bỏ.';
      default: return 'Đang cập nhật lịch sử.';
    }
  }

  IconData _getStatusIcon(String status) {
    switch (status) {
      case 'PENDING': return Icons.article_outlined;
      case 'READY_FOR_PICKUP': return Icons.departure_board;
      case 'PICKED_UP': return Icons.inventory_2;
      case 'IN_TRANSIT': return Icons.local_shipping;
      case 'AT_HUB': return Icons.warehouse;
      case 'OUT_FOR_DELIVERY': return Icons.moped;
      case 'DELIVERED': return Icons.check_circle;
      case 'CANCELLED': return Icons.cancel_outlined;
      default: return Icons.info_outline;
    }
  }

  @override
  Widget build(BuildContext context) {
    return SingleChildScrollView(
      physics: const BouncingScrollPhysics(),
      padding: const EdgeInsets.symmetric(
        horizontal: AppStyles.marginMobile,
        vertical: 24.0,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          // Header / Search block
          Center(
            child: Column(
              children: [
                // Search field
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 16.0, vertical: 4.0),
                  decoration: BoxDecoration(
                    color: AppColors.pureWhite,
                    borderRadius: BorderRadius.circular(100.0),
                    border: Border.all(color: AppColors.surfaceContainerHighest, width: 1.0),
                    boxShadow: AppStyles.ambientShadow,
                  ),
                  child: Row(
                    children: [
                      const Icon(Icons.search, color: AppColors.secondary, size: 20.0),
                      const SizedBox(width: 10.0),
                      Expanded(
                        child: TextFormField(
                          controller: _searchController,
                          style: AppTypography.bodyMd.copyWith(color: AppColors.deepOnyx),
                          decoration: const InputDecoration(
                            hintText: 'Nhập mã vận đơn...',
                            border: InputBorder.none,
                            enabledBorder: InputBorder.none,
                            focusedBorder: InputBorder.none,
                            hintStyle: TextStyle(color: Colors.black38),
                            isDense: true,
                            contentPadding: EdgeInsets.symmetric(vertical: 12.0),
                          ),
                          onFieldSubmitted: (_) => _onSearchSubmit(),
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 24.0),

          // Horizontal selection for customer's real orders
          if (_myRealOrders.isNotEmpty) ...[
            Text(
              'ĐƠN HÀNG CỦA BẠN',
              style: AppTypography.labelLg.copyWith(
                fontWeight: FontWeight.bold,
                color: AppColors.deepOnyx,
                letterSpacing: 1.2,
              ),
            ),
            const SizedBox(height: 12.0),
            SizedBox(
              height: 90.0,
              child: ListView(
                scrollDirection: Axis.horizontal,
                physics: const BouncingScrollPhysics(),
                children: _myRealOrders.map((o) {
                  final code = o['code'];
                  final isSelected = _selectedCode == code;
                  return GestureDetector(
                    onTap: () {
                      _searchController.text = code;
                      _fetchTrackingData(code);
                    },
                    child: Container(
                      width: 200.0,
                      margin: const EdgeInsets.only(right: 12.0),
                      padding: const EdgeInsets.all(12.0),
                      decoration: BoxDecoration(
                        color: AppColors.pureWhite,
                        borderRadius: AppStyles.roundedLg,
                        border: Border.all(
                          color: isSelected ? AppColors.logisticsRed : AppColors.surfaceContainerHighest,
                          width: isSelected ? 2.0 : 1.0,
                        ),
                        boxShadow: AppStyles.ambientShadow,
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        mainAxisAlignment: MainAxisAlignment.center,
                        children: [
                          Row(
                            mainAxisAlignment: MainAxisAlignment.spaceBetween,
                            children: [
                              Text(
                                code,
                                style: AppTypography.labelLg.copyWith(
                                  color: AppColors.deepOnyx,
                                  fontWeight: FontWeight.bold,
                                ),
                              ),
                              Container(
                                width: 8.0,
                                height: 8.0,
                                decoration: BoxDecoration(
                                  color: o['statusRaw'] == 'DELIVERED' ? Colors.green : Colors.orange,
                                  shape: BoxShape.circle,
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: 4.0),
                          Text(
                            o['status'] as String,
                            style: AppTypography.labelMd.copyWith(color: AppColors.secondary),
                          ),
                          const SizedBox(height: 2.0),
                          Text(
                            'Đến: ${o['destination']}',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: AppTypography.labelMd.copyWith(color: AppColors.secondary, fontSize: 10.0),
                          ),
                        ],
                      ),
                    ),
                  );
                }).toList(),
              ),
            ),
            const SizedBox(height: 28.0),
          ],

          // Search state indicators / Error State / Empty State / Results Card
          if (_isLoading || _isSearching)
            const Center(
              child: Padding(
                padding: EdgeInsets.symmetric(vertical: 40.0),
                child: CircularProgressIndicator(color: AppColors.logisticsRed),
              ),
            )
          else if (_errorMessage != null)
            Center(
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: 40.0),
                child: Column(
                  children: [
                    const Icon(Icons.warning_amber_rounded, size: 56.0, color: AppColors.logisticsRed),
                    const SizedBox(height: 12.0),
                    Text(
                      _errorMessage!,
                      style: AppTypography.bodyLg.copyWith(color: AppColors.deepOnyx, fontWeight: FontWeight.bold),
                      textAlign: TextAlign.center,
                    ),
                  ],
                ),
              ),
            )
          else if (_activeShipment == null)
            Center(
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: 40.0),
                child: Column(
                  children: [
                    Icon(Icons.query_stats, size: 64.0, color: AppColors.secondary.withValues(alpha: 0.3)),
                    const SizedBox(height: 16.0),
                    Text(
                      'Nhập mã vận đơn của bạn để bắt đầu tra cứu hành trình trực tiếp.',
                      style: AppTypography.bodyMd.copyWith(color: AppColors.secondary),
                      textAlign: TextAlign.center,
                    ),
                  ],
                ),
              ),
            )
          else ...[
            // Active Shipment Card
            Container(
              clipBehavior: Clip.antiAlias,
              decoration: BoxDecoration(
                color: AppColors.pureWhite,
                borderRadius: AppStyles.roundedXl,
                border: Border.all(color: AppColors.surfaceContainerHighest),
                boxShadow: AppStyles.ambientShadow,
              ),
              child: Stack(
                children: [
                  Positioned(
                    left: 0,
                    top: 0,
                    bottom: 0,
                    width: 5.0,
                    child: Container(color: AppColors.logisticsRed),
                  ),
                  Padding(
                    padding: const EdgeInsets.all(20.0),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            Container(
                              padding: const EdgeInsets.symmetric(horizontal: 12.0, vertical: 6.0),
                              decoration: BoxDecoration(
                                color: const Color(0xFFDCFCE7),
                                borderRadius: BorderRadius.circular(20.0),
                              ),
                              child: Text(
                                _activeShipment!['status'] as String,
                                style: AppTypography.labelMd.copyWith(
                                  color: const Color(0xFF166534),
                                  fontWeight: FontWeight.bold,
                                ),
                              ),
                            ),
                            Text(
                              '#$_selectedCode',
                              style: AppTypography.labelLg.copyWith(
                                color: AppColors.secondary,
                                fontWeight: FontWeight.bold,
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(height: 16.0),
                        Text(
                          'Đang giao đến ${_activeShipment!['destination']}',
                          style: AppTypography.headlineLgMobile.copyWith(
                            color: AppColors.deepOnyx,
                            fontWeight: FontWeight.bold,
                            fontSize: 20.0,
                          ),
                        ),
                        const SizedBox(height: 16.0),
                        Row(
                          children: [
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    'Dự kiến đến',
                                    style: AppTypography.labelMd.copyWith(color: AppColors.secondary),
                                  ),
                                  const SizedBox(height: 4.0),
                                  Text(
                                    _activeShipment!['eta'] as String,
                                    style: AppTypography.headlineMd.copyWith(
                                      color: AppColors.deepOnyx,
                                      fontWeight: FontWeight.bold,
                                      fontSize: 16.0,
                                    ),
                                  ),
                                ],
                              ),
                            ),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    'Vị trí hiện tại',
                                    style: AppTypography.labelMd.copyWith(color: AppColors.secondary),
                                  ),
                                  const SizedBox(height: 4.0),
                                  Text(
                                    (_activeShipment!['timeline'] as List).isNotEmpty
                                        ? (_activeShipment!['timeline'] as List)[0]['title'] as String
                                        : 'Velocity Hub',
                                    style: AppTypography.headlineMd.copyWith(
                                      color: AppColors.deepOnyx,
                                      fontWeight: FontWeight.bold,
                                      fontSize: 16.0,
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(height: 20.0),
                        // Embedded Map with Sender, Managing Hub(s), Receiver, Driver & Road Route
                        Container(
                          height: 220.0,
                          width: double.infinity,
                          clipBehavior: Clip.antiAlias,
                          decoration: BoxDecoration(
                            borderRadius: BorderRadius.circular(16.0),
                            border: Border.all(color: AppColors.surfaceContainerHighest),
                          ),
                          child: FlutterMap(
                            mapController: _mapController,
                            options: MapOptions(
                              initialCenter: LatLng(
                                _activeShipment!['latitude'] as double,
                                _activeShipment!['longitude'] as double,
                              ),
                              initialZoom: 12.5,
                            ),
                            children: [
                              TileLayer(
                                urlTemplate: AppConfig.mapTileUrl,
                                userAgentPackageName: 'com.velocity.slp.velocity_mobile',
                                maxZoom: 20.0,
                                maxNativeZoom: 18,
                              ),
                              if (_trackingRoadPoints.length >= 2 ||
                                  (_activeShipment!['phaseWaypoints'] as List).length >= 2)
                                PolylineLayer(
                                  polylines: [
                                    Polyline(
                                      points: _trackingRoadPoints.length >= 2
                                          ? _trackingRoadPoints
                                          : List<LatLng>.from(
                                              _activeShipment!['phaseWaypoints'] as List,
                                            ),
                                      strokeWidth: 4.0,
                                      color: _activeShipment!['isPickupPhase'] == true
                                          ? const Color(0xFF1D4ED8)
                                          : const Color(0xFF059669),
                                    ),
                                  ],
                                ),
                              MarkerLayer(
                                markers: [
                                  if (_activeShipment!['senderPoint'] is LatLng)
                                    Marker(
                                      point: _activeShipment!['senderPoint'] as LatLng,
                                      width: 34.0,
                                      height: 34.0,
                                      child: Container(
                                        decoration: BoxDecoration(
                                          color: const Color(0xFFDC2626),
                                          shape: BoxShape.circle,
                                          border: Border.all(color: AppColors.pureWhite, width: 2.0),
                                          boxShadow: AppStyles.softShadow,
                                        ),
                                        child: const Icon(Icons.store_rounded, color: AppColors.pureWhite, size: 17.0),
                                      ),
                                    ),
                                  if (_activeShipment!['originHubPoint'] is LatLng)
                                    Marker(
                                      point: _activeShipment!['originHubPoint'] as LatLng,
                                      width: 36.0,
                                      height: 36.0,
                                      child: Container(
                                        decoration: BoxDecoration(
                                          color: const Color(0xFF4338CA),
                                          shape: BoxShape.circle,
                                          border: Border.all(color: Colors.amber.shade300, width: 2.0),
                                          boxShadow: AppStyles.softShadow,
                                        ),
                                        child: const Icon(Icons.warehouse_rounded, color: AppColors.pureWhite, size: 18.0),
                                      ),
                                    ),
                                  if (_activeShipment!['destHubPoint'] is LatLng)
                                    Marker(
                                      point: _activeShipment!['destHubPoint'] as LatLng,
                                      width: 36.0,
                                      height: 36.0,
                                      child: Container(
                                        decoration: BoxDecoration(
                                          color: const Color(0xFF0284C7),
                                          shape: BoxShape.circle,
                                          border: Border.all(color: AppColors.pureWhite, width: 2.0),
                                          boxShadow: AppStyles.softShadow,
                                        ),
                                        child: const Icon(Icons.warehouse_rounded, color: AppColors.pureWhite, size: 17.0),
                                      ),
                                    ),
                                  if (_activeShipment!['receiverPoint'] is LatLng)
                                    Marker(
                                      point: _activeShipment!['receiverPoint'] as LatLng,
                                      width: 34.0,
                                      height: 34.0,
                                      child: Container(
                                        decoration: BoxDecoration(
                                          color: const Color(0xFF059669),
                                          shape: BoxShape.circle,
                                          border: Border.all(color: AppColors.pureWhite, width: 2.0),
                                          boxShadow: AppStyles.softShadow,
                                        ),
                                        child: const Icon(Icons.person_pin_circle_rounded, color: AppColors.pureWhite, size: 18.0),
                                      ),
                                    ),
                                  if (_activeShipment!['driverPoint'] is LatLng)
                                    Marker(
                                      point: _activeShipment!['driverPoint'] as LatLng,
                                      width: 38.0,
                                      height: 38.0,
                                      child: Container(
                                        decoration: BoxDecoration(
                                          color: _activeShipment!['isPickupPhase'] == true
                                              ? const Color(0xFF1D4ED8)
                                              : AppColors.logisticsRed,
                                          shape: BoxShape.circle,
                                          border: Border.all(color: AppColors.pureWhite, width: 2.0),
                                          boxShadow: AppStyles.softShadow,
                                        ),
                                        child: const Icon(Icons.two_wheeler_rounded, color: AppColors.pureWhite, size: 18.0),
                                      ),
                                    ),
                                ],
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 28.0),

            // Redesigned timeline / Dynamic Route Checklist
            if ((_activeShipment!['routeChecklist'] as List?)?.isNotEmpty == true)
              OrderRouteChecklistCard(
                checklist: _activeShipment!['routeChecklist'] as List,
                statusHistory: _activeShipment!['statusHistory'] as List? ?? const [],
                title: 'Trạng thái giao hàng',
              )
            else
              Container(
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
                    Text(
                      'Trạng thái giao hàng',
                      style: AppTypography.labelLg.copyWith(fontWeight: FontWeight.bold, color: AppColors.deepOnyx),
                    ),
                    const SizedBox(height: 20.0),
                    ListView.builder(
                      shrinkWrap: true,
                      physics: const NeverScrollableScrollPhysics(),
                      itemCount: (_activeShipment!['timeline'] as List).length,
                      itemBuilder: (context, index) {
                        final step = (_activeShipment!['timeline'] as List)[index];
                        final isLast = index == (_activeShipment!['timeline'] as List).length - 1;
                        return Row(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Column(
                              children: [
                                Container(
                                  width: 28.0,
                                  height: 28.0,
                                  decoration: BoxDecoration(
                                    color: step['isActive'] == true ? AppColors.logisticsRed : AppColors.surfaceContainerLow,
                                    shape: BoxShape.circle,
                                  ),
                                  child: Icon(
                                    step['icon'] as IconData,
                                    color: step['isActive'] == true ? AppColors.pureWhite : AppColors.secondary,
                                    size: 14.0,
                                  ),
                                ),
                                if (!isLast)
                                  Container(
                                    width: 2.0,
                                    height: 40.0,
                                    color: AppColors.surfaceContainer,
                                  ),
                              ],
                            ),
                            const SizedBox(width: 16.0),
                            Expanded(
                              child: Padding(
                                padding: const EdgeInsets.only(top: 2.0),
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Row(
                                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                      children: [
                                        Text(
                                          step['title'] as String,
                                          style: AppTypography.labelLg.copyWith(
                                            fontWeight: FontWeight.bold,
                                            color: step['isActive'] == true ? AppColors.logisticsRed : AppColors.deepOnyx,
                                          ),
                                        ),
                                        Text(
                                          step['time'] as String,
                                          style: AppTypography.labelMd.copyWith(color: AppColors.secondary),
                                        ),
                                      ],
                                    ),
                                    const SizedBox(height: 4.0),
                                    Text(
                                      step['desc'] as String,
                                      style: AppTypography.bodyMd.copyWith(color: AppColors.secondary),
                                    ),
                                    const SizedBox(height: 16.0),
                                  ],
                                ),
                              ),
                            ),
                          ],
                        );
                      },
                    ),
                  ],
                ),
              ),
            const SizedBox(height: 24.0),

            // Shipment Details
            Container(
              padding: const EdgeInsets.all(20.0),
              decoration: BoxDecoration(
                color: AppColors.pureWhite,
                borderRadius: AppStyles.roundedXl,
                border: Border.all(color: AppColors.surfaceContainerHighest),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Chi tiết lô hàng',
                    style: AppTypography.labelLg.copyWith(fontWeight: FontWeight.bold, color: AppColors.deepOnyx),
                  ),
                  const SizedBox(height: 6.0),
                  const Divider(),
                  const SizedBox(height: 12.0),
                  GridView.count(
                    shrinkWrap: true,
                    physics: const NeverScrollableScrollPhysics(),
                    crossAxisCount: 2,
                    childAspectRatio: 2.0,
                    children: [
                      _buildDetailsItem('Dự kiến đến', _activeShipment!['eta'] as String),
                      _buildDetailsItem('Trọng lượng', _activeShipment!['weight'] as String),
                      _buildDetailsItem('Loại dịch vụ', _activeShipment!['service'] as String, isRed: true),
                      _buildDetailsItem('Nhà vận chuyển', _activeShipment!['carrier'] as String),
                    ],
                  ),
                  const SizedBox(height: 12.0),
                  const Divider(),
                  const SizedBox(height: 12.0),
                  Row(
                    children: [
                      Container(
                        width: 40.0,
                        height: 40.0,
                        decoration: BoxDecoration(
                          color: AppColors.surfaceContainerLow,
                          borderRadius: AppStyles.roundedLg,
                        ),
                        child: const Icon(Icons.inventory_2, color: AppColors.logisticsRed),
                      ),
                      const SizedBox(width: 12.0),
                      Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            'Hàng ký gửi',
                            style: AppTypography.labelMd.copyWith(color: AppColors.secondary),
                          ),
                          Text(
                            _activeShipment!['items'] as String,
                            style: AppTypography.bodyMd.copyWith(fontWeight: FontWeight.bold, color: AppColors.deepOnyx),
                          ),
                        ],
                      ),
                    ],
                  ),
                ],
              ),
            ),
            const SizedBox(height: 24.0),

            // Support Actions Card
            Container(
              padding: const EdgeInsets.all(20.0),
              decoration: BoxDecoration(
                color: AppColors.deepOnyx,
                borderRadius: AppStyles.roundedXl,
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Cần hỗ trợ về lô hàng này?',
                    style: AppTypography.labelLg.copyWith(color: AppColors.pureWhite, fontWeight: FontWeight.bold),
                  ),
                  const SizedBox(height: 16.0),
                  Row(
                    children: [
                      Expanded(
                        child: ElevatedButton(
                          onPressed: () {},
                          style: ElevatedButton.styleFrom(
                            backgroundColor: AppColors.logisticsRed,
                            foregroundColor: AppColors.pureWhite,
                            shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedLg),
                            padding: const EdgeInsets.symmetric(vertical: 12.0),
                          ),
                          child: const Text('Hỗ trợ'),
                        ),
                      ),
                      const SizedBox(width: 12.0),
                      Expanded(
                        child: OutlinedButton(
                          onPressed: () {},
                          style: OutlinedButton.styleFrom(
                            foregroundColor: AppColors.pureWhite,
                            side: const BorderSide(color: Colors.white24),
                            shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedLg),
                            padding: const EdgeInsets.symmetric(vertical: 12.0),
                          ),
                          child: const Text('Hẹn lại lịch'),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }

  Widget _buildDetailsItem(String label, String value, {bool isRed = false}) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisAlignment: MainAxisAlignment.center,
      children: [
        Text(
          label,
          style: AppTypography.labelMd.copyWith(color: AppColors.secondary),
        ),
        const SizedBox(height: 2.0),
        Text(
          value,
          style: AppTypography.bodyMd.copyWith(
            fontWeight: FontWeight.bold,
            color: isRed ? AppColors.logisticsRed : AppColors.deepOnyx,
          ),
        ),
      ],
    );
  }
}
