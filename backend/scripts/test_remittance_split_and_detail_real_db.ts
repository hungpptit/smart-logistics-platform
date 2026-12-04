import dotenv from 'dotenv';
import {
  CodCollectionStatus,
  FeePayer,
  OrderStatus,
  PaymentMethod,
  PickupType,
  Prisma,
  RouteStatus,
  RouteStopStatus,
  RouteStopType,
  ShippingPaymentTiming,
} from '@prisma/client';
import { prisma } from '../src/config/prisma';
import { OrderService } from '../src/services/order.service';
import { CodService } from '../src/services/cod.service';
import { ForbiddenException } from '../src/middlewares/error.middleware';

dotenv.config();

function assertSafeTestDatabaseUrl(): { host: string; dbName: string } {
  const rawUrl = process.env.DATABASE_URL;
  if (!rawUrl) throw new Error('[SAFETY BLOCK] Thiếu DATABASE_URL');
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.toLowerCase();
  const dbName = parsed.pathname.replace(/^\//, '').toLowerCase();
  const fullLower = rawUrl.toLowerCase();
  const forbidden = [
    'prod',
    'production',
    'staging',
    'live',
    'supabase',
    'amazonaws',
    'neon.tech',
    'railway.app',
  ];
  if (forbidden.some((kw) => fullLower.includes(kw))) {
    throw new Error(`[SAFETY BLOCK] Từ chối chạy trên môi trường ${host}/${dbName}`);
  }
  const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  const isTest = dbName.includes('test') || dbName.includes('local') || dbName.includes('dev');
  if (!isLocal && !isTest) {
    throw new Error(`[SAFETY BLOCK] Từ chối chạy trên DB ${host}/${dbName}`);
  }
  return { host, dbName };
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
}

async function expectThrows(
  fn: () => Promise<any>,
  ErrorClass: new (...args: any[]) => Error,
  label: string
): Promise<void> {
  try {
    await fn();
    throw new Error(`Kỳ vọng ném ${ErrorClass.name} cho [${label}] nhưng lại thành công`);
  } catch (err: any) {
    if (!(err instanceof ErrorClass)) {
      throw new Error(
        `[${label}] Kỳ vọng ${ErrorClass.name}, nhận được ${err?.constructor?.name || err?.name}: ${err?.message}`
      );
    }
  }
}

async function main() {
  const { host, dbName } = assertSafeTestDatabaseUrl();
  console.log(`🧪 [Remittance Split & Detail Real DB Suite] host=${host}, db=${dbName}`);

  const orderService = new OrderService();
  const codService = new CodService();
  const runTag = `RMSD_${Date.now().toString().slice(-6)}`;

  const createdIds = {
    facilityIds: [] as string[],
    userIds: [] as string[],
    staffIds: [] as string[],
    customerIds: [] as string[],
    addressIds: [] as string[],
    vehicleIds: [] as string[],
    assignmentIds: [] as string[],
    routeIds: [] as string[],
    routeStopIds: [] as string[],
    remittanceIds: [] as string[],
    orderIds: [] as string[],
    orderPaymentIds: [] as string[],
  };

  try {
    const [shipperRole, staffRole, custRole, serviceRow, facType, vehicleTypes] = await Promise.all([
      prisma.role.findFirstOrThrow({ where: { roleCode: 'SHIPPER' } }),
      prisma.role.findFirstOrThrow({ where: { roleCode: 'STAFF' } }),
      prisma.role.findFirstOrThrow({ where: { roleCode: 'CUSTOMER' } }),
      prisma.service.findFirstOrThrow({ where: { serviceCode: 'STANDARD' } }),
      prisma.facilityType.findFirstOrThrow(),
      prisma.vehicleType.findMany({ take: 1 }),
    ]);

    const facAddr = await prisma.address.create({
      data: { addressLine1: `Fac ${runTag}`, latitude: 10.84, longitude: 106.78 },
    });
    const pickupAddr = await prisma.address.create({
      data: { addressLine1: `Pickup ${runTag}`, latitude: 10.841, longitude: 106.781 },
    });
    const deliveryAddr = await prisma.address.create({
      data: { addressLine1: `Delivery ${runTag}`, latitude: 10.775, longitude: 106.705 },
    });
    createdIds.addressIds.push(facAddr.id, pickupAddr.id, deliveryAddr.id);

    const facility = await prisma.facility.create({
      data: {
        facilityCode: `FAC-${runTag}`,
        facilityName: `Bưu cục Test ${runTag}`,
        facilityTypeId: facType.id,
        addressId: facAddr.id,
        operatingStatus: 'ACTIVE',
        openedAt: new Date(),
      },
    });
    createdIds.facilityIds.push(facility.id);

    const createActor = async (suffix: string, roleId: string, roleCode: string, assignFac = true) => {
      const user = await prisma.user.create({
        data: {
          username: `u_${runTag}_${suffix}`.toLowerCase(),
          passwordHash: 'test-hash',
          status: 'ACTIVE',
          roleId,
        },
      });
      createdIds.userIds.push(user.id);

      let staff = null as any;
      if (roleCode !== 'CUSTOMER') {
        staff = await prisma.staff.create({
          data: {
            userId: user.id,
            employeeCode: `EMP-${runTag}-${suffix}`,
            fullName: `Nhân sự ${suffix}`,
            phone: `09${Math.floor(10000000 + Math.random() * 89999999)}`,
            assignedFacilityId: assignFac ? facility.id : null,
            position: roleCode === 'SHIPPER' ? 'DRIVER' : 'WAREHOUSE_STAFF',
          },
        });
        createdIds.staffIds.push(staff.id);
      }

      return {
        user,
        staff,
        payload: {
          id: user.id,
          username: user.username,
          email: `${user.username}@test.local`,
          roles: [roleCode],
          permissions: [],
        },
      };
    };

    const staffActor = await createActor('stf', staffRole.id, 'STAFF');
    const driverA = await createActor('drvA', shipperRole.id, 'SHIPPER');
    const driverB = await createActor('drvB', shipperRole.id, 'SHIPPER');
    const senderActor = await createActor('cust', custRole.id, 'CUSTOMER', false);

    const customer = await prisma.customer.create({
      data: {
        userId: senderActor.user.id,
        customerCode: `CUS-${runTag}`,
        customerType: 'INDIVIDUAL',
        fullName: 'Khách gửi test',
      },
    });
    createdIds.customerIds.push(customer.id);

    const makeRouteForDriver = async (suffix: string, driverStaffId: string) => {
      const vehicle = await prisma.vehicle.create({
        data: {
          vehicleCode: `VEH-${runTag}-${suffix}`,
          plateNumber: `59T-${runTag.slice(-4)}-${suffix}`,
          vehicleTypeId: vehicleTypes[0].id,
          assignedFacilityId: facility.id,
          maxWeight: 500,
          maxVolume: 5,
          operatingStatus: 'ACTIVE',
        },
      });
      createdIds.vehicleIds.push(vehicle.id);

      const assignment = await prisma.driverVehicleAssignment.create({
        data: {
          driverId: driverStaffId,
          vehicleId: vehicle.id,
          assignedFrom: new Date(),
          isActive: true,
        },
      });
      createdIds.assignmentIds.push(assignment.id);

      const route = await prisma.route.create({
        data: {
          routeCode: `RT-${runTag}-${suffix}`,
          startFacilityId: facility.id,
          driverVehicleAssignmentId: assignment.id,
          status: RouteStatus.IN_PROGRESS,
        },
      });
      createdIds.routeIds.push(route.id);
      return route;
    };

    const routeA = await makeRouteForDriver('A', driverA.staff.id);
    const routeB = await makeRouteForDriver('B', driverB.staff.id);

    // =========================================================================
    // CASE 1: 1 tài xế nộp gộp 2 đơn (350.000đ COD + 41.750đ Cước = 391.750đ)
    // Khớp đúng kịch bản ảnh 391.750 đ để xác minh list + detail Web/Mobile
    // =========================================================================
    const ord1 = await prisma.order.create({
      data: {
        orderCode: `ORD-${runTag}-1`,
        customerId: customer.id,
        serviceId: serviceRow.id,
        originFacilityId: facility.id,
        destinationFacilityId: facility.id,
        pickupAddressId: pickupAddr.id,
        deliveryAddressId: deliveryAddr.id,
        pickupAddressText: '10 Võ Văn Ngân',
        pickupLatitude: 10.841,
        pickupLongitude: 106.781,
        deliveryLatitude: 10.775,
        deliveryLongitude: 106.705,
        receiverName: 'Trần Văn Bảo',
        receiverPhone: '0912345002',
        deliveryAddressText: '20 Lê Văn Việt',
        pickupType: PickupType.PICKUP,
        estimatedCodAmount: 200000,
        estimatedShippingFee: 40750,
        estimatedInsuranceFee: 1000,
        status: OrderStatus.DELIVERED,
      },
    });
    const ord2 = await prisma.order.create({
      data: {
        orderCode: `ORD-${runTag}-2`,
        customerId: customer.id,
        serviceId: serviceRow.id,
        originFacilityId: facility.id,
        destinationFacilityId: facility.id,
        pickupAddressId: pickupAddr.id,
        deliveryAddressId: deliveryAddr.id,
        pickupAddressText: '10 Võ Văn Ngân',
        pickupLatitude: 10.841,
        pickupLongitude: 106.781,
        deliveryLatitude: 10.775,
        deliveryLongitude: 106.705,
        receiverName: 'Nguyễn Minh Anh',
        receiverPhone: '0912345001',
        deliveryAddressText: '22 Lê Văn Việt',
        pickupType: PickupType.PICKUP,
        estimatedCodAmount: 150000,
        estimatedShippingFee: 30000,
        estimatedInsuranceFee: 0,
        status: OrderStatus.DELIVERED,
      },
    });
    createdIds.orderIds.push(ord1.id, ord2.id);

    const pay1 = await prisma.orderPayment.create({
      data: {
        orderId: ord1.id,
        feePayer: FeePayer.RECEIVER,
        shippingPaymentTiming: ShippingPaymentTiming.ON_DELIVERY,
        paymentMethod: PaymentMethod.CASH,
        finalShippingFee: 40750,
        finalInsuranceFee: 1000,
        finalCodAmount: 200000,
        actualCodCollected: 200000,
        codCollectionStatus: CodCollectionStatus.COLLECTED,
        codCollectedByDriverId: driverA.staff.id,
        codCollectionNote: 'Thu tiền mặt COD tại điểm giao',
        actualShippingCollected: 41750,
        shippingCollectionStatus: CodCollectionStatus.COLLECTED,
        shippingCollectedByDriverId: driverA.staff.id,
        shippingCollectionNote: 'Thu cước người nhận tại điểm giao',
      },
    });
    const pay2 = await prisma.orderPayment.create({
      data: {
        orderId: ord2.id,
        feePayer: FeePayer.SENDER,
        shippingPaymentTiming: ShippingPaymentTiming.PREPAID,
        paymentMethod: PaymentMethod.CASH,
        finalShippingFee: 30000,
        finalInsuranceFee: 0,
        shippingPaymentStatus: 'PAID',
        finalCodAmount: 150000,
        actualCodCollected: 150000,
        codCollectionStatus: CodCollectionStatus.COLLECTED,
        codCollectedByDriverId: driverA.staff.id,
        codCollectionNote: 'Thu tiền mặt COD tại điểm giao',
      },
    });
    createdIds.orderPaymentIds.push(pay1.id, pay2.id);

    const remCombined = await codService.createRemittance(driverA.user.id, {
      orderIds: [ord1.id, ord2.id],
      note: 'Phiếu nộp gộp COD + Cước',
    });
    createdIds.remittanceIds.push(remCombined!.remittance.id);

    assert(
      new Prisma.Decimal(remCombined!.remittance.expectedAmount).toNumber() === 391750,
      'CASE 1 expectedAmount phải là 391.750đ'
    );

    const listForDriverA = await codService.getRemittances(driverA.payload, { page: 1, limit: 20 });
    const listItem1 = listForDriverA.remittances.find((r) => r.id === remCombined!.remittance.id);
    assert(listItem1, 'Phải tìm thấy phiếu gộp trong danh sách');
    assert(listItem1.ordersCount === 2, `CASE 1 ordersCount phải bằng 2, nhận ${listItem1.ordersCount}`);
    assert(Number(listItem1.codAmount) === 350000, `CASE 1 codAmount phải là 350000, nhận ${listItem1.codAmount}`);
    assert(Number(listItem1.shippingAmount) === 41750, `CASE 1 shippingAmount phải là 41750, nhận ${listItem1.shippingAmount}`);
    assert(Number(listItem1.expectedAmount) === 391750, 'CASE 1 expectedAmount phải là 391750');

    const detailCombined = await codService.getRemittanceById(staffActor.payload, remCombined!.remittance.id);
    assert(Number(detailCombined.codAmount) === 350000, 'Chi tiết phiếu phải có tổng COD 350000');
    assert(Number(detailCombined.shippingAmount) === 41750, 'Chi tiết phiếu phải có tổng Cước 41750');
    const detailOrd1 = detailCombined.orders.find((o) => o.orderId === ord1.id)!;
    const detailOrd2 = detailCombined.orders.find((o) => o.orderId === ord2.id)!;
    assert(
      detailOrd1.includesCod &&
        detailOrd1.includesShipping &&
        Number(detailOrd1.codAmount) === 200000 &&
        Number(detailOrd1.shippingAmount) === 41750 &&
        Number(detailOrd1.amount) === 241750,
      'ORD-1 phải tách rõ COD=200000, Cước=41750, Tổng=241750'
    );
    assert(
      detailOrd2.includesCod &&
        !detailOrd2.includesShipping &&
        Number(detailOrd2.codAmount) === 150000 &&
        Number(detailOrd2.shippingAmount) === 0 &&
        detailOrd2.shippingCollectionNote === null,
      'ORD-2 chỉ nộp COD 150000, không có Cước'
    );

    console.log('✅ [CASE 1] Phiếu gộp COD + Cước (350.000đ + 41.750đ = 391.750đ, 2 đơn) khớp 100%!');

    // =========================================================================
    // CASE 2: Tách 2 tài xế trên CÙNG 1 ĐƠN (Driver A thu Cước 41.750đ, Driver B thu COD 200.000đ)
    // Xác minh tuyệt đối KHÔNG lộn / KHÔNG lộ chéo khoản thu hoặc ghi chú giữa 2 tài xế
    // =========================================================================
    const ordSplit = await prisma.order.create({
      data: {
        orderCode: `ORD-${runTag}-SPLIT`,
        customerId: customer.id,
        serviceId: serviceRow.id,
        originFacilityId: facility.id,
        destinationFacilityId: facility.id,
        pickupAddressId: pickupAddr.id,
        deliveryAddressId: deliveryAddr.id,
        pickupAddressText: '12 Võ Văn Ngân',
        pickupLatitude: 10.841,
        pickupLongitude: 106.781,
        deliveryLatitude: 10.775,
        deliveryLongitude: 106.705,
        receiverName: 'Khách Split',
        receiverPhone: '0909888666',
        deliveryAddressText: '88 Nguyễn Trãi',
        pickupType: PickupType.PICKUP,
        estimatedCodAmount: 200000,
        estimatedShippingFee: 40750,
        estimatedInsuranceFee: 1000,
        status: OrderStatus.PICKING,
      },
    });
    createdIds.orderIds.push(ordSplit.id);

    const paySplit = await prisma.orderPayment.create({
      data: {
        orderId: ordSplit.id,
        feePayer: FeePayer.SENDER,
        shippingPaymentTiming: ShippingPaymentTiming.ON_PICKUP,
        paymentMethod: PaymentMethod.CASH,
        finalShippingFee: 40750,
        finalInsuranceFee: 1000,
        finalCodAmount: 200000,
        shippingCollectionStatus: CodCollectionStatus.PENDING_COLLECTION,
        codCollectionStatus: CodCollectionStatus.PENDING_COLLECTION,
      },
    });
    createdIds.orderPaymentIds.push(paySplit.id);

    const stopPickA = await prisma.routeStop.create({
      data: {
        routeId: routeA.id,
        orderId: ordSplit.id,
        stopType: RouteStopType.PICKUP,
        sequence: 1,
        addressSnapshot: '12 Võ Văn Ngân',
        latitude: 10.841,
        longitude: 106.781,
        status: RouteStopStatus.PENDING,
      },
    });
    createdIds.routeStopIds.push(stopPickA.id);

    // Driver A thu cước tiền mặt tại điểm lấy
    await orderService.updateStatus(
      ordSplit.id,
      {
        status: OrderStatus.PICKED_UP,
        actualShippingCollected: 41750,
        shippingCollectionNote: 'Driver A thu cuoc tai diem lay',
        requestId: `pick-split-${runTag}`,
      },
      driverA.user.id,
      ['SHIPPER']
    );

    const stopDelivB = await prisma.routeStop.create({
      data: {
        routeId: routeB.id,
        orderId: ordSplit.id,
        stopType: RouteStopType.DELIVERY,
        sequence: 1,
        addressSnapshot: '88 Nguyễn Trãi',
        latitude: 10.775,
        longitude: 106.705,
        status: RouteStopStatus.PENDING,
      },
    });
    createdIds.routeStopIds.push(stopDelivB.id);

    await orderService.updateStatus(
      ordSplit.id,
      { status: OrderStatus.OUT_FOR_DELIVERY },
      driverB.user.id,
      ['SHIPPER']
    );

    // Driver B thu COD tiền mặt tại điểm giao
    await orderService.updateStatus(
      ordSplit.id,
      {
        status: OrderStatus.DELIVERED,
        actualCodCollected: 200000,
        codCollectionNote: 'Driver B thu COD tai diem giao',
        requestId: `deliv-split-${runTag}`,
      },
      driverB.user.id,
      ['SHIPPER']
    );

    // Tạo 2 phiếu nộp tách biệt trên cùng 1 đơn
    const remSplitA = await codService.createRemittance(driverA.user.id, {
      orderIds: [ordSplit.id],
      note: 'Phiếu nộp cước của Driver A',
    });
    const remSplitB = await codService.createRemittance(driverB.user.id, {
      orderIds: [ordSplit.id],
      note: 'Phiếu nộp COD của Driver B',
    });
    createdIds.remittanceIds.push(remSplitA!.remittance.id, remSplitB!.remittance.id);

    // Kiểm tra danh sách phiếu không bị cộng lẫn khoản của tài xế khác
    const listStaff = await codService.getRemittances(staffActor.payload, { page: 1, limit: 20 });
    const rowListA = listStaff.remittances.find((r) => r.id === remSplitA!.remittance.id)!;
    const rowListB = listStaff.remittances.find((r) => r.id === remSplitB!.remittance.id)!;
    assert(
      rowListA.ordersCount === 1 &&
        Number(rowListA.codAmount) === 0 &&
        Number(rowListA.shippingAmount) === 41750 &&
        Number(rowListA.expectedAmount) === 41750,
      'Danh sách phiếu A chỉ hiện Cước=41750, COD=0'
    );
    assert(
      rowListB.ordersCount === 1 &&
        Number(rowListB.codAmount) === 200000 &&
        Number(rowListB.shippingAmount) === 0 &&
        Number(rowListB.expectedAmount) === 200000,
      'Danh sách phiếu B chỉ hiện COD=200000, Cước=0'
    );

    // Kiểm tra chi tiết phiếu của Driver A: TUYỆT ĐỐI không lộ COD 200k hay note của Driver B
    const detailAByStaff = await codService.getRemittanceById(staffActor.payload, remSplitA!.remittance.id);
    const detailAByDriver = await codService.getRemittanceById(driverA.payload, remSplitA!.remittance.id);
    for (const view of [detailAByStaff, detailAByDriver]) {
      assert(Number(view.codAmount) === 0 && Number(view.shippingAmount) === 41750, 'Tổng chi tiết phiếu A chỉ có cước 41750');
      const o = view.orders[0];
      assert(o.includesCod === false, 'Phiếu A không bao gồm COD');
      assert(Number(o.codAmount) === 0, 'Phiếu A codAmount phải là 0');
      assert(Number(o.expectedCodAmount) === 0, 'Phiếu A expectedCodAmount phải là 0 (không lộ COD gốc 200k của B)');
      assert(Number(o.finalCodAmount) === 0, 'Phiếu A finalCodAmount phải là 0');
      assert(o.actualCodCollected === null, 'Phiếu A actualCodCollected phải null');
      assert(o.codCollectionNote === null, 'Phiếu A không được lộ codCollectionNote của Driver B');
      assert(o.codCollectionStatus === null, 'Phiếu A codCollectionStatus phải null');
      assert(o.includesShipping === true && Number(o.shippingAmount) === 41750, 'Phiếu A có đủ Cước 41750');
      assert(o.shippingCollectionNote === 'Driver A thu cuoc tai diem lay', 'Phiếu A giữ đúng note thu cước của A');
    }

    // Kiểm tra chi tiết phiếu của Driver B: TUYỆT ĐỐI không lộ Cước 41.750đ hay note của Driver A
    const detailBByStaff = await codService.getRemittanceById(staffActor.payload, remSplitB!.remittance.id);
    const detailBByDriver = await codService.getRemittanceById(driverB.payload, remSplitB!.remittance.id);
    for (const view of [detailBByStaff, detailBByDriver]) {
      assert(Number(view.codAmount) === 200000 && Number(view.shippingAmount) === 0, 'Tổng chi tiết phiếu B chỉ có COD 200000');
      const o = view.orders[0];
      assert(o.includesShipping === false, 'Phiếu B không bao gồm Cước');
      assert(Number(o.shippingAmount) === 0, 'Phiếu B shippingAmount phải là 0');
      assert(Number(o.expectedShippingAmount) === 0, 'Phiếu B expectedShippingAmount phải là 0 (không lộ Cước của A)');
      assert(Number(o.finalShippingFee) === 0, 'Phiếu B finalShippingFee phải là 0');
      assert(o.actualShippingCollected === null, 'Phiếu B actualShippingCollected phải null');
      assert(o.shippingCollectionNote === null, 'Phiếu B không được lộ shippingCollectionNote của Driver A');
      assert(o.shippingCollectionStatus === null, 'Phiếu B shippingCollectionStatus phải null');
      assert(o.includesCod === true && Number(o.codAmount) === 200000, 'Phiếu B có đủ COD 200000');
      assert(o.codCollectionNote === 'Driver B thu COD tai diem giao', 'Phiếu B giữ đúng note thu COD của B');
    }

    // Chặn tài xế xem trộm phiếu của tài xế khác
    await expectThrows(
      () => codService.getRemittanceById(driverA.payload, remSplitB!.remittance.id),
      ForbiddenException,
      'Driver A không được xem chi tiết phiếu của Driver B'
    );
    await expectThrows(
      () => codService.getRemittanceById(driverB.payload, remSplitA!.remittance.id),
      ForbiddenException,
      'Driver B không được xem chi tiết phiếu của Driver A'
    );

    // Từ chối phiếu A rồi thử đổi OrderPayment -> Snapshot trong getRemittanceById(remA) KHÔNG ĐƯỢC LỆCH
    await codService.rejectRemittance(staffActor.payload, remSplitA!.remittance.id, {
      rejectReason: 'Test kiểm tra bất biến snapshot khi bị từ chối',
    });
    await prisma.orderPayment.update({
      where: { id: paySplit.id },
      data: { actualShippingCollected: 45000, shippingCollectionNote: 'Số tiền sửa sau khi bị từ chối' },
    });
    const detailAAfterReject = await codService.getRemittanceById(staffActor.payload, remSplitA!.remittance.id);
    assert(
      Number(detailAAfterReject.orders[0].shippingAmount) === 41750 &&
        Number(detailAAfterReject.orders[0].actualShippingCollected) === 41750 &&
        Number(detailAAfterReject.orders[0].codAmount) === 0,
      'Phiếu đã REJECTED vẫn phải giữ nguyên snapshot cước 41750đ lúc lập phiếu, không nhảy sang 45000đ hay lộ COD 200k'
    );

    console.log('✅ [CASE 2] Tách 2 tài xế (A thu Cước, B thu COD) & REJECTED snapshot: 0% lộn/lộ chéo khoản thu!');
    console.log('\n🎉 REMITTANCE SPLIT & DETAIL REAL DB SUITE PASSED: 2/2 CASE 100%!');
  } finally {
    await prisma.$transaction(async (tx) => {
      if (createdIds.remittanceIds.length > 0) {
        await tx.codRemittanceItem.deleteMany({ where: { remittanceId: { in: createdIds.remittanceIds } } });
      }
      if (createdIds.orderPaymentIds.length > 0) {
        await tx.orderPaymentAudit.deleteMany({ where: { orderPaymentId: { in: createdIds.orderPaymentIds } } });
        await tx.paymentTransaction.deleteMany({ where: { orderPaymentId: { in: createdIds.orderPaymentIds } } });
        await tx.orderPayment.deleteMany({ where: { id: { in: createdIds.orderPaymentIds } } });
      }
      if (createdIds.remittanceIds.length > 0) {
        await tx.codRemittance.deleteMany({ where: { id: { in: createdIds.remittanceIds } } });
      }
      if (createdIds.routeStopIds.length > 0) {
        await tx.deliveryProof.deleteMany({ where: { routeStopId: { in: createdIds.routeStopIds } } });
        await tx.routeStop.deleteMany({ where: { id: { in: createdIds.routeStopIds } } });
      }
      if (createdIds.orderIds.length > 0) {
        await tx.orderStatusHistory.deleteMany({ where: { orderId: { in: createdIds.orderIds } } });
        await tx.order.deleteMany({ where: { id: { in: createdIds.orderIds } } });
      }
      if (createdIds.routeIds.length > 0) {
        await tx.route.deleteMany({ where: { id: { in: createdIds.routeIds } } });
      }
      if (createdIds.assignmentIds.length > 0) {
        await tx.driverVehicleAssignment.deleteMany({ where: { id: { in: createdIds.assignmentIds } } });
      }
      if (createdIds.vehicleIds.length > 0) {
        await tx.vehicle.deleteMany({ where: { id: { in: createdIds.vehicleIds } } });
      }
      if (createdIds.staffIds.length > 0) {
        await tx.staff.deleteMany({ where: { id: { in: createdIds.staffIds } } });
      }
      if (createdIds.customerIds.length > 0) {
        await tx.customer.deleteMany({ where: { id: { in: createdIds.customerIds } } });
      }
      if (createdIds.facilityIds.length > 0) {
        await tx.facility.deleteMany({ where: { id: { in: createdIds.facilityIds } } });
      }
      if (createdIds.addressIds.length > 0) {
        await tx.address.deleteMany({ where: { id: { in: createdIds.addressIds } } });
      }
      if (createdIds.userIds.length > 0) {
        await tx.user.deleteMany({ where: { id: { in: createdIds.userIds } } });
      }
    });
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('❌ Test remittance split & detail thất bại:', err);
  process.exit(1);
});
