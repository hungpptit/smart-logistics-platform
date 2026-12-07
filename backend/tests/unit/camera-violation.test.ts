import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeBearingDegrees,
  decodeGoongPolyline,
  haversineDistanceMeters,
  projectPointOntoRoadPolyline,
  snapCoordinateToRoadViaGoong,
} from '../../src/utils/goong-road-snap.util';
import { violationService } from '../../src/services/violation.service';
import { prisma } from '../../src/config/prisma';
import { BadRequestException, ForbiddenException, NotFoundException } from '../../src/middlewares/error.middleware';

test('projectPointOntoRoadPolyline snaps off-road point accurately onto road segment and computes bearing', () => {
  // Tuyến đường thẳng hướng Bắc (dọc kinh tuyến 106.771900)
  const poly = [
    { lat: 10.8490, lng: 106.7719 },
    { lat: 10.8510, lng: 106.7719 },
  ];
  // Điểm click lệch sang Đông ~33m (vào vỉa hè/nhà dân)
  const raw = { lat: 10.8500, lng: 106.7722 };
  const proj = projectPointOntoRoadPolyline(raw, poly);
  assert.ok(proj);
  assert.ok(Math.abs(proj.closest.lat - 10.8500) < 0.0001);
  assert.ok(Math.abs(proj.closest.lng - 106.7719) < 0.0001);
  assert.ok(proj.distanceMeters > 25 && proj.distanceMeters < 40);
  assert.ok(proj.bearing !== null && (proj.bearing < 2 || proj.bearing > 358));
});

test('decodeGoongPolyline decodes standard encoded polyline and haversine/bearing behave accurately', () => {
  // Encoded polyline cho (~38.5, -120.2) -> (~40.7, -120.95)
  const pts = decodeGoongPolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@');
  assert.equal(pts.length, 3);
  assert.ok(Math.abs(pts[0].lat - 38.5) < 0.001);
  assert.ok(Math.abs(pts[0].lng + 120.2) < 0.001);

  const dist = haversineDistanceMeters({ lat: 10.85, lng: 106.77 }, { lat: 10.85, lng: 106.77 });
  assert.equal(dist, 0);

  const eastBearing = computeBearingDegrees({ lat: 10.85, lng: 106.77 }, { lat: 10.85, lng: 106.78 });
  assert.ok(Math.abs(eastBearing - 90) < 0.5);
});

test('snapCoordinateToRoadViaGoong falls back gracefully when GOONG_API_KEY is absent', async () => {
  const prevKey = process.env.GOONG_API_KEY;
  delete process.env.GOONG_API_KEY;
  try {
    const res = await snapCoordinateToRoadViaGoong(10.850721, 106.771912, { apiKey: '' });
    assert.equal(res.roadSnapped, false);
    assert.equal(res.snappedLat, 10.850721);
    assert.equal(res.snappedLng, 106.771912);
    assert.ok(res.warningMessage?.includes('GOONG_API_KEY'));
  } finally {
    if (prevKey !== undefined) process.env.GOONG_API_KEY = prevKey;
  }
});

test('ViolationService validates violationType/routeId, checks driver ownership, and deduplicates 15s spam', async () => {
  await assert.rejects(
    () =>
      violationService.recordViolation(
        {
          routeId: 'not-a-uuid',
          violationType: 'SPEED_CAMERA',
          latitude: 10.85,
          longitude: 106.77,
        },
        'user-1',
        ['DRIVER']
      ),
    BadRequestException
  );

  await assert.rejects(
    () =>
      violationService.recordViolation(
        {
          routeId: '11111111-1111-4111-8111-111111111111',
          violationType: 'UNKNOWN_TYPE',
          latitude: 10.85,
          longitude: 106.77,
        },
        'user-1',
        ['DRIVER']
      ),
    BadRequestException
  );

  const origFindRoute = prisma.route.findUnique;
  const origFindViolation = prisma.driverViolation.findFirst;
  const origCreateViolation = prisma.driverViolation.create;
  const origFindCamera = prisma.trafficCamera.findUnique;

  try {
    (prisma.route as any).findUnique = async () => null;
    await assert.rejects(
      () =>
        violationService.recordViolation(
          {
            routeId: '11111111-1111-4111-8111-111111111111',
            violationType: 'RED_LIGHT',
            latitude: 10.85,
            longitude: 106.77,
          },
          'driver-user-a',
          ['DRIVER']
        ),
      NotFoundException
    );

    (prisma.route as any).findUnique = async () => ({
      id: '11111111-1111-4111-8111-111111111111',
      routeCode: 'RT-TEST',
      driverVehicleAssignment: {
        driver: {
          id: 'drv-staff-1',
          userId: 'driver-user-a',
          fullName: 'Tài xế A',
          employeeCode: 'DRV01',
        },
      },
    });

    // Sai tài xế -> ForbiddenException
    await assert.rejects(
      () =>
        violationService.recordViolation(
          {
            routeId: '11111111-1111-4111-8111-111111111111',
            violationType: 'SPEED_CAMERA',
            latitude: 10.85,
            longitude: 106.77,
          },
          'other-driver-user',
          ['DRIVER']
        ),
      ForbiddenException
    );

    // Trùng lặp trong 15s -> trả deduplicated=true, không tạo bản ghi mới
    let createCalled = false;
    (prisma.trafficCamera as any).findUnique = async () => ({
      id: 'cam-1',
      code: 'CAM_TEST_01',
      name: 'Camera Ngã tư Thủ Đức',
      cameraType: 'COMBINED',
      speedLimitKmh: 60,
    });
    (prisma.driverViolation as any).findFirst = async () => ({
      id: 'viol-existing',
      routeId: '11111111-1111-4111-8111-111111111111',
      violationType: 'SPEED_CAMERA',
    });
    (prisma.driverViolation as any).create = async () => {
      createCalled = true;
      return {};
    };

    const dupRes = await violationService.recordViolation(
      {
        routeId: '11111111-1111-4111-8111-111111111111',
        cameraCode: 'CAM_TEST_01',
        violationType: 'SPEED_CAMERA',
        recordedSpeedKmh: 82,
        latitude: 10.8507,
        longitude: 106.7719,
        isSimulated: true,
      },
      'driver-user-a',
      ['DRIVER']
    );
    assert.equal(dupRes.deduplicated, true);
    assert.equal(createCalled, false);

    // Khi chưa trùng -> tạo bản ghi mới với camera metadata
    (prisma.driverViolation as any).findFirst = async () => null;
    (prisma.driverViolation as any).create = async (args: any) => {
      createCalled = true;
      return {
        id: 'viol-new',
        ...args.data,
        camera: { id: 'cam-1', code: 'CAM_TEST_01', name: 'Camera Ngã tư Thủ Đức', cameraType: 'COMBINED', speedLimitKmh: 60 },
        driver: { id: 'drv-staff-1', employeeCode: 'DRV01', fullName: 'Tài xế A' },
      };
    };

    const createdRes = await violationService.recordViolation(
      {
        routeId: '11111111-1111-4111-8111-111111111111',
        cameraCode: 'CAM_TEST_01',
        violationType: 'SPEED_CAMERA',
        severity: 'CRITICAL',
        recordedSpeedKmh: 82,
        latitude: 10.8507,
        longitude: 106.7719,
        isSimulated: true,
      },
      'driver-user-a',
      ['DRIVER']
    );
    assert.equal(createdRes.deduplicated, false);
    assert.equal(createCalled, true);
    assert.equal(createdRes.violation.speedLimitKmh, 60);
    assert.equal(createdRes.violation.isSimulated, true);
  } finally {
    (prisma.route as any).findUnique = origFindRoute;
    (prisma.driverViolation as any).findFirst = origFindViolation;
    (prisma.driverViolation as any).create = origCreateViolation;
    (prisma.trafficCamera as any).findUnique = origFindCamera;
  }
});
