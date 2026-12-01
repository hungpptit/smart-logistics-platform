import 'dart:async';
import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import '../core/constants/api_constants.dart';
import 'auth_service.dart';

class CustomerChatService {
  static Map<String, dynamic>? _tryDecodeMap(String body) {
    if (body.trim().isEmpty) return null;
    try {
      final decoded = jsonDecode(body);
      if (decoded is Map<String, dynamic>) return decoded;
      if (decoded is Map) {
        return decoded.map((k, v) => MapEntry(k.toString(), v));
      }
    } catch (_) {}
    return null;
  }

  static Future<http.Response> _sendAuthorizedRequest(
    Future<http.Response> Function(String token) requestFn,
  ) async {
    final token = await AuthService.getToken();
    if (token == null || token.isEmpty) {
      throw const _MissingAuthException();
    }

    var response = await requestFn(token);
    if (response.statusCode == 401) {
      final refreshed = await AuthService.tryRefreshToken();
      if (refreshed != null && refreshed.isNotEmpty) {
        response = await requestFn(refreshed);
      }
    }
    return response;
  }

  static Map<String, dynamic> _mapErrorResponse(http.Response response, String fallbackMessage) {
    final decoded = _tryDecodeMap(response.body);
    String message = decoded?['message']?.toString() ?? fallbackMessage;
    if (response.statusCode == 401) {
      message = 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.';
    } else if (response.statusCode == 403) {
      message = decoded?['message']?.toString() ?? 'Tài khoản không có quyền sử dụng Trợ lý Khách hàng.';
    }
    return {
      'success': false,
      'statusCode': response.statusCode,
      'message': message,
    };
  }

  /// Nạp lịch sử hội thoại gần nhất của Khách hàng
  static Future<Map<String, dynamic>> getActiveMessages() async {
    try {
      final response = await _sendAuthorizedRequest(
        (token) => http
            .get(
              Uri.parse(ApiConstants.customerChatActive),
              headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer $token',
              },
            )
            .timeout(const Duration(seconds: 12)),
      );

      final decoded = _tryDecodeMap(response.body);
      if (response.statusCode == 200 && decoded?['success'] == true) {
        final data = decoded?['data'];
        return {
          'success': true,
          'conversationId': data?['conversationId'] ?? data?['id'],
          'status': data?['status'] ?? 'ACTIVE',
          'isClosed': data?['isClosed'] == true || data?['status'] == 'CLOSED',
          'messages': data?['messages'] is List ? data!['messages'] : const [],
        };
      }

      return _mapErrorResponse(response, 'Không thể tải lịch sử trò chuyện.');
    } on _MissingAuthException {
      return {'success': false, 'statusCode': 401, 'message': 'Vui lòng đăng nhập để sử dụng Trợ lý AI.'};
    } on TimeoutException {
      return {'success': false, 'message': 'Kết nối máy chủ quá chậm, vui lòng thử lại.'};
    } catch (e) {
      debugPrint('⚠️ [CustomerChatService] Lỗi getActiveMessages: $e');
      return {'success': false, 'message': 'Không thể kết nối máy chủ. Vui lòng kiểm tra mạng.'};
    }
  }

  /// Tạo phiên trò chuyện mới
  static Future<Map<String, dynamic>> createNewConversation() async {
    try {
      final response = await _sendAuthorizedRequest(
        (token) => http
            .post(
              Uri.parse(ApiConstants.customerChatNew),
              headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer $token',
              },
            )
            .timeout(const Duration(seconds: 10)),
      );

      final decoded = _tryDecodeMap(response.body);
      if (response.statusCode == 200 && decoded?['success'] == true) {
        final data = decoded?['data'];
        return {
          'success': true,
          'conversationId': data?['conversationId'] ?? data?['id'],
        };
      }

      return _mapErrorResponse(response, 'Không thể tạo cuộc trò chuyện mới.');
    } on _MissingAuthException {
      return {'success': false, 'statusCode': 401, 'message': 'Phiên đăng nhập đã hết hạn.'};
    } catch (e) {
      debugPrint('⚠️ [CustomerChatService] Lỗi createNewConversation: $e');
      return {'success': false, 'message': 'Không thể kết nối máy chủ.'};
    }
  }

  /// Gửi tin nhắn văn bản & hình ảnh (tùy chọn) lên Trợ lý AI Khách hàng
  static Future<Map<String, dynamic>> sendMessage({
    required String message,
    String? imageBase64,
    String? conversationId,
    List<Map<String, dynamic>>? conversationHistory,
  }) async {
    try {
      final payload = <String, dynamic>{};
      if (message.trim().isNotEmpty) {
        payload['message'] = message.trim();
      }
      if (imageBase64 != null && imageBase64.isNotEmpty) {
        payload['image'] = imageBase64;
      }
      if (conversationId != null && conversationId.isNotEmpty) {
        payload['conversationId'] = conversationId;
      }
      if (conversationHistory != null && conversationHistory.isNotEmpty) {
        payload['conversationHistory'] = conversationHistory;
      }

      final response = await _sendAuthorizedRequest(
        (token) => http
            .post(
              Uri.parse(ApiConstants.customerChat),
              headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer $token',
              },
              body: jsonEncode(payload),
            )
            .timeout(const Duration(seconds: 60)),
      );

      final decoded = _tryDecodeMap(response.body);
      if (response.statusCode == 200 && decoded?['success'] == true) {
        return {
          'success': true,
          'data': decoded?['data'],
        };
      }

      return _mapErrorResponse(response, 'Trợ lý AI đang bận, quý khách vui lòng thử lại sau.');
    } on _MissingAuthException {
      return {'success': false, 'statusCode': 401, 'message': 'Vui lòng đăng nhập để tiếp tục trò chuyện.'};
    } on TimeoutException {
      return {'success': false, 'message': 'Trợ lý AI xử lý hơi lâu, quý khách vui lòng thử gửi lại nhé.'};
    } catch (e) {
      debugPrint('⚠️ [CustomerChatService] Lỗi sendMessage: $e');
      return {'success': false, 'message': 'Không thể kết nối đến máy chủ Trợ lý AI.'};
    }
  }

  /// Kiểm tra timeout 3 phút / 5 phút
  static Future<Map<String, dynamic>> timeoutCheck({
    required String conversationId,
    required String action,
  }) async {
    try {
      final response = await _sendAuthorizedRequest(
        (token) => http
            .post(
              Uri.parse(ApiConstants.customerChatTimeoutCheck),
              headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer $token',
              },
              body: jsonEncode({
                'conversationId': conversationId,
                'action': action,
              }),
            )
            .timeout(const Duration(seconds: 10)),
      );

      final decoded = _tryDecodeMap(response.body);
      if (response.statusCode == 200 && decoded?['success'] == true) {
        return {
          'success': true,
          'action': decoded?['action'],
          'isClosed': decoded?['isClosed'] ?? false,
          'message': decoded?['message'],
        };
      }

      return _mapErrorResponse(response, 'Không thể kiểm tra timeout.');
    } catch (e) {
      debugPrint('⚠️ [CustomerChatService] Lỗi timeoutCheck: $e');
      return {'success': false, 'message': 'Lỗi kết nối khi kiểm tra timeout.'};
    }
  }

  /// Xác nhận hành động 2 bước (Hủy đơn, Đổi thông tin, Hẹn lịch, Đặt đơn mới)
  static Future<Map<String, dynamic>> confirmAction({
    required String actionToken,
    required String actionType,
    Map<String, double>? customCoordinates,
  }) async {
    try {
      final body = <String, dynamic>{
        'token': actionToken,
        'actionType': actionType,
      };
      if (customCoordinates != null) {
        body['customCoordinates'] = customCoordinates;
      }

      final response = await _sendAuthorizedRequest(
        (authToken) => http
            .post(
              Uri.parse(ApiConstants.customerChatConfirmAction),
              headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer $authToken',
              },
              body: jsonEncode(body),
            )
            .timeout(const Duration(seconds: 20)),
      );

      final decoded = _tryDecodeMap(response.body);
      if (response.statusCode == 200 && decoded?['success'] == true) {
        return {
          'success': true,
          'message': decoded?['message']?.toString() ?? 'Đã xác nhận và thực hiện thành công.',
          'data': decoded?['data'],
        };
      }

      return _mapErrorResponse(response, 'Không thể xác nhận hành động lúc này.');
    } on _MissingAuthException {
      return {'success': false, 'statusCode': 401, 'message': 'Phiên đăng nhập đã hết hạn.'};
    } on TimeoutException {
      return {'success': false, 'message': 'Quá thời gian xác nhận, vui lòng thử lại.'};
    } catch (e) {
      debugPrint('⚠️ [CustomerChatService] Lỗi confirmAction: $e');
      return {'success': false, 'message': 'Lỗi kết nối khi xác nhận hành động.'};
    }
  }

  /// Hủy yêu cầu hành động 2 bước
  static Future<void> cancelAction(String actionToken) async {
    if (actionToken.isEmpty) return;
    try {
      await _sendAuthorizedRequest(
        (authToken) => http
            .post(
              Uri.parse(ApiConstants.customerChatCancelAction),
              headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer $authToken',
              },
              body: jsonEncode({'token': actionToken}),
            )
            .timeout(const Duration(seconds: 8)),
      );
    } catch (e) {
      debugPrint('⚠️ [CustomerChatService] Lỗi cancelAction: $e');
    }
  }
}

class _MissingAuthException implements Exception {
  const _MissingAuthException();
}
