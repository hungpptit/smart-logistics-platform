import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import '../core/constants/api_constants.dart';
import 'auth_service.dart';

class OrderService {
  /// Gọi API POST /api/v1/orders để tạo đơn hàng vận chuyển mới vào CSDL PostgreSQL
  static Future<Map<String, dynamic>> createOrder(Map<String, dynamic> orderData) async {
    try {
      final token = await AuthService.getToken();
      if (token == null || token.isEmpty) {
        return {
          'success': false,
          'message': 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.',
        };
      }

      final url = Uri.parse(ApiConstants.orders);
      debugPrint('📦 [OrderService] Đang gửi POST $url');

      final response = await http.post(
        url,
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer $token',
        },
        body: jsonEncode(orderData),
      );

      final body = jsonDecode(response.body);
      debugPrint('📦 [OrderService] Status: ${response.statusCode}');

      if (response.statusCode == 201 && body['success'] == true) {
        return {
          'success': true,
          'message': body['message'] ?? 'Tạo đơn hàng thành công!',
          'data': body['data'],
        };
      } else {
        if (response.statusCode == 401) {
          await AuthService.tryRefreshToken();
        }
        return {
          'success': false,
          'message': body['message'] ?? 'Không thể tạo đơn hàng (Lỗi ${response.statusCode})',
        };
      }
    } catch (e) {
      debugPrint('❌ [OrderService] Lỗi createOrder: $e');
      return {
        'success': false,
        'message': 'Lỗi kết nối đến máy chủ. Vui lòng kiểm tra mạng.',
      };
    }
  }

  /// Gọi API POST /api/v1/orders/calculate-pricing để tính cước phí ước tính
  static Future<Map<String, dynamic>> calculatePricing({
    required String serviceCode,
    required double distanceKm,
    required double totalWeightKg,
    bool isFragile = false,
    double codAmount = 0.0,
  }) async {
    try {
      final token = await AuthService.getToken();
      if (token == null || token.isEmpty) {
        return {
          'success': false,
          'message': 'Phiên đăng nhập đã hết hạn.',
        };
      }

      final url = Uri.parse(ApiConstants.calculatePricing);
      final response = await http.post(
        url,
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer $token',
        },
        body: jsonEncode({
          'serviceCode': serviceCode,
          'distanceKm': distanceKm,
          'totalWeightKg': totalWeightKg,
          'isFragile': isFragile,
          'codAmount': codAmount,
        }),
      );

      final body = jsonDecode(response.body);
      if (response.statusCode == 200 && body['success'] == true) {
        return {
          'success': true,
          'data': body['data'],
        };
      } else {
        return {
          'success': false,
          'message': body['message'] ?? 'Không thể tính toán cước phí.',
        };
      }
    } catch (e) {
      debugPrint('❌ [OrderService] Lỗi calculatePricing: $e');
      return {
        'success': false,
        'message': 'Không thể kết nối đến máy chủ.',
      };
    }
  }

  /// Gọi API GET /api/v1/orders để lấy danh sách đơn hàng thực tế của người dùng
  static Future<List<Map<String, dynamic>>> fetchOrders() async {
    try {
      final token = await AuthService.getToken();
      if (token == null || token.isEmpty) return [];

      final url = Uri.parse(ApiConstants.orders);
      final response = await http.get(
        url,
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer $token',
        },
      );

      if (response.statusCode == 200) {
        final body = jsonDecode(response.body);
        if (body['success'] == true && body['data'] != null) {
          return List<Map<String, dynamic>>.from(body['data']);
        }
      }
    } catch (e) {
      debugPrint('❌ [OrderService] Lỗi fetchOrders: $e');
    }
    return [];
  }

  /// Tra cứu thông tin công khai kèm GPS live và tọa độ bưu cục
  static Future<Map<String, dynamic>?> fetchPublicTracking(String code) async {
    try {
      final url = Uri.parse(ApiConstants.publicTracking(code.trim()));
      final response = await http.get(
        url,
        headers: const {'Content-Type': 'application/json'},
      ).timeout(const Duration(seconds: 6));

      final body = jsonDecode(response.body);
      if (response.statusCode == 200 && body['success'] == true && body['data'] != null) {
        return Map<String, dynamic>.from(body['data']);
      }
    } catch (e) {
      debugPrint('⚠️ [OrderService] Lỗi fetchPublicTracking: $e');
    }
    return null;
  }

  /// Tra cứu nhanh thông tin đơn hàng theo mã vận đơn thật (kết hợp public tracking cho liveGps & bưu cục)
  static Future<Map<String, dynamic>?> trackOrder(String code) async {
    final cleanCode = code.trim().toUpperCase();
    Map<String, dynamic>? privateOrder;
    Map<String, dynamic>? publicOrder;

    final results = await Future.wait<Map<String, dynamic>?>([
      () async {
        try {
          final token = await AuthService.getToken();
          if (token == null || token.isEmpty) return null;

          final url = Uri.parse(ApiConstants.orderByCode(cleanCode));
          debugPrint('📦 [OrderService] Đang gửi GET $url');

          final response = await http.get(
            url,
            headers: {
              'Content-Type': 'application/json',
              'Authorization': 'Bearer $token',
            },
          ).timeout(const Duration(seconds: 6));

          final body = jsonDecode(response.body);
          if (response.statusCode == 200 && body['success'] == true && body['data'] != null) {
            return Map<String, dynamic>.from(body['data']);
          }
        } catch (e) {
          debugPrint('❌ [OrderService] Lỗi trackOrder: $e');
        }
        return null;
      }(),
      fetchPublicTracking(cleanCode),
    ]);

    privateOrder = results[0];
    publicOrder = results[1];

    if (privateOrder != null) {
      if (publicOrder != null) {
        privateOrder['publicTracking'] = publicOrder;
        privateOrder['liveGps'] ??= publicOrder['liveGps'];
        privateOrder['coordinates'] ??= publicOrder['coordinates'];
        privateOrder['driverName'] ??= publicOrder['driverName'];
        privateOrder['vehiclePlate'] ??= publicOrder['vehiclePlate'];
        if ((privateOrder['routeChecklist'] is! List ||
                (privateOrder['routeChecklist'] as List).isEmpty) &&
            publicOrder['routeChecklist'] is List) {
          privateOrder['routeChecklist'] = publicOrder['routeChecklist'];
        }
      }
      return privateOrder;
    }

    // Fallback cho trường hợp người nhận tra cứu đơn không thuộc customerId của mình
    if (publicOrder != null) {
      final coords = publicOrder['coordinates'] is Map
          ? Map<String, dynamic>.from(publicOrder['coordinates'])
          : <String, dynamic>{};
      final senderCoord = coords['sender'] is Map ? Map<String, dynamic>.from(coords['sender']) : null;
      final receiverCoord = coords['receiver'] is Map ? Map<String, dynamic>.from(coords['receiver']) : null;
      final originFacCoord = coords['originFacility'] is Map ? Map<String, dynamic>.from(coords['originFacility']) : null;
      final destFacCoord = coords['destFacility'] is Map ? Map<String, dynamic>.from(coords['destFacility']) : null;

      return {
        'orderCode': publicOrder['code'] ?? cleanCode,
        'status': publicOrder['status'] ?? 'CREATED',
        'pickupType': publicOrder['pickupType'] ?? 'PICKUP',
        'pickupAddressText': publicOrder['senderAddress'] ?? '',
        'deliveryAddressText': publicOrder['receiverAddress'] ?? 'Chưa xác định',
        'pickupLatitude': senderCoord?['lat'],
        'pickupLongitude': senderCoord?['lng'],
        'deliveryLatitude': receiverCoord?['lat'],
        'deliveryLongitude': receiverCoord?['lng'],
        'originFacility': originFacCoord != null
            ? {
                'facilityName': publicOrder['originFacilityName'] ?? originFacCoord['name'],
                'facilityCode': originFacCoord['code'],
                'address': {
                  'addressLine1': publicOrder['originFacilityAddress'] ?? originFacCoord['address'] ?? '',
                  'latitude': originFacCoord['lat'],
                  'longitude': originFacCoord['lng'],
                },
              }
            : null,
        'destinationFacility': destFacCoord != null
            ? {
                'facilityName': publicOrder['destinationFacilityName'] ?? destFacCoord['name'],
                'facilityCode': destFacCoord['code'],
                'address': {
                  'addressLine1': publicOrder['destinationFacilityAddress'] ?? destFacCoord['address'] ?? '',
                  'latitude': destFacCoord['lat'],
                  'longitude': destFacCoord['lng'],
                },
              }
            : null,
        'routeChecklist': publicOrder['routeChecklist'] ?? const [],
        'statusHistory': const [],
        'publicTimeline': publicOrder['timeline'] ?? const [],
        'publicTracking': publicOrder,
        'liveGps': publicOrder['liveGps'],
        'coordinates': coords,
        'driverName': publicOrder['driverName'],
        'vehiclePlate': publicOrder['vehiclePlate'],
      };
    }

    return null;
  }

  /// Lấy thông tin chi tiết một đơn hàng theo ID
  static Future<Map<String, dynamic>?> fetchOrderDetail(String id) async {
    try {
      final token = await AuthService.getToken();
      if (token == null || token.isEmpty) return null;

      final url = Uri.parse(ApiConstants.orderDetail(id));
      final response = await http.get(
        url,
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer $token',
        },
      );

      if (response.statusCode == 200) {
        final body = jsonDecode(response.body);
        if (body['success'] == true && body['data'] != null) {
          return Map<String, dynamic>.from(body['data']);
        }
      }
    } catch (e) {
      debugPrint('❌ [OrderService] Lỗi fetchOrderDetail: $e');
    }
    return null;
  }

  /// Gọi API PUT /orders/:id để chỉnh sửa đơn hàng khi còn ở trạng thái CREATED
  static Future<Map<String, dynamic>> updateOrder(
    String orderId,
    Map<String, dynamic> payload,
  ) async {
    try {
      final token = await AuthService.getToken();
      if (token == null || token.isEmpty) {
        return {
          'success': false,
          'message': 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.',
        };
      }

      final url = Uri.parse(ApiConstants.orderDetail(orderId));
      debugPrint('📦 [OrderService] Đang gửi PUT $url');

      final response = await http.put(
        url,
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer $token',
        },
        body: jsonEncode(payload),
      );

      final body = jsonDecode(response.body);
      if (response.statusCode == 200 && body['success'] == true) {
        return {
          'success': true,
          'data': body['data'],
          'message': body['message'] ?? 'Cập nhật thông tin đơn hàng thành công!',
        };
      } else {
        return {
          'success': false,
          'message': body['message'] ?? 'Không thể cập nhật đơn hàng.',
        };
      }
    } catch (e) {
      debugPrint('❌ [OrderService] Lỗi updateOrder: $e');
      return {
        'success': false,
        'message': 'Lỗi kết nối máy chủ.',
      };
    }
  }

  /// Gọi API POST /orders/:id/cancel để khách hàng chủ động hủy đơn
  static Future<Map<String, dynamic>> cancelOrder(String orderId) async {
    try {
      final token = await AuthService.getToken();
      if (token == null || token.isEmpty) {
        return {
          'success': false,
          'message': 'Phiên đăng nhập đã hết hạn.',
        };
      }

      final url = Uri.parse(ApiConstants.cancelOrder(orderId));
      debugPrint('📦 [OrderService] Đang gửi POST $url');

      final response = await http.post(
        url,
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer $token',
        },
      );

      final body = jsonDecode(response.body);
      if (response.statusCode == 200 && body['success'] == true) {
        return {
          'success': true,
          'message': body['message'] ?? 'Hủy đơn hàng thành công!',
        };
      } else {
        return {
          'success': false,
          'message': body['message'] ?? 'Không thể hủy đơn hàng.',
        };
      }
    } catch (e) {
      debugPrint('❌ [OrderService] Lỗi cancelOrder: $e');
      return {
        'success': false,
        'message': 'Lỗi kết nối máy chủ.',
      };
    }
  }

  /// Gọi API PUT /orders/:id/status để cập nhật trạng thái đơn hàng (ví dụ: READY_FOR_PICKUP)
  static Future<Map<String, dynamic>> updateOrderStatus(String orderId, String status) async {
    try {
      final token = await AuthService.getToken();
      if (token == null || token.isEmpty) {
        return {
          'success': false,
          'message': 'Phiên đăng nhập đã hết hạn.',
        };
      }

      final url = Uri.parse(ApiConstants.orderStatus(orderId));
      debugPrint('📦 [OrderService] Đang gửi PUT $url ($status)');

      final response = await http.put(
        url,
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer $token',
        },
        body: jsonEncode({
          'status': status,
          'reason': 'Xác nhận sẵn sàng lấy hàng'
        }),
      );

      final body = jsonDecode(response.body);
      if (response.statusCode == 200 && body['success'] == true) {
        return {
          'success': true,
          'message': body['message'] ?? 'Cập nhật trạng thái thành công!',
        };
      } else {
        return {
          'success': false,
          'message': body['message'] ?? 'Không thể cập nhật trạng thái.',
        };
      }
    } catch (e) {
      debugPrint('❌ [OrderService] Lỗi updateOrderStatus: $e');
      return {
        'success': false,
        'message': 'Lỗi kết nối máy chủ.',
      };
    }
  }
}
