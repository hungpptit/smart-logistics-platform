import 'dart:async';
import 'package:flutter/material.dart';
import 'package:qr_flutter/qr_flutter.dart';
import 'package:url_launcher/url_launcher.dart';
import '../core/theme/app_colors.dart';
import '../core/theme/app_styles.dart';
import '../core/theme/app_typography.dart';
import '../core/utils/currency_formatter.dart';
import '../services/auth_service.dart';
import '../services/payment_service.dart';
import '../services/zalopay_sdk_service.dart';

typedef GetStoredRoleFn = Future<String?> Function();

typedef CreateZaloPayOrderFn = Future<({bool success, String message, ZaloPayCreateOrderData? data})> Function({
  required String orderId,
  String transactionType,
  String? description,
  String? initiatedBy,
});

typedef QueryZaloPayStatusFn = Future<({bool success, String message, ZaloPayQueryStatusData? data})> Function(
  String appTransId,
);

typedef LaunchExternalUrlFn = Future<bool> Function(Uri uri);

Future<bool?> showZaloPayPaymentDialog({
  required BuildContext context,
  required String orderId,
  required String orderCode,
  String transactionType = 'PREPAY_SHIPPING',
  String? description,
  String? initiatedBy,
  bool qrOnlyMode = false,
  double? expectedAmount,
  VoidCallback? onPaymentSuccess,
  ZaloPaySdkService? sdkService,
  CreateZaloPayOrderFn? createOrderFn,
  QueryZaloPayStatusFn? queryStatusFn,
  LaunchExternalUrlFn? launchUrlFn,
  GetStoredRoleFn? getStoredRoleFn,
}) {
  return showDialog<bool>(
    context: context,
    barrierDismissible: false,
    builder: (_) => ZaloPayPaymentDialog(
      orderId: orderId,
      orderCode: orderCode,
      transactionType: transactionType,
      description: description,
      initiatedBy: initiatedBy,
      qrOnlyMode: qrOnlyMode,
      expectedAmount: expectedAmount,
      onPaymentSuccess: onPaymentSuccess,
      sdkService: sdkService,
      createOrderFn: createOrderFn,
      queryStatusFn: queryStatusFn,
      launchUrlFn: launchUrlFn,
      getStoredRoleFn: getStoredRoleFn,
    ),
  );
}

enum _DialogPaymentState {
  creating,
  waiting,
  success,
  expired,
  failed,
  createError,
}

class ZaloPayPaymentDialog extends StatefulWidget {
  final String orderId;
  final String orderCode;
  final String transactionType;
  final String? description;
  final String? initiatedBy;
  final bool qrOnlyMode;
  final double? expectedAmount;
  final VoidCallback? onPaymentSuccess;
  final ZaloPaySdkService? sdkService;
  final CreateZaloPayOrderFn? createOrderFn;
  final QueryZaloPayStatusFn? queryStatusFn;
  final LaunchExternalUrlFn? launchUrlFn;
  final GetStoredRoleFn? getStoredRoleFn;

  const ZaloPayPaymentDialog({
    super.key,
    required this.orderId,
    required this.orderCode,
    this.transactionType = 'PREPAY_SHIPPING',
    this.description,
    this.initiatedBy,
    this.qrOnlyMode = false,
    this.expectedAmount,
    this.onPaymentSuccess,
    this.sdkService,
    this.createOrderFn,
    this.queryStatusFn,
    this.launchUrlFn,
    this.getStoredRoleFn,
  });

  @override
  State<ZaloPayPaymentDialog> createState() => _ZaloPayPaymentDialogState();
}

class _ZaloPayPaymentDialogState extends State<ZaloPayPaymentDialog>
    with WidgetsBindingObserver {
  late final ZaloPaySdkService _sdkService;
  late final CreateZaloPayOrderFn _createOrderFn;
  late final QueryZaloPayStatusFn _queryStatusFn;
  late final LaunchExternalUrlFn _launchUrlFn;
  late final GetStoredRoleFn _getStoredRoleFn;

  _DialogPaymentState _state = _DialogPaymentState.creating;
  ZaloPayCreateOrderData? _session;
  String? _storedRole;
  String _statusMessage = 'Đang khởi tạo phiên thanh toán ZaloPay...';
  String? _sdkNotice;
  bool _isQuerying = false;
  bool _isOpeningApp = false;
  bool _successNotified = false;
  int _remainingSeconds = 0;

  Timer? _countdownTimer;
  Timer? _pollTimer;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _sdkService = widget.sdkService ?? ZaloPaySdkService();
    _createOrderFn = widget.createOrderFn ?? PaymentService.createZaloPayOrder;
    _queryStatusFn = widget.queryStatusFn ?? PaymentService.queryZaloPayStatus;
    _launchUrlFn = widget.launchUrlFn ??
        ((uri) => launchUrl(uri, mode: LaunchMode.externalApplication));
    _getStoredRoleFn = widget.getStoredRoleFn ?? AuthService.getStoredRole;
    _createSession();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _stopTimers();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed &&
        _state == _DialogPaymentState.waiting &&
        _session != null) {
      _pollStatus(forceImmediate: true);
    }
  }

  void _stopTimers() {
    _countdownTimer?.cancel();
    _countdownTimer = null;
    _pollTimer?.cancel();
    _pollTimer = null;
  }

  bool get _isNonCustomerRole =>
      _storedRole != null &&
      _storedRole!.isNotEmpty &&
      _storedRole != 'CUSTOMER';

  bool get _isDriverQrOnly =>
      widget.qrOnlyMode ||
      widget.transactionType == 'COD_COLLECTION' ||
      widget.initiatedBy == 'DRIVER_AT_PICKUP' ||
      _isNonCustomerRole;

  int get _initialTtlSeconds =>
      (widget.transactionType == 'COD_COLLECTION' ||
              widget.initiatedBy == 'DRIVER_AT_PICKUP')
          ? 180
          : 900;

  Future<void> _createSession() async {
    _stopTimers();
    if (mounted) {
      setState(() {
        _state = _DialogPaymentState.creating;
        _session = null;
        _sdkNotice = null;
        _statusMessage = 'Đang khởi tạo phiên thanh toán ZaloPay...';
      });
    }

    if (!_isDriverQrOnly) {
      String? resolvedRole = _storedRole;
      try {
        resolvedRole = await _getStoredRoleFn()
            .then<String?>((value) => value)
            .timeout(const Duration(seconds: 2), onTimeout: () => null);
      } catch (_) {}
      if (!mounted) return;
      _storedRole = resolvedRole?.trim().toUpperCase();
    }

    final defaultDesc = widget.transactionType == 'COD_COLLECTION'
        ? 'Thu ho COD don ${widget.orderCode}'
        : 'Thanh toan cuoc van chuyen don ${widget.orderCode}';

    final res = await _createOrderFn(
      orderId: widget.orderId,
      transactionType: widget.transactionType,
      description: widget.description ?? defaultDesc,
      initiatedBy: widget.initiatedBy,
    );

    if (!mounted) return;

    if (!res.success || res.data == null) {
      setState(() {
        _state = _DialogPaymentState.createError;
        _statusMessage = res.message;
      });
      return;
    }

    setState(() {
      _session = res.data;
      _state = _DialogPaymentState.waiting;
      _remainingSeconds = _initialTtlSeconds;
      _statusMessage = _isDriverQrOnly
          ? 'Đưa mã QR này cho khách hàng dùng app ZaloPay quét để thanh toán.'
          : 'Chọn mở app ZaloPay Sandbox hoặc quét mã QR để thanh toán.';
    });
    _startTimers();
  }

  void _startTimers() {
    _stopTimers();
    _countdownTimer = Timer.periodic(const Duration(seconds: 1), (timer) {
      if (!mounted || _state != _DialogPaymentState.waiting) {
        timer.cancel();
        return;
      }
      if (_remainingSeconds <= 1) {
        timer.cancel();
        setState(() {
          _remainingSeconds = 0;
        });
        // Kiểm tra lần cuối trước khi chốt EXPIRED
        _pollStatus(markExpiredIfStillProcessing: true);
        return;
      }
      setState(() {
        _remainingSeconds--;
      });
    });

    _pollTimer = Timer.periodic(const Duration(seconds: 3), (_) {
      _pollStatus();
    });
  }

  Future<void> _pollStatus({
    bool forceImmediate = false,
    bool markExpiredIfStillProcessing = false,
  }) async {
    final session = _session;
    if (session == null || _state != _DialogPaymentState.waiting) return;
    if (_isQuerying && !forceImmediate) return;

    _isQuerying = true;
    try {
      final res = await _queryStatusFn(session.merchantTransCode);
      if (!mounted || _state != _DialogPaymentState.waiting) return;

      if (!res.success || res.data == null) {
        if (markExpiredIfStillProcessing) {
          _stopTimers();
          setState(() {
            _state = _DialogPaymentState.expired;
            _statusMessage = 'Phiên thanh toán đã hết hạn. Vui lòng tạo mã mới.';
          });
        }
        return;
      }

      final evaluated = evaluateZaloPayQueryStatus(res.data!);
      switch (evaluated.outcome) {
        case ZaloPayPollOutcome.success:
          _stopTimers();
          setState(() {
            _state = _DialogPaymentState.success;
            _statusMessage = evaluated.message;
          });
          if (!_successNotified) {
            _successNotified = true;
            widget.onPaymentSuccess?.call();
          }
          break;
        case ZaloPayPollOutcome.expired:
          _stopTimers();
          setState(() {
            _state = _DialogPaymentState.expired;
            _statusMessage = evaluated.message;
          });
          break;
        case ZaloPayPollOutcome.failed:
          _stopTimers();
          setState(() {
            _state = _DialogPaymentState.failed;
            _statusMessage = evaluated.message;
          });
          break;
        case ZaloPayPollOutcome.processing:
          if (markExpiredIfStillProcessing) {
            _stopTimers();
            setState(() {
              _state = _DialogPaymentState.expired;
              _statusMessage = 'Phiên thanh toán ZaloPay đã hết thời gian chờ.';
            });
          } else {
            setState(() {
              _statusMessage = evaluated.message;
            });
          }
          break;
      }
    } finally {
      _isQuerying = false;
    }
  }

  Future<void> _handleOpenZaloPayApp() async {
    final token = _session?.zpTransToken;
    if (token == null || token.isEmpty || _isOpeningApp) return;

    setState(() {
      _isOpeningApp = true;
      _sdkNotice = null;
    });

    final sdkResult = await _sdkService.payOrder(token);
    if (!mounted) return;

    setState(() {
      _isOpeningApp = false;
    });

    if (sdkResult.isSuccess) {
      // Tuyệt đối không tin client callback: gọi ngay server /query để xác thực!
      setState(() {
        _sdkNotice = 'Đang xác nhận giao dịch với máy chủ...';
      });
      await _pollStatus(forceImmediate: true);
    } else if (sdkResult.isCancelled) {
      setState(() {
        _sdkNotice = sdkResult.message ?? 'Bạn đã hủy thanh toán trên app ZaloPay.';
      });
    } else {
      setState(() {
        _sdkNotice = sdkResult.message ??
            'Không mở được app ZaloPay Sandbox. Vui lòng quét QR hoặc mở trình duyệt.';
      });
    }
  }

  Future<void> _handleOpenBrowser() async {
    final rawUrl = _session?.orderUrl;
    if (rawUrl == null || rawUrl.isEmpty) return;

    final uri = Uri.tryParse(rawUrl);
    if (uri == null) return;

    final launched = await _launchUrlFn(uri);
    if (!mounted) return;
    if (!launched) {
      setState(() {
        _sdkNotice = 'Không mở được trình duyệt. Vui lòng quét mã QR trực tiếp.';
      });
    }
  }

  String _formatTimer(int seconds) {
    final mins = (seconds ~/ 60).toString().padLeft(2, '0');
    final secs = (seconds % 60).toString().padLeft(2, '0');
    return '$mins:$secs';
  }

  @override
  Widget build(BuildContext context) {
    final amountToShow =
        (_session?.amount ?? 0) > 0 ? _session!.amount : (widget.expectedAmount ?? 0);
    final isCodCollection = widget.transactionType == 'COD_COLLECTION';

    return Dialog(
      backgroundColor: AppColors.pureWhite,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
      insetPadding: const EdgeInsets.symmetric(horizontal: 20, vertical: 24),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 420),
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              // Header
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 16),
                decoration: const BoxDecoration(
                  color: Color(0xFF0068FF),
                  borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
                ),
                child: Row(
                  children: [
                    const Icon(Icons.account_balance_wallet_rounded,
                        color: AppColors.pureWhite, size: 26),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            'Thanh toán ZaloPay',
                            style: AppTypography.headlineMd.copyWith(
                              color: AppColors.pureWhite,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                          Text(
                            isCodCollection
                                ? 'Thu hộ COD trực tuyến • ${widget.orderCode}'
                                : 'Thanh toán cước vận chuyển • ${widget.orderCode}',
                            style: AppTypography.labelMd.copyWith(
                              color: Colors.white.withValues(alpha: 0.9),
                            ),
                          ),
                        ],
                      ),
                    ),
                    IconButton(
                      onPressed: () =>
                          Navigator.of(context).pop(_state == _DialogPaymentState.success),
                      icon: const Icon(Icons.close, color: AppColors.pureWhite),
                      tooltip: 'Đóng',
                    ),
                  ],
                ),
              ),

              Padding(
                padding: const EdgeInsets.all(20),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    if (amountToShow > 0) ...[
                      Text(
                        'Số tiền thanh toán',
                        style: AppTypography.labelMd.copyWith(color: AppColors.secondary),
                      ),
                      const SizedBox(height: 4),
                      Text(
                        formatCurrency(amountToShow),
                        style: AppTypography.headlineLgMobile.copyWith(
                          color: const Color(0xFF0068FF),
                          fontWeight: FontWeight.w800,
                          fontSize: 24,
                        ),
                      ),
                      const SizedBox(height: 16),
                    ],
                    _buildStateBody(),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildStateBody() {
    switch (_state) {
      case _DialogPaymentState.creating:
        return Padding(
          padding: const EdgeInsets.symmetric(vertical: 28),
          child: Column(
            children: [
              const CircularProgressIndicator(color: Color(0xFF0068FF)),
              const SizedBox(height: 16),
              Text(
                _statusMessage,
                textAlign: TextAlign.center,
                style: AppTypography.bodyMd.copyWith(color: AppColors.secondary),
              ),
            ],
          ),
        );

      case _DialogPaymentState.success:
        return Column(
          children: [
            Container(
              width: 68,
              height: 68,
              decoration: const BoxDecoration(
                color: Color(0xFFDCFCE7),
                shape: BoxShape.circle,
              ),
              child: const Icon(Icons.check_circle_rounded,
                  color: Color(0xFF16A34A), size: 42),
            ),
            const SizedBox(height: 14),
            Text(
              'Thanh toán thành công!',
              style: AppTypography.headlineMd.copyWith(
                color: const Color(0xFF166534),
                fontWeight: FontWeight.bold,
              ),
            ),
            const SizedBox(height: 6),
            Text(
              _statusMessage,
              textAlign: TextAlign.center,
              style: AppTypography.bodyMd.copyWith(color: AppColors.secondary),
            ),
            const SizedBox(height: 20),
            SizedBox(
              width: double.infinity,
              height: 46,
              child: ElevatedButton(
                onPressed: () => Navigator.of(context).pop(true),
                style: ElevatedButton.styleFrom(
                  backgroundColor: const Color(0xFF16A34A),
                  foregroundColor: AppColors.pureWhite,
                  shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedLg),
                ),
                child: const Text('HOÀN TẤT', style: TextStyle(fontWeight: FontWeight.bold)),
              ),
            ),
          ],
        );

      case _DialogPaymentState.expired:
      case _DialogPaymentState.failed:
      case _DialogPaymentState.createError:
        final isExpired = _state == _DialogPaymentState.expired;
        return Column(
          children: [
            Container(
              width: 64,
              height: 64,
              decoration: BoxDecoration(
                color: isExpired ? const Color(0xFFFEF3C7) : const Color(0xFFFEE2E2),
                shape: BoxShape.circle,
              ),
              child: Icon(
                isExpired ? Icons.timer_off_rounded : Icons.error_outline_rounded,
                color: isExpired ? const Color(0xFFD97706) : AppColors.logisticsRed,
                size: 36,
              ),
            ),
            const SizedBox(height: 12),
            Text(
              isExpired ? 'Phiên thanh toán đã hết hạn' : 'Thanh toán chưa hoàn tất',
              style: AppTypography.headlineMd.copyWith(
                color: AppColors.deepOnyx,
                fontWeight: FontWeight.bold,
              ),
            ),
            const SizedBox(height: 8),
            Text(
              _statusMessage,
              textAlign: TextAlign.center,
              style: AppTypography.bodyMd.copyWith(color: AppColors.secondary),
            ),
            const SizedBox(height: 20),
            Row(
              children: [
                Expanded(
                  child: OutlinedButton(
                    onPressed: () => Navigator.of(context).pop(false),
                    style: OutlinedButton.styleFrom(
                      minimumSize: const Size.fromHeight(44),
                      shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedLg),
                    ),
                    child: const Text('Đóng'),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: ElevatedButton.icon(
                    onPressed: _createSession,
                    icon: const Icon(Icons.refresh_rounded, size: 18),
                    label: const Text('Tạo mã mới'),
                    style: ElevatedButton.styleFrom(
                      backgroundColor: const Color(0xFF0068FF),
                      foregroundColor: AppColors.pureWhite,
                      minimumSize: const Size.fromHeight(44),
                      shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedLg),
                    ),
                  ),
                ),
              ],
            ),
          ],
        );

      case _DialogPaymentState.waiting:
        final session = _session!;
        final qrPayload =
            (session.qrCode != null && session.qrCode!.isNotEmpty) ? session.qrCode! : session.orderUrl;
        final canOpenNativeApp = !_isDriverQrOnly &&
            _sdkService.isAndroidNativeSupported &&
            session.zpTransToken != null &&
            session.zpTransToken!.isNotEmpty;

        return Column(
          children: [
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
              decoration: BoxDecoration(
                color: const Color(0xFFEFF6FF),
                borderRadius: BorderRadius.circular(20),
              ),
              child: Text(
                'Hết hạn sau: ${_formatTimer(_remainingSeconds)}',
                style: AppTypography.labelLg.copyWith(
                  color: const Color(0xFF1D4ED8),
                  fontWeight: FontWeight.bold,
                ),
              ),
            ),
            const SizedBox(height: 10),
            if (qrPayload.isNotEmpty)
              Container(
                padding: const EdgeInsets.all(10),
                decoration: BoxDecoration(
                  color: AppColors.pureWhite,
                  borderRadius: BorderRadius.circular(14),
                  border: Border.all(color: AppColors.surfaceContainerHighest),
                ),
                child: QrImageView(
                  data: qrPayload,
                  version: QrVersions.auto,
                  size: _isDriverQrOnly ? 200 : 150,
                ),
              ),
            const SizedBox(height: 10),
            Text(
              'Mã GD: ${session.merchantTransCode}',
              style: AppTypography.labelMd.copyWith(color: AppColors.secondary),
            ),
            if (_isDriverQrOnly) ...[
              const SizedBox(height: 10),
              Container(
                width: double.infinity,
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                decoration: BoxDecoration(
                  color: const Color(0xFFF0F9FF),
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(color: const Color(0xFFBAE6FD)),
                ),
                child: const Text(
                  'Khách hàng mở app ZaloPay trên điện thoại để quét mã QR này. Hệ thống sẽ tự động xác nhận ngay khi thanh toán xong.',
                  textAlign: TextAlign.center,
                  style: TextStyle(
                    fontSize: 12,
                    color: Color(0xFF0369A1),
                    fontWeight: FontWeight.w500,
                    height: 1.35,
                  ),
                ),
              ),
            ],
            if (_sdkNotice != null) ...[
              const SizedBox(height: 10),
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(10),
                decoration: BoxDecoration(
                  color: const Color(0xFFFEF3C7),
                  borderRadius: BorderRadius.circular(10),
                ),
                child: Text(
                  _sdkNotice!,
                  textAlign: TextAlign.center,
                  style: AppTypography.labelMd.copyWith(color: const Color(0xFF92400E)),
                ),
              ),
            ],
            const SizedBox(height: 14),
            if (canOpenNativeApp) ...[
              SizedBox(
                width: double.infinity,
                height: 46,
                child: ElevatedButton.icon(
                  onPressed: _isOpeningApp ? null : _handleOpenZaloPayApp,
                  icon: _isOpeningApp
                      ? const SizedBox(
                          width: 18,
                          height: 18,
                          child: CircularProgressIndicator(
                            strokeWidth: 2,
                            color: AppColors.pureWhite,
                          ),
                        )
                      : const Icon(Icons.open_in_new_rounded, size: 18),
                  label: const Text(
                    'Thanh toán qua app ZaloPay Sandbox',
                    style: TextStyle(fontWeight: FontWeight.bold),
                  ),
                  style: ElevatedButton.styleFrom(
                    backgroundColor: const Color(0xFF0068FF),
                    foregroundColor: AppColors.pureWhite,
                    shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedLg),
                  ),
                ),
              ),
              const SizedBox(height: 8),
            ],
            if (!_isDriverQrOnly && session.orderUrl.isNotEmpty) ...[
              SizedBox(
                width: double.infinity,
                height: 44,
                child: OutlinedButton.icon(
                  onPressed: _handleOpenBrowser,
                  icon: const Icon(Icons.language_rounded, size: 18),
                  label: const Text('Mở trang thanh toán ZaloPay'),
                  style: OutlinedButton.styleFrom(
                    foregroundColor: const Color(0xFF0068FF),
                    side: const BorderSide(color: Color(0xFF0068FF)),
                    shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedLg),
                  ),
                ),
              ),
              const SizedBox(height: 8),
            ],
            TextButton.icon(
              onPressed: _isQuerying ? null : () => _pollStatus(forceImmediate: true),
              icon: const Icon(Icons.sync_rounded, size: 16),
              label: const Text('Kiểm tra trạng thái'),
            ),
          ],
        );
    }
  }
}
