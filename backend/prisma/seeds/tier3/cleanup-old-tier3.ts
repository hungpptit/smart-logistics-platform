import { prisma } from '../../../src/config/prisma';

async function main() {
  const oldTier3 = await prisma.facility.findMany({
    where: {
      facilityType: { typeCode: 'WARD_STATION' },
      NOT: { facilityCode: { startsWith: 'FAC-W-' } },
    },
    include: {
      staffMembers: { select: { id: true, userId: true } },
      vehicles: { select: { id: true } },
    },
  });

  if (oldTier3.length === 0) {
    console.log('Không còn kho Cấp 3 cũ nào cần xóa.');
    return;
  }

  const oldFacilityIds = oldTier3.map((f) => f.id);
  const oldAddressIds = oldTier3.map((f) => f.addressId).filter((v): v is string => Boolean(v));
  const oldStaffIds = oldTier3.flatMap((f) => f.staffMembers.map((s) => s.id));
  const oldUserIds = oldTier3.flatMap((f) => f.staffMembers.map((s) => s.userId));
  const oldVehicleIds = oldTier3.flatMap((f) => f.vehicles.map((v) => v.id));

  await prisma.$transaction(async (tx) => {
    if (oldStaffIds.length > 0) {
      await tx.driverLocation.deleteMany({ where: { driverId: { in: oldStaffIds } } });
      await tx.driverVehicleAssignment.deleteMany({ where: { driverId: { in: oldStaffIds } } });
      await tx.staffDriverType.deleteMany({ where: { staffId: { in: oldStaffIds } } });
    }
    if (oldVehicleIds.length > 0) {
      await tx.driverVehicleAssignment.deleteMany({ where: { vehicleId: { in: oldVehicleIds } } });
      await tx.vehicle.deleteMany({ where: { id: { in: oldVehicleIds } } });
    }
    if (oldStaffIds.length > 0) {
      await tx.staff.deleteMany({ where: { id: { in: oldStaffIds } } });
    }
    if (oldUserIds.length > 0) {
      await tx.user.deleteMany({ where: { id: { in: oldUserIds } } });
    }

    await tx.toteCodeCounter.deleteMany({ where: { facilityId: { in: oldFacilityIds } } });
    await tx.facilityZone.deleteMany({ where: { facilityId: { in: oldFacilityIds } } });
    await tx.facility.deleteMany({ where: { id: { in: oldFacilityIds } } });

    if (oldAddressIds.length > 0) {
      await tx.address.deleteMany({
        where: {
          id: { in: oldAddressIds },
          facilities: { none: {} },
          pickupOrders: { none: {} },
          deliveryOrders: { none: {} },
          customerAddresses: { none: {} },
        },
      });
    }
  });

  console.log(
    `ĐÃ XÓA SẠCH: ${oldTier3.length} kho Cấp 3 cũ (${oldTier3.map((f) => f.facilityCode).join(', ')}), ${oldUserIds.length} tài khoản cũ, ${oldVehicleIds.length} xe cũ.`
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
