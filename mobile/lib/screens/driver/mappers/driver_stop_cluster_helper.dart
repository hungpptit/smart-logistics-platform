import 'dart:math' as math;
import 'package:latlong2/latlong.dart';

class DriverStopLocationGroup {
  final int pointIndex;
  final LatLng point;
  final String address;
  final String shortAddress;
  final List<Map<String, dynamic>> stops;
  final int completedCount;

  const DriverStopLocationGroup({
    required this.pointIndex,
    required this.point,
    required this.address,
    required this.shortAddress,
    required this.stops,
    required this.completedCount,
  });

  int get orderCount => stops.length;
  bool get hasMultipleOrders => stops.length > 1;
  bool get isAllCompleted =>
      stops.isNotEmpty && completedCount == stops.length;
  bool get isPartial => completedCount > 0 && completedCount < stops.length;
}

const double _sameLocationRadiusMeters = 15.0;

bool isDriverStopDone(Map<String, dynamic> stop) {
  if (stop['isCheckedIn'] == true) return true;
  final status = (stop['status']?.toString() ?? '').toUpperCase().trim();
  return status == 'DA GIAO' ||
      status == 'ĐÃ GIAO' ||
      status == 'DA LAY HANG' ||
      status == 'ĐÃ LẤY HÀNG' ||
      status == 'COMPLETED';
}

double _haversineMeters(LatLng a, LatLng b) {
  const double earthRadius = 6371000.0;
  final double dLat = (b.latitude - a.latitude) * math.pi / 180.0;
  final double dLng = (b.longitude - a.longitude) * math.pi / 180.0;
  final double sinDLat = math.sin(dLat / 2.0);
  final double sinDLng = math.sin(dLng / 2.0);
  final double h = sinDLat * sinDLat +
      math.cos(a.latitude * math.pi / 180.0) *
          math.cos(b.latitude * math.pi / 180.0) *
          sinDLng *
          sinDLng;
  return 2.0 * earthRadius * math.atan2(math.sqrt(h), math.sqrt(1.0 - h));
}

String _shortenAddress(String raw, {int maxLength = 28}) {
  final trimmed = raw.trim();
  if (trimmed.isEmpty) return 'Điểm giao/nhận';
  final firstPart = trimmed.split(',').first.trim();
  final source = firstPart.isNotEmpty ? firstPart : trimmed;
  if (source.length <= maxLength) return source;
  return '${source.substring(0, maxLength - 1)}…';
}

/// Groups driver stops sharing the same/nearby coordinate so overlapping stops
/// (e.g., 3 orders at the same address) render as one clear point flag
/// showing "#1 • 3 đơn" instead of stacking circle "3" over "1" and "2".
List<DriverStopLocationGroup> groupDriverStopsByLocation(
  List<Map<String, dynamic>> stops, {
  LatLng fallbackLocation = const LatLng(10.8495, 106.7625),
}) {
  final List<_MutableGroup> buckets = [];

  for (final stop in stops) {
    final double lat = double.tryParse(stop['latitude']?.toString() ?? '') ??
        fallbackLocation.latitude;
    final double lng = double.tryParse(stop['longitude']?.toString() ?? '') ??
        fallbackLocation.longitude;
    final LatLng coord = LatLng(lat, lng);
    final bool done = isDriverStopDone(stop);

    _MutableGroup? match;
    for (final bucket in buckets) {
      if (_haversineMeters(bucket.point, coord) <= _sameLocationRadiusMeters) {
        match = bucket;
        break;
      }
    }

    if (match != null) {
      match.stops.add(stop);
      if (done) match.completedCount++;
    } else {
      final rawAddress = stop['address']?.toString() ??
          stop['addressSnapshot']?.toString() ??
          'Điểm giao/nhận';
      buckets.add(
        _MutableGroup(
          point: coord,
          address: rawAddress,
          stops: [stop],
          completedCount: done ? 1 : 0,
        ),
      );
    }
  }

  return [
    for (int i = 0; i < buckets.length; i++)
      DriverStopLocationGroup(
        pointIndex: i + 1,
        point: buckets[i].point,
        address: buckets[i].address,
        shortAddress: _shortenAddress(buckets[i].address),
        stops: List.unmodifiable(buckets[i].stops),
        completedCount: buckets[i].completedCount,
      ),
  ];
}

class _MutableGroup {
  final LatLng point;
  final String address;
  final List<Map<String, dynamic>> stops;
  int completedCount;

  _MutableGroup({
    required this.point,
    required this.address,
    required this.stops,
    required this.completedCount,
  });
}
