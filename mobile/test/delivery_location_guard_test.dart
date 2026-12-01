import 'package:flutter_test/flutter_test.dart';
import 'package:velocity_mobile/core/utils/delivery_location_guard.dart';

void main() {
  group('DeliveryLocationGuard (100m threshold)', () {
    test('returns in-range when driver is at the exact stop coordinates (0m)', () {
      final res = DeliveryLocationGuard.evaluate(
        driverLat: 10.8485,
        driverLng: 106.7867,
        stopLat: 10.8485,
        stopLng: 106.7867,
      );

      expect(res.distanceMeters, closeTo(0.0, 0.01));
      expect(res.isOutOfRange, isFalse);
      expect(res.formattedDistance, '0 m');
    });

    test('returns in-range when driver is within 100m (~65m)', () {
      // ~0.00058 deg latitude ≈ 64.5m
      final res = DeliveryLocationGuard.evaluate(
        driverLat: 10.8485,
        driverLng: 106.7867,
        stopLat: 10.84908,
        stopLng: 106.7867,
      );

      expect(res.distanceMeters, isNotNull);
      expect(res.distanceMeters!, lessThanOrEqualTo(100.0));
      expect(res.isOutOfRange, isFalse);
    });

    test('triggers out-of-range warning when driver is > 100m (~250m)', () {
      // ~0.00225 deg latitude ≈ 250m
      final res = DeliveryLocationGuard.evaluate(
        driverLat: 10.8485,
        driverLng: 106.7867,
        stopLat: 10.85075,
        stopLng: 106.7867,
      );

      expect(res.distanceMeters, greaterThan(100.0));
      expect(res.isOutOfRange, isTrue);
      expect(res.formattedDistance.endsWith(' m'), isTrue);
    });

    test('formats distances >= 1000m in km', () {
      // ~0.015 deg latitude ≈ 1.67 km
      final res = DeliveryLocationGuard.evaluate(
        driverLat: 10.8485,
        driverLng: 106.7867,
        stopLat: 10.8635,
        stopLng: 106.7867,
      );

      expect(res.distanceMeters, greaterThan(1000.0));
      expect(res.isOutOfRange, isTrue);
      expect(res.formattedDistance.endsWith(' km'), isTrue);
    });

    test('does not block completion if stop coordinates are missing/null', () {
      final res = DeliveryLocationGuard.evaluate(
        driverLat: 10.8485,
        driverLng: 106.7867,
        stopLat: null,
        stopLng: null,
      );

      expect(res.distanceMeters, isNull);
      expect(res.isOutOfRange, isFalse);
      expect(res.formattedDistance, 'Không xác định');
    });
  });
}
