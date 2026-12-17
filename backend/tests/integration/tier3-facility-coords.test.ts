import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { prisma } from '../../src/config/prisma';

const EXPECTED_REGION_COUNTS: Record<number, number> = {
  1: 895,
  2: 473,
  3: 483,
  4: 616,
  5: 359,
  6: 495,
};

describe('Tier 3 Facility Coordinates Audit (All 6 Regions)', () => {
  after(async () => {
    await prisma.$disconnect();
  });

  for (const [regionIdStr, expectedCount] of Object.entries(EXPECTED_REGION_COUNTS)) {
    const regionId = Number(regionIdStr);

    it(`Region ${regionId}: has ${expectedCount} Tier 3 stations with valid coordinates inside region bounds`, async () => {
      const stations = await prisma.facility.findMany({
        where: {
          facilityType: { typeCode: 'WARD_STATION' },
          province: { administrativeRegionId: regionId },
        },
        include: {
          address: true,
        },
      });

      assert.equal(
        stations.length,
        expectedCount,
        `Region ${regionId} expected ${expectedCount} stations, found ${stations.length}`
      );

      for (const st of stations) {
        const lat = st.address?.latitude;
        const lng = st.address?.longitude;
        assert.ok(
          lat !== null && lat !== undefined && lng !== null && lng !== undefined,
          `Missing lat/lng on ${st.facilityCode} (${st.facilityName})`
        );
        assert.ok(
          lat >= 8.0 && lat <= 23.6 && lng >= 102.0 && lng <= 110.0,
          `Out-of-Vietnam coordinates on ${st.facilityCode}: (${lat}, ${lng})`
        );

        // Northern regions (1, 2) must stay above 19.5N; Southern regions (5, 6) must stay below 12.5N
        if (regionId === 1 || regionId === 2) {
          assert.ok(
            lat > 19.5,
            `Northern facility ${st.facilityCode} (${st.facilityName}) has southern lat=${lat}`
          );
        }
        if (regionId === 5 || regionId === 6) {
          assert.ok(
            lat < 12.5,
            `Southern facility ${st.facilityCode} (${st.facilityName}) has northern lat=${lat}`
          );
        }
      }
    });
  }

  it('TP.HCM key post-merger stations (Tang Nhon Phu, Sai Gon, Vung Tau) sit in their real geographic areas', async () => {
    const facs = await prisma.facility.findMany({
      where: {
        facilityCode: { in: ['FAC-W-26842', 'FAC-W-26740', 'FAC-W-26506'] },
      },
      include: { address: true },
    });
    const byCode = new Map(facs.map((f) => [f.facilityCode, f]));

    const tnp = byCode.get('FAC-W-26842')!;
    const sg = byCode.get('FAC-W-26740')!;
    const vt = byCode.get('FAC-W-26506')!;

    // Tang Nhon Phu (Thu Duc) must be east of Tan Binh (lng > 106.75, lat ~ 10.82-10.88)
    assert.ok(
      Number(tnp.address?.longitude) > 106.75 && Number(tnp.address?.latitude) > 10.81,
      `FAC-W-26842 (Tang Nhon Phu) misplaced at (${tnp.address?.latitude}, ${tnp.address?.longitude})`
    );
    // Phuong Sai Gon (District 1) must be in central Q1 (lng 106.68-106.73, lat 10.76-10.80)
    assert.ok(
      Number(sg.address?.longitude) > 106.68 && Number(sg.address?.longitude) < 106.73,
      `FAC-W-26740 (Sai Gon) misplaced at (${sg.address?.latitude}, ${sg.address?.longitude})`
    );
    // Phuong Vung Tau must be in Vung Tau (lat < 10.45, lng > 107.00)
    assert.ok(
      Number(vt.address?.latitude) < 10.45 && Number(vt.address?.longitude) > 107.0,
      `FAC-W-26506 (Vung Tau) misplaced at (${vt.address?.latitude}, ${vt.address?.longitude})`
    );
  });
});
