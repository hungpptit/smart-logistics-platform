import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import '../core/constants/api_constants.dart';
import 'auth_service.dart';

class ZaloPayCreateOrderData {
  final String merchantTransCode;
  final String orderUrl;
  final String? zpTransToken;
  final String? qrCode;
  final int returnCode;
  final String? returnMessage;
  final String? paymentTransactionId;
  final double amount;

  const ZaloPayCreateOrderData({
    required this.merchantTransCode,
    required this.orderUrl,
    this.zpTransToken,
    this.qrCode,
    required this.returnCode,
    this.returnMessage,
    this.paymentTransactionId,
    required this.amount,
  });

  factory ZaloPayCreateOrderData.fromJson(Map<String, dynamic> json) {
    return ZaloPayCreateOrderData(
      merchantTransCode: (json['merchantTransCode'] ?? '').toString(),
      orderUrl: (json['orderUrl'] ?? '').toString(),
      zpTransToken: json['zpTransToken']?.toString(),
      qrCode: json['qrCode']?.toString(),
      returnCode: json['returnCode'] is num ? (json['returnCode'] as num).toInt() : 1,
      returnMessage: json['returnMessage']?.toString(),
      paymentTransactionId: json['paymentTransactionId']?.toString(),
      amount: double.tryParse(json['amount']?.toString() ?? '0') ?? 0.0,
    );
  }
}

class ZaloPayQueryStatusData {
  final bool success;
  final int returnCode;
  final String? returnMessage;
  final int? subReturnCode;
  final String? subReturnMessage;
  final bool isProcessing;
  final double amount;
  final String? zpTransId;
  final String? localTransactionStatus;
  final String? failureCode;
  final String? failureMessage;

  const ZaloPayQueryStatusData({
    required this.success,
    required this.returnCode,
    this.returnMessage,
    this.subReturnCode,
    this.subReturnMessage,
    required this.isProcessing,
    required this.amount,
    this.zpTransId,
    this.localTransactionStatus,
    this.failureCode,
    this.failureMessage,
  });

  factory ZaloPayQueryStatusData.fromJson(Map<String, dynamic> json) {
    final localTx = json['localTransaction'] is Map ? json['localTransaction'] as Map : null;
    final rawReturnCode = json['returnCode'] ?? json['return_code'] ?? 0;
    final returnCode = rawReturnCode is num ? rawReturnCode.toInt() : int.tryParse(rawReturnCode.toString()) ?? 0;
    return ZaloPayQueryStatusData(
      success: json['success'] == true || returnCode == 1,
      returnCode: returnCode,
      returnMessage: (json['returnMessage'] ?? json['return_message'])?.toString(),
      subReturnCode: json['subReturnCode'] is num
          ? (json['subReturnCode'] as num).toInt()
          : int.tryParse((json['subReturnCode'] ?? json['sub_return_code'])?.toString() ?? ''),
      subReturnMessage: (json['subReturnMessage'] ?? json['sub_return_message'])?.toString(),
      isProcessing: json['isProcessing'] == true || returnCode == 3,
      amount: double.tryParse(json['amount']?.toString() ?? '0') ?? 0.0,
      zpTransId: (json['zpTransId'] ?? json['zp_trans_id'])?.toString(),
      localTransactionStatus: localTx?['transactionStatus']?.toString(),
      failureCode: localTx?['failureCode']?.toString(),
      failureMessage: localTx?['failureMessage']?.toString(),
    );
  }
}

enum ZaloPayPollOutcome {
  success,
  processing,
  expired,
  failed,
}

class ZaloPayEvaluatedOutcome {
  final ZaloPayPollOutcome outcome;
  final String message;

  const ZaloPayEvaluatedOutcome({
    required this.outcome,
    required this.message,
  });
}

const Map<int, String> _zaloPaySubCodeMessages = {
  -49: 'Giao dịch đã bị hủy hoặc chưa được thực hiện trên ZaloPay (mã -49).',
  -54: 'Phiên thanh toán ZaloPay đã hết hạn (mã -54).',
  -63: 'Số dư ví ZaloPay không đủ để thanh toán (mã -63).',
  -101: 'Không tìm thấy giao dịch trên hệ thống ZaloPay (mã -101).',
  -401: 'Tham số yêu cầu gửi sang ZaloPay không hợp lệ (mã -401).',
  -429: 'Vượt quá giới hạn tần suất gọi API ZaloPay (mã -429).',
  -500: 'Lỗi hệ thống từ cổng thanh toán ZaloPay (mã -500).',
  -999: 'Hệ thống ZaloPay đang bảo trì (mã -999).',
};

ZaloPayEvaluatedOutcome evaluateZaloPayQueryStatus(ZaloPayQueryStatusData data) {
  final localStatus = data.localTransactionStatus;
  if (localStatus == 'SUCCESS' || data.returnCode == 1) {
    return const ZaloPayEvaluatedOutcome(
      outcome: ZaloPayPollOutcome.success,
      message: 'Thanh toán qua ZaloPay đã được máy chủ xác nhận thành công!',
    );
  }

  if (localStatus == 'EXPIRED' || data.subReturnCode == -54 || data.failureCode == '-54') {
    return ZaloPayEvaluatedOutcome(
      outcome: ZaloPayPollOutcome.expired,
      message: data.failureMessage ??
          _zaloPaySubCodeMessages[-54]!,
    );
  }

  // Chỉ returnCode == 3 (và trạng thái DB còn PENDING) mới coi là đang xử lý
  if (data.returnCode == 3 && (localStatus == null || localStatus == 'PENDING')) {
    return ZaloPayEvaluatedOutcome(
      outcome: ZaloPayPollOutcome.processing,
      message: data.returnMessage ?? 'Đang chờ xác minh kết quả từ ZaloPay...',
    );
  }

  final subMsg = data.subReturnCode != null ? _zaloPaySubCodeMessages[data.subReturnCode!] : null;
  final msg = data.failureMessage ??
      subMsg ??
      data.subReturnMessage ??
      data.returnMessage ??
      'Giao dịch ZaloPay không thành công.';
  return ZaloPayEvaluatedOutcome(
    outcome: ZaloPayPollOutcome.failed,
    message: msg,
  );
}

const Map<String, String> _zaloPayApiErrorMessages = {
  'ORDER_PAYMENT_MISSING': 'Đơn hàng chưa có thông tin thanh toán.',
  'SHIPPING_NOT_UNPAID': 'Cước vận chuyển của đơn hàng đã được thanh toán hoặc không còn chờ thanh toán.',
  'RECEIVER_PAYS_SHIPPING': 'Đơn hàng do người nhận trả cước nên không hỗ trợ thanh toán trước.',
  'SHIPPING_PAY_ON_PICKUP_ONLY': 'Đơn hàng này chọn thanh toán cước khi lấy hàng, không hỗ trợ thanh toán trước.',
  'INVALID_PICKUP_STATUS_FOR_QR': 'Chỉ có thể tạo mã QR thu cước khi đơn đang ở trạng thái lấy hàng.',
  'INVALID_ORDER_STATUS_FOR_PREPAY': 'Trạng thái đơn hàng hiện tại không hỗ trợ thanh toán trước cước.',
  'INVALID_SHIPPING_PAYMENT_TIMING': 'Hình thức thanh toán cước không hợp lệ cho người trả cước đã chọn.',
  'ZALOPAY_DRIVER_PICKUP_ONLY_PREPAY': 'Chế độ thu tại điểm lấy hàng chỉ áp dụng cho thanh toán cước vận chuyển.',
  'ZALOPAY_INVALID_COD_ORDER_STATUS': 'Chỉ được tạo mã QR thu tiền khi đơn hàng đang giao hoặc đã giao hàng.',
  'ZALOPAY_SHIPPING_ALREADY_COLLECTED': 'Cước vận chuyển của đơn hàng đã được thu hoặc thanh toán trước đó.',
  'ZALOPAY_COD_ALREADY_REMITTED': 'Tiền thu hộ COD của đơn hàng đã được thanh toán hoặc đối soát trước đó.',
  'ZALOPAY_COD_ALREADY_COLLECTED': 'Tiền thu hộ COD của đơn hàng đã được thu trước đó.',
  'ZALOPAY_PICKUP_QR_SHIPPER_ONLY': 'Chỉ tài xế được phân công chuyến lấy hàng mới được tạo mã QR thu cước.',
  'ZALOPAY_DRIVER_PROFILE_MISSING': 'Tài khoản của bạn chưa có hồ sơ tài xế.',
  'ZALOPAY_PICKUP_NOT_ASSIGNED': 'Đơn hàng này không thuộc lộ trình lấy hàng được phân công cho bạn.',
  'ZALOPAY_STAFF_NO_FACILITY': 'Tài khoản nhân viên chưa được gán bưu cục quản lý.',
  'ZALOPAY_ORDER_ACCESS_DENIED': 'Bạn không có quyền thao tác với đơn hàng này.',
  'ZALOPAY_ROLE_NOT_ALLOWED': 'Vai trò hiện tại không được phép thực hiện thanh toán này.',
  'ZALOPAY_ORDER_NOT_FOUND': 'Không tìm thấy đơn hàng.',
};

/// Map `errorCode` chuẩn từ Backend sang thông báo tiếng Việt thân thiện,
/// fallback về `backendMessage` nếu chưa có mapping riêng.
String resolveZaloPayApiErrorMessage({
  String? errorCode,
  String? backendMessage,
  required String defaultFallback,
}) {
  final normalizedCode = errorCode?.trim();
  if (normalizedCode != null && normalizedCode.isNotEmpty) {
    final mapped = _zaloPayApiErrorMessages[normalizedCode];
    if (mapped != null) return mapped;
  }
  final trimmedMsg = backendMessage?.trim();
  if (trimmedMsg != null && trimmedMsg.isNotEmpty) {
    return trimmedMsg;
  }
  return defaultFallback;
}

class PaymentService {
  /// Tạo phiên thanh toán ZaloPay (`PREPAY_SHIPPING` hoặc `COD_COLLECTION`).
  static Future<({bool success, String message, ZaloPayCreateOrderData? data})> createZaloPayOrder({
    required String orderId,
    String transactionType = 'PREPAY_SHIPPING',
    String? description,
    String? initiatedBy,
  }) async {
    try {
      final token = await AuthService.getToken();
      if (token == null || token.isEmpty) {
        return (
          success: false,
          message: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.',
          data: null,
        );
      }

      final url = Uri.parse(ApiConstants.zalopayCreate);
      final response = await http
          .post(
            url,
            headers: {
              'Content-Type': 'application/json',
              'Authorization': 'Bearer $token',
            },
            body: jsonEncode({
              'orderId': orderId,
              'transactionType': transactionType,
              if (description != null && description.trim().isNotEmpty)
                'description': description.trim(),
              if (initiatedBy != null && initiatedBy.trim().isNotEmpty)
                'initiatedBy': initiatedBy.trim(),
            }),
          )
          .timeout(const Duration(seconds: 20));

      final body = jsonDecode(response.body);
      if (response.statusCode == 200 && body['success'] == true && body['data'] is Map) {
        return (
          success: true,
          message: (body['message'] ?? 'Tạo liên kết thanh toán thành công').toString(),
          data: ZaloPayCreateOrderData.fromJson(Map<String, dynamic>.from(body['data'])),
        );
      }

      if (response.statusCode == 401) {
        await AuthService.tryRefreshToken();
      }
      return (
        success: false,
        message: resolveZaloPayApiErrorMessage(
          errorCode: body['errorCode']?.toString(),
          backendMessage: body['message']?.toString(),
          defaultFallback: 'Không thể tạo phiên thanh toán ZaloPay (${response.statusCode}).',
        ),
        data: null,
      );
    } catch (e) {
      debugPrint('❌ [PaymentService] createZaloPayOrder error: $e');
      return (
        success: false,
        message: 'Lỗi kết nối máy chủ khi tạo thanh toán ZaloPay.',
        data: null,
      );
    }
  }

  /// Tra cứu trạng thái giao dịch từ Backend (`GET /payments/zalopay/query/:appTransId`).
  static Future<({bool success, String message, ZaloPayQueryStatusData? data})> queryZaloPayStatus(
    String appTransId,
  ) async {
    try {
      final token = await AuthService.getToken();
      if (token == null || token.isEmpty) {
        return (
          success: false,
          message: 'Phiên đăng nhập đã hết hạn.',
          data: null,
        );
      }

      final url = Uri.parse(ApiConstants.zalopayQuery(appTransId));
      final response = await http.get(
        url,
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer $token',
        },
      ).timeout(const Duration(seconds: 15));

      final body = jsonDecode(response.body);
      if (response.statusCode == 200 && body['data'] is Map) {
        return (
          success: true,
          message: (body['message'] ?? '').toString(),
          data: ZaloPayQueryStatusData.fromJson(Map<String, dynamic>.from(body['data'])),
        );
      }

      return (
        success: false,
        message: resolveZaloPayApiErrorMessage(
          errorCode: body['errorCode']?.toString(),
          backendMessage: body['message']?.toString(),
          defaultFallback: 'Không thể tra cứu giao dịch (${response.statusCode}).',
        ),
        data: null,
      );
    } catch (e) {
      debugPrint('❌ [PaymentService] queryZaloPayStatus error: $e');
      return (
        success: false,
        message: 'Lỗi mạng khi kiểm tra trạng thái ZaloPay.',
        data: null,
      );
    }
  }
}
