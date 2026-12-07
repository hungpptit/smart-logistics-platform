import {
  PrismaClient,
  OrderStatus,
  PaymentMethod,
  FeePayer,
  PickupType,
  PaymentStatus,
  CodCollectionStatus,
  CodShopSettlementStatus,
  ShippingPaymentTiming,
} from '@prisma/client';
import { cleanupCase1FiveStopsOrders } from './clean_case1_5stops_test_orders';

const prisma = new PrismaClient();

/**
 * Case 1B: 5 đơn hàng tại 5 địa chỉ LẤY HÀNG và 5 địa chỉ GIAO HÀNG khác nhau,
 * điểm gửi và điểm nhận ĐỀU thuộc Bưu cục cấp 3 Tăng Nhơn Phú (`FAC-TD-TANGNHONPHU`).
 * Tọa độ đã được kiểm định & kéo tim đường Goong tại Phường Tăng Nhơn Phú A & B.
 */
async function seedCase1FiveStopsTestOrders() {
  console.log(
    '🚀 Bắt đầu nạp 5 đơn hàng tại 5 địa chỉ khác nhau (Nội bộ Bưu cục cấp 3 Tăng Nhơn Phú)...'
  );

  // Dọn trạng thái cũ của riêng bộ 5 đơn ORD-C1-5-* (nếu chạy lại nhiều lần không cần clean tay)
  const cleaned = await cleanupCase1FiveStopsOrders(prisma, { deleteOrders: false });
  if (cleaned > 0) {
    console.log(`🧹 Đã làm mới tuyến/vận đơn cũ của ${cleaned} đơn ORD-C1-5-*.`);
  }

  const customer =
    (await prisma.customer.findFirst({
      where: { user: { username: 'cust_thuduc_6' } },
    })) ||
    (await prisma.customer.findFirst({
      where: { user: { username: 'cust_thuduc_1' } },
    })) ||
    (await prisma.customer.findFirst());

  if (!customer) {
    throw new Error('Không tìm thấy tài khoản khách hàng (cust_thuduc_6 / cust_thuduc_1)!');
  }

  const service =
    (await prisma.service.findFirst({
      where: { serviceCode: 'STANDARD' },
    })) || (await prisma.service.findFirst());

  const tangNhonPhuFac = await prisma.facility.findUnique({
    where: { facilityCode: 'FAC-TD-TANGNHONPHU' },
  });

  if (!tangNhonPhuFac) {
    throw new Error('Không tìm thấy Bưu cục Tăng Nhơn Phú (FAC-TD-TANGNHONPHU)!');
  }

  // 5 đơn tại 5 điểm lấy hàng khác nhau & 5 điểm giao khác nhau đều trong P. Tăng Nhơn Phú A & B
  const items = [
    {
      code: 'ORD-C1-5-0001',
      pickupName: 'Shop Thời Trang Lê Văn Việt',
      pickupAddressText: '29 Đường Lê Văn Việt, Phường Tăng Nhơn Phú A, TP. Thủ Đức, TP. Hồ Chí Minh',
      pickupLat: 10.84651,
      pickupLng: 106.788501,
      receiverName: 'Nguyễn Thị Lan Anh',
      receiverPhone: '0918600001',
      deliveryAddressText: '160 Đường Man Thiện, Phường Tăng Nhơn Phú A, TP. Thủ Đức, TP. Hồ Chí Minh',
      deliveryLat: 10.850911,
      deliveryLng: 106.788527,
      pkgDesc: 'Áo sơ mi linen & phụ kiện thời trang nữ',
      weight: 0.6,
      cod: 250000,
      fee: 18000,
    },
    {
      code: 'ORD-C1-5-0002',
      pickupName: 'Kho Gia Dụng Đình Phong Phú',
      pickupAddressText: '185 Đường Đình Phong Phú, Phường Tăng Nhơn Phú B, TP. Thủ Đức, TP. Hồ Chí Minh',
      pickupLat: 10.83451,
      pickupLng: 106.78263,
      receiverName: 'Trần Minh Khôi',
      receiverPhone: '0918600002',
      deliveryAddressText: '188 Đường Lê Văn Việt, Phường Tăng Nhơn Phú A, TP. Thủ Đức, TP. Hồ Chí Minh',
      deliveryLat: 10.84674,
      deliveryLng: 106.78193,
      pkgDesc: 'Ấm đun siêu tốc inox 2 lớp Sunhouse 1.8L',
      weight: 1.1,
      cod: 420000,
      fee: 22000,
    },
    {
      code: 'ORD-C1-5-0003',
      pickupName: 'Cửa Hàng Mỹ Phẩm Lã Xuân Oai',
      pickupAddressText: '12 Đường Số 182 (Khu Lã Xuân Oai), Phường Tăng Nhơn Phú A, TP. Thủ Đức, TP. Hồ Chí Minh',
      pickupLat: 10.83878,
      pickupLng: 106.79345,
      receiverName: 'Lê Hoàng Yến',
      receiverPhone: '0918600003',
      deliveryAddressText: '72 Đường Đình Phong Phú, Phường Tăng Nhơn Phú B, TP. Thủ Đức, TP. Hồ Chí Minh',
      deliveryLat: 10.841576,
      deliveryLng: 106.781311,
      pkgDesc: 'Combo kem chống nắng & nước tẩy trang La Roche-Posay',
      weight: 0.8,
      cod: 310000,
      fee: 18000,
    },
    {
      code: 'ORD-C1-5-0004',
      pickupName: 'Đại Lý Phụ Kiện Số Khu CNC D1',
      pickupAddressText: '4 Đường D1 (Khu Công Nghệ Cao), Phường Tăng Nhơn Phú A, TP. Thủ Đức, TP. Hồ Chí Minh',
      pickupLat: 10.853389,
      pickupLng: 106.796192,
      receiverName: 'Phạm Quốc Bảo',
      receiverPhone: '0918600004',
      deliveryAddressText: '99 Đường Lê Văn Việt (Nút giao Lã Xuân Oai), Phường Tăng Nhơn Phú A, TP. Thủ Đức, TP. Hồ Chí Minh',
      deliveryLat: 10.842939,
      deliveryLng: 106.794467,
      pkgDesc: 'Chuột không dây Logitech & Đế tản nhiệt laptop',
      weight: 1.8,
      cod: 580000,
      fee: 25000,
    },
    {
      code: 'ORD-C1-5-0005',
      pickupName: 'Tiệm Sách & VPP Tăng Nhơn Phú',
      pickupAddressText: '50 Đường Tăng Nhơn Phú, Phường Tăng Nhơn Phú B, TP. Thủ Đức, TP. Hồ Chí Minh',
      pickupLat: 10.84042,
      pickupLng: 106.77929,
      receiverName: 'Vũ Thảo My',
      receiverPhone: '0918600005',
      deliveryAddressText: '442 Đường Lê Văn Việt, Phường Tăng Nhơn Phú A, TP. Thủ Đức, TP. Hồ Chí Minh',
      deliveryLat: 10.844234,
      deliveryLng: 106.789857,
      pkgDesc: 'Bộ sách kỹ năng & sổ tay kế hoạch bìa cứng',
      weight: 0.5,
      cod: 190000,
      fee: 18000,
    },
  ];

  const baseTime = new Date();

  for (const item of items) {
    const order = await prisma.order.upsert({
      where: { orderCode: item.code },
      update: {
        customerId: customer.id,
        serviceId: service?.id || '',
        status: OrderStatus.READY_FOR_PICKUP,
        deliveryFailedCount: 0,
        originFacilityId: tangNhonPhuFac.id,
        destinationFacilityId: tangNhonPhuFac.id, // Cùng Bưu cục cấp 3 Tăng Nhơn Phú
        pickupAddressText: item.pickupAddressText,
        pickupLatitude: item.pickupLat,
        pickupLongitude: item.pickupLng,
        receiverName: item.receiverName,
        receiverPhone: item.receiverPhone,
        deliveryAddressText: item.deliveryAddressText,
        deliveryLatitude: item.deliveryLat,
        deliveryLongitude: item.deliveryLng,
        estimatedShippingFee: item.fee,
        estimatedInsuranceFee: 2000,
        estimatedCodAmount: item.cod,
        pickupType: PickupType.PICKUP,
      },
      create: {
        orderCode: item.code,
        customerId: customer.id,
        serviceId: service?.id || '',
        status: OrderStatus.READY_FOR_PICKUP,
        originFacilityId: tangNhonPhuFac.id,
        destinationFacilityId: tangNhonPhuFac.id, // Cùng Bưu cục cấp 3 Tăng Nhơn Phú
        pickupAddressText: item.pickupAddressText,
        pickupLatitude: item.pickupLat,
        pickupLongitude: item.pickupLng,
        receiverName: item.receiverName,
        receiverPhone: item.receiverPhone,
        deliveryAddressText: item.deliveryAddressText,
        deliveryLatitude: item.deliveryLat,
        deliveryLongitude: item.deliveryLng,
        estimatedShippingFee: item.fee,
        estimatedInsuranceFee: 2000,
        estimatedCodAmount: item.cod,
        pickupType: PickupType.PICKUP,
      },
    });

    const pkgCode = `${item.code}-PKG-01`;
    await prisma.package.upsert({
      where: { packageCode: pkgCode },
      update: {
        orderId: order.id,
        description: item.pkgDesc,
        currentFacilityId: tangNhonPhuFac.id,
        currentZoneId: null,
        weight: item.weight,
        length: 20,
        width: 15,
        height: 10,
        volume: 0.003,
      },
      create: {
        packageCode: pkgCode,
        orderId: order.id,
        description: item.pkgDesc,
        currentFacilityId: tangNhonPhuFac.id,
        weight: item.weight,
        length: 20,
        width: 15,
        height: 10,
        volume: 0.003,
      },
    });

    await prisma.orderPayment.upsert({
      where: { orderId: order.id },
      update: {
        finalShippingFee: item.fee,
        finalInsuranceFee: 2000,
        finalCodAmount: item.cod,
        actualCodCollected: null,
        codCollectedAt: null,
        codCollectionNote: null,
        codCollectedByDriverId: null,
        remittanceId: null,
        actualShippingCollected: null,
        shippingCollectedAt: null,
        shippingCollectionNote: null,
        shippingCollectedByDriverId: null,
        shippingRemittanceId: null,
        shopSettlementId: null,
        feePayer: FeePayer.SENDER,
        shippingPaymentTiming: ShippingPaymentTiming.PREPAID,
        paymentMethod: PaymentMethod.COD,
        paymentStatus: PaymentStatus.UNPAID,
        shippingPaymentStatus: PaymentStatus.UNPAID,
        codCollectionStatus: CodCollectionStatus.NOT_APPLICABLE,
        shippingCollectionStatus: CodCollectionStatus.NOT_APPLICABLE,
        shopSettlementStatus: CodShopSettlementStatus.UNSETTLED,
      },
      create: {
        orderId: order.id,
        finalShippingFee: item.fee,
        finalInsuranceFee: 2000,
        finalCodAmount: item.cod,
        feePayer: FeePayer.SENDER,
        paymentMethod: PaymentMethod.COD,
        paymentStatus: PaymentStatus.UNPAID,
      },
    });

    await prisma.orderStatusHistory.createMany({
      data: [
        {
          orderId: order.id,
          status: OrderStatus.CREATED,
          reason: `Đơn hàng khởi tạo tại ${item.pickupName} (${item.pickupAddressText})`,
          createdAt: new Date(baseTime.getTime() - 1000 * 60 * 20),
        },
        {
          orderId: order.id,
          status: OrderStatus.READY_FOR_PICKUP,
          reason: 'Đang chờ Shipper Bưu cục Tăng Nhơn Phú (FAC-TD-TANGNHONPHU) đến lấy hàng',
          createdAt: new Date(baseTime.getTime() - 1000 * 60 * 10),
        },
      ],
    });

    console.log(
      `  + [${item.code}] Lấy: ${item.pickupAddressText} ➔ Giao: ${item.deliveryAddressText} (${item.receiverName})`
    );
  }

  console.log(
    '\n✅ Đã nạp thành công 5 đơn hàng (5 điểm lấy / 5 điểm giao nội bộ Bưu cục Tăng Nhơn Phú - FAC-TD-TANGNHONPHU)!'
  );
  console.log('👉 Đăng nhập Kho Web: stf_tangnhonphu_1 / SlpTest@2026 | Shipper App: shp_tangnhonphu_1 / SlpTest@2026');
}

seedCase1FiveStopsTestOrders()
  .catch((e) => {
    console.error('❌ Lỗi khi nạp bộ 5 đơn Tăng Nhơn Phú:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
