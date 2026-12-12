import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import {
  DriverEmploymentStatus,
  DriverType,
  UserStatus,
  VehicleOperatingStatus,
} from '@prisma/client';
import { prisma } from '../../src/config/prisma';

async function main() {
  const [staffRole, shipperRole, truckType, containerType] = await Promise.all([
    prisma.role.findUniqueOrThrow({ where: { roleCode: 'STAFF' } }),
    prisma.role.findUniqueOrThrow({ where: { roleCode: 'SHIPPER' } }),
    prisma.vehicleType.findUniqueOrThrow({ where: { typeCode: 'TRUCK_1T5' } }),
    prisma.vehicleType.findUniqueOrThrow({ where: { typeCode: 'CONTAINER' } }),
  ]);

  const hubs = await prisma.facility.findMany({
    where: {
      facilityType: { typeCode: { in: ['SORTING_CENTER', 'PROVINCIAL_HUB'] } },
    },
    include: {
      facilityType: true,
      address: { select: { latitude: true, longitude: true } },
      staffMembers: {
        select: {
          user: { select: { role: { select: { roleCode: true } } } },
          driverTypes: { select: { driverType: true } },
        },
      },
    },
    orderBy: [{ facilityType: { typeCode: 'asc' } }, { facilityCode: 'asc' }],
  });

  const passwordHash = await bcrypt.hash('SlpTest@2026', 10);
  const hireDate = new Date('2025-01-01');

  let addedStaff = 0;
  let addedDrivers = 0;
  let seq = 1;

  for (const hub of hubs) {
    const isTier1 = hub.facilityType.typeCode === 'SORTING_CENTER';
    const hasStaff = hub.staffMembers.some((s) => s.user.role.roleCode === 'STAFF');
    const hasLinehaul = hub.staffMembers.some((s) =>
      s.driverTypes.some((d) => d.driverType === DriverType.LINEHAUL_TRANSFER)
    );

    if (hasStaff && hasLinehaul) continue;

    const codeSuffix = hub.facilityCode
      .replace(/^FAC-SC-/, 'sc_')
      .replace(/^FAC-HUB-PROV-/, 'prov_')
      .replace(/[^a-zA-Z0-9_]/g, '_')
      .toLowerCase();

    const lat = hub.address?.latitude ?? 10.78;
    const lng = hub.address?.longitude ?? 106.7;

    await prisma.$transaction(async (tx) => {
      if (!hasStaff) {
        const userId = crypto.randomUUID();
        const staffId = crypto.randomUUID();
        const username = `stf_${codeSuffix}`;
        const employeeCode = `STF-${isTier1 ? 'SC' : 'P'}-${codeSuffix.toUpperCase()}`;
        const [existingUser, existingEmp] = await Promise.all([
          tx.user.findUnique({ where: { username } }),
          tx.staff.findUnique({ where: { employeeCode } }),
        ]);
        if (!existingUser && !existingEmp) {
          const digits = String(70000000 + seq++).padStart(8, '0');
          await tx.user.create({
            data: {
              id: userId,
              username,
              passwordHash,
              status: UserStatus.ACTIVE,
              roleId: staffRole.id,
            },
          });
          await tx.staff.create({
            data: {
              id: staffId,
              userId,
              employeeCode,
              fullName: `Thủ kho ${hub.facilityName}`,
              phone: `08${digits}`,
              email: `${username}@velocity.vn`,
              citizenId: `07${digits}01`,
              position: isTier1 ? 'Thủ kho Tổng Kho Miền' : 'Thủ kho Kho Tổng Tỉnh',
              assignedFacilityId: hub.id,
              employmentStatus: DriverEmploymentStatus.ACTIVE,
              hireDate,
            },
          });
          addedStaff++;
        }
      }

      if (!hasLinehaul) {
        const userId = crypto.randomUUID();
        const driverId = crypto.randomUUID();
        const vehicleId = crypto.randomUUID();
        const username = `drv_lh_${codeSuffix}`;
        const tag = `${isTier1 ? 'SC' : 'P'}-${codeSuffix.toUpperCase()}`;
        const driverEmpCode = `DRV-LH-${tag}`;
        const vehicleCode = `VEH-LH-${tag}`;
        const [existingUser, existingDriverEmp, existingVehicle] = await Promise.all([
          tx.user.findUnique({ where: { username } }),
          tx.staff.findUnique({ where: { employeeCode: driverEmpCode } }),
          tx.vehicle.findUnique({ where: { vehicleCode } }),
        ]);
        if (!existingUser && !existingDriverEmp && !existingVehicle) {
          const digits = String(80000000 + seq++).padStart(8, '0');
          await tx.user.create({
            data: {
              id: userId,
              username,
              passwordHash,
              status: UserStatus.ACTIVE,
              roleId: shipperRole.id,
            },
          });
          await tx.staff.create({
            data: {
              id: driverId,
              userId,
              employeeCode: driverEmpCode,
              fullName: `Tài xế Trung Chuyển ${hub.facilityName}`,
              phone: `08${digits}`,
              email: `${username}@velocity.vn`,
              citizenId: `08${digits}02`,
              position: isTier1 ? 'Tài xế Container Liên Miền' : 'Tài xế Xe Tải Trung Chuyển',
              assignedFacilityId: hub.id,
              driverLicenseNumber: `GPLX-LH-${tag}`,
              driverLicenseClass: isTier1 ? 'FC' : 'C',
              employmentStatus: DriverEmploymentStatus.ACTIVE,
              hireDate,
            },
          });
          await tx.staffDriverType.create({
            data: {
              staffId: driverId,
              driverType: DriverType.LINEHAUL_TRANSFER,
            },
          });
          await tx.vehicle.create({
            data: {
              id: vehicleId,
              vehicleCode,
              plateNumber: `${hub.provinceCode || '50'}H-LH${String(seq).padStart(3, '0')}`,
              vehicleTypeId: isTier1 ? containerType.id : truckType.id,
              assignedFacilityId: hub.id,
              maxWeight: isTier1 ? 15000 : 3000,
              maxVolume: isTier1 ? 45 : 12,
              isRefrigerated: false,
              operatingStatus: VehicleOperatingStatus.ACTIVE,
            },
          });
          await tx.driverVehicleAssignment.create({
            data: {
              driverId,
              vehicleId,
              assignedFrom: hireDate,
              isActive: true,
            },
          });
          await tx.driverLocation.create({
            data: {
              driverId,
              latitude: lat,
              longitude: lng,
              recordedAt: new Date(),
            },
          });
          addedDrivers++;
        }
      }
    });
  }

  console.log(
    `HOÀN TẤT BỔ SUNG CẤP 1 & CẤP 2: Đã thêm ${addedStaff} Nhân viên kho (STAFF) và ${addedDrivers} Tài xế trung chuyển (LINEHAUL_TRANSFER + Xe + Phân công + GPS).`
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
