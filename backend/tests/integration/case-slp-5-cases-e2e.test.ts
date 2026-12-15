import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  DriverEmploymentStatus,
  DriverType,
  FeePayer,
  OrderStatus,
  PaymentMethod,
  PickupType,
  ShippingPaymentTiming,
  ShipmentStatus,
  StorageType,
  UserStatus,
  VehicleOperatingStatus,
} from '@prisma/client';
import { prisma } from '../../src/config/prisma';
import { OrderService } from '../../src/services/order.service';
import { ShipmentService } from '../../src/services/shipment.service';
import { standardReturnService } from '../../src/services/returns/standard-return.service';
import { resolveAddressDetails } from '../../src/utils/address-resolver';
import {
  resolveOrderFacilityPipeline,
  resolveOrderNextFacilityId,
} from '../../src/services/routing/facility_pipeline.helper';

const orderService = new OrderService();
const shipmentService = new ShipmentService();

interface FixtureOrder {
  idx: number;
  receiverName: string;
  receiverPhone: string;
  deliveryAddressLine: string;
  deliveryProvince: string;
  deliveryWard: string;
  description: string;
  weight: number;
  length: number;
  width: number;
  height: number;
  declaredValue: number;
  isFragile: string;
  temperatureNote: string;
  serviceCode: string;
  pickupType: string;
  feePayer: string;
  paymentMethod: string;
  codAmount: number;
  storageLabel: string;
  keepUpright: string;
}

interface FixtureCase {
  file: string;
  count: number;
  orders: FixtureOrder[];
}

interface MidStopHop {
  fromCode: string;
  toCode: string;
  stopCodes: string[];
}

interface TrackedOrder {
  caseFile: string;
  tag: string;
  row: FixtureOrder;
  storageType: StorageType;
  orderId: string;
  orderCode: string;
  originFacId: string;
  originFacCode: string;
  destFacId: string;
  destFacCode: string;
  expectedForwardCodes: string[];
  expectedReturnCodes: string[];
  forwardMidStops: MidStopHop[];
  returnMidStops: MidStopHop[];
  shippingFee: number;
}

const FIXTURE_PATH = path.resolve(__dirname, '../fixtures/case-slp-5-cases.json');
const CASES: FixtureCase[] = JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf-8'));

const SENDER_ORIGIN = {
  street: '97 Man Thiện',
  ward: 'Phường Tăng Nhơn Phú',
  province: 'TP. Hồ Chí Minh',
};

function stripAccents(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();
}

function normalizeProvinceForCompare(raw: string): string {
  return stripAccents(raw)
    .replace(/^(tinh|thanh pho|tp\.?)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeWardForCompare(raw: string): string {
  return stripAccents(raw)
    .replace(/^(phuong|xa|thi tran|dac khu|p\.|x\.)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function mapStorageType(label: string, serviceCode: string): StorageType {
  const norm = stripAccents(label);
  if (norm.includes('dong lanh') || serviceCode === 'COLD_CHAIN') return StorageType.FROZEN;
  if (norm.includes('de vo')) return StorageType.FRAGILE;
  return StorageType.NORMAL;
}

function mapPaymentMethod(raw: string): PaymentMethod {
  const upper = raw.trim().toUpperCase();
  if (upper === 'COD') return PaymentMethod.COD;
  if (upper === 'BANK_TRANSFER') return PaymentMethod.BANK_TRANSFER;
  if (upper === 'E_WALLET') return PaymentMethod.E_WALLET;
  return PaymentMethod.CASH;
}

describe('E2E 5 Cases from E:\\CASE-SLP (200 Orders, Multi-Service/StorageType): Forward Delivery -> Fail 3x -> Full Return', () => {
  const uniqueSuffix = Date.now().toString().slice(-6);
  const logDir = path.resolve(__dirname, '../logs');
  const logFilePath = path.join(logDir, 'case-slp-5-cases-audit.log');
  const logLines: string[] = [];

  const log = (msg: string) => {
    logLines.push(`[${new Date().toISOString()}] ${msg}`);
    console.log(msg);
  };

  let customer!: { id: string; userId: string };
  let shipperRole!: { id: string };
  let truckType!: { id: string };

  const createdOrderIds: string[] = [];
  const createdAddressIds: string[] = [];
  const touchedToteIds = new Set<string>();
  const createdShipmentIds = new Set<string>();
  const createdRouteIds = new Set<string>();
  const fleetByKey = new Map<string, { driverUserId: string; driverStaffId: string; vehicleId: string }>();
  const staffByFacilityId = new Map<string, string>();
  const facilityById = new Map<string, { id: string; facilityCode: string; facilityName: string }>();

  let origGeocodeFn: any = null;

  before(async () => {
    if (!fs.existsSync(logDir)) {
      fs.mkdirSync(logDir, { recursive: true });
    }
    customer = await prisma.customer.findFirstOrThrow({
      where: { user: { status: UserStatus.ACTIVE } },
      select: { id: true, userId: true },
    });
    shipperRole = await prisma.role.findFirstOrThrow({
      where: { roleCode: 'SHIPPER' },
      select: { id: true },
    });
    truckType = await prisma.vehicleType.findFirstOrThrow({
      where: { typeCode: { in: ['TRUCK', 'VAN', 'TRUCK_MEDIUM', 'CONTAINER'] } },
      select: { id: true },
    });

    const geo = (orderService as any).geocodingService;
    origGeocodeFn = geo.geocode.bind(geo);
    geo.geocode = async (addr: string) => {
      const n = stripAccents(addr);
      if (n.includes('tang nhon phu') || n.includes('man thien')) {
        return { latitude: 10.848, longitude: 106.787, formattedAddress: addr };
      }
      return { latitude: 16.0, longitude: 106.5, formattedAddress: addr };
    };
  });

  after(async () => {
    try {
      if (origGeocodeFn) {
        (orderService as any).geocodingService.geocode = origGeocodeFn;
      }

      const toteIds = Array.from(touchedToteIds);
      const shipmentIds = Array.from(createdShipmentIds);
      const routeIds = Array.from(createdRouteIds);

      if (createdOrderIds.length > 0) {
        await prisma.orderPaymentAudit.deleteMany({
          where: { orderPayment: { orderId: { in: createdOrderIds } } },
        });
        await prisma.orderPayment.deleteMany({
          where: { orderId: { in: createdOrderIds } },
        });
        await prisma.warehouseScan.deleteMany({
          where: { package: { orderId: { in: createdOrderIds } } },
        });
        await prisma.shipmentPackage.deleteMany({
          where: { package: { orderId: { in: createdOrderIds } } },
        });
        await prisma.packingException.deleteMany({
          where: { orderId: { in: createdOrderIds } },
        });
        await prisma.orderStatusHistory.deleteMany({
          where: { orderId: { in: createdOrderIds } },
        });
        await prisma.package.deleteMany({
          where: { orderId: { in: createdOrderIds } },
        });
        await prisma.order.deleteMany({
          where: { id: { in: createdOrderIds } },
        });
      }

      if (shipmentIds.length > 0) {
        await prisma.warehouseScan.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
        await prisma.trackingEvent.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
        await prisma.shipmentTransfer.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
        await prisma.shipmentPackage.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
        await prisma.shipment.deleteMany({ where: { id: { in: shipmentIds } } });
      }

      if (routeIds.length > 0) {
        await prisma.routeAdjustmentLog.deleteMany({ where: { routeId: { in: routeIds } } });
        await prisma.routeStop.deleteMany({ where: { routeId: { in: routeIds } } });
        await prisma.route.deleteMany({ where: { id: { in: routeIds } } });
      }

      if (toteIds.length > 0) {
        await prisma.warehouseScan.deleteMany({ where: { toteBagId: { in: toteIds } } });
        await prisma.toteBag.deleteMany({ where: { id: { in: toteIds } } });
      }

      for (const fl of fleetByKey.values()) {
        await prisma.driverVehicleAssignment.deleteMany({ where: { driverId: fl.driverStaffId } });
        await prisma.staffDriverType.deleteMany({ where: { staffId: fl.driverStaffId } });
        await prisma.vehicle.deleteMany({ where: { id: fl.vehicleId } });
        await prisma.staff.deleteMany({ where: { id: fl.driverStaffId } });
        await prisma.user.deleteMany({ where: { id: fl.driverUserId } });
      }

      if (createdAddressIds.length > 0) {
        await prisma.address.deleteMany({
          where: {
            id: { in: createdAddressIds },
            customerAddresses: { none: {} },
          },
        });
      }
    } finally {
      fs.writeFileSync(logFilePath, logLines.join('\n') + '\n', 'utf-8');
      console.log(`CASE-SLP 5-case audit log written to: ${logFilePath}`);
      await prisma.$disconnect();
    }
  });

  async function findGroundTruth(wardNameInput: string, provinceNameInput: string) {
    const allProvinces = await prisma.province.findMany({ select: { code: true, name: true } });
    const targetProvNorm = normalizeProvinceForCompare(provinceNameInput);
    const prov = allProvinces.find((p) => normalizeProvinceForCompare(p.name) === targetProvNorm);
    if (!prov) return { prov: null, ward: null, ws: null };

    const wards = await prisma.ward.findMany({
      where: { provinceCode: prov.code },
      select: { code: true, name: true, fullName: true },
    });
    const normFullInput = stripAccents(wardNameInput);
    const normShortInput = normalizeWardForCompare(wardNameInput);
    const ward =
      wards.find((w) => stripAccents(w.name) === normFullInput || stripAccents(w.fullName || '') === normFullInput) ||
      wards.find((w) => normalizeWardForCompare(w.name) === normShortInput);

    const ws = ward
      ? await prisma.facility.findFirst({
          where: {
            address: { wardCode: ward.code },
            provinceCode: prov.code,
            facilityType: { typeCode: 'WARD_STATION' },
            operatingStatus: 'ACTIVE',
          },
          include: { address: true },
        })
      : null;

    return { prov, ward, ws };
  }

  async function getFacilityMeta(facilityId: string) {
    if (!facilityById.has(facilityId)) {
      const f = await prisma.facility.findUniqueOrThrow({
        where: { id: facilityId },
        select: { id: true, facilityCode: true, facilityName: true },
      });
      facilityById.set(facilityId, f);
    }
    return facilityById.get(facilityId)!;
  }

  async function getFacilityStaffUserId(facilityId: string): Promise<string> {
    if (staffByFacilityId.has(facilityId)) return staffByFacilityId.get(facilityId)!;
    const s = await prisma.staff.findFirst({
      where: { assignedFacilityId: facilityId, user: { status: UserStatus.ACTIVE } },
      select: { userId: true },
    });
    if (s?.userId) {
      staffByFacilityId.set(facilityId, s.userId);
      return s.userId;
    }
    const f = await prisma.facility.findUnique({ where: { id: facilityId }, select: { managerUserId: true } });
    if (f?.managerUserId) {
      staffByFacilityId.set(facilityId, f.managerUserId);
      return f.managerUserId;
    }
    const fallback = await prisma.staff.findFirstOrThrow({
      where: { user: { status: UserStatus.ACTIVE } },
      select: { userId: true },
    });
    staffByFacilityId.set(facilityId, fallback.userId);
    return fallback.userId;
  }

  async function getOrCreateTruck(facilityId: string, isRefrigerated: boolean) {
    const key = `${facilityId}|${isRefrigerated ? 'COLD' : 'DRY'}`;
    if (fleetByKey.has(key)) return fleetByKey.get(key)!;
    const driverUserId = crypto.randomUUID();
    const driverStaffId = crypto.randomUUID();
    const vehicleId = crypto.randomUUID();
    const tag = crypto.randomBytes(3).toString('hex');
    await prisma.user.create({
      data: {
        id: driverUserId,
        username: `e2e_slp_${uniqueSuffix}_${tag}`,
        passwordHash: 'noop',
        status: UserStatus.ACTIVE,
        roleId: shipperRole.id,
      },
    });
    await prisma.staff.create({
      data: {
        id: driverStaffId,
        userId: driverUserId,
        employeeCode: `DRVSLP-${tag}`,
        fullName: `Driver SLP-${tag}`,
        phone: `09${Math.floor(10000000 + Math.random() * 89999999)}`,
        email: `e2e_slp_${tag}@test.local`,
        citizenId: `079${Math.floor(100000000 + Math.random() * 899999999)}`,
        position: isRefrigerated ? 'Tài xế Xe Lạnh Test' : 'Tài xế Xe Thường Test',
        assignedFacilityId: facilityId,
        driverLicenseNumber: `GPLXSLP-${tag}`,
        driverLicenseClass: 'FC',
        employmentStatus: DriverEmploymentStatus.ACTIVE,
        hireDate: new Date(),
      },
    });
    await prisma.staffDriverType.create({
      data: { staffId: driverStaffId, driverType: DriverType.LINEHAUL_TRANSFER },
    });
    await prisma.vehicle.create({
      data: {
        id: vehicleId,
        vehicleCode: `VEHSLP-${tag}`,
        plateNumber: `51C-${tag.toUpperCase()}`,
        vehicleTypeId: truckType.id,
        assignedFacilityId: facilityId,
        maxWeight: 5000,
        maxVolume: 50,
        isRefrigerated,
        operatingStatus: VehicleOperatingStatus.ACTIVE,
      },
    });
    await prisma.driverVehicleAssignment.create({
      data: { driverId: driverStaffId, vehicleId, assignedFrom: new Date(), isActive: true },
    });
    const fleet = { driverUserId, driverStaffId, vehicleId };
    fleetByKey.set(key, fleet);
    return fleet;
  }

  async function runHopByHopNetwork(
    orders: TrackedOrder[],
    phase: 'FORWARD' | 'RETURN',
    errors: string[]
  ) {
    const remaining = new Map(orders.map((o) => [o.orderId, o]));
    let round = 0;

    while (remaining.size > 0 && round < 14) {
      round++;
      const legBatches = new Map<
        string,
        { fromFacId: string; toFacId: string; isRefrigerated: boolean; toteCodes: Set<string>; orderIds: string[] }
      >();

      for (const [orderId, item] of Array.from(remaining.entries())) {
        const dbOrd = await prisma.order.findUniqueOrThrow({
          where: { id: orderId },
          include: {
            service: { select: { serviceCode: true } },
            package: true,
          },
        });
        const curFacId = dbOrd.package?.currentFacilityId || item.originFacId;
        const staffId = await getFacilityStaffUserId(curFacId);

        const nextRes = await resolveOrderNextFacilityId(dbOrd, curFacId);
        if (nextRes.isLocalDelivery || !nextRes.nextFacilityId) {
          const targetFacId = phase === 'FORWARD' ? item.destFacId : item.originFacId;
          if (curFacId !== targetFacId) {
            const curMeta = await getFacilityMeta(curFacId);
            const tgtMeta = await getFacilityMeta(targetFacId);
            errors.push(`[${phase}_EARLY_STOP] ${item.tag} (${item.orderCode}) stopped at ${curMeta.facilityCode} instead of ${tgtMeta.facilityCode}`);
          } else {
            const finalScan = await orderService.assignPackageToZone(
              item.orderCode,
              undefined,
              staffId,
              undefined,
              undefined,
              curFacId
            );
            if (finalScan.toteId) touchedToteIds.add(finalScan.toteId);
            const expectedFinalZone = phase === 'FORWARD' ? 'ZONE-W-LOCAL' : 'ZONE-W-RETURN';
            if (finalScan.zoneCode !== expectedFinalZone) {
              errors.push(`[${phase}_FINAL_ZONE_ERR] ${item.tag} @${curFacId} expected ${expectedFinalZone}, got ${finalScan.zoneCode}`);
            }
          }
          remaining.delete(orderId);
          continue;
        }

        let scan: any;
        try {
          scan = await orderService.assignPackageToZone(
            item.orderCode,
            undefined,
            staffId,
            undefined,
            undefined,
            curFacId
          );
        } catch (packErr: any) {
          const curMeta = await getFacilityMeta(curFacId);
          errors.push(`[${phase}_PACK_ERR] ${item.tag} (${item.orderCode}) @${curMeta.facilityCode}: ${packErr?.message || packErr}`);
          remaining.delete(orderId);
          continue;
        }
        if (scan.toteId) touchedToteIds.add(scan.toteId);
        if (!scan.toteCode) {
          errors.push(`[${phase}_NO_TOTE] ${item.tag} (${item.orderCode}) @${curFacId} returned no toteCode`);
          remaining.delete(orderId);
          continue;
        }

        const isFrozen = item.storageType === StorageType.FROZEN;
        const batchKey = `${curFacId}|${nextRes.nextFacilityId}|${isFrozen ? 'COLD' : 'DRY'}`;
        if (!legBatches.has(batchKey)) {
          legBatches.set(batchKey, {
            fromFacId: curFacId,
            toFacId: nextRes.nextFacilityId,
            isRefrigerated: isFrozen,
            toteCodes: new Set<string>(),
            orderIds: [],
          });
        }
        const batch = legBatches.get(batchKey)!;
        batch.toteCodes.add(scan.toteCode!);
        batch.orderIds.push(orderId);
      }

      if (legBatches.size === 0) break;

      log(`[${phase} ROUND ${round}] Dispatching ${legBatches.size} consolidated leg shipments (DRY & COLD separated)...`);

      for (const batch of legBatches.values()) {
        const fromMeta = await getFacilityMeta(batch.fromFacId);
        const toMeta = await getFacilityMeta(batch.toFacId);
        const fromStaff = await getFacilityStaffUserId(batch.fromFacId);
        const toStaff = await getFacilityStaffUserId(batch.toFacId);
        const fleet = await getOrCreateTruck(batch.fromFacId, batch.isRefrigerated);

        const toteArr = Array.from(batch.toteCodes);
        let shipmentId: string | null = null;

        for (const tc of toteArr) {
          const curTote = await prisma.toteBag.findUnique({ where: { toteCode: tc }, select: { status: true } });
          if (curTote?.status === 'LOADED') continue;
          if (curTote?.status === 'OPEN') {
            await orderService.sealToteBag(tc);
          }
          const loadRes = await shipmentService.loadToteIntoShipment(fleet.driverUserId, tc);
          shipmentId = loadRes.shipmentId;
          createdShipmentIds.add(loadRes.shipmentId);
          if (loadRes.routeId) createdRouteIds.add(loadRes.routeId);
        }

        if (!shipmentId) continue;

        await shipmentService.updateShipmentStatus(shipmentId!, fromStaff, {
          status: ShipmentStatus.IN_TRANSIT,
          confirmUnderload: true,
        } as any);

        const shipRow = await prisma.shipment.findUnique({
          where: { id: shipmentId! },
          select: { routeId: true },
        });
        if (shipRow?.routeId) {
          const midPickupStops = await prisma.routeStop.findMany({
            where: {
              routeId: shipRow.routeId,
              stopType: 'PICKUP',
              sequence: { gte: 2 },
              facilityId: { notIn: [batch.fromFacId, batch.toFacId] },
              status: { not: 'DEPARTED' },
            },
            orderBy: { sequence: 'asc' },
          });
          const stopCodes: string[] = [];
          for (const ms of midPickupStops) {
            if (!ms.facilityId) continue;
            const msMeta = await getFacilityMeta(ms.facilityId);
            assert.ok(
              msMeta.facilityCode.startsWith('FAC-SC-REGION'),
              `Unexpected mid-route stop ${msMeta.facilityCode} on ${fromMeta.facilityCode} -> ${toMeta.facilityCode}`
            );
            stopCodes.push(msMeta.facilityCode);
            const msStaff = await getFacilityStaffUserId(ms.facilityId);
            await shipmentService.updateShipmentStatus(shipmentId!, msStaff, {
              status: ShipmentStatus.AT_HUB,
            } as any);
            await shipmentService.updateShipmentStatus(shipmentId!, msStaff, {
              status: ShipmentStatus.IN_TRANSIT,
              confirmUnderload: true,
            } as any);
          }
          if (stopCodes.length > 0) {
            const hop: MidStopHop = {
              fromCode: fromMeta.facilityCode,
              toCode: toMeta.facilityCode,
              stopCodes,
            };
            for (const oid of batch.orderIds) {
              const tracked = remaining.get(oid) || orders.find((o) => o.orderId === oid);
              if (tracked) {
                if (phase === 'FORWARD') tracked.forwardMidStops.push(hop);
                else tracked.returnMidStops.push(hop);
              }
            }
          }
        }

        await shipmentService.updateShipmentStatus(shipmentId!, toStaff, {
          status: ShipmentStatus.AT_HUB,
        } as any);

        log(
          `  -> [${phase}][${batch.isRefrigerated ? 'COLD' : 'DRY'}] ${fromMeta.facilityCode} -> ${toMeta.facilityCode} | Orders=${batch.orderIds.length} | Totes=${toteArr.length} | OK`
        );
      }
    }

    assert.equal(remaining.size, 0, `[${phase}] Unfinished orders remaining: ${remaining.size}`);
  }

  it('creates all 200 orders across 5 Excel cases, routes forward to destination, fails 3x, returns all 200 to origin, and reconciles facilities & zones', async () => {
    const totalExpected = CASES.reduce((s, c) => s + c.orders.length, 0);
    log('================================================================================');
    log(`E2E CASE-SLP 5-CASE FULL ROUND-TRIP AUDIT (${totalExpected} ORDERS FROM E:\\CASE-SLP)`);
    log('================================================================================');

    const trackedOrders: TrackedOrder[] = [];
    const errors: string[] = [];
    const distinctFacilities = new Set<string>();
    const distinctProvinces = new Set<string>();

    log('\n--- PHASE 1: CREATE ALL 200 ORDERS FROM E:\\CASE-SLP (NO wardCode) ---');
    for (const c of CASES) {
      const caseShort = c.file.replace('.xlsx', '');
      for (const row of c.orders) {
        const tag = `${caseShort}#${row.idx}`;
        const truth = await findGroundTruth(row.deliveryWard, row.deliveryProvince);

        if (!truth.prov || !truth.ward || !truth.ws) {
          errors.push(`[ERR_DB_SEED] ${tag} (${row.deliveryWard}, ${row.deliveryProvince}) missing in DB`);
          log(`[ERR_DB_SEED] ${tag} Missing ward/station: ${row.deliveryWard}, ${row.deliveryProvince}`);
          continue;
        }

        const resolvedText = await resolveAddressDetails({
          addressLine1: row.deliveryAddressLine,
          ward: row.deliveryWard,
          province: row.deliveryProvince,
        });
        if (resolvedText.wardCode !== truth.ward.code) {
          errors.push(`[ERR_RESOLVE] ${tag} expected ward ${truth.ward.code}, got ${resolvedText.wardCode}`);
        }

        const storageType = mapStorageType(row.storageLabel, row.serviceCode);
        const feePayer = row.feePayer.toUpperCase() === 'RECEIVER' ? FeePayer.RECEIVER : FeePayer.SENDER;
        const paymentMethod = mapPaymentMethod(row.paymentMethod);

        const order = await orderService.createOrder(customer.userId, ['CUSTOMER'], {
          serviceCode: row.serviceCode,
          pickupType: PickupType.PICKUP,
          pickupAddress: {
            addressLine1: SENDER_ORIGIN.street,
            ward: SENDER_ORIGIN.ward,
            province: SENDER_ORIGIN.province,
            latitude: 10.848,
            longitude: 106.787,
          },
          deliveryAddress: {
            addressLine1: row.deliveryAddressLine,
            ward: row.deliveryWard,
            province: row.deliveryProvince,
            latitude: truth.ws.address?.latitude ?? 16.0,
            longitude: truth.ws.address?.longitude ?? 106.5,
          },
          senderContact: { fullName: `Người gửi ${tag}`, phone: '0901000001' },
          receiverContact: { fullName: row.receiverName || `Người nhận ${tag}`, phone: row.receiverPhone || '0902000002' },
          feePayer,
          shippingPaymentTiming: feePayer === FeePayer.RECEIVER ? ShippingPaymentTiming.ON_DELIVERY : ShippingPaymentTiming.ON_PICKUP,
          paymentMethod,
          codAmount: row.codAmount > 0 ? row.codAmount : undefined,
          packages: [
            {
              weight: row.weight || 1.5,
              length: row.length || 20,
              width: row.width || 15,
              height: row.height || 10,
              declaredValue: row.declaredValue || 0,
              storageType,
              description: row.description || `Kiện ${tag}`,
            },
          ],
        } as any);

        createdOrderIds.push(order.id);
        if (order.pickupAddressId) createdAddressIds.push(order.pickupAddressId);
        if (order.deliveryAddressId) createdAddressIds.push(order.deliveryAddressId);

        if (order.destinationFacilityId !== truth.ws.id) {
          errors.push(`[ERR_DEST_FAC] ${tag} (${order.orderCode}) expected ${truth.ws.facilityCode}, got ${order.destinationFacilityId}`);
        }

        const fullOrder = await prisma.order.findUniqueOrThrow({
          where: { id: order.id },
          include: {
            service: { select: { serviceCode: true } },
            destinationFacility: { include: { address: true, facilityType: true, parentFacility: { include: { facilityType: true, parentFacility: true } } } },
            originFacility: { include: { address: true, facilityType: true, parentFacility: { include: { facilityType: true, parentFacility: true } } } },
            pickupAddress: { include: { wardRelation: { include: { province: { include: { administrativeRegion: true } } } } } },
            deliveryAddress: { include: { wardRelation: { include: { province: { include: { administrativeRegion: true } } } } } },
          },
        });

        const pipe = await resolveOrderFacilityPipeline(fullOrder);
        const fwdCodes = pipe.validPipeline.map((f: any) => f.facilityCode);
        const revCodes = [...fwdCodes].reverse();
        distinctProvinces.add(truth.prov.code);

        const origMeta = await getFacilityMeta(order.originFacilityId!);
        const destMeta = await getFacilityMeta(order.destinationFacilityId!);
        const fullPayment = await prisma.orderPayment.findUnique({ where: { orderId: order.id } });

        trackedOrders.push({
          caseFile: c.file,
          tag,
          row,
          storageType,
          orderId: order.id,
          orderCode: order.orderCode,
          originFacId: origMeta.id,
          originFacCode: origMeta.facilityCode,
          destFacId: destMeta.id,
          destFacCode: destMeta.facilityCode,
          expectedForwardCodes: fwdCodes,
          expectedReturnCodes: revCodes,
          forwardMidStops: [],
          returnMidStops: [],
          shippingFee: Number(fullPayment?.finalShippingFee ?? order.estimatedShippingFee ?? 0),
        });
      }
    }

    log(`[PHASE 1 SUMMARY] Created=${trackedOrders.length}/${totalExpected} | Provinces=${distinctProvinces.size} | Pre-check Errors=${errors.length}`);
    assert.equal(trackedOrders.length, totalExpected, `Expected ${totalExpected} orders; errors: ${errors.join('; ')}`);

    await prisma.order.updateMany({
      where: { id: { in: trackedOrders.map((o) => o.orderId) } },
      data: { status: OrderStatus.PICKED_UP },
    });

    log('\n--- PHASE 2: FORWARD PIPELINE (ALL 200 ORDERS -> DESTINATION WARD STATIONS) ---');
    await runHopByHopNetwork(trackedOrders, 'FORWARD', errors);

    log('\n--- PHASE 3: SIMULATE 3 FAILED DELIVERIES -> RETURNING (ALL 200 ORDERS) ---');
    for (const item of trackedOrders) {
      const destStaff = await getFacilityStaffUserId(item.destFacId);
      for (let attempt = 1; attempt <= 3; attempt++) {
        await orderService.updateStatus(
          item.orderId,
          { status: OrderStatus.OUT_FOR_DELIVERY, reason: `Giao chặng cuối lần ${attempt} (${item.tag})` },
          destStaff,
          ['STAFF']
        );
        await orderService.updateStatus(
          item.orderId,
          { status: OrderStatus.DELIVERY_FAILED, reason: `Không liên hệ được người nhận lần ${attempt}` },
          destStaff,
          ['STAFF']
        );
        if (attempt < 3) {
          await orderService.updateStatus(
            item.orderId,
            { status: OrderStatus.AT_HUB, reason: `Nhập kho chờ giao lại lần ${attempt + 1}` },
            destStaff,
            ['STAFF']
          );
        }
      }
      await orderService.updateStatus(
        item.orderId,
        { status: OrderStatus.RETURNING, reason: `Giao thất bại 3/3 lần -> Hoàn trả (${item.tag})` },
        destStaff,
        ['STAFF']
      );
    }
    log(`[PHASE 3 COMPLETE] All ${trackedOrders.length} orders transitioned to RETURNING.`);

    log('\n--- PHASE 4: REVERSE RETURN PIPELINE (ALL 200 ORDERS -> BACK TO FAC-W-26842) ---');
    await runHopByHopNetwork(trackedOrders, 'RETURN', errors);

    log('\n--- PHASE 5: FINALIZE RETURNED & RECONCILE FACILITY + ZONE PER CASE ---');
    const originStaff = await getFacilityStaffUserId(trackedOrders[0].originFacId);
    const caseStats = new Map<string, { total: number; matched: number; returned: number }>();

    const injectMidStops = (baseCodes: string[], midHops: MidStopHop[]): string[] => {
      if (midHops.length === 0) return [...baseCodes];
      const out = [...baseCodes];
      for (const hop of midHops) {
        for (let k = 0; k < out.length - 1; k++) {
          if (out[k] === hop.fromCode && out[k + 1] === hop.toCode) {
            out.splice(k + 1, 0, ...hop.stopCodes);
            break;
          }
        }
      }
      return out;
    };

    let totalMatched = 0;
    for (const item of trackedOrders) {
      if (!caseStats.has(item.caseFile)) {
        caseStats.set(item.caseFile, { total: 0, matched: 0, returned: 0 });
      }
      const cs = caseStats.get(item.caseFile)!;
      cs.total++;

      const retRes = await standardReturnService.confirmStandardReturnToSender({
        orderId: item.orderId,
        userId: originStaff,
        userRoles: ['STAFF'],
        reason: `Hoàn trả thành công đơn ${item.tag}`,
      });
      assert.equal(retRes.order.status, OrderStatus.RETURNED);
      cs.returned++;

      const scans = await prisma.warehouseScan.findMany({
        where: { package: { orderId: item.orderId } },
        include: {
          facility: { select: { facilityCode: true } },
          toteBag: { select: { zoneCode: true, toteCode: true } },
        },
        orderBy: { scannedAt: 'asc' },
      });

      const actualSeq: string[] = [];
      const zoneTrail: string[] = [];
      for (const s of scans) {
        const fc = s.facility?.facilityCode;
        const zc = s.toteBag?.zoneCode || '-';
        if (fc) {
          distinctFacilities.add(fc);
          if (actualSeq.length === 0 || actualSeq[actualSeq.length - 1] !== fc) {
            actualSeq.push(fc);
          }
          zoneTrail.push(`${fc}:${zc}`);
        }
      }

      const expFwd = injectMidStops(item.expectedForwardCodes, item.forwardMidStops);
      const expRet = injectMidStops(item.expectedReturnCodes, item.returnMidStops);
      const expectedFull = expFwd.length === 1 ? [...expFwd] : [...expFwd, ...expRet.slice(1)];

      const matched = expectedFull.join(' -> ') === actualSeq.join(' -> ');
      if (!matched) {
        errors.push(`[PATH_MISMATCH] ${item.tag} (${item.orderCode})\n  Expected: ${expectedFull.join(' -> ')}\n  Actual:   ${actualSeq.join(' -> ')}`);
      } else {
        cs.matched++;
        totalMatched++;
      }

      log(`[RECONCILE] ${item.tag} (${item.orderCode}) | Svc=${item.row.serviceCode}/${item.storageType} | Zones=[${zoneTrail.join(' -> ')}] | Status=RETURNED | ReturnFee=${retRes.returnShippingFee} đ | ${matched ? 'MATCH 100%' : 'MISMATCH!'}`);
    }

    log('\n================================================================================');
    log('E:\\CASE-SLP 5-CASE FULL ROUND-TRIP SUMMARY');
    for (const [cf, st] of caseStats.entries()) {
      log(`  - ${cf}: Total=${st.total} | Returned=${st.returned}/${st.total} | Path+Zone Match=${st.matched}/${st.total}`);
    }
    log(`Total orders tested: ${trackedOrders.length}/${totalExpected}`);
    log(`Total provinces covered: ${distinctProvinces.size}`);
    log(`Total distinct facilities traversed: ${distinctFacilities.size}`);
    log(`Full Forward+Return Path 100% Match: ${totalMatched}/${trackedOrders.length}`);
    log(`Errors: ${errors.length}`);
    if (errors.length > 0) errors.forEach((e) => log(`  - ${e}`));
    log('================================================================================');

    assert.equal(errors.length, 0, `Encountered ${errors.length} error(s):\n${errors.join('\n')}`);
    assert.equal(totalMatched, totalExpected);
  });
});
