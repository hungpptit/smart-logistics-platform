import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:latlong2/latlong.dart';
import 'package:velocity_mobile/screens/driver/mappers/driver_stop_cluster_helper.dart';
import 'package:velocity_mobile/screens/driver/widgets/map_stop_pin.dart';

void main() {
  group('groupDriverStopsByLocation', () {
    test('groups 3 orders at the same location into point #1 with orderCount 3', () {
      final stops = [
        {
          'index': 1,
          'orderCode': 'ORD-001',
          'address': '120 Man Thiện, TP. Thủ Đức',
          'latitude': 10.8481,
          'longitude': 106.7861,
          'status': 'ĐÃ LẤY HÀNG',
          'isCheckedIn': true,
        },
        {
          'index': 2,
          'orderCode': 'ORD-002',
          'address': '120 Man Thiện, TP. Thủ Đức',
          'latitude': 10.8481,
          'longitude': 106.7861,
          'status': 'ĐANG THỰC HIỆN',
          'isCheckedIn': false,
        },
        {
          'index': 3,
          'orderCode': 'ORD-003',
          'address': '120 Man Thiện, TP. Thủ Đức',
          'latitude': 10.84812,
          'longitude': 106.78612,
          'status': 'TIẾP THEO',
          'isCheckedIn': false,
        },
        {
          'index': 4,
          'orderCode': 'ORD-004',
          'address': '29 Lê Văn Việt, TP. Thủ Đức',
          'latitude': 10.8440,
          'longitude': 106.7740,
          'status': 'TIẾP THEO',
          'isCheckedIn': false,
        },
      ];

      final groups = groupDriverStopsByLocation(
        stops,
        fallbackLocation: const LatLng(10.849, 106.762),
      );

      expect(groups.length, 2);
      expect(groups[0].pointIndex, 1);
      expect(groups[0].orderCount, 3);
      expect(groups[0].hasMultipleOrders, true);
      expect(groups[0].completedCount, 1);
      expect(groups[0].isPartial, true);
      expect(groups[0].isAllCompleted, false);

      expect(groups[1].pointIndex, 2);
      expect(groups[1].orderCount, 1);
      expect(groups[1].hasMultipleOrders, false);
    });
  });

  group('MapStopPin widget', () {
    testWidgets('shows #1 and 3 đơn when 1 location has 3 orders', (tester) async {
      await tester.pumpWidget(
        const MaterialApp(
          home: Scaffold(
            body: Center(
              child: MapStopPin(
                label: '1',
                orderCount: 3,
                isPartial: true,
              ),
            ),
          ),
        ),
      );

      expect(find.text('#1'), findsOneWidget);
      expect(find.text('3 đơn'), findsOneWidget);
      expect(find.text('3'), findsNothing);
    });

    testWidgets('shows single index cleanly when orderCount is 1', (tester) async {
      await tester.pumpWidget(
        const MaterialApp(
          home: Scaffold(
            body: Center(
              child: MapStopPin(label: '2', orderCount: 1),
            ),
          ),
        ),
      );

      expect(find.text('2'), findsOneWidget);
      expect(find.text('1 đơn'), findsNothing);
    });
  });
}
