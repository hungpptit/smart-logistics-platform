import 'package:flutter_test/flutter_test.dart';
import 'package:velocity_mobile/services/location_service.dart';

void main() {
  final sampleProvinces = [
    {'code': '79', 'name': 'Hồ Chí Minh', 'fullName': 'Thành phố Hồ Chí Minh'},
    {'code': '01', 'name': 'Hà Nội', 'fullName': 'Thành phố Hà Nội'},
    {'code': '92', 'name': 'Cần Thơ', 'fullName': 'Thành phố Cần Thơ'},
  ];

  final sampleWardsHcm = [
    {'code': '26857', 'name': 'Tăng Nhơn Phú', 'fullName': 'Phường Tăng Nhơn Phú'},
    {'code': '26826', 'name': 'Linh Trung', 'fullName': 'Phường Linh Trung'},
    {'code': '26737', 'name': 'Bến Thành', 'fullName': 'Phường Bến Thành'},
  ];

  group('LocationService administrative matching helpers', () {
    test('matchProvinceCode matches fullName, short name, and TP.HCM aliases', () {
      expect(LocationService.matchProvinceCode(sampleProvinces, 'Thành phố Hồ Chí Minh'), '79');
      expect(LocationService.matchProvinceCode(sampleProvinces, 'TP.HCM'), '79');
      expect(LocationService.matchProvinceCode(sampleProvinces, 'TP. Hồ Chí Minh'), '79');
      expect(LocationService.matchProvinceCode(sampleProvinces, 'Hà Nội'), '01');
      expect(LocationService.matchProvinceCode(sampleProvinces, 'Cần Thơ'), '92');
      expect(LocationService.matchProvinceCode(sampleProvinces, 'Không tồn tại'), isNull);
    });

    test('matchWardCode matches exact ward and strips legacy unit suffixes (A/B/...)', () {
      expect(LocationService.matchWardCode(sampleWardsHcm, 'Phường Linh Trung'), '26826');
      expect(LocationService.matchWardCode(sampleWardsHcm, 'Linh Trung'), '26826');
      expect(LocationService.matchWardCode(sampleWardsHcm, 'Phường Tăng Nhơn Phú A'), '26857');
      expect(LocationService.matchWardCode(sampleWardsHcm, 'P. Bến Thành'), '26737');
    });
  });

  group('LocationService line1 stripping & autocomplete extraction', () {
    test('stripAdminSuffixFromLine1 removes redundant ward, district, province, and country', () {
      final cleaned = LocationService.stripAdminSuffixFromLine1(
        '97 Man Thiện, Phường Tăng Nhơn Phú A, Thành phố Thủ Đức, Thành phố Hồ Chí Minh, Việt Nam',
        wardName: 'Phường Tăng Nhơn Phú',
        provinceName: 'Thành phố Hồ Chí Minh',
      );
      expect(cleaned, '97 Man Thiện');
    });

    test('extractCleanAddressLine1 keeps street number on street prediction and preserves street on landmarks', () {
      final streetLine1 = LocationService.extractCleanAddressLine1(
        formattedAddress: '97 Đường Man Thiện, Phường Tăng Nhơn Phú, TP. Thủ Đức, TP. Hồ Chí Minh',
        mainText: '97 Đường Man Thiện',
        secondaryText: 'Phường Tăng Nhơn Phú, TP. Thủ Đức, TP. Hồ Chí Minh',
        wardName: 'Phường Tăng Nhơn Phú',
        provinceName: 'Thành phố Hồ Chí Minh',
      );
      expect(streetLine1, '97 Đường Man Thiện');

      final landmarkLine1 = LocationService.extractCleanAddressLine1(
        formattedAddress: 'Tòa nhà Landmark 81, 720A Điện Biên Phủ, Phường 22, Quận Bình Thạnh, TP. Hồ Chí Minh',
        mainText: 'Tòa nhà Landmark 81',
        secondaryText: '720A Điện Biên Phủ, Phường 22, Quận Bình Thạnh, TP. Hồ Chí Minh',
        wardName: 'Phường 22',
        provinceName: 'Thành phố Hồ Chí Minh',
      );
      expect(landmarkLine1, 'Tòa nhà Landmark 81, 720A Điện Biên Phủ');
    });
  });

  group('LocationService.buildOrderAddressPayload coordinate guard', () {
    test('omits latitude and longitude when hasRealCoords is false or coords are zero', () {
      final manualPayload = LocationService.buildOrderAddressPayload(
        addressLine1: '120 Hoàng Quốc Việt',
        province: 'Thành phố Hà Nội',
        ward: 'Phường Nghĩa Đô',
        wardCode: '00619',
        latitude: 10.776889, // default HCM preview coords must NOT leak when manual!
        longitude: 106.700806,
        hasRealCoords: false,
      );

      expect(manualPayload['addressLine1'], '120 Hoàng Quốc Việt');
      expect(manualPayload['wardCode'], '00619');
      expect(manualPayload.containsKey('latitude'), isFalse);
      expect(manualPayload.containsKey('longitude'), isFalse);

      final zeroCoordPayload = LocationService.buildOrderAddressPayload(
        addressLine1: '120 Hoàng Quốc Việt',
        province: 'Thành phố Hà Nội',
        ward: 'Phường Nghĩa Đô',
        latitude: 0,
        longitude: 0,
        hasRealCoords: true,
      );
      expect(zeroCoordPayload.containsKey('latitude'), isFalse);
      expect(zeroCoordPayload.containsKey('longitude'), isFalse);
    });

    test('includes real latitude and longitude when hasRealCoords is true', () {
      final resolvedPayload = LocationService.buildOrderAddressPayload(
        addressLine1: '120 Hoàng Quốc Việt',
        province: 'Thành phố Hà Nội',
        ward: 'Phường Nghĩa Đô',
        wardCode: '00619',
        latitude: 21.0468,
        longitude: 105.7924,
        hasRealCoords: true,
      );

      expect(resolvedPayload['latitude'], 21.0468);
      expect(resolvedPayload['longitude'], 105.7924);
      expect(resolvedPayload['wardCode'], '00619');
    });
  });
}
