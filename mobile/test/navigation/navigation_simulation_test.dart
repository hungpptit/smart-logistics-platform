import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart';
import 'package:latlong2/latlong.dart';
import 'package:velocity_mobile/navigation/navigation_engine.dart';
import 'package:velocity_mobile/navigation/route_model.dart';
import 'package:velocity_mobile/screens/driver/widgets/nav_simulation_sheet.dart';
import 'package:velocity_mobile/services/camera_service.dart';

RouteModel _buildTestRoute() {
  // 2 segments: 0m -> 500m (Step 1), 500m -> 1000m (Step 2)
  const p0 = LatLng(10.8480, 106.7719);
  const p1 = LatLng(10.8525, 106.7719); // ~500m north (near CAM_HCMC_TD_01)
  const p2 = LatLng(10.8570, 106.7719); // ~1000m north
  return RouteModel(
    points: const [p0, p1, p2],
    cumDist: const [0.0, 500.0, 1000.0],
    steps: [
      NavStep(
        index: 0,
        instruction: 'Đi thẳng đường 1',
        maneuver: 'straight',
        startDist: 0.0,
        endDist: 500.0,
        startLocation: p0,
        endLocation: p1,
        distanceText: '500 m',
      ),
      NavStep(
        index: 1,
        instruction: 'Rẽ phải vào đường 2',
        maneuver: 'turn-right',
        startDist: 500.0,
        endDist: 1000.0,
        startLocation: p1,
        endLocation: p2,
        distanceText: '500 m',
      ),
    ],
  );
}

Position _makePos(double lat, double lng, double speedKmh, DateTime time) {
  return Position(
    longitude: lng,
    latitude: lat,
    timestamp: time,
    accuracy: 5.0,
    altitude: 0.0,
    altitudeAccuracy: 1.0,
    heading: 0.0,
    headingAccuracy: 1.0,
    speed: speedKmh / 3.6,
    speedAccuracy: 0.5,
  );
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('NavigationEngine opt-in simulation', () {
    test('inactive by default and processes live GPS normally without fallback limit', () {
      final engine = NavigationEngine(initialRoute: _buildTestRoute());
      addTearDown(engine.dispose);

      expect(engine.isSimulationActive, false);
      final now = DateTime.now();
      engine.processLiveGpsPosition(_makePos(10.8481, 106.7719, 25.0, now));

      expect(engine.state.speedKmh, closeTo(25.0, 0.5));
      expect(engine.state.currentSpeedLimitKmh, isNull);
      expect(engine.state.isOverSpeed, false);
    });

    test('startSpeedSimulation triggers overspeed alert at 90 km/h and blocks live GPS overwrite until stopped', () {
      final engine = NavigationEngine(initialRoute: _buildTestRoute());
      addTearDown(engine.dispose);

      final t0 = DateTime.now();
      engine.startSpeedSimulation(90.0, enableTimer: false, now: t0);
      expect(engine.isSimulationActive, true);
      expect(engine.state.speedKmh, closeTo(90.0, 0.5));
      expect(engine.state.currentSpeedLimitKmh, 50);

      // Stationary real GPS must be ignored while simulation is active
      engine.processLiveGpsPosition(_makePos(10.8480, 106.7719, 0.0, t0));
      expect(engine.state.speedKmh, closeTo(90.0, 0.5));

      // Hold > 2s triggers overspeed alert
      engine.simulateStepTick(now: t0.add(const Duration(milliseconds: 2300)));
      expect(engine.state.isOverSpeed, true);

      // Stopping simulation restores real GPS processing
      engine.stopSimulation();
      expect(engine.isSimulationActive, false);
      expect(engine.state.currentSpeedLimitKmh, isNull);
      expect(engine.state.isOverSpeed, false);

      final t1 = DateTime.now();
      engine.processLiveGpsPosition(_makePos(10.8481, 106.7719, 18.0, t1));
      expect(engine.state.speedKmh, closeTo(18.0, 0.5));
    });

    test('simulateMoveToNearestCamera enters camera warning zone', () async {
      await CameraService().loadCameras();
      final engine = NavigationEngine(initialRoute: _buildTestRoute());
      addTearDown(engine.dispose);

      final cam = await engine.simulateMoveToNearestCamera(enableTimer: false);
      expect(cam, isNotNull);
      expect(engine.isSimulationActive, true);
      expect(engine.state.nearbyAlertCamera, isNotNull);
    });

    test('simulateAdvanceToNextStep advances across steps > 300m', () {
      final engine = NavigationEngine(initialRoute: _buildTestRoute());
      addTearDown(engine.dispose);

      expect(engine.state.currentStepIndex, 0);
      final ok = engine.simulateAdvanceToNextStep(enableTimer: false);
      expect(ok, true);
      expect(engine.isSimulationActive, true);
      expect(engine.state.currentStepIndex, 1);
      expect(engine.state.currentStep?.instruction, 'Rẽ phải vào đường 2');
    });
  });

  group('NavSimulationSheet widget', () {
    testWidgets('renders 30/50/70/90 km/h, camera and next-step options, and stops cleanly', (tester) async {
      final engine = NavigationEngine(initialRoute: _buildTestRoute());
      addTearDown(engine.dispose);

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Builder(
              builder: (context) => ElevatedButton(
                onPressed: () => NavSimulationSheet.show(context, engine: engine),
                child: const Text('OpenSim'),
              ),
            ),
          ),
        ),
      );

      await tester.tap(find.text('OpenSim'));
      await tester.pumpAndSettle();

      expect(find.text('30'), findsOneWidget);
      expect(find.text('50'), findsOneWidget);
      expect(find.text('70'), findsOneWidget);
      expect(find.text('90'), findsOneWidget);
      expect(find.text('Tới camera\nphạt nguội'), findsOneWidget);
      expect(find.textContaining('Bước tiếp theo'), findsOneWidget);
      expect(find.text('Về GPS thật'), findsNothing);

      await tester.tap(find.text('70'));
      await tester.pumpAndSettle();
      expect(engine.isSimulationActive, true);
      expect(engine.simulatedSpeedTargetKmh, 70.0);

      // Reopen sheet -> Về GPS thật is now visible
      await tester.tap(find.text('OpenSim'));
      await tester.pumpAndSettle();
      expect(find.text('Về GPS thật'), findsOneWidget);

      await tester.tap(find.text('Về GPS thật'));
      await tester.pumpAndSettle();
      expect(engine.isSimulationActive, false);
    });
  });
}
