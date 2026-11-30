import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:velocity_mobile/screens/driver/widgets/stop_card.dart';
import 'package:velocity_mobile/services/external_map_service.dart';

void main() {
  group('ExternalMapService', () {
    test('buildGoogleMapsWebUri builds exact coordinate destination URL', () {
      final uri = ExternalMapService.buildGoogleMapsWebUri(
        latitude: 10.85512,
        longitude: 106.78534,
        address: '4 Đường D1, Tăng Nhơn Phú',
      );
      expect(uri.host, 'www.google.com');
      expect(uri.path, '/maps/dir/');
      expect(uri.queryParameters['api'], '1');
      expect(uri.queryParameters['destination'], '10.85512,106.78534');
      expect(uri.queryParameters['travelmode'], 'driving');
    });

    test('openGoogleMapsDirections falls back across URIs when first scheme fails', () async {
      final List<Uri> tried = [];
      final bool ok = await ExternalMapService.openGoogleMapsDirections(
        latitude: 10.85512,
        longitude: 106.78534,
        address: '4 Đường D1',
        customLauncher: (uri, {mode = LaunchMode.externalApplication}) async {
          tried.add(uri);
          return uri.scheme == 'https';
        },
      );

      expect(ok, true);
      expect(tried, isNotEmpty);
      expect(tried.last.scheme, 'https');
      expect(
        tried.last.queryParameters['destination'],
        '10.85512,106.78534',
      );
    });
  });

  group('StopCard circular Google Maps button', () {
    testWidgets('shows circular icon button only on active stop and invokes callback without card tap', (tester) async {
      bool cardTapped = false;
      bool mapTapped = false;

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: StopCard(
              stop: {
                'index': 1,
                'orderCode': 'ORD-CASE2-0008',
                'title': 'Điểm lấy hàng',
                'address': '4 Đường D1, Phường Tăng Nhơn Phú',
                'packages': 1,
                'eta': 'Chờ giao',
                'status': 'ĐANG THỰC HIỆN',
                'isActive': true,
                'isCheckedIn': false,
                'latitude': 10.85512,
                'longitude': 106.78534,
              },
              onTap: () => cardTapped = true,
              onOpenGoogleMaps: () => mapTapped = true,
            ),
          ),
        ),
      );

      final iconBtn = find.byIcon(Icons.directions_rounded);
      expect(iconBtn, findsOneWidget);
      expect(find.text('Chỉ đường Google Maps'), findsNothing);

      await tester.tap(iconBtn);
      await tester.pump();

      expect(mapTapped, true);
      expect(cardTapped, false);
    });

    testWidgets('hides circular icon button on upcoming (TIẾP THEO) stop', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: StopCard(
              stop: {
                'index': 2,
                'orderCode': 'ORD-CASE2-0010',
                'title': 'Điểm lấy hàng',
                'address': '4 Đường D1, Phường Tăng Nhơn Phú',
                'packages': 1,
                'eta': 'Chờ giao',
                'status': 'TIẾP THEO',
                'isActive': false,
                'isCheckedIn': false,
                'latitude': 10.85512,
                'longitude': 106.78534,
              },
            ),
          ),
        ),
      );

      expect(find.byIcon(Icons.directions_rounded), findsNothing);
    });

    testWidgets('hides circular icon button on completed stop', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: StopCard(
              stop: {
                'index': 1,
                'orderCode': 'ORD-CASE2-0008',
                'title': 'Điểm lấy hàng',
                'address': '4 Đường D1, Phường Tăng Nhơn Phú',
                'packages': 1,
                'eta': 'Chờ giao',
                'status': 'ĐÃ LẤY HÀNG',
                'isActive': false,
                'isCheckedIn': true,
                'latitude': 10.85512,
                'longitude': 106.78534,
              },
            ),
          ),
        ),
      );

      expect(find.byIcon(Icons.directions_rounded), findsNothing);
    });
  });
}
