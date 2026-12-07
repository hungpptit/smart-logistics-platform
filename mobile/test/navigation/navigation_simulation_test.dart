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

    test('startAutoDriveSimulation advances position smoothly along polyline at 10x (2s = 20s) and restores live GPS cleanly', () {
      final engine = NavigationEngine(initialRoute: _buildTestRoute());
      addTearDown(engine.dispose);

      final t0 = DateTime.now();
      // Route dài 1000m, tốc độ 36 km/h (= 10 m/s), tua 10x -> 1s thật đi được 100m, 2s thật = 200m
      engine.startAutoDriveSimulation(
        initialSpeedKmh: 36.0,
        timeScale: 10.0,
        enableTimer: false,
        now: t0,
      );
      expect(engine.isAutoDriving, true);
      expect(engine.state.progressMeters, closeTo(0.0, 2.0));

      // Giả lập 2 tick thực tế mỗi tick 1s -> 2s thực tế * 10x = 20s mô phỏng -> đi ~200m
      engine.simulateStepTick(fixedRealDt: const Duration(seconds: 1));
      engine.simulateStepTick(fixedRealDt: const Duration(seconds: 1));
      expect(engine.state.progressMeters, closeTo(200.0, 15.0));

      // Kéo slider lên 75% và chạy tiếp tới đích
      engine.seekSimulationProgress(0.75, enableTimer: false);
      expect(engine.state.progressMeters, closeTo(750.0, 15.0));

      for (int i = 0; i < 4; i++) {
        engine.simulateStepTick(fixedRealDt: const Duration(seconds: 1));
      }
      expect(engine.state.isArrived, true);

      // Tắt mô phỏng -> đồng hồ ảo & SpeedFilter reset sạch để GPS thật nhận ngay
      engine.stopSimulation();
      expect(engine.isSimulationActive, false);
      expect(engine.isAutoDriving, false);

      final realNow = DateTime.now();
      engine.processLiveGpsPosition(_makePos(10.8482, 106.7719, 22.0, realNow));
      expect(engine.state.speedKmh, closeTo(22.0, 0.5));
    });

    test('triggers SPEED_CAMERA, RED_LIGHT, FORBIDDEN_ROAD and OFF_ROUTE violation events cleanly with cooldown', () async {
      await CameraService().loadCameras();
      final violations = <DriverViolationEvent>[];
      final engine = NavigationEngine(initialRoute: _buildTestRoute());
      engine.onViolationDetected = violations.add;
      addTearDown(engine.dispose);

      // Test đường tuyến đi ngang qua CAM_HCMC_TD_01 (~500m trên đường tới 10.85012, 106.77193)
      final cam = await engine.triggerSpeedCameraViolationDemo(
        overspeedDeltaKmh: 25.0,
        enableTimer: false,
      );
      expect(cam, isNotNull);

      // Chạy qua camera ở 10x
      for (int i = 0; i < 5; i++) {
        engine.simulateStepTick(fixedRealDt: const Duration(milliseconds: 250));
      }
      expect(violations.any((v) => v.violationType == 'SPEED_CAMERA'), isTrue);

      final int countBeforeRedLight = violations.length;
      final redCam = await engine.triggerRedLightViolationDemo(enableTimer: false);
      expect(redCam, isNotNull);
      // Không dừng đèn đỏ -> chạy vượt qua chốt
      for (int i = 0; i < 6; i++) {
        engine.simulateStepTick(fixedRealDt: const Duration(milliseconds: 250));
      }
      expect(
        violations.skip(countBeforeRedLight).any((v) => v.violationType == 'RED_LIGHT'),
        isTrue,
      );

      // Đường cấm xe máy duy trì > 4s mô phỏng -> ghi nhận FORBIDDEN_ROAD
      engine.toggleSimulatedForbiddenRoad(true, enableTimer: false);
      for (int i = 0; i < 4; i++) {
        engine.simulateStepTick(fixedRealDt: const Duration(milliseconds: 300));
      }
      expect(violations.any((v) => v.violationType == 'FORBIDDEN_ROAD'), isTrue);

      // Lệch tuyến -> ghi nhận OFF_ROUTE
      engine.toggleSimulatedForbiddenRoad(false, enableTimer: false);
      engine.toggleSimulatedOffRoute(true, enableTimer: false);
      for (int i = 0; i < 3; i++) {
        engine.simulateStepTick(fixedRealDt: const Duration(milliseconds: 250));
      }
      expect(violations.any((v) => v.violationType == 'OFF_ROUTE'), isTrue);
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
