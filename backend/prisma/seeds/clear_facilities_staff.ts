import { prisma } from '../../src/config/prisma';

async function main() {
  console.log('🧹 Bắt đầu dọn sạch toàn bộ Kho (Cấp 1/2/3), Zone, Nhân viên, Tài xế và Xe cũ...');

  const staffUsers = await prisma.user.findMany({
    where: {
      role: { roleCode: { in: ['STAFF', 'SHIPPER'] } },
    },
    select: { id: true },
  });
  const staffUserIds = staffUsers.map((u) => u.id);

  await prisma.$transaction(async (tx) => {
    await tx.driverLocation.deleteMany({});
    await tx.driverVehicleAssignment.deleteMany({});
    await tx.staffDriverType.deleteMany({});
    await tx.vehicle.deleteMany({});
    await tx.staff.deleteMany({});

    if (staffUserIds.length > 0) {
      await tx.user.deleteMany({
        where: { id: { in: staffUserIds } },
      });
    }

    await tx.toteCodeCounter.deleteMany({});
    await tx.facilityZone.deleteMany({});
    await tx.facility.updateMany({ data: { parentFacilityId: null } });
    await tx.facility.deleteMany({});

    await tx.address.deleteMany({
      where: {
        facilities: { none: {} },
        pickupOrders: { none: {} },
        deliveryOrders: { none: {} },
        customerAddresses: { none: {} },
      },
    });
  });

  console.log('✨ Đã xóa sạch toàn bộ Kho, Zone, Nhân viên, Tài xế, Xe cũ (giữ nguyên Admin, Customer, Tỉnh/Phường).');
}

main()
  .catch((err) => {
    console.error('❌ Lỗi khi dọn kho/nhân sự cũ (hãy chạy reset_all_test_data.ts trước nếu còn đơn/vận đơn):', err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
