import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import '../core/constants/api_constants.dart';
import 'auth_service.dart';

class AddressPrediction {
  final String placeId;
  final String description;
  final String mainText;
  final String secondaryText;
  final double? lat;
  final double? lng;
  final String? provinceHint;
  final String? communeHint;

  AddressPrediction({
    required this.placeId,
    required this.description,
    required this.mainText,
    required this.secondaryText,
    this.lat,
    this.lng,
    this.provinceHint,
    this.communeHint,
  });

  factory AddressPrediction.fromJson(Map<String, dynamic> json) {
    final structured = json['structured_formatting'] ?? {};
    final compound = json['compound'] as Map<String, dynamic>?;
    final loc = json['geometry']?['location'];
    return AddressPrediction(
      placeId: json['place_id'] ?? json['placeId'] ?? '',
      description: json['description'] ?? '',
      mainText: structured['main_text'] ?? json['mainText'] ?? json['description'] ?? '',
      secondaryText: structured['secondary_text'] ?? json['secondaryText'] ?? '',
      lat: (loc?['lat'] as num?)?.toDouble(),
      lng: (loc?['lng'] as num?)?.toDouble(),
      provinceHint: compound?['province']?.toString(),
      communeHint: compound?['commune']?.toString(),
    );
  }
}

class LocationService {
  static List<Map<String, dynamic>> _cachedProvinces = [];
  static final Map<String, List<Map<String, dynamic>>> _cachedWardsByProvince = {};

  /// Performs an authenticated GET with one automatic retry if JWT expired (401).
  static Future<http.Response?> _getAuthorizedWithRetry(
    Uri uri, {
    Duration timeout = const Duration(seconds: 8),
  }) async {
    Future<http.Response> send(String? token) {
      return http
          .get(
            uri,
            headers: {
              'Content-Type': 'application/json',
              if (token != null && token.isNotEmpty) 'Authorization': 'Bearer $token',
            },
          )
          .timeout(timeout);
    }

    var token = await AuthService.getToken();
    var response = await send(token);
    if (response.statusCode == 401) {
      final refreshedToken = await AuthService.tryRefreshToken();
      if (refreshedToken != null && refreshedToken.isNotEmpty) {
        response = await send(refreshedToken);
      }
    }
    return response;
  }

  /// Fetch real-time live Vietnam address predictions from backend & OpenStreetMap Nominatim.
  static Future<List<AddressPrediction>> fetchAutocomplete(String input) async {
    if (input.trim().length < 2) {
      return [];
    }

    // 1. Call Backend API (/locations/autocomplete -> Goong Places)
    try {
      final uri = Uri.parse(ApiConstants.locationAutocomplete(input));
      final response = await _getAuthorizedWithRetry(uri);
      if (response != null && response.statusCode == 200) {
        final body = jsonDecode(response.body);
        if (body['success'] == true && body['data'] is List && (body['data'] as List).isNotEmpty) {
          final List list = body['data'];
          return list
              .whereType<Map>()
              .map((item) => AddressPrediction.fromJson(Map<String, dynamic>.from(item)))
              .toList();
        }
      }
    } catch (e) {
      debugPrint('⚠️ [Autocomplete] Backend error: $e');
    }

    // 2. Fallback to OpenStreetMap Nominatim keeping coordinates & addressdetails hints
    try {
      final uri = Uri.parse(
        'https://nominatim.openstreetmap.org/search?q=${Uri.encodeComponent(input)}&countrycodes=vn&format=json&addressdetails=1&limit=5',
      );
      final response = await http.get(
        uri,
        headers: {
          'User-Agent': 'SmartLogisticsPlatform/1.0',
          'Accept-Language': 'vi-VN,vi;q=0.9',
        },
      ).timeout(const Duration(seconds: 5));

      if (response.statusCode == 200) {
        final List list = jsonDecode(response.body);
        if (list.isNotEmpty) {
          return list.map((raw) {
            final item = Map<String, dynamic>.from(raw as Map);
            final displayName = (item['display_name'] ?? '').toString();
            final addrObj = item['address'] is Map ? Map<String, dynamic>.from(item['address']) : <String, dynamic>{};

            final houseNumber = (addrObj['house_number'] ?? '').toString().trim();
            final road = (addrObj['road'] ?? addrObj['street'] ?? '').toString().trim();
            final builtMain = [houseNumber, road].where((s) => s.isNotEmpty).join(' ').trim();

            final parts = displayName.split(',').map((s) => s.trim()).where((s) => s.isNotEmpty).toList();
            final main = builtMain.isNotEmpty ? builtMain : (parts.isNotEmpty ? parts.first : displayName);
            final secondary = parts.skip(1).take(3).join(', ');

            final provHint = (addrObj['state'] ?? addrObj['province'] ?? addrObj['city'] ?? '').toString().trim();
            final communeHint = (addrObj['suburb'] ??
                    addrObj['quarter'] ??
                    addrObj['neighbourhood'] ??
                    addrObj['village'] ??
                    addrObj['town'] ??
                    '')
                .toString()
                .trim();

            return AddressPrediction(
              placeId: 'osm-${item['place_id']}',
              description: displayName,
              mainText: main,
              secondaryText: secondary,
              lat: double.tryParse((item['lat'] ?? '').toString()),
              lng: double.tryParse((item['lon'] ?? '').toString()),
              provinceHint: provHint.isNotEmpty ? provHint : null,
              communeHint: communeHint.isNotEmpty ? communeHint : null,
            );
          }).toList();
        }
      }
    } catch (e) {
      debugPrint('⚠️ [Autocomplete] Nominatim error: $e');
    }

    return [];
  }

  /// Synchronized call to Backend GET /locations/provinces with session cache & 401 retry.
  static Future<List<Map<String, dynamic>>> fetchProvinces() async {
    try {
      final uri = Uri.parse(ApiConstants.locationProvinces);
      final response = await _getAuthorizedWithRetry(uri);
      if (response != null && response.statusCode == 200) {
        final body = jsonDecode(response.body);
        if (body['success'] == true && body['data'] is List && (body['data'] as List).isNotEmpty) {
          final list = List<Map<String, dynamic>>.from(body['data']);
          _cachedProvinces = list;
          return list;
        }
      }
    } catch (e) {
      debugPrint('⚠️ [Provinces] API error: $e');
    }

    if (_cachedProvinces.isNotEmpty) {
      return List<Map<String, dynamic>>.from(_cachedProvinces);
    }
    return [];
  }

  /// Fetch Districts (kept only for backward compatibility with unused legacy callers).
  static Future<List<Map<String, dynamic>>> fetchDistricts(String provinceCode) async {
    return [];
  }

  /// Synchronized call to Backend GET /locations/provinces/:provinceCode/wards with session cache & 401 retry.
  static Future<List<Map<String, dynamic>>> fetchWards(String provinceCode, [String? districtCode]) async {
    try {
      final uri = Uri.parse(ApiConstants.locationWards(provinceCode));
      final response = await _getAuthorizedWithRetry(uri);
      if (response != null && response.statusCode == 200) {
        final body = jsonDecode(response.body);
        if (body['success'] == true && body['data'] is List && (body['data'] as List).isNotEmpty) {
          final list = List<Map<String, dynamic>>.from(body['data']);
          _cachedWardsByProvince[provinceCode] = list;
          return list;
        }
      }
    } catch (e) {
      debugPrint('⚠️ [Wards] API error (provinceCode=$provinceCode): $e');
    }

    final cached = _cachedWardsByProvince[provinceCode];
    if (cached != null && cached.isNotEmpty) {
      return List<Map<String, dynamic>>.from(cached);
    }
    return [];
  }

  /// Forward geocode via Backend GET /locations/geocode.
  static Future<Map<String, dynamic>?> geocodeAddress(String address) async {
    final trimmed = address.trim();
    if (trimmed.isEmpty) return null;
    try {
      final uri = Uri.parse(ApiConstants.locationGeocode(trimmed));
      final response = await _getAuthorizedWithRetry(uri, timeout: const Duration(seconds: 6));
      if (response != null && response.statusCode == 200) {
        final body = jsonDecode(response.body);
        if (body['success'] == true && body['data'] is Map) {
          final data = Map<String, dynamic>.from(body['data']);
          final lat = (data['latitude'] as num?)?.toDouble();
          final lng = (data['longitude'] as num?)?.toDouble();
          if (lat != null && lng != null && (lat != 0 || lng != 0)) {
            return data;
          }
        }
      }
    } catch (e) {
      debugPrint('⚠️ [Geocode] Error: $e');
    }
    return null;
  }

  /// Reverse Geocode: GPS [lat, lng] -> short/formatted address + Province/Commune hints.
  static Future<Map<String, dynamic>?> reverseGeocode(double lat, double lng) async {
    String formattedAddress = '';
    String shortAddress = '';
    String provinceName = '';
    String communeName = '';

    // 1. OpenStreetMap Nominatim
    try {
      final uri = Uri.parse(
        'https://nominatim.openstreetmap.org/reverse?lat=$lat&lon=$lng&format=json&addressdetails=1',
      );
      final response = await http.get(
        uri,
        headers: {
          'User-Agent': 'SmartLogisticsPlatform/1.0',
          'Accept-Language': 'vi-VN,vi;q=0.9',
        },
      ).timeout(const Duration(seconds: 4));

      if (response.statusCode == 200) {
        final body = jsonDecode(response.body);
        formattedAddress = body['display_name'] as String? ?? '';
        final addressObj = body['address'] as Map<String, dynamic>? ?? {};

        provinceName = (addressObj['state'] ??
            addressObj['province'] ??
            addressObj['city'] ??
            addressObj['region'] ??
            '') as String;

        communeName = (addressObj['suburb'] ??
            addressObj['quarter'] ??
            addressObj['neighbourhood'] ??
            addressObj['village'] ??
            addressObj['town'] ??
            '') as String;

        final road = (addressObj['road'] ??
            addressObj['street'] ??
            addressObj['pedestrian'] ??
            addressObj['building'] ??
            addressObj['amenity'] ??
            '') as String;
        final houseNumber = (addressObj['house_number'] ?? addressObj['building_number'] ?? '') as String;
        final neighbourhood = (addressObj['neighbourhood'] ?? addressObj['residential'] ?? '') as String;

        if (houseNumber.isNotEmpty && road.isNotEmpty) {
          shortAddress = neighbourhood.isNotEmpty && !neighbourhood.toLowerCase().startsWith('phường') && !neighbourhood.toLowerCase().startsWith('xã')
              ? '$houseNumber $road, $neighbourhood'
              : '$houseNumber $road';
        } else if (road.isNotEmpty) {
          shortAddress = road;
        } else if (formattedAddress.isNotEmpty) {
          final parts = formattedAddress.split(',');
          shortAddress = parts.take(2).join(',').trim();
        }
      }
    } catch (e) {
      debugPrint('⚠️ Nominatim Reverse Geocode timeout/error: $e');
    }

    // 2. Supplement Province/Commune via BigDataCloud when missing or Thu Duc city
    if (provinceName.isEmpty || provinceName.toLowerCase().contains('thủ đức') || communeName.isEmpty) {
      try {
        final uriBdc = Uri.parse(
          'https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=$lat&longitude=$lng&localityLanguage=vi',
        );
        final resBdc = await http.get(uriBdc).timeout(const Duration(seconds: 4));
        if (resBdc.statusCode == 200) {
          final bodyBdc = jsonDecode(resBdc.body);
          final bdcProv = bodyBdc['principalSubdivision'] as String? ?? bodyBdc['city'] as String? ?? '';
          final bdcCommune = bodyBdc['locality'] as String? ?? '';

          if (bdcProv.isNotEmpty) {
            provinceName = bdcProv;
          }
          if (communeName.isEmpty && bdcCommune.isNotEmpty) {
            communeName = bdcCommune;
          }
          if (formattedAddress.isEmpty) {
            formattedAddress = [bdcCommune, bdcProv, 'Việt Nam'].where((s) => s.isNotEmpty).join(', ');
          }
          if (shortAddress.isEmpty) {
            shortAddress = bdcCommune;
          }
        }
      } catch (e) {
        debugPrint('⚠️ BigDataCloud Reverse Geocode timeout/error: $e');
      }
    }

    if (formattedAddress.isNotEmpty || provinceName.isNotEmpty) {
      return {
        'formattedAddress': formattedAddress,
        'shortAddress': shortAddress,
        'province': provinceName,
        'commune': communeName,
      };
    }
    return null;
  }

  /// Synchronized call to Backend GET /locations/place-detail?placeId=...
  static Future<Map<String, dynamic>?> fetchPlaceDetail(String placeId) async {
    try {
      final uri = Uri.parse(ApiConstants.locationPlaceDetail(placeId));
      final response = await _getAuthorizedWithRetry(uri, timeout: const Duration(seconds: 4));
      if (response != null && response.statusCode == 200) {
        final body = jsonDecode(response.body);
        if (body['success'] == true && body['data'] is Map) {
          return Map<String, dynamic>.from(body['data']);
        }
      }
    } catch (_) {}
    return null;
  }

  // ===========================================================================
  // Shared Vietnamese Administrative Normalization & Line1 Extraction Helpers
  // ===========================================================================

  static String normalizeProvinceName(String raw) {
    return raw
        .toLowerCase()
        .replaceAll(RegExp(r'\btp\.?\s*hcm\b|\bhcm\b|\bsài gòn\b'), 'hồ chí minh')
        .replaceAll(RegExp(r'^(thành phố|tỉnh|tp\.?)\s+', caseSensitive: false), '')
        .trim();
  }

  static String? matchProvinceCode(List<Map<String, dynamic>> provinces, String? rawName) {
    if (rawName == null || rawName.trim().isEmpty || provinces.isEmpty) return null;
    final target = normalizeProvinceName(rawName);
    if (target.isEmpty) return null;

    for (final p in provinces) {
      final full = normalizeProvinceName((p['fullName'] ?? '').toString());
      final name = normalizeProvinceName((p['name'] ?? '').toString());
      if (full == target || name == target) {
        return '${p['code']}';
      }
    }

    final sorted = List<Map<String, dynamic>>.from(provinces)
      ..sort((a, b) => (b['name'] ?? '').toString().length.compareTo((a['name'] ?? '').toString().length));
    for (final p in sorted) {
      final name = normalizeProvinceName((p['name'] ?? '').toString());
      if (name.length >= 2 && (target.contains(name) || name.contains(target))) {
        return '${p['code']}';
      }
    }
    return null;
  }

  static String normalizeWardName(String raw) {
    return raw
        .toLowerCase()
        .replaceAll(RegExp(r'^(phường|xã|thị trấn|p\.|x\.)\s+', caseSensitive: false), '')
        .trim();
  }

  static String? matchWardCode(List<Map<String, dynamic>> wards, String? rawName) {
    if (rawName == null || rawName.trim().isEmpty || wards.isEmpty) return null;
    final rawTarget = normalizeWardName(rawName);
    if (rawTarget.isEmpty) return null;
    final noUnit = rawTarget.replaceAll(RegExp(r'\s+[a-z0-9]$', caseSensitive: false), '').trim();

    for (final w in wards) {
      final full = (w['fullName'] ?? '').toString().toLowerCase().trim();
      final nameClean = normalizeWardName((w['name'] ?? '').toString());
      if (full == rawName.toLowerCase().trim() || nameClean == rawTarget) {
        return '${w['code']}';
      }
    }

    if (noUnit.isNotEmpty && noUnit != rawTarget) {
      for (final w in wards) {
        if (normalizeWardName((w['name'] ?? '').toString()) == noUnit) {
          return '${w['code']}';
        }
      }
    }

    final sorted = List<Map<String, dynamic>>.from(wards)
      ..sort((a, b) => (b['name'] ?? '').toString().length.compareTo((a['name'] ?? '').toString().length));
    for (final w in sorted) {
      final wc = normalizeWardName((w['name'] ?? '').toString());
      if (wc.length >= 3 && (rawTarget.contains(wc) || wc.contains(rawTarget))) {
        return '${w['code']}';
      }
    }
    return null;
  }

  /// Removes redundant ward/district/province/country fragments from an addressLine1 value.
  static String stripAdminSuffixFromLine1(
    String rawLine1, {
    String? wardName,
    String? provinceName,
  }) {
    final result = rawLine1.trim();
    if (result.isEmpty) return '';

    final parts = result.split(',').map((p) => p.trim()).where((p) => p.isNotEmpty).toList();
    if (parts.length <= 1) return result;

    final wardNorm = wardName != null && wardName.trim().isNotEmpty ? normalizeWardName(wardName) : '';
    final wardNoUnit = wardNorm.replaceAll(RegExp(r'\s+[a-z0-9]$', caseSensitive: false), '').trim();
    final provNorm = provinceName != null && provinceName.trim().isNotEmpty ? normalizeProvinceName(provinceName) : '';

    final kept = <String>[parts.first];
    for (int i = 1; i < parts.length; i++) {
      final seg = parts[i];
      final segLower = seg.toLowerCase();
      final segWardNorm = normalizeWardName(seg);
      final segProvNorm = normalizeProvinceName(seg);

      final isCountry = segLower == 'vietnam' || segLower == 'việt nam' || RegExp(r'^\d{5,6}$').hasMatch(segLower);
      final isProvince = provNorm.isNotEmpty && (segProvNorm == provNorm || segProvNorm.contains(provNorm));
      final isWard = wardNorm.isNotEmpty &&
          (segWardNorm == wardNorm ||
              (wardNoUnit.isNotEmpty && segWardNorm == wardNoUnit) ||
              segWardNorm.contains(wardNorm));
      final isRedundantDistrict = RegExp(
        r'^(quận|huyện|thị xã|tp\.?\s*thủ đức|thành phố thủ đức|q\.\s*\d+|q\d+)\b',
        caseSensitive: false,
      ).hasMatch(segLower);

      if (!isCountry && !isProvince && !isWard && !isRedundantDistrict) {
        kept.add(seg);
      }
    }

    return kept.join(', ').trim();
  }

  /// Extracts clean street/house line1 from autocomplete/place-detail output without losing street numbers.
  static String extractCleanAddressLine1({
    String? formattedAddress,
    String? mainText,
    String? secondaryText,
    String? wardName,
    String? provinceName,
  }) {
    final full = (formattedAddress ?? '').trim();
    if (full.isNotEmpty) {
      final stripped = stripAdminSuffixFromLine1(
        full,
        wardName: wardName,
        provinceName: provinceName,
      );
      if (stripped.isNotEmpty) {
        return stripped;
      }
    }

    final cleanMain = (mainText ?? '').trim();
    final cleanSec = (secondaryText ?? '').trim();
    if (cleanMain.isNotEmpty && cleanSec.isNotEmpty) {
      final secFirst = cleanSec.split(',').first.trim();
      final secFirstLower = secFirst.toLowerCase();
      final secNorm = normalizeWardName(secFirst);
      final isAdminSeg = secFirstLower.startsWith('phường') ||
          secFirstLower.startsWith('xã') ||
          secFirstLower.startsWith('quận') ||
          secFirstLower.startsWith('huyện') ||
          secFirstLower.startsWith('thị') ||
          secFirstLower.startsWith('thành phố') ||
          (wardName != null && wardName.isNotEmpty && secNorm == normalizeWardName(wardName));
      if (!isAdminSeg && RegExp(r'\d').hasMatch(secFirst)) {
        return '$cleanMain, $secFirst';
      }
    }

    return cleanMain;
  }

  /// Builds order address JSON payload, omitting fallback/default coordinates unless real coords exist.
  static Map<String, dynamic> buildOrderAddressPayload({
    required String addressLine1,
    required String province,
    required String ward,
    String? wardCode,
    double? latitude,
    double? longitude,
    bool hasRealCoords = false,
  }) {
    final map = <String, dynamic>{
      'addressLine1': addressLine1.trim(),
      'province': province,
      'ward': ward,
    };
    if (wardCode != null && wardCode.isNotEmpty) {
      map['wardCode'] = wardCode;
    }
    if (hasRealCoords &&
        latitude != null &&
        longitude != null &&
        (latitude != 0 || longitude != 0)) {
      map['latitude'] = latitude;
      map['longitude'] = longitude;
    }
    return map;
  }
}
