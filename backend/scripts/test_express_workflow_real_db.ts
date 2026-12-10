import dotenv from 'dotenv';
import {
  DriverEmploymentStatus,
  DriverType,
  FacilityStatus,
  OrderStatus,
  PickupType,
  RouteStatus,
  RouteStopStatus,
  RouteStopType,
  ShippingPaymentTiming,
  StorageType,
} from '@prisma/client';
import { prisma } from '../src/config/prisma';
import { OrderService } from '../src/services/order.service';
import { RoutingService } from '../src/services/routing/routing.service';
import { expressDispatchService } from '../src/services/routing/express_dispatch.service';
import { buildOrderRouteChecklist } from '../src/services/routing/order_route_checklist.service';
import { BadRequestException } from '../src/middlewares/error.middleware';

dotenv.config();

function assertSafeTestDatabaseUrl(): { host: string; dbName: string } {
  const rawUrl = process.env.DATABASE_URL;
  if (!rawUrl) throw new Error('[SAFETY BLOCK] Thiếu DATABASE_URL');
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.toLowerCase();
  const dbName = parsed.pathname.replace(/^\//, '').toLowerCase();
  const fullLower = rawUrl.toLowerCase();
  const forbidden = ['prod', 'production', 'staging', 'live', 'supabase', 'amazonaws', 'neon.tech', 'railway.app'];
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

async function expectBadRequest(fn: () => Promise<unknown>, label: string): Promise<void> {
  try {
    await fn();
  } catch (err: any) {
    if (err instanceof BadRequestException || err?.statusCode === 400) {
      return;
    }
    throw new Error(`[${label}] Kỳ vọng BadRequestException nhưng nhận được: ${err?.message || err}`);
  }
  throw new Error(`[${label}] Kỳ vọng ném lỗi BadRequestException nhưng lại thành công!`);
}

async function main() {
  const dbInfo = assertSafeTestDatabaseUrl();
  console.log(`\n🚀 [E2E EXPRESS REAL DB] Connected safely to ${dbInfo.host}/${dbInfo.dbName}`);

  const runTag = `EXPTEST_${Date.now().toString().slice(-6)}`;
  const orderService = new OrderService();
  const routingService = new RoutingService();

  const createdOrderIds: string[] = [];
  const createdAddressIds: string[] = [];
  const createdRouteIds: string[] = [];
  const createdStaffDriverIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdFacilityIds: string[] = [];
  const createdDvaIds: string[] = [];
  const createdOptimizationIds: string[] = [];
  const createdRedisStaffKeys: string[] = [];
  const existingToteIds = new Set(
    (await prisma.toteBag.findMany({ select: { id: true } })).map((t) => t.id)
  );

  try {
    // 1. Fetch baseline real entities from local DB

    const customer = await prisma.customer.findFirst({
      where: { user: { status: 'ACTIVE' } },
      include: { user: true },
    });
    assert(customer, 'Cần ít nhất 1 Customer ACTIVE trong local DB');

    const facility = await prisma.facility.findFirst({
      where: { facilityCode: 'FAC-TD-TANGNHONPHU' },
      include: { address: true },
    }) || await prisma.facility.findFirst({ include: { address: true } });
    assert(facility, 'Cần ít nhất 1 Facility trong local DB');

    const staffUser = await prisma.staff.findFirst({
      where: { assignedFacilityId: facility.id, position: { not: 'DRIVER' } },
      include: { user: true },
    }) || await prisma.staff.findFirst({ where: { position: { not: 'DRIVER' } }, include: { user: true } });
    assert(staffUser, 'Cần ít nhất 1 Staff user trong local DB');

    const expressService = await prisma.service.findUnique({ where: { serviceCode: 'EXPRESS' } });
    assert(expressService, 'Thiếu gói dịch vụ EXPRESS trong DB');

    // Find a ward in HCMC for address matching
    const ward = await prisma.ward.findFirst({ where: { code: '26857' } }) || await prisma.ward.findFirst();
    assert(ward, 'Thiếu dữ liệu Ward');

    // Check active ON_DEMAND drivers
    const existingOnDemand = await prisma.staff.findMany({
      where: {
        position: 'DRIVER',
        employmentStatus: DriverEmploymentStatus.ACTIVE,
        driverTypes: { some: { driverType: 'ON_DEMAND' } },
        user: { status: 'ACTIVE' },
        assignments: {
          none: {
            routes: {
              some: { status: { in: [RouteStatus.PLANNED, RouteStatus.ASSIGNED, RouteStatus.IN_PROGRESS] } },
            },
          },
        },
      },
      include: {
        user: true,
        assignedFacility: { include: { address: true } },
      },
      take: 2,
    });

    assert(
      existingOnDemand.length >= 2,
      `Cần ít nhất 2 tài xế ON_DEMAND rảnh trong local DB (hiện có ${existingOnDemand.length})`
    );
    const driver1 = existingOnDemand[0];
    const driver2 = existingOnDemand[1];

    // Ensure Redis has fresh GPS near Tang Nhon Phu for both ON_DEMAND drivers
    const baseLat = facility.address?.latitude || 10.8482;
    const baseLng = facility.address?.longitude || 106.7866;
    await expressDispatchService.recordDriverLiveLocation({
      userId: driver1.userId,
      staffId: driver1.id,
      latitude: baseLat + 0.002,
      longitude: baseLng + 0.002,
    });
    await expressDispatchService.recordDriverLiveLocation({
      userId: driver2.userId,
      staffId: driver2.id,
      latitude: baseLat + 0.005,
      longitude: baseLng + 0.005,
    });

    const pickupCoords = { lat: baseLat + 0.001, lng: baseLng + 0.001 };
    const deliveryCoords = { lat: baseLat + 0.015, lng: baseLng + 0.012 }; // ~1.9 km away

    // Helper to create test order through real OrderService.createOrder
    const createExpressOrder = async (tagSuffix: string, codAmount = 0) => {
      const ord = await orderService.createOrder(customer.userId, ['CUSTOMER'], {
        serviceCode: 'EXPRESS',
        feePayer: 'SENDER',
        shippingPaymentTiming: ShippingPaymentTiming.ON_PICKUP,
        paymentMethod: codAmount > 0 ? 'COD' : 'CASH',
        codAmount,
        pickupType: PickupType.PICKUP,
        senderContact: { fullName: `Shop ${runTag} ${tagSuffix}`, phone: '0903111222' },
        receiverContact: { fullName: `Receiver ${runTag} ${tagSuffix}`, phone: '0903333444' },
        pickupAddress: {
          addressLine1: `${runTag} Điểm lấy ${tagSuffix}`,
          wardCode: ward.code,
          latitude: pickupCoords.lat,
          longitude: pickupCoords.lng,
        },
        deliveryAddress: {
          addressLine1: `${runTag} Điểm giao ${tagSuffix}`,
          wardCode: ward.code,
          latitude: deliveryCoords.lat,
          longitude: deliveryCoords.lng,
        },
        packages: [
          {
            weight: 2.0,
            length: 20,
            width: 15,
            height: 10,
            isFragile: false,
            description: `${runTag} hàng Hỏa tốc`,
          },
        ],
      } as any);
      createdOrderIds.push(ord.id);
      if (ord.pickupAddressId) createdAddressIds.push(ord.pickupAddressId);
      if (ord.deliveryAddressId) createdAddressIds.push(ord.deliveryAddressId);
      return ord;
    };

    // =========================================================================
    // TEST 0: EXPRESS Constraints Isolation (20km, 30kg, DROP_OFF, FROZEN)
    // =========================================================================
    console.log('--- TEST 0: EXPRESS creation guards ---');
    await expectBadRequest(
      () =>
        orderService.createOrder(customer.userId, ['CUSTOMER'], {
          serviceCode: 'EXPRESS',
          feePayer: 'SENDER',
          paymentMethod: 'CASH',
          pickupType: PickupType.DROP_OFF,
          senderContact: { fullName: 'S', phone: '0903111222' },
          receiverContact: { fullName: 'R', phone: '0903333444' },
          pickupAddress: { addressLine1: `${runTag}_G0_A`, wardCode: ward.code, latitude: pickupCoords.lat, longitude: pickupCoords.lng },
          deliveryAddress: { addressLine1: `${runTag}_G0_B`, wardCode: ward.code, latitude: deliveryCoords.lat, longitude: deliveryCoords.lng },
          packages: [{ weight: 1, length: 10, width: 10, height: 10 }],
        } as any),
      'EXPRESS DROP_OFF guard'
    );
    await expectBadRequest(
      () =>
        orderService.createOrder(customer.userId, ['CUSTOMER'], {
          serviceCode: 'EXPRESS',
          feePayer: 'SENDER',
          paymentMethod: 'CASH',
          pickupType: PickupType.PICKUP,
          senderContact: { fullName: 'S', phone: '0903111222' },
          receiverContact: { fullName: 'R', phone: '0903333444' },
          pickupAddress: { addressLine1: `${runTag}_G1_A`, wardCode: ward.code, latitude: pickupCoords.lat, longitude: pickupCoords.lng },
          deliveryAddress: { addressLine1: `${runTag}_G1_B`, wardCode: ward.code, latitude: deliveryCoords.lat, longitude: deliveryCoords.lng },
          packages: [{ weight: 35, length: 10, width: 10, height: 10 }],
        } as any),
      'EXPRESS > 30kg guard'
    );
    await expectBadRequest(
      () =>
        orderService.createOrder(customer.userId, ['CUSTOMER'], {
          serviceCode: 'EXPRESS',
          feePayer: 'SENDER',
          paymentMethod: 'CASH',
          pickupType: PickupType.PICKUP,
          senderContact: { fullName: 'S', phone: '0903111222' },
          receiverContact: { fullName: 'R', phone: '0903333444' },
          pickupAddress: { addressLine1: `${runTag}_G2_A`, wardCode: ward.code, latitude: pickupCoords.lat, longitude: pickupCoords.lng },
          deliveryAddress: { addressLine1: `${runTag}_G2_B`, wardCode: ward.code, latitude: deliveryCoords.lat, longitude: deliveryCoords.lng },
          packages: [{ weight: 2, length: 10, width: 10, height: 10, storageType: StorageType.FROZEN }],
        } as any),
      'EXPRESS FROZEN guard'
    );
    await expectBadRequest(
      () =>
        orderService.createOrder(customer.userId, ['CUSTOMER'], {
          serviceCode: 'EXPRESS',
          feePayer: 'SENDER',
          paymentMethod: 'CASH',
          pickupType: PickupType.PICKUP,
          senderContact: { fullName: 'S', phone: '0903111222' },
          receiverContact: { fullName: 'R', phone: '0903333444' },
          pickupAddress: { addressLine1: `${runTag}_G3_A`, wardCode: ward.code, latitude: pickupCoords.lat, longitude: pickupCoords.lng },
          // ~25km away (> 20km limit)
          deliveryAddress: { addressLine1: `${runTag}_G3_DIST25KM`, wardCode: ward.code, latitude: pickupCoords.lat + 0.23, longitude: pickupCoords.lng + 0.01 },
          packages: [{ weight: 2, length: 10, width: 10, height: 10 }],
        } as any),
      'EXPRESS > 20km guard'
    );
    console.log('✅ TEST 0 PASSED');

    // =========================================================================
    // TEST 1: Happy Path (ON_PICKUP + COD + Street Completion)
    // =========================================================================
    console.log('--- TEST 1: Happy Path Point-to-Point EXPRESS ---');
    const ord1 = await createExpressOrder('C1', 250000);
    assert(ord1.status === OrderStatus.CREATED, 'Đơn vừa tạo phải ở CREATED');

    // Ready for pickup triggers auto-dispatch!
    const afterReady1 = await orderService.updateStatus(
      ord1.id,
      { status: OrderStatus.READY_FOR_PICKUP },
      customer.userId,
      ['CUSTOMER']
    );
    assert(
      afterReady1.status === OrderStatus.PICKUP_ASSIGNED,
      `Kỳ vọng tự gán sang PICKUP_ASSIGNED, thực tế: ${afterReady1.status}`
    );

    const routeStops1 = await prisma.routeStop.findMany({
      where: { orderId: ord1.id },
      orderBy: { sequence: 'asc' },
      include: { route: { include: { shipments: { include: { shipmentPackages: true } }, driverVehicleAssignment: true } } },
    });
    assert(routeStops1.length === 2, `Phải tạo đúng 2 stop, thực tế: ${routeStops1.length}`);
    assert(routeStops1[0].stopType === RouteStopType.PICKUP, 'Stop 1 phải là PICKUP');
    assert(routeStops1[1].stopType === RouteStopType.DELIVERY, 'Stop 2 phải là DELIVERY');
    assert(routeStops1[0].shipmentId === routeStops1[1].shipmentId, 'Stop 1 & 2 phải dùng chung 1 Shipment để tránh crash @unique(packageId)');
    const route1 = routeStops1[0].route;
    createdRouteIds.push(route1.id);
    assert(route1.shipments.length === 1, 'Chuyến EXPRESS chỉ tạo đúng 1 Shipment');
    assert(route1.shipments[0].shipmentPackages.length === 1, 'Chỉ gắn 1 ShipmentPackage duy nhất');

    const assignedDriver1UserId = route1.driverVehicleAssignment?.driverId === driver1.id ? driver1.userId : driver2.userId;

    // Driver starts route
    await routingService.confirmRouteStart(route1.id, assignedDriver1UserId);
    const ord1Picking = await prisma.order.findUniqueOrThrow({ where: { id: ord1.id } });
    assert(ord1Picking.status === OrderStatus.PICKING, `Sau startRoute phải là PICKING, thực tế: ${ord1Picking.status}`);

    // Driver picks up at Stop 1 + collects ON_PICKUP shipping fee
    const pay1Before = await prisma.orderPayment.findUniqueOrThrow({ where: { orderId: ord1.id } });
    const shipExpected1 = Number(pay1Before.finalShippingFee) + Number(pay1Before.finalInsuranceFee);
    const afterPickup1 = await orderService.updateStatus(
      ord1.id,
      {
        status: OrderStatus.PICKED_UP,
        actualShippingCollected: shipExpected1,
        requestId: `${runTag}-pu-1`,
      },
      assignedDriver1UserId,
      ['DRIVER']
    );
    assert(
      afterPickup1.status === OrderStatus.OUT_FOR_DELIVERY,
      `Sau PICKED_UP trên chuyến EXPRESS phải tự nối tiếp sang OUT_FOR_DELIVERY, thực tế: ${afterPickup1.status}`
    );

    const stop1AfterPickup = await prisma.routeStop.findUniqueOrThrow({ where: { id: routeStops1[0].id } });
    const stop2AfterPickup = await prisma.routeStop.findUniqueOrThrow({ where: { id: routeStops1[1].id } });
    assert(stop1AfterPickup.status === RouteStopStatus.DEPARTED, 'Stop 1 phải sang DEPARTED');
    assert(stop2AfterPickup.status === RouteStopStatus.ARRIVED, 'Stop 2 vẫn giữ ARRIVED');

    // Verify checklist has NO virtual facility steps
    const fullOrd1 = await orderService.getOrderById(ord1.id, customer.userId, ['CUSTOMER']);
    const checklist1 = await buildOrderRouteChecklist(fullOrd1);
    assert(
      checklist1.every((step) => !step.key.startsWith('FACILITY_')),
      'Checklist đơn Hỏa tốc giao thẳng không được vẽ trạm kho ảo!'
    );

    // Driver delivers at Stop 2 + collects COD
    await orderService.updateStatus(
      ord1.id,
      {
        status: OrderStatus.DELIVERED,
        actualCodCollected: 250000,
        requestId: `${runTag}-del-1`,
      },
      assignedDriver1UserId,
      ['DRIVER']
    );

    // Complete route directly on street WITHOUT warehouse scan
    const completedRoute1 = await routingService.confirmRouteComplete(route1.id, assignedDriver1UserId);
    assert(completedRoute1.status === RouteStatus.COMPLETED, 'Tài xế Hỏa tốc phải chốt COMPLETED ngay ngoài đường!');
    console.log('✅ TEST 1 PASSED (Route', route1.routeCode, 'completed cleanly)');

    // =========================================================================
    // TEST 2: PICK_FAILED at Stop 1 -> auto-SKIPPED Stop 2 + Complete directly
    // =========================================================================
    console.log('--- TEST 2: PICK_FAILED closes paired DELIVERY stop cleanly ---');
    const ord2 = await createExpressOrder('C2', 0);
    await orderService.updateStatus(ord2.id, { status: OrderStatus.READY_FOR_PICKUP }, customer.userId, ['CUSTOMER']);
    const stops2 = await prisma.routeStop.findMany({ where: { orderId: ord2.id }, orderBy: { sequence: 'asc' }, include: { route: { include: { driverVehicleAssignment: true } } } });
    const route2 = stops2[0].route;
    createdRouteIds.push(route2.id);
    const drv2User = route2.driverVehicleAssignment?.driverId === driver1.id ? driver1.userId : driver2.userId;

    await routingService.confirmRouteStart(route2.id, drv2User);
    await orderService.updateStatus(
      ord2.id,
      { status: OrderStatus.PICK_FAILED, reason: 'Khách đóng cửa không liên lạc được' },
      drv2User,
      ['DRIVER']
    );
    const stop2OfOrd2 = await prisma.routeStop.findUniqueOrThrow({ where: { id: stops2[1].id } });
    assert(stop2OfOrd2.status === RouteStopStatus.SKIPPED, `Stop 2 phải tự chuyển SKIPPED sau PICK_FAILED, thực tế: ${stop2OfOrd2.status}`);
    const completedRoute2 = await routingService.confirmRouteComplete(route2.id, drv2User);
    assert(completedRoute2.status === RouteStatus.COMPLETED, 'Chuyến PICK_FAILED phải chốt COMPLETED ngay (0 kiện trên xe)');
    console.log('✅ TEST 2 PASSED');

    // =========================================================================
    // TEST 3: DELIVERY_FAILED & INCIDENT_STOP AFTER PICKUP -> Warehouse QR Return
    // =========================================================================
    console.log('--- TEST 3A: DELIVERY_FAILED requires Warehouse QR Return Scan ---');
    const ord3 = await createExpressOrder('C3A', 0);
    await orderService.updateStatus(ord3.id, { status: OrderStatus.READY_FOR_PICKUP }, customer.userId, ['CUSTOMER']);
    const stops3 = await prisma.routeStop.findMany({ where: { orderId: ord3.id }, orderBy: { sequence: 'asc' }, include: { route: { include: { driverVehicleAssignment: true } } } });
    const route3 = stops3[0].route;
    createdRouteIds.push(route3.id);
    const drv3User = route3.driverVehicleAssignment?.driverId === driver1.id ? driver1.userId : driver2.userId;

    await routingService.confirmRouteStart(route3.id, drv3User);
    const pay3 = await prisma.orderPayment.findUniqueOrThrow({ where: { orderId: ord3.id } });
    await orderService.updateStatus(
      ord3.id,
      {
        status: OrderStatus.PICKED_UP,
        actualShippingCollected: Number(pay3.finalShippingFee) + Number(pay3.finalInsuranceFee),
        requestId: `${runTag}-pu-3`,
      },
      drv3User,
      ['DRIVER']
    );
    await orderService.updateStatus(ord3.id, { status: OrderStatus.DELIVERY_FAILED, reason: 'Người nhận hẹn lại' }, drv3User, ['DRIVER']);

    await expectBadRequest(
      () => routingService.confirmRouteComplete(route3.id, drv3User),
      'DELIVERY_FAILED completeRoute block before warehouse return'
    );

    const scanRes3 = await orderService.assignPackageToZone(
      ord3.orderCode,
      undefined,
      staffUser.userId,
      undefined,
      route3.routeCode,
      route3.startFacilityId
    );
    assert(scanRes3.pickupHandover?.mode === 'DELIVERY_RETURN', `Kỳ vọng mode DELIVERY_RETURN, thực tế: ${scanRes3.pickupHandover?.mode}`);
    assert(scanRes3.pickupHandover?.routeCompleted === true, 'Kho quét nhận lại kiện hoàn xong phải tự chốt chuyến!');
    console.log('✅ TEST 3A PASSED');

    console.log('--- TEST 3B: INCIDENT_STOP AFTER PICKUP guards bike parcel & unlocks on warehouse scan ---');
    const ord4 = await createExpressOrder('C3B', 0);
    await orderService.updateStatus(ord4.id, { status: OrderStatus.READY_FOR_PICKUP }, customer.userId, ['CUSTOMER']);
    const stops4 = await prisma.routeStop.findMany({ where: { orderId: ord4.id }, orderBy: { sequence: 'asc' }, include: { route: { include: { driverVehicleAssignment: true } } } });
    const route4 = stops4[0].route;
    createdRouteIds.push(route4.id);
    const drv4User = route4.driverVehicleAssignment?.driverId === driver1.id ? driver1.userId : driver2.userId;

    await routingService.confirmRouteStart(route4.id, drv4User);
    const pay4 = await prisma.orderPayment.findUniqueOrThrow({ where: { orderId: ord4.id } });
    await orderService.updateStatus(
      ord4.id,
      {
        status: OrderStatus.PICKED_UP,
        actualShippingCollected: Number(pay4.finalShippingFee) + Number(pay4.finalInsuranceFee),
        requestId: `${runTag}-pu-4`,
      },
      drv4User,
      ['DRIVER']
    );

    const incRes4 = await routingService.reportRouteIncidentStop(route4.id, drv4User, ['DRIVER'], 'Hư xe giữa đường');
    assert(incRes4.autoCompleted === false, 'Đang giữ kiện đã lấy trên xe -> TUYỆT ĐỐI không được auto-complete!');
    assert(incRes4.mode === 'DELIVERY_RETURN', `Kỳ vọng mode DELIVERY_RETURN, thực tế: ${incRes4.mode}`);
    assert(incRes4.requiredHandoverCount === 1, 'Phải bắt quét bàn giao đủ 1 kiện trên xe');

    const scanRes4 = await orderService.assignPackageToZone(
      ord4.orderCode,
      undefined,
      staffUser.userId,
      undefined,
      route4.routeCode,
      route4.startFacilityId
    );
    assert(scanRes4.pickupHandover?.routeCompleted === true, 'Kho quét nhận kiện sự cố xong phải tự chốt chuyến!');
    const ord4AfterReturn = await prisma.order.findUniqueOrThrow({ where: { id: ord4.id } });
    assert(ord4AfterReturn.status === OrderStatus.AT_HUB, `Sau hoàn kho sự cố đơn phải về AT_HUB, thực tế: ${ord4AfterReturn.status}`);
    assert(ord4AfterReturn.deliveryFailedCount === 0, 'Dừng sự cố không được cộng deliveryFailedCount');
    console.log('✅ TEST 3B PASSED');

    // =========================================================================
    // TEST 4: Batch AI PICKUP Excludes EXPRESS + Reject Re-Dispatches to Next Driver
    // =========================================================================
    console.log('--- TEST 4: Batch AI PICKUP isolation & Reject auto re-dispatch ---');
    const ord5Exp = await createExpressOrder('C4_EXP', 0);
    // Tạo thêm 1 đơn STANDARD tại cùng kho để AI Gom cụm luôn có đủ đầu vào test không báo lỗi "Không có đơn nào"
    const ord5Std = await orderService.createOrder(customer.userId, ['CUSTOMER'], {
      serviceCode: 'STANDARD',
      feePayer: 'SENDER',
      shippingPaymentTiming: ShippingPaymentTiming.ON_PICKUP,
      paymentMethod: 'CASH',
      codAmount: 0,
      pickupType: PickupType.PICKUP,
      senderContact: { fullName: `ShopStd ${runTag}`, phone: '0903111222' },
      receiverContact: { fullName: `RecvStd ${runTag}`, phone: '0903333444' },
      pickupAddress: {
        addressLine1: `${runTag} Điểm lấy Standard`,
        wardCode: ward.code,
        latitude: pickupCoords.lat,
        longitude: pickupCoords.lng,
      },
      deliveryAddress: {
        addressLine1: `${runTag} Điểm giao Standard`,
        wardCode: ward.code,
        latitude: deliveryCoords.lat,
        longitude: deliveryCoords.lng,
      },
      packages: [{ weight: 1.5, length: 20, width: 15, height: 10, description: `${runTag} standard` }],
    } as any);
    createdOrderIds.push(ord5Std.id);
    if (ord5Std.pickupAddressId) createdAddressIds.push(ord5Std.pickupAddressId);
    if (ord5Std.deliveryAddressId) createdAddressIds.push(ord5Std.deliveryAddressId);
    await prisma.order.update({
      where: { id: ord5Std.id },
      data: { status: OrderStatus.READY_FOR_PICKUP },
    });

    // Giữ ord5Exp ở CREATED rồi kiểm chứng optimizeRoutesForFacility('PICKUP', preview=true) không gom nhầm đơn EXPRESS!
    const previewRes: any = await routingService.optimizeRoutesForFacility(
      ord5Exp.originFacilityId!,
      staffUser.userId,
      'PICKUP',
      true
    );
    const allPreviewOrderIds = (previewRes.routes || []).flatMap((r: any) =>
      (r.orders || []).map((o: any) => o.id).filter(Boolean)
    );
    assert(!allPreviewOrderIds.includes(ord5Exp.id), 'AI Gom cụm PICKUP theo ca KHÔNG được gom đơn EXPRESS!');
    assert(allPreviewOrderIds.includes(ord5Std.id), 'AI Gom cụm PICKUP vẫn phải gom đơn STANDARD bình thường!');

    // Now move EXPRESS to READY_FOR_PICKUP -> auto-dispatches to driver A
    await orderService.updateStatus(ord5Exp.id, { status: OrderStatus.READY_FOR_PICKUP }, customer.userId, ['CUSTOMER']);
    const stops5A = await prisma.routeStop.findMany({ where: { orderId: ord5Exp.id }, include: { route: { include: { driverVehicleAssignment: true } } } });
    assert(stops5A.length === 2, 'Đơn EXPRESS phải được gán chuyến mới');
    const firstDriverId = stops5A[0].route.driverVehicleAssignment?.driverId!;
    const firstDriverUserId = firstDriverId === driver1.id ? driver1.userId : driver2.userId;

    // Driver 1 rejects -> should auto re-dispatch to Driver 2!
    await routingService.rejectRoute(stops5A[0].routeId, firstDriverUserId, 'Bận đột xuất');
    const stops5B = await prisma.routeStop.findMany({ where: { orderId: ord5Exp.id }, include: { route: { include: { driverVehicleAssignment: true } } } });
    assert(stops5B.length === 2, 'Sau khi tài xế 1 từ chối, hệ thống phải tự động gán lại chuyến mới!');
    createdRouteIds.push(stops5B[0].routeId);
    const secondDriverId = stops5B[0].route.driverVehicleAssignment?.driverId!;
    assert(secondDriverId !== firstDriverId, 'Phải gán cho tài xế ON_DEMAND KHÁC tài xế vừa từ chối!');
    console.log('✅ TEST 4 PASSED (Isolated Batch AI + Re-dispatched from driver', firstDriverId, 'to', secondDriverId, ')');

    // Chốt nhanh chuyến 5B để giải phóng tài xế thật trước các ca test 5-8
    const secondDriverUserId = secondDriverId === driver1.id ? driver1.userId : driver2.userId;
    await routingService.confirmRouteStart(stops5B[0].routeId, secondDriverUserId);
    const pay5B = await prisma.orderPayment.findUniqueOrThrow({ where: { orderId: ord5Exp.id } });
    await orderService.updateStatus(
      ord5Exp.id,
      { status: OrderStatus.PICKED_UP, actualShippingCollected: Number(pay5B.finalShippingFee) + Number(pay5B.finalInsuranceFee), requestId: `${runTag}-pu-5b` },
      secondDriverUserId,
      ['DRIVER']
    );
    await orderService.updateStatus(ord5Exp.id, { status: OrderStatus.DELIVERED, requestId: `${runTag}-del-5b` }, secondDriverUserId, ['DRIVER']);
    await routingService.confirmRouteComplete(stops5B[0].routeId, secondDriverUserId);

    // =========================================================================
    // TEST 5: INCIDENT_STOP BEFORE PICKUP -> autoComplete + Auto Re-Dispatch
    // =========================================================================
    console.log('--- TEST 5: INCIDENT_STOP BEFORE PICKUP auto-completes & re-dispatches ---');
    const ordIncBefore = await createExpressOrder('C5_INC_BEFORE', 0);
    await orderService.updateStatus(ordIncBefore.id, { status: OrderStatus.READY_FOR_PICKUP }, customer.userId, ['CUSTOMER']);
    const stopsIncA = await prisma.routeStop.findMany({
      where: { orderId: ordIncBefore.id },
      include: { route: { include: { driverVehicleAssignment: true } } },
    });
    assert(stopsIncA.length === 2, 'TEST 5 phải gán được chuyến đầu tiên');
    const routeIncA = stopsIncA[0].route;
    createdRouteIds.push(routeIncA.id);
    const drvIncAId = routeIncA.driverVehicleAssignment?.driverId!;
    const drvIncAUserId = drvIncAId === driver1.id ? driver1.userId : driver2.userId;

    await routingService.confirmRouteStart(routeIncA.id, drvIncAUserId);
    const incBeforeRes = await routingService.reportRouteIncidentStop(
      routeIncA.id,
      drvIncAUserId,
      ['DRIVER'],
      'Xì lốp xe trên đường đi lấy hàng'
    );
    assert(incBeforeRes.autoCompleted === true, 'Chưa lấy kiện nào (0 PICKED_UP) -> phải tự chốt autoCompleted = true!');

    const routeIncAAfter = await prisma.route.findUniqueOrThrow({
      where: { id: routeIncA.id },
      include: { stops: true, shipments: true },
    });
    assert(routeIncAAfter.status === RouteStatus.COMPLETED, 'Chuyến cũ phải sang COMPLETED');
    assert(
      routeIncAAfter.stops.every((s) => s.status === RouteStopStatus.SKIPPED),
      'Cả 2 stop (PICKUP & DELIVERY) phải đóng SKIPPED để không kẹt hoàn kho ảo'
    );
    assert(routeIncAAfter.shipments[0].status === 'CANCELLED', 'Shipment cũ phải bị CANCELLED');

    const stopsIncB = await prisma.routeStop.findMany({
      where: {
        orderId: ordIncBefore.id,
        routeId: { not: routeIncA.id },
        status: { notIn: [RouteStopStatus.FAILED, RouteStopStatus.SKIPPED] },
      },
      include: { route: { include: { driverVehicleAssignment: true } } },
    });
    assert(stopsIncB.length === 2, 'Sau incident trước khi lấy, đơn EXPRESS phải tự điều phối sang tài xế ON_DEMAND khác!');
    const routeIncB = stopsIncB[0].route;
    createdRouteIds.push(routeIncB.id);
    const drvIncBId = routeIncB.driverVehicleAssignment?.driverId!;
    assert(drvIncBId !== drvIncAId, 'Phải đẩy sang tài xế khác tài xế vừa dừng sự cố!');

    // Đóng nhanh routeIncB để trả 2 tài xế thật về rảnh
    const drvIncBUserId = drvIncBId === driver1.id ? driver1.userId : driver2.userId;
    await routingService.confirmRouteStart(routeIncB.id, drvIncBUserId);
    const payIncB = await prisma.orderPayment.findUniqueOrThrow({ where: { orderId: ordIncBefore.id } });
    await orderService.updateStatus(
      ordIncBefore.id,
      { status: OrderStatus.PICKED_UP, actualShippingCollected: Number(payIncB.finalShippingFee) + Number(payIncB.finalInsuranceFee), requestId: `${runTag}-pu-5inc` },
      drvIncBUserId,
      ['DRIVER']
    );
    await orderService.updateStatus(ordIncBefore.id, { status: OrderStatus.DELIVERED, requestId: `${runTag}-del-5inc` }, drvIncBUserId, ['DRIVER']);
    await routingService.confirmRouteComplete(routeIncB.id, drvIncBUserId);
    console.log('✅ TEST 5 PASSED (autoComplete + re-dispatched', drvIncAId, '->', drvIncBId, ')');

    // =========================================================================
    // TEST 6: Chaining 2nd EXPRESS order onto busy pure ON_DEMAND route (+1000 resequencing)
    // =========================================================================
    console.log('--- TEST 6: Chaining 2nd EXPRESS order into IN_PROGRESS ON_DEMAND route ---');
    const driverRole = await prisma.role.findFirst({ where: { roleCode: 'DRIVER' } }) || await prisma.role.findFirst();
    assert(driverRole, 'Cần có Role DRIVER');
    const bikeVehicle =
      (await prisma.vehicle.findFirst({
        where: { operatingStatus: 'ACTIVE', isRefrigerated: false, vehicleType: { is: { typeCode: 'MOTORCYCLE' } } },
      })) ||
      (await prisma.vehicle.findFirst({ where: { operatingStatus: 'ACTIVE', isRefrigerated: false } }));
    assert(bikeVehicle, 'Cần ít nhất 1 xe không đông lạnh ACTIVE trong DB');

    const pureUser = await prisma.user.create({
      data: {
        username: `${runTag}_pure_od`.toLowerCase(),
        passwordHash: 'test-hash-not-for-login',
        roleId: driverRole.id,
        status: 'ACTIVE',
      },
    });
    createdUserIds.push(pureUser.id);

    const pureStaff = await prisma.staff.create({
      data: {
        userId: pureUser.id,
        employeeCode: `DRV-${runTag}`,
        fullName: `Shipper Thuần ON_DEMAND ${runTag}`,
        phone: `098${Date.now().toString().slice(-7)}`,
        position: 'DRIVER',
        assignedFacilityId: facility.id,
        employmentStatus: DriverEmploymentStatus.ACTIVE,
        driverTypes: { create: [{ driverType: DriverType.ON_DEMAND }] },
      },
    });
    createdStaffDriverIds.push(pureStaff.id);
    createdRedisStaffKeys.push(`driver:staff_location:${pureStaff.id}`, `driver:user_location:${pureUser.id}`);

    const pureDva = await prisma.driverVehicleAssignment.create({
      data: {
        driverId: pureStaff.id,
        vehicleId: bikeVehicle.id,
        assignedFrom: new Date(),
        isActive: true,
      },
    });
    createdDvaIds.push(pureDva.id);

    await expressDispatchService.recordDriverLiveLocation({
      userId: pureUser.id,
      staffId: pureStaff.id,
      latitude: pickupCoords.lat,
      longitude: pickupCoords.lng,
    });

    const allOtherOnDemandIds = (
      await prisma.staff.findMany({
        where: { id: { not: pureStaff.id }, driverTypes: { some: { driverType: DriverType.ON_DEMAND } } },
        select: { id: true },
      })
    ).map((d) => d.id);

    const ord6A = await createExpressOrder('C6A', 0);
    await prisma.order.update({ where: { id: ord6A.id }, data: { status: OrderStatus.READY_FOR_PICKUP } });
    const dispatch6A = await expressDispatchService.dispatchExpressOrder(ord6A.id, {
      excludeDriverIds: allOtherOnDemandIds,
      actorUserId: customer.userId,
    });
    assert(dispatch6A.dispatched && dispatch6A.driverId === pureStaff.id && dispatch6A.routeId, 'Order 6A phải gán cho pure ON_DEMAND driver');
    const route6Id = dispatch6A.routeId!;
    createdRouteIds.push(route6Id);

    // Driver starts route 6A (IN_PROGRESS: Stop 1 & Stop 2 ARRIVED)
    await routingService.confirmRouteStart(route6Id, pureUser.id);

    // Order 6B dispatched while pureStaff is actively running route 6A
    const ord6B = await createExpressOrder('C6B', 0);
    await prisma.order.update({ where: { id: ord6B.id }, data: { status: OrderStatus.READY_FOR_PICKUP } });
    const dispatch6B = await expressDispatchService.dispatchExpressOrder(ord6B.id, {
      excludeDriverIds: allOtherOnDemandIds,
      actorUserId: customer.userId,
      // Nới nhẹ maxDetourM/delay vì 2 đơn chạy nối tiếp cùng lộ trình
      configOverrides: { maxDetourM: 8000, maxExtraDelaySec: 3600 },
    });
    assert(dispatch6B.dispatched === true, `Order 6B phải ghép được vào chuyến ON_DEMAND: ${dispatch6B.message}`);
    assert(dispatch6B.chainedIntoExistingExpressRoute === true, 'Phải bật cờ chainedIntoExistingExpressRoute');
    assert(dispatch6B.routeId === route6Id, 'Order 6B phải chèn vào ĐÚNG routeId đang chạy của pure ON_DEMAND');

    const route6AfterChain = await prisma.route.findUniqueOrThrow({
      where: { id: route6Id },
      include: { stops: { orderBy: { sequence: 'asc' } }, shipments: { include: { shipmentPackages: true } } },
    });
    assert(route6AfterChain.totalStops === 4 && route6AfterChain.stops.length === 4, 'Chuyến ghép phải có đủ 4 stop');
    assert(
      route6AfterChain.stops.map((s) => s.sequence).join(',') === '1,2,3,4',
      `Thứ tự sequence sau 2-phase resequence phải chuẩn 1,2,3,4 (thực tế: ${route6AfterChain.stops.map((s) => s.sequence).join(',')})`
    );
    assert(route6AfterChain.stops[0].orderId === ord6A.id && route6AfterChain.stops[0].stopType === RouteStopType.PICKUP, 'Stop #1 đang đi (ord6A PICKUP) KHÔNG được bị chen ngang!');
    assert(route6AfterChain.shipments.length === 2, '2 đơn khác nhau trên cùng chuyến phải có 2 Shipment riêng');
    const ord6BState = await prisma.order.findUniqueOrThrow({ where: { id: ord6B.id } });
    assert(ord6BState.status === OrderStatus.PICKING, `Order 6B chèn vào chuyến IN_PROGRESS phải sang PICKING, thực tế: ${ord6BState.status}`);
    console.log('✅ TEST 6 PASSED (Chained 2 EXPRESS orders on route', route6AfterChain.routeCode, 'sequences=1,2,3,4)');

    // =========================================================================
    // TEST 7: Returned EXPRESS AT_HUB Order Re-Dispatched by REAL Batch AI DELIVERY
    // =========================================================================
    console.log('--- TEST 7: Real Batch AI DELIVERY picks up returned EXPRESS AT_HUB order ---');
    const tempFacAddr = await prisma.address.create({
      data: {
        addressLine1: `${runTag} Kho Tạm Cô Lập`,
        wardCode: ward.code,
        latitude: baseLat + 0.003,
        longitude: baseLng + 0.003,
      },
    });
    createdAddressIds.push(tempFacAddr.id);

    const tempFac = await prisma.facility.create({
      data: {
        facilityCode: `FAC-${runTag}`,
        facilityName: `Bưu cục Test Cô Lập ${runTag}`,
        facilityTypeId: facility.facilityTypeId,
        provinceCode: facility.provinceCode,
        addressId: tempFacAddr.id,
        operatingStatus: FacilityStatus.ACTIVE,
        openedAt: new Date(),
      },
    });
    createdFacilityIds.push(tempFac.id);

    const hubUser = await prisma.user.create({
      data: {
        username: `${runTag}_hub_drv`.toLowerCase(),
        passwordHash: 'test-hash-not-for-login',
        roleId: driverRole.id,
        status: 'ACTIVE',
      },
    });
    createdUserIds.push(hubUser.id);

    const hubDriver = await prisma.staff.create({
      data: {
        userId: hubUser.id,
        employeeCode: `DRV-HUB-${runTag}`,
        fullName: `Tài xế HUB Test ${runTag}`,
        phone: `097${Date.now().toString().slice(-7)}`,
        position: 'DRIVER',
        assignedFacilityId: tempFac.id,
        employmentStatus: DriverEmploymentStatus.ACTIVE,
        driverTypes: { create: [{ driverType: DriverType.HUB_DELIVERY }] },
      },
    });
    createdStaffDriverIds.push(hubDriver.id);

    // Dùng đơn ord4 đã về AT_HUB sau INCIDENT_STOP (Test 3B), gán tạm về kho test cô lập để chạy optimizeRoutesForFacility('DELIVERY', preview=false)
    await prisma.order.update({
      where: { id: ord4.id },
      data: { destinationFacilityId: tempFac.id },
    });
    const batchDelRoutes = (await routingService.optimizeRoutesForFacility(
      tempFac.id,
      staffUser.userId,
      'DELIVERY',
      false
    )) as any[];
    assert(Array.isArray(batchDelRoutes) && batchDelRoutes.length === 1, `Kỳ vọng AI DELIVERY tạo đúng 1 tuyến tại kho cô lập, thực tế: ${batchDelRoutes?.length}`);
    const batchDelRoute = batchDelRoutes[0];
    createdRouteIds.push(batchDelRoute.id);
    if (batchDelRoute.optimizationId) {
      createdOptimizationIds.push(batchDelRoute.optimizationId);
    }

    const ord4ReAssigned = await prisma.order.findUniqueOrThrow({
      where: { id: ord4.id },
      include: { package: { include: { shipmentPackages: { include: { shipment: true } } } } },
    });
    assert(ord4ReAssigned.status === OrderStatus.READY_FOR_DISPATCH, `Đơn Hỏa tốc hoàn kho AT_HUB phải sang READY_FOR_DISPATCH khi AI giao lại, thực tế: ${ord4ReAssigned.status}`);
    assert(ord4ReAssigned.package?.shipmentPackages.length === 1, 'Phải gắn được 1 ShipmentPackage mới mà không vướng @unique(packageId)!');
    assert(ord4ReAssigned.package?.shipmentPackages[0]?.shipment?.routeId === batchDelRoute.id, 'ShipmentPackage mới phải trỏ đúng vào chuyến AI DELIVERY');
    console.log('✅ TEST 7 PASSED (Batch AI DELIVERY created route', batchDelRoute.routeCode, 'for returned EXPRESS AT_HUB order)');

    // =========================================================================
    // TEST 8: Concurrent Race on READY_FOR_PICKUP + dispatchExpressOrder (pg_advisory_xact_lock)
    // =========================================================================
    console.log('--- TEST 8: Concurrent READY_FOR_PICKUP race guard ---');
    const ord8 = await createExpressOrder('C8_RACE', 0);
    const [r1, r2, r3] = await Promise.allSettled([
      orderService.updateStatus(ord8.id, { status: OrderStatus.READY_FOR_PICKUP }, customer.userId, ['CUSTOMER']),
      orderService.updateStatus(ord8.id, { status: OrderStatus.READY_FOR_PICKUP }, customer.userId, ['CUSTOMER']),
      expressDispatchService.dispatchExpressOrder(ord8.id, { actorUserId: staffUser.userId }),
    ]);

    const raceStops = await prisma.routeStop.findMany({
      where: { orderId: ord8.id, status: { notIn: [RouteStopStatus.FAILED, RouteStopStatus.SKIPPED] } },
      include: { route: { include: { shipments: true } } },
    });
    assert(raceStops.length === 2, `Sau race song song chỉ được tồn tại ĐÚNG 2 stop của 1 chuyến, thực tế: ${raceStops.length}`);
    const raceRouteIds = Array.from(new Set(raceStops.map((s) => s.routeId)));
    assert(raceRouteIds.length === 1, `Tuyệt đối không được tạo trùng 2 Route (thực tế: ${raceRouteIds.length})`);
    createdRouteIds.push(raceRouteIds[0]);
    const pkg8 = await prisma.package.findUniqueOrThrow({
      where: { orderId: ord8.id },
      include: { shipmentPackages: true },
    });
    assert(pkg8.shipmentPackages.length === 1, 'Chỉ được gắn đúng 1 ShipmentPackage duy nhất');
    console.log('✅ TEST 8 PASSED (Race settled results:', [r1.status, r2.status, r3.status].join('/'), '| 1 Route / 2 Stops)');

    console.log('\n🎉 TẤT CẢ 9 NHÓM KỊCH BẢN (TEST 0 -> TEST 8) TRÊN LOCAL DB THẬT ĐỀU PASS 100%!');
  } finally {
    console.log('\n🧹 Cleaning up temporary EXPTEST_ records from local DB...');
    // Clear any Redis test keys for driver live locations we wrote
    try {
      const { redis } = await import('../src/config/redis.js');
      if (redis.isOpen) {
        for (const rId of createdRouteIds) {
          await redis.del(`driver:location:${rId}`);
          await redis.del(`driver:location_history:${rId}`);
          await redis.sRem('active_routes_location_tracking', rId);
        }
        for (const k of createdRedisStaffKeys) {
          await redis.del(k);
        }
      }
    } catch {}
    if (createdRouteIds.length > 0) {
      await prisma.deliveryProof.deleteMany({ where: { routeStop: { routeId: { in: createdRouteIds } } } });
      await prisma.dispatchTask.deleteMany({ where: { routeId: { in: createdRouteIds } } });
      await prisma.routeAdjustmentLog.deleteMany({ where: { routeId: { in: createdRouteIds } } });
      await prisma.trackingEvent.deleteMany({ where: { routeStop: { routeId: { in: createdRouteIds } } } });
      await prisma.routeStop.deleteMany({ where: { routeId: { in: createdRouteIds } } });
      const shps = await prisma.shipment.findMany({ where: { routeId: { in: createdRouteIds } }, select: { id: true } });
      const shpIds = shps.map((s) => s.id);
      if (shpIds.length > 0) {
        await prisma.warehouseScan.deleteMany({ where: { shipmentId: { in: shpIds } } });
        await prisma.shipmentPackage.deleteMany({ where: { shipmentId: { in: shpIds } } });
        await prisma.shipmentTransfer.deleteMany({ where: { shipmentId: { in: shpIds } } });
        await prisma.trackingEvent.deleteMany({ where: { shipmentId: { in: shpIds } } });
        await prisma.shipment.deleteMany({ where: { id: { in: shpIds } } });
      }
      await prisma.route.deleteMany({ where: { id: { in: createdRouteIds } } });
    }
    if (createdOptimizationIds.length > 0) {
      await prisma.routeOptimization.deleteMany({ where: { id: { in: createdOptimizationIds } } }).catch(() => {});
    }
    if (createdOrderIds.length > 0) {
      const pkgs = await prisma.package.findMany({ where: { orderId: { in: createdOrderIds } }, select: { id: true } });
      const pkgIds = pkgs.map((p) => p.id);
      if (pkgIds.length > 0) {
        await prisma.warehouseScan.deleteMany({ where: { packageId: { in: pkgIds } } });
        await prisma.shipmentPackage.deleteMany({ where: { packageId: { in: pkgIds } } });
        await prisma.package.deleteMany({ where: { id: { in: pkgIds } } });
      }
      await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: createdOrderIds } } });
      await prisma.orderPaymentAudit.deleteMany({ where: { orderPayment: { orderId: { in: createdOrderIds } } } });
      await prisma.paymentTransaction.deleteMany({ where: { orderPayment: { orderId: { in: createdOrderIds } } } });
      await prisma.orderPayment.deleteMany({ where: { orderId: { in: createdOrderIds } } });
      await prisma.order.deleteMany({ where: { id: { in: createdOrderIds } } });
    }
    if (createdStaffDriverIds.length > 0) {
      await prisma.dispatchTask.deleteMany({ where: { assignedTo: { in: createdStaffDriverIds } } });
      await prisma.driverVehicleAssignment.deleteMany({ where: { driverId: { in: createdStaffDriverIds } } });
      await prisma.staffDriverType.deleteMany({ where: { staffId: { in: createdStaffDriverIds } } });
      await prisma.staff.deleteMany({ where: { id: { in: createdStaffDriverIds } } });
    }
    if (createdDvaIds.length > 0) {
      await prisma.driverVehicleAssignment.deleteMany({ where: { id: { in: createdDvaIds } } }).catch(() => {});
    }
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    if (createdFacilityIds.length > 0) {
      await prisma.facility.deleteMany({ where: { id: { in: createdFacilityIds } } });
    }
    await prisma.customerAddress.deleteMany({
      where: { address: { addressLine1: { contains: runTag } } },
    }).catch(() => {});
    await prisma.address.deleteMany({
      where: { addressLine1: { contains: runTag } },
    }).catch(() => {});
    // Clean up any empty ToteBag created solely during this E2E run
    const allTotesNow = await prisma.toteBag.findMany({
      include: { _count: { select: { warehouseScans: true } } },
    });
    const tempEmptyToteIds = allTotesNow
      .filter((t) => !existingToteIds.has(t.id) && t._count.warehouseScans === 0)
      .map((t) => t.id);
    if (tempEmptyToteIds.length > 0) {
      await prisma.toteBag.deleteMany({
        where: {
          id: { in: tempEmptyToteIds },
          warehouseScans: { none: {} },
        },
      }).catch(() => {});
    }

    // Ensure leftover toteBags unlocked cleanly
    const leftoverOrders = await prisma.order.count({ where: { orderCode: { contains: runTag } } });
    console.log(`✅ Cleanup complete! Leftover test orders: ${leftoverOrders}`);
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('❌ E2E EXPRESS TEST FAILED:', err);
  process.exit(1);
});
