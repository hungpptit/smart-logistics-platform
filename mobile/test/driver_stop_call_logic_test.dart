import 'package:flutter_test/flutter_test.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:velocity_mobile/screens/driver/mappers/driver_route_mapper.dart';
import 'package:velocity_mobile/services/phone_call_service.dart';

Map<String, dynamic> _makeStop({
  required int index,
  int? sequence,
  String stopType = 'DELIVERY',
  String stopStatus = 'ARRIVED',
  String? orderStatus,
  String status = 'TIẾP THEO',
  bool isActive = false,
  bool isCheckedIn = false,
  bool isLinehaul = false,
  String? facilityId,
  String? contactName,
  String? contactPhone,
  String? senderName,
  String? senderPhone,
  String? receiverName,
  String? receiverNameRaw,
  String? receiverPhone,
  String? addressSnapshot,
}) {
  final String resolvedOrderStatus =
      orderStatus ?? (stopType == 'PICKUP' ? 'PICKING' : 'OUT_FOR_DELIVERY');
  return {
    'index': index,
    'sequence': sequence ?? index,
    'id': 'stop-$index',
    'facilityId': facilityId,
    'orderCode': 'ORD-TEST-00$index',
    'stopType': stopType,
    'isPickup': stopType == 'PICKUP',
    'stopStatus': stopStatus,
    'orderStatus': resolvedOrderStatus,
    'status': status,
    'isActive': isActive,
    'isCheckedIn': isCheckedIn,
    'isLinehaul': isLinehaul,
    'contactName': contactName,
    'contactPhone': contactPhone,
    'senderName': senderName,
    'senderPhone': senderPhone,
    'receiverName': receiverName ?? 'Người Nhận $index',
    'receiverNameRaw': receiverNameRaw ?? 'Người Nhận $index',
    'receiverPhone': receiverPhone ?? '',
    'addressSnapshot': addressSnapshot ?? '123 Đường Test $index',
    'address': addressSnapshot ?? '123 Đường Test $index',
  };
}

void main() {
  group('findCurrentActiveStopIndex & syncActiveStopInList', () {
    test('returns 0 when first stop is pending/in-progress', () {
      final stops = [
        _makeStop(index: 1, stopStatus: 'ARRIVED', orderStatus: 'OUT_FOR_DELIVERY'),
        _makeStop(index: 2, stopStatus: 'ARRIVED', orderStatus: 'OUT_FOR_DELIVERY'),
      ];

      expect(findCurrentActiveStopIndex(stops, isRouteStarted: true), 0);
      syncActiveStopInList(stops, isRouteStarted: true);
      expect(stops[0]['isActive'], true);
      expect(stops[0]['status'], 'ĐANG THỰC HIỆN');
      expect(stops[1]['isActive'], false);
      expect(stops[1]['status'], 'TIẾP THEO');
    });

    test('returns 1 after stop 1 is completed (PICKED_UP / DELIVERED)', () {
      final stops = [
        _makeStop(
          index: 1,
          stopType: 'PICKUP',
          stopStatus: 'DEPARTED',
          orderStatus: 'PICKED_UP',
          status: 'ĐÃ LẤY HÀNG',
          isCheckedIn: true,
        ),
        _makeStop(
          index: 2,
          stopType: 'PICKUP',
          stopStatus: 'ARRIVED',
          orderStatus: 'PICKING',
        ),
      ];

      expect(findCurrentActiveStopIndex(stops, isRouteStarted: true), 1);
      syncActiveStopInList(stops, isRouteStarted: true);
      expect(stops[0]['isActive'], false);
      expect(stops[0]['status'], 'ĐÃ LẤY HÀNG');
      expect(stops[1]['isActive'], true);
      expect(stops[1]['status'], 'ĐANG THỰC HIỆN');
    });

    test('treats FAILED, SKIPPED, and CANCELLED stops as passed and selects next incomplete stop', () {
      final stops = [
        _makeStop(
          index: 1,
          stopStatus: 'FAILED',
          orderStatus: 'DELIVERY_FAILED',
          status: 'GIAO THẤT BẠI',
          isCheckedIn: true,
        ),
        _makeStop(
          index: 2,
          stopStatus: 'SKIPPED',
          orderStatus: 'OUT_FOR_DELIVERY',
          status: kIncidentStopDisplayStatus,
        ),
        _makeStop(
          index: 3,
          stopStatus: 'PENDING',
          orderStatus: 'CANCELLED',
          status: 'ĐÃ HỦY',
        ),
        _makeStop(
          index: 4,
          stopStatus: 'ARRIVED',
          orderStatus: 'OUT_FOR_DELIVERY',
        ),
      ];

      expect(findCurrentActiveStopIndex(stops, isRouteStarted: true), 3);
      syncActiveStopInList(stops, isRouteStarted: true);
      expect(stops[0]['isActive'], false);
      expect(stops[1]['isActive'], false);
      expect(stops[2]['isActive'], false);
      expect(stops[3]['isActive'], true);
      expect(stops[3]['status'], 'ĐANG THỰC HIỆN');
    });

    test('returns null when all stops are completed or failed', () {
      final stops = [
        _makeStop(
          index: 1,
          stopStatus: 'DEPARTED',
          orderStatus: 'DELIVERED',
          status: 'ĐÃ GIAO',
          isCheckedIn: true,
        ),
        _makeStop(
          index: 2,
          stopStatus: 'FAILED',
          orderStatus: 'DELIVERY_FAILED',
          status: 'GIAO THẤT BẠI',
          isCheckedIn: true,
        ),
      ];

      expect(findCurrentActiveStopIndex(stops, isRouteStarted: true), isNull);
      syncActiveStopInList(stops, isRouteStarted: true);
      expect(stops.every((s) => s['isActive'] == false), true);
    });

    test('returns null and disables all stops when route has not started', () {
      final stops = [
        _makeStop(index: 1, stopType: 'PICKUP', stopStatus: 'PENDING', orderStatus: 'PICKUP_ASSIGNED'),
        _makeStop(index: 2, stopType: 'PICKUP', stopStatus: 'PENDING', orderStatus: 'PICKUP_ASSIGNED'),
      ];

      expect(findCurrentActiveStopIndex(stops, isRouteStarted: false), isNull);
      syncActiveStopInList(stops, isRouteStarted: false);
      expect(stops[0]['isActive'], false);
      expect(stops[0]['status'], 'CHỜ XÁC NHẬN');
      expect(stops[1]['isActive'], false);
      expect(stops[1]['status'], 'CHỜ XÁC NHẬN');
    });

    test('respects sequence order even when list is unordered', () {
      final stops = [
        _makeStop(index: 1, sequence: 3, stopStatus: 'ARRIVED', orderStatus: 'OUT_FOR_DELIVERY'),
        _makeStop(index: 2, sequence: 1, stopStatus: 'DEPARTED', orderStatus: 'DELIVERED', status: 'ĐÃ GIAO', isCheckedIn: true),
        _makeStop(index: 3, sequence: 2, stopStatus: 'ARRIVED', orderStatus: 'OUT_FOR_DELIVERY'),
      ];

      expect(findCurrentActiveStopIndex(stops, isRouteStarted: true), 2);
      syncActiveStopInList(stops, isRouteStarted: true);
      expect(stops[2]['isActive'], true);
      expect(stops[2]['status'], 'ĐANG THỰC HIỆN');
      expect(stops[0]['isActive'], false);
      expect(stops[0]['status'], 'TIẾP THEO');
    });
  });

  group('resolveStopCallTarget', () {
    test('selects senderPhone for active PICKUP and receiverPhone for active DELIVERY', () {
      final pickupStop = _makeStop(
        index: 1,
        stopType: 'PICKUP',
        orderStatus: 'PICKING',
        isActive: true,
        status: 'ĐANG THỰC HIỆN',
        senderName: 'Shop Thời Trang A',
        senderPhone: '+84 901 234 567',
        receiverName: 'Người Nhận B',
        receiverPhone: '0988777666',
      );
      final pickupTarget = resolveStopCallTarget(pickupStop);
      expect(pickupTarget.isVisible, true);
      expect(pickupTarget.canCall, true);
      expect(pickupTarget.displayName, 'Shop Thời Trang A');
      expect(pickupTarget.normalizedPhone, '0901234567');
      expect(pickupTarget.formattedPhone, '0901 234 567');

      final deliveryStop = _makeStop(
        index: 2,
        stopType: 'DELIVERY',
        isActive: true,
        status: 'ĐANG THỰC HIỆN',
        senderName: 'Shop A',
        senderPhone: '0903000001',
        receiverNameRaw: 'Nguyễn Thị Lan Anh',
        receiverPhone: '0918600001',
      );
      final deliveryTarget = resolveStopCallTarget(deliveryStop);
      expect(deliveryTarget.isVisible, true);
      expect(deliveryTarget.canCall, true);
      expect(deliveryTarget.displayName, 'Nguyễn Thị Lan Anh');
      expect(deliveryTarget.normalizedPhone, '0918600001');
      expect(deliveryTarget.formattedPhone, '0918 600 001');
    });

    test('hides call button for Linehaul / HUB stops', () {
      final linehaulStop = _makeStop(
        index: 1,
        stopType: 'HUB',
        isLinehaul: true,
        facilityId: 'fac-1',
        isActive: true,
        status: 'ĐANG THỰC HIỆN',
        contactPhone: '0901234567',
      );
      final target = resolveStopCallTarget(linehaulStop);
      expect(target.isVisible, false);
      expect(target.canCall, false);
      expect(target.disabledReason, StopCallDisabledReason.linehaulHidden);
    });

    test('disables call with missingPhone when active stop has missing or invalid phone', () {
      for (final badPhone in ['', 'N/A', '0000000000', '12345', '0123456789']) {
        final stop = _makeStop(
          index: 1,
          stopType: 'DELIVERY',
          isActive: true,
          status: 'ĐANG THỰC HIỆN',
          receiverPhone: badPhone,
        );
        final target = resolveStopCallTarget(stop);
        expect(target.isVisible, true);
        expect(target.canCall, false);
        expect(target.disabledReason, StopCallDisabledReason.missingPhone);
      }
    });

    test('disables call with notActive when stop is completed or upcoming', () {
      final doneStop = _makeStop(
        index: 1,
        stopType: 'DELIVERY',
        isActive: false,
        isCheckedIn: true,
        stopStatus: 'DEPARTED',
        orderStatus: 'DELIVERED',
        status: 'ĐÃ GIAO',
        receiverPhone: '0918600001',
      );
      expect(resolveStopCallTarget(doneStop).disabledReason, StopCallDisabledReason.notActive);
      expect(resolveStopCallTarget(doneStop).canCall, false);

      final upcomingStop = _makeStop(
        index: 2,
        stopType: 'DELIVERY',
        isActive: false,
        status: 'TIẾP THEO',
        receiverPhone: '0918600002',
      );
      expect(resolveStopCallTarget(upcomingStop).disabledReason, StopCallDisabledReason.notActive);
      expect(resolveStopCallTarget(upcomingStop).canCall, false);
    });
  });

  group('PhoneCallService', () {
    test('normalizes and formats Vietnam phone numbers and rejects invalid ones', () {
      expect(PhoneCallService.normalizeVietnamPhone('0901234567'), '0901234567');
      expect(PhoneCallService.normalizeVietnamPhone('0901-234.567'), '0901234567');
      expect(PhoneCallService.normalizeVietnamPhone('+84901234567'), '0901234567');
      expect(PhoneCallService.normalizeVietnamPhone('+84 388 123 456'), '0388123456');
      expect(PhoneCallService.formatVietnamPhone('+84901234567'), '0901 234 567');

      expect(PhoneCallService.normalizeVietnamPhone(''), isNull);
      expect(PhoneCallService.normalizeVietnamPhone('N/A'), isNull);
      expect(PhoneCallService.normalizeVietnamPhone('0000000000'), isNull);
      expect(PhoneCallService.normalizeVietnamPhone('090123456'), isNull);
      expect(PhoneCallService.normalizeVietnamPhone('abc'), isNull);
    });

    test('launchDialer opens tel: URI via externalApplication and returns false when unsupported', () async {
      Uri? launchedUri;
      LaunchMode? launchedMode;

      final ok = await PhoneCallService.launchDialer(
        '+84 901 234 567',
        customCanLaunch: (uri) async => true,
        customLauncher: (uri, {mode = LaunchMode.platformDefault}) async {
          launchedUri = uri;
          launchedMode = mode;
          return true;
        },
      );

      expect(ok, true);
      expect(launchedUri.toString(), 'tel:0901234567');
      expect(launchedMode, LaunchMode.externalApplication);

      final unsupported = await PhoneCallService.launchDialer(
        '0901234567',
        customCanLaunch: (uri) async => false,
        customLauncher: (uri, {mode = LaunchMode.platformDefault}) async => true,
      );
      expect(unsupported, false);
    });
  });
}
