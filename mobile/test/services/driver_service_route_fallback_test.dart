import 'package:flutter_test/flutter_test.dart';
import 'package:latlong2/latlong.dart';
import 'package:velocity_mobile/services/driver_service.dart';

void main() {
  group('DriverService.buildSequentialRoadRoute', () {
    final p0 = const LatLng(10.8485, 106.7605);
    final p1 = const LatLng(10.8345, 106.7826);
    final p2 = const LatLng(10.8404, 106.7793);
    final p3 = const LatLng(10.8465, 106.7885);

    test('stitches all Goong segments without duplicating shared junction points', () async {
      final route = await DriverService.buildSequentialRoadRoute(
        waypoints: [p0, p1, p2],
        fetchPrimarySegment: (a, b) async {
          final mid = LatLng((a.latitude + b.latitude) / 2, (a.longitude + b.longitude) / 2);
          return (points: [a, mid, b], rateLimited: false);
        },
        fetchFallbackRoute: (_) async => throw Exception('OSRM should not be called'),
      );

      // 3 points + 3 points minus 1 shared junction = 5 points
      expect(route.length, 5);
      expect(route.first, p0);
      expect(route.last, p2);
    });

    test('halts primary calls immediately on 429 rate-limit and fills missing gaps via OSRM fallback', () async {
      final calledPrimary = <int>[];
      final fallbackCalls = <List<LatLng>>[];
      final waypoints = [p0, p1, p2, p3];

      final route = await DriverService.buildSequentialRoadRoute(
        waypoints: waypoints,
        maxConcurrentPrimary: 1,
        fetchPrimarySegment: (a, b) async {
          if (a == p0) {
            calledPrimary.add(0);
            return (points: <LatLng>[p0, const LatLng(10.841, 106.771), p1], rateLimited: false);
          }
          if (a == p1) {
            calledPrimary.add(1);
            // Simulate Goong HTTP 429 on leg 1
            return (points: null, rateLimited: true);
          }
          calledPrimary.add(2);
          return (points: null, rateLimited: false);
        },
        fetchFallbackRoute: (stops) async {
          fallbackCalls.add(stops);
          final out = <LatLng>[];
          for (int i = 0; i < stops.length - 1; i++) {
            final a = stops[i];
            final b = stops[i + 1];
            if (out.isEmpty) out.add(a);
            out.add(LatLng((a.latitude + b.latitude) / 2 + 0.001, (a.longitude + b.longitude) / 2));
            out.add(b);
          }
          return out;
        },
      );

      // Leg 2 was never attempted on Goong because Leg 1 triggered rateLimited
      expect(calledPrimary, [0, 1]);
      // Contiguous gap [p1, p2, p3] fetched in a single OSRM call
      expect(fallbackCalls.length, 1);
      expect(fallbackCalls.first, [p1, p2, p3]);
      // Full stitched polyline has >2 road points per leg (no straight-line chim bay)
      expect(route.length, 7);
    });

    test('uses single full OSRM request when every primary segment fails with 429', () async {
      final fallbackCalls = <List<LatLng>>[];
      final route = await DriverService.buildSequentialRoadRoute(
        waypoints: [p0, p1, p2],
        fetchPrimarySegment: (_, _) async => (points: null, rateLimited: true),
        fetchFallbackRoute: (stops) async {
          fallbackCalls.add(stops);
          return [
            stops.first,
            const LatLng(10.840, 106.770),
            stops[1],
            const LatLng(10.842, 106.780),
            stops.last,
          ];
        },
      );

      expect(fallbackCalls.length, 1);
      expect(fallbackCalls.first, [p0, p1, p2]);
      expect(route.length, 5);
    });
  });

  group('DriverService.parseOsrmDirections', () {
    test('parses OSRM steps=true JSON into RouteModel with Vietnamese turn instructions', () {
      final sampleJson = {
        'code': 'Ok',
        'routes': [
          {
            'geometry': {
              'coordinates': [
                [106.760671, 10.848458],
                [106.760730, 10.848863],
                [106.760653, 10.850532],
              ],
            },
            'legs': [
              {
                'steps': [
                  {
                    'distance': 75.2,
                    'duration': 11,
                    'name': 'Hẻm 8 Số 13',
                    'maneuver': {
                      'type': 'depart',
                      'modifier': 'left',
                      'location': [106.760671, 10.848458],
                    },
                    'geometry': {
                      'coordinates': [
                        [106.760671, 10.848458],
                        [106.760730, 10.848863],
                      ],
                    },
                  },
                  {
                    'distance': 163.5,
                    'duration': 25,
                    'name': 'Đường Số 13',
                    'maneuver': {
                      'type': 'turn',
                      'modifier': 'slight left',
                      'location': [106.760730, 10.848863],
                    },
                    'geometry': {
                      'coordinates': [
                        [106.760730, 10.848863],
                        [106.760653, 10.850532],
                      ],
                    },
                  },
                ],
              },
            ],
          },
        ],
      };

      final model = DriverService.parseOsrmDirections(sampleJson);
      expect(model.isNotEmpty, isTrue);
      expect(model.points.length, 3);
      expect(model.steps.length, 2);
      expect(model.steps[0].instruction, contains('Hẻm 8 Số 13'));
      expect(model.steps[1].instruction, contains('Chếch sang trái vào Đường Số 13'));
      expect(model.steps[1].maneuver, 'turn-left');
    });
  });
}
