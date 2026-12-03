import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:velocity_mobile/services/payment_service.dart';
import 'package:velocity_mobile/services/zalopay_sdk_service.dart';
import 'package:velocity_mobile/widgets/zalopay_payment_dialog.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('ZaloPaySdkService', () {
    const channel = MethodChannel('com.velocity.slp/zalopay_test');
    final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;

    tearDown(() {
      messenger.setMockMethodCallHandler(channel, null);
    });

    test('parse SUCCESS, CANCELLED và PAYMENT_APP_NOT_FOUND từ MethodChannel', () async {
      final sdk = ZaloPaySdkService(
        channel: channel,
        androidSupportedOverride: () => true,
      );

      messenger.setMockMethodCallHandler(channel, (call) async {
        expect(call.method, 'payOrder');
        final token = (call.arguments as Map)['zpTransToken'];
        if (token == 'tok_ok') {
          return {'status': 'SUCCESS', 'transactionId': 'zp_1', 'appTransId': '261201_1'};
        }
        if (token == 'tok_cancel') {
          return {'status': 'CANCELLED', 'appTransId': '261201_2'};
        }
        return {'status': 'ERROR', 'errorCode': 'PAYMENT_APP_NOT_FOUND'};
      });

      final r1 = await sdk.payOrder('tok_ok');
      expect(r1.status, ZaloPaySdkStatus.success);
      expect(r1.transactionId, 'zp_1');

      final r2 = await sdk.payOrder('tok_cancel');
      expect(r2.status, ZaloPaySdkStatus.cancelled);

      final r3 = await sdk.payOrder('tok_missing');
      expect(r3.status, ZaloPaySdkStatus.appNotFound);
      expect(r3.errorCode, 'PAYMENT_APP_NOT_FOUND');
    });

    test('trả appNotFound khi không phải Android', () async {
      final sdk = ZaloPaySdkService(
        channel: channel,
        androidSupportedOverride: () => false,
      );
      final res = await sdk.payOrder('tok_any');
      expect(res.isAppNotFound, isTrue);
    });
  });

  group('evaluateZaloPayQueryStatus', () {
    test('phân loại chuẩn SUCCESS, EXPIRED (-54), PROCESSING (3) và FAILED (-63)', () {
      expect(
        evaluateZaloPayQueryStatus(
          const ZaloPayQueryStatusData(
            success: true,
            returnCode: 1,
            isProcessing: false,
            amount: 30000,
            localTransactionStatus: 'SUCCESS',
          ),
        ).outcome,
        ZaloPayPollOutcome.success,
      );

      expect(
        evaluateZaloPayQueryStatus(
          const ZaloPayQueryStatusData(
            success: false,
            returnCode: 2,
            subReturnCode: -54,
            isProcessing: false,
            amount: 30000,
            localTransactionStatus: 'EXPIRED',
          ),
        ).outcome,
        ZaloPayPollOutcome.expired,
      );

      expect(
        evaluateZaloPayQueryStatus(
          const ZaloPayQueryStatusData(
            success: false,
            returnCode: 3,
            isProcessing: true,
            amount: 30000,
            localTransactionStatus: 'PENDING',
          ),
        ).outcome,
        ZaloPayPollOutcome.processing,
      );

      final failed = evaluateZaloPayQueryStatus(
        const ZaloPayQueryStatusData(
          success: false,
          returnCode: 2,
          subReturnCode: -63,
          isProcessing: false,
          amount: 30000,
          localTransactionStatus: 'FAILED',
        ),
      );
      expect(failed.outcome, ZaloPayPollOutcome.failed);
      expect(failed.message, contains('-63'));
    });
  });

  group('ZaloPayPaymentDialog Widget', () {
    const channel = MethodChannel('com.velocity.slp/zalopay_widget_test');
    final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;

    tearDown(() {
      messenger.setMockMethodCallHandler(channel, null);
    });

    testWidgets(
      'SDK trả SUCCESS KHÔNG tự chốt paid mà phải chờ server /query trả SUCCESS',
      (tester) async {
        final sdk = ZaloPaySdkService(
          channel: channel,
          androidSupportedOverride: () => true,
        );
        messenger.setMockMethodCallHandler(channel, (_) async {
          return {'status': 'SUCCESS', 'transactionId': 'zp_client_ok'};
        });

        var queryReturnCode = 3; // Lần đầu server vẫn đang processing
        var successCallbackCalls = 0;

        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: ZaloPayPaymentDialog(
                orderId: 'ord-1',
                orderCode: 'ORD-001',
                expectedAmount: 27000,
                sdkService: sdk,
                getStoredRoleFn: () async => 'CUSTOMER',
                createOrderFn: ({required orderId, transactionType = 'PREPAY_SHIPPING', description, initiatedBy}) async => (
                  success: true,
                  message: 'OK',
                  data: const ZaloPayCreateOrderData(
                    merchantTransCode: '261201_0001',
                    orderUrl: 'https://qcgateway.zalopay.vn/openinapp?order=abc',
                    zpTransToken: 'zp_tok_001',
                    qrCode: 'https://qcgateway.zalopay.vn/openinapp?order=abc',
                    returnCode: 1,
                    amount: 27000,
                  ),
                ),
                queryStatusFn: (appTransId) async => (
                  success: true,
                  message: 'OK',
                  data: ZaloPayQueryStatusData(
                    success: queryReturnCode == 1,
                    returnCode: queryReturnCode,
                    isProcessing: queryReturnCode == 3,
                    amount: 27000,
                    localTransactionStatus: queryReturnCode == 1 ? 'SUCCESS' : 'PENDING',
                  ),
                ),
                onPaymentSuccess: () => successCallbackCalls++,
              ),
            ),
          ),
        );

        await tester.pump();
        expect(find.text('Thanh toán qua app ZaloPay Sandbox'), findsOneWidget);
        expect(find.text('Mở trang thanh toán ZaloPay'), findsOneWidget);

        // Bấm nút mở app ZaloPay Sandbox -> SDK trả SUCCESS nhưng server còn returnCode=3
        await tester.tap(find.text('Thanh toán qua app ZaloPay Sandbox'));
        await tester.pump();

        expect(successCallbackCalls, 0);
        expect(find.text('Thanh toán thành công!'), findsNothing);

        // Khi server /query xác nhận returnCode=1 -> mới chuyển thành công
        queryReturnCode = 1;
        await tester.ensureVisible(find.text('Kiểm tra trạng thái'));
        await tester.tap(find.text('Kiểm tra trạng thái'));
        await tester.pump();

        expect(successCallbackCalls, 1);
        expect(find.text('Thanh toán thành công!'), findsOneWidget);
      },
    );

    testWidgets(
      'Khi chưa cài app ZaloPay Sandbox (PAYMENT_APP_NOT_FOUND) -> hiện hướng dẫn fallback và vẫn mở được trình duyệt',
      (tester) async {
        final sdk = ZaloPaySdkService(
          channel: channel,
          androidSupportedOverride: () => true,
        );
        messenger.setMockMethodCallHandler(channel, (_) async {
          return {'status': 'ERROR', 'errorCode': 'PAYMENT_APP_NOT_FOUND'};
        });

        Uri? launchedUri;

        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: ZaloPayPaymentDialog(
                orderId: 'ord-2',
                orderCode: 'ORD-002',
                sdkService: sdk,
                getStoredRoleFn: () async => 'CUSTOMER',
                createOrderFn: ({required orderId, transactionType = 'PREPAY_SHIPPING', description, initiatedBy}) async => (
                  success: true,
                  message: 'OK',
                  data: const ZaloPayCreateOrderData(
                    merchantTransCode: '261201_0002',
                    orderUrl: 'https://qcgateway.zalopay.vn/openinapp?order=fallback',
                    zpTransToken: 'zp_tok_002',
                    returnCode: 1,
                    amount: 35000,
                  ),
                ),
                queryStatusFn: (_) async => (
                  success: true,
                  message: 'OK',
                  data: const ZaloPayQueryStatusData(
                    success: false,
                    returnCode: 3,
                    isProcessing: true,
                    amount: 35000,
                    localTransactionStatus: 'PENDING',
                  ),
                ),
                launchUrlFn: (uri) async {
                  launchedUri = uri;
                  return true;
                },
              ),
            ),
          ),
        );

        await tester.pump();
        await tester.tap(find.text('Thanh toán qua app ZaloPay Sandbox'));
        await tester.pump();

        expect(find.textContaining('chưa cài app ZaloPay Sandbox'), findsOneWidget);

        await tester.ensureVisible(find.text('Mở trang thanh toán ZaloPay'));
        await tester.tap(find.text('Mở trang thanh toán ZaloPay'));
        await tester.pump();

        expect(
          launchedUri?.toString(),
          'https://qcgateway.zalopay.vn/openinapp?order=fallback',
        );
      },
    );

    testWidgets(
      'Role SHIPPER luôn ẩn nút mở app & web ZaloPay kể cả với PREPAY_SHIPPING; role CUSTOMER vẫn hiển thị đầy đủ',
      (tester) async {
        final sdk = ZaloPaySdkService(
          channel: channel,
          androidSupportedOverride: () => true,
        );

        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: ZaloPayPaymentDialog(
                key: const ValueKey('role-shipper'),
                orderId: 'ord-role-1',
                orderCode: 'ORD-ROLE-1',
                transactionType: 'PREPAY_SHIPPING',
                sdkService: sdk,
                getStoredRoleFn: () async => 'SHIPPER',
                createOrderFn: ({required orderId, transactionType = 'PREPAY_SHIPPING', description, initiatedBy}) async => (
                  success: true,
                  message: 'OK',
                  data: const ZaloPayCreateOrderData(
                    merchantTransCode: '261203_ROLE_1',
                    orderUrl: 'https://qcgateway.zalopay.vn/openinapp?order=role1',
                    zpTransToken: 'zp_tok_role_1',
                    qrCode: 'https://qcgateway.zalopay.vn/openinapp?order=role1',
                    returnCode: 1,
                    amount: 20500,
                  ),
                ),
                queryStatusFn: (_) async => (
                  success: true,
                  message: 'OK',
                  data: const ZaloPayQueryStatusData(
                    success: false,
                    returnCode: 3,
                    isProcessing: true,
                    amount: 20500,
                    localTransactionStatus: 'PENDING',
                  ),
                ),
              ),
            ),
          ),
        );

        await tester.pump();
        expect(find.text('Thanh toán qua app ZaloPay Sandbox'), findsNothing);
        expect(find.text('Mở trang thanh toán ZaloPay'), findsNothing);
        expect(find.textContaining('Khách hàng mở app ZaloPay'), findsOneWidget);

        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: ZaloPayPaymentDialog(
                key: const ValueKey('role-customer'),
                orderId: 'ord-role-2',
                orderCode: 'ORD-ROLE-2',
                transactionType: 'PREPAY_SHIPPING',
                sdkService: sdk,
                getStoredRoleFn: () async => 'CUSTOMER',
                createOrderFn: ({required orderId, transactionType = 'PREPAY_SHIPPING', description, initiatedBy}) async => (
                  success: true,
                  message: 'OK',
                  data: const ZaloPayCreateOrderData(
                    merchantTransCode: '261203_ROLE_2',
                    orderUrl: 'https://qcgateway.zalopay.vn/openinapp?order=role2',
                    zpTransToken: 'zp_tok_role_2',
                    qrCode: 'https://qcgateway.zalopay.vn/openinapp?order=role2',
                    returnCode: 1,
                    amount: 20500,
                  ),
                ),
                queryStatusFn: (_) async => (
                  success: true,
                  message: 'OK',
                  data: const ZaloPayQueryStatusData(
                    success: false,
                    returnCode: 3,
                    isProcessing: true,
                    amount: 20500,
                    localTransactionStatus: 'PENDING',
                  ),
                ),
              ),
            ),
          ),
        );

        await tester.pump();
        expect(find.text('Thanh toán qua app ZaloPay Sandbox'), findsOneWidget);
        expect(find.text('Mở trang thanh toán ZaloPay'), findsOneWidget);
      },
    );
  });

  test('resolveZaloPayApiErrorMessage map errorCode sang tiếng Việt thân thiện và fallback đúng', () {
    expect(
      resolveZaloPayApiErrorMessage(
        errorCode: 'RECEIVER_PAYS_SHIPPING',
        backendMessage: 'raw msg',
        defaultFallback: 'fallback',
      ),
      'Đơn hàng do người nhận trả cước nên không hỗ trợ thanh toán trước.',
    );

    expect(
      resolveZaloPayApiErrorMessage(
        errorCode: 'ZALOPAY_PICKUP_NOT_ASSIGNED',
        backendMessage: 'raw msg',
        defaultFallback: 'fallback',
      ),
      'Đơn hàng này không thuộc lộ trình lấy hàng được phân công cho bạn.',
    );

    expect(
      resolveZaloPayApiErrorMessage(
        errorCode: 'UNKNOWN_FUTURE_CODE',
        backendMessage: 'Thông báo trực tiếp từ máy chủ',
        defaultFallback: 'fallback',
      ),
      'Thông báo trực tiếp từ máy chủ',
    );

    expect(
      resolveZaloPayApiErrorMessage(
        errorCode: null,
        backendMessage: '   ',
        defaultFallback: 'Lỗi mặc định',
      ),
      'Lỗi mặc định',
    );
  });
}
