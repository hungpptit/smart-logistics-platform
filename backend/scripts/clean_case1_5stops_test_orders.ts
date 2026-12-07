import { PrismaClient } from '@prisma/client';

export const CASE1_5STOPS_ORDER_CODES = [
  'ORD-C1-5-0001',
  'ORD-C1-5-0002',
  'ORD-C1-5-0003',
  'ORD-C1-5-0004',
  'ORD-C1-5-0005',
];

/**
 * Xóa sạch chỉ 5 đơn hàng Case 1 (5 điểm dừng nội bộ Tăng Nhơn Phú) cùng các stop,
 * shipment, tracking và giao dịch liên quan mà không đụng tới đơn hàng khác.
 */
export async function cleanupCase1FiveStopsOrders(
  prisma: PrismaClient,
  options: { deleteOrders?: boolean } = {}
): Promise<number> {
  const { deleteOrders = true } = options;

  const targetOrders = await prisma.order.findMany({
    where: { orderCode: { in: CASE1_5STOPS_ORDER_CODES } },
    select: { id: true, orderCode: true },
  });

  if (targetOrders.length === 0) {
    return 0;
  }

  const orderIds = targetOrders.map((o) => o.id);

  // Thu thập shipmentId & routeId liên quan để dọn những tuyến/vận đơn chỉ thuộc 5 đơn này
  const linkedStops = await prisma.routeStop.findMany({
    where: { orderId: { in: orderIds } },
    select: { id: true, routeId: true, shipmentId: true },
  });
  const stopIds = linkedStops.map((s) => s.id);
  const candidateRouteIds = Array.from(new Set(linkedStops.map((s) => s.routeId)));

  const linkedShipPackages = await prisma.shipmentPackage.findMany({
    where: { package: { orderId: { in: orderIds } } },
    select: { shipmentId: true },
  });
  const candidateShipmentIds = Array.from(
    new Set([
      ...linkedStops.map((s) => s.shipmentId).filter((v): v is string => Boolean(v)),
      ...linkedShipPackages.map((sp) => sp.shipmentId),
    ])
  );

  if (stopIds.length > 0) {
    await prisma.trackingEvent.deleteMany({
      where: { routeStopId: { in: stopIds } },
    });
    await prisma.deliveryProof.deleteMany({
      where: { routeStopId: { in: stopIds } },
    });
    await prisma.routeStop.deleteMany({
      where: { id: { in: stopIds } },
    });
  }

  await prisma.shipmentPackage.deleteMany({
    where: { package: { orderId: { in: orderIds } } },
  });

  await prisma.warehouseScan.deleteMany({
    where: { package: { orderId: { in: orderIds } } },
  });

  // Xóa những Shipment mồ côi không còn kiện nào
  for (const shipmentId of candidateShipmentIds) {
    const remainingPkgs = await prisma.shipmentPackage.count({ where: { shipmentId } });
    const remainingStops = await prisma.routeStop.count({ where: { shipmentId } });
    if (remainingPkgs === 0 && remainingStops === 0) {
      await prisma.shipmentTransfer.deleteMany({ where: { shipmentId } });
      await prisma.deliveryProof.deleteMany({ where: { shipmentId } });
      await prisma.shipment.deleteMany({ where: { id: shipmentId } });
    }
  }

  // Xóa những Route chỉ phục vụ 5 đơn này (hiện không còn stop đơn hàng nào khác)
  for (const routeId of candidateRouteIds) {
    const remainingOrderStops = await prisma.routeStop.count({
      where: { routeId, orderId: { not: null } },
    });
    if (remainingOrderStops === 0) {
      await prisma.trackingEvent.deleteMany({ where: { routeStop: { routeId } } });
      await prisma.deliveryProof.deleteMany({ where: { routeStop: { routeId } } });
      await prisma.routeStop.deleteMany({ where: { routeId } });
      await prisma.dispatchTask.deleteMany({ where: { routeId } });
      await prisma.routeAdjustmentLog.deleteMany({ where: { routeId } });
      await prisma.driverViolation.deleteMany({ where: { routeId } });
      await prisma.route.deleteMany({ where: { id: routeId } });
    }
  }

  await prisma.orderStatusHistory.deleteMany({
    where: { orderId: { in: orderIds } },
  });

  await prisma.refundTransaction.deleteMany({
    where: { paymentTransaction: { orderPayment: { orderId: { in: orderIds } } } },
  });
  await prisma.paymentTransaction.deleteMany({
    where: { orderPayment: { orderId: { in: orderIds } } },
  });
  await prisma.orderPaymentAudit.deleteMany({
    where: { orderPayment: { orderId: { in: orderIds } } },
  });
  await prisma.codRemittanceItem.deleteMany({
    where: { orderPayment: { orderId: { in: orderIds } } },
  });
  await prisma.shopSettlementItem.deleteMany({
    where: { orderPayment: { orderId: { in: orderIds } } },
  });

  if (deleteOrders) {
    await prisma.orderPayment.deleteMany({
      where: { orderId: { in: orderIds } },
    });
    await prisma.package.deleteMany({
      where: { orderId: { in: orderIds } },
    });
    await prisma.order.deleteMany({
      where: { id: { in: orderIds } },
    });
  }

  return orderIds.length;
}

if (process.argv[1]?.includes('clean_case1_5stops_test_orders')) {
  const prisma = new PrismaClient();
  cleanupCase1FiveStopsOrders(prisma, { deleteOrders: true })
    .then((count) => {
      console.log(
        count > 0
          ? `✅ Đã dọn sạch ${count} đơn hàng Case 1 (5 điểm dừng Tăng Nhơn Phú) và lộ trình liên quan.`
          : '✨ Không tìm thấy đơn ORD-C1-5-* nào cần dọn.'
      );
    })
    .catch((err) => {
      console.error('❌ Lỗi khi dọn dẹp Case 1 (5 điểm dừng):', err);
      process.exit(1);
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
