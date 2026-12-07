import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:latlong2/latlong.dart';
import 'package:velocity_mobile/screens/driver/mappers/driver_route_mapper.dart';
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
          'isActive': true,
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
      expect(groups[0].isActive, true);

      expect(groups[1].pointIndex, 2);
      expect(groups[1].orderCount, 1);
      expect(groups[1].hasMultipleOrders, false);
      expect(groups[1].isActive, false);

      final activeGroup = findActiveStopGroup(groups, isRouteStarted: true);
      expect(activeGroup?.pointIndex, 1);
      expect(findActiveStopGroup(groups, isRouteStarted: false), isNull);

      final paintOrder = sortStopGroupsForMapPaint(groups, activeGroup: activeGroup);
      expect(paintOrder.map((g) => g.pointIndex).toList(), [2, 1]);
    });

    test('treats failed/cancelled stop as done and advances active group to next stop', () {
      final stops = [
        {
          'index': 1,
          'orderCode': 'ORD-010',
          'address': '10 Võ Văn Ngân, Thủ Đức',
          'latitude': 10.8501,
          'longitude': 106.7711,
          'status': 'LẤY THẤT BẠI',
          'isActive': false,
          'isCheckedIn': false,
        },
        {
          'index': 2,
          'orderCode': 'ORD-011',
          'address': '20 Kha Vạn Cân, Thủ Đức',
          'latitude': 10.8535,
          'longitude': 106.7620,
          'status': 'ĐANG THỰC HIỆN',
          'isActive': true,
          'isCheckedIn': false,
        },
        {
          'index': 3,
          'orderCode': 'ORD-012',
          'address': '30 Đặng Văn Bi, Thủ Đức',
          'latitude': 10.8460,
          'longitude': 106.7580,
          'status': 'TIẾP THEO',
          'isActive': false,
          'isCheckedIn': false,
        },
      ];

      final groups = groupDriverStopsByLocation(stops);
      expect(groups[0].isAllCompleted, true);
      expect(groups[1].isActive, true);
      expect(groups[2].isActive, false);

      final active = findActiveStopGroup(groups, isRouteStarted: true);
      expect(active?.pointIndex, 2);

      final paintOrder = sortStopGroupsForMapPaint(groups, activeGroup: active);
      expect(paintOrder.map((g) => g.pointIndex).toList(), [1, 3, 2]);
    });
  });

  group('MapStopPin widget', () {
    Color? pinColorOf(WidgetTester tester) {
      final containers = tester.widgetList<Container>(find.byType(Container));
      for (final c in containers) {
        final dec = c.decoration;
        if (dec is BoxDecoration && dec.border != null) {
          return dec.color;
        }
      }
      return null;
    }

    testWidgets('shows #1 and 3 đơn when 1 location has 3 orders and uses active blue when active', (tester) async {
      await tester.pumpWidget(
        const MaterialApp(
          home: Scaffold(
            body: Center(
              child: MapStopPin(
                label: '1',
                orderCount: 3,
                isActive: true,
                isPartial: true,
              ),
            ),
          ),
        ),
      );

      expect(find.text('#1'), findsOneWidget);
      expect(find.text('3 đơn'), findsOneWidget);
      expect(find.text('3'), findsNothing);
      expect(pinColorOf(tester), MapStopPin.activeBlue);
    });

    testWidgets('uses distinct colors for upcoming, partial non-active, and completed pins', (tester) async {
      await tester.pumpWidget(
        const MaterialApp(
          home: Scaffold(
            body: Center(
              child: MapStopPin(label: '2', orderCount: 1, isActive: false),
            ),
          ),
        ),
      );
      expect(find.text('2'), findsOneWidget);
      expect(find.text('1 đơn'), findsNothing);
      expect(pinColorOf(tester), MapStopPin.upcomingSlate);

      await tester.pumpWidget(
        const MaterialApp(
          home: Scaffold(
            body: Center(
              child: MapStopPin(label: '3', orderCount: 2, isActive: false, isPartial: true),
            ),
          ),
        ),
      );
      expect(pinColorOf(tester), MapStopPin.partialAmber);

      await tester.pumpWidget(
        const MaterialApp(
          home: Scaffold(
            body: Center(
              child: MapStopPin(label: '4', orderCount: 1, isAllCompleted: true),
            ),
          ),
        ),
      );
      expect(pinColorOf(tester), MapStopPin.completedGreen);
    });
  });

  group('resolveManagingFacilityForRoute & buildDriverRouteLegs', () {
    test('pickup route prioritizes order.originFacility and orders legs Driver -> Stops -> Hub', () {
      final route = {
        'startFacility': {
          'id': 'fac-other',
          'facilityCode': 'KHO-KHAC',
          'facilityName': 'Bưu cục Khác',
          'address': {'latitude': '10.7700', 'longitude': '106.6600'},
        },
        'endFacility': {
          'id': 'fac-other',
          'facilityCode': 'KHO-KHAC',
          'facilityName': 'Bưu cục Khác',
          'address': {'latitude': '10.7700', 'longitude': '106.6600'},
        },
      };
      final rawStops = [
        {
          'stopType': 'PICKUP',
          'latitude': 10.8481,
          'longitude': 106.7861,
          'address': '120 Man Thiện',
          'isActive': true,
          'order': {
            'originFacility': {
              'id': 'fac-tnp',
              'facilityCode': 'BC-TNP',
              'facilityName': 'Bưu cục Tăng Nhơn Phú',
              'address': {'latitude': '10.8460', 'longitude': '106.7860'},
            },
          },
        },
      ];

      final hub = resolveManagingFacilityForRoute(
        firstRoute: route,
        stopsRaw: rawStops,
        isPickupRoute: true,
      );
      expect(hub?.code, 'BC-TNP');
      expect(hub?.location?.latitude, 10.8460);

      final groups = groupDriverStopsByLocation(rawStops);
      final legs = buildDriverRouteLegs(
        groupedStops: groups,
        activeGroup: findActiveStopGroup(groups, isRouteStarted: true),
        driverLocation: const LatLng(10.8400, 106.7800),
        facilityLocation: hub?.location,
        facilityName: hub?.name,
        facilityCode: hub?.code,
        isPickupRoute: true,
        isRouteStarted: true,
        needsReturnToHub: true,
      );
      expect(legs.map((l) => l.kind).toList(), ['DRIVER', 'STOP', 'RETURN']);
      expect(legs.last.label, contains('Kho BC-TNP'));
    });

    test('delivery route starts at managing facility -> Stops (plus return only when failed)', () {
      final groups = groupDriverStopsByLocation([
        {
          'index': 1,
          'stopType': 'DELIVERY',
          'latitude': 10.8440,
          'longitude': 106.7740,
          'address': '29 Lê Văn Việt',
          'isActive': true,
        },
      ]);
      final legs = buildDriverRouteLegs(
        groupedStops: groups,
        activeGroup: findActiveStopGroup(groups, isRouteStarted: true),
        facilityLocation: const LatLng(10.8460, 106.7860),
        facilityName: 'Bưu cục Tăng Nhơn Phú',
        facilityCode: 'BC-TNP',
        isPickupRoute: false,
        isRouteStarted: true,
        needsReturnToHub: false,
      );
      expect(legs.map((l) => l.kind).toList(), ['DEPOT', 'STOP']);
    });
  });

  testWidgets('MapHubPin with long code FAC-TD-TANGNHONPHU renders without RenderFlex overflow', (tester) async {
    await tester.pumpWidget(
      const MaterialApp(
        home: Scaffold(
          body: Column(
            children: [
              SizedBox(
                width: 140,
                height: 48,
                child: MapHubPin(
                  code: 'FAC-TD-TANGNHONPHU',
                  isPickupHub: true,
                ),
              ),
              SizedBox(
                width: 126,
                height: 36,
                child: MapHubPin(
                  code: 'FAC-TD-TANGNHONPHU',
                  isPickupHub: true,
                  compact: true,
                ),
              ),
            ],
          ),
        ),
      ),
    );

    expect(tester.takeException(), isNull);
    expect(find.textContaining('FAC-TD-TANGNHONPHU'), findsNWidgets(2));
  });
}
