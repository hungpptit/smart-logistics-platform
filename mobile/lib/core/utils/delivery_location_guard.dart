import 'dart:math' as math;

class DeliveryLocationCheckResult {
  final double? distanceMeters;
  final bool isOutOfRange;
  final String formattedDistance;

  const DeliveryLocationCheckResult({
    required this.distanceMeters,
    required this.isOutOfRange,
    required this.formattedDistance,
  });
}

/// Kiểm tra khoảng cách GPS giữa tài xế và điểm lấy/giao hàng trước khi hoàn tất xác nhận.
class DeliveryLocationGuard {
  static const double maxAllowedDistanceMeters = 100.0;
  static const double _earthRadiusMeters = 6371000.0;

  /// Tính khoảng cách Haversine (đơn vị mét) giữa 2 tọa độ WGS-84.
  static double calculateDistanceMeters(
    double lat1,
    double lng1,
    double lat2,
    double lng2,
  ) {
    final double dLat = _degToRad(lat2 - lat1);
    final double dLng = _degToRad(lng2 - lng1);
    final double a = math.sin(dLat / 2) * math.sin(dLat / 2) +
        math.cos(_degToRad(lat1)) *
            math.cos(_degToRad(lat2)) *
            math.sin(dLng / 2) *
            math.sin(dLng / 2);
    final double c = 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a));
    return _earthRadiusMeters * c;
  }

  static double _degToRad(double deg) => deg * (math.pi / 180.0);

  static String formatDistance(double? meters) {
    if (meters == null) return 'Không xác định';
    if (meters >= 1000) {
      return '${(meters / 1000).toStringAsFixed(1)} km';
    }
    return '${meters.round()} m';
  }

  /// Đánh giá xem vị trí hiện tại của tài xế có vượt ngưỡng 100m so với điểm dừng hay không.
  static DeliveryLocationCheckResult evaluate({
    required double? driverLat,
    required double? driverLng,
    required double? stopLat,
    required double? stopLng,
    double maxDistanceMeters = maxAllowedDistanceMeters,
  }) {
    if (driverLat == null ||
        driverLng == null ||
        stopLat == null ||
        stopLng == null ||
        driverLat.isNaN ||
        driverLng.isNaN ||
        stopLat.isNaN ||
        stopLng.isNaN) {
      return const DeliveryLocationCheckResult(
        distanceMeters: null,
        isOutOfRange: false,
        formattedDistance: 'Không xác định',
      );
    }

    final double dist = calculateDistanceMeters(driverLat, driverLng, stopLat, stopLng);
    return DeliveryLocationCheckResult(
      distanceMeters: dist,
      isOutOfRange: dist > maxDistanceMeters,
      formattedDistance: formatDistance(dist),
    );
  }
}
