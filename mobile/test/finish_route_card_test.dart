import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:latlong2/latlong.dart';
import 'package:qr_flutter/qr_flutter.dart';
import 'package:velocity_mobile/screens/driver/widgets/finish_route_card.dart';
import 'package:velocity_mobile/screens/driver/widgets/map_preview_card.dart';
import 'package:velocity_mobile/screens/driver/widgets/route_handover_qr_dialog.dart';

void main() {
  group('FinishRouteCard Delivery vs Pickup Handover separation', () {
    testWidgets('DELIVERY mode keeps CHỐT HOÀN THÀNH CHUYẾN ĐI and triggers onFinish',
        (tester) async {
      bool finishedCalled = false;

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: FinishRouteCard(
              isDutyLoading: false,
              isFinished: false,
              isPickupHandover: false,
              onFinish: () => finishedCalled = true,
            ),
          ),
        ),
      );

      expect(find.text('CHỐT HOÀN THÀNH CHUYẾN ĐI'), findsOneWidget);
      expect(find.text('CHỜ KHO KIỂM ĐẾM BÀN GIAO'), findsNothing);

      await tester.tap(find.text('CHỐT HOÀN THÀNH CHUYẾN ĐI'));
      expect(finishedCalled, isTrue);
    });

    testWidgets(
        'PICKUP waiting handover hides complete button, renders text-only pending orders, and opens single route QR dialog',
        (tester) async {
      bool refreshCalled = false;

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Builder(
              builder: (context) => FinishRouteCard(
                isDutyLoading: false,
                isFinished: false,
                isPickupHandover: true,
                handedOverCount: 1,
                requiredHandoverCount: 2,
                pendingOrderCodes: const ['ORD-PICK-002'],
                onFinish: () {},
                onRefreshStatus: () => refreshCalled = true,
                onShowRouteQr: () => RouteHandoverQrDialog.show(
                  context,
                  routeCode: 'RT-PICK-999',
                  handedOverCount: 1,
                  requiredHandoverCount: 2,
                  pendingOrderCodes: const ['ORD-PICK-002'],
                ),
              ),
            ),
          ),
        ),
      );

      expect(find.text('CHỜ KHO KIỂM ĐẾM BÀN GIAO'), findsOneWidget);
      expect(find.text('1 / 2 kiện đã nhập kho'), findsOneWidget);
      expect(find.text('ORD-PICK-002'), findsOneWidget);
      expect(find.text('CHỐT HOÀN THÀNH CHUYẾN ĐI'), findsNothing);
      // Không render QR cho từng kiện hàng trực tiếp trên thẻ của app Shipper
      expect(find.byType(QrImageView), findsNothing);

      await tester.tap(find.text('Cập nhật'));
      expect(refreshCalled, isTrue);

      await tester.tap(find.text('HIỆN MÃ QR CHUYẾN'));
      await tester.pumpAndSettle();

      // Dialog mở lên chỉ chứa duy nhất 1 mã QR của chuyến (RT-PICK-999)
      expect(find.text('MÃ QR BÀN GIAO VỀ KHO'), findsOneWidget);
      expect(find.text('RT-PICK-999'), findsOneWidget);
      expect(find.byType(QrImageView), findsOneWidget);
    });

    testWidgets('PICKUP when all N/N handed over falls back to complete button',
        (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: FinishRouteCard(
              isDutyLoading: false,
              isFinished: false,
              isPickupHandover: true,
              handedOverCount: 2,
              requiredHandoverCount: 2,
              pendingOrderCodes: const [],
              onFinish: () {},
            ),
          ),
        ),
      );

      expect(find.text('CHỐT HOÀN THÀNH CHUYẾN ĐI'), findsOneWidget);
      expect(find.text('CHỜ KHO KIỂM ĐẾM BÀN GIAO'), findsNothing);
    });

    testWidgets(
        'PICKUP 100% failed (requiredHandoverCount == 0) shows complete button instead of waiting card',
        (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: FinishRouteCard(
              isDutyLoading: false,
              isFinished: false,
              isPickupHandover: true,
              handedOverCount: 0,
              requiredHandoverCount: 0,
              pendingOrderCodes: const [],
              onFinish: () {},
            ),
          ),
        ),
      );

      expect(find.text('CHỐT HOÀN THÀNH CHUYẾN ĐI'), findsOneWidget);
      expect(find.text('CHỜ KHO KIỂM ĐẾM BÀN GIAO'), findsNothing);
    });

    testWidgets(
        'DELIVERY_RETURN waiting handover hides complete button, shows return QR copy, and opens MÃ QR HOÀN HÀNG VỀ KHO',
        (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Builder(
              builder: (context) => FinishRouteCard(
                isDutyLoading: false,
                isFinished: false,
                isPickupHandover: false,
                isDeliveryReturnHandover: true,
                handedOverCount: 0,
                requiredHandoverCount: 1,
                pendingOrderCodes: const ['ORD-DEL-FAIL-1'],
                onFinish: () {},
                onRefreshStatus: () {},
                onShowRouteQr: () => RouteHandoverQrDialog.show(
                  context,
                  routeCode: 'RT-DEL-FAIL-1',
                  handedOverCount: 0,
                  requiredHandoverCount: 1,
                  pendingOrderCodes: const ['ORD-DEL-FAIL-1'],
                  isDeliveryReturn: true,
                ),
              ),
            ),
          ),
        ),
      );

      expect(find.text('CHỜ KHO KIỂM ĐẾM NHẬN HÀNG HOÀN'), findsOneWidget);
      expect(find.text('0 / 1 kiện đã trả kho'), findsOneWidget);
      expect(find.text('Kiện giao thất bại cần trả kho:'), findsOneWidget);
      expect(find.text('ORD-DEL-FAIL-1'), findsOneWidget);
      expect(find.text('CHỐT HOÀN THÀNH CHUYẾN ĐI'), findsNothing);

      await tester.tap(find.text('HIỆN MÃ QR CHUYẾN'));
      await tester.pumpAndSettle();

      expect(find.text('MÃ QR HOÀN HÀNG VỀ KHO'), findsOneWidget);
      expect(find.text('RT-DEL-FAIL-1'), findsOneWidget);
      expect(find.byType(QrImageView), findsOneWidget);
    });
  });

  group('MapPreviewCard needsReturnToHub behavior', () {
    final stopsCompleted = [
      <String, dynamic>{
        'id': 'st-1',
        'orderCode': 'ORD-MAP-1',
        'status': 'LẤY THẤT BẠI',
        'isCheckedIn': true,
        'latitude': 10.84,
        'longitude': 106.78,
        'address': '10 Lê Văn Việt',
      },
    ];

    testWidgets('hides Về bưu cục button when allCompleted && needsReturnToHub = false',
        (tester) async {
      final controller = MapController();
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: MapPreviewCard(
              mapController: controller,
              currentLocation: const LatLng(10.84, 106.78),
              stops: stopsCompleted,
              roadPolylinePoints: const [],
              onStartNavigation: () {},
              isRouteStarted: true,
              needsReturnToHub: false,
            ),
          ),
        ),
      );

      expect(find.text('Đã hoàn thành các điểm dừng'), findsOneWidget);
      expect(find.text('Không có kiện hàng cần quay về bưu cục'), findsOneWidget);
      expect(find.text('Về bưu cục'), findsNothing);
    });

    testWidgets('shows delivery return banner and Về bưu cục button when needsReturnToHub = true & isDeliveryReturn = true',
        (tester) async {
      final controller = MapController();
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: MapPreviewCard(
              mapController: controller,
              currentLocation: const LatLng(10.84, 106.78),
              stops: [
                {
                  ...stopsCompleted.first,
                  'status': 'GIAO THẤT BẠI',
                },
              ],
              roadPolylinePoints: const [],
              onStartNavigation: () {},
              isRouteStarted: true,
              needsReturnToHub: true,
              isDeliveryReturn: true,
            ),
          ),
        ),
      );

      expect(find.text('Quay về Bưu cục trả hàng giao thất bại'), findsOneWidget);
      expect(find.text('Về bưu cục'), findsOneWidget);
    });
  });

  group('FinishRouteCard Incident Stop Mode', () {
    testWidgets('DELIVERY incident stop shows incident handover header and QR button',
        (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: FinishRouteCard(
              isDutyLoading: false,
              isFinished: false,
              isDeliveryReturnHandover: true,
              hasIncidentStop: true,
              handedOverCount: 0,
              requiredHandoverCount: 5,
              pendingOrderCodes: const ['ORD-DEL-FAIL-1', 'ORD-DEL-INC-1'],
              onFinish: () {},
              onShowRouteQr: () {},
            ),
          ),
        ),
      );

      expect(find.text('DỪNG SỰ CỐ — CHỜ KHO NHẬN HÀNG HOÀN'), findsOneWidget);
      expect(find.text('0 / 5 kiện đã trả kho'), findsOneWidget);
      expect(find.text('Kiện hoàn kho (thất bại / sự cố):'), findsOneWidget);
      expect(find.text('HIỆN MÃ QR CHUYẾN'), findsOneWidget);
    });

    testWidgets('PICKUP incident stop with 0 items on truck shows incident complete title',
        (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: FinishRouteCard(
              isDutyLoading: false,
              isFinished: false,
              isPickupHandover: true,
              hasIncidentStop: true,
              handedOverCount: 0,
              requiredHandoverCount: 0,
              pendingOrderCodes: const [],
              onFinish: () {},
            ),
          ),
        ),
      );

      expect(find.text('TUYẾN TẠM DỪNG DO SỰ CỐ'), findsOneWidget);
      expect(find.text('CHỐT HOÀN THÀNH CHUYẾN ĐI'), findsOneWidget);
    });
  });
}
