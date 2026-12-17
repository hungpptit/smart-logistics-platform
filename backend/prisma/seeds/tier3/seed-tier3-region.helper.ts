import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import {
  DriverEmploymentStatus,
  DriverType,
  FacilityStatus,
  FacilityZoneType,
  UserStatus,
  VehicleOperatingStatus,
} from '@prisma/client';
import { prisma } from '../../../src/config/prisma';

const ZONE_TEMPLATES: Array<{
  zoneCode: string;
  zoneName: string;
  zoneType: FacilityZoneType;
  capacity: number;
}> = [
  {
    zoneCode: 'ZONE-W-REC',
    zoneName: 'Khu Tiếp Nhận & Hạ Tải',
    zoneType: FacilityZoneType.RECEIVING,
    capacity: 200,
  },
  {
    zoneCode: 'ZONE-W-LOCAL',
    zoneName: 'Khu Chia Tuyến Giao Nội Vùng',
    zoneType: FacilityZoneType.SHIPPING,
    capacity: 200,
  },
  {
    zoneCode: 'ZONE-W-PROVINCE-DISPATCH',
    zoneName: 'Khu Xuất Hàng Đi Kho Tổng Tỉnh',
    zoneType: FacilityZoneType.SORTING,
    capacity: 200,
  },
  {
    zoneCode: 'ZONE-W-RETURN',
    zoneName: 'Khu Hàng Hoàn & Xử Lý Sự Cố',
    zoneType: FacilityZoneType.RETURN,
    capacity: 100,
  },
];

function deterministicOffset(seed: string, range: number): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  const norm = ((hash >>> 0) % 1000) / 1000 - 0.5;
  return Number((norm * range).toFixed(6));
}

function buildUniqueDigits(wardCode: string, slot: number): number {
  const numeric = Number.parseInt(wardCode.replace(/\D/g, ''), 10);
  const base = Number.isFinite(numeric) ? numeric : 90000;
  return base * 10 + slot;
}

export async function seedTier3ByRegion(regionId: number): Promise<void> {
  const region = await prisma.administrativeRegion.findUnique({
    where: { id: regionId },
    select: { id: true, name: true },
  });
  if (!region) {
    throw new Error(`Không tìm thấy miền id=${regionId}`);
  }

  const [wardStationType, staffRole, shipperRole, motorbikeType] = await Promise.all([
    prisma.facilityType.findUniqueOrThrow({ where: { typeCode: 'WARD_STATION' } }),
    prisma.role.findUniqueOrThrow({ where: { roleCode: 'STAFF' } }),
    prisma.role.findUniqueOrThrow({ where: { roleCode: 'SHIPPER' } }),
    prisma.vehicleType.findUniqueOrThrow({ where: { typeCode: 'MOTORBIKE' } }),
  ]);

  const provHubs = await prisma.facility.findMany({
    where: {
      facilityType: { typeCode: 'PROVINCIAL_HUB' },
      province: { administrativeRegionId: regionId },
    },
    include: {
      address: { select: { latitude: true, longitude: true } },
    },
  });
  const provHubByProvince = new Map(
    provHubs.filter((h) => h.provinceCode).map((h) => [h.provinceCode!, h])
  );

  const wards = await prisma.ward.findMany({
    where: { province: { administrativeRegionId: regionId } },
    include: { province: true },
    orderBy: [{ provinceCode: 'asc' }, { code: 'asc' }],
  });

  if (wards.length === 0) {
    console.log(`[Region ${regionId}] Không có phường/xã nào.`);
    return;
  }

  const passwordHash = await bcrypt.hash('SlpTest@2026', 10);
  const openedAt = new Date('2025-01-01');
  const hireDate = new Date('2025-01-01');
  const CHUNK_SIZE = 100;

  let createdFacilities = 0;
  let createdStaffAndDrivers = 0;

  for (let start = 0; start < wards.length; start += CHUNK_SIZE) {
    const chunk = wards.slice(start, start + CHUNK_SIZE);
    const facilityCodes = chunk.map((w) => `FAC-W-${w.code}`);

    const existingFacs = await prisma.facility.findMany({
      where: { facilityCode: { in: facilityCodes } },
      select: { facilityCode: true },
    });
    const existingCodeSet = new Set(existingFacs.map((f) => f.facilityCode));

    const pendingWards = chunk.filter((w) => !existingCodeSet.has(`FAC-W-${w.code}`));
    if (pendingWards.length === 0) {
      continue;
    }

    const wardCoordsPath = path.resolve(__dirname, 'ward_coordinates.json');
  const wardCoordsMap: Record<string, { lat: number; lng: number }> = fs.existsSync(wardCoordsPath)
    ? JSON.parse(fs.readFileSync(wardCoordsPath, 'utf-8'))
    : {};

  const addressRows: Array<{
      id: string;
      addressLine1: string;
      wardCode: string;
      country: string;
      latitude: number;
      longitude: number;
    }> = [];
    const facilityRows: Array<{
      id: string;
      facilityCode: string;
      facilityName: string;
      facilityTypeId: string;
      parentFacilityId: string;
      provinceCode: string;
      addressId: string;
      operatingStatus: FacilityStatus;
      openedAt: Date;
    }> = [];
    const zoneRows: Array<{
      facilityId: string;
      zoneCode: string;
      zoneName: string;
      zoneType: FacilityZoneType;
      capacity: number;
    }> = [];
    const userRows: Array<{
      id: string;
      username: string;
      passwordHash: string;
      status: UserStatus;
      roleId: string;
    }> = [];
    const staffRows: Array<{
      id: string;
      userId: string;
      employeeCode: string;
      fullName: string;
      phone: string;
      email: string;
      citizenId: string;
      position: string;
      assignedFacilityId: string;
      driverLicenseNumber: string | null;
      driverLicenseClass: string | null;
      employmentStatus: DriverEmploymentStatus;
      hireDate: Date;
    }> = [];
    const driverTypeRows: Array<{
      staffId: string;
      driverType: DriverType;
    }> = [];
    const vehicleRows: Array<{
      id: string;
      vehicleCode: string;
      plateNumber: string;
      vehicleTypeId: string;
      assignedFacilityId: string;
      maxWeight: number;
      maxVolume: number;
      isRefrigerated: boolean;
      operatingStatus: VehicleOperatingStatus;
    }> = [];
    const assignmentRows: Array<{
      driverId: string;
      vehicleId: string;
      assignedFrom: Date;
      isActive: boolean;
    }> = [];
    const locationRows: Array<{
      driverId: string;
      latitude: number;
      longitude: number;
      recordedAt: Date;
    }> = [];

    for (const ward of pendingWards) {
      const provCode = ward.provinceCode || '';
      const parentHub = provHubByProvince.get(provCode);
      if (!parentHub) {
        throw new Error(
          `Thiếu Kho Tổng Tỉnh (FAC-HUB-PROV-${provCode}) cho phường ${ward.code} (${ward.name})`
        );
      }

      const cachedCoord = wardCoordsMap[ward.code];
      const baseLat = parentHub.address?.latitude ?? 10.78;
      const baseLng = parentHub.address?.longitude ?? 106.7;
      const lat = cachedCoord
        ? cachedCoord.lat
        : Number((baseLat + deterministicOffset(ward.code + 'lat', 0.08)).toFixed(6));
      const lng = cachedCoord
        ? cachedCoord.lng
        : Number((baseLng + deterministicOffset(ward.code + 'lng', 0.08)).toFixed(6));

      const addressId = crypto.randomUUID();
      const facilityId = crypto.randomUUID();
      const wardDisplay = ward.fullName || ward.name;
      const provDisplay = ward.province?.name || provCode;

      addressRows.push({
        id: addressId,
        addressLine1: `Bưu cục ${wardDisplay}, ${provDisplay}`,
        wardCode: ward.code,
        country: 'Vietnam',
        latitude: lat,
        longitude: lng,
      });

      facilityRows.push({
        id: facilityId,
        facilityCode: `FAC-W-${ward.code}`,
        facilityName: `Bưu cục ${wardDisplay} (${provDisplay})`,
        facilityTypeId: wardStationType.id,
        parentFacilityId: parentHub.id,
        provinceCode: provCode,
        addressId,
        operatingStatus: FacilityStatus.ACTIVE,
        openedAt,
      });

      for (const zt of ZONE_TEMPLATES) {
        zoneRows.push({
          facilityId,
          zoneCode: zt.zoneCode,
          zoneName: zt.zoneName,
          zoneType: zt.zoneType,
          capacity: zt.capacity,
        });
      }

      // 1) 1 Staff kho
      const stfUserId = crypto.randomUUID();
      const stfId = crypto.randomUUID();
      const stfDigits = buildUniqueDigits(ward.code, 1);
      userRows.push({
        id: stfUserId,
        username: `stf_w_${ward.code}`,
        passwordHash,
        status: UserStatus.ACTIVE,
        roleId: staffRole.id,
      });
      staffRows.push({
        id: stfId,
        userId: stfUserId,
        employeeCode: `STF-W-${ward.code}`,
        fullName: `NV Kho ${ward.name}`,
        phone: `09${String(stfDigits).padStart(8, '0').slice(-8)}`,
        email: `stf_w_${ward.code}@velocity.vn`,
        citizenId: `0${regionId}${String(stfDigits).padStart(9, '0').slice(-9)}`,
        position: 'Nhân viên kho bưu cục',
        assignedFacilityId: facilityId,
        driverLicenseNumber: null,
        driverLicenseClass: null,
        employmentStatus: DriverEmploymentStatus.ACTIVE,
        hireDate,
      });

      // 2) 2 Tài xế giao hàng thường (HUB_DELIVERY) + 1 Tài xế Hỏa tốc (ON_DEMAND)
      const driverConfigs = [
        {
          slot: 2,
          username: `shp_w_${ward.code}_1`,
          employeeCode: `DRV-W-${ward.code}-1`,
          fullName: `Tài xế ${ward.name} 1`,
          position: 'Shipper giao hàng thường',
          licenseNo: `GPLX-W-${ward.code}-1`,
          driverType: DriverType.HUB_DELIVERY,
          vehCode: `VEH-W-${ward.code}-1`,
          plate: `${provCode}-W${ward.code}1`,
        },
        {
          slot: 3,
          username: `shp_w_${ward.code}_2`,
          employeeCode: `DRV-W-${ward.code}-2`,
          fullName: `Tài xế ${ward.name} 2`,
          position: 'Shipper giao hàng thường',
          licenseNo: `GPLX-W-${ward.code}-2`,
          driverType: DriverType.HUB_DELIVERY,
          vehCode: `VEH-W-${ward.code}-2`,
          plate: `${provCode}-W${ward.code}2`,
        },
        {
          slot: 4,
          username: `exp_w_${ward.code}_1`,
          employeeCode: `EXP-W-${ward.code}-1`,
          fullName: `Tài xế Hỏa tốc ${ward.name}`,
          position: 'Shipper Hỏa tốc 2h',
          licenseNo: `GPLX-E-${ward.code}-1`,
          driverType: DriverType.ON_DEMAND,
          vehCode: `VEH-E-${ward.code}-1`,
          plate: `${provCode}-E${ward.code}1`,
        },
      ];

      for (const drv of driverConfigs) {
        const drvUserId = crypto.randomUUID();
        const drvStaffId = crypto.randomUUID();
        const vehId = crypto.randomUUID();
        const drvDigits = buildUniqueDigits(ward.code, drv.slot);

        userRows.push({
          id: drvUserId,
          username: drv.username,
          passwordHash,
          status: UserStatus.ACTIVE,
          roleId: shipperRole.id,
        });
        staffRows.push({
          id: drvStaffId,
          userId: drvUserId,
          employeeCode: drv.employeeCode,
          fullName: drv.fullName,
          phone: `09${String(drvDigits).padStart(8, '0').slice(-8)}`,
          email: `${drv.username}@velocity.vn`,
          citizenId: `0${regionId}${String(drvDigits).padStart(9, '0').slice(-9)}`,
          position: drv.position,
          assignedFacilityId: facilityId,
          driverLicenseNumber: drv.licenseNo,
          driverLicenseClass: 'A1',
          employmentStatus: DriverEmploymentStatus.ACTIVE,
          hireDate,
        });
        driverTypeRows.push({
          staffId: drvStaffId,
          driverType: drv.driverType,
        });
        vehicleRows.push({
          id: vehId,
          vehicleCode: drv.vehCode,
          plateNumber: drv.plate,
          vehicleTypeId: motorbikeType.id,
          assignedFacilityId: facilityId,
          maxWeight: 50,
          maxVolume: 0.2,
          isRefrigerated: false,
          operatingStatus: VehicleOperatingStatus.ACTIVE,
        });
        assignmentRows.push({
          driverId: drvStaffId,
          vehicleId: vehId,
          assignedFrom: hireDate,
          isActive: true,
        });
        locationRows.push({
          driverId: drvStaffId,
          latitude: lat,
          longitude: lng,
          recordedAt: new Date(),
        });
      }
    }

    await prisma.$transaction(async (tx) => {
      await tx.address.createMany({ data: addressRows, skipDuplicates: true });
      await tx.facility.createMany({ data: facilityRows, skipDuplicates: true });
      await tx.facilityZone.createMany({ data: zoneRows, skipDuplicates: true });
      await tx.user.createMany({ data: userRows, skipDuplicates: true });
      await tx.staff.createMany({ data: staffRows, skipDuplicates: true });
      await tx.staffDriverType.createMany({ data: driverTypeRows, skipDuplicates: true });
      await tx.vehicle.createMany({ data: vehicleRows, skipDuplicates: true });
      await tx.driverVehicleAssignment.createMany({ data: assignmentRows, skipDuplicates: true });
      await tx.driverLocation.createMany({ data: locationRows, skipDuplicates: true });
    });

    createdFacilities += facilityRows.length;
    createdStaffAndDrivers += staffRows.length;
  }

  console.log(
    `[Miền ${regionId} - ${region.name}] Tổng phường/xã: ${wards.length} | Tạo mới: ${createdFacilities} kho Cấp 3, ${createdStaffAndDrivers} tài khoản (1 Staff + 2 Tài xế thường + 1 Tài xế Hỏa tốc / kho)`
  );
}
