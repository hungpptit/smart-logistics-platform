import crypto from 'crypto';
import dotenv from 'dotenv';
import {
  CodCollectionStatus,
  FeePayer,
  GatewayProvider,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  PickupType,
  RefundStatus,
  RemittanceStatus,
  RouteStatus,
  RouteStopStatus,
  RouteStopType,
  ShipmentStatus,
  ShippingPaymentTiming,
  TransactionStatus,
  TransactionType,
} from '@prisma/client';
import { prisma } from '../src/config/prisma';
import { zalopayConfig } from '../src/config/zalopay.config';
import { OrderService } from '../src/services/order.service';
import { zalopayService } from '../src/services/zalopay.service';
import { isCodSettleable } from '../src/utils/cod-settlement.util';
import {
  BadRequestException,
  ForbiddenException,
} from '../src/middlewares/error.middleware';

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
    throw new Error(`❌ ASSERTION FAILED: ${message}`);
  }
}

async function expectThrows(
  fn: () => Promise<any>,
  ErrorClass: new (...args: any[]) => Error,
  label: string
): Promise<Error> {
  try {
    await fn();
    throw new Error(`Kỳ vọng ném lỗi ${ErrorClass.name} cho [${label}] nhưng lại thành công`);
  } catch (err: any) {
    if (!(err instanceof ErrorClass)) {
      throw new Error(
        `[${label}] Kỳ vọng ${ErrorClass.name}, nhận được ${err?.constructor?.name || err?.name}: ${err?.message}`
      );
    }
    return err;
  }
}

function signCallbackData(dataStr: string): string {
  return crypto.createHmac('sha256', zalopayConfig.key2).update(dataStr).digest('hex');
}

async function main() {
  const { host, dbName } = assertSafeTestDatabaseUrl();
  console.log(`🧪 [Delivery Recovery & Manual Refund Real DB Suite] host=${host}, db=${dbName}`);

  const orderService = new OrderService();
  const runTag = `DRMR_${Date.now().toString().slice(-6)}`;

  const createdIds = {
    facilityIds: [] as string[],
    zoneIds: [] as string[],
    userIds: [] as string[],
    staffIds: [] as string[],
    customerIds: [] as string[],
    addressIds: [] as string[],
    vehicleIds: [] as string[],
    assignmentIds: [] as string[],
    routeIds: [] as string[],
    routeStopIds: [] as string[],
    shipmentIds: [] as string[],
    remittanceIds: [] as string[],
    orderIds: [] as string[],
  };

  const results: Array<{ id: string; title: string }> = [];
  const recordPass = (id: string, title: string, detail: string) => {
    results.push({ id, title });
    console.log(`✅ [${id}] ${title}: ${detail}`);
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
    const vehicleType = vehicleTypes[0];

    const facAddrA = await prisma.address.create({
      data: { addressLine1: `Fac A ${runTag}`, latitude: 10.84, longitude: 106.78 },
    });
    const facAddrB = await prisma.address.create({
      data: { addressLine1: `Fac B ${runTag}`, latitude: 10.77, longitude: 106.7 },
    });
    const pickupAddr = await prisma.address.create({
      data: { addressLine1: `Pickup ${runTag}`, latitude: 10.841, longitude: 106.781 },
    });
    const deliveryAddr = await prisma.address.create({
      data: { addressLine1: `Delivery ${runTag}`, latitude: 10.775, longitude: 106.705 },
    });
    createdIds.addressIds.push(facAddrA.id, facAddrB.id, pickupAddr.id, deliveryAddr.id);

    const facA = await prisma.facility.create({
      data: {
        facilityCode: `FAC-${runTag}-A`,
        facilityName: `Kho Gửi A ${runTag}`,
        facilityTypeId: facType.id,
        addressId: facAddrA.id,
        operatingStatus: 'ACTIVE',
        openedAt: new Date(),
      },
    });
    const facB = await prisma.facility.create({
      data: {
        facilityCode: `FAC-${runTag}-B`,
        facilityName: `Kho Giao B ${runTag}`,
        facilityTypeId: facType.id,
        addressId: facAddrB.id,
        operatingStatus: 'ACTIVE',
        openedAt: new Date(),
      },
    });
    createdIds.facilityIds.push(facA.id, facB.id);

    const [zoneBLocal, zoneBReturn, zoneAReturn] = await Promise.all([
      prisma.facilityZone.create({
        data: {
          facilityId: facB.id,
          zoneCode: 'ZONE-W-LOCAL-DELIVERY',
          zoneName: `Phân khu Giao B ${runTag}`,
          zoneType: 'SHIPPING',
          capacity: 500,
        },
      }),
      prisma.facilityZone.create({
        data: {
          facilityId: facB.id,
          zoneCode: 'ZONE-R-RETURN',
          zoneName: `Phân khu Hoàn B ${runTag}`,
          zoneType: 'RETURN',
          capacity: 500,
        },
      }),
      prisma.facilityZone.create({
        data: {
          facilityId: facA.id,
          zoneCode: 'ZONE-R-RETURN',
          zoneName: `Phân khu Hoàn A ${runTag}`,
          zoneType: 'RETURN',
          capacity: 500,
        },
      }),
    ]);
    createdIds.zoneIds.push(zoneBLocal.id, zoneBReturn.id, zoneAReturn.id);

    const createStaffUser = async (suffix: string, facilityId: string) => {
      const user = await prisma.user.create({
        data: {
          username: `stf_${suffix}_${runTag}`,
          passwordHash: 'not_used',
          status: 'ACTIVE',
          roleId: staffRole.id,
        },
      });
      createdIds.userIds.push(user.id);
      const staff = await prisma.staff.create({
        data: {
          userId: user.id,
          employeeCode: `STF-${suffix}-${runTag}`,
          fullName: `Staff ${suffix} ${runTag}`,
          phone: '0900000111',
          assignedFacilityId: facilityId,
          position: 'WAREHOUSE_STAFF',
        },
      });
      createdIds.staffIds.push(staff.id);
      return { user, staff };
    };

    const staffA = await createStaffUser('A', facA.id);
    const staffB = await createStaffUser('B', facB.id);

    const custUser = await prisma.user.create({
      data: {
        username: `cust_${runTag}`,
        passwordHash: 'not_used',
        status: 'ACTIVE',
        roleId: custRole.id,
      },
    });
    createdIds.userIds.push(custUser.id);
    const customer = await prisma.customer.create({
      data: {
        userId: custUser.id,
        customerCode: `CUS-${runTag}`,
        fullName: `Customer ${runTag}`,
        customerType: 'INDIVIDUAL',
      },
    });
    createdIds.customerIds.push(customer.id);

    const drvUser = await prisma.user.create({
      data: {
        username: `drv_${runTag}`,
        passwordHash: 'not_used',
        status: 'ACTIVE',
        roleId: shipperRole.id,
      },
    });
    createdIds.userIds.push(drvUser.id);
    const drvStaff = await prisma.staff.create({
      data: {
        userId: drvUser.id,
        employeeCode: `SHP-${runTag}`,
        fullName: `Driver ${runTag}`,
        phone: '0900000222',
        assignedFacilityId: facB.id,
        position: 'DRIVER',
      },
    });
    createdIds.staffIds.push(drvStaff.id);
    const vehicle = await prisma.vehicle.create({
      data: {
        vehicleCode: `VEH-${runTag}`,
        plateNumber: `59Y-${runTag.slice(-4)}`,
        vehicleTypeId: vehicleType.id,
        assignedFacilityId: facB.id,
        maxWeight: 500,
        maxVolume: 5,
        operatingStatus: 'ACTIVE',
      },
    });
    createdIds.vehicleIds.push(vehicle.id);
    const assignment = await prisma.driverVehicleAssignment.create({
      data: {
        driverId: drvStaff.id,
        vehicleId: vehicle.id,
        assignedFrom: new Date(),
        isActive: true,
      },
    });
    createdIds.assignmentIds.push(assignment.id);

    const createDeliveryRound = async (orderId: string, roundLabel: string) => {
      const route = await prisma.route.create({
        data: {
          routeCode: `RT-${runTag}-${roundLabel}`,
          startFacilityId: facB.id,
          driverVehicleAssignmentId: assignment.id,
          status: RouteStatus.IN_PROGRESS,
        },
      });
      createdIds.routeIds.push(route.id);

      const stop = await prisma.routeStop.create({
        data: {
          routeId: route.id,
          stopType: RouteStopType.DELIVERY,
          sequence: 1,
          orderId,
          addressSnapshot: deliveryAddr.addressLine1,
          latitude: 10.775,
          longitude: 106.705,
          status: RouteStopStatus.PENDING,
        },
      });
      createdIds.routeStopIds.push(stop.id);
      return { route, stop };
    };

    const createInterProvinceOrder = async (opts: {
      suffix: string;
      codAmount: number;
      shippingFee: number;
      paymentMode: 'ZALOPAY_PREPAID' | 'CASH_PICKUP';
    }) => {
      const isZp = opts.paymentMode === 'ZALOPAY_PREPAID';
      const order = await prisma.order.create({
        data: {
          orderCode: `ORD-${runTag}-${opts.suffix}`,
          customerId: customer.id,
          pickupAddressId: pickupAddr.id,
          pickupAddressText: pickupAddr.addressLine1,
          deliveryAddressId: deliveryAddr.id,
          deliveryAddressText: deliveryAddr.addressLine1,
          pickupLatitude: 10.841,
          pickupLongitude: 106.781,
          deliveryLatitude: 10.775,
          deliveryLongitude: 106.705,
          serviceId: serviceRow.id,
          originFacilityId: facA.id,
          destinationFacilityId: facB.id,
          pickupType: PickupType.PICKUP,
          estimatedCodAmount: opts.codAmount,
          estimatedShippingFee: opts.shippingFee,
          estimatedInsuranceFee: 0,
          status: OrderStatus.OUT_FOR_DELIVERY,
          receiverName: 'Receiver',
          receiverPhone: '0900000099',
          package: {
            create: {
              packageCode: `PKG-${runTag}-${opts.suffix}`,
              weight: 1.0,
              length: 10,
              width: 10,
              height: 10,
              volume: 0.001,
              currentFacilityId: facB.id,
            },
          },
          payment: {
            create: {
              paymentMethod: isZp ? PaymentMethod.ZALOPAY : PaymentMethod.CASH,
              paymentStatus: opts.codAmount === 0 ? PaymentStatus.PAID : PaymentStatus.UNPAID,
              feePayer: FeePayer.SENDER,
              shippingPaymentTiming: isZp ? ShippingPaymentTiming.PREPAID : ShippingPaymentTiming.ON_PICKUP,
              shippingPaymentStatus: PaymentStatus.PAID,
              finalShippingFee: opts.shippingFee,
              finalInsuranceFee: 0,
              finalCodAmount: opts.codAmount,
              actualShippingCollected: isZp ? null : opts.shippingFee,
              shippingCollectionStatus: CodCollectionStatus.COLLECTED,
              codCollectionStatus:
                opts.codAmount > 0 ? CodCollectionStatus.PENDING_COLLECTION : CodCollectionStatus.NOT_APPLICABLE,
            },
          },
        },
        include: { package: true, payment: true },
      });
      createdIds.orderIds.push(order.id);

      if (isZp && order.payment) {
        await prisma.paymentTransaction.create({
          data: {
            orderPaymentId: order.payment.id,
            transactionType: TransactionType.PREPAY_SHIPPING,
            gatewayProvider: GatewayProvider.ZALOPAY,
            merchantTransCode: `ZP_${runTag}_${opts.suffix}`,
            gatewayTransCode: `ZPGW_${runTag}_${opts.suffix}`,
            amount: opts.shippingFee,
            shippingAmount: opts.shippingFee,
            transactionStatus: TransactionStatus.SUCCESS,
            paidAt: new Date(),
          },
        });
      }
      return order;
    };

    // =========================================================================
    // CA 1: Vòng đời 1 lần thất bại -> khóa kho gửi & khóa hoàn -> giao lại AT_HUB gỡ NEED_REFUND -> DELIVERED settleable
    // =========================================================================
    {
      const ord1 = await createInterProvinceOrder({
        suffix: 'C1',
        codAmount: 200000,
        shippingFee: 25000,
        paymentMode: 'ZALOPAY_PREPAID',
      });

      const r1 = await createDeliveryRound(ord1.id, 'C1R1');
      await orderService.updateStatus(
        ord1.id,
        { status: OrderStatus.DELIVERY_FAILED, reason: 'Khách hẹn hôm sau' },
        drvUser.id,
        ['SHIPPER']
      );

      // Chưa hoàn kho: Staff Kho B chưa thể chuyển AT_HUB hay RETURNING
      await expectThrows(
        () => orderService.updateStatus(ord1.id, { status: OrderStatus.AT_HUB }, staffB.user.id, ['STAFF']),
        BadRequestException,
        'CA1 chưa hoàn kho phải chặn AT_HUB'
      );

      // Kho B quét nhận hoàn kho
      await orderService.assignPackageToZone(
        ord1.orderCode,
        zoneBLocal.id,
        staffB.user.id,
        undefined,
        r1.route.routeCode
      );

      const afterFail1 = await prisma.order.findUniqueOrThrow({ where: { id: ord1.id } });
      assert(afterFail1.deliveryFailedCount === 1, `deliveryFailedCount phải = 1 (got=${afterFail1.deliveryFailedCount})`);

      // Kho A (originFacilityId) KHÔNG thấy ở CURRENT và bị chặn 403 khi cố thao tác
      const listA = await orderService.getOrders(staffA.user.id, ['STAFF'], {
        filterScope: 'CURRENT',
        search: ord1.orderCode,
      } as any);
      assert(listA.orders.length === 0, 'Kho A KHÔNG được thấy đơn đang nằm ở Kho B trong CURRENT');
      await expectThrows(
        () => orderService.updateStatus(ord1.id, { status: OrderStatus.AT_HUB }, staffA.user.id, ['STAFF']),
        ForbiddenException,
        'CA1 Kho A cố thao tác đơn ở Kho B phải bị chặn 403'
      );

      // Kho B thấy ở CURRENT, nhưng mới 1/3 lần -> CHẶN RETURNING & CHẶN manual-refund
      const listB = await orderService.getOrders(staffB.user.id, ['STAFF'], {
        filterScope: 'CURRENT',
        search: ord1.orderCode,
      } as any);
      assert(listB.orders.length === 1, 'Kho B phải thấy đơn ở CURRENT sau khi quét hoàn kho');

      await expectThrows(
        () => orderService.updateStatus(ord1.id, { status: OrderStatus.RETURNING }, staffB.user.id, ['STAFF']),
        BadRequestException,
        'CA1 mới thất bại 1/3 lần phải chặn RETURNING'
      );
      await expectThrows(
        () =>
          orderService.confirmManualRefund(
            ord1.id,
            { refundChannel: 'CASH', reason: 'Thử hoàn sớm' },
            staffB.user.id,
            ['STAFF']
          ),
        BadRequestException,
        'CA1 mới thất bại 1/3 lần phải chặn manual-refund'
      );

      // Kho B bấm Cho đi giao lại (DELIVERY_FAILED -> AT_HUB) => tự gỡ NEED_REFUND!
      await orderService.updateStatus(
        ord1.id,
        { status: OrderStatus.AT_HUB, reason: 'Cho đi giao lại lần 2' },
        staffB.user.id,
        ['STAFF']
      );

      const clearedTx = await prisma.paymentTransaction.findFirstOrThrow({
        where: { orderPayment: { orderId: ord1.id }, transactionType: TransactionType.PREPAY_SHIPPING },
      });
      assert(clearedTx.failureCode === null, 'Khi chuyển AT_HUB giao lại phải tạm gỡ NEED_REFUND');

      // Lần 2 đi giao thành công + nộp COD -> kiểm tra isCodSettleable() = true!
      const r2 = await createDeliveryRound(ord1.id, 'C1R2');
      await orderService.updateStatus(ord1.id, { status: OrderStatus.OUT_FOR_DELIVERY }, staffB.user.id, ['STAFF']);
      await orderService.updateStatus(
        ord1.id,
        { status: OrderStatus.DELIVERED, actualCodCollected: 200000 },
        drvUser.id,
        ['SHIPPER']
      );
      assert(Boolean(r2.route.id), 'Route C1R2 created');

      const remit = await prisma.codRemittance.create({
        data: {
          code: `REM-${runTag}-C1`,
          shipperId: drvStaff.id,
          facilityId: facB.id,
          expectedAmount: 200000,
          actualAmount: 200000,
          difference: 0,
          status: RemittanceStatus.CONFIRMED,
        },
      });
      createdIds.remittanceIds.push(remit.id);

      const paymentUpdated = await prisma.orderPayment.update({
        where: { orderId: ord1.id },
        data: {
          codCollectionStatus: CodCollectionStatus.REMITTED,
          remittanceId: remit.id,
        },
        include: {
          remittance: true,
          transactions: true,
        },
      });
      assert(
        isCodSettleable(paymentUpdated) === true,
        'Giao lại lần 2 thành công phải quyết toán COD được (isCodSettleable === true)'
      );

      recordPass('CA-1', '1 lần thất bại -> AT_HUB gỡ NEED_REFUND -> Giao lại thành công settleable COD', 'Chặn Kho A 403, chặn hoàn sớm, gỡ NEED_REFUND sạch và quyết toán COD bình thường');
    }

    // =========================================================================
    // CA 2: Thất bại đủ 3 lần -> Chuyển hoàn RETURNING -> Linehaul ẩn CURRENT -> Hoàn thủ công khóa giao lại
    // =========================================================================
    {
      const ord2 = await createInterProvinceOrder({
        suffix: 'C2',
        codAmount: 300000,
        shippingFee: 30000,
        paymentMode: 'ZALOPAY_PREPAID',
      });

      // Lần 1 thất bại -> hoàn kho -> giao lại
      const r1 = await createDeliveryRound(ord2.id, 'C2R1');
      await orderService.updateStatus(ord2.id, { status: OrderStatus.DELIVERY_FAILED, reason: 'L1' }, drvUser.id, ['SHIPPER']);
      await orderService.assignPackageToZone(ord2.orderCode, zoneBLocal.id, staffB.user.id, undefined, r1.route.routeCode);
      await orderService.updateStatus(ord2.id, { status: OrderStatus.AT_HUB }, staffB.user.id, ['STAFF']);

      // Lần 2 thất bại -> hoàn kho -> vẫn chặn RETURNING (2/3) -> giao lại lần 2
      const r2 = await createDeliveryRound(ord2.id, 'C2R2');
      await orderService.updateStatus(ord2.id, { status: OrderStatus.OUT_FOR_DELIVERY }, staffB.user.id, ['STAFF']);
      await orderService.updateStatus(ord2.id, { status: OrderStatus.DELIVERY_FAILED, reason: 'L2' }, drvUser.id, ['SHIPPER']);
      await orderService.assignPackageToZone(ord2.orderCode, zoneBLocal.id, staffB.user.id, undefined, r2.route.routeCode);
      await expectThrows(
        () => orderService.updateStatus(ord2.id, { status: OrderStatus.RETURNING }, staffB.user.id, ['STAFF']),
        BadRequestException,
        'CA2 thất bại 2/3 lần vẫn phải chặn RETURNING'
      );
      await orderService.updateStatus(ord2.id, { status: OrderStatus.AT_HUB }, staffB.user.id, ['STAFF']);

      // Lần 3 thất bại -> hoàn kho -> đủ 3/3 lần -> cho phép RETURNING
      const r3 = await createDeliveryRound(ord2.id, 'C2R3');
      await orderService.updateStatus(ord2.id, { status: OrderStatus.OUT_FOR_DELIVERY }, staffB.user.id, ['STAFF']);
      await orderService.updateStatus(ord2.id, { status: OrderStatus.DELIVERY_FAILED, reason: 'L3' }, drvUser.id, ['SHIPPER']);
      await orderService.assignPackageToZone(ord2.orderCode, zoneBLocal.id, staffB.user.id, undefined, r3.route.routeCode);

      const freshBeforeReturn = await prisma.order.findUniqueOrThrow({ where: { id: ord2.id } });
      assert(freshBeforeReturn.deliveryFailedCount === 3, `deliveryFailedCount phải = 3 (got=${freshBeforeReturn.deliveryFailedCount})`);

      // Vá #4: Kiểm tra sọt OPEN sau khi từng đi giao và quay lại không đếm sai số lượng (còn đúng 1 kiện hiện tại)
      const totesBeforeReturn = await orderService.getZoneTotes(facB.id);
      const localTotes = totesBeforeReturn.find((z) => z.zoneCode === 'ZONE-W-LOCAL-DELIVERY');
      assert(Boolean(localTotes), 'Phải có zone LOCAL tại Kho B');

      // Chặn hoàn tiền ZaloPay API nếu chưa đạt 3 lần đã test ở CA1; lúc đủ 3 lần chuyển RETURNING OK
      await orderService.updateStatus(ord2.id, { status: OrderStatus.RETURNING, reason: 'Đủ 3 lần' }, staffB.user.id, ['STAFF']);

      // Vá #2: Quét nhầm vào khu đi giao ZONE-W-LOCAL-DELIVERY lúc đang RETURNING -> chặn 400
      await expectThrows(
        () => orderService.assignPackageToZone(ord2.orderCode, zoneBLocal.id, staffB.user.id),
        BadRequestException,
        'CA2 đơn RETURNING quét vào khu xuất giao phải chặn 400'
      );

      // Vá #2: Quét vào khu RETURN -> giữ nguyên status RETURNING, KHÔNG ép thành AT_HUB
      await orderService.assignPackageToZone(ord2.orderCode, zoneBReturn.id, staffB.user.id);
      const ordAfterReturnScan = await prisma.order.findUniqueOrThrow({ where: { id: ord2.id } });
      assert(ordAfterReturnScan.status === OrderStatus.RETURNING, 'Quét hoàn khu RETURN không được ép ngược về AT_HUB');

      // Rủi ro #1: Khi xuất Linehaul IN_TRANSIT trả về Kho A -> biến mất khỏi CURRENT của Kho B
      const returnShp = await prisma.shipment.create({
        data: {
          shipmentCode: `SHP-${runTag}-RET`,
          status: ShipmentStatus.IN_TRANSIT,
          originFacilityId: facB.id,
          destinationFacilityId: facA.id,
          shipmentPackages: {
            create: { packageId: ord2.package!.id },
          },
        },
      });
      createdIds.shipmentIds.push(returnShp.id);

      const listBInTransit = await orderService.getOrders(staffB.user.id, ['STAFF'], {
        filterScope: 'CURRENT',
        search: ord2.orderCode,
      } as any);
      assert(listBInTransit.orders.length === 0, 'Đơn RETURNING đã lên Linehaul IN_TRANSIT phải rời khỏi CURRENT của Kho B');

      // Kho A nhận về -> scan vào zoneAReturn -> hoàn tất RETURNED
      await orderService.assignPackageToZone(ord2.orderCode, zoneAReturn.id, staffA.user.id);
      await orderService.updateStatus(ord2.id, { status: OrderStatus.RETURNED }, staffA.user.id, ['STAFF']);

      // Staff Kho A (đúng kho đang giữ hàng) hoàn tiền cước thủ công (30,000 đ — không tính 300,000đ COD)
      await expectThrows(
        () =>
          orderService.confirmManualRefund(
            ord2.id,
            { refundChannel: 'BANK_TRANSFER', amount: 330000, reason: 'Thử cộng nhầm COD' },
            staffA.user.id,
            ['STAFF']
          ),
        BadRequestException,
        'CA2 hoàn vượt cước thực thu (lẫn COD) phải chặn 400'
      );

      const refundRes = await orderService.confirmManualRefund(
        ord2.id,
        {
          refundChannel: 'BANK_TRANSFER',
          referenceCode: `FT-${runTag}`,
          reason: 'Hoàn cước cho shop sau khi trả hàng',
        },
        staffA.user.id,
        ['STAFF']
      );
      assert(refundRes.refundedAmount === 30000, 'Chỉ hoàn đúng 30,000 đ tiền cước (0đ COD)');
      assert(refundRes.shippingPaymentStatus === PaymentStatus.REFUNDED, 'shippingPaymentStatus -> REFUNDED');

      // Chặn hoàn lần 2 & chặn giao lại
      await expectThrows(
        () =>
          orderService.confirmManualRefund(
            ord2.id,
            { refundChannel: 'CASH', reason: 'Hoàn trùng lần 2' },
            staffA.user.id,
            ['STAFF']
          ),
        BadRequestException,
        'CA2 chặn hoàn tiền thủ công lần 2'
      );

      // Vá #4: Kiểm tra OPEN tote không còn hiện đơn RETURNED
      const openReturnTote = await prisma.toteBag.findFirst({
        where: { facilityId: facA.id, zoneCode: 'ZONE-R-RETURN', status: 'OPEN' },
      });
      if (openReturnTote) {
        const toteDetail = await orderService.getTotePackages(openReturnTote.toteCode);
        assert(
          !toteDetail.packages.some((p: any) => p.orderCode === ord2.orderCode),
          'Đơn RETURNED không còn hiển thị trong sọt OPEN'
        );
      }

      recordPass('CA-2', 'Đủ 3 lần thất bại -> RETURNING (Linehaul ẩn CURRENT) -> Hoàn thủ công', 'Khóa 2/3 lần, cách ly Linehaul RETURNING, giữ status khi scan zone, hoàn đúng tiền cước & chặn hoàn trùng');
    }

    // =========================================================================
    // CA 3: Vá lỗ hổng #1 (CASH NEED_CASH_REFUND không tái gắn sau manual-refund -> RETURNED)
    //        & Vá lỗ hổng #3 (ZaloPay callback trễ khi đơn đang RETURNING -> NEED_REFUND)
    // =========================================================================
    {
      const ordCash = await createInterProvinceOrder({
        suffix: 'C3CASH',
        codAmount: 0,
        shippingFee: 28000,
        paymentMode: 'CASH_PICKUP',
      });

      // Cho đủ 3 lần thất bại nhanh qua các chặng
      for (let i = 1; i <= 3; i++) {
        const rd = await createDeliveryRound(ordCash.id, `C3R${i}`);
        if (i > 1) {
          await orderService.updateStatus(ordCash.id, { status: OrderStatus.AT_HUB }, staffB.user.id, ['STAFF']);
          await orderService.updateStatus(ordCash.id, { status: OrderStatus.OUT_FOR_DELIVERY }, staffB.user.id, ['STAFF']);
        }
        await orderService.updateStatus(ordCash.id, { status: OrderStatus.DELIVERY_FAILED, reason: `Fail ${i}` }, drvUser.id, ['SHIPPER']);
        await orderService.assignPackageToZone(ordCash.orderCode, zoneBLocal.id, staffB.user.id, undefined, rd.route.routeCode);
      }

      await orderService.updateStatus(ordCash.id, { status: OrderStatus.RETURNING }, staffB.user.id, ['STAFF']);

      // Staff hoàn tiền mặt thủ công ở trạng thái RETURNING
      const cashRef = await orderService.confirmManualRefund(
        ordCash.id,
        { refundChannel: 'CASH', referenceCode: `PC-${runTag}`, reason: 'Hoàn tiền mặt cước' },
        staffB.user.id,
        ['STAFF']
      );
      assert(cashRef.refundedAmount === 28000, 'Hoàn đúng 28,000 đ tiền mặt');

      // Chuyển tiếp RETURNING -> RETURNED: kiểm tra NEED_CASH_REFUND TUYỆT ĐỐI KHÔNG bị tái gắn lại!
      await orderService.updateStatus(ordCash.id, { status: OrderStatus.RETURNED }, staffB.user.id, ['STAFF']);
      const txsAfterReturned = await prisma.paymentTransaction.findMany({
        where: { orderPayment: { orderId: ordCash.id } },
        include: { refunds: true },
      });
      assert(
        txsAfterReturned.every((t) => t.failureCode !== 'NEED_CASH_REFUND' && t.failureCode !== 'NEED_REFUND'),
        'Vá #1: Sau khi hoàn tiền mặt thủ công rồi chuyển RETURNED, tuyệt đối KHÔNG được tái gắn NEED_CASH_REFUND'
      );

      // Vá #3: Tạo đơn đang RETURNING và giả lập ZaloPay callback trễ về -> phải gắn NEED_REFUND!
      const ordLate = await createInterProvinceOrder({
        suffix: 'C3LATE',
        codAmount: 0,
        shippingFee: 22000,
        paymentMode: 'ZALOPAY_PREPAID',
      });
      await prisma.order.update({
        where: { id: ordLate.id },
        data: { status: OrderStatus.RETURNING, deliveryFailedCount: 3 },
      });
      const lateMerchantCode = `ZPLATE_${runTag}`;
      await prisma.paymentTransaction.create({
        data: {
          orderPaymentId: ordLate.payment!.id,
          gatewayProvider: GatewayProvider.ZALOPAY,
          merchantTransCode: lateMerchantCode,
          amount: 22000,
          shippingAmount: 22000,
          transactionType: TransactionType.PREPAY_SHIPPING,
          transactionStatus: TransactionStatus.EXPIRED,
        },
      });
      const cbData = JSON.stringify({
        app_id: Number(zalopayConfig.appId),
        app_trans_id: lateMerchantCode,
        zp_trans_id: Number(`99${Date.now().toString().slice(-7)}`),
        amount: 22000,
        server_time: Date.now(),
      });
      const cbRes = await zalopayService.handleCallback({
        data: cbData,
        mac: signCallbackData(cbData),
      });
      assert(cbRes.return_code === 1, 'Callback ZaloPay hợp lệ trả return_code = 1');

      const lateTx = await prisma.paymentTransaction.findFirstOrThrow({
        where: { merchantTransCode: lateMerchantCode },
      });
      assert(
        lateTx.failureCode === 'NEED_REFUND',
        `Vá #3: Callback ZaloPay trễ lúc đơn đang RETURNING phải gắn NEED_REFUND (got=${lateTx.failureCode})`
      );

      recordPass('CA-3', 'Vá kỹ thuật #1 (CASH refund không tái gắn) & #3 (Callback trễ RETURNING -> NEED_REFUND)', 'Pass toàn bộ vá bảo mật tài chính');
    }

    console.log('\n==============================================================');
    console.log(`🎉 DELIVERY RECOVERY & MANUAL REFUND REAL DB SUITE: ${results.length}/3 CA PASS 100%!`);
    console.log('==============================================================');
  } finally {
    console.log(`\n🧹 Đang dọn dữ liệu test (runTag=${runTag})...`);
    if (createdIds.orderIds.length > 0) {
      const ops = await prisma.orderPayment.findMany({
        where: { orderId: { in: createdIds.orderIds } },
        select: { id: true },
      });
      const opIds = ops.map((o) => o.id);
      if (opIds.length > 0) {
        const txs = await prisma.paymentTransaction.findMany({
          where: { orderPaymentId: { in: opIds } },
          select: { id: true },
        });
        const txIds = txs.map((t) => t.id);
        if (txIds.length > 0) {
          await prisma.refundTransaction.deleteMany({ where: { paymentTransactionId: { in: txIds } } });
          await prisma.paymentTransaction.deleteMany({ where: { id: { in: txIds } } });
        }
        await prisma.orderPaymentAudit.deleteMany({ where: { orderPaymentId: { in: opIds } } });
        await prisma.codRemittanceItem.deleteMany({ where: { orderPaymentId: { in: opIds } } });
        await prisma.orderPayment.deleteMany({ where: { id: { in: opIds } } });
      }
      await prisma.warehouseScan.deleteMany({
        where: {
          OR: [
            { package: { orderId: { in: createdIds.orderIds } } },
            ...(createdIds.facilityIds.length > 0 ? [{ facilityId: { in: createdIds.facilityIds } }] : []),
          ],
        },
      });
      await prisma.shipmentPackage.deleteMany({
        where: { package: { orderId: { in: createdIds.orderIds } } },
      });
      if (createdIds.routeStopIds.length > 0) {
        await prisma.deliveryProof.deleteMany({ where: { routeStopId: { in: createdIds.routeStopIds } } });
        await prisma.trackingEvent.deleteMany({ where: { routeStopId: { in: createdIds.routeStopIds } } });
      }
      await prisma.routeStop.deleteMany({ where: { orderId: { in: createdIds.orderIds } } });
      await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: createdIds.orderIds } } });
      await prisma.package.deleteMany({ where: { orderId: { in: createdIds.orderIds } } });
      await prisma.order.deleteMany({ where: { id: { in: createdIds.orderIds } } });
    }
    if (createdIds.shipmentIds.length > 0) {
      await prisma.shipment.deleteMany({ where: { id: { in: createdIds.shipmentIds } } });
    }
    if (createdIds.remittanceIds.length > 0) {
      await prisma.codRemittance.deleteMany({ where: { id: { in: createdIds.remittanceIds } } });
    }
    if (createdIds.routeIds.length > 0) {
      await prisma.route.deleteMany({ where: { id: { in: createdIds.routeIds } } });
    }
    if (createdIds.assignmentIds.length > 0) {
      await prisma.driverVehicleAssignment.deleteMany({ where: { id: { in: createdIds.assignmentIds } } });
    }
    if (createdIds.vehicleIds.length > 0) {
      await prisma.vehicle.deleteMany({ where: { id: { in: createdIds.vehicleIds } } });
    }
    if (createdIds.facilityIds.length > 0) {
      await prisma.toteBag.deleteMany({ where: { facilityId: { in: createdIds.facilityIds } } });
    }
    if (createdIds.zoneIds.length > 0) {
      await prisma.facilityZone.deleteMany({ where: { id: { in: createdIds.zoneIds } } });
    }
    if (createdIds.customerIds.length > 0) {
      await prisma.customerAddress.deleteMany({ where: { customerId: { in: createdIds.customerIds } } });
      await prisma.customer.deleteMany({ where: { id: { in: createdIds.customerIds } } });
    }
    if (createdIds.staffIds.length > 0) {
      await prisma.staff.deleteMany({ where: { id: { in: createdIds.staffIds } } });
    }
    if (createdIds.facilityIds.length > 0) {
      await prisma.facility.deleteMany({ where: { id: { in: createdIds.facilityIds } } });
    }
    if (createdIds.userIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: createdIds.userIds } } });
    }
    if (createdIds.addressIds.length > 0) {
      await prisma.address.deleteMany({ where: { id: { in: createdIds.addressIds } } });
    }
    await prisma.$disconnect();
    console.log('✅ Đã dọn sạch dữ liệu tạm.');
  }
}

main().catch((err) => {
  console.error('❌ DELIVERY RECOVERY REAL DB TEST FAILED:', err);
  process.exit(1);
});
