import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:velocity_mobile/core/theme/app_colors.dart';
import 'package:velocity_mobile/screens/driver/widgets/stop_card.dart';

Map<String, dynamic> _buildStopCardData({
  int index = 1,
  String stopType = 'DELIVERY',
  String title = 'Điểm giao hàng',
  String status = 'ĐANG THỰC HIỆN',
  String stopStatus = 'ARRIVED',
  String orderStatus = 'OUT_FOR_DELIVERY',
  bool isActive = true,
  bool isCheckedIn = false,
  bool isLinehaul = false,
  String? facilityId,
  String? contactName,
  String? contactPhone,
  String? senderName,
  String? senderPhone,
  String? receiverNameRaw,
  String? receiverPhone,
}) {
  return {
    'index': index,
    'sequence': index,
    'orderCode': 'ORD-CALL-00$index',
    'stopType': stopType,
    'isPickup': stopType == 'PICKUP',
    'title': title,
    'address': '160 Đường Man Thiện, P. Tăng Nhơn Phú A, TP. Thủ Đức',
    'packages': 2,
    'eta': 'Chờ giao',
    'status': status,
    'stopStatus': stopStatus,
    'orderStatus': orderStatus,
    'isActive': isActive,
    'isCheckedIn': isCheckedIn,
    'isLinehaul': isLinehaul,
    'facilityId': facilityId,
    'contactName': contactName,
    'contactPhone': contactPhone,
    'senderName': senderName,
    'senderPhone': senderPhone,
    'receiverNameRaw': receiverNameRaw,
    'receiverPhone': receiverPhone,
    'latitude': 10.8509,
    'longitude': 106.7885,
  };
}

void main() {
  group('StopCard phone call button', () {
    testWidgets(
      'active PICKUP stop with valid senderPhone renders >=44x44 enabled button, highlights card border, confirms dialog and dials without triggering card tap',
      (tester) async {
        bool cardTapped = false;
        Uri? dialedUri;

        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: StopCard(
                stop: _buildStopCardData(
                  stopType: 'PICKUP',
                  title: 'Điểm lấy hàng',
                  orderStatus: 'PICKING',
                  senderName: 'Shop Thời Trang A',
                  senderPhone: '+84 901 234 567',
                ),
                onTap: () => cardTapped = true,
                phoneCanLaunchChecker: (_) async => true,
                phoneUrlLauncher: (uri, {mode = LaunchMode.platformDefault}) async {
                  dialedUri = uri;
                  return true;
                },
              ),
            ),
          ),
        );

        final callBtn = find.byKey(const Key('stop_card_call_button'));
        final callCircle = find.byKey(const Key('stop_card_call_button_circle'));
        final directionsBtn = find.byKey(const Key('stop_card_directions_button'));
        expect(callBtn, findsOneWidget);
        expect(callCircle, findsOneWidget);
        expect(directionsBtn, findsOneWidget);

        // Touch target must be >= 44x44 and not overlap the directions button
        final Rect callTapRect = tester.getRect(callBtn);
        final Rect directionsRect = tester.getRect(directionsBtn);
        expect(callTapRect.width, greaterThanOrEqualTo(44.0));
        expect(callTapRect.height, greaterThanOrEqualTo(44.0));
        expect(callTapRect.overlaps(directionsRect), false);

        // Visible call circle & icon must match the directions button size and vertical alignment
        final Rect callCircleRect = tester.getRect(callCircle);
        expect(callCircleRect.size, directionsRect.size);
        expect(callCircleRect.center.dy, closeTo(directionsRect.center.dy, 0.01));

        final Icon callIcon = tester.widget<Icon>(find.byIcon(Icons.phone_rounded));
        final Icon directionsIcon =
            tester.widget<Icon>(find.byIcon(Icons.directions_rounded));
        expect(callIcon.size, directionsIcon.size);

        // Active card border should be highlighted with AppColors.logisticsRed
        final Container cardContainer = tester.widget<Container>(
          find
              .descendant(
                of: find.byType(StopCard),
                matching: find.byWidgetPredicate(
                  (w) =>
                      w is Container &&
                      w.decoration is BoxDecoration &&
                      (w.decoration as BoxDecoration).border != null,
                ),
              )
              .first,
        );
        final Border border =
            (cardContainer.decoration as BoxDecoration).border as Border;
        expect(border.top.color, AppColors.logisticsRed);

        // Tap call button -> confirmation dialog opens, card onTap is NOT triggered
        await tester.tap(callBtn);
        await tester.pumpAndSettle();

        expect(cardTapped, false);
        expect(find.text('Gọi cho Shop Thời Trang A?'), findsOneWidget);
        expect(find.textContaining('0901'), findsNothing);

        // Confirm call -> tel: URI is launched
        await tester.tap(find.text('Gọi ngay'));
        await tester.pumpAndSettle();
        expect(dialedUri.toString(), 'tel:0901234567');
      },
    );

    testWidgets(
      'past stop (ĐÃ LẤY HÀNG / GIAO THẤT BẠI) shows disabled button and SnackBar on tap',
      (tester) async {
        bool cardTapped = false;

        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: StopCard(
                stop: _buildStopCardData(
                  status: 'GIAO THẤT BẠI',
                  stopStatus: 'FAILED',
                  orderStatus: 'DELIVERY_FAILED',
                  isActive: false,
                  isCheckedIn: true,
                  receiverNameRaw: 'Nguyễn Văn B',
                  receiverPhone: '0918600001',
                ),
                onTap: () => cardTapped = true,
              ),
            ),
          ),
        );

        final callBtn = find.byKey(const Key('stop_card_call_button'));
        final callCircle = find.byKey(const Key('stop_card_call_button_circle'));
        expect(callBtn, findsOneWidget);
        expect(callCircle, findsOneWidget);
        expect(find.byKey(const Key('stop_card_directions_button')), findsNothing);

        // Disabled call button without directions button keeps the same 32x32 visible size & >=44x44 tap target
        final Size tapSize = tester.getSize(callBtn);
        expect(tapSize.width, greaterThanOrEqualTo(44.0));
        expect(tapSize.height, greaterThanOrEqualTo(44.0));
        expect(tester.getSize(callCircle), const Size(32.0, 32.0));
        final Icon callIcon = tester.widget<Icon>(find.byIcon(Icons.phone_rounded));
        expect(callIcon.size, 17.0);

        await tester.tap(callBtn);
        await tester.pump();

        expect(cardTapped, false);
        expect(find.text('Chỉ gọi được cho điểm đang thực hiện'), findsOneWidget);
      },
    );

    testWidgets(
      'upcoming stop (TIẾP THEO) shows disabled button and SnackBar on tap',
      (tester) async {
        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: StopCard(
                stop: _buildStopCardData(
                  index: 2,
                  status: 'TIẾP THEO',
                  isActive: false,
                  receiverNameRaw: 'Trần Minh Khôi',
                  receiverPhone: '0918600002',
                ),
              ),
            ),
          ),
        );

        final callBtn = find.byKey(const Key('stop_card_call_button'));
        final callCircle = find.byKey(const Key('stop_card_call_button_circle'));
        expect(callBtn, findsOneWidget);
        expect(callCircle, findsOneWidget);
        expect(find.byKey(const Key('stop_card_directions_button')), findsNothing);

        // Disabled call button without directions button keeps the same 32x32 visible size & >=44x44 tap target
        final Size tapSize = tester.getSize(callBtn);
        expect(tapSize.width, greaterThanOrEqualTo(44.0));
        expect(tapSize.height, greaterThanOrEqualTo(44.0));
        expect(tester.getSize(callCircle), const Size(32.0, 32.0));
        final Icon callIcon = tester.widget<Icon>(find.byIcon(Icons.phone_rounded));
        expect(callIcon.size, 17.0);

        await tester.tap(callBtn);
        await tester.pump();

        expect(find.text('Chỉ gọi được cho điểm đang thực hiện'), findsOneWidget);
      },
    );

    testWidgets(
      'active stop without valid phone shows disabled button and SnackBar "Chưa có số điện thoại" without opening card details',
      (tester) async {
        bool cardTapped = false;

        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: StopCard(
                stop: _buildStopCardData(
                  isActive: true,
                  status: 'ĐANG THỰC HIỆN',
                  receiverNameRaw: 'Khách Thiếu SĐT',
                  receiverPhone: '0000000000',
                ),
                onTap: () => cardTapped = true,
              ),
            ),
          ),
        );

        final callBtn = find.byKey(const Key('stop_card_call_button'));
        final callCircle = find.byKey(const Key('stop_card_call_button_circle'));
        final directionsBtn = find.byKey(const Key('stop_card_directions_button'));
        expect(callBtn, findsOneWidget);
        expect(callCircle, findsOneWidget);
        expect(directionsBtn, findsOneWidget);

        // Disabled call button beside directions button keeps matching 32x32 visible size & non-overlapping >=44x44 tap target
        final Rect callTapRect = tester.getRect(callBtn);
        final Rect directionsRect = tester.getRect(directionsBtn);
        expect(callTapRect.width, greaterThanOrEqualTo(44.0));
        expect(callTapRect.height, greaterThanOrEqualTo(44.0));
        expect(callTapRect.overlaps(directionsRect), false);
        expect(tester.getSize(callCircle), directionsRect.size);
        final Icon callIcon = tester.widget<Icon>(find.byIcon(Icons.phone_rounded));
        expect(callIcon.size, 17.0);

        await tester.tap(callBtn);
        await tester.pump();

        expect(cardTapped, false);
        expect(find.text('Chưa có số điện thoại'), findsOneWidget);
      },
    );

    testWidgets('Linehaul / HUB stop hides call button completely', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: StopCard(
              stop: _buildStopCardData(
                stopType: 'HUB',
                title: 'Điểm xuất thùng trung chuyển',
                isLinehaul: true,
                facilityId: 'fac-1',
                isActive: true,
                status: 'CHỜ BỐC HÀNG',
                contactPhone: '0901234567',
              ),
            ),
          ),
        ),
      );

      expect(find.byKey(const Key('stop_card_call_button')), findsNothing);
      expect(find.byIcon(Icons.phone_rounded), findsNothing);
    });

    testWidgets(
      'dialer launch failure shows SnackBar "Không mở được trình gọi điện trên máy này"',
      (tester) async {
        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: StopCard(
                stop: _buildStopCardData(
                  isActive: true,
                  status: 'ĐANG THỰC HIỆN',
                  receiverNameRaw: 'Nguyễn Thị Lan Anh',
                  receiverPhone: '0918600001',
                ),
                phoneCanLaunchChecker: (_) async => false,
                phoneUrlLauncher: (_, {mode = LaunchMode.platformDefault}) async => false,
              ),
            ),
          ),
        );

        await tester.tap(find.byKey(const Key('stop_card_call_button')));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Gọi ngay'));
        await tester.pumpAndSettle();

        expect(
          find.text('Không mở được trình gọi điện trên máy này'),
          findsOneWidget,
        );
      },
    );
  });
}
