import 'package:latlong2/latlong.dart';

class TrafficCamera {
  final String code;
  final String name;
  final String? address;
  final double latitude;
  final double longitude;
  final double warningDistance; // in meters (default 350m)
  final double? bearing; // direction (0..360), null for all directions
  final String? district;
  final String? city;
  final String cameraType; // SPEED, RED_LIGHT, LANE, COMBINED
  final int speedLimitKmh;
  final String? description;
  final bool isActive;

  // Runtime state for navigation
  bool isAnnounced;
  double? currentDistanceMeters;

  TrafficCamera({
    required this.code,
    required this.name,
    this.address,
    required this.latitude,
    required this.longitude,
    this.warningDistance = 350.0,
    this.bearing,
    this.district,
    this.city,
    this.cameraType = 'COMBINED',
    this.speedLimitKmh = 50,
    this.description,
    this.isActive = true,
    this.isAnnounced = false,
    this.currentDistanceMeters,
  });

  bool get enforcesSpeed => cameraType == 'SPEED' || cameraType == 'COMBINED';
  bool get enforcesRedLight => cameraType == 'RED_LIGHT' || cameraType == 'COMBINED';

  LatLng get location => LatLng(latitude, longitude);

  factory TrafficCamera.fromJson(Map<String, dynamic> json) {
    final rawType = json['cameraType']?.toString().trim().toUpperCase();
    final safeType = (rawType == 'SPEED' ||
            rawType == 'RED_LIGHT' ||
            rawType == 'LANE' ||
            rawType == 'COMBINED')
        ? rawType!
        : 'COMBINED';
    return TrafficCamera(
      code: json['code']?.toString() ?? '',
      name: json['name']?.toString() ?? 'Camera giám sát',
      address: json['address']?.toString(),
      latitude: (json['latitude'] as num?)?.toDouble() ?? 0.0,
      longitude: (json['longitude'] as num?)?.toDouble() ?? 0.0,
      warningDistance: (json['warningDistance'] as num?)?.toDouble() ?? 350.0,
      bearing: (json['bearing'] as num?)?.toDouble(),
      district: json['district']?.toString(),
      city: json['city']?.toString() ?? 'Hồ Chí Minh',
      cameraType: safeType,
      speedLimitKmh: (json['speedLimitKmh'] as num?)?.toInt() ?? 50,
      description: json['description']?.toString(),
      isActive: json['isActive'] == null ? true : (json['isActive'] == true),
    );
  }

  Map<String, dynamic> toJson() => {
    'code': code,
    'name': name,
    'address': address,
    'latitude': latitude,
    'longitude': longitude,
    'warningDistance': warningDistance,
    'bearing': bearing,
    'district': district,
    'city': city,
    'cameraType': cameraType,
    'speedLimitKmh': speedLimitKmh,
    'description': description,
    'isActive': isActive,
  };
}
