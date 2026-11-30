import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:velocity_mobile/core/constants/app_constants.dart';
import 'package:velocity_mobile/models/customer_chat_message.dart';
import 'package:velocity_mobile/screens/customer/chat/controllers/customer_chat_timeout_controller.dart';
import 'package:velocity_mobile/screens/customer/chat/customer_chat_screen.dart';
import 'package:velocity_mobile/screens/customer/chat/widgets/action_confirmation_card.dart';
import 'package:velocity_mobile/screens/customer/chat/widgets/draft_order_card.dart';
import 'package:velocity_mobile/screens/customer/chat/widgets/escalation_card.dart';
import 'package:velocity_mobile/screens/customer/chat/widgets/order_list_interactive_card.dart';
import 'package:velocity_mobile/screens/customer/chat/widgets/order_picker_sheet.dart';

void main() {
  group('CustomerChatMessage.fromJson', () {
    test('parses history payload safely with toolsUsed and actionData', () {
      final msg = CustomerChatMessage.fromJson({
        'id': 'm1',
        'sender': 'ai',
        'text': 'Đơn hàng đang giao',
        'toolsUsed': ['track_order'],
        'actionData': {'isEscalation': true, 'hotline': '1900-6868'},
        'createdAt': '2026-11-28T01:00:00.000Z',
      });

      expect(msg.id, 'm1');
      expect(msg.isUser, isFalse);
      expect(msg.text, 'Đơn hàng đang giao');
      expect(msg.toolsUsed, ['track_order']);
      expect(msg.actionData?['isEscalation'], isTrue);
      expect(msg.createdAt, isNotNull);
    });
  });

  group('CustomerChatTimeoutController', () {
    test('triggers REMINDER_3M and CLOSE_5M callbacks properly', () async {
      DateTime fakeNow = DateTime(2026, 11, 28, 8, 0, 0);
      final List<String> calls = [];
      String? reminded;
      String? closed;

      final controller = CustomerChatTimeoutController(
        timeoutCheck: ({required conversationId, required action}) async {
          calls.add(action);
          return {
            'success': true,
            'action': action == 'REMINDER_3M' ? 'REMINDED' : 'CLOSED',
            'message': {'text': action == 'REMINDER_3M' ? 'Nhắc 3p' : 'Đóng 5p'},
          };
        },
        now: () => fakeNow,
        remindAfter: const Duration(seconds: 180),
        closeAfter: const Duration(seconds: 300),
        onReminder: (t) => reminded = t,
        onClosed: (t) => closed = t,
      );

      controller.syncState(
        conversationId: 'conv-cust-1',
        isClosed: false,
        lastAiReplyTimestamp: fakeNow,
      );

      fakeNow = fakeNow.add(const Duration(seconds: 180));
      controller.checkBackgroundTimeout();
      await Future<void>.delayed(Duration.zero);
      expect(calls, ['REMINDER_3M']);
      expect(reminded, 'Nhắc 3p');

      fakeNow = fakeNow.add(const Duration(seconds: 120));
      controller.checkBackgroundTimeout();
      await Future<void>.delayed(Duration.zero);
      expect(calls, ['REMINDER_3M', 'CLOSE_5M']);
      expect(closed, 'Đóng 5p');
      expect(controller.isClosed, isTrue);

      controller.dispose();
    });
  });

  group('Customer Chat Action Cards', () {
    testWidgets('ActionConfirmationCard confirms CONFIRM_CREATE_ORDER with coordinates', (tester) async {
      String? confirmedToken;
      String? confirmedType;
      Map<String, double>? confirmedCoords;

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SingleChildScrollView(
              child: ActionConfirmationCard(
                actionData: const {
                  'requiresConfirmation': true,
                  'actionType': 'CONFIRM_CREATE_ORDER',
                  'confirmationToken': 'act_test_123',
                  'expiresInSeconds': 300,
                  'details': {
                    'receiverName': 'Nguyễn Văn A',
                    'receiverPhone': '0912345678',
                    'deliveryAddress': '185 Đình Phong Phú',
                    'deliveryLatitude': 10.83458,
                    'deliveryLongitude': 106.78274,
                    'serviceCode': 'STANDARD',
                    'pickupType': 'PICKUP',
                    'weightKg': 2,
                    'totalShippingFee': 25000,
                    'codAmount': 100000,
                    'totalOrderAmount': 125000,
                  },
                },
                onConfirm: ({required actionToken, required actionType, customCoordinates}) async {
                  confirmedToken = actionToken;
                  confirmedType = actionType;
                  confirmedCoords = customCoordinates;
                  return {'success': true, 'message': 'Đơn ORD-NEW-001 đã được tạo!'};
                },
                onCancel: (_) async {},
              ),
            ),
          ),
        ),
      );

      expect(find.text('XÁC NHẬN ĐẶT ĐƠN VẬN CHUYỂN'), findsOneWidget);
      expect(find.text('Xác nhận đặt đơn hàng'), findsOneWidget);

      await tester.tap(find.text('Xác nhận đặt đơn hàng'));
      await tester.pumpAndSettle();

      expect(confirmedToken, 'act_test_123');
      expect(confirmedType, 'CONFIRM_CREATE_ORDER');
      expect(confirmedCoords?['lat'], closeTo(10.83458, 0.0001));
      expect(find.text('Đã hoàn tất thành công!'), findsOneWidget);
      expect(find.text('Đơn ORD-NEW-001 đã được tạo!'), findsOneWidget);
    });

    testWidgets('ActionConfirmationCard marks expired when messageCreatedAt passed TTL', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: ActionConfirmationCard(
              messageCreatedAt: DateTime.now().subtract(const Duration(minutes: 6)),
              actionData: const {
                'requiresConfirmation': true,
                'actionType': 'CANCEL_ORDER',
                'orderCode': 'ORD-OLD-1',
                'confirmationToken': 'act_old',
                'expiresInSeconds': 300,
              },
              onConfirm: ({required actionToken, required actionType, customCoordinates}) async =>
                  {'success': true},
              onCancel: (_) async {},
            ),
          ),
        ),
      );

      expect(find.text('Yêu cầu đã hết hạn sau 5 phút'), findsOneWidget);
      expect(find.text('Xác nhận hủy đơn'), findsNothing);
    });

    testWidgets('OrderListInteractiveCard triggers quick prompt on tap', (tester) async {
      String? sentPrompt;

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: OrderListInteractiveCard(
              orders: const [
                {
                  'orderCode': 'ORD-TEST-01',
                  'status': 'OUT_FOR_DELIVERY',
                  'receiverName': 'Trần B',
                  'deliveryAddress': '97 Man Thiện',
                },
              ],
              onQuickPrompt: (p) => sentPrompt = p,
            ),
          ),
        ),
      );

      expect(find.text('ORD-TEST-01'), findsOneWidget);
      expect(find.text('Đang đi giao'), findsOneWidget);

      await tester.tap(find.text('Tra cứu'));
      expect(sentPrompt, 'Kiểm tra vị trí đơn hàng ORD-TEST-01 của tôi');
    });

    testWidgets('DraftOrderCard and EscalationCard render VND currency and CSKH channels', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SingleChildScrollView(
              child: Column(
                children: const [
                  DraftOrderCard(
                    actionData: {
                      'isDraftOrder': true,
                      'draftData': {
                        'receiverName': 'Lê C',
                        'receiverPhone': '0988776655',
                        'deliveryAddress': '4 Đường D1',
                        'serviceCode': 'EXPRESS',
                        'pickupType': 'PICKUP',
                        'weightKg': 1.5,
                        'totalShippingFee': 32000,
                        'codAmount': 0,
                        'totalOrderAmount': 32000,
                      },
                    },
                  ),
                  EscalationCard(
                    actionData: {
                      'isEscalation': true,
                      'hotline': '1900-6868',
                      'zaloOA': 'https://zalo.me/velocity_logistics',
                    },
                  ),
                ],
              ),
            ),
          ),
        ),
      );

      expect(find.text('BẢN XEM TRƯỚC ĐƠN HÀNG NHÁP'), findsOneWidget);
      expect(find.text('32.000 đ'), findsWidgets);
      expect(find.text('1900-6868'), findsOneWidget);
      expect(find.text('Zalo OA Velocity'), findsOneWidget);
    });
  });

  group('CustomerChatScreen Role Guard', () {
    testWidgets('blocks non-CUSTOMER role from opening customer chatbot', (tester) async {
      FlutterSecureStorage.setMockInitialValues({
        AppConstants.tokenKey: 'fake-jwt-token',
        AppConstants.userRoleKey: 'SHIPPER',
      });

      await tester.pumpWidget(
        const MaterialApp(
          home: CustomerChatScreen(),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Trợ lý AI CSKH chỉ dành cho tài khoản Khách hàng.'), findsOneWidget);
      expect(find.text('Đăng nhập lại'), findsOneWidget);
    });

    testWidgets('blocks unauthenticated session with missing token', (tester) async {
      FlutterSecureStorage.setMockInitialValues({});

      await tester.pumpWidget(
        const MaterialApp(
          home: CustomerChatScreen(),
        ),
      );
      await tester.pumpAndSettle();

      expect(
        find.text('Vui lòng đăng nhập tài khoản Khách hàng để sử dụng Trợ lý AI.'),
        findsOneWidget,
      );
      expect(find.text('Đăng nhập lại'), findsOneWidget);
    });
  });

  group('OrderPickerSheet', () {
    testWidgets('filters orders and emits prompt on quick action tap', (tester) async {
      String? pickedPrompt;

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: OrderPickerSheet(
              fetchOrdersOverride: () async => [
                {
                  'orderCode': 'ORD-PICK-01',
                  'status': 'CREATED',
                  'receiverName': 'Phạm Minh',
                  'receiverPhone': '0901112223',
                  'deliveryAddressText': '12 Lê Văn Việt',
                },
                {
                  'orderCode': 'ORD-PICK-02',
                  'status': 'DELIVERED',
                  'receiverName': 'Trần Hoa',
                  'receiverPhone': '0909998887',
                  'deliveryAddressText': '99 Võ Văn Ngân',
                },
              ],
              onSelectPrompt: (p) => pickedPrompt = p,
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('ORD-PICK-01'), findsOneWidget);
      expect(find.text('ORD-PICK-02'), findsOneWidget);

      await tester.enterText(find.byType(TextField), 'ORD-PICK-01');
      await tester.pumpAndSettle();

      expect(
        find.descendant(
          of: find.byType(ListView),
          matching: find.text('ORD-PICK-01'),
        ),
        findsOneWidget,
      );
      expect(find.text('ORD-PICK-02'), findsNothing);

      await tester.tap(find.text('Tra cứu'));
      await tester.pumpAndSettle();

      expect(pickedPrompt, 'Kiểm tra vị trí đơn hàng ORD-PICK-01 của tôi');
    });
  });
}
