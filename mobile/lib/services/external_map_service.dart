import 'dart:io' show Platform;
import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

typedef ExternalUrlLauncher = Future<bool> Function(
  Uri uri, {
  LaunchMode mode,
});

class ExternalMapService {
  static Uri buildGoogleMapsNavigationUri({
    double? latitude,
    double? longitude,
    String? address,
  }) {
    final bool hasValidCoords = latitude != null &&
        longitude != null &&
        latitude.isFinite &&
        longitude.isFinite &&
        (latitude != 0.0 || longitude != 0.0);

    final String? trimmedAddress =
        address?.trim().isNotEmpty == true ? address!.trim() : null;

    if (!kIsWeb && hasValidCoords && Platform.isAndroid) {
      return Uri.parse('google.navigation:q=$latitude,$longitude&mode=d');
    }

    if (!kIsWeb && hasValidCoords && Platform.isIOS) {
      return Uri.parse(
        'comgooglemaps://?daddr=$latitude,$longitude&directionsmode=driving',
      );
    }

    return buildGoogleMapsWebUri(
      latitude: latitude,
      longitude: longitude,
      address: trimmedAddress,
    );
  }

  static Uri buildGoogleMapsWebUri({
    double? latitude,
    double? longitude,
    String? address,
  }) {
    final bool hasValidCoords = latitude != null &&
        longitude != null &&
        latitude.isFinite &&
        longitude.isFinite &&
        (latitude != 0.0 || longitude != 0.0);

    final String destination = hasValidCoords
        ? '$latitude,$longitude'
        : (address?.trim() ?? '');

    return Uri.https('www.google.com', '/maps/dir/', {
      'api': '1',
      if (destination.isNotEmpty) 'destination': destination,
      'travelmode': 'driving',
    });
  }

  static List<Uri> buildCandidateUris({
    double? latitude,
    double? longitude,
    String? address,
  }) {
    final bool hasValidCoords = latitude != null &&
        longitude != null &&
        latitude.isFinite &&
        longitude.isFinite &&
        (latitude != 0.0 || longitude != 0.0);

    final List<Uri> candidates = [];
    final Uri primary = buildGoogleMapsNavigationUri(
      latitude: latitude,
      longitude: longitude,
      address: address,
    );
    candidates.add(primary);

    if (!kIsWeb && hasValidCoords && Platform.isAndroid) {
      final String label = (address?.trim().isNotEmpty == true)
          ? '(${Uri.encodeComponent(address!.trim())})'
          : '';
      candidates.add(
        Uri.parse('geo:$latitude,$longitude?q=$latitude,$longitude$label'),
      );
    }

    final Uri webUri = buildGoogleMapsWebUri(
      latitude: latitude,
      longitude: longitude,
      address: address,
    );
    if (candidates.every((u) => u.toString() != webUri.toString())) {
      candidates.add(webUri);
    }

    return candidates;
  }

  static Future<bool> openGoogleMapsDirections({
    double? latitude,
    double? longitude,
    String? address,
    ExternalUrlLauncher? customLauncher,
  }) async {
    final bool hasValidCoords = latitude != null &&
        longitude != null &&
        latitude.isFinite &&
        longitude.isFinite &&
        (latitude != 0.0 || longitude != 0.0);
    final bool hasAddress = address != null && address.trim().isNotEmpty;
    if (!hasValidCoords && !hasAddress) return false;

    final launcher = customLauncher ??
        (Uri uri, {LaunchMode mode = LaunchMode.externalApplication}) =>
            launchUrl(uri, mode: mode);

    final candidates = buildCandidateUris(
      latitude: latitude,
      longitude: longitude,
      address: address,
    );

    for (final uri in candidates) {
      try {
        final bool launched = await launcher(
          uri,
          mode: LaunchMode.externalApplication,
        );
        if (launched) return true;
      } catch (_) {
        // Try next candidate scheme
      }
    }
    return false;
  }

  static Future<void> openFromStop(
    BuildContext context,
    Map<String, dynamic> stop, {
    ExternalUrlLauncher? customLauncher,
  }) async {
    final double? lat = double.tryParse(stop['latitude']?.toString() ?? '');
    final double? lng = double.tryParse(stop['longitude']?.toString() ?? '');
    final String? address =
        stop['address']?.toString() ?? stop['addressSnapshot']?.toString();

    final bool ok = await openGoogleMapsDirections(
      latitude: lat,
      longitude: lng,
      address: address,
      customLauncher: customLauncher,
    );

    if (!ok && context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Không thể mở Google Maps trên thiết bị này.'),
          behavior: SnackBarBehavior.floating,
        ),
      );
    }
  }
}
