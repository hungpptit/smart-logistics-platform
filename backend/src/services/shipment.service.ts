import { randomBytes } from 'crypto';
import { prisma } from '../config/prisma';
import { CreateShipmentDto, UpdateShipmentStatusDto } from '../dtos/shipment.dto';
import { BadRequestException, NotFoundException, ForbiddenException } from '../middlewares/error.middleware';
import { Prisma, ShipmentStatus, TrackingEventType, OrderStatus, RouteStatus, RouteStopStatus, TransferStatus, ToteStatus } from '@prisma/client';
import { TRACKING_EVENT_CONFIG } from '../constants/tracking.constant';
import { SHIPMENT_TO_TRACKING_EVENT_MAP, SHIPMENT_TO_ORDER_SYNC_MAP } from '../constants/status.constant';
import { getTrackingGateway } from '../gateways/tracking.gateway';
import { resolveOrderNextFacilityId } from './routing/facility_pipeline.helper';
import { isStandardReturningOrder } from './returns/standard-return.util';
import { cratePackingService, EffectiveToteLoad, withDbRetry } from './warehouse/crate-packing.service';
import { extractShortToteCode } from './warehouse/packing.engine';
import {
  CandidateVehicleInput,
  STORAGE_TYPE_LABEL_VI,
  StorageType,
  TruckBlockReasonCode,
  TruckLoadEvaluation,
  TruckToteInput,
  TruckVehicleInput,
} from './warehouse/packing.types';
import { evaluateTruckLoad, validateAddToteToTruck } from './warehouse/truck-load.engine';
import { warehouseConfigService, WarehouseRuntimeConfig } from './warehouse/warehouse-config.service';
import { formatWarehouseErrorMessage, WarehouseMessages } from './warehouse/warehouse-messages';
import { evaluateShipmentScanGuard } from './warehouse/shipment-scan-guard.util';

const TERMINAL_ORDER_STATUSES: ReadonlySet<OrderStatus> = new Set([
  OrderStatus.COMPLETED,
  OrderStatus.RETURNED,
  OrderStatus.CANCELLED,
]);

function resolveSyncedShipmentOrderStatus(
  order: { status?: OrderStatus | null; service?: { serviceCode?: string | null } | null } | null | undefined,
  mappedStatus: OrderStatus,
  facName: string,
  shipmentCode: string,
  direction: 'OUTBOUND' | 'INBOUND'
): { nextOrderStatus: OrderStatus; isTerminal: boolean; reason: string } {
  const currentStatus = order?.status ?? null;
  if (currentStatus && TERMINAL_ORDER_STATUSES.has(currentStatus)) {
    return {
      nextOrderStatus: currentStatus,
      isTerminal: true,
      reason:
        direction === 'OUTBOUND'
          ? `Chuyến xe ${shipmentCode} rời ${facName} (giữ nguyên trạng thái kết thúc ${currentStatus})`
          : `Chuyến xe ${shipmentCode} nhập ${facName} (giữ nguyên trạng thái kết thúc ${currentStatus})`,
    };
  }

  const isReturningPkg = isStandardReturningOrder({
    status: currentStatus,
    serviceCode: order?.service?.serviceCode,
  });

  if (isReturningPkg) {
    return {
      nextOrderStatus: OrderStatus.RETURNING,
      isTerminal: false,
      reason:
        direction === 'OUTBOUND'
          ? `Đơn chuyển hoàn đã xuất kho rời ${facName} (Chuyến xe ${shipmentCode})`
          : `Đơn chuyển hoàn đã nhập kho tại ${facName}`,
    };
  }

  return {
    nextOrderStatus: mappedStatus,
    isTerminal: false,
    reason:
      direction === 'OUTBOUND'
        ? `Đã xuất kho trung chuyển từ ${facName} (Chuyến xe ${shipmentCode})`
        : `Đã nhập kho thành công tại ${facName}`,
  };
}

export interface ShipmentLoadSummary {
  shipmentId: string;
  shipmentCode: string;
  status: ShipmentStatus;
  routeId: string | null;
  routeCode: string | null;
  originFacility: {
    id: string;
    facilityCode: string;
    facilityName: string;
  } | null;
  destinationFacility: {
    id: string;
    facilityCode: string;
    facilityName: string;
  } | null;
  vehicle: {
    id: string;
    vehicleCode: string;
    plateNumber: string;
    maxWeightKg: number | null;
    maxVolumeM3: number | null;
    isRefrigerated: boolean;
    vehicleTypeName: string | null;
  } | null;
  driver: {
    id: string;
    employeeCode: string;
    fullName: string;
    phone: string;
  } | null;
  toteCount: number;
  totes: Array<{
    toteId: string;
    toteCode: string;
    shortCode: string;
    storageType: StorageType;
    storageTypeLabel: string;
    status: ToteStatus;
    isLegacy: boolean;
    goodsWeightKg: number;
    tareWeightKg: number;
    grossWeightKg: number;
    volumeM3: number;
    deliveryStopSequence: number | null;
    destinationName: string | null;
  }>;
  evaluation: TruckLoadEvaluation;
}

export class ShipmentService {
  /**
   * Create a new shipment and group packages into it
   */
  public async createShipment(creatorId: string, dto: CreateShipmentDto) {
    if (!dto.packageIds || dto.packageIds.length === 0) {
      throw new BadRequestException('Danh sách kiện hàng không được rỗng');
    }

    // 1. Verify all packages exist
    const packages = await prisma.package.findMany({
      where: {
        id: { in: dto.packageIds },
      },
      include: {
        order: true,
      },
    });

    if (packages.length !== dto.packageIds.length) {
      throw new BadRequestException('Một hoặc nhiều ID kiện hàng không tồn tại trên hệ thống');
    }

    // 2. Check if any package is already in an active shipment
    const activeShipmentPackages = await prisma.shipmentPackage.findFirst({
      where: {
        packageId: { in: dto.packageIds },
        shipment: {
          status: {
            in: [ShipmentStatus.CREATED, ShipmentStatus.ASSIGNED, ShipmentStatus.IN_TRANSIT, ShipmentStatus.AT_HUB, ShipmentStatus.OUT_FOR_DELIVERY],
          },
        },
      },
      include: {
        shipment: true,
      },
    });

    if (activeShipmentPackages) {
      throw new BadRequestException(
        `Kiện hàng đã được gom vào vận đơn đang hoạt động: ${activeShipmentPackages.shipment.shipmentCode}`
      );
    }

    // 3. Generate unique shipmentCode
    const shipmentCode = `SHP-${Date.now().toString().slice(-6)}${randomBytes(3).toString('hex').toUpperCase()}`;

    // 4. Create Shipment in Transaction
    return await prisma.$transaction(async (tx) => {
      // Create Shipment record
      const shipment = await tx.shipment.create({
        data: {
          shipmentCode,
          status: dto.status || ShipmentStatus.CREATED,
          routeId: dto.routeId || null,
          createdBy: creatorId,
        },
      });

      // Create ShipmentPackage mapping
      for (const pkgId of dto.packageIds) {
        await tx.shipmentPackage.create({
          data: {
            shipmentId: shipment.id,
            packageId: pkgId,
          },
        });

        // Optional: Update parent Order status to indicate it is being shipped
        const pkg = packages.find((p) => p.id === pkgId);
        if (pkg && pkg.order) {
          // If order is currently CREATED/READY_FOR_PICKUP, update to PICKUP_ASSIGNED
          if (pkg.order.status === OrderStatus.CREATED || pkg.order.status === OrderStatus.READY_FOR_PICKUP) {
            await tx.order.update({
              where: { id: pkg.orderId },
              data: { status: OrderStatus.PICKUP_ASSIGNED },
            });
            await tx.orderStatusHistory.create({
              data: {
                orderId: pkg.orderId,
                status: OrderStatus.PICKUP_ASSIGNED,
                changedByUserId: creatorId,
                reason: `Đơn hàng được gom vào vận đơn ${shipmentCode} chuẩn bị lấy hàng`,
              },
            });
          }
        }
      }

      // Create TrackingEvent logs using Centralized Config
      const eventMeta = TRACKING_EVENT_CONFIG['CREATED'];
      await tx.trackingEvent.create({
        data: {
          shipmentId: shipment.id,
          eventType: 'CREATED' as any,
          description: eventMeta?.defaultDesc || 'Vận đơn mới đã được khởi tạo thành công',
          createdAt: new Date(),
          createdBy: creatorId,
        },
      });

      return await tx.shipment.findUnique({
        where: { id: shipment.id },
        include: {
          shipmentPackages: {
            include: {
              package: {
                include: {
                  order: true,
                },
              },
            },
          },
          trackingEvents: true,
        },
      });
    });
  }

  /**
   * Get all shipments with filters
   */
  public async getShipments(query: {
    page?: string;
    limit?: string;
    status?: ShipmentStatus;
    search?: string;
  }) {
    const page = parseInt(query.page || '1', 10);
    const limit = parseInt(query.limit || '10', 10);
    const skip = (page - 1) * limit;

    const where: any = { status: { not: ShipmentStatus.CANCELLED } };

    if (query.status) {
      where.status = query.status;
    }

    if (query.search) {
      where.OR = [
        { shipmentCode: { contains: query.search, mode: 'insensitive' } },
      ];
    }

    const [total, shipments] = await prisma.$transaction([
      prisma.shipment.count({ where }),
      prisma.shipment.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          route: true,
          shipmentPackages: {
            include: {
              package: true,
            },
          },
        },
      }),
    ]);

    return {
      shipments,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  /**
   * Get shipment by ID
   */
  public async getShipmentById(idOrCode: string) {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idOrCode);
    const shipment = await prisma.shipment.findFirst({
      where: isUuid
        ? { id: idOrCode, status: { not: ShipmentStatus.CANCELLED } }
        : {
          OR: [
            { shipmentCode: idOrCode },
            { route: { routeCode: idOrCode } },
          ],
          status: { not: ShipmentStatus.CANCELLED },
        },
      include: {
        route: {
          include: {
            driverVehicleAssignment: {
              include: {
                driver: true,
                vehicle: true,
              },
            },
          },
        },
        shipmentPackages: {
          include: {
            package: {
              include: {
                order: true,
              },
            },
          },
        },
        trackingEvents: {
          orderBy: { createdAt: 'desc' },
          include: {
            creator: {
              select: {
                username: true,
              },
            },
          },
        },
      },
    });

    if (!shipment) {
      throw new NotFoundException('Không tìm thấy vận đơn');
    }

    return shipment;
  }

  /**
   * Query idle active vehicles at the same facility to suggest switching to a smaller truck.
   */
  private async findIdleFacilityVehicles(
    facilityId: string | null | undefined,
    excludeVehicleId: string | null | undefined,
    dbClient: Prisma.TransactionClient | typeof prisma = prisma
  ): Promise<CandidateVehicleInput[]> {
    if (!facilityId) return [];
    const vehicles = await dbClient.vehicle.findMany({
      where: {
        assignedFacilityId: facilityId,
        operatingStatus: 'ACTIVE',
        ...(excludeVehicleId ? { id: { not: excludeVehicleId } } : {}),
        assignments: {
          none: {
            isActive: true,
            routes: {
              some: {
                status: { in: [RouteStatus.IN_PROGRESS, RouteStatus.ASSIGNED] },
              },
            },
          },
        },
      },
      select: {
        id: true,
        vehicleCode: true,
        plateNumber: true,
        maxWeight: true,
        maxVolume: true,
        isRefrigerated: true,
      },
    });

    return vehicles
      .filter((v) => v.maxWeight !== null && Number(v.maxWeight) > 0)
      .map((v) => ({
        vehicleId: v.id,
        vehicleCode: v.vehicleCode,
        plateNumber: v.plateNumber,
        maxWeightKg: Number(v.maxWeight),
        maxVolumeM3: v.maxVolume !== null ? Number(v.maxVolume) : null,
        isRefrigerated: Boolean(v.isRefrigerated),
      }));
  }

  /**
   * Compute full truck load summary (weight, volume, warnings, smaller vehicle suggestion, LIFO loading order)
   * using shared `getEffectiveToteLoad()` so both standard & legacy totes are accurately measured.
   */
  public async getShipmentLoadSummary(
    idOrCode: string,
    dbClient: Prisma.TransactionClient | typeof prisma = prisma,
    runtimeConfigOverride?: WarehouseRuntimeConfig
  ): Promise<ShipmentLoadSummary> {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idOrCode);
    const shipment = await dbClient.shipment.findFirst({
      where: isUuid
        ? { OR: [{ id: idOrCode }, { routeId: idOrCode }], status: { not: ShipmentStatus.CANCELLED } }
        : {
            OR: [
              { shipmentCode: idOrCode },
              { route: { routeCode: idOrCode } },
            ],
            status: { not: ShipmentStatus.CANCELLED },
          },
      include: {
        originFacility: { select: { id: true, facilityCode: true, facilityName: true } },
        destinationFacility: { select: { id: true, facilityCode: true, facilityName: true } },
        route: {
          include: {
            startFacility: { select: { id: true, facilityCode: true, facilityName: true } },
            endFacility: { select: { id: true, facilityCode: true, facilityName: true } },
            stops: {
              orderBy: { sequence: 'asc' },
              include: { facility: { select: { id: true, facilityName: true } } },
            },
            driverVehicleAssignment: {
              include: {
                vehicle: {
                  include: { vehicleType: true },
                },
                driver: {
                  select: {
                    id: true,
                    employeeCode: true,
                    fullName: true,
                    phone: true,
                  },
                },
              },
            },
          },
        },
        warehouseScans: {
          where: { toteBagId: { not: null } },
          include: {
            toteBag: true,
            package: {
              select: {
                order: {
                  select: {
                    destinationFacilityId: true,
                    destinationFacility: { select: { facilityName: true } },
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!shipment) {
      throw new NotFoundException(`Không tìm thấy vận đơn [${idOrCode}]`);
    }

    const runtimeConfig =
      runtimeConfigOverride ?? (await warehouseConfigService.getRuntimeConfig(dbClient));

    const stopSeqByFacility = new Map<string, { sequence: number; name: string }>();
    for (const stop of shipment.route?.stops || []) {
      if (stop.facilityId && stop.stopType === 'DELIVERY') {
        stopSeqByFacility.set(stop.facilityId, {
          sequence: stop.sequence,
          name: stop.facility?.facilityName || stop.addressSnapshot,
        });
      }
    }

    // Deduplicate totes belonging to this shipment
    const toteRowMap = new Map<string, (typeof shipment.warehouseScans)[number]['toteBag']>();
    const toteDestMetaMap = new Map<string, { stopSeq: number | null; destName: string | null }>();

    for (const scan of shipment.warehouseScans) {
      if (!scan.toteBag) continue;
      if (!toteRowMap.has(scan.toteBag.id)) {
        toteRowMap.set(scan.toteBag.id, scan.toteBag);
      }
      if (!toteDestMetaMap.has(scan.toteBag.id)) {
        const destFacId = scan.package?.order?.destinationFacilityId;
        const stopInfo = destFacId ? stopSeqByFacility.get(destFacId) : undefined;
        toteDestMetaMap.set(scan.toteBag.id, {
          stopSeq: stopInfo?.sequence ?? null,
          destName:
            stopInfo?.name ||
            scan.package?.order?.destinationFacility?.facilityName ||
            null,
        });
      }
    }

    const toteDetails: ShipmentLoadSummary['totes'] = [];
    const truckToteInputs: TruckToteInput[] = [];

    for (const tote of toteRowMap.values()) {
      if (!tote) continue;
      const eff = await cratePackingService.getEffectiveToteLoad(tote, runtimeConfig, dbClient);
      const destMeta = toteDestMetaMap.get(tote.id) || { stopSeq: null, destName: null };

      toteDetails.push({
        toteId: eff.toteId,
        toteCode: eff.toteCode,
        shortCode: eff.shortCode,
        storageType: eff.storageType,
        storageTypeLabel: STORAGE_TYPE_LABEL_VI[eff.storageType] || 'Thường',
        status: tote.status,
        isLegacy: eff.isLegacy,
        goodsWeightKg: eff.goodsWeightKg,
        tareWeightKg: eff.tareWeightKg,
        grossWeightKg: eff.grossWeightKg,
        volumeM3: eff.volumeM3,
        deliveryStopSequence: destMeta.stopSeq,
        destinationName: destMeta.destName,
      });

      truckToteInputs.push({
        toteId: eff.toteId,
        toteCode: eff.toteCode,
        shortCode: eff.shortCode,
        storageType: eff.storageType,
        goodsWeightKg: eff.goodsWeightKg,
        tareWeightKg: eff.tareWeightKg,
        outerLengthCm: eff.outerLengthCm,
        outerWidthCm: eff.outerWidthCm,
        outerHeightCm: eff.outerHeightCm,
        volumeM3: eff.volumeM3,
        deliveryStopSequence: destMeta.stopSeq,
        destinationName: destMeta.destName,
      });
    }

    const vehicleRow = shipment.route?.driverVehicleAssignment?.vehicle || null;
    const driverRow = shipment.route?.driverVehicleAssignment?.driver || null;
    const originFacRow = shipment.originFacility || shipment.route?.startFacility || null;
    const destFacRow = shipment.destinationFacility || shipment.route?.endFacility || null;
    const vehicleInput: TruckVehicleInput = vehicleRow
      ? {
          vehicleId: vehicleRow.id,
          vehicleCode: vehicleRow.vehicleCode,
          plateNumber: vehicleRow.plateNumber,
          maxWeightKg: vehicleRow.maxWeight !== null ? Number(vehicleRow.maxWeight) : null,
          maxVolumeM3: vehicleRow.maxVolume !== null ? Number(vehicleRow.maxVolume) : null,
          isRefrigerated: Boolean(vehicleRow.isRefrigerated),
        }
      : {
          vehicleId: null,
          vehicleCode: null,
          plateNumber: null,
          maxWeightKg: null,
          maxVolumeM3: null,
          isRefrigerated: null, // No vehicle assigned yet -> avoid false refrigeration block either way until assigned
        };

    const availableVehicles = await this.findIdleFacilityVehicles(
      shipment.originFacilityId || vehicleRow?.assignedFacilityId,
      vehicleRow?.id,
      dbClient
    );

    const evaluation = evaluateTruckLoad(
      vehicleInput,
      truckToteInputs,
      runtimeConfig.truckLoadConfig,
      availableVehicles
    );

    return {
      shipmentId: shipment.id,
      shipmentCode: shipment.shipmentCode,
      status: shipment.status,
      routeId: shipment.routeId,
      routeCode: shipment.route?.routeCode || null,
      originFacility: originFacRow
        ? {
            id: originFacRow.id,
            facilityCode: originFacRow.facilityCode,
            facilityName: originFacRow.facilityName,
          }
        : null,
      destinationFacility: destFacRow
        ? {
            id: destFacRow.id,
            facilityCode: destFacRow.facilityCode,
            facilityName: destFacRow.facilityName,
          }
        : null,
      vehicle: vehicleRow
        ? {
            id: vehicleRow.id,
            vehicleCode: vehicleRow.vehicleCode,
            plateNumber: vehicleRow.plateNumber,
            maxWeightKg: vehicleRow.maxWeight !== null ? Number(vehicleRow.maxWeight) : null,
            maxVolumeM3: vehicleRow.maxVolume !== null ? Number(vehicleRow.maxVolume) : null,
            isRefrigerated: Boolean(vehicleRow.isRefrigerated),
            vehicleTypeName: vehicleRow.vehicleType?.typeName || null,
          }
        : null,
      driver: driverRow
        ? {
            id: driverRow.id,
            employeeCode: driverRow.employeeCode,
            fullName: driverRow.fullName,
            phone: driverRow.phone,
          }
        : null,
      toteCount: toteDetails.length,
      totes: toteDetails,
      evaluation,
    };
  }

  /**
   * Shared lock for ALL code paths that load totes onto a truck (manual scan OR mid-route auto-load).
   * Serializes concurrent tote loading on the same vehicle (or fallback driver scope) to prevent >100% overload.
   */
  private async acquireTruckLoadLock(
    tx: Prisma.TransactionClient,
    vehicleId: string | null | undefined,
    fallbackDriverUserId?: string | null
  ): Promise<void> {
    const lockScope = vehicleId
      ? `vehicle:${vehicleId}`
      : `driver:${fallbackDriverUserId || 'unassigned'}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`truck_load:${lockScope}`}))`;

    if (vehicleId) {
      await tx.$queryRaw`SELECT id FROM "vehicles" WHERE id = ${vehicleId}::uuid FOR UPDATE`;
    }
  }

  /**
   * Shared helper: load effective TruckToteInput list for totes currently attached to a shipment.
   */
  private async buildLoadedTruckTotes(
    tx: Prisma.TransactionClient,
    shipmentId: string,
    runtimeConfig: WarehouseRuntimeConfig,
    excludeToteId?: string
  ): Promise<TruckToteInput[]> {
    const loadedScans = await tx.warehouseScan.findMany({
      where: { shipmentId, toteBagId: { not: null } },
      include: { toteBag: true },
    });

    const result: TruckToteInput[] = [];
    const seenLoadedIds = new Set<string>();
    for (const ls of loadedScans) {
      if (!ls.toteBag || seenLoadedIds.has(ls.toteBag.id) || ls.toteBag.id === excludeToteId) {
        continue;
      }
      seenLoadedIds.add(ls.toteBag.id);
      const eff = await cratePackingService.getEffectiveToteLoad(ls.toteBag, runtimeConfig, tx);
      result.push({
        toteId: eff.toteId,
        toteCode: eff.toteCode,
        shortCode: eff.shortCode,
        storageType: eff.storageType,
        goodsWeightKg: eff.goodsWeightKg,
        tareWeightKg: eff.tareWeightKg,
        outerLengthCm: eff.outerLengthCm,
        outerWidthCm: eff.outerWidthCm,
        outerHeightCm: eff.outerHeightCm,
        volumeM3: eff.volumeM3,
      });
    }
    return result;
  }

  private async resolveToteRoutingDestination(
    tx: Prisma.TransactionClient | typeof prisma,
    tote: {
      id: string;
      zoneCode: string;
      facilityId?: string | null;
      destinationFacilityId?: string | null;
    },
    originFacContext?: {
      facilityTypeCode?: string | null;
      provinceCode?: string | null;
      parentFacilityId?: string | null;
    }
  ): Promise<{
    isLocalOnly: boolean;
    isMixed: boolean;
    nextFacilityId: string | null;
  }> {
    if ((tote.zoneCode || '').toUpperCase().includes('LOCAL')) {
      return { isLocalOnly: true, isMixed: false, nextFacilityId: null };
    }

    let facType = originFacContext?.facilityTypeCode ?? null;
    let facProv = originFacContext?.provinceCode ?? null;
    let facParentId = originFacContext?.parentFacilityId ?? null;

    if (!facType && tote.facilityId) {
      const originFac = await tx.facility.findUnique({
        where: { id: tote.facilityId },
        include: { facilityType: true },
      });
      facType = originFac?.facilityType?.typeCode ?? null;
      facProv = originFac?.provinceCode ?? null;
      facParentId = originFac?.parentFacilityId ?? null;
    }

    const scans = await tx.warehouseScan.findMany({
      where: { toteBagId: tote.id, packageId: { not: null } },
      select: {
        package: {
          select: {
            id: true,
            orderId: true,
          },
        },
      },
    });

    const uniqueOrderIds = Array.from(
      new Set(scans.map((s) => s.package?.orderId).filter((id): id is string => Boolean(id)))
    );

    if (uniqueOrderIds.length === 0) {
      return {
        isLocalOnly: false,
        isMixed: false,
        nextFacilityId: tote.destinationFacilityId ?? null,
      };
    }

    const orders = await tx.order.findMany({
      where: { id: { in: uniqueOrderIds } },
      include: {
        service: { select: { serviceCode: true } },
        destinationFacility: {
          include: {
            address: true,
            facilityType: true,
            parentFacility: { include: { facilityType: true, parentFacility: true } },
          },
        },
        originFacility: {
          include: {
            address: true,
            facilityType: true,
            parentFacility: { include: { facilityType: true, parentFacility: true } },
          },
        },
        pickupAddress: {
          include: { wardRelation: { include: { province: { include: { administrativeRegion: true } } } } },
        },
        deliveryAddress: {
          include: { wardRelation: { include: { province: { include: { administrativeRegion: true } } } } },
        },
      },
    });

    const destIds = new Set<string>();
    let hasLocalPkg = false;

    for (const ord of orders) {
      const res = await resolveOrderNextFacilityId(ord, tote.facilityId, {
        zoneCode: tote.zoneCode,
        facilityTypeCode: facType,
        facilityProvinceCode: facProv,
        parentFacilityId: facParentId,
      });
      if (res.isLocalDelivery) {
        hasLocalPkg = true;
      } else if (res.nextFacilityId) {
        destIds.add(res.nextFacilityId);
      }
    }

    if (destIds.size > 1 || (hasLocalPkg && destIds.size > 0)) {
      return { isLocalOnly: false, isMixed: true, nextFacilityId: null };
    }

    if (hasLocalPkg && destIds.size === 0) {
      return { isLocalOnly: true, isMixed: false, nextFacilityId: null };
    }

    const pkgDestId = destIds.size === 1 ? Array.from(destIds)[0] : null;
    if (tote.destinationFacilityId && pkgDestId && tote.destinationFacilityId !== pkgDestId) {
      return { isLocalOnly: false, isMixed: true, nextFacilityId: null };
    }

    return {
      isLocalOnly: false,
      isMixed: false,
      nextFacilityId: tote.destinationFacilityId ?? pkgDestId ?? null,
    };
  }

  /**
   * Shared guard (C2) for ALL paths loading a tote onto a truck:
   * - Locks ToteBag row (FOR UPDATE) & verifies status === SEALED
   * - Enforces destination homogeneity inside tote & alignment with shipment.destinationFacilityId
   * - Computes effective tote load (goods + tare) & outer physical volume (m³)
   * - Enforces refrigeration, <=100% weight, and <=100% outer volume via validateAddToteToTruck
   */
  private async assertToteCanBeLoaded(
    tx: Prisma.TransactionClient,
    params: {
      tote: {
        id: string;
        toteCode: string;
        zoneCode: string;
        facilityId?: string | null;
        destinationFacilityId?: string | null;
        storageType: any;
        status: ToteStatus;
        innerLengthCm: any;
        innerWidthCm: any;
        innerHeightCm: any;
        outerLengthCm?: any;
        outerWidthCm?: any;
        outerHeightCm?: any;
        maxWeightKg: any;
        tareWeightKg: any;
        currentWeightKg: any;
        currentVolumeCm3: any;
      };
      vehicleInput: TruckVehicleInput;
      currentlyLoadedTotes: TruckToteInput[];
      runtimeConfig: WarehouseRuntimeConfig;
      availableVehicles: CandidateVehicleInput[];
      expectedDestinationFacilityId?: string | null;
      preResolvedDestinationId?: string | null;
    }
  ): Promise<{
    allowed: boolean;
    blockReasonCode?:
      | TruckBlockReasonCode
      | 'TOTE_ALREADY_LOADED'
      | 'TOTE_NOT_SEALED'
      | 'TOTE_LOCAL_NOT_FOR_LINEHAUL'
      | 'TOTE_MIXED_DESTINATION'
      | 'TOTE_DESTINATION_MISMATCH';
    blockMessage?: string;
    blockDetails?: string;
    incomingEff: EffectiveToteLoad;
    incomingToteInput: TruckToteInput;
    evaluation: TruckLoadEvaluation;
    resolvedDestinationFacilityId?: string | null;
  }> {
    const {
      tote,
      vehicleInput,
      currentlyLoadedTotes,
      runtimeConfig,
      availableVehicles,
      expectedDestinationFacilityId,
      preResolvedDestinationId,
    } = params;
    const shortCode = extractShortToteCode(tote.toteCode);

    const lockedTotes = await tx.$queryRaw<Array<{ id: string; status: string }>>`
      SELECT id, status::text FROM "tote_bags" WHERE id = ${tote.id}::uuid FOR UPDATE
    `;
    const lockedStatus = lockedTotes[0]?.status;

    const incomingEff = await cratePackingService.getEffectiveToteLoad(tote, runtimeConfig, tx);
    const incomingToteInput: TruckToteInput = {
      toteId: incomingEff.toteId,
      toteCode: incomingEff.toteCode,
      shortCode: incomingEff.shortCode,
      storageType: incomingEff.storageType,
      goodsWeightKg: incomingEff.goodsWeightKg,
      tareWeightKg: incomingEff.tareWeightKg,
      outerLengthCm: incomingEff.outerLengthCm,
      outerWidthCm: incomingEff.outerWidthCm,
      outerHeightCm: incomingEff.outerHeightCm,
      volumeM3: incomingEff.volumeM3,
    };

    if (lockedStatus === 'LOADED') {
      const evalCurrent = evaluateTruckLoad(
        vehicleInput,
        currentlyLoadedTotes,
        runtimeConfig.truckLoadConfig,
        availableVehicles
      );
      const formatted = formatWarehouseErrorMessage('TOTE_ALREADY_LOADED', { shortCode });
      return {
        allowed: false,
        blockReasonCode: 'TOTE_ALREADY_LOADED',
        blockMessage: formatted.message,
        blockDetails: formatted.details,
        incomingEff,
        incomingToteInput,
        evaluation: evalCurrent,
      };
    }

    if (lockedStatus !== 'SEALED') {
      const evalCurrent = evaluateTruckLoad(
        vehicleInput,
        currentlyLoadedTotes,
        runtimeConfig.truckLoadConfig,
        availableVehicles
      );
      const formatted = formatWarehouseErrorMessage('TOTE_NOT_SEALED', { shortCode });
      return {
        allowed: false,
        blockReasonCode: 'TOTE_NOT_SEALED',
        blockMessage: formatted.message,
        blockDetails: formatted.details,
        incomingEff,
        incomingToteInput,
        evaluation: evalCurrent,
      };
    }

    // Destination homogeneity & linehaul-vs-LOCAL guard
    let resolvedDestId = preResolvedDestinationId ?? tote.destinationFacilityId ?? null;
    if (!resolvedDestId || (tote.zoneCode || '').toUpperCase().includes('LOCAL')) {
      const routingCheck = await this.resolveToteRoutingDestination(tx, tote);
      if (routingCheck.isLocalOnly || (!routingCheck.isMixed && !routingCheck.nextFacilityId)) {
        const evalCurrent = evaluateTruckLoad(
          vehicleInput,
          currentlyLoadedTotes,
          runtimeConfig.truckLoadConfig,
          availableVehicles
        );
        const formatted = formatWarehouseErrorMessage('TOTE_LOCAL_NOT_FOR_LINEHAUL', { shortCode });
        return {
          allowed: false,
          blockReasonCode: 'TOTE_LOCAL_NOT_FOR_LINEHAUL',
          blockMessage: formatted.message,
          blockDetails: formatted.details,
          incomingEff,
          incomingToteInput,
          evaluation: evalCurrent,
        };
      }
      if (routingCheck.isMixed) {
        const evalCurrent = evaluateTruckLoad(
          vehicleInput,
          currentlyLoadedTotes,
          runtimeConfig.truckLoadConfig,
          availableVehicles
        );
        const formatted = formatWarehouseErrorMessage('TOTE_MIXED_DESTINATION', { shortCode });
        return {
          allowed: false,
          blockReasonCode: 'TOTE_MIXED_DESTINATION',
          blockMessage: formatted.message,
          blockDetails: formatted.details,
          incomingEff,
          incomingToteInput,
          evaluation: evalCurrent,
        };
      }
      resolvedDestId = routingCheck.nextFacilityId;
    } else if (!preResolvedDestinationId) {
      // Even when ToteBag.destinationFacilityId is set, verify no legacy mixed-destination scan slipped in
      const routingCheck = await this.resolveToteRoutingDestination(tx, tote);
      if (routingCheck.isMixed) {
        const evalCurrent = evaluateTruckLoad(
          vehicleInput,
          currentlyLoadedTotes,
          runtimeConfig.truckLoadConfig,
          availableVehicles
        );
        const formatted = formatWarehouseErrorMessage('TOTE_MIXED_DESTINATION', { shortCode });
        return {
          allowed: false,
          blockReasonCode: 'TOTE_MIXED_DESTINATION',
          blockMessage: formatted.message,
          blockDetails: formatted.details,
          incomingEff,
          incomingToteInput,
          evaluation: evalCurrent,
        };
      }
    }

    if (expectedDestinationFacilityId && resolvedDestId && resolvedDestId !== expectedDestinationFacilityId) {
      const evalCurrent = evaluateTruckLoad(
        vehicleInput,
        currentlyLoadedTotes,
        runtimeConfig.truckLoadConfig,
        availableVehicles
      );
      const facs = await tx.facility.findMany({
        where: { id: { in: [resolvedDestId, expectedDestinationFacilityId] } },
        select: { id: true, facilityName: true },
      });
      const facMap = new Map(facs.map((f) => [f.id, f.facilityName]));
      const formatted = formatWarehouseErrorMessage('TOTE_DESTINATION_MISMATCH', {
        shortCode,
        toteDestName: facMap.get(resolvedDestId),
        shipmentDestName: facMap.get(expectedDestinationFacilityId),
      });
      return {
        allowed: false,
        blockReasonCode: 'TOTE_DESTINATION_MISMATCH',
        blockMessage: formatted.message,
        blockDetails: formatted.details,
        incomingEff,
        incomingToteInput,
        evaluation: evalCurrent,
      };
    }

    const truckCheck = validateAddToteToTruck(
      vehicleInput,
      currentlyLoadedTotes,
      incomingToteInput,
      runtimeConfig.truckLoadConfig,
      availableVehicles
    );

    if (!truckCheck.allowed) {
      const fallback = formatWarehouseErrorMessage('TRUCK_LOAD_BLOCKED', { shortCode });
      return {
        allowed: false,
        blockReasonCode: truckCheck.blockReasonCode,
        blockMessage: truckCheck.blockMessage || fallback.message,
        blockDetails: truckCheck.blockDetails,
        incomingEff,
        incomingToteInput,
        evaluation: truckCheck.evaluation,
      };
    }

    return {
      allowed: true,
      incomingEff,
      incomingToteInput,
      evaluation: truckCheck.evaluation,
      resolvedDestinationFacilityId: resolvedDestId,
    };
  }

  /**
   * Shared mutator (C2) for ALL paths marking a tote LOADED onto a shipment:
   * - Updates ToteBag.status = LOADED
   * - Binds WarehouseScan.shipmentId = shipmentId
   * - Upserts ShipmentPackage rows for all packages inside the tote
   * - Optionally marks packages & parent orders IN_TRANSIT (used by mid-route auto-load during Gate Out)
   */
  private async applyToteLoad(
    tx: Prisma.TransactionClient,
    params: {
      toteId: string;
      shipmentId: string;
      packages: Array<{ packageId: string; orderId?: string | null }>;
      markPackagesInTransit?: boolean;
    }
  ): Promise<void> {
    const { toteId, shipmentId, packages, markPackagesInTransit = false } = params;

    await tx.toteBag.update({
      where: { id: toteId },
      data: { status: ToteStatus.LOADED },
    });

    await tx.warehouseScan.updateMany({
      where: { toteBagId: toteId },
      data: { shipmentId },
    });

    const seenPkgIds = new Set<string>();
    for (const item of packages) {
      if (!item.packageId || seenPkgIds.has(item.packageId)) continue;
      seenPkgIds.add(item.packageId);

      const existingSP = await tx.shipmentPackage.findFirst({
        where: { packageId: item.packageId },
      });

      if (existingSP) {
        await tx.shipmentPackage.update({
          where: { id: existingSP.id },
          data: { shipmentId },
        });
      } else {
        await tx.shipmentPackage.create({
          data: { shipmentId, packageId: item.packageId },
        });
      }

      if (markPackagesInTransit) {
        await tx.package.update({
          where: { id: item.packageId },
          data: { currentFacilityId: null, currentZoneId: null },
        });
        if (item.orderId) {
          const ord = await tx.order.findUnique({
            where: { id: item.orderId },
            select: {
              status: true,
              service: { select: { serviceCode: true } },
            },
          });
          const isTerminal = Boolean(ord?.status && TERMINAL_ORDER_STATUSES.has(ord.status));
          const isReturningPkg = isStandardReturningOrder({
            status: ord?.status,
            serviceCode: ord?.service?.serviceCode,
          });
          if (!isTerminal && !isReturningPkg) {
            await tx.order.update({
              where: { id: item.orderId },
              data: { status: OrderStatus.IN_TRANSIT },
            });
          }
        }
      }
    }
  }

  /**
   * Update shipment status and log events
   */
  public async updateShipmentStatus(idOrCode: string, userId: string, dto: UpdateShipmentStatusDto) {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idOrCode);
    const shipment = await prisma.shipment.findFirst({
      where: isUuid
        ? { OR: [{ id: idOrCode }, { routeId: idOrCode }], status: { not: ShipmentStatus.CANCELLED } }
        : {
            OR: [{ shipmentCode: idOrCode }, { route: { routeCode: idOrCode } }],
            status: { not: ShipmentStatus.CANCELLED },
          },
      include: {
        originFacility: { select: { id: true, facilityName: true } },
        destinationFacility: { select: { id: true, facilityName: true } },
        route: {
          include: {
            stops: {
              orderBy: { sequence: 'asc' },
              select: { facilityId: true, stopType: true, sequence: true, status: true },
            },
          },
        },
      },
    });

    if (!shipment) {
      throw new NotFoundException(
        'Không tìm thấy chuyến xe này. Chỉ hỗ trợ mã chuyến (SHP-LH-...) hoặc mã tuyến (RT-LH-...).',
        'SHIPMENT_NOT_FOUND',
        `Mã vừa quét: ${idOrCode}.`
      );
    }

    if (dto.status === ShipmentStatus.IN_TRANSIT || dto.status === ShipmentStatus.AT_HUB) {
      const actorStaff = await prisma.staff.findUnique({
        where: { userId },
        select: {
          assignedFacilityId: true,
          assignedFacility: { select: { id: true, facilityName: true } },
        },
      });
      let actorFacility: { id: string; facilityName: string | null } | null = actorStaff?.assignedFacility
        ? {
            id: actorStaff.assignedFacility.id,
            facilityName: actorStaff.assignedFacility.facilityName,
          }
        : null;
      if (!actorFacility) {
        const managedFacility = await prisma.facility.findFirst({
          where: { managerUserId: userId },
          select: { id: true, facilityName: true },
        });
        if (managedFacility) {
          actorFacility = { id: managedFacility.id, facilityName: managedFacility.facilityName };
        }
      }

      const guardRes = evaluateShipmentScanGuard({
        targetStatus: dto.status,
        shipment: {
          shipmentCode: shipment.shipmentCode,
          status: shipment.status,
          originFacilityId: shipment.originFacilityId,
          destinationFacilityId: shipment.destinationFacilityId,
          originFacilityName: shipment.originFacility?.facilityName || null,
          destinationFacilityName: shipment.destinationFacility?.facilityName || null,
        },
        routeStops: shipment.route?.stops || [],
        actorFacility,
      });

      if (!guardRes.allowed) {
        throw new BadRequestException(guardRes.message, [], guardRes.errorCode, guardRes.details);
      }
    }

    const runtimeConfig = await warehouseConfigService.getRuntimeConfig();
    let preDispatchLoadSummary: ShipmentLoadSummary | null = null;
    let underloadConfirmed = false;
    let unconfirmedUnderload = false;
    let underloadAuditNote = '';

    if (dto.status === 'IN_TRANSIT') {
      preDispatchLoadSummary = await this.getShipmentLoadSummary(
        shipment.id,
        prisma,
        runtimeConfig
      );

      // Block dispatch if overloaded (>100%) or frozen tote on non-refrigerated truck
      if (preDispatchLoadSummary.evaluation.blockingErrors.length > 0) {
        throw new BadRequestException(
          preDispatchLoadSummary.evaluation.blockingErrors.join(' '),
          [],
          'TRUCK_LOAD_BLOCKED'
        );
      }

      if (preDispatchLoadSummary.evaluation.isUnderloaded) {
        const pct =
          preDispatchLoadSummary.evaluation.weightRatio !== null
            ? Math.round(preDispatchLoadSummary.evaluation.weightRatio * 100)
            : 0;
        const missingKg = preDispatchLoadSummary.evaluation.missingWeightToMinKg;
        const warningMsg = formatWarehouseErrorMessage('UNDERLOAD_CONFIRM_REQUIRED', {
          weightRatio: preDispatchLoadSummary.evaluation.weightRatio,
          minLoadRatio: runtimeConfig.truckLoadConfig.minLoadRatio,
          missingWeightKg: missingKg,
        }).message;

        const effectiveConfirmUnderload =
          dto.confirmUnderload !== undefined
            ? dto.confirmUnderload
            : runtimeConfig.allowLegacyUnderloadClient
              ? undefined
              : false;

        if (effectiveConfirmUnderload === false) {
          // Strict client (Step 4 Web UI / explicit opt-in) OR legacy switch disabled -> return 409 with full metrics & suggestions
          return {
            requiresUnderloadConfirm: true as const,
            message: warningMsg,
            loadSummary: preDispatchLoadSummary,
          };
        }

        const actorStaff = await prisma.staff.findUnique({
          where: { userId },
          select: { fullName: true, employeeCode: true },
        });
        const actorLabel = actorStaff
          ? `${actorStaff.fullName} (${actorStaff.employeeCode})`
          : `User ${userId}`;

        if (effectiveConfirmUnderload === true) {
          underloadConfirmed = true;
          underloadAuditNote = `[XÁC NHẬN XUẤT XE THIẾU TẢI] ${actorLabel} đã xác nhận xuất xe ở mức ${pct}% tải (thiếu ~${missingKg} kg).`;
          console.log(`[TruckLoad] ${underloadAuditNote} shipment=${shipment.shipmentCode}`);
        } else {
          // Backwards compatibility when TRUCK_UNDERLOAD_ALLOW_LEGACY_CLIENT = true
          unconfirmedUnderload = true;
          underloadAuditNote = `[XUẤT XE THIẾU TẢI KHÔNG XÁC NHẬN - LEGACY CLIENT] ${actorLabel} xuất xe ở mức ${pct}% tải (thiếu ~${missingKg} kg).`;
          console.warn(`[TruckLoad] ${underloadAuditNote} shipment=${shipment.shipmentCode}`);
        }
      }
    }

    // Lookup TrackingEventType and Meta from Centralized Map Constants
    const eventType = SHIPMENT_TO_TRACKING_EVENT_MAP[dto.status] || ('EXCEPTION_OCCURRED' as any);
    const eventMeta = TRACKING_EVENT_CONFIG[eventType as string];
    const baseDescription = dto.notes || eventMeta?.defaultDesc || 'Cập nhật trạng thái vận đơn';
    const description = underloadAuditNote
      ? `${baseDescription} | ${underloadAuditNote}`
      : baseDescription;

    const result = await withDbRetry(() => prisma.$transaction(async (tx) => {
      if (dto.status === 'IN_TRANSIT') {
        await this.acquireTruckLoadLock(tx, preDispatchLoadSummary?.vehicle?.id, shipment.createdBy);
        await tx.$queryRaw`SELECT id FROM "shipments" WHERE id = ${shipment.id}::uuid FOR UPDATE`;
      }

      const autoLoadLoadedToteCodes: string[] = [];
      const autoLoadSkippedTotes: Array<{
        toteId: string;
        toteCode: string;
        shortCode: string;
        reasonCode: string;
        message: string;
      }> = [];
      const autoLoadWarnings: string[] = [];

      // 1. Update Shipment status
      const updatedShipment = await tx.shipment.update({
        where: { id: shipment.id },
        data: {
          status: dto.status,
          updatedBy: userId,
        },
      });

      // 2. Create TrackingEvent
      await tx.trackingEvent.create({
        data: {
          shipmentId: shipment.id,
          eventType,
          description,
          latitude: dto.latitude || null,
          longitude: dto.longitude || null,
          createdAt: new Date(),
          createdBy: userId,
        },
      });

      // 3. Update all packages parent Order status based on shipment transitions
      const shipmentPackages = await tx.shipmentPackage.findMany({
        where: { shipmentId: shipment.id },
        include: {
          package: {
            include: {
              order: {
                select: {
                  id: true,
                  status: true,
                  service: { select: { serviceCode: true } },
                },
              },
            },
          },
        },
      });

      // 3. Determine staff facility context
      let targetFacilityId: string | null = null;
      const staffUser = await tx.staff.findUnique({ where: { userId } });
      if (staffUser?.assignedFacilityId) {
        targetFacilityId = staffUser.assignedFacilityId;
      } else {
        const managedFacility = await tx.facility.findFirst({ where: { managerUserId: userId } });
        if (managedFacility) {
          targetFacilityId = managedFacility.id;
        } else if (shipment.destinationFacilityId) {
          targetFacilityId = shipment.destinationFacilityId;
        } else if (shipment.originFacilityId) {
          targetFacilityId = shipment.originFacilityId;
        }
      }

      // 3. Update all packages parent Order status based on shipment transitions (using Centralized Sync Map)
      let inboundReceivingZone: { zoneCode: string; zoneName: string } | null = null;
      const orderSyncMeta = SHIPMENT_TO_ORDER_SYNC_MAP[dto.status];
      if (orderSyncMeta) {
        const reason = orderSyncMeta.getReason(shipment.shipmentCode, dto.notes);

        if (targetFacilityId) {
          const targetFacilityObj = await tx.facility.findUnique({
            where: { id: targetFacilityId },
            select: { facilityName: true },
          });
          const facName = targetFacilityObj?.facilityName || 'Bưu cục / Kho tổng';

          if (dto.status === 'IN_TRANSIT') {
            // 🚚 NGHIỆP VỤ XUẤT KHO TRUNG CHUYỂN (GATE OUT):
            // Hàng hóa rời kho lên xe tải -> currentFacilityId = null, lý do xuất kho
            for (const sp of shipmentPackages) {
              const syncResolution = resolveSyncedShipmentOrderStatus(
                sp.package.order,
                orderSyncMeta.orderStatus,
                facName,
                shipment.shipmentCode,
                'OUTBOUND'
              );

              await tx.package.update({
                where: { id: sp.package.id },
                data: {
                  currentFacilityId: null,
                  currentZoneId: null,
                },
              });

              if (!syncResolution.isTerminal) {
                await tx.order.update({
                  where: { id: sp.package.orderId },
                  data: { status: syncResolution.nextOrderStatus },
                });

                await tx.orderStatusHistory.create({
                  data: {
                    orderId: sp.package.orderId,
                    status: syncResolution.nextOrderStatus,
                    changedByUserId: userId,
                    reason: syncResolution.reason,
                  },
                });
              }
            }
          } else {
            // 🏢 NGHIỆP VỤ NHẬP KHO TIẾP NHẬN (GATE IN / AT_HUB):
            const receivingZone = await tx.facilityZone.findFirst({
              where: {
                facilityId: targetFacilityId,
                zoneType: 'RECEIVING',
              },
            });
            if (receivingZone) {
              inboundReceivingZone = {
                zoneCode: receivingZone.zoneCode,
                zoneName: receivingZone.zoneName,
              };
            }

            // Không tự tạo sọt kiểu cũ (TOTE-<FAC>-<ZONE>-001) khi quét nhập kho chuyến xe trung chuyển.
            // Các kiện nhập kho được ghi nhận ở WarehouseScan (toteBagId = null) và cập nhật vị trí receivingZone.

            const existingShipmentScan = await tx.warehouseScan.findFirst({
              where: {
                facilityId: targetFacilityId,
                shipmentId: shipment.id,
                packageId: null,
              },
            });

            if (!existingShipmentScan) {
              await tx.warehouseScan.create({
                data: {
                  facilityId: targetFacilityId,
                  shipmentId: shipment.id,
                  scannedBy: userId,
                },
              });
            }

            for (const sp of shipmentPackages) {
              const alreadySortedAtTargetFacility =
                sp.package.currentFacilityId === targetFacilityId &&
                Boolean(sp.package.currentZoneId);
              const syncResolution = resolveSyncedShipmentOrderStatus(
                sp.package.order,
                orderSyncMeta.orderStatus,
                facName,
                shipment.shipmentCode,
                'INBOUND'
              );

              if (!syncResolution.isTerminal) {
                await tx.order.update({
                  where: { id: sp.package.orderId },
                  data: { status: syncResolution.nextOrderStatus },
                });
              }

              await tx.package.update({
                where: { id: sp.package.id },
                data: {
                  currentFacilityId: targetFacilityId,
                  currentZoneId: alreadySortedAtTargetFacility
                    ? sp.package.currentZoneId
                    : (receivingZone?.id || sp.package.currentZoneId),
                },
              });

              const existingPkgScan = await tx.warehouseScan.findFirst({
                where: {
                  facilityId: targetFacilityId,
                  packageId: sp.package.id,
                  shipmentId: shipment.id,
                },
              });

              if (!existingPkgScan) {
                await tx.warehouseScan.create({
                  data: {
                    facilityId: targetFacilityId,
                    shipmentId: shipment.id,
                    packageId: sp.package.id,
                    toteBagId: null,
                    scannedBy: userId,
                  },
                });
              }

              if (!alreadySortedAtTargetFacility && !syncResolution.isTerminal) {
                await tx.orderStatusHistory.create({
                  data: {
                    orderId: sp.package.orderId,
                    status: syncResolution.nextOrderStatus,
                    changedByUserId: userId,
                    reason: syncResolution.reason,
                  },
                });
              }
            }
          }

          // Update or create ShipmentTransfer only when Nhập kho (AT_HUB) arrives at an intermediate/destination facility
          if (dto.status === 'AT_HUB' && shipment.originFacilityId && shipment.originFacilityId !== targetFacilityId) {
            const existingTransfer = await tx.shipmentTransfer.findFirst({
              where: {
                shipmentId: shipment.id,
                toFacilityId: targetFacilityId,
              },
            });

            if (existingTransfer) {
              await tx.shipmentTransfer.update({
                where: { id: existingTransfer.id },
                data: {
                  status: TransferStatus.ARRIVED,
                  arrivedAt: new Date(),
                  receivedBy: userId,
                },
              });
            } else {
              await tx.shipmentTransfer.create({
                data: {
                  shipmentId: shipment.id,
                  fromFacilityId: shipment.originFacilityId,
                  toFacilityId: targetFacilityId,
                  status: TransferStatus.ARRIVED,
                  dispatchedAt: shipment.createdAt || new Date(),
                  arrivedAt: new Date(),
                  receivedBy: userId,
                },
              });
            }
          }
        }
      }

      // 3.1 Update associated Route and RouteStops in PostgreSQL DB
      if (shipment.routeId) {
        if (dto.status === 'IN_TRANSIT') {
          // Khi Nhân viên Kho Web quét xuất bến (IN_TRANSIT):
          // Cập nhật RouteStop của kho đang quét sang DEPARTED
          if (targetFacilityId) {
            await tx.routeStop.updateMany({
              where: { routeId: shipment.routeId, facilityId: targetFacilityId },
              data: { status: 'DEPARTED', departedAt: new Date() },
            });

            // Nếu kho đang quét là trạm ghé trung chuyển (hoặc có sọt SEALED chờ bốc tại kho),
            // chỉ tự động nạp các sọt SEALED CÙNG ĐIỂM ĐẾN với chuyến xe (bỏ qua LOCAL và sọt khác hướng).
            // Sọt bị chặn (FROZEN lên xe thường, vượt tải, vượt thể tích) -> BỎ QUA + ghi warnings/audit, KHÔNG làm fail cả chuyến.
            const localSealedTotes = await tx.toteBag.findMany({
              where: {
                facilityId: targetFacilityId,
                status: 'SEALED',
                NOT: { zoneCode: { contains: 'LOCAL' } },
                ...(shipment.destinationFacilityId
                  ? {
                      OR: [
                        { destinationFacilityId: shipment.destinationFacilityId },
                        { destinationFacilityId: null },
                      ],
                    }
                  : {}),
              },
              include: { warehouseScans: { include: { package: true } } },
              orderBy: { createdAt: 'asc' },
            });

            if (localSealedTotes.length > 0) {
              const vehicleRowForAutoLoad = preDispatchLoadSummary?.vehicle || null;
              const vehicleInputForAutoLoad: TruckVehicleInput = vehicleRowForAutoLoad
                ? {
                    vehicleId: vehicleRowForAutoLoad.id,
                    vehicleCode: vehicleRowForAutoLoad.vehicleCode,
                    plateNumber: vehicleRowForAutoLoad.plateNumber,
                    maxWeightKg: vehicleRowForAutoLoad.maxWeightKg,
                    maxVolumeM3: vehicleRowForAutoLoad.maxVolumeM3,
                    isRefrigerated: vehicleRowForAutoLoad.isRefrigerated,
                  }
                : {
                    vehicleId: null,
                    vehicleCode: null,
                    plateNumber: null,
                    maxWeightKg: null,
                    maxVolumeM3: null,
                    isRefrigerated: null,
                  };

              const availableVehiclesForAutoLoad = await this.findIdleFacilityVehicles(
                targetFacilityId || shipment.originFacilityId,
                vehicleRowForAutoLoad?.id,
                tx
              );

              const cumulativeLoadedTotes = await this.buildLoadedTruckTotes(
                tx,
                shipment.id,
                runtimeConfig
              );

              for (const lt of localSealedTotes) {
                const check = await this.assertToteCanBeLoaded(tx, {
                  tote: lt,
                  vehicleInput: vehicleInputForAutoLoad,
                  currentlyLoadedTotes: cumulativeLoadedTotes,
                  runtimeConfig,
                  availableVehicles: availableVehiclesForAutoLoad,
                  expectedDestinationFacilityId: shipment.destinationFacilityId ?? null,
                });

                if (!check.allowed) {
                  const reasonCode = check.blockReasonCode || 'TRUCK_LOAD_BLOCKED';
                  // Sọt thuộc hướng/tuyến khác hoặc giao nội phường chỉ đơn giản là không thuộc chuyến này -> bỏ qua êm, không cảnh báo nhầm
                  if (
                    reasonCode === 'TOTE_DESTINATION_MISMATCH' ||
                    reasonCode === 'TOTE_LOCAL_NOT_FOR_LINEHAUL'
                  ) {
                    continue;
                  }
                  const msg = WarehouseMessages.autoLoadSkippedSingle(
                    check.incomingEff.shortCode,
                    reasonCode
                  );
                  autoLoadSkippedTotes.push({
                    toteId: lt.id,
                    toteCode: lt.toteCode,
                    shortCode: check.incomingEff.shortCode,
                    reasonCode,
                    message: msg,
                  });
                  continue;
                }

                await this.applyToteLoad(tx, {
                  toteId: lt.id,
                  shipmentId: shipment.id,
                  packages: lt.warehouseScans
                    .filter((ws) => Boolean(ws.packageId))
                    .map((ws) => ({
                      packageId: ws.packageId!,
                      orderId: ws.package?.orderId ?? null,
                    })),
                  markPackagesInTransit: true,
                });
                cumulativeLoadedTotes.push(check.incomingToteInput);
                autoLoadLoadedToteCodes.push(lt.toteCode);
              }

              if (autoLoadSkippedTotes.length > 0) {
                const groupedWarning = WarehouseMessages.autoLoadSkippedSummary(autoLoadSkippedTotes);
                if (groupedWarning) {
                  autoLoadWarnings.push(groupedWarning);
                }
                const skipSummary = autoLoadSkippedTotes
                  .map((s) => `${s.shortCode} (${s.reasonCode}: ${s.message})`)
                  .join('; ');
                const auditMsg = `[BỎ QUA TỰ NẠP SỌT TRUNG CHUYỂN] Đã bỏ qua ${autoLoadSkippedTotes.length} sọt không đủ điều kiện lên xe: ${skipSummary}`;
                console.warn(`[TruckLoad] ${auditMsg} shipment=${shipment.shipmentCode}`);
                await tx.trackingEvent.create({
                  data: {
                    shipmentId: shipment.id,
                    eventType: TrackingEventType.EXCEPTION_OCCURRED,
                    description: auditMsg,
                    latitude: dto.latitude || null,
                    longitude: dto.longitude || null,
                    createdAt: new Date(),
                    createdBy: userId,
                  },
                });
              }
            }
          } else {
            await tx.routeStop.updateMany({
              where: { routeId: shipment.routeId, sequence: 1 },
              data: { status: 'DEPARTED', departedAt: new Date() },
            });
          }

          await tx.route.update({
            where: { id: shipment.routeId },
            data: { status: 'IN_PROGRESS', actualStartAt: new Date() },
          });

          // Update or create active ShipmentTransfer leg to IN_TRANSIT with dispatchedAt
          const transferFromFacilityId = targetFacilityId || shipment.originFacilityId;
          const existingTransfer = transferFromFacilityId
            ? await tx.shipmentTransfer.findFirst({
                where: {
                  shipmentId: shipment.id,
                  fromFacilityId: transferFromFacilityId,
                },
              })
            : await tx.shipmentTransfer.findFirst({
                where: { shipmentId: shipment.id },
              });
          if (existingTransfer) {
            await tx.shipmentTransfer.update({
              where: { id: existingTransfer.id },
              data: {
                status: TransferStatus.IN_TRANSIT,
                dispatchedAt: new Date(),
              },
            });
          } else if (transferFromFacilityId && shipment.destinationFacilityId) {
            await tx.shipmentTransfer.create({
              data: {
                shipmentId: shipment.id,
                fromFacilityId: transferFromFacilityId,
                toFacilityId: shipment.destinationFacilityId,
                status: TransferStatus.IN_TRANSIT,
                dispatchedAt: new Date(),
              },
            });
          }
        } else if (dto.status === 'AT_HUB' || dto.status === 'DELIVERED') {
          const isIntermediateArrival =
            Boolean(targetFacilityId) &&
            Boolean(shipment.destinationFacilityId) &&
            targetFacilityId !== shipment.destinationFacilityId;

          if (isIntermediateArrival && targetFacilityId) {
            await tx.routeStop.updateMany({
              where: { routeId: shipment.routeId, facilityId: targetFacilityId },
              data: { status: RouteStopStatus.ARRIVED, arrivedAt: new Date() },
            });
          } else {
            // Khi Nhân viên Kho Đích Web quét nhập bến (AT_HUB):
            // Hoàn thành RouteStop điểm đích (sequence >= 2) sang DEPARTED
            await tx.routeStop.updateMany({
              where: { routeId: shipment.routeId, sequence: { gte: 2 } },
              data: { status: 'DEPARTED', arrivedAt: new Date() },
            });
          }
          // Lưu ý: Tuyến đường (Route) vẫn giữ ở trạng thái IN_PROGRESS để Tài xế sau khi dỡ hàng xong
          // sẽ tự tay bấm nút "CHỐT HOÀN THÀNH CHUYẾN ĐI" trên App Mobile.
        }
      }

      // 4. Dynamic Mid-Route Consolidation Check (< 80% Truck Utilization for 6-Region Network)
      // Chỉ xét chèn trạm ghé trung gian lúc xe mới bắt đầu xuất bến từ kho gốc (chưa phải đang tiếp tục từ trạm trung gian).
      let consolidatedAdded = false;
      let intermediateFacilityName = '';

      const isInitialOriginDispatchForMidRoute =
        (!targetFacilityId || targetFacilityId === shipment.originFacilityId) &&
        (shipment.status === ShipmentStatus.CREATED || shipment.status === ShipmentStatus.ASSIGNED);

      if (
        dto.status === 'IN_TRANSIT' &&
        isInitialOriginDispatchForMidRoute &&
        shipment.routeId &&
        shipment.originFacilityId &&
        shipment.destinationFacilityId
      ) {
        const originFac = await tx.facility.findUnique({
          where: { id: shipment.originFacilityId },
          include: { facilityType: true },
        });
        const destFac = await tx.facility.findUnique({
          where: { id: shipment.destinationFacilityId },
          include: { facilityType: true },
        });

        // 🛡️ CHỈ ÁP DỤNG DUY NHẤT CHO TUYẾN LIÊN MIỀN GIỮA 2 TỔNG KHO MIỀN (SORTING_CENTER - CẤP 1)
        // Tuyệt đối KHÔNG áp dụng cho tuyến Cấp 3 (Bưu cục) hoặc Cấp 2 (Kho Tổng Tỉnh/TP)
        const isInterRegionSortingCenter =
          originFac?.facilityType?.typeCode === 'SORTING_CENTER' &&
          destFac?.facilityType?.typeCode === 'SORTING_CENTER' &&
          originFac?.regionSequence != null &&
          destFac?.regionSequence != null;

        if (isInterRegionSortingCenter) {
          const seqA = originFac.regionSequence!;
          const seqB = destFac.regionSequence!;

          // Check if non-adjacent regions (|seqA - seqB| > 1) e.g. South (2) -> North (5)
          if (Math.abs(seqA - seqB) > 1) {
            const scans = await tx.warehouseScan.findMany({
              where: { shipmentId: shipment.id, toteBagId: { not: null } },
            });
            const toteIds = new Set(scans.map(s => s.toteBagId));
            const loadedTotesCount = toteIds.size;

            // Threshold: use actual vehicle weightRatio < TRUCK_MIN_LOAD_RATIO (default 80%);
            // fallback to legacy `loadedTotesCount < 4` when vehicle has no maxWeight configured.
            const isUnderloadedForMidRoute =
              preDispatchLoadSummary?.evaluation.weightRatio !== null &&
              preDispatchLoadSummary?.evaluation.weightRatio !== undefined
                ? preDispatchLoadSummary.evaluation.weightRatio <
                  runtimeConfig.truckLoadConfig.minLoadRatio - 1e-6
                : loadedTotesCount < 4;

            if (isUnderloadedForMidRoute) {
              const intermediateHubs = await tx.facility.findMany({
                where: {
                  facilityType: { typeCode: 'SORTING_CENTER' },
                  regionSequence: {
                    gt: Math.min(seqA, seqB),
                    lt: Math.max(seqA, seqB),
                  },
                  operatingStatus: 'ACTIVE',
                },
                include: {
                  address: true,
                  toteBags: { where: { status: 'SEALED' } },
                },
                orderBy: {
                  regionSequence: seqA < seqB ? 'asc' : 'desc',
                },
              });

              if (intermediateHubs.length > 0) {
                const targetHub = intermediateHubs.find(h => h.toteBags.length > 0) || intermediateHubs[0];
                const existingStop = await tx.routeStop.findFirst({
                  where: { routeId: shipment.routeId, facilityId: targetHub.id },
                });

                if (!existingStop) {
                  await tx.routeStop.updateMany({
                    where: { routeId: shipment.routeId, sequence: { gte: 2 } },
                    data: { sequence: 3 },
                  });

                  await tx.routeStop.create({
                    data: {
                      routeId: shipment.routeId,
                      shipmentId: shipment.id,
                      sequence: 2,
                      facilityId: targetHub.id,
                      stopType: 'PICKUP',
                      status: 'PENDING',
                      addressSnapshot: targetHub.address?.addressLine1 || targetHub.facilityName,
                      latitude: targetHub.address?.latitude || 16.0678,
                      longitude: targetHub.address?.longitude || 108.2208,
                    },
                  });

                  await tx.route.update({
                    where: { id: shipment.routeId },
                    data: { totalStops: 3 },
                  });

                  consolidatedAdded = true;
                  intermediateFacilityName = targetHub.facilityName;
                }
              }
            }
          }
        }
      }

      const finalLoadSummary =
        dto.status === 'IN_TRANSIT' && autoLoadLoadedToteCodes.length > 0
          ? await this.getShipmentLoadSummary(shipment.id, tx, runtimeConfig)
          : preDispatchLoadSummary;

      const mergedWarnings = [
        ...(finalLoadSummary?.evaluation.warnings || []),
        ...autoLoadWarnings,
      ];

      return {
        ...updatedShipment,
        ...(dto.status === 'IN_TRANSIT'
          ? { message: WarehouseMessages.dispatchSuccess(shipment.shipmentCode) }
          : {}),
        requiresUnderloadConfirm: false as const,
        consolidatedAdded,
        intermediateFacilityName,
        ...(inboundReceivingZone ? { inboundZone: inboundReceivingZone } : {}),
        ...(finalLoadSummary
          ? {
              loadSummary: finalLoadSummary,
              warnings: mergedWarnings,
              underloadConfirmed,
              underloadConfirmedBy: underloadConfirmed ? userId : null,
              unconfirmedUnderload,
              autoLoadLoadedToteCodes,
              autoLoadSkippedTotes,
            }
          : {}),
      };
    }), 3);

    try {
      const trackingGateway = getTrackingGateway();
      if (trackingGateway) {
        trackingGateway.broadcastRoutesUpdated();
      }
    } catch (e) {
      console.warn('[ShipmentService] Socket broadcast error:', e);
    }

    return result;
  }

  public async deleteShipment(id: string) {
    const shipment = await prisma.shipment.findUnique({
      where: { id },
    });

    if (!shipment) {
      throw new NotFoundException('Không tìm thấy vận đơn để xóa');
    }

    return await prisma.shipment.delete({
      where: { id },
    });
  }

  /**
   * Driver scans Tote Bag QR Code to load Tote into Shipment and confirm transit.
   * Enforces:
   * - Tote must be SEALED (blocks OPEN and already LOADED totes).
   * - Transaction + vehicle/shipment/tote row locking (`FOR UPDATE` + advisory lock) with deadlock retry.
   * - Blocks FROZEN totes onto non-refrigerated vehicles (`isRefrigerated = false`).
   * - Blocks exceeding 100% vehicle maxWeight or 100% maxVolume (using `getEffectiveToteLoad` = goods + tare).
   * - Returns loadMetrics, warnings (<80%, bulky cargo, missing maxWeight), smaller vehicle suggestion & LIFO loading order.
   */
  public async loadToteIntoShipment(driverUserId: string, toteCode: string) {
    const cleanToteCode = (toteCode || '').trim();

    const tote = await prisma.toteBag.findUnique({
      where: { toteCode: cleanToteCode },
    });

    if (!tote) {
      const formatted = formatWarehouseErrorMessage('TOTE_NOT_FOUND', { rawCode: cleanToteCode });
      throw new NotFoundException(formatted.message, 'TOTE_NOT_FOUND', formatted.details);
    }

    const shortToteCode = extractShortToteCode(cleanToteCode);

    if (tote.status === 'LOADED') {
      const formatted = formatWarehouseErrorMessage('TOTE_ALREADY_LOADED', { shortCode: shortToteCode });
      throw new BadRequestException(formatted.message, [], 'TOTE_ALREADY_LOADED');
    }

    if (tote.status !== 'SEALED') {
      const formatted = formatWarehouseErrorMessage('TOTE_NOT_SEALED', { shortCode: shortToteCode });
      throw new BadRequestException(formatted.message, [], 'TOTE_NOT_SEALED');
    }

    const scans = await prisma.warehouseScan.findMany({
      where: { toteBagId: tote.id },
      select: { packageId: true },
    });

    const packageIds = Array.from(
      new Set(scans.map((s) => s.packageId).filter((id): id is string => id !== null))
    );

    if (packageIds.length === 0) {
      const formatted = formatWarehouseErrorMessage('TOTE_EMPTY', { shortCode: shortToteCode });
      throw new BadRequestException(formatted.message, [], 'TOTE_EMPTY');
    }

    const packages = await prisma.package.findMany({
      where: { id: { in: packageIds } },
      include: {
        order: {
          include: {
            destinationFacility: {
              include: {
                address: true,
                facilityType: true,
                parentFacility: {
                  include: {
                    facilityType: true,
                    parentFacility: true,
                  },
                },
              },
            },
            originFacility: {
              include: {
                address: true,
                facilityType: true,
                parentFacility: {
                  include: {
                    facilityType: true,
                    parentFacility: true,
                  },
                },
              },
            },
            pickupAddress: {
              include: {
                wardRelation: {
                  include: {
                    province: true,
                  },
                },
              },
            },
            deliveryAddress: {
              include: {
                wardRelation: {
                  include: {
                    province: true,
                  },
                },
              },
            },
            service: {
              select: {
                serviceCode: true,
              },
            },
          },
        },
      },
    });

    const staff = await prisma.staff.findUnique({
      where: { userId: driverUserId },
      include: { driverTypes: true },
    });

    if (staff) {
      const driverTypesList = staff.driverTypes?.map((dt) => dt.driverType) || [];
      const isLinehaul = driverTypesList.includes('LINEHAUL_TRANSFER' as any) &&
        staff.driverLicenseClass !== 'A1' &&
        staff.driverLicenseClass !== 'A2';
      if (!isLinehaul) {
        throw new ForbiddenException('Chỉ tài xế xe tải trung chuyển mới có quyền bốc sọt lên xe.');
      }
    }

    const driverName = staff?.fullName || 'Tài xế xe tải';

    // Find or auto-create active DriverVehicleAssignment for this driver (include vehicle specs)
    let dva = staff
      ? await prisma.driverVehicleAssignment.findFirst({
          where: { driverId: staff.id, isActive: true },
          include: { vehicle: true },
        })
      : null;

    if (staff && !dva) {
      let vehicle = await prisma.vehicle.findFirst({
        where: { assignedFacilityId: tote.facilityId || undefined, operatingStatus: 'ACTIVE' },
      });
      if (!vehicle) {
        vehicle = await prisma.vehicle.findFirst({ where: { operatingStatus: 'ACTIVE' } });
      }
      if (!vehicle) {
        vehicle = await prisma.vehicle.findFirst();
      }
      if (vehicle) {
        dva = await prisma.driverVehicleAssignment.create({
          data: {
            driverId: staff.id,
            vehicleId: vehicle.id,
            assignedFrom: new Date(),
            isActive: true,
          },
          include: { vehicle: true },
        });
      }
    }

    // =========================================================================
    // THUẬT TOÁN PHÂN GIẢI ĐIỂM ĐẾN TRUNG CHUYỂN LINH HOẠT THEO 4 KỊCH BẢN (3-2-1-1-2-3)
    // Kiểm tra đồng nhất chặng kế tiếp của TẤT CẢ các đơn trong sọt (kể cả chiều RETURNING)
    // =========================================================================
    if ((tote.zoneCode || '').toUpperCase().includes('LOCAL')) {
      const formatted = formatWarehouseErrorMessage('TOTE_LOCAL_NOT_FOR_LINEHAUL', {
        shortCode: shortToteCode,
      });
      throw new BadRequestException(
        formatted.message,
        [],
        'TOTE_LOCAL_NOT_FOR_LINEHAUL',
        formatted.details
      );
    }

    const originFacIdForRouting = tote.facilityId || staff?.assignedFacilityId;
    const originFac = originFacIdForRouting
      ? await prisma.facility.findUnique({
          where: { id: originFacIdForRouting },
          include: { facilityType: true, address: true, parentFacility: true },
        })
      : null;

    const uniqueOrdersMap = new Map<string, NonNullable<(typeof packages)[number]['order']>>();
    for (const pkg of packages) {
      if (pkg.order && !uniqueOrdersMap.has(pkg.order.id)) {
        uniqueOrdersMap.set(pkg.order.id, pkg.order);
      }
    }

    const resolvedDestIds = new Set<string>();
    let hasLocalPkg = false;
    let hasReturningOrder = false;
    let hasForwardOrder = false;
    for (const ord of uniqueOrdersMap.values()) {
      if (TERMINAL_ORDER_STATUSES.has(ord.status)) {
        throw new BadRequestException(
          `Sọt ${shortToteCode} chứa đơn ${ord.orderCode} đã ở trạng thái kết thúc (${ord.status}), không thể bốc lên xe.`,
          [],
          'TRUCK_LOAD_BLOCKED'
        );
      }

      const ordIsReturning = isStandardReturningOrder({
        status: ord.status,
        serviceCode: ord.service?.serviceCode,
      });
      if (ordIsReturning) {
        hasReturningOrder = true;
      } else {
        hasForwardOrder = true;
      }

      const res = await resolveOrderNextFacilityId(ord, originFacIdForRouting, {
        zoneCode: tote.zoneCode,
        facilityTypeCode: originFac?.facilityType?.typeCode,
        facilityProvinceCode: originFac?.provinceCode,
        parentFacilityId: originFac?.parentFacilityId,
      });
      if (res.isLocalDelivery) {
        hasLocalPkg = true;
      } else if (res.nextFacilityId) {
        resolvedDestIds.add(res.nextFacilityId);
      }
    }

    if (hasReturningOrder && hasForwardOrder) {
      throw new BadRequestException(
        `Sọt ${shortToteCode} đang chứa lẫn đơn chiều giao và đơn chuyển hoàn. Vui lòng mở sọt phân loại lại trước khi bốc xe.`,
        [],
        'TOTE_MIXED_DESTINATION'
      );
    }

    if (resolvedDestIds.size > 1 || (hasLocalPkg && resolvedDestIds.size > 0)) {
      const formatted = formatWarehouseErrorMessage('TOTE_MIXED_DESTINATION', {
        shortCode: shortToteCode,
      });
      throw new BadRequestException(
        formatted.message,
        [],
        'TOTE_MIXED_DESTINATION',
        formatted.details
      );
    }

    if (hasLocalPkg && resolvedDestIds.size === 0) {
      const formatted = formatWarehouseErrorMessage('TOTE_LOCAL_NOT_FOR_LINEHAUL', {
        shortCode: shortToteCode,
      });
      throw new BadRequestException(
        formatted.message,
        [],
        'TOTE_LOCAL_NOT_FOR_LINEHAUL',
        formatted.details
      );
    }

    const pkgDestId = resolvedDestIds.size === 1 ? Array.from(resolvedDestIds)[0] : null;
    if (tote.destinationFacilityId && pkgDestId && tote.destinationFacilityId !== pkgDestId) {
      const formatted = formatWarehouseErrorMessage('TOTE_MIXED_DESTINATION', {
        shortCode: shortToteCode,
      });
      throw new BadRequestException(
        formatted.message,
        [],
        'TOTE_MIXED_DESTINATION',
        formatted.details
      );
    }

    const targetDestFacilityId: string | null = tote.destinationFacilityId ?? pkgDestId ?? null;
    if (!targetDestFacilityId) {
      const formatted = formatWarehouseErrorMessage('TRUCK_LOAD_BLOCKED', {
        shortCode: shortToteCode,
      });
      throw new BadRequestException(
        'Không xác định được kho đích cho sọt hàng này.',
        [],
        'TRUCK_LOAD_BLOCKED',
        formatted.details
      );
    }

    const runtimeConfig = await warehouseConfigService.getRuntimeConfig();

    const result = await withDbRetry(
      () =>
        prisma.$transaction(async (tx) => {
          // 1. Acquire shared vehicle/driver-scoped advisory lock + vehicle row lock
          await this.acquireTruckLoadLock(tx, dva?.vehicleId, driverUserId);

          // Re-fetch active shipment inside lock (by driver OR same vehicle so 2 drivers on same truck share load guard)
          let shipment = await tx.shipment.findFirst({
            where: {
              status: { in: [ShipmentStatus.CREATED, ShipmentStatus.ASSIGNED, ShipmentStatus.IN_TRANSIT] },
              OR: [
                { createdBy: driverUserId },
                ...(dva?.vehicleId
                  ? [{ route: { driverVehicleAssignment: { vehicleId: dva.vehicleId } } }]
                  : []),
              ],
            },
            orderBy: { createdAt: 'desc' },
          });

          let isMidRouteIntermediatePickup = false;
          if (shipment) {
            await tx.$queryRaw`SELECT id FROM "shipments" WHERE id = ${shipment.id}::uuid FOR UPDATE`;

            if (shipment.routeId && tote.facilityId) {
              const interStop = await tx.routeStop.findFirst({
                where: {
                  routeId: shipment.routeId,
                  facilityId: tote.facilityId,
                  sequence: { gte: 2 },
                  stopType: 'PICKUP',
                },
              });
              if (interStop) {
                isMidRouteIntermediatePickup = true;
              }
            }

            if (!isMidRouteIntermediatePickup) {
              const isDifferentFacility =
                tote.facilityId &&
                shipment.originFacilityId &&
                tote.facilityId !== shipment.originFacilityId &&
                shipment.status !== ShipmentStatus.IN_TRANSIT;
              if (isDifferentFacility) {
                shipment = null; // Force creation of a NEW shipment code for new facility
              }
            }
          }

          // 2. Shared guard (assertToteCanBeLoaded): lock ToteBag, verify SEALED, check refrigeration + <=100% weight + <=100% outer volume
          const currentlyLoadedToteInputs = shipment
            ? await this.buildLoadedTruckTotes(tx, shipment.id, runtimeConfig, tote.id)
            : [];

          const vehicleRow = dva?.vehicle || null;
          const vehicleInput: TruckVehicleInput = vehicleRow
            ? {
                vehicleId: vehicleRow.id,
                vehicleCode: vehicleRow.vehicleCode,
                plateNumber: vehicleRow.plateNumber,
                maxWeightKg: vehicleRow.maxWeight !== null ? Number(vehicleRow.maxWeight) : null,
                maxVolumeM3: vehicleRow.maxVolume !== null ? Number(vehicleRow.maxVolume) : null,
                isRefrigerated: Boolean(vehicleRow.isRefrigerated),
              }
            : {
                vehicleId: null,
                vehicleCode: null,
                plateNumber: null,
                maxWeightKg: null,
                maxVolumeM3: null,
                isRefrigerated: null,
              };

          const availableVehicles = await this.findIdleFacilityVehicles(
            originFacIdForRouting || vehicleRow?.assignedFacilityId,
            vehicleRow?.id,
            tx
          );

          const truckCheck = await this.assertToteCanBeLoaded(tx, {
            tote,
            vehicleInput,
            currentlyLoadedTotes: currentlyLoadedToteInputs,
            runtimeConfig,
            availableVehicles,
            expectedDestinationFacilityId: shipment?.destinationFacilityId ?? null,
            preResolvedDestinationId: targetDestFacilityId,
          });
          const incomingEff = truckCheck.incomingEff;

          if (!truckCheck.allowed) {
            const fallback = formatWarehouseErrorMessage('TRUCK_LOAD_BLOCKED', {
              shortCode: shortToteCode,
            });
            throw new BadRequestException(
              truckCheck.blockMessage || fallback.message,
              [],
              truckCheck.blockReasonCode,
              truckCheck.blockDetails
            );
          }

          if (!shipment) {
            const shipmentCode = `SHP-LH-${Date.now().toString().slice(-6)}${randomBytes(3).toString('hex').toUpperCase()}`;
            shipment = await tx.shipment.create({
              data: {
                shipmentCode,
                status: ShipmentStatus.ASSIGNED,
                createdBy: driverUserId,
                originFacilityId: tote.facilityId || staff?.assignedFacilityId || null,
                destinationFacilityId: targetDestFacilityId,
              },
            });
          } else {
            const updateData: any = {};
            if (shipment.status === ShipmentStatus.CREATED) {
              updateData.status = ShipmentStatus.ASSIGNED;
            }
            // Chỉ gán destinationFacilityId nếu chuyến xe chưa có điểm đến; tuyệt đối không ghi đè tuyến đã chốt
            if (targetDestFacilityId && !shipment.destinationFacilityId) {
              updateData.destinationFacilityId = targetDestFacilityId;
            }
            if (Object.keys(updateData).length > 0) {
              shipment = await tx.shipment.update({
                where: { id: shipment.id },
                data: updateData,
              });
            }
          }

      // Create or update assigned Route for Linehaul Transfer Driver
      const originFacId = tote.facilityId || staff?.assignedFacilityId || shipment.originFacilityId;
      const destFacId = shipment.destinationFacilityId || targetDestFacilityId;

      const originFac = originFacId
        ? await tx.facility.findUnique({ where: { id: originFacId }, include: { address: true } })
        : null;
      const destFac = destFacId
        ? await tx.facility.findUnique({ where: { id: destFacId }, include: { address: true } })
        : null;

      // Calculate planned distance and duration using coordinates
      let plannedDistanceKm = 15.0;
      let plannedDurationMin = 35;
      if (originFac?.address?.latitude && originFac?.address?.longitude && destFac?.address?.latitude && destFac?.address?.longitude) {
        const lat1 = Number(originFac.address.latitude);
        const lon1 = Number(originFac.address.longitude);
        const lat2 = Number(destFac.address.latitude);
        const lon2 = Number(destFac.address.longitude);
        const R = 6371; // km
        const dLat = (lat2 - lat1) * Math.PI / 180;
        const dLon = (lon2 - lon1) * Math.PI / 180;
        const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
          Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
          Math.sin(dLon / 2) * Math.sin(dLon / 2);
        const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
        const airDistance = R * c;
        plannedDistanceKm = Math.round(airDistance * 1.3 * 10) / 10;
        plannedDurationMin = Math.max(20, Math.round(plannedDistanceKm / 60 * 60) + 20);
      }

      let route = shipment.routeId
        ? await tx.route.findUnique({ where: { id: shipment.routeId } })
        : null;

      if (!route) {
        const routeCode = `RT-LH-${Date.now().toString().slice(-6)}${randomBytes(3).toString('hex').toUpperCase()}`;
        route = await tx.route.create({
          data: {
            routeCode,
            driverVehicleAssignmentId: dva?.id || null,
            startFacilityId: originFacId || staff?.assignedFacilityId!,
            endFacilityId: destFacId || null,
            status: RouteStatus.ASSIGNED,
            actualStartAt: null,
            plannedDistanceKm,
            plannedDurationMin,
            totalStops: 2,
          },
        });

        await tx.shipment.update({
          where: { id: shipment.id },
          data: { routeId: route.id },
        });
      } else {
        await tx.route.update({
          where: { id: route.id },
          data: {
            driverVehicleAssignmentId: dva?.id || route.driverVehicleAssignmentId,
            endFacilityId: route.endFacilityId || destFacId,
            plannedDistanceKm,
            plannedDurationMin,
          },
        });
      }

      // Ensure standard 2 RouteStops (Origin -> Destination) exist while loading
      const existingStops = await tx.routeStop.findMany({
        where: { routeId: route.id },
        orderBy: { sequence: 'asc' },
      });

      if (existingStops.length === 0) {
        if (originFac) {
          await tx.routeStop.create({
            data: {
              routeId: route.id,
              shipmentId: shipment.id,
              facilityId: originFac.id,
              stopType: 'PICKUP',
              sequence: 1,
              addressSnapshot: originFac
                ? `${originFac.facilityName} - ${originFac.address?.addressLine1 || ''}`
                : 'Bưu cục xuất kho trung chuyển',
              latitude: originFac.address?.latitude ? Number(originFac.address.latitude) : 10.8500,
              longitude: originFac.address?.longitude ? Number(originFac.address.longitude) : 106.6300,
              status: RouteStopStatus.PENDING,
              arrivedAt: new Date(),
              departedAt: null,
            },
          });
        }

        if (destFac) {
          await tx.routeStop.create({
            data: {
              routeId: route.id,
              shipmentId: shipment.id,
              facilityId: destFac.id,
              stopType: 'DELIVERY',
              sequence: 2,
              addressSnapshot: destFac
                ? `${destFac.facilityName} - ${destFac.address?.addressLine1 || ''}`
                : 'Bưu cục / Hub nhận hàng trung chuyển',
              latitude: destFac.address?.latitude ? Number(destFac.address.latitude) : 21.0285,
              longitude: destFac.address?.longitude ? Number(destFac.address.longitude) : 105.8542,
              status: RouteStopStatus.PENDING,
            },
          });
        }

        await tx.route.update({
          where: { id: route.id },
          data: { totalStops: 2 },
        });
      } else {
        // Chỉ điền facilityId cho trạm cuối nếu chưa có, không ghi đè điểm đến đã chốt
        const lastStop = existingStops[existingStops.length - 1];
        if (lastStop && destFac && !lastStop.facilityId) {
          await tx.routeStop.update({
            where: { id: lastStop.id },
            data: {
              facilityId: destFac.id,
              addressSnapshot: `${destFac.facilityName} - ${destFac.address?.addressLine1 || ''}`,
              latitude: destFac.address?.latitude ? Number(destFac.address.latitude) : 21.0285,
              longitude: destFac.address?.longitude ? Number(destFac.address.longitude) : 105.8542,
            },
          });
        }
      }

      await this.applyToteLoad(tx, {
        toteId: tote.id,
        shipmentId: shipment.id,
        packages: packageIds.map((pkgId) => ({ packageId: pkgId })),
        markPackagesInTransit: false,
      });

      // Nếu đang bốc hàng tại Trạm Ghé Trung Chuyển (Đà Nẵng), hoàn tất trạm dừng đó
      if (isMidRouteIntermediatePickup && shipment.routeId && tote.facilityId) {
        await tx.routeStop.updateMany({
          where: { routeId: shipment.routeId, facilityId: tote.facilityId, stopType: 'PICKUP' },
          data: { status: RouteStopStatus.DEPARTED, departedAt: new Date() },
        });
      }

      // LƯU Ý: Khi tài xế bốc thùng hàng lên xe (LOADED), các đơn hàng VẪN GIỮ TRẠNG THÁI TẠI KHO (AT_HUB)
      // Tuyệt đối KHÔNG tự chuyển sang IN_TRANSIT ở bước này.
      // Chỉ khi Nhân viên Kho Web quét xuất kho (Gate Out / IN_TRANSIT) thì đơn hàng mới chuyển sang IN_TRANSIT.

      // Ensure ShipmentTransfer is recorded for inter-facility transfers
      if (shipment.originFacilityId && shipment.destinationFacilityId && shipment.originFacilityId !== shipment.destinationFacilityId) {
        const existingTransfer = await tx.shipmentTransfer.findFirst({
          where: {
            shipmentId: shipment.id,
            fromFacilityId: shipment.originFacilityId,
            toFacilityId: shipment.destinationFacilityId,
          },
        });

        if (!existingTransfer) {
          await tx.shipmentTransfer.create({
            data: {
              shipmentId: shipment.id,
              fromFacilityId: shipment.originFacilityId,
              toFacilityId: shipment.destinationFacilityId,
              status: TransferStatus.PENDING,
              dispatchedAt: null,
            },
          });
        }
      }

      // Calculate total loaded totes and packages for this shipment
      const allScans = await tx.warehouseScan.findMany({
        where: { shipmentId: shipment.id, toteBagId: { not: null } },
        include: { toteBag: true },
      });

      const toteMap = new Map<string, string>();
      for (const s of allScans) {
        if (s.toteBag) {
          toteMap.set(s.toteBag.id, s.toteBag.toteCode);
        }
      }
      const loadedTotes = Array.from(toteMap.values());

      const totalPackageCount = await tx.shipmentPackage.count({
        where: { shipmentId: shipment.id },
      });

      const evalRes = truckCheck.evaluation;
      const readableMessage = WarehouseMessages.loadToteSuccess(shortToteCode, evalRes.weightRatio);

      return {
        // Legacy fields preserved
        shipmentCode: shipment.shipmentCode,
        routeCode: route.routeCode,
        routeId: route.id,
        toteCode: cleanToteCode,
        status: 'IN_TRANSIT',
        packageCount: packageIds.length,
        totalPackageCount,
        loadedTotesCount: loadedTotes.length,
        loadedTotes,
        driverName,
        // Enriched Step 3 fields
        shipmentId: shipment.id,
        shortCode: shortToteCode,
        storageType: incomingEff.storageType,
        storageTypeLabel: STORAGE_TYPE_LABEL_VI[incomingEff.storageType] || 'Thường',
        toteLoadKg: incomingEff.grossWeightKg,
        message: readableMessage,
        loadMetrics: {
          status: evalRes.status,
          totalGoodsWeightKg: evalRes.totalGoodsWeightKg,
          totalTareWeightKg: evalRes.totalTareWeightKg,
          totalLoadedWeightKg: evalRes.totalLoadedWeightKg,
          totalLoadedVolumeM3: evalRes.totalLoadedVolumeM3,
          vehicleMaxWeightKg: evalRes.vehicleMaxWeightKg,
          vehicleMaxVolumeM3: evalRes.vehicleMaxVolumeM3,
          weightRatio: evalRes.weightRatio,
          volumeRatio: evalRes.volumeRatio,
          missingWeightToMinKg: evalRes.missingWeightToMinKg,
          isUnderloaded: evalRes.isUnderloaded,
          isBulkyFullVolume: evalRes.isBulkyFullVolume,
        },
        warnings: evalRes.warnings,
        suggestedSmallerVehicle: evalRes.suggestedSmallerVehicle,
        suggestedLoadingOrder: evalRes.loadingOrder,
      };
    }),
      3
    );

    try {
      getTrackingGateway()?.broadcastRoutesUpdated();
    } catch (_) { }

    return result;
  }

  /**
   * Unload a Tote Bag from an un-dispatched Linehaul Shipment (CREATED or ASSIGNED).
   * Isolates mistake recovery (e.g. accidentally scanning the wrong destination tote first):
   * - Reverts ToteBag.status from LOADED -> SEALED
   * - Clears WarehouseScan.shipmentId = null for this tote on this shipment
   * - Removes ShipmentPackage links for packages in this tote on this shipment
   * - If 0 totes remain on a self-created SHP-LH-* shipment, cancels the empty Shipment & Route
   *   so the next loadToteIntoShipment scan creates a clean shipment/route for the right destination.
   */
  public async unloadToteFromShipment(
    actorUserId: string,
    toteCode: string,
    shipmentIdOrCode?: string
  ) {
    const cleanToteCode = (toteCode || '').trim();
    if (!cleanToteCode) {
      const formatted = formatWarehouseErrorMessage('TOTE_NOT_FOUND', { rawCode: '' });
      throw new NotFoundException(formatted.message, 'TOTE_NOT_FOUND', formatted.details);
    }

    const tote = await prisma.toteBag.findUnique({
      where: { toteCode: cleanToteCode },
    });

    if (!tote) {
      const formatted = formatWarehouseErrorMessage('TOTE_NOT_FOUND', { rawCode: cleanToteCode });
      throw new NotFoundException(formatted.message, 'TOTE_NOT_FOUND', formatted.details);
    }

    const shortToteCode = extractShortToteCode(cleanToteCode);

    if (tote.status !== ToteStatus.LOADED) {
      const formatted = formatWarehouseErrorMessage('TOTE_NOT_LOADED_ON_SHIPMENT', {
        shortCode: shortToteCode,
      });
      throw new BadRequestException(
        formatted.message,
        [],
        'TOTE_NOT_LOADED_ON_SHIPMENT',
        formatted.details
      );
    }

    const attachedScan = await prisma.warehouseScan.findFirst({
      where: {
        toteBagId: tote.id,
        shipmentId: { not: null },
      },
      include: {
        shipment: {
          include: {
            route: {
              include: {
                driverVehicleAssignment: {
                  include: { vehicle: true },
                },
              },
            },
          },
        },
      },
      orderBy: { scannedAt: 'desc' },
    });

    const targetShipment = attachedScan?.shipment;
    if (!targetShipment) {
      const formatted = formatWarehouseErrorMessage('TOTE_NOT_LOADED_ON_SHIPMENT', {
        shortCode: shortToteCode,
      });
      throw new BadRequestException(
        formatted.message,
        [],
        'TOTE_NOT_LOADED_ON_SHIPMENT',
        formatted.details
      );
    }

    const cleanTargetRef = (shipmentIdOrCode || '').trim();
    if (cleanTargetRef) {
      const matchesTarget =
        targetShipment.id === cleanTargetRef ||
        targetShipment.shipmentCode === cleanTargetRef ||
        targetShipment.routeId === cleanTargetRef ||
        targetShipment.route?.routeCode === cleanTargetRef;
      if (!matchesTarget) {
        const formatted = formatWarehouseErrorMessage('TOTE_NOT_LOADED_ON_SHIPMENT', {
          shortCode: shortToteCode,
        });
        throw new BadRequestException(
          formatted.message,
          [],
          'TOTE_NOT_LOADED_ON_SHIPMENT',
          formatted.details
        );
      }
    }

    if (
      targetShipment.status !== ShipmentStatus.CREATED &&
      targetShipment.status !== ShipmentStatus.ASSIGNED
    ) {
      const formatted = formatWarehouseErrorMessage('UNLOAD_BLOCKED_AFTER_DISPATCH', {
        shortCode: shortToteCode,
        shipmentCode: targetShipment.shipmentCode,
      });
      throw new BadRequestException(
        formatted.message,
        [],
        'UNLOAD_BLOCKED_AFTER_DISPATCH',
        formatted.details
      );
    }

    if (
      targetShipment.route &&
      ((targetShipment.route.status !== RouteStatus.PLANNED &&
        targetShipment.route.status !== RouteStatus.ASSIGNED) ||
        targetShipment.route.actualStartAt !== null)
    ) {
      const formatted = formatWarehouseErrorMessage('UNLOAD_BLOCKED_AFTER_DISPATCH', {
        shortCode: shortToteCode,
        shipmentCode: targetShipment.shipmentCode,
      });
      throw new BadRequestException(
        formatted.message,
        [],
        'UNLOAD_BLOCKED_AFTER_DISPATCH',
        formatted.details
      );
    }

    const [actorUser, actorStaff, managedFacility] = await Promise.all([
      prisma.user.findUnique({
        where: { id: actorUserId },
        select: {
          id: true,
          role: { select: { roleCode: true } },
        },
      }),
      prisma.staff.findUnique({
        where: { userId: actorUserId },
        select: {
          id: true,
          assignedFacilityId: true,
        },
      }),
      prisma.facility.findFirst({
        where: { managerUserId: actorUserId },
        select: { id: true },
      }),
    ]);

    const roleUpper = String(actorUser?.role?.roleCode || '').toUpperCase();
    const isAdmin = roleUpper === 'ADMIN';
    const isDriverRole = roleUpper === 'DRIVER' || roleUpper === 'SHIPPER';
    let isAuthorized = isAdmin;

    if (!isAuthorized && !isDriverRole) {
      if (roleUpper === 'STAFF' && actorStaff) {
        const staffFacilityId = actorStaff.assignedFacilityId || managedFacility?.id || null;
        isAuthorized =
          !targetShipment.originFacilityId ||
          (Boolean(staffFacilityId) && staffFacilityId === targetShipment.originFacilityId);
      } else if (managedFacility?.id) {
        isAuthorized =
          !targetShipment.originFacilityId ||
          managedFacility.id === targetShipment.originFacilityId;
      }
    }

    if (!isAuthorized) {
      const formatted = formatWarehouseErrorMessage('UNLOAD_UNAUTHORIZED', {
        shortCode: shortToteCode,
      });
      throw new ForbiddenException(formatted.message, 'UNLOAD_UNAUTHORIZED');
    }

    const runtimeConfig = await warehouseConfigService.getRuntimeConfig();
    const lockVehicleId = targetShipment.route?.driverVehicleAssignment?.vehicleId ?? null;

    const result = await withDbRetry(
      () =>
        prisma.$transaction(async (tx) => {
          await this.acquireTruckLoadLock(tx, lockVehicleId, targetShipment.createdBy);

          const lockedShipments = await tx.$queryRaw<Array<{ id: string; status: string }>>`
            SELECT id, status::text FROM "shipments" WHERE id = ${targetShipment.id}::uuid FOR UPDATE
          `;
          const lockedShipmentStatus = lockedShipments[0]?.status as ShipmentStatus | undefined;

          if (
            lockedShipmentStatus !== ShipmentStatus.CREATED &&
            lockedShipmentStatus !== ShipmentStatus.ASSIGNED
          ) {
            const formatted = formatWarehouseErrorMessage('UNLOAD_BLOCKED_AFTER_DISPATCH', {
              shortCode: shortToteCode,
              shipmentCode: targetShipment.shipmentCode,
            });
            throw new BadRequestException(
              formatted.message,
              [],
              'UNLOAD_BLOCKED_AFTER_DISPATCH',
              formatted.details
            );
          }

          if (targetShipment.routeId) {
            const lockedRoutes = await tx.$queryRaw<
              Array<{ id: string; status: string; actual_start_at: Date | null }>
            >`
              SELECT id, status::text, actual_start_at FROM "routes" WHERE id = ${targetShipment.routeId}::uuid FOR UPDATE
            `;
            const lockedRoute = lockedRoutes[0];
            if (
              lockedRoute &&
              ((lockedRoute.status !== RouteStatus.PLANNED &&
                lockedRoute.status !== RouteStatus.ASSIGNED) ||
                lockedRoute.actual_start_at !== null)
            ) {
              const formatted = formatWarehouseErrorMessage('UNLOAD_BLOCKED_AFTER_DISPATCH', {
                shortCode: shortToteCode,
                shipmentCode: targetShipment.shipmentCode,
              });
              throw new BadRequestException(
                formatted.message,
                [],
                'UNLOAD_BLOCKED_AFTER_DISPATCH',
                formatted.details
              );
            }
          }

          const activeTransfer = await tx.shipmentTransfer.findFirst({
            where: {
              shipmentId: targetShipment.id,
              status: { in: [TransferStatus.IN_TRANSIT, TransferStatus.ARRIVED] },
            },
            select: { id: true },
          });
          if (activeTransfer) {
            const formatted = formatWarehouseErrorMessage('UNLOAD_BLOCKED_AFTER_DISPATCH', {
              shortCode: shortToteCode,
              shipmentCode: targetShipment.shipmentCode,
            });
            throw new BadRequestException(
              formatted.message,
              [],
              'UNLOAD_BLOCKED_AFTER_DISPATCH',
              formatted.details
            );
          }

          const lockedTotes = await tx.$queryRaw<Array<{ id: string; status: string }>>`
            SELECT id, status::text FROM "tote_bags" WHERE id = ${tote.id}::uuid FOR UPDATE
          `;
          if (lockedTotes[0]?.status !== ToteStatus.LOADED) {
            const formatted = formatWarehouseErrorMessage('TOTE_NOT_LOADED_ON_SHIPMENT', {
              shortCode: shortToteCode,
            });
            throw new BadRequestException(
              formatted.message,
              [],
              'TOTE_NOT_LOADED_ON_SHIPMENT',
              formatted.details
            );
          }

          const toteScansOnShipment = await tx.warehouseScan.findMany({
            where: {
              toteBagId: tote.id,
              shipmentId: targetShipment.id,
            },
            select: { id: true, packageId: true },
          });

          if (toteScansOnShipment.length === 0) {
            const formatted = formatWarehouseErrorMessage('TOTE_NOT_LOADED_ON_SHIPMENT', {
              shortCode: shortToteCode,
            });
            throw new BadRequestException(
              formatted.message,
              [],
              'TOTE_NOT_LOADED_ON_SHIPMENT',
              formatted.details
            );
          }

          const packageIdsToDetach = Array.from(
            new Set(
              toteScansOnShipment
                .map((s) => s.packageId)
                .filter((id): id is string => Boolean(id))
            )
          );

          await tx.toteBag.update({
            where: { id: tote.id },
            data: { status: ToteStatus.SEALED },
          });

          await tx.warehouseScan.updateMany({
            where: {
              toteBagId: tote.id,
              shipmentId: targetShipment.id,
            },
            data: { shipmentId: null },
          });

          if (packageIdsToDetach.length > 0) {
            await tx.shipmentPackage.deleteMany({
              where: {
                shipmentId: targetShipment.id,
                packageId: { in: packageIdsToDetach },
              },
            });
          }

          const remainingScans = await tx.warehouseScan.findMany({
            where: {
              shipmentId: targetShipment.id,
              toteBagId: { not: null },
            },
            select: { toteBagId: true },
          });
          const remainingToteCount = new Set(
            remainingScans.map((s) => s.toteBagId).filter((id): id is string => Boolean(id))
          ).size;

          const shouldCancelEmptyLinehaul =
            remainingToteCount === 0 && targetShipment.shipmentCode.startsWith('SHP-LH-');

          if (shouldCancelEmptyLinehaul) {
            await tx.shipment.update({
              where: { id: targetShipment.id },
              data: {
                status: ShipmentStatus.CANCELLED,
                updatedBy: actorUserId,
              },
            });

            if (targetShipment.routeId) {
              await tx.route.update({
                where: { id: targetShipment.routeId },
                data: { status: RouteStatus.CANCELLED },
              });
            }

            await tx.shipmentTransfer.deleteMany({
              where: {
                shipmentId: targetShipment.id,
                status: TransferStatus.PENDING,
              },
            });

            return {
              shipmentId: targetShipment.id,
              shipmentCode: targetShipment.shipmentCode,
              routeId: targetShipment.routeId,
              routeCode: targetShipment.route?.routeCode ?? null,
              toteCode: cleanToteCode,
              shortCode: shortToteCode,
              remainingToteCount: 0,
              shipmentCancelled: true,
              message: WarehouseMessages.unloadToteSuccess(shortToteCode, 0, true),
              loadSummary: null,
            };
          }

          const loadSummary = await this.getShipmentLoadSummary(
            targetShipment.id,
            tx,
            runtimeConfig
          );

          return {
            shipmentId: targetShipment.id,
            shipmentCode: targetShipment.shipmentCode,
            routeId: targetShipment.routeId,
            routeCode: targetShipment.route?.routeCode ?? null,
            toteCode: cleanToteCode,
            shortCode: shortToteCode,
            remainingToteCount,
            shipmentCancelled: false,
            message: WarehouseMessages.unloadToteSuccess(shortToteCode, remainingToteCount, false),
            loadSummary,
          };
        }),
      3
    );

    try {
      getTrackingGateway()?.broadcastRoutesUpdated();
    } catch (_) { }

    return result;
  }
}
