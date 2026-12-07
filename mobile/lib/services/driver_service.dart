import 'dart:convert';
import 'dart:io';
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:latlong2/latlong.dart';
import '../core/constants/api_constants.dart';
import '../navigation/polyline_codec.dart';
import '../navigation/route_model.dart';
import 'auth_service.dart';

class DriverService {
  static const String goongApiKey = ApiConstants.goongApiKey;

  /// Fetch list of active/assigned routes for the logged in driver
  static Future<List<Map<String, dynamic>>> fetchMyRoutes() async {
    final token = await AuthService.getToken();
    if (token == null || token.isEmpty) {
      debugPrint('⚠️ [DriverService] Token rỗng hoặc hết hạn.');
      return [];
    }

    final url = Uri.parse(ApiConstants.routes);

    for (int attempt = 1; attempt <= 2; attempt++) {
      try {
        debugPrint('📡 [DriverService] Gọi GET $url (lần $attempt)');
        final response = await http.get(
          url,
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer $token',
            'ngrok-skip-browser-warning': 'true',
          },
        ).timeout(const Duration(seconds: 8));

        debugPrint('📨 [DriverService] Status: ${response.statusCode}');

        if (response.statusCode == 401) {
          debugPrint('⚠️ [DriverService] Token 401. Đang thử làm mới token...');
          final refreshed = await AuthService.tryRefreshToken();
          if (refreshed != null) continue;
          return [];
        }
        if (response.statusCode == 200) {
          final body = jsonDecode(response.body);
          if (body['success'] == true && body['data'] != null) {
            if (body['data'] is List) {
              final list = List<Map<String, dynamic>>.from(body['data']);
              debugPrint('✅ [DriverService] Nhận được ${list.length} lộ trình từ backend');
              return list;
            } else if (body['data'] is Map) {
              debugPrint('✅ [DriverService] Nhận được 1 lộ trình (Map) từ backend');
              return [Map<String, dynamic>.from(body['data'])];
            }
          }
        }
      } catch (e) {
        debugPrint('💥 [DriverService] Lỗi fetchMyRoutes (lần $attempt): $e');
        if (attempt == 1) {
          await Future.delayed(const Duration(milliseconds: 400));
        }
      }
    }
    return [];
  }

  /// Fetch full route detail with stops and assigned shipment
  static Future<Map<String, dynamic>?> fetchRouteDetail(String routeId) async {
    try {
      final token = await AuthService.getToken();
      if (token == null || token.isEmpty) return null;

      final url = Uri.parse(ApiConstants.routeDetail(routeId));
      final response = await http.get(
        url,
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer $token',
          'ngrok-skip-browser-warning': 'true',
        },
      ).timeout(const Duration(seconds: 8));

      if (response.statusCode == 200) {
        final body = jsonDecode(response.body);
        if (body['success'] == true && body['data'] != null) {
          return Map<String, dynamic>.from(body['data']);
        }
      }
    } catch (e) {
      debugPrint('💥 [DriverService] Lỗi fetchRouteDetail: $e');
    }
    return null;
  }

  /// Update shipment status (e.g. OUT_FOR_DELIVERY, DELIVERED)
  static Future<bool> updateShipmentStatus(String shipmentId, String status, {String? notes}) async {
    try {
      final token = await AuthService.getToken();
      if (token == null || token.isEmpty) return false;

      final url = Uri.parse(ApiConstants.shipmentStatus(shipmentId));
      final Map<String, dynamic> payload = {'status': status};
      if (notes != null) payload['notes'] = notes;

      final response = await http.patch(
        url,
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer $token',
          'ngrok-skip-browser-warning': 'true',
        },
        body: jsonEncode(payload),
      );

      if (response.statusCode == 200) {
        debugPrint('✅ [DriverService] Đã cập nhật trạng thái Shipment $shipmentId -> $status');
        return true;
      }
    } catch (e) {
      debugPrint('💥 [DriverService] Lỗi updateShipmentStatus: $e');
    }
    return false;
  }

  /// Upload proof photo to Cloudinary via backend API and return secure_url + publicId
  static Future<({bool success, String? fileUrl, String? publicId, String? errorMessage})> uploadProofPhoto(
    String orderIdOrCode,
    String filePath,
  ) async {
    try {
      final token = await AuthService.getToken();
      if (token == null || token.isEmpty) {
        return (success: false, fileUrl: null, publicId: null, errorMessage: 'Phiên đăng nhập hết hạn.');
      }

      final file = File(filePath);
      if (!await file.exists()) {
        return (success: false, fileUrl: null, publicId: null, errorMessage: 'Không tìm thấy file ảnh vừa chụp.');
      }

      final bytes = await file.readAsBytes();
      final base64Str = base64Encode(bytes);
      final lower = filePath.toLowerCase();
      final mime = lower.endsWith('.png') ? 'image/png' : 'image/jpeg';
      final dataUri = 'data:$mime;base64,$base64Str';

      final url = Uri.parse(ApiConstants.orderProofPhoto(orderIdOrCode));
      final response = await http
          .post(
            url,
            headers: {
              'Content-Type': 'application/json',
              'Authorization': 'Bearer $token',
              'ngrok-skip-browser-warning': 'true',
            },
            body: jsonEncode({'imageBase64': dataUri}),
          )
          .timeout(const Duration(seconds: 25));

      final body = jsonDecode(response.body);
      if (response.statusCode == 200 && body['success'] == true) {
        final fileUrl = body['data']?['fileUrl']?.toString();
        final publicId = body['data']?['publicId']?.toString();
        if (fileUrl != null && fileUrl.isNotEmpty) {
          return (
            success: true,
            fileUrl: fileUrl,
            publicId: (publicId != null && publicId.isNotEmpty) ? publicId : null,
            errorMessage: null,
          );
        }
      }

      final errMsg = body['message']?.toString() ?? 'Không thể tải ảnh lên Cloudinary (${response.statusCode}).';
      debugPrint('⚠️ [DriverService] uploadProofPhoto lỗi: ${response.statusCode} - ${response.body}');
      return (success: false, fileUrl: null, publicId: null, errorMessage: errMsg);
    } catch (e) {
      debugPrint('💥 [DriverService] uploadProofPhoto exception: $e');
      return (success: false, fileUrl: null, publicId: null, errorMessage: 'Lỗi kết nối khi tải ảnh lên: $e');
    }
  }

  /// Delete an unpersisted proof photo on Cloudinary when driver cancels or reports failure
  static Future<bool> deleteProofPhoto(
    String orderIdOrCode, {
    required String publicId,
    String? fileUrl,
  }) async {
    try {
      final token = await AuthService.getToken();
      if (token == null || token.isEmpty || publicId.trim().isEmpty) {
        return false;
      }

      final baseUri = Uri.parse(ApiConstants.orderProofPhoto(orderIdOrCode));
      final url = baseUri.replace(queryParameters: {
        'publicId': publicId.trim(),
        if (fileUrl != null && fileUrl.isNotEmpty) 'fileUrl': fileUrl,
      });
      final response = await http
          .delete(
            url,
            headers: {
              'Content-Type': 'application/json',
              'Authorization': 'Bearer $token',
              'ngrok-skip-browser-warning': 'true',
            },
            body: jsonEncode({
              'publicId': publicId.trim(),
              if (fileUrl != null && fileUrl.isNotEmpty) 'fileUrl': fileUrl,
            }),
          )
          .timeout(const Duration(seconds: 15));

      debugPrint('🗑️ [DriverService] deleteProofPhoto($orderIdOrCode, $publicId) -> ${response.statusCode}: ${response.body}');
      return response.statusCode == 200;
    } catch (e) {
      debugPrint('⚠️ [DriverService] deleteProofPhoto exception: $e');
      return false;
    }
  }

  /// Update order status directly by orderId or orderCode
  static Future<bool> updateOrderStatus(
    String orderIdOrCode,
    String status, {
    String? reason,
    String? fileUrl,
    double? verifiedLatitude,
    double? verifiedLongitude,
    double? actualCodCollected,
    String? codCollectionNote,
    double? actualShippingCollected,
    String? shippingCollectionNote,
    String? requestId,
  }) async {
    final detail = await updateOrderStatusWithDetail(
      orderIdOrCode,
      status,
      reason: reason,
      fileUrl: fileUrl,
      verifiedLatitude: verifiedLatitude,
      verifiedLongitude: verifiedLongitude,
      actualCodCollected: actualCodCollected,
      codCollectionNote: codCollectionNote,
      actualShippingCollected: actualShippingCollected,
      shippingCollectionNote: shippingCollectionNote,
      requestId: requestId,
    );
    return detail.success;
  }

  /// Update order status returning HTTP status code and server error message for B2 guards (409 ZaloPay pending / 400).
  static Future<({bool success, int? statusCode, String? message})>
      updateOrderStatusWithDetail(
    String orderIdOrCode,
    String status, {
    String? reason,
    String? fileUrl,
    double? verifiedLatitude,
    double? verifiedLongitude,
    double? actualCodCollected,
    String? codCollectionNote,
    double? actualShippingCollected,
    String? shippingCollectionNote,
    String? requestId,
  }) async {
    try {
      final token = await AuthService.getToken();
      if (token == null || token.isEmpty) {
        return (
          success: false,
          statusCode: 401,
          message: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.',
        );
      }

      final url = Uri.parse(ApiConstants.orderStatus(orderIdOrCode));
      final Map<String, dynamic> payload = {
        'status': status,
        if (reason != null && reason.trim().isNotEmpty) 'reason': reason.trim(),
        if (fileUrl != null && fileUrl.isNotEmpty) 'fileUrl': fileUrl,
        'verifiedLatitude': ?verifiedLatitude,
        'verifiedLongitude': ?verifiedLongitude,
        'actualCodCollected': ?actualCodCollected,
        if (codCollectionNote != null && codCollectionNote.trim().isNotEmpty)
          'codCollectionNote': codCollectionNote.trim(),
        'actualShippingCollected': ?actualShippingCollected,
        if (shippingCollectionNote != null && shippingCollectionNote.trim().isNotEmpty)
          'shippingCollectionNote': shippingCollectionNote.trim(),
        if (requestId != null && requestId.trim().isNotEmpty)
          'requestId': requestId.trim(),
      };

      final response = await http
          .put(
            url,
            headers: {
              'Content-Type': 'application/json',
              'Authorization': 'Bearer $token',
              'ngrok-skip-browser-warning': 'true',
            },
            body: jsonEncode(payload),
          )
          .timeout(const Duration(seconds: 20));

      Map<String, dynamic>? body;
      try {
        final decoded = jsonDecode(response.body);
        if (decoded is Map) {
          body = Map<String, dynamic>.from(decoded);
        }
      } catch (_) {}

      if (response.statusCode == 200) {
        debugPrint('✅ [DriverService] Đã cập nhật trạng thái Đơn hàng $orderIdOrCode -> $status');
        return (
          success: true,
          statusCode: 200,
          message: body?['message']?.toString(),
        );
      }

      if (response.statusCode == 401) {
        await AuthService.tryRefreshToken();
      }

      final errMsg = body?['message']?.toString() ??
          'Không thể cập nhật trạng thái đơn hàng (${response.statusCode}).';
      debugPrint('⚠️ [DriverService] Lỗi response updateOrderStatus: ${response.statusCode} - ${response.body}');
      return (
        success: false,
        statusCode: response.statusCode,
        message: errMsg,
      );
    } catch (e) {
      debugPrint('💥 [DriverService] Lỗi updateOrderStatus: $e');
      return (
        success: false,
        statusCode: null,
        message: 'Lỗi kết nối máy chủ khi cập nhật đơn hàng.',
      );
    }
  }

  /// Update driver duty status (ACTIVE / OFFLINE)
  static Future<bool> updateDutyStatus(String status) async {
    try {
      final token = await AuthService.getToken();
      if (token == null || token.isEmpty) return false;

      final url = Uri.parse(ApiConstants.dutyStatus);
      final response = await http.patch(
        url,
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer $token',
          'ngrok-skip-browser-warning': 'true',
        },
        body: jsonEncode({'status': status}),
      );

      debugPrint('📡 [DriverService] Duty status update ($status): ${response.statusCode}');
      if (response.statusCode == 200) {
        final body = jsonDecode(response.body);
        return body['success'] == true;
      }
    } catch (e) {
      debugPrint('💥 [DriverService] Error updating duty status: $e');
    }
    return false;
  }

  /// Confirm Tote Scan & Start Route (POST /routes/:id/start)
  static Future<bool> startRoute(String routeId) async {
    try {
      final token = await AuthService.getToken();
      if (token == null || token.isEmpty) return false;

      final url = Uri.parse(ApiConstants.routeStart(routeId));
      final response = await http.post(
        url,
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer $token',
          'ngrok-skip-browser-warning': 'true',
        },
      );

      debugPrint('📡 [DriverService] Confirm start route ($routeId): ${response.statusCode}');
      if (response.statusCode == 200) {
        final body = jsonDecode(response.body);
        return body['success'] == true;
      }
    } catch (e) {
      debugPrint('💥 [DriverService] Lỗi startRoute: $e');
    }
    return false;
  }

  /// Confirm Route Complete & Finish Shift (POST /routes/:id/complete)
  static Future<bool> completeRoute(String routeId) async {
    final res = await completeRouteWithDetail(routeId);
    return res.success;
  }

  /// Confirm Route Complete returning both success flag and optional server message
  static Future<({bool success, String? message})> completeRouteWithDetail(
      String routeId) async {
    try {
      final token = await AuthService.getToken();
      if (token == null || token.isEmpty) {
        return (success: false, message: 'Phiên đăng nhập đã hết hạn');
      }

      final url = Uri.parse(ApiConstants.routeComplete(routeId));
      final response = await http.post(
        url,
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer $token',
          'ngrok-skip-browser-warning': 'true',
        },
      );

      debugPrint('📡 [DriverService] Confirm complete route ($routeId): ${response.statusCode}');
      Map<String, dynamic>? body;
      try {
        final decoded = jsonDecode(response.body);
        if (decoded is Map<String, dynamic>) {
          body = decoded;
        }
      } catch (_) {}

      final bool ok = response.statusCode == 200 && body?['success'] == true;
      final String? msg = body?['message']?.toString();
      return (success: ok, message: msg);
    } catch (e) {
      debugPrint('💥 [DriverService] Lỗi completeRouteWithDetail: $e');
      return (success: false, message: 'Không thể kết nối máy chủ để hoàn thành chuyến');
    }
  }

  /// Report Driver/Vehicle Incident & Stop Remaining Stops (POST /routes/:id/incident-stop)
  static Future<
      ({
        bool success,
        String? message,
        bool autoCompleted,
        int requiredHandoverCount,
      })> reportIncidentStop(
    String routeId, {
    required String reason,
  }) async {
    try {
      final token = await AuthService.getToken();
      if (token == null || token.isEmpty) {
        return (
          success: false,
          message: 'Phiên đăng nhập đã hết hạn',
          autoCompleted: false,
          requiredHandoverCount: 0,
        );
      }

      final url = Uri.parse(ApiConstants.routeIncidentStop(routeId));
      final response = await http.post(
        url,
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer $token',
          'ngrok-skip-browser-warning': 'true',
        },
        body: jsonEncode({'reason': reason}),
      );

      debugPrint('📡 [DriverService] Incident stop ($routeId): ${response.statusCode}');
      Map<String, dynamic>? body;
      try {
        final decoded = jsonDecode(response.body);
        if (decoded is Map<String, dynamic>) {
          body = decoded;
        }
      } catch (_) {}

      final bool ok = response.statusCode == 200 && body?['success'] == true;
      final data = body?['data'];
      final bool autoCompleted =
          data is Map && data['autoCompleted'] == true;
      final int requiredCount = data is Map
          ? (int.tryParse(data['requiredHandoverCount']?.toString() ?? '') ?? 0)
          : 0;
      return (
        success: ok,
        message: body?['message']?.toString(),
        autoCompleted: autoCompleted,
        requiredHandoverCount: requiredCount,
      );
    } catch (e) {
      debugPrint('💥 [DriverService] Lỗi reportIncidentStop: $e');
      return (
        success: false,
        message: 'Không thể kết nối máy chủ để gửi báo cáo sự cố',
        autoCompleted: false,
        requiredHandoverCount: 0,
      );
    }
  }

  /// Reject Assigned Route with reason (POST /routes/:id/reject)
  static Future<bool> rejectRoute(String routeId, String reason) async {
    try {
      final token = await AuthService.getToken();
      if (token == null || token.isEmpty) return false;

      final url = Uri.parse(ApiConstants.routeReject(routeId));
      final response = await http.post(
        url,
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer $token',
          'ngrok-skip-browser-warning': 'true',
        },
        body: jsonEncode({'reason': reason}),
      );

      debugPrint('📡 [DriverService] Reject route ($routeId): ${response.statusCode}');
      if (response.statusCode == 200) {
        final body = jsonDecode(response.body);
        return body['success'] == true;
      }
    } catch (e) {
      debugPrint('💥 [DriverService] Lỗi rejectRoute: $e');
    }
    return false;
  }

  /// Load Tote Bag into Shipment and confirm transit (POST /shipments/load-tote)
  static Future<Map<String, dynamic>?> loadToteIntoShipment(String toteCode) async {
    try {
      final token = await AuthService.getToken();
      if (token == null || token.isEmpty) return null;

      final url = Uri.parse(ApiConstants.loadTote);
      final response = await http.post(
        url,
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer $token',
          'ngrok-skip-browser-warning': 'true',
        },
        body: jsonEncode({'toteCode': toteCode}),
      );

      debugPrint('📡 [DriverService] Load tote ($toteCode): ${response.statusCode} - ${response.body}');
      if (response.statusCode == 200) {
        final body = jsonDecode(response.body);
        if (body['success'] == true && body['data'] != null) {
          return Map<String, dynamic>.from(body['data']);
        }
      }
    } catch (e) {
      debugPrint('💥 [DriverService] Lỗi loadToteIntoShipment: $e');
    }
    return null;
  }

  /// Fetch actual road navigation geometry from OSRM connecting all route stops sequentially (matching Web App)
  static Future<List<LatLng>> fetchRouteOSRM({
    required List<LatLng> stops,
  }) async {
    if (stops.length < 2) return stops;
    try {
      final coordsString = stops.map((p) => '${p.longitude},${p.latitude}').join(';');
      final urlStr = ApiConstants.osrmRoutingUrl(coordsString);

      debugPrint('🗺️ [OSRM API Mobile] Requesting direction: $urlStr');
      final response = await http.get(Uri.parse(urlStr)).timeout(const Duration(seconds: 6));

      if (response.statusCode == 200) {
        final body = jsonDecode(response.body);
        if (body['code'] == 'Ok' && body['routes'] != null && (body['routes'] as List).isNotEmpty) {
          final List rawCoords = body['routes'][0]['geometry']['coordinates'];
          final List<LatLng> decoded = rawCoords
              .map<LatLng>((c) => LatLng((c[1] as num).toDouble(), (c[0] as num).toDouble()))
              .toList();
          debugPrint('🗺️ [OSRM API Mobile] Decoded ${decoded.length} road polyline points');
          return decoded;
        }
      }
    } catch (e) {
      debugPrint('⚠️ [OSRM API Mobile] Exception: $e');
    }
    return [];
  }

  /// Fetch complete road polyline starting from driver current location to Stop 1, Stop 2, ... Stop N
  /// Uses Goong Maps API as primary road navigation engine, with OSRM / straight lines fallback.
  static Future<List<LatLng>> fetchFullSequentialRoute({
    required LatLng driverLocation,
    required List<LatLng> stopLatLngs,
  }) async {
    if (stopLatLngs.isEmpty) return [driverLocation];

    final List<LatLng> allWaypoints = [driverLocation, ...stopLatLngs];

    // Attempt 1: Goong Maps Direction API (PRIMARY ENGINE)
    try {
      final List<Future<List<LatLng>>> segmentFutures = [];
      for (int i = 0; i < allWaypoints.length - 1; i++) {
        segmentFutures.add(_fetchGoongSegment(allWaypoints[i], allWaypoints[i + 1]));
      }

      final List<List<LatLng>> segments = await Future.wait(segmentFutures);
      final List<LatLng> fullPolyline = [];
      for (final seg in segments) {
        if (seg.isNotEmpty) {
          if (fullPolyline.isNotEmpty) {
            fullPolyline.addAll(seg.skip(1));
          } else {
            fullPolyline.addAll(seg);
          }
        }
      }

      if (fullPolyline.length >= 2) {
        debugPrint('🗺️ [Goong API Primary] Successfully fetched ${fullPolyline.length} road polyline points across ${segments.length} segments!');
        return fullPolyline;
      }
    } catch (e) {
      debugPrint('⚠️ [Goong API Primary] Exception: $e');
    }

    // Attempt 2: OSRM fallback if Goong API failed
    try {
      final osrmPoints = await fetchRouteOSRM(stops: allWaypoints);
      if (osrmPoints.length >= 2) {
        debugPrint('🗺️ [OSRM Fallback] Successfully fetched full route with ${osrmPoints.length} points!');
        return osrmPoints;
      }
    } catch (e) {
      debugPrint('⚠️ [OSRM Fallback] Error: $e');
    }

    // Attempt 3: Straight lines fallback through all points (Driver -> Stop 1 -> Stop 2 -> ... -> Stop N)
    return allWaypoints;
  }

  /// Helper to fetch Goong Direction API between 2 coordinates (origin -> destination)
  static Future<List<LatLng>> _fetchGoongSegment(LatLng origin, LatLng destination) async {
    try {
      final String originStr = '${origin.latitude},${origin.longitude}';
      final String destStr = '${destination.latitude},${destination.longitude}';
      final String urlStr = 'https://rsapi.goong.io/Direction?origin=$originStr&destination=$destStr&vehicle=bike&api_key=$goongApiKey';

      final response = await http.get(Uri.parse(urlStr)).timeout(const Duration(seconds: 4));
      if (response.statusCode == 200) {
        final body = jsonDecode(response.body);
        if (body['routes'] != null && (body['routes'] as List).isNotEmpty) {
          final String polylineStr = body['routes'][0]['overview_polyline']['points'];
          final decoded = decodePolyline(polylineStr);
          if (decoded.isNotEmpty) return decoded;
        }
      }
    } catch (e) {
      debugPrint('⚠️ [Goong Segment API] Error: $e');
    }
    return [origin, destination];
  }

  /// Fetch actual road navigation geometry from Goong Maps Direction API
  static Future<List<LatLng>> fetchGoongRoutePolyline({
    required LatLng origin,
    required LatLng destination,
    List<LatLng>? waypoints,
  }) async {
    try {
      final String originStr = '${origin.latitude},${origin.longitude}';
      final String destStr = '${destination.latitude},${destination.longitude}';

      String waypointsStr = '';
      if (waypoints != null && waypoints.isNotEmpty) {
        // Take up to 5 waypoints to stay within API limit
        waypointsStr = waypoints.take(5).map((w) => '${w.latitude},${w.longitude}').join('|');
      }

      final String urlStr = waypointsStr.isNotEmpty
          ? 'https://rsapi.goong.io/Direction?origin=$originStr&destination=$destStr&waypoints=$waypointsStr&vehicle=bike&api_key=$goongApiKey'
          : 'https://rsapi.goong.io/Direction?origin=$originStr&destination=$destStr&vehicle=bike&api_key=$goongApiKey';

      debugPrint('🗺️ [Goong API] Requesting direction: $urlStr');
      final response = await http.get(Uri.parse(urlStr)).timeout(const Duration(seconds: 5));

      if (response.statusCode == 200) {
        final body = jsonDecode(response.body);
        if (body['routes'] != null && (body['routes'] as List).isNotEmpty) {
          final String polylineStr = body['routes'][0]['overview_polyline']['points'];
          final decoded = decodePolyline(polylineStr);
          debugPrint('🗺️ [Goong API] Decoded ${decoded.length} road polyline points');
          return decoded;
        }
      }
    } catch (e) {
      debugPrint('⚠️ [Goong API] Exception fetching direction: $e');
    }
    return [];
  }

  /// Pure Dart Google/Goong Polyline Decoder
  static List<LatLng> decodePolyline(String encoded) {
    List<LatLng> points = [];
    int index = 0, len = encoded.length;
    int lat = 0, lng = 0;

    while (index < len) {
      int b, shift = 0, result = 0;
      do {
        b = encoded.codeUnitAt(index++) - 63;
        result |= (b & 0x1f) << shift;
        shift += 5;
      } while (b >= 0x20);
      int dlat = ((result & 1) != 0 ? ~(result >> 1) : (result >> 1));
      lat += dlat;

      shift = 0;
      result = 0;
      do {
        b = encoded.codeUnitAt(index++) - 63;
        result |= (b & 0x1f) << shift;
        shift += 5;
      } while (b >= 0x20);
      int dlng = ((result & 1) != 0 ? ~(result >> 1) : (result >> 1));
      lng += dlng;

      points.add(LatLng(lat / 1E5, lng / 1E5));
    }
    return points;
  }

  /// Fetch turn-by-turn navigation steps from Goong Maps Direction API
  static Future<List<Map<String, String>>> fetchGoongNavigationSteps({
    required LatLng origin,
    required LatLng destination,
  }) async {
    try {
      final String originStr = '${origin.latitude},${origin.longitude}';
      final String destStr = '${destination.latitude},${destination.longitude}';
      final String urlStr =
          'https://rsapi.goong.io/Direction?origin=$originStr&destination=$destStr&vehicle=bike&api_key=$goongApiKey';

      final response = await http.get(Uri.parse(urlStr)).timeout(const Duration(seconds: 4));
      if (response.statusCode == 200) {
        final body = jsonDecode(response.body);
        if (body['routes'] != null && (body['routes'] as List).isNotEmpty) {
          final legs = body['routes'][0]['legs'];
          if (legs != null && (legs as List).isNotEmpty) {
            final steps = legs[0]['steps'];
            if (steps is List) {
              final List<Map<String, String>> result = [];
              for (final s in steps) {
                final rawHtml = s['html_instructions']?.toString() ?? '';
                final cleanText = rawHtml
                    .replaceAll(RegExp(r'<[^>]*>'), '')
                    .replaceAll('&nbsp;', ' ')
                    .trim();
                final distText = s['distance']?['text']?.toString() ?? '';
                final maneuver = s['maneuver']?.toString() ?? 'straight';
                if (cleanText.isNotEmpty) {
                  result.add({
                    'instruction': cleanText,
                    'distance': distText,
                    'maneuver': maneuver,
                  });
                }
              }
              if (result.isNotEmpty) return result;
            }
          }
        }
      }
    } catch (e) {
      debugPrint('⚠️ [Goong Steps API] Error: $e');
    }
    return [];
  }

  /// Fetch full RouteModel with coordinates, cumulative distances and structured steps from Goong Maps
  static Future<RouteModel?> fetchGoongRouteModel({
    required LatLng origin,
    required LatLng destination,
    double? heading,
  }) async {
    try {
      final String originStr = '${origin.latitude},${origin.longitude}';
      final String destStr = '${destination.latitude},${destination.longitude}';
      final String urlStr =
          'https://rsapi.goong.io/Direction?origin=$originStr&destination=$destStr&vehicle=bike&api_key=$goongApiKey';

      debugPrint('🗺️ [Goong RouteModel API] Requesting route: $urlStr');
      final response = await http.get(Uri.parse(urlStr)).timeout(const Duration(seconds: 6));
      if (response.statusCode == 200) {
        final body = jsonDecode(response.body);
        final route = PolylineCodec.parseGoongDirections(body);
        if (route.isNotEmpty) {
          debugPrint('🗺️ [Goong RouteModel] Fetched route: ${route.points.length} points, ${route.steps.length} steps, ${route.totalMeters.toStringAsFixed(0)}m');
          return route;
        }
      }
    } catch (e) {
      debugPrint('⚠️ [Goong RouteModel API] Error: $e');
    }
    return null;
  }

  /// Gửi báo cáo sự kiện vi phạm giao thông (thật hoặc mô phỏng) lên Backend & Web Monitoring
  static Future<bool> reportTrafficViolation({
    required String routeId,
    required String violationType,
    String severity = 'WARNING',
    double? recordedSpeedKmh,
    int? speedLimitKmh,
    required double latitude,
    required double longitude,
    String? cameraCode,
    String? addressText,
    String? description,
    bool isSimulated = false,
    DateTime? occurredAt,
  }) async {
    try {
      final token = await AuthService.getToken();
      if (token == null || token.isEmpty) return false;

      final response = await http
          .post(
            Uri.parse(ApiConstants.trafficViolations),
            headers: {
              'Content-Type': 'application/json',
              'Authorization': 'Bearer $token',
            },
            body: jsonEncode({
              'routeId': routeId,
              'violationType': violationType,
              'severity': severity,
              'recordedSpeedKmh': recordedSpeedKmh,
              'speedLimitKmh': speedLimitKmh,
              'latitude': latitude,
              'longitude': longitude,
              'cameraCode': cameraCode,
              'addressText': addressText,
              'description': description,
              'isSimulated': isSimulated,
              'occurredAt': (occurredAt ?? DateTime.now()).toIso8601String(),
            }),
          )
          .timeout(const Duration(seconds: 5));

      return response.statusCode == 200 || response.statusCode == 201;
    } catch (e) {
      debugPrint('⚠️ [DriverService] reportTrafficViolation error: $e');
      return false;
    }
  }
}
