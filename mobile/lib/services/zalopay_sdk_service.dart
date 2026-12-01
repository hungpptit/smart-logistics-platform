import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

enum ZaloPaySdkStatus {
  success,
  cancelled,
  appNotFound,
  error,
}

class ZaloPaySdkResult {
  final ZaloPaySdkStatus status;
  final String? transactionId;
  final String? zpTransToken;
  final String? appTransId;
  final String? errorCode;
  final String? message;

  const ZaloPaySdkResult({
    required this.status,
    this.transactionId,
    this.zpTransToken,
    this.appTransId,
    this.errorCode,
    this.message,
  });

  bool get isSuccess => status == ZaloPaySdkStatus.success;
  bool get isCancelled => status == ZaloPaySdkStatus.cancelled;
  bool get isAppNotFound => status == ZaloPaySdkStatus.appNotFound;
}

/// Bridge gọi ZaloPay Android SDK v3.1 (`zpdk-release-v3.1.aar`) qua MethodChannel.
class ZaloPaySdkService {
  static const MethodChannel _defaultChannel = MethodChannel('com.velocity.slp/zalopay');

  final MethodChannel _channel;
  final bool Function()? _androidSupportedOverride;

  ZaloPaySdkService({
    MethodChannel? channel,
    bool Function()? androidSupportedOverride,
  })  : _channel = channel ?? _defaultChannel,
        _androidSupportedOverride = androidSupportedOverride;

  bool get isAndroidNativeSupported {
    final override = _androidSupportedOverride;
    if (override != null) return override();
    return !kIsWeb && defaultTargetPlatform == TargetPlatform.android;
  }

  /// Mở ứng dụng ZaloPay / ZaloPay Sandbox bằng `zpTransToken`.
  /// Lưu ý bảo mật: kết quả `success` từ SDK chỉ để kích hoạt gọi ngay API `/query` trên backend,
  /// không tự tin client callback để chốt trạng thái đơn.
  Future<ZaloPaySdkResult> payOrder(String zpTransToken) async {
    if (!isAndroidNativeSupported) {
      return const ZaloPaySdkResult(
        status: ZaloPaySdkStatus.appNotFound,
        errorCode: 'UNSUPPORTED_PLATFORM',
        message: 'Thiết bị hiện tại không hỗ trợ App-to-App SDK, vui lòng quét QR hoặc mở trình duyệt.',
      );
    }

    final token = zpTransToken.trim();
    if (token.isEmpty) {
      return const ZaloPaySdkResult(
        status: ZaloPaySdkStatus.error,
        errorCode: 'INVALID_ARGS',
        message: 'Thiếu mã thanh toán zpTransToken từ máy chủ.',
      );
    }

    try {
      final raw = await _channel.invokeMapMethod<String, dynamic>('payOrder', {
        'zpTransToken': token,
      });

      if (raw == null) {
        return const ZaloPaySdkResult(
          status: ZaloPaySdkStatus.error,
          errorCode: 'EMPTY_RESULT',
          message: 'Không nhận được phản hồi từ ZaloPay SDK.',
        );
      }

      final statusStr = (raw['status'] ?? '').toString().toUpperCase();
      final errorCode = raw['errorCode']?.toString();
      final txId = raw['transactionId']?.toString();
      final appTransId = raw['appTransId']?.toString();
      final retToken = raw['zpTransToken']?.toString();
      final message = raw['message']?.toString();

      if (statusStr == 'SUCCESS') {
        return ZaloPaySdkResult(
          status: ZaloPaySdkStatus.success,
          transactionId: txId,
          zpTransToken: retToken,
          appTransId: appTransId,
        );
      }

      if (statusStr == 'CANCELLED') {
        return ZaloPaySdkResult(
          status: ZaloPaySdkStatus.cancelled,
          zpTransToken: retToken,
          appTransId: appTransId,
          message: 'Bạn đã hủy thao tác trên app ZaloPay.',
        );
      }

      if (errorCode == 'PAYMENT_APP_NOT_FOUND') {
        return ZaloPaySdkResult(
          status: ZaloPaySdkStatus.appNotFound,
          errorCode: errorCode,
          zpTransToken: retToken,
          appTransId: appTransId,
          message: 'Máy chưa cài app ZaloPay Sandbox. Vui lòng quét mã QR hoặc mở trình duyệt bên dưới.',
        );
      }

      return ZaloPaySdkResult(
        status: ZaloPaySdkStatus.error,
        errorCode: errorCode ?? 'UNKNOWN',
        zpTransToken: retToken,
        appTransId: appTransId,
        message: message ?? 'Không thể mở app ZaloPay (${errorCode ?? 'UNKNOWN'}).',
      );
    } on PlatformException catch (e) {
      return ZaloPaySdkResult(
        status: ZaloPaySdkStatus.error,
        errorCode: e.code,
        message: e.message ?? 'Lỗi kết nối ZaloPay SDK.',
      );
    } catch (e) {
      return ZaloPaySdkResult(
        status: ZaloPaySdkStatus.error,
        errorCode: 'UNKNOWN',
        message: 'Lỗi không xác định khi gọi ZaloPay SDK: $e',
      );
    }
  }
}
