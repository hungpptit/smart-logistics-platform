import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:velocity_mobile/screens/customer/widgets/order_route_checklist_card.dart';

void main() {
  testWidgets('OrderRouteChecklistCard renders completed, current, upcoming and toggles raw history', (tester) async {
    await tester.pumpWidget(
      const MaterialApp(
        home: Scaffold(
          body: SingleChildScrollView(
            child: OrderRouteChecklistCard(
              checklist: [
                {
                  'key': 'CREATED',
                  'title': 'Đã tạo đơn hàng',
                  'subtitle': 'Đơn hàng được khởi tạo',
                  'state': 'completed',
                  'isDone': true,
                  'timestamp': '2026-11-28T02:00:00.000Z',
                },
                {
                  'key': 'PICKUP',
                  'title': 'Lấy hàng tận nơi',
                  'subtitle': 'Shipper Đỗ Văn Nam đang di chuyển',
                  'state': 'current',
                  'isDone': true,
                  'timestamp': '2026-11-28T02:30:00.000Z',
                  'actor': 'SHP_TANGNHONPHU_1',
                },
                {
                  'key': 'DELIVERED',
                  'title': 'Giao hàng thành công',
                  'subtitle': 'Dự kiến hoàn tất bàn giao',
                  'state': 'upcoming',
                  'isDone': false,
                },
              ],
              statusHistory: [
                {
                  'status': 'CREATED',
                  'reason': 'Khởi tạo thành công',
                  'createdAt': '2026-11-28T02:00:00.000Z',
                },
              ],
            ),
          ),
        ),
      ),
    );

    expect(find.text('2/3 chặng'), findsOneWidget);
    expect(find.text('Đã tạo đơn hàng'), findsOneWidget);
    expect(find.text('Lấy hàng tận nơi'), findsOneWidget);
    expect(find.text('Giao hàng thành công'), findsOneWidget);
    expect(find.text('HIỆN TẠI'), findsOneWidget);
    expect(find.byIcon(Icons.check), findsNWidgets(2));

    await tester.tap(find.text('Xem nhật ký sự kiện chi tiết (1)'));
    await tester.pumpAndSettle();

    expect(find.text('"Khởi tạo thành công"'), findsOneWidget);
  });
}
