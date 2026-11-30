import {
  PrismaClient,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  FeePayer,
  CodCollectionStatus,
  RouteStatus,
  RouteStopStatus,
  RouteStopType,
  DeliveryResult,
} from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

async function seedCodTestData() {
  console.log('🌱 [Seed COD] Bắt đầu khởi tạo dữ liệu mẫu cho quy trình Đối soát COD...');

  // 1. Tìm hoặc lấy một bưu cục làm việc (Mặc định bưu cục Tăng Nhơn Phú)
  let facility = await prisma.facility.findFirst({
    where: { facilityCode: 'FAC-TD-TANGNHONPHU' },
  });

  if (!facility) {
    facility = await prisma.facility.findFirst({
      where: { facilityType: { typeCode: { in: ['LAST_MILE_STATION', 'WARD_STATION', 'PROVINCIAL_HUB'] } } },
    });
  }

  if (!facility) {
    throw new Error('Không tìm thấy bưu cục nào trong hệ thống. Vui lòng chạy npx prisma db seed trước!');
  }

  console.log(`🏢 Sử dụng bưu cục: ${facility.facilityName} (${facility.facilityCode})`);

  // 2. Tìm hoặc tạo tài khoản Shipper test gắn vào bưu cục này
  let shipperStaff = await prisma.staff.findFirst({
    where: {
      OR: [
        { user: { username: 'shipper' } },
        { user: { username: 'shp_tangnhonphu_1' } },
      ],
    },
    include: { user: true },
  });

  if (!shipperStaff) {
    throw new Error('Không tìm thấy tài khoản Shipper nào. Vui lòng chạy npx prisma db seed trước!');
  }

  // Đảm bảo shipper được gán vào bưu cục
  if (shipperStaff.assignedFacilityId !== facility.id) {
    shipperStaff = await prisma.staff.update({
      where: { id: shipperStaff.id },
      data: { assignedFacilityId: facility.id },
      include: { user: true },
    });
  }

  console.log(`🛵 Shipper test: ${shipperStaff.fullName} (@${shipperStaff.user.username}) - Bưu cục ID: ${shipperStaff.assignedFacilityId}`);

  // 3. Đảm bảo có tài khoản Staff test riêng cho COD và gán vào bưu cục này
  const staffRole = await prisma.role.findUnique({ where: { roleCode: 'STAFF' } });
  if (!staffRole) {
    throw new Error('Không tìm thấy Role STAFF');
  }

  const staffPasswordHash = await bcrypt.hash('StaffPassword123', 10);

  // Tạo hoặc cập nhật user staff_cod (chuyên dùng test COD)
  const staffCodUser = await prisma.user.upsert({
    where: { username: 'staff_cod' },
    update: { passwordHash: staffPasswordHash, status: 'ACTIVE', roleId: staffRole.id },
    create: {
      username: 'staff_cod',
      passwordHash: staffPasswordHash,
      status: 'ACTIVE',
      roleId: staffRole.id,
    },
  });

  await prisma.staff.upsert({
    where: { userId: staffCodUser.id },
    update: {
      fullName: 'Nhân viên Đối soát COD',
      assignedFacilityId: facility.id,
      position: 'OFFICE_STAFF',
    },
    create: {
      userId: staffCodUser.id,
      employeeCode: 'EMP-COD-STAFF-01',
      fullName: 'Nhân viên Đối soát COD',
      phone: '0901234567',
      email: 'staff_cod@velocity.vn',
      assignedFacilityId: facility.id,
      position: 'OFFICE_STAFF',
    },
  });

  // Đồng thời đảm bảo tài khoản @staff mặc định cũng thuộc bưu cục này
  const defaultStaff = await prisma.user.findUnique({
    where: { username: 'staff' },
    include: { staff: true },
  });
  if (defaultStaff?.staff && defaultStaff.staff.assignedFacilityId !== facility.id) {
    await prisma.staff.update({
      where: { id: defaultStaff.staff.id },
      data: { assignedFacilityId: facility.id },
    });
  }

  console.log(`👔 Tài khoản Staff đối soát: @staff_cod và @staff đều thuộc bưu cục ${facility.facilityCode}`);

  // 4. Lấy Customer và Service
  const customer = (await prisma.customer.findFirst({
    where: { user: { username: { in: ['customer', 'cust_thuduc_1'] } } },
  })) || (await prisma.customer.findFirstOrThrow());

  const service = (await prisma.service.findFirst({
    where: { serviceCode: 'STANDARD' },
  })) || (await prisma.service.findFirstOrThrow());

  // 5. Đảm bảo có DriverVehicleAssignment cho Shipper
  let assignment = await prisma.driverVehicleAssignment.findFirst({
    where: { driverId: shipperStaff.id, isActive: true },
  });

  if (!assignment) {
    let vehicle = (await prisma.vehicle.findFirst({
      where: { assignedFacilityId: facility.id },
    })) || (await prisma.vehicle.findFirst());

    if (!vehicle) {
      const vType = (await prisma.vehicleType.findFirst({ where: { typeCode: 'MOTORBIKE' } })) || (await prisma.vehicleType.findFirstOrThrow());
      vehicle = await prisma.vehicle.create({
        data: {
          vehicleCode: 'VEH-MOTO-COD',
          plateNumber: '59-COD 999.99',
          vehicleTypeId: vType.id,
          assignedFacilityId: facility.id,
          maxWeight: 100,
          maxVolume: 0.5,
          operatingStatus: 'ACTIVE',
        },
      });
    }

    assignment = await prisma.driverVehicleAssignment.create({
      data: {
        driverId: shipperStaff.id,
        vehicleId: vehicle.id,
        assignedFrom: new Date(),
        isActive: true,
      },
    });
  }

  // 6. XÓA DỮ LIỆU TEST COD CŨ ĐỂ ĐẢM BẢO CHẠY NHIỀU LẦN KHÔNG NHÂN ĐÔI DỮ LIỆU
  console.log('🧹 Dọn dẹp toàn bộ dữ liệu COD test cũ nếu có...');
  // 6.1. Tìm tất cả OrderPayment liên quan đến các đơn test cũ (bắt đầu bằng ORD-COD-)
  const oldPayments = await prisma.orderPayment.findMany({
    where: { order: { orderCode: { startsWith: 'ORD-COD-' } } },
    select: { id: true, remittanceId: true },
  });
  const oldPaymentIds = oldPayments.map((p) => p.id);

  // 6.2. Tìm tất cả CodRemittanceItem liên quan đến các OrderPayment này (bao gồm cả phiếu đã bị REJECTED)
  const relatedItems = await prisma.codRemittanceItem.findMany({
    where: { orderPaymentId: { in: oldPaymentIds } },
    select: { remittanceId: true },
  });

  // 6.3. Tập hợp toàn bộ remittanceId từ OrderPayment.remittanceId, CodRemittanceItem, và cả shipper test
  const remittanceIdsFromItems = relatedItems.map((i) => i.remittanceId);
  const remittanceIdsFromPayments = oldPayments
    .map((p) => p.remittanceId)
    .filter((id): id is string => Boolean(id));

  // Đồng thời tìm tất cả phiếu nộp tiền do chính shipper test tạo
  const shipperRemittances = await prisma.codRemittance.findMany({
    where: { shipperId: shipperStaff.id },
    select: { id: true },
  });
  const remittanceIdsFromShipper = shipperRemittances.map((r) => r.id);

  const allRemittanceIdsToDelete = Array.from(
    new Set([
      ...remittanceIdsFromItems,
      ...remittanceIdsFromPayments,
      ...remittanceIdsFromShipper,
    ])
  );

  if (allRemittanceIdsToDelete.length > 0) {
    // Gỡ liên kết remittanceId trong OrderPayment trước để tránh lỗi foreign key
    await prisma.orderPayment.updateMany({
      where: { remittanceId: { in: allRemittanceIdsToDelete } },
      data: { remittanceId: null },
    });

    // Xóa CodRemittanceItem thuộc các phiếu này
    await prisma.codRemittanceItem.deleteMany({
      where: { remittanceId: { in: allRemittanceIdsToDelete } },
    });

    // Xóa CodRemittance
    await prisma.codRemittance.deleteMany({
      where: { id: { in: allRemittanceIdsToDelete } },
    });
  }

  // Xóa bất kỳ CodRemittanceItem nào còn sót lại trỏ đến oldPaymentIds
  if (oldPaymentIds.length > 0) {
    await prisma.codRemittanceItem.deleteMany({
      where: { orderPaymentId: { in: oldPaymentIds } },
    });
  }

  // Xóa RouteStop, DeliveryProof, Package, OrderStatusHistory, OrderPayment và Order cũ
  const oldOrders = await prisma.order.findMany({
    where: { orderCode: { startsWith: 'ORD-COD-' } },
    select: { id: true },
  });
  const oldOrderIds = oldOrders.map((o) => o.id);

  if (oldOrderIds.length > 0) {
    const oldStops = await prisma.routeStop.findMany({
      where: { orderId: { in: oldOrderIds } },
      select: { id: true },
    });
    const oldStopIds = oldStops.map((s) => s.id);

    if (oldStopIds.length > 0) {
      await prisma.deliveryProof.deleteMany({
        where: { routeStopId: { in: oldStopIds } },
      });
      await prisma.routeStop.deleteMany({
        where: { id: { in: oldStopIds } },
      });
    }

    await prisma.codRemittanceItem.deleteMany({
      where: { orderPayment: { orderId: { in: oldOrderIds } } },
    });
    await prisma.paymentTransaction.deleteMany({
      where: { orderPayment: { orderId: { in: oldOrderIds } } },
    });
    await prisma.orderPayment.deleteMany({
      where: { orderId: { in: oldOrderIds } },
    });
    await prisma.package.deleteMany({
      where: { orderId: { in: oldOrderIds } },
    });
    await prisma.orderStatusHistory.deleteMany({
      where: { orderId: { in: oldOrderIds } },
    });
    await prisma.order.deleteMany({
      where: { id: { in: oldOrderIds } },
    });
  }

  // Xóa tuyến đường test cũ nếu có
  const oldRoutes = await prisma.route.findMany({
    where: { routeCode: { startsWith: 'RT-COD-' } },
    select: { id: true },
  });
  if (oldRoutes.length > 0) {
    const routeIds = oldRoutes.map((r) => r.id);
    await prisma.routeStop.deleteMany({ where: { routeId: { in: routeIds } } });
    await prisma.route.deleteMany({ where: { id: { in: routeIds } } });
  }

  // 7. Tạo Route cố định RT-COD-TEST-001
  const testRouteCode = 'RT-COD-TEST-001';
  const route = await prisma.route.create({
    data: {
      routeCode: testRouteCode,
      driverVehicleAssignmentId: assignment.id,
      startFacilityId: facility.id,
      endFacilityId: facility.id,
      status: RouteStatus.IN_PROGRESS,
      plannedDistanceKm: 12.5,
      plannedDurationMin: 90,
      totalStops: 4,
      actualStartAt: new Date(Date.now() - 7200000),
    },
  });

  console.log(`🗺️ Khởi tạo tuyến đường giao hàng: ${route.routeCode} gán cho shipper ${shipperStaff.fullName}`);

  // 8. Tạo 4 đơn hàng test COD với mã và UUID cố định
  const ordersData = [
    {
      id: 'c0d00001-0000-4000-a000-000000000001',
      code: 'ORD-COD-COLLECT-001',
      receiverName: 'Lê Hoàng Yến',
      receiverPhone: '0987111222',
      addressText: '45 Lê Văn Việt, Phường Hiệp Phú, TP. Thủ Đức',
      lat: 10.8465,
      lng: 106.7788,
      finalCod: 350000,
      actualCod: null,
      collectedAt: null,
      collectionStatus: CodCollectionStatus.PENDING_COLLECTION,
      desc: 'Áo khoác gió Uniqlo chính hãng',
      note: null,
    },
    {
      id: 'c0d00002-0000-4000-a000-000000000002',
      code: 'ORD-COD-HOLD-001',
      receiverName: 'Phạm Quốc Bảo',
      receiverPhone: '0987333444',
      addressText: '120 Man Thiện, Phường Tăng Nhơn Phú A, TP. Thủ Đức',
      lat: 10.849,
      lng: 106.7875,
      finalCod: 500000,
      actualCod: 500000,
      collectedAt: new Date(Date.now() - 3600000), // Thu 1 tiếng trước
      collectionStatus: CodCollectionStatus.COLLECTED,
      desc: 'Bộ bàn phím cơ không dây Bluetooth',
      note: null,
    },
    {
      id: 'c0d00003-0000-4000-a000-000000000003',
      code: 'ORD-COD-HOLD-002',
      receiverName: 'Trần Minh Quân',
      receiverPhone: '0987555666',
      addressText: '78 Đình Phong Phú, Phường Tăng Nhơn Phú B, TP. Thủ Đức',
      lat: 10.842,
      lng: 106.781,
      finalCod: 250000,
      actualCod: 250000,
      collectedAt: new Date(Date.now() - 1800000), // Thu 30 phút trước
      collectionStatus: CodCollectionStatus.COLLECTED,
      desc: 'Tai nghe chụp tai gaming Over-ear',
      note: null,
    },
    {
      id: 'c0d00004-0000-4000-a000-000000000004',
      code: 'ORD-COD-DIFF-001',
      receiverName: 'Võ Thị Mai Trang',
      receiverPhone: '0987777888',
      addressText: '16 Làng Tăng Phú, Phường Tăng Nhơn Phú A, TP. Thủ Đức',
      lat: 10.8445,
      lng: 106.789,
      finalCod: 450000,
      actualCod: 420000,
      collectedAt: new Date(Date.now() - 900000), // Thu 15 phút trước
      collectionStatus: CodCollectionStatus.COLLECTED,
      desc: 'Bộ mỹ phẩm dưỡng ẩm phục hồi da',
      note: 'Khách thiếu 30.000đ tiền lẻ, khách chuyển khoản riêng hoặc xin nợ',
    },
  ];

  let seq = 1;
  const createdOrders = [];

  for (const item of ordersData) {
    const order = await prisma.order.create({
      data: {
        id: item.id,
        orderCode: item.code,
        customerId: customer.id,
        serviceId: service.id,
        status: OrderStatus.DELIVERED,
        pickupAddressText: '29 Đường Lê Văn Việt, Phường Tăng Nhơn Phú',
        pickupLatitude: 10.8458,
        pickupLongitude: 106.7874,
        deliveryAddressText: item.addressText,
        deliveryLatitude: item.lat,
        deliveryLongitude: item.lng,
        receiverName: item.receiverName,
        receiverPhone: item.receiverPhone,
        estimatedShippingFee: 22000,
        estimatedInsuranceFee: 0,
        estimatedCodAmount: item.finalCod,
        originFacilityId: facility.id,
        destinationFacilityId: facility.id,
        package: {
          create: {
            packageCode: `PKG-${item.code}`,
            description: item.desc,
            weight: 0.8,
            length: 20,
            width: 15,
            height: 10,
            volume: 0.003,
            currentFacilityId: facility.id,
          },
        },
        payment: {
          create: {
            finalShippingFee: 22000,
            finalInsuranceFee: 0,
            finalCodAmount: item.finalCod,
            actualCodCollected: item.actualCod,
            codCollectedAt: item.collectedAt,
            codCollectionNote: item.note,
            feePayer: FeePayer.SENDER,
            paymentMethod: PaymentMethod.COD,
            paymentStatus: PaymentStatus.UNPAID,
            shippingPaymentStatus: PaymentStatus.PAID,
            codCollectionStatus: item.collectionStatus,
            remittanceId: null,
          },
        },
      },
      include: {
        payment: true,
      },
    });

    createdOrders.push(order);

    // Tạo điểm dừng RouteStop gắn với Order và Route của Shipper
    const stop = await prisma.routeStop.create({
      data: {
        routeId: route.id,
        orderId: order.id,
        facilityId: facility.id,
        stopType: RouteStopType.DELIVERY,
        sequence: seq++,
        addressSnapshot: item.addressText,
        latitude: item.lat,
        longitude: item.lng,
        status: RouteStopStatus.DEPARTED,
        arrivedAt: new Date(Date.now() - 3600000),
        departedAt: new Date(Date.now() - 3000000),
      },
    });

    // Tạo DeliveryProof đồng bộ với actualCodCollected
    if (item.actualCod !== null) {
      await prisma.deliveryProof.create({
        data: {
          routeStopId: stop.id,
          actualCodCollected: item.actualCod,
          deliveryResult: DeliveryResult.SUCCESS,
        },
      });
    }

    console.log(`   📦 [${order.orderCode}] (ID: ${order.id}) | COD: ${item.finalCod.toLocaleString()} VND | Trạng thái: ${item.collectionStatus}`);
  }

  console.log('\n✅ [Seed COD] Khởi tạo thành công dữ liệu test (IDEMPOTENT - Chạy nhiều lần an toàn):');
  console.log(`   • Tuyến đường test: ${route.routeCode} (ID: ${route.id})`);
  console.log(`   • 1 đơn PENDING_COLLECTION (${createdOrders[0].orderCode} - ID: ${createdOrders[0].id}) để test API: POST /api/v1/cod/collect/:orderId`);
  console.log(`   • 3 đơn COLLECTED (${createdOrders[1].orderCode}, ${createdOrders[2].orderCode}, ${createdOrders[3].orderCode}) tổng 1.170.000 VND để test:`);
  console.log(`     - GET /api/v1/cod/my-balance (Xem số dư đang giữ)`);
  console.log(`     - POST /api/v1/cod/remittances (Lập phiếu nộp tiền)`);
  console.log(`     - PATCH /api/v1/cod/remittances/:id/confirm & reject`);
  console.log(`   • Tài khoản Shipper test: ${shipperStaff.user.username} / DriverPassword123`);
  console.log(`   • Tài khoản Staff test: staff_cod hoặc staff / StaffPassword123 (thuộc bưu cục ${facility.facilityCode})`);
}

seedCodTestData()
  .catch((e) => {
    console.error('❌ Lỗi seed COD:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
