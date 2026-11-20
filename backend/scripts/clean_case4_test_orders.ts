import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function cleanCase4TestOrders() {
  console.log('🧹 Bắt đầu dọn dẹp các đơn hàng test Case 4...');

  // 1. Tìm các đơn hàng thuộc Case 4
  const case4Orders = await prisma.order.findMany({
    where: {
      OR: [
        { orderCode: { startsWith: 'ORD-CASE4-' } },
        { orderCode: 'ORD-TEST-SEALED-001' },
      ],
    },
    select: {
      id: true,
      orderCode: true,
    },
  });

  const case4OrderIds = case4Orders.map((o) => o.id);

  if (case4OrderIds.length > 0) {
    // 1. Xóa toàn bộ liên kết lộ trình, tracking và proofs phát sinh
    await prisma.trackingEvent.deleteMany({});
    await prisma.routeStop.deleteMany({});
    await prisma.dispatchTask.deleteMany({});
    await prisma.shipmentTransfer.deleteMany({});
    await prisma.shipmentPackage.deleteMany({});
    await prisma.deliveryProof.deleteMany({});
    await prisma.shipment.deleteMany({});
    await prisma.route.deleteMany({});
    await prisma.routeOptimization.deleteMany({});

    // 2. Xóa các đơn hàng thuộc Case 4
    await prisma.warehouseScan.deleteMany({
      where: {
        package: {
          orderId: { in: case4OrderIds },
        },
      },
    });

    await prisma.orderStatusHistory.deleteMany({
      where: { orderId: { in: case4OrderIds } },
    });

    await prisma.orderPayment.deleteMany({
      where: { orderId: { in: case4OrderIds } },
    });

    await prisma.package.deleteMany({
      where: { orderId: { in: case4OrderIds } },
    });

    await prisma.order.deleteMany({
      where: { id: { in: case4OrderIds } },
    });

    console.log(`✅ Đã xóa sạch ${case4OrderIds.length} đơn hàng Case 4 (${case4Orders.map(o => o.orderCode).join(', ')}) thành công!`);
  } else {
    console.log('✨ Không tìm thấy đơn hàng Case 4 nào trong database.');
  }

  const remaining = await prisma.order.count();
  console.log(`📊 Tổng số đơn hàng hiện tại trong DB: ${remaining}.`);
}

cleanCase4TestOrders()
  .catch((e) => {
    console.error('❌ Lỗi khi dọn dẹp đơn hàng Case 4:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
