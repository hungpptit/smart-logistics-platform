/**
 * Manual-test vehicle setup & restore script for Driver Truck Load flow (POST /shipments/load-tote).
 *
 * Usage (from smart-logistics-platform/backend):
 *   1. Setup driver's vehicle for Tăng Nhơn Phú manual test (saves original snapshot first):
 *      npx tsx scripts/setup_truck_load_manual_test.ts
 *      (Optional: --driver=drv_linehaul_hcm  or  --driver=shipper)
 *
 *   2. Restore driver's vehicle & temporary driver-type changes back to saved backup:
 *      npx tsx scripts/setup_truck_load_manual_test.ts --restore
 *
 *   3. Restore all seeded vehicles (VEH-DRV-LH-01..06, VEH-DRV-TD-01..09, VEH-DRV-HN-01, VEH-DRV-TN-01)
 *      back to their canonical seed_thuduc_test_data.ts values:
 *      npx tsx scripts/setup_truck_load_manual_test.ts --restore-seed
 *
 * Safety:
 *   - Strictly restricted to local PostgreSQL (localhost / 127.0.0.1 / ::1).
 *   - Backup file is stored in gitignored `scripts/test_fixtures/truck_load_manual_test_backup.json`.
 */
import dotenv from 'dotenv';
dotenv.config();

import fs from 'node:fs';
import path from 'node:path';
import { DriverType, VehicleOperatingStatus } from '@prisma/client';
import { prisma } from '../src/config/prisma';

const TARGET_FACILITY_CODE = 'FAC-TD-TANGNHONPHU';
const TARGET_MAX_WEIGHT_KG = 35;
const TARGET_MAX_VOLUME_M3 = 1;
const TARGET_IS_REFRIGERATED = false;

const BACKUP_FILE = path.resolve(
  __dirname,
  'test_fixtures',
  'truck_load_manual_test_backup.json'
);

interface VehicleSeedSpec {
  vehicleCode: string;
  plateNumber: string;
  facilityCode: string;
  fallbackFacilityCode?: string;
  vehicleTypeCode: 'MOTORBIKE' | 'CONTAINER';
  maxWeight: number;
  maxVolume: number;
  maxLength: number;
  isRefrigerated: boolean;
}

const SEED_VEHICLE_SPECS: VehicleSeedSpec[] = [
  // Shippers Thủ Đức + Tây Ninh + Hà Đông
  { vehicleCode: 'VEH-DRV-TD-01', plateNumber: '59-X1 111.01', facilityCode: 'FAC-TD-DANGBI', vehicleTypeCode: 'MOTORBIKE', maxWeight: 150, maxVolume: 0.5, maxLength: 1.2, isRefrigerated: false },
  { vehicleCode: 'VEH-DRV-TD-02', plateNumber: '59-X1 111.02', facilityCode: 'FAC-TD-DANGBI', vehicleTypeCode: 'MOTORBIKE', maxWeight: 150, maxVolume: 0.5, maxLength: 1.2, isRefrigerated: false },
  { vehicleCode: 'VEH-DRV-TD-03', plateNumber: '59-X1 111.03', facilityCode: 'FAC-TD-DANGBI', vehicleTypeCode: 'MOTORBIKE', maxWeight: 150, maxVolume: 0.5, maxLength: 1.2, isRefrigerated: false },
  { vehicleCode: 'VEH-DRV-TD-04', plateNumber: '59-X1 111.04', facilityCode: 'FAC-TD-LINHTRUNG', vehicleTypeCode: 'MOTORBIKE', maxWeight: 150, maxVolume: 0.5, maxLength: 1.2, isRefrigerated: false },
  { vehicleCode: 'VEH-DRV-TD-05', plateNumber: '59-X1 111.05', facilityCode: 'FAC-TD-LINHTRUNG', vehicleTypeCode: 'MOTORBIKE', maxWeight: 150, maxVolume: 0.5, maxLength: 1.2, isRefrigerated: false },
  { vehicleCode: 'VEH-DRV-TD-06', plateNumber: '59-X1 111.06', facilityCode: 'FAC-TD-PHUOCLONG', vehicleTypeCode: 'MOTORBIKE', maxWeight: 150, maxVolume: 0.5, maxLength: 1.2, isRefrigerated: false },
  { vehicleCode: 'VEH-DRV-TD-07', plateNumber: '59-X1 111.07', facilityCode: 'FAC-TD-PHUOCLONG', vehicleTypeCode: 'MOTORBIKE', maxWeight: 150, maxVolume: 0.5, maxLength: 1.2, isRefrigerated: false },
  { vehicleCode: 'VEH-DRV-TD-08', plateNumber: '59-X1 111.08', facilityCode: 'FAC-TD-TANGNHONPHU', vehicleTypeCode: 'MOTORBIKE', maxWeight: 150, maxVolume: 0.5, maxLength: 1.2, isRefrigerated: false },
  { vehicleCode: 'VEH-DRV-TD-09', plateNumber: '59-X1 111.09', facilityCode: 'FAC-TD-TANGNHONPHU', vehicleTypeCode: 'MOTORBIKE', maxWeight: 150, maxVolume: 0.5, maxLength: 1.2, isRefrigerated: false },
  { vehicleCode: 'VEH-DRV-TN-01', plateNumber: '70-F1 888.01', facilityCode: 'FAC-WM-TAYNINH', vehicleTypeCode: 'MOTORBIKE', maxWeight: 150, maxVolume: 0.5, maxLength: 1.2, isRefrigerated: false },
  { vehicleCode: 'VEH-DRV-HN-01', plateNumber: '29-H1 999.01', facilityCode: 'FAC-WM-HADONG', vehicleTypeCode: 'MOTORBIKE', maxWeight: 150, maxVolume: 0.5, maxLength: 1.2, isRefrigerated: false },
  // Linehaul trucks
  { vehicleCode: 'VEH-DRV-LH-01', plateNumber: '50H-888.01', facilityCode: 'FAC-HUB-HCM', vehicleTypeCode: 'CONTAINER', maxWeight: 15000, maxVolume: 45, maxLength: 8.5, isRefrigerated: false },
  { vehicleCode: 'VEH-DRV-LH-02', plateNumber: '60C-999.02', facilityCode: 'FAC-SC-SOUTH', vehicleTypeCode: 'CONTAINER', maxWeight: 15000, maxVolume: 45, maxLength: 8.5, isRefrigerated: false },
  { vehicleCode: 'VEH-DRV-LH-03', plateNumber: '72C-777.03', facilityCode: 'FAC-HUB-BRVT', fallbackFacilityCode: 'FAC-TD-DANGBI', vehicleTypeCode: 'CONTAINER', maxWeight: 15000, maxVolume: 45, maxLength: 8.5, isRefrigerated: false },
  { vehicleCode: 'VEH-DRV-LH-04', plateNumber: '50H-999.88', facilityCode: 'FAC-HUB-HCM', vehicleTypeCode: 'CONTAINER', maxWeight: 15000, maxVolume: 45, maxLength: 8.5, isRefrigerated: false },
  { vehicleCode: 'VEH-DRV-LH-05', plateNumber: '51D-777.99', facilityCode: 'FAC-SC-SOUTH', vehicleTypeCode: 'CONTAINER', maxWeight: 30000, maxVolume: 90, maxLength: 12, isRefrigerated: false },
  { vehicleCode: 'VEH-DRV-LH-06', plateNumber: '51D-888.66', facilityCode: 'FAC-SC-SOUTH', vehicleTypeCode: 'CONTAINER', maxWeight: 30000, maxVolume: 90, maxLength: 12, isRefrigerated: false },
];

interface BackupSnapshot {
  savedAt: string;
  driver: {
    userId: string;
    username: string;
    staffId: string;
    employeeCode: string;
    originalLicenseClass: string | null;
    addedLinehaulDriverType: boolean;
  };
  assignment: {
    activeAssignmentId: string;
    createdAssignment: boolean;
    deactivatedAssignmentIds: string[];
  };
  vehicle: {
    id: string;
    vehicleCode: string;
    plateNumber: string;
    assignedFacilityId: string | null;
    maxWeight: number;
    maxVolume: number;
    maxLength: number | null;
    isRefrigerated: boolean;
    operatingStatus: VehicleOperatingStatus;
  };
}

function assertLocalDatabase(): void {
  const rawUrl = process.env.DATABASE_URL;
  if (!rawUrl) {
    console.error('❌ DATABASE_URL chưa được cấu hình trong .env');
    process.exit(1);
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    console.error('❌ DATABASE_URL không hợp lệ.');
    process.exit(1);
  }
  const host = parsed.hostname;
  const port = parsed.port || '5432';
  const dbName = parsed.pathname.replace(/^\//, '');
  console.log(`🔒 DATABASE_URL target: host=${host}, port=${port}, database=${dbName}`);

  const allowedHosts = new Set(['localhost', '127.0.0.1', '::1']);
  if (!allowedHosts.has(host.toLowerCase())) {
    console.error(`❌ TỪ CHỐI CHẠY: host "${host}" KHÔNG phải DB local (chỉ cho phép localhost / 127.0.0.1 / ::1).`);
    process.exit(1);
  }
}

async function resolveTargetDriver(driverArg?: string) {
  if (driverArg) {
    const u = await prisma.user.findFirst({
      where: {
        OR: [
          { username: driverArg },
          { staff: { email: driverArg } },
          { staff: { employeeCode: driverArg } },
        ],
      },
      include: {
        staff: {
          include: {
            driverTypes: true,
            assignments: {
              where: { isActive: true },
              orderBy: { assignedFrom: 'desc' },
              include: { vehicle: { include: { assignedFacility: true, vehicleType: true } } },
            },
          },
        },
      },
    });
    if (!u || !u.staff) {
      throw new Error(`Không tìm thấy tài khoản tài xế "${driverArg}" trên DB local.`);
    }
    return u;
  }

  // Default lookup: username='driver' -> email='driver@velocity.vn' -> username='shipper'
  const u = await prisma.user.findFirst({
    where: {
      OR: [
        { username: 'driver' },
        { staff: { email: 'driver@velocity.vn' } },
        { username: 'shipper' },
      ],
    },
    include: {
      staff: {
        include: {
          driverTypes: true,
          assignments: {
            where: { isActive: true },
            orderBy: { assignedFrom: 'desc' },
            include: { vehicle: { include: { assignedFacility: true, vehicleType: true } } },
          },
        },
      },
    },
  });

  if (!u || !u.staff) {
    throw new Error('Không tìm thấy tài khoản driver / driver@velocity.vn / shipper trên DB local.');
  }
  return u;
}

async function runSetup(driverArg?: string) {
  const facTnp = await prisma.facility.findFirst({
    where: { facilityCode: TARGET_FACILITY_CODE },
  });
  if (!facTnp) {
    throw new Error(`Không tìm thấy kho ${TARGET_FACILITY_CODE} trên DB local.`);
  }

  const user = await resolveTargetDriver(driverArg);
  const staff = user.staff!;
  console.log(
    `👤 Tài khoản tài xế: username="${user.username}" | email="${staff.email || '-'}" | employeeCode="${staff.employeeCode}" | license="${staff.driverLicenseClass || '-'}"`
  );

  // Pick driver's first active assignment vehicle (exact same order as loadToteIntoShipment),
  // or fallback to first ACTIVE vehicle at Tăng Nhơn Phú if driver has none.
  const activeAssignments = staff.assignments;
  let primaryAssignment = activeAssignments[0] || null;
  let vehicle = primaryAssignment?.vehicle || null;

  if (!vehicle) {
    vehicle =
      (await prisma.vehicle.findFirst({
        where: { assignedFacilityId: facTnp.id, operatingStatus: VehicleOperatingStatus.ACTIVE },
        include: { assignedFacility: true, vehicleType: true },
      })) ||
      (await prisma.vehicle.findFirst({
        where: { operatingStatus: VehicleOperatingStatus.ACTIVE },
        include: { assignedFacility: true, vehicleType: true },
      }));
    if (!vehicle) {
      throw new Error('Không tìm thấy xe nào trong DB để gán cho tài xế.');
    }
  }

  // Ensure driver can pass loadToteIntoShipment LINEHAUL_TRANSFER + license check
  const existingTypes = staff.driverTypes.map((t) => t.driverType);
  const needsLinehaulType = !existingTypes.includes(DriverType.LINEHAUL_TRANSFER);
  const needsLicenseUpgrade =
    staff.driverLicenseClass === 'A1' || staff.driverLicenseClass === 'A2' || !staff.driverLicenseClass;

  const extraActiveAssignmentIds = activeAssignments
    .slice(1)
    .map((a) => a.id);

  // Save backup snapshot ONLY if one does not already exist (preserves true original state across repeated runs)
  const backupExists = fs.existsSync(BACKUP_FILE);
  let createdAssignmentId: string | null = null;

  if (!primaryAssignment) {
    const created = await prisma.driverVehicleAssignment.create({
      data: {
        driverId: staff.id,
        vehicleId: vehicle.id,
        assignedFrom: new Date(),
        isActive: true,
      },
    });
    createdAssignmentId = created.id;
  } else if (extraActiveAssignmentIds.length > 0) {
    await prisma.driverVehicleAssignment.updateMany({
      where: { id: { in: extraActiveAssignmentIds } },
      data: { isActive: false },
    });
  }

  if (!backupExists) {
    const snapshot: BackupSnapshot = {
      savedAt: new Date().toISOString(),
      driver: {
        userId: user.id,
        username: user.username,
        staffId: staff.id,
        employeeCode: staff.employeeCode,
        originalLicenseClass: staff.driverLicenseClass ?? null,
        addedLinehaulDriverType: needsLinehaulType,
      },
      assignment: {
        activeAssignmentId: createdAssignmentId || primaryAssignment!.id,
        createdAssignment: Boolean(createdAssignmentId),
        deactivatedAssignmentIds: extraActiveAssignmentIds,
      },
      vehicle: {
        id: vehicle.id,
        vehicleCode: vehicle.vehicleCode,
        plateNumber: vehicle.plateNumber,
        assignedFacilityId: vehicle.assignedFacilityId,
        maxWeight: Number(vehicle.maxWeight),
        maxVolume: Number(vehicle.maxVolume),
        maxLength: vehicle.maxLength != null ? Number(vehicle.maxLength) : null,
        isRefrigerated: vehicle.isRefrigerated,
        operatingStatus: vehicle.operatingStatus,
      },
    };
    fs.mkdirSync(path.dirname(BACKUP_FILE), { recursive: true });
    fs.writeFileSync(BACKUP_FILE, JSON.stringify(snapshot, null, 2), 'utf8');
    console.log(`💾 Đã lưu bản sao gốc vào: ${BACKUP_FILE}`);
  } else {
    console.log(`ℹ️  Giữ nguyên bản sao gốc đã lưu trước đó tại: ${BACKUP_FILE}`);
  }

  if (needsLinehaulType) {
    await prisma.staffDriverType.create({
      data: { staffId: staff.id, driverType: DriverType.LINEHAUL_TRANSFER },
    });
    console.log(`➕ Đã bật tạm quyền LINEHAUL_TRANSFER cho "${user.username}" để gọi được POST /shipments/load-tote`);
  }

  if (needsLicenseUpgrade) {
    await prisma.staff.update({
      where: { id: staff.id },
      data: { driverLicenseClass: 'C' },
    });
    console.log(`➕ Đã nâng tạm bằng lái "${staff.driverLicenseClass || 'null'}" -> "C"`);
  }

  const updatedVehicle = await prisma.vehicle.update({
    where: { id: vehicle.id },
    data: {
      assignedFacilityId: facTnp.id,
      maxWeight: TARGET_MAX_WEIGHT_KG,
      maxVolume: TARGET_MAX_VOLUME_M3,
      isRefrigerated: TARGET_IS_REFRIGERATED,
      operatingStatus: VehicleOperatingStatus.ACTIVE,
    },
    include: { assignedFacility: true, vehicleType: true },
  });

  console.log('\n✅ ĐÃ THIẾT LẬP XE TEST THỦ CÔNG CHO APP TÀI XẾ:');
  console.log(`   - Tài khoản đăng nhập : ${user.username}${staff.email ? ` (email: ${staff.email})` : ''}`);
  console.log(`   - Mã xe / Biển số     : ${updatedVehicle.vehicleCode} (${updatedVehicle.plateNumber})`);
  console.log(`   - Kho trực thuộc      : ${updatedVehicle.assignedFacility?.facilityCode} — ${updatedVehicle.assignedFacility?.facilityName}`);
  console.log(`   - Tải trọng tối đa    : ${Number(updatedVehicle.maxWeight)} kg (ngưỡng 80% = ${(Number(updatedVehicle.maxWeight) * 0.8).toFixed(1)} kg)`);
  console.log(`   - Thể tích tối đa     : ${Number(updatedVehicle.maxVolume)} m³ (ngưỡng cồng kềnh 95% = 0.95 m³)`);
  console.log(`   - Xe lạnh             : ${updatedVehicle.isRefrigerated}`);
  console.log('\n🔁 Khi test xong, chạy lệnh khôi phục:');
  console.log('   npx tsx scripts/setup_truck_load_manual_test.ts --restore');
}

async function runRestore() {
  if (!fs.existsSync(BACKUP_FILE)) {
    console.log(`⚠️  Không tìm thấy file backup tại ${BACKUP_FILE}. Không có gì để khôi phục.`);
    return;
  }

  const snapshot: BackupSnapshot = JSON.parse(fs.readFileSync(BACKUP_FILE, 'utf8'));

  // 1. Restore vehicle fields
  await prisma.vehicle.update({
    where: { id: snapshot.vehicle.id },
    data: {
      assignedFacilityId: snapshot.vehicle.assignedFacilityId,
      maxWeight: snapshot.vehicle.maxWeight,
      maxVolume: snapshot.vehicle.maxVolume,
      maxLength: snapshot.vehicle.maxLength,
      isRefrigerated: snapshot.vehicle.isRefrigerated,
      operatingStatus: snapshot.vehicle.operatingStatus,
    },
  });

  // 2. Restore DriverVehicleAssignment state
  if (snapshot.assignment.createdAssignment) {
    await prisma.driverVehicleAssignment.deleteMany({
      where: { id: snapshot.assignment.activeAssignmentId },
    });
  }
  if (snapshot.assignment.deactivatedAssignmentIds.length > 0) {
    await prisma.driverVehicleAssignment.updateMany({
      where: { id: { in: snapshot.assignment.deactivatedAssignmentIds } },
      data: { isActive: true },
    });
  }

  // 3. Restore driver types & license class
  if (snapshot.driver.addedLinehaulDriverType) {
    await prisma.staffDriverType.deleteMany({
      where: {
        staffId: snapshot.driver.staffId,
        driverType: DriverType.LINEHAUL_TRANSFER,
      },
    });
  }
  await prisma.staff.update({
    where: { id: snapshot.driver.staffId },
    data: { driverLicenseClass: snapshot.driver.originalLicenseClass },
  });

  fs.unlinkSync(BACKUP_FILE);

  console.log('✅ Đã khôi phục xe & tài khoản tài xế về đúng trạng thái gốc:');
  console.log(`   - Tài khoản : ${snapshot.driver.username} (${snapshot.driver.employeeCode})`);
  console.log(`   - Xe        : ${snapshot.vehicle.vehicleCode} (${snapshot.vehicle.plateNumber})`);
  console.log(`   - maxWeight : ${snapshot.vehicle.maxWeight} kg | maxVolume: ${snapshot.vehicle.maxVolume} m³ | isRefrigerated: ${snapshot.vehicle.isRefrigerated}`);
  if (snapshot.driver.addedLinehaulDriverType) {
    console.log('   - Đã gỡ quyền tạm LINEHAUL_TRANSFER.');
  }
  console.log(`   - Đã xoá file backup tạm.`);
}

async function runRestoreSeed() {
  const [facilities, vehicleTypes] = await Promise.all([
    prisma.facility.findMany({ select: { id: true, facilityCode: true } }),
    prisma.vehicleType.findMany({ select: { id: true, typeCode: true } }),
  ]);

  const facByCode = new Map(facilities.map((f) => [f.facilityCode, f.id]));
  const vtByCode = new Map(vehicleTypes.map((vt) => [vt.typeCode, vt.id]));

  let checkedCount = 0;
  let restoredCount = 0;

  for (const spec of SEED_VEHICLE_SPECS) {
    const current = await prisma.vehicle.findFirst({
      where: { vehicleCode: spec.vehicleCode },
      include: { assignedFacility: { select: { facilityCode: true } }, vehicleType: { select: { typeCode: true } } },
    });
    if (!current) continue;
    checkedCount++;

    const targetFacilityId =
      facByCode.get(spec.facilityCode) ||
      (spec.fallbackFacilityCode ? facByCode.get(spec.fallbackFacilityCode) : undefined) ||
      null;
    const targetTypeId = vtByCode.get(spec.vehicleTypeCode) || current.vehicleTypeId;

    const diffs: string[] = [];
    if (current.plateNumber !== spec.plateNumber) diffs.push(`plateNumber: ${current.plateNumber} -> ${spec.plateNumber}`);
    if (targetFacilityId && current.assignedFacilityId !== targetFacilityId) {
      diffs.push(`facility: ${current.assignedFacility?.facilityCode || 'null'} -> ${spec.facilityCode}`);
    }
    if (current.vehicleTypeId !== targetTypeId) {
      diffs.push(`vehicleType: ${current.vehicleType.typeCode} -> ${spec.vehicleTypeCode}`);
    }
    if (Number(current.maxWeight) !== spec.maxWeight) diffs.push(`maxWeight: ${Number(current.maxWeight)} -> ${spec.maxWeight}`);
    if (Number(current.maxVolume) !== spec.maxVolume) diffs.push(`maxVolume: ${Number(current.maxVolume)} -> ${spec.maxVolume}`);
    if (Number(current.maxLength ?? -1) !== spec.maxLength) diffs.push(`maxLength: ${current.maxLength} -> ${spec.maxLength}`);
    if (current.isRefrigerated !== spec.isRefrigerated) diffs.push(`isRefrigerated: ${current.isRefrigerated} -> ${spec.isRefrigerated}`);
    if (current.operatingStatus !== VehicleOperatingStatus.ACTIVE) diffs.push(`operatingStatus: ${current.operatingStatus} -> ACTIVE`);

    if (diffs.length > 0) {
      await prisma.vehicle.update({
        where: { id: current.id },
        data: {
          plateNumber: spec.plateNumber,
          ...(targetFacilityId ? { assignedFacilityId: targetFacilityId } : {}),
          vehicleTypeId: targetTypeId,
          maxWeight: spec.maxWeight,
          maxVolume: spec.maxVolume,
          maxLength: spec.maxLength,
          isRefrigerated: spec.isRefrigerated,
          operatingStatus: VehicleOperatingStatus.ACTIVE,
        },
      });
      restoredCount++;
      console.log(`🔧 Đã khôi phục ${spec.vehicleCode}: ${diffs.join(' | ')}`);
    }
  }

  console.log(`\n✅ Hoàn tất --restore-seed: kiểm tra ${checkedCount} xe seed, đã khôi phục ${restoredCount} xe bị lệch.`);
}

async function main() {
  assertLocalDatabase();

  const args = process.argv.slice(2);
  if (args.includes('--restore-seed')) {
    await runRestoreSeed();
    return;
  }
  if (args.includes('--restore')) {
    await runRestore();
    return;
  }
  const driverFlag = args.find((a) => a.startsWith('--driver='));
  const driverArg = driverFlag ? driverFlag.slice('--driver='.length).trim() : undefined;
  await runSetup(driverArg || undefined);
}

main()
  .catch((err) => {
    console.error('❌ Lỗi khi chạy setup_truck_load_manual_test:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
