import {
  PrismaClient,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  FeePayer,
  CodCollectionStatus,
} from '@prisma/client';

const prisma = new PrismaClient();

async function seedZaloPayTestOrder() {
  console.log('🌱 [Seed ZaloPay] Bắt đầu khởi tạo đơn hàng mẫu cho kiểm thử ZaloPay Gateway...');

  // 1. Tìm hoặc lấy một bưu cục làm việc
  let facility = await prisma.facility.findFirst({
    where: { facilityCode: 'FAC-TD-TANGNHONPHU' },
  });

  if (!facility) {
    facility = await prisma.facility.findFirst();
  }

  if (!facility) {
    throw new Error('Không tìm thấy bưu cục nào trong hệ thống. Vui lòng chạy npx prisma db seed trước!');
  }

  // 2. Tìm hoặc lấy khách hàng test
  const customer = await prisma.customer.findFirst({
    where: { user: { username: 'customer' } },
  });

  if (!customer) {
    throw new Error('Không tìm thấy tài khoản Khách hàng (@customer). Vui lòng chạy npx prisma db seed trước!');
  }

  // 3. Tìm dịch vụ chuyển phát
  const service = await prisma.service.findFirst({
    where: { serviceCode: 'STANDARD' },
  }) || await prisma.service.findFirst();

  if (!service) {
    throw new Error('Không tìm thấy dịch vụ chuyển phát nào trong hệ thống.');
  }

  const testOrderId = 'fa100001-0000-4000-a000-000000000001';
  const testOrderCode = 'ORD-ZALO-TEST-001';

  // 4. Dọn dẹp dữ liệu đơn test ZaloPay cũ nếu có (idempotent seed)
  console.log(`🧹 Dọn dẹp dữ liệu đơn hàng test cũ ${testOrderCode}...`);
  const existingOrder = await prisma.order.findFirst({
    where: {
      OR: [{ id: testOrderId }, { orderCode: testOrderCode }],
    },
    include: { payment: true },
  });

  if (existingOrder) {
    if (existingOrder.payment) {
      // Kiểm tra và in cảnh báo nếu có giao dịch PENDING sắp bị xóa
      const pendingTrans = await prisma.paymentTransaction.findMany({
        where: {
          orderPaymentId: existingOrder.payment.id,
          transactionStatus: 'PENDING',
        },
      });

      if (pendingTrans.length > 0) {
        console.warn('⚠️ ==============================================================================');
        console.warn(`⚠️ [CẢNH BÁO - XÓA GIAO DỊCH PENDING] Đơn hàng ${testOrderCode} có ${pendingTrans.length} giao dịch PENDING sắp bị xóa:`);
        for (const pt of pendingTrans) {
          console.warn(`   - Mã giao dịch: ${pt.merchantTransCode} (Số tiền: ${Number(pt.amount).toLocaleString('vi-VN')} đ)`);
        }
        console.warn('⚠️ LƯU Ý: Link ZaloPay cũ của các giao dịch trên vẫn có thể nhận tiền nếu người dùng thanh toán trên tab trình duyệt cũ!');
        console.warn('⚠️ Khi nhận callback, hệ thống sẽ tự động lưu với failureCode = UNKNOWN_TRANSACTION để kế toán hoàn tiền.');
        console.warn('⚠️ ==============================================================================');
      }

      await prisma.refundTransaction.deleteMany({
        where: { paymentTransaction: { orderPaymentId: existingOrder.payment.id } },
      });
      await prisma.paymentTransaction.deleteMany({
        where: { orderPaymentId: existingOrder.payment.id },
      });
      await prisma.orderPayment.delete({
        where: { id: existingOrder.payment.id },
      });
    }
    await prisma.package.deleteMany({
      where: { orderId: existingOrder.id },
    });
    await prisma.orderStatusHistory.deleteMany({
      where: { orderId: existingOrder.id },
    });
    await prisma.routeStop.deleteMany({
      where: { orderId: existingOrder.id },
    });
    await prisma.order.delete({
      where: { id: existingOrder.id },
    });
  }

  // 5. Tạo mới đơn hàng chưa thanh toán cước
  const order = await prisma.order.create({
    data: {
      id: testOrderId,
      orderCode: testOrderCode,
      customerId: customer.id,
      serviceId: service.id,
      status: OrderStatus.CREATED,
      pickupAddressText: '120 Man Thiện, Phường Tăng Nhơn Phú A, TP. Thủ Đức',
      pickupLatitude: 10.849,
      pickupLongitude: 106.7875,
      deliveryAddressText: '45 Lê Văn Việt, Phường Hiệp Phú, TP. Thủ Đức',
      deliveryLatitude: 10.8465,
      deliveryLongitude: 106.7788,
      receiverName: 'Nguyễn Văn Test ZaloPay',
      receiverPhone: '0988776655',
      estimatedShippingFee: 22000,
      estimatedInsuranceFee: 5000,
      estimatedCodAmount: 0,
      originFacilityId: facility.id,
      destinationFacilityId: facility.id,
      package: {
        create: {
          packageCode: `PKG-${testOrderCode}`,
          description: 'Hàng mẫu thử nghiệm thanh toán ZaloPay Gateway',
          weight: 0.5,
          length: 15,
          width: 10,
          height: 5,
          volume: 0.001,
          currentFacilityId: facility.id,
        },
      },
      payment: {
        create: {
          finalShippingFee: 22000,
          finalInsuranceFee: 5000,
          finalCodAmount: 0,
          feePayer: FeePayer.SENDER,
          paymentMethod: PaymentMethod.ZALOPAY,
          paymentStatus: PaymentStatus.UNPAID,
          shippingPaymentStatus: PaymentStatus.UNPAID,
          codCollectionStatus: CodCollectionStatus.NOT_APPLICABLE,
        },
      },
      statusHistory: {
        create: {
          status: OrderStatus.CREATED,
          changedByUserId: customer.userId,
          reason: 'Khởi tạo đơn hàng test ZaloPay Sandbox',
        },
      },
    },
    include: {
      payment: true,
    },
  });

  console.log('✨ Khởi tạo đơn hàng test ZaloPay thành công:');
  console.log(`   - ID: ${order.id}`);
  console.log(`   - Mã đơn: ${order.orderCode}`);
  console.log(`   - Cước phí: 27.000 VND (22.000đ cước gốc + 5.000đ bảo hiểm - shippingPaymentStatus: UNPAID)`);
  console.log(`   - Trạng thái: ${order.status}`);
  console.log('👉 Sẵn sàng cho việc test POST /api/v1/payments/zalopay/create và Callback!');
}

seedZaloPayTestOrder()
  .catch((e) => {
    console.error('❌ Lỗi seed đơn test ZaloPay:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
