import 'package:flutter_test/flutter_test.dart';
import 'package:velocity_mobile/screens/driver/mappers/driver_route_mapper.dart';
import 'package:velocity_mobile/services/auth_service.dart';

void main() {
  group('AuthService.computeIsLinehaulDriver', () {
    test('returns true only when LINEHAUL_TRANSFER and license is not A1/A2', () {
      expect(AuthService.computeIsLinehaulDriver('B2', ['LINEHAUL_TRANSFER']), isTrue);
      expect(AuthService.computeIsLinehaulDriver('C', ['LINEHAUL_TRANSFER']), isTrue);
      expect(AuthService.computeIsLinehaulDriver('FC', ['HUB_DELIVERY', 'LINEHAUL_TRANSFER']), isTrue);
      expect(AuthService.computeIsLinehaulDriver('c', ['linehaul_transfer']), isTrue);

      expect(AuthService.computeIsLinehaulDriver('A1', ['LINEHAUL_TRANSFER']), isFalse);
      expect(AuthService.computeIsLinehaulDriver('A2', ['LINEHAUL_TRANSFER']), isFalse);
      expect(AuthService.computeIsLinehaulDriver('B2', ['HUB_DELIVERY']), isFalse);
      expect(AuthService.computeIsLinehaulDriver('B2', ['ON_DEMAND']), isFalse);
      expect(AuthService.computeIsLinehaulDriver('B2', []), isFalse);
    });
  });

  group('mapRouteToStops Linehaul vs Last-Mile classification', () {
    test('Last-Mile DELIVERY with stale isLinehaulDriverProfile=true and shipment tote scan stays Last-Mile with active call button', () {
      final firstRoute = {
        'id': 'rt-lm-1',
        'routeCode': 'RT-DEL-001',
        'status': 'IN_PROGRESS',
        'shipments': [
          {
            'shipmentCode': 'SHP-DEL-001',
            'shipmentPackages': [
              {'packageId': 'pkg-1'},
            ],
            'warehouseScans': [
              {
                'toteBag': {'toteCode': 'TOTE-01'},
              },
            ],
          },
        ],
      };

      final stopsRaw = [
        {
          'id': 'stop-1',
          'sequence': 1,
          'stopType': 'DELIVERY',
          'status': 'PENDING',
          'facilityId': null,
          'orderId': 'ord-1',
          'contactName': 'Anh Minh',
          'contactPhone': '0918600001',
          'addressSnapshot': '160 Man Thiện, Thủ Đức',
          'latitude': 10.84,
          'longitude': 106.79,
          'order': {
            'id': 'ord-1',
            'orderCode': 'ORD-001',
            'status': 'OUT_FOR_DELIVERY',
            'receiverName': 'Anh Minh',
            'receiverPhone': '0918600001',
          },
        },
      ];

      final result = mapRouteToStops(
        firstRoute: firstRoute,
        stopsRaw: stopsRaw,
        isLinehaulDriverProfile: true, // stale/multi-role profile
        isRouteStarted: true,
        prevLoadedTotesCount: 0,
      );

      expect(result.isLinehaul, isFalse);
      expect(result.mappedStops.length, 1);
      final stop = result.mappedStops.first;
      expect(stop['isLinehaul'], isFalse);
      expect(stop['contactPhone'], '0918600001');
      final callTarget = resolveStopCallTarget(stop);
      expect(callTarget.isVisible, isTrue);
      expect(callTarget.canCall, isTrue);
      expect(callTarget.normalizedPhone, '0918600001');
    });

    test('Last-Mile PICKUP with multi-role isLinehaulDriverProfile=true stays Last-Mile and calls sender', () {
      final firstRoute = {
        'id': 'rt-pk-1',
        'routeCode': 'RT-PK-001',
        'status': 'IN_PROGRESS',
      };

      final stopsRaw = [
        {
          'id': 'stop-pk-1',
          'sequence': 1,
          'stopType': 'PICKUP',
          'status': 'PENDING',
          'facilityId': null,
          'orderId': 'ord-pk-1',
          'contactName': 'Shop Thời Trang A',
          'contactPhone': '+84 901 234 567',
          'addressSnapshot': '29 Lê Văn Việt, Thủ Đức',
          'latitude': 10.844,
          'longitude': 106.789,
          'order': {
            'id': 'ord-pk-1',
            'orderCode': 'ORD-PK-001',
            'status': 'PICKUP_ASSIGNED',
            'senderName': 'Shop Thời Trang A',
            'senderPhone': '0901234567',
            'receiverName': 'Người nhận khác',
            'receiverPhone': '0988777666',
          },
        },
      ];

      final result = mapRouteToStops(
        firstRoute: firstRoute,
        stopsRaw: stopsRaw,
        isLinehaulDriverProfile: true,
        isRouteStarted: true,
        prevLoadedTotesCount: 0,
      );

      expect(result.isLinehaul, isFalse);
      final callTarget = resolveStopCallTarget(result.mappedStops.first);
      expect(callTarget.isVisible, isTrue);
      expect(callTarget.canCall, isTrue);
      expect(callTarget.normalizedPhone, '0901234567');
    });

    test('Express direct route stays Last-Mile even when isLinehaulDriverProfile=true', () {
      final firstRoute = {
        'id': 'rt-exp-1',
        'routeCode': 'RTE-EXP-3634083',
        'status': 'IN_PROGRESS',
        'shipments': [
          {'shipmentCode': 'SH-EXP-36336531'},
        ],
      };

      final stopsRaw = [
        {
          'id': 's1',
          'sequence': 1,
          'stopType': 'PICKUP',
          'status': 'PENDING',
          'facilityId': null,
          'orderId': 'ord-exp-1',
          'contactName': 'Shop Gửi',
          'contactPhone': '0903111222',
          'addressSnapshot': '29 Lê Văn Việt, Thủ Đức',
          'order': {
            'id': 'ord-exp-1',
            'orderCode': 'ORD-EXP-1',
            'status': 'PICKUP_ASSIGNED',
            'senderPhone': '0903111222',
            'receiverPhone': '0912333444',
          },
        },
        {
          'id': 's2',
          'sequence': 2,
          'stopType': 'DELIVERY',
          'status': 'PENDING',
          'facilityId': null,
          'orderId': 'ord-exp-1',
          'contactName': 'Khách Nhận',
          'contactPhone': '0912333444',
          'addressSnapshot': '123 Nguyễn Huệ, Quận 1',
          'order': {
            'id': 'ord-exp-1',
            'orderCode': 'ORD-EXP-1',
            'status': 'PICKUP_ASSIGNED',
            'senderPhone': '0903111222',
            'receiverPhone': '0912333444',
          },
        },
      ];

      final result = mapRouteToStops(
        firstRoute: firstRoute,
        stopsRaw: stopsRaw,
        isLinehaulDriverProfile: true,
        isRouteStarted: true,
        prevLoadedTotesCount: 0,
      );

      expect(result.isLinehaul, isFalse);
      expect(result.isDirectExpress, isTrue);
      expect(resolveStopCallTarget(result.mappedStops.first).canCall, isTrue);
      expect(resolveStopCallTarget(result.mappedStops.first).normalizedPhone, '0903111222');
    });

    test('Linehaul route with PICKUP/DELIVERY stops + facilityId (no totes) is detected as Linehaul even when profile=false', () {
      final firstRoute = {
        'id': 'rt-lh-1',
        'routeCode': 'RT-LH-20260001',
        'status': 'IN_PROGRESS',
      };

      final stopsRaw = [
        {
          'id': 'lh-s1',
          'sequence': 1,
          'stopType': 'PICKUP',
          'status': 'PENDING',
          'facilityId': 'fac-origin',
          'orderId': null,
          'addressSnapshot': 'Kho Tổng Miền Nam',
        },
        {
          'id': 'lh-s2',
          'sequence': 2,
          'stopType': 'DELIVERY',
          'status': 'PENDING',
          'facilityId': 'fac-dest',
          'orderId': null,
          'addressSnapshot': 'Bưu cục Tăng Nhơn Phú',
        },
      ];

      final result = mapRouteToStops(
        firstRoute: firstRoute,
        stopsRaw: stopsRaw,
        isLinehaulDriverProfile: false,
        isRouteStarted: true,
        prevLoadedTotesCount: 0,
      );

      expect(result.isLinehaul, isTrue);
      expect(resolveStopCallTarget(result.mappedStops.first).isVisible, isFalse);
      expect(resolveStopCallTarget(result.mappedStops.last).isVisible, isFalse);
    });

    test('Linehaul route detected by SHP-LH- shipmentCode or HUB stopType even without RT-LH- prefix', () {
      final resultByShp = mapRouteToStops(
        firstRoute: {
          'id': 'rt-custom-1',
          'routeCode': 'ROUTE-999',
          'status': 'IN_PROGRESS',
          'shipments': [
            {'shipmentCode': 'SHP-LH-999'},
          ],
        },
        stopsRaw: [
          {
            'id': 's-shp-1',
            'sequence': 1,
            'stopType': 'PICKUP',
            'status': 'PENDING',
            'facilityId': null,
            'addressSnapshot': 'Bến xe trung chuyển',
          },
        ],
        isLinehaulDriverProfile: false,
        isRouteStarted: true,
        prevLoadedTotesCount: 0,
      );
      expect(resultByShp.isLinehaul, isTrue);

      final resultByHub = mapRouteToStops(
        firstRoute: {
          'id': 'rt-custom-2',
          'routeCode': 'ROUTE-888',
          'status': 'IN_PROGRESS',
        },
        stopsRaw: [
          {
            'id': 's-hub-1',
            'sequence': 1,
            'stopType': 'HUB',
            'status': 'PENDING',
            'facilityId': null,
            'addressSnapshot': 'Kho Trung Chuyển',
          },
        ],
        isLinehaulDriverProfile: false,
        isRouteStarted: true,
        prevLoadedTotesCount: 0,
      );
      expect(resultByHub.isLinehaul, isTrue);
    });
  });
}
