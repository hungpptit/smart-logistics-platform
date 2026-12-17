import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:latlong2/latlong.dart';
import '../core/constants/api_constants.dart';
import '../navigation/polyline_codec.dart';
import '../navigation/route_model.dart';
import 'auth_service.dart';

/// Structured response for POST /shipments/load-tote preserving server Vietnamese messages,
/// error codes (HTTP 400/409/422), optional details, load metrics, warnings, and loading order hints.
class ToteLoadResult {
  final bool success;
  final int? statusCode;
  final String? errorCode;
  final String message;
  final String? details;
  final bool isNetworkOrTimeout;
  final Map<String, dynamic>? data;

  const ToteLoadResult({
    required this.success,
    required this.message,
    this.details,
    this.statusCode,
    this.errorCode,
    this.isNetworkOrTimeout = false,
    this.data,
  });

  static String extractShortCode(String rawCode) {
    final clean = rawCode.trim();
    final match = RegExp(r'-(DL|DV|TH)-(\d{3,})$', caseSensitive: false).firstMatch(clean);
    if (match != null) {
      return '${match.group(1)!.toUpperCase()}-${match.group(2)!}';
    }
    return clean;
  }

  String get shortCode {
    final fromServer = data?['shortCode']?.toString().trim() ?? '';
    if (fromServer.isNotEmpty) return fromServer;
    final raw = data?['toteCode']?.toString().trim() ?? '';
    return raw.isNotEmpty ? extractShortCode(raw) : '';
  }
  String get toteCode => data?['toteCode']?.toString() ?? '';
  String get storageType => (data?['storageType']?.toString() ?? 'NORMAL').toUpperCase();
  String get storageTypeLabel => data?['storageTypeLabel']?.toString() ?? 'Thường';
  String get routeId => data?['routeId']?.toString() ?? '';
  String get routeCode => data?['routeCode']?.toString() ?? '';
  bool get consolidatedAdded => data?['consolidatedAdded'] == true;
  String get intermediateFacilityName => data?['intermediateFacilityName']?.toString() ?? '';

  Map<String, dynamic>? get loadMetrics {
    final raw = data?['loadMetrics'];
    return raw is Map ? Map<String, dynamic>.from(raw) : null;
  }

  List<String> get warnings {
    final raw = data?['warnings'];
    if (raw is List) {
      return raw.map((e) => e.toString()).where((s) => s.trim().isNotEmpty).toList();
    }
    return const [];
  }

  List<Map<String, dynamic>> get suggestedLoadingOrder {
    final raw = data?['suggestedLoadingOrder'];
    if (raw is List) {
      return raw.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList();
    }
    return const [];
  }
}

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
    double? actualExpressReturnCollected,
    String? expressReturnCollectionNote,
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
      actualExpressReturnCollected: actualExpressReturnCollected,
      expressReturnCollectionNote: expressReturnCollectionNote,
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
    double? actualExpressReturnCollected,
    String? expressReturnCollectionNote,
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
        'actualExpressReturnCollected': ?actualExpressReturnCollected,
        if (expressReturnCollectionNote != null && expressReturnCollectionNote.trim().isNotEmpty)
          'expressReturnCollectionNote': expressReturnCollectionNote.trim(),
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

  /// Tài xế B quét mã đơn/kiện để nhận bàn giao ngoài đường từ tài xế A (EXPRESS)
  static Future<({bool success, String message})> confirmExpressHandoffScan({
    required String routeId,
    required String orderCode,
    double? latitude,
    double? longitude,
  }) async {
    try {
      final token = await AuthService.getToken();
      if (token == null || token.isEmpty) {
        return (success: false, message: 'Phiên đăng nhập đã hết hạn');
      }
      final url = Uri.parse(ApiConstants.routeExpressHandoffScan(routeId));
      final response = await http
          .post(
            url,
            headers: {
              'Content-Type': 'application/json',
              'Authorization': 'Bearer $token',
              'ngrok-skip-browser-warning': 'true',
            },
            body: jsonEncode({
              'orderCode': orderCode,
              'latitude': ?latitude,
              'longitude': ?longitude,
            }),
          )
          .timeout(const Duration(seconds: 20));
      Map<String, dynamic>? body;
      try {
        final decoded = jsonDecode(response.body);
        if (decoded is Map) body = Map<String, dynamic>.from(decoded);
      } catch (_) {}

      final ok = response.statusCode >= 200 && response.statusCode < 300;
      return (
        success: ok,
        message: body?['message']?.toString() ??
            (ok ? 'Đã nhận bàn giao đơn thành công!' : 'Không thể xác nhận nhận bàn giao (${response.statusCode})'),
      );
    } catch (e) {
      debugPrint('💥 [DriverService] Lỗi confirmExpressHandoffScan: $e');
      return (success: false, message: 'Không thể kết nối máy chủ để xác nhận bàn giao');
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

  /// Load Tote Bag into Shipment (POST /shipments/load-tote).
  /// Returns structured [ToteLoadResult] preserving exact server Vietnamese message & errorCode.
  static Future<ToteLoadResult> loadToteIntoShipment(String toteCode) async {
    final shortFallback = ToteLoadResult.extractShortCode(toteCode);
    return _postToteAction(
      urlString: ApiConstants.loadTote,
      payload: {'toteCode': toteCode},
      defaultSuccessMessage: 'Đã bốc sọt $shortFallback lên xe.',
      logLabel: 'loadToteIntoShipment ($toteCode)',
    );
  }

  /// Unload a mistakenly scanned Tote Bag from an un-dispatched Shipment (POST /shipments/unload-tote).
  static Future<ToteLoadResult> unloadToteFromShipment(
    String toteCode, {
    String? shipmentId,
  }) async {
    final shortFallback = ToteLoadResult.extractShortCode(toteCode);
    return _postToteAction(
      urlString: ApiConstants.unloadTote,
      payload: {
        'toteCode': toteCode,
        if (shipmentId != null && shipmentId.trim().isNotEmpty) 'shipmentId': shipmentId.trim(),
      },
      defaultSuccessMessage: 'Đã gỡ sọt $shortFallback khỏi xe.',
      logLabel: 'unloadToteFromShipment ($toteCode)',
    );
  }

  static Future<ToteLoadResult> _postToteAction({
    required String urlString,
    required Map<String, dynamic> payload,
    required String defaultSuccessMessage,
    required String logLabel,
  }) async {
    try {
      final token = await AuthService.getToken();
      if (token == null || token.isEmpty) {
        return const ToteLoadResult(
          success: false,
          statusCode: 401,
          errorCode: 'UNAUTHORIZED',
          message: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.',
        );
      }

      final url = Uri.parse(urlString);
      final response = await http
          .post(
            url,
            headers: {
              'Content-Type': 'application/json',
              'Authorization': 'Bearer $token',
              'ngrok-skip-browser-warning': 'true',
            },
            body: jsonEncode(payload),
          )
          .timeout(const Duration(seconds: 12));

      debugPrint('📡 [DriverService] $logLabel: ${response.statusCode} - ${response.body}');

      Map<String, dynamic>? body;
      try {
        final decoded = jsonDecode(response.body);
        if (decoded is Map) {
          body = Map<String, dynamic>.from(decoded);
        }
      } catch (_) {
        body = null;
      }

      final serverMessage = body?['message']?.toString().trim();
      final serverErrorCode = body?['errorCode']?.toString().trim();
      final serverDetails = body?['details']?.toString().trim();

      if (response.statusCode == 200 && body?['success'] == true) {
        final rawData = body?['data'];
        final dataMap = rawData is Map ? Map<String, dynamic>.from(rawData) : <String, dynamic>{};
        return ToteLoadResult(
          success: true,
          statusCode: response.statusCode,
          message: (serverMessage != null && serverMessage.isNotEmpty)
              ? serverMessage
              : defaultSuccessMessage,
          details: (serverDetails != null && serverDetails.isNotEmpty) ? serverDetails : null,
          data: dataMap,
        );
      }

      // Preserve exact HTTP 400/409/422 server Vietnamese message, details & errorCode (errorCode stays in logs/model only)
      return ToteLoadResult(
        success: false,
        statusCode: response.statusCode,
        errorCode: (serverErrorCode != null && serverErrorCode.isNotEmpty)
            ? serverErrorCode
            : 'HTTP_${response.statusCode}',
        message: (serverMessage != null && serverMessage.isNotEmpty)
            ? serverMessage
            : 'Đã có lỗi xảy ra. Vui lòng thử lại hoặc báo quản lý kho.',
        details: (serverDetails != null && serverDetails.isNotEmpty) ? serverDetails : null,
        data: body?['data'] is Map ? Map<String, dynamic>.from(body!['data']) : null,
      );
    } on TimeoutException {
      debugPrint('⏱️ [DriverService] Timeout $logLabel');
      return const ToteLoadResult(
        success: false,
        errorCode: 'TIMEOUT',
        isNetworkOrTimeout: true,
        message: 'Không kết nối được máy chủ. Kiểm tra mạng và thử lại.',
      );
    } on SocketException {
      debugPrint('📵 [DriverService] SocketException $logLabel');
      return const ToteLoadResult(
        success: false,
        errorCode: 'NETWORK_ERROR',
        isNetworkOrTimeout: true,
        message: 'Không kết nối được máy chủ. Kiểm tra mạng và thử lại.',
      );
    } on http.ClientException {
      debugPrint('📵 [DriverService] ClientException $logLabel');
      return const ToteLoadResult(
        success: false,
        errorCode: 'NETWORK_ERROR',
        isNetworkOrTimeout: true,
        message: 'Không kết nối được máy chủ. Kiểm tra mạng và thử lại.',
      );
    } catch (e) {
      debugPrint('💥 [DriverService] Lỗi $logLabel: $e');
      return const ToteLoadResult(
        success: false,
        errorCode: 'CLIENT_ERROR',
        message: 'Đã có lỗi xảy ra. Vui lòng thử lại hoặc báo quản lý kho.',
      );
    }
  }

  /// Fetch truck load summary (GET /shipments/:idOrCode/load-summary)
  static Future<Map<String, dynamic>?> fetchShipmentLoadSummary(String shipmentIdOrCode) async {
    try {
      final clean = shipmentIdOrCode.trim();
      if (clean.isEmpty) return null;
      final token = await AuthService.getToken();
      if (token == null || token.isEmpty) return null;

      final url = Uri.parse(ApiConstants.shipmentLoadSummary(clean));
      final response = await http
          .get(
            url,
            headers: {
              'Content-Type': 'application/json',
              'Authorization': 'Bearer $token',
              'ngrok-skip-browser-warning': 'true',
            },
          )
          .timeout(const Duration(seconds: 8));

      if (response.statusCode == 200) {
        final body = jsonDecode(response.body);
        if (body is Map && body['success'] == true && body['data'] is Map) {
          return Map<String, dynamic>.from(body['data']);
        }
      }
    } catch (e) {
      debugPrint('⚠️ [DriverService] Lỗi fetchShipmentLoadSummary: $e');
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

  /// Xây dựng polyline nối tiếp qua nhiều chặng đường thật:
  /// - Gọi primary theo nhóm nhỏ ([maxConcurrentPrimary]) tránh làm tràn QPS dẫn tới HTTP 429.
  /// - Dừng gọi primary ngay khi gặp rate-limit (429) và vá đúng các chặng thiếu bằng [fetchFallbackRoute] (OSRM).
  /// - Nếu mọi chặng primary đều lỗi, gọi [fetchFallbackRoute] 1 lần duy nhất cho toàn chuỗi waypoint.
  @visibleForTesting
  static Future<List<LatLng>> buildSequentialRoadRoute({
    required List<LatLng> waypoints,
    required Future<({List<LatLng>? points, bool rateLimited})> Function(LatLng origin, LatLng destination)
        fetchPrimarySegment,
    required Future<List<LatLng>> Function(List<LatLng> stops) fetchFallbackRoute,
    int maxConcurrentPrimary = 2,
  }) async {
    if (waypoints.length < 2) return List<LatLng>.from(waypoints);

    final int segCount = waypoints.length - 1;
    final List<List<LatLng>?> primarySegments = List<List<LatLng>?>.filled(segCount, null);
    bool rateLimited = false;
    final int batchSize = maxConcurrentPrimary < 1 ? 1 : maxConcurrentPrimary;

    for (int start = 0; start < segCount && !rateLimited; start += batchSize) {
      final int end = (start + batchSize > segCount) ? segCount : start + batchSize;
      final futures = <Future<({int idx, List<LatLng>? points, bool rateLimited})>>[];
      for (int i = start; i < end; i++) {
        futures.add(() async {
          final res = await fetchPrimarySegment(waypoints[i], waypoints[i + 1]);
          return (idx: i, points: res.points, rateLimited: res.rateLimited);
        }());
      }
      final results = await Future.wait(futures);
      for (final r in results) {
        if (r.rateLimited) rateLimited = true;
        if (r.points != null && r.points!.length >= 2) {
          primarySegments[r.idx] = r.points;
        }
      }
    }

    // Nếu mọi chặng primary đều thất bại (vd. Goong 429 hết quota), lấy trọn tuyến 1 lần qua OSRM
    if (primarySegments.every((s) => s == null)) {
      try {
        final fallbackAll = await fetchFallbackRoute(waypoints);
        if (fallbackAll.length >= 2) {
          return fallbackAll;
        }
      } catch (e) {
        debugPrint('⚠️ [Fallback Full Route] Error: $e');
      }
      return List<LatLng>.from(waypoints);
    }

    // Ghép các chặng primary thành công; riêng khoảng trống (chặng bị 429/lỗi) vá bằng OSRM thay vì nối chim bay
    final List<LatLng> fullPolyline = [];
    void appendSegment(List<LatLng> seg) {
      if (seg.isEmpty) return;
      if (fullPolyline.isNotEmpty) {
        final last = fullPolyline.last;
        final first = seg.first;
        final bool samePoint =
            (last.latitude - first.latitude).abs() < 1e-6 &&
            (last.longitude - first.longitude).abs() < 1e-6;
        fullPolyline.addAll(samePoint ? seg.skip(1) : seg);
      } else {
        fullPolyline.addAll(seg);
      }
    }

    int idx = 0;
    while (idx < segCount) {
      final seg = primarySegments[idx];
      if (seg != null) {
        appendSegment(seg);
        idx++;
        continue;
      }

      final int gapStart = idx;
      while (idx < segCount && primarySegments[idx] == null) {
        idx++;
      }
      final int gapEnd = idx; // inclusive stop index = gapEnd
      final gapWaypoints = waypoints.sublist(gapStart, gapEnd + 1);
      List<LatLng> gapPoints = [];
      try {
        gapPoints = await fetchFallbackRoute(gapWaypoints);
      } catch (e) {
        debugPrint('⚠️ [Fallback Gap Route $gapStart..$gapEnd] Error: $e');
      }
      appendSegment(gapPoints.length >= 2 ? gapPoints : gapWaypoints);
    }

    return fullPolyline.length >= 2 ? fullPolyline : List<LatLng>.from(waypoints);
  }

  /// Fetch complete road polyline starting from driver current location to Stop 1, Stop 2, ... Stop N
  /// Uses Goong Maps API as primary road navigation engine, with seamless OSRM per-gap / full fallback (no straight-line breaks on 429).
  static Future<List<LatLng>> fetchFullSequentialRoute({
    required LatLng driverLocation,
    required List<LatLng> stopLatLngs,
  }) async {
    if (stopLatLngs.isEmpty) return [driverLocation];

    final List<LatLng> allWaypoints = [driverLocation, ...stopLatLngs];
    final result = await buildSequentialRoadRoute(
      waypoints: allWaypoints,
      fetchPrimarySegment: _fetchGoongSegmentRaw,
      fetchFallbackRoute: (stops) => fetchRouteOSRM(stops: stops),
      maxConcurrentPrimary: 2,
    );
    debugPrint('🗺️ [SequentialRoute] Built ${result.length} road polyline points across ${allWaypoints.length - 1} legs');
    return result;
  }

  /// Helper to fetch Goong Direction API between 2 coordinates (returns null on error/429 instead of straight line)
  static Future<({List<LatLng>? points, bool rateLimited})> _fetchGoongSegmentRaw(
    LatLng origin,
    LatLng destination,
  ) async {
    try {
      final String originStr = '${origin.latitude},${origin.longitude}';
      final String destStr = '${destination.latitude},${destination.longitude}';
      final String urlStr =
          'https://rsapi.goong.io/Direction?origin=$originStr&destination=$destStr&vehicle=bike&api_key=$goongApiKey';

      final response = await http.get(Uri.parse(urlStr)).timeout(const Duration(milliseconds: 2500));
      if (response.statusCode == 429) {
        debugPrint('⚠️ [Goong Segment API] 429 Rate Limit -> chuyển sang OSRM fallback.');
        return (points: null, rateLimited: true);
      }
      if (response.statusCode == 200) {
        final body = jsonDecode(response.body);
        if (body['routes'] != null && (body['routes'] as List).isNotEmpty) {
          final String polylineStr = body['routes'][0]['overview_polyline']['points'];
          final decoded = decodePolyline(polylineStr);
          if (decoded.length >= 2) {
            return (points: decoded, rateLimited: false);
          }
        }
      } else {
        debugPrint('⚠️ [Goong Segment API] HTTP ${response.statusCode}');
      }
    } catch (e) {
      debugPrint('⚠️ [Goong Segment API] Error: $e');
    }
    return (points: null, rateLimited: false);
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

  /// Parse OSRM Directions (`overview=full&geometries=geojson&steps=true`) thành [RouteModel]
  /// phục vụ fallback mượt mà khi Goong API hết quota / rate-limit (429).
  static RouteModel parseOsrmDirections(Map<String, dynamic> json) {
    if (json['code'] != 'Ok') {
      return RouteModel(points: [], cumDist: [], steps: []);
    }
    final routes = json['routes'] as List?;
    if (routes == null || routes.isEmpty) {
      return RouteModel(points: [], cumDist: [], steps: []);
    }

    final firstRoute = routes[0] as Map<String, dynamic>;
    final rawCoords = firstRoute['geometry']?['coordinates'] as List?;
    if (rawCoords == null || rawCoords.length < 2) {
      return RouteModel(points: [], cumDist: [], steps: []);
    }

    final points = rawCoords
        .map<LatLng>((c) => LatLng((c[1] as num).toDouble(), (c[0] as num).toDouble()))
        .toList();
    final cumDist = PolylineCodec.computeCumulativeDistances(points);

    final List<NavStep> parsedSteps = [];
    final legs = firstRoute['legs'] as List?;
    if (legs != null && legs.isNotEmpty) {
      final steps = (legs[0] as Map<String, dynamic>)['steps'] as List? ?? const [];
      double progress = 0.0;
      for (int i = 0; i < steps.length; i++) {
        final s = steps[i] as Map<String, dynamic>;
        final double dist = (s['distance'] as num?)?.toDouble() ?? 0.0;
        final int dur = (s['duration'] as num?)?.round() ?? 0;
        final String roadName = (s['name']?.toString() ?? '').trim();
        final maneuverMap = s['maneuver'] as Map<String, dynamic>? ?? const {};
        final String type = (maneuverMap['type']?.toString() ?? 'straight').toLowerCase();
        final String modifier = (maneuverMap['modifier']?.toString() ?? '').toLowerCase();
        final loc = maneuverMap['location'] as List?;
        final LatLng stepLoc = (loc != null && loc.length >= 2)
            ? LatLng((loc[1] as num).toDouble(), (loc[0] as num).toDouble())
            : (points.isNotEmpty ? points.first : const LatLng(0, 0));

        final String maneuver = _normalizeOsrmManeuver(type, modifier);
        final String instruction = _formatOsrmVietnameseInstruction(type, modifier, roadName);

        final stepCoords = s['geometry']?['coordinates'] as List?;
        final LatLng endLoc = (stepCoords != null && stepCoords.isNotEmpty)
            ? LatLng(
                ((stepCoords.last as List)[1] as num).toDouble(),
                ((stepCoords.last as List)[0] as num).toDouble(),
              )
            : stepLoc;

        parsedSteps.add(
          NavStep(
            index: i,
            instruction: instruction,
            maneuver: maneuver,
            startDist: progress,
            endDist: progress + dist,
            startLocation: stepLoc,
            endLocation: endLoc,
            distanceText: dist >= 1000
                ? '${(dist / 1000).toStringAsFixed(1)} km'
                : '${dist.round()} m',
            durationSeconds: dur,
          ),
        );
        progress += dist;
      }
    }

    if (parsedSteps.isEmpty) {
      parsedSteps.add(
        NavStep(
          index: 0,
          instruction: 'Đi theo lộ trình đã vạch trên bản đồ',
          maneuver: 'straight',
          startDist: 0.0,
          endDist: cumDist.isNotEmpty ? cumDist.last : 0.0,
          startLocation: points.first,
          endLocation: points.last,
        ),
      );
    }

    return RouteModel(
      points: points,
      cumDist: cumDist,
      steps: parsedSteps,
    );
  }

  static String _normalizeOsrmManeuver(String type, String modifier) {
    if (modifier.contains('uturn') || type == 'uturn') return 'uturn-left';
    if (modifier.contains('left')) return 'turn-left';
    if (modifier.contains('right')) return 'turn-right';
    return 'straight';
  }

  static String _formatOsrmVietnameseInstruction(String type, String modifier, String roadName) {
    final String streetSuffix = roadName.isNotEmpty ? ' vào $roadName' : '';
    if (type == 'arrive') return 'Đã đến điểm dừng$streetSuffix';
    if (type == 'depart') {
      return roadName.isNotEmpty ? 'Bắt đầu đi theo $roadName' : 'Bắt đầu di chuyển theo lộ trình';
    }
    if (modifier.contains('uturn')) return 'Quay đầu xe$streetSuffix';
    if (modifier.contains('slight left')) return 'Chếch sang trái$streetSuffix';
    if (modifier.contains('slight right')) return 'Chếch sang phải$streetSuffix';
    if (modifier.contains('left')) return 'Rẽ trái$streetSuffix';
    if (modifier.contains('right')) return 'Rẽ phải$streetSuffix';
    if (type == 'roundabout' || type == 'rotary') return 'Đi qua vòng xoay$streetSuffix';
    return roadName.isNotEmpty ? 'Đi thẳng theo $roadName' : 'Tiếp tục đi thẳng';
  }

  /// Fetch full RouteModel with coordinates, cumulative distances and structured steps from Goong Maps
  /// Tự động fallback sang OSRM (kèm steps chỉ đường theo mặt đường thật) nếu Goong trả 429/lỗi.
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
      final response = await http.get(Uri.parse(urlStr)).timeout(const Duration(seconds: 4));
      if (response.statusCode == 200) {
        final body = jsonDecode(response.body);
        final route = PolylineCodec.parseGoongDirections(body);
        if (route.isNotEmpty) {
          debugPrint('🗺️ [Goong RouteModel] Fetched route: ${route.points.length} points, ${route.steps.length} steps, ${route.totalMeters.toStringAsFixed(0)}m');
          return route;
        }
      } else {
        debugPrint('⚠️ [Goong RouteModel API] HTTP ${response.statusCode}, chuyển sang OSRM fallback...');
      }
    } catch (e) {
      debugPrint('⚠️ [Goong RouteModel API] Error: $e');
    }

    // Fallback sang OSRM có kèm steps theo mặt đường thật (tránh vẽ đường chim bay)
    try {
      final String coords = '${origin.longitude},${origin.latitude};${destination.longitude},${destination.latitude}';
      final String osrmUrl =
          'https://router.project-osrm.org/route/v1/driving/$coords?overview=full&geometries=geojson&steps=true';
      final response = await http.get(Uri.parse(osrmUrl)).timeout(const Duration(seconds: 6));
      if (response.statusCode == 200) {
        final body = jsonDecode(response.body) as Map<String, dynamic>;
        final osrmRoute = parseOsrmDirections(body);
        if (osrmRoute.isNotEmpty) {
          debugPrint('🗺️ [OSRM RouteModel Fallback] Fetched route: ${osrmRoute.points.length} points, ${osrmRoute.steps.length} steps');
          return osrmRoute;
        }
      }
    } catch (e) {
      debugPrint('⚠️ [OSRM RouteModel Fallback] Error: $e');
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
