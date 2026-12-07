import 'dart:math' as math;
import 'package:latlong2/latlong.dart';

class DriverStopLocationGroup {
  final int pointIndex;
  final LatLng point;
  final String address;
  final String shortAddress;
  final List<Map<String, dynamic>> stops;
  final int completedCount;
  final bool isActive;

  const DriverStopLocationGroup({
    required this.pointIndex,
    required this.point,
    required this.address,
    required this.shortAddress,
    required this.stops,
    required this.completedCount,
    this.isActive = false,
  });

  int get orderCount => stops.length;
  bool get hasMultipleOrders => stops.length > 1;
  bool get isAllCompleted =>
      stops.isNotEmpty && completedCount == stops.length;
  bool get isPartial => completedCount > 0 && completedCount < stops.length;
}

const double _sameLocationRadiusMeters = 15.0;

const Set<String> _doneStopStatuses = {
  'DA GIAO',
  'ĐÃ GIAO',
  'DA LAY HANG',
  'ĐÃ LẤY HÀNG',
  'LẤY THẤT BẠI',
  'GIAO THẤT BẠI',
  'THẤT BẠI',
  'THAT BAI',
  'ĐÃ HỦY',
  'DỪNG DO SỰ CỐ',
  'ĐÃ HOÀN KHO',
  'ĐÃ XUẤT BƯU CỤC',
  'ĐÃ TỚI KHO ĐÍCH',
  'COMPLETED',
};

bool isDriverStopDone(Map<String, dynamic> stop) {
  if (stop['isCheckedIn'] == true) return true;
  final status = (stop['status']?.toString() ?? '').toUpperCase().trim();
  return _doneStopStatuses.contains(status);
}

DriverStopLocationGroup? findActiveStopGroup(
  List<DriverStopLocationGroup> groups, {
  bool isRouteStarted = true,
}) {
  if (!isRouteStarted || groups.isEmpty) return null;
  for (final group in groups) {
    if (group.isActive && !group.isAllCompleted) {
      return group;
    }
  }
  for (final group in groups) {
    if (!group.isAllCompleted) {
      return group;
    }
  }
  return null;
}

int _paintPriorityForGroup(
  DriverStopLocationGroup group,
  DriverStopLocationGroup? activeGroup,
) {
  if (activeGroup != null && group.pointIndex == activeGroup.pointIndex) {
    return 3;
  }
  if (group.isPartial) return 2;
  if (!group.isAllCompleted) return 1;
  return 0;
}

/// Orders stop groups so completed pins draw first and the active stop pin
/// always renders on top when nearby pins overlap.
List<DriverStopLocationGroup> sortStopGroupsForMapPaint(
  List<DriverStopLocationGroup> groups, {
  DriverStopLocationGroup? activeGroup,
}) {
  final sorted = List<DriverStopLocationGroup>.from(groups);
  sorted.sort((a, b) {
    final pCmp = _paintPriorityForGroup(a, activeGroup)
        .compareTo(_paintPriorityForGroup(b, activeGroup));
    if (pCmp != 0) return pCmp;
    return a.pointIndex.compareTo(b.pointIndex);
  });
  return sorted;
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
    final bool stopActive = stop['isActive'] == true && !done;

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
      if (stopActive) match.isActive = true;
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
          isActive: stopActive,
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
        isActive: buckets[i].isActive,
      ),
  ];
}

class DriverRouteLeg {
  final String kind; // 'DRIVER' | 'DEPOT' | 'STOP' | 'RETURN'
  final String label;
  final String? sublabel;
  final bool isCompleted;
  final bool isActive;
  final LatLng? point;

  const DriverRouteLeg({
    required this.kind,
    required this.label,
    this.sublabel,
    this.isCompleted = false,
    this.isActive = false,
    this.point,
  });
}

List<DriverRouteLeg> buildDriverRouteLegs({
  required List<DriverStopLocationGroup> groupedStops,
  DriverStopLocationGroup? activeGroup,
  LatLng? driverLocation,
  LatLng? facilityLocation,
  String? facilityName,
  String? facilityCode,
  required bool isPickupRoute,
  bool isRouteStarted = true,
  bool needsReturnToHub = false,
}) {
  if (groupedStops.isEmpty) return const [];
  final bool allStopsDone = groupedStops.every((g) => g.isAllCompleted);
  final String hubTitle = (facilityName != null && facilityName.trim().isNotEmpty)
      ? facilityName.trim()
      : 'Bưu cục quản lý';
  final String hubShort = (facilityCode != null && facilityCode.trim().isNotEmpty)
      ? 'Kho ${facilityCode.trim()}'
      : hubTitle;

  final List<DriverRouteLeg> legs = [];
  if (isPickupRoute) {
    legs.add(
      DriverRouteLeg(
        kind: 'DRIVER',
        label: 'Vị trí tài xế',
        sublabel: 'Xuất phát đi lấy hàng',
        isCompleted: isRouteStarted,
        point: driverLocation,
      ),
    );
    for (final g in groupedStops) {
      final bool gActive = activeGroup != null && g.pointIndex == activeGroup.pointIndex;
      legs.add(
        DriverRouteLeg(
          kind: 'STOP',
          label: g.hasMultipleOrders
              ? 'Lấy #${g.pointIndex} (${g.orderCount} đơn)'
              : 'Lấy #${g.pointIndex}',
          sublabel: g.shortAddress,
          isCompleted: g.isAllCompleted,
          isActive: gActive,
          point: g.point,
        ),
      );
    }
    legs.add(
      DriverRouteLeg(
        kind: 'RETURN',
        label: 'Kho đích: $hubShort',
        sublabel: hubTitle,
        isCompleted: false,
        isActive: allStopsDone && needsReturnToHub,
        point: facilityLocation,
      ),
    );
  } else {
    legs.add(
      DriverRouteLeg(
        kind: 'DEPOT',
        label: hubShort,
        sublabel: hubTitle,
        isCompleted: isRouteStarted,
        point: facilityLocation,
      ),
    );
    for (final g in groupedStops) {
      final bool gActive = activeGroup != null && g.pointIndex == activeGroup.pointIndex;
      legs.add(
        DriverRouteLeg(
          kind: 'STOP',
          label: g.hasMultipleOrders
              ? 'Giao #${g.pointIndex} (${g.orderCount} đơn)'
              : 'Giao #${g.pointIndex}',
          sublabel: g.shortAddress,
          isCompleted: g.isAllCompleted,
          isActive: gActive,
          point: g.point,
        ),
      );
    }
    if (allStopsDone && needsReturnToHub) {
      legs.add(
        DriverRouteLeg(
          kind: 'RETURN',
          label: 'Hoàn kho: $hubShort',
          sublabel: hubTitle,
          isCompleted: false,
          isActive: true,
          point: facilityLocation,
        ),
      );
    }
  }
  return legs;
}

class _MutableGroup {
  final LatLng point;
  final String address;
  final List<Map<String, dynamic>> stops;
  int completedCount;
  bool isActive;

  _MutableGroup({
    required this.point,
    required this.address,
    required this.stops,
    required this.completedCount,
    required this.isActive,
  });
}
