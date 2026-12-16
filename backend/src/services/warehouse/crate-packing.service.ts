import crypto from 'crypto';
import { OrderStatus, Prisma, StorageType as PrismaStorageType, ToteStatus } from '@prisma/client';
import { prisma } from '../../config/prisma';
import { BadRequestException, NotFoundException } from '../../middlewares/error.middleware';
import { getTrackingGateway } from '../../gateways/tracking.gateway';
import {
  computeCrateInnerVolumeCm3,
  computeCrateMaxUsableVolumeCm3,
  extractShortToteCode,
  formatToteCode,
  isValidStandardToteCode,
  packItemsOnline,
  resolveStorageType,
  sortCratePlacements,
} from './packing.engine';
import {
  CratePlacementItem,
  DimensionsCm,
  OpenCrateState,
  PackingExceptionRecord,
  PackingItemInput,
  STORAGE_TYPE_LABEL_VI,
  StorageType,
} from './packing.types';
import { warehouseConfigService, WarehouseRuntimeConfig } from './warehouse-config.service';
import { formatWarehouseErrorMessage, WarehouseMessages } from './warehouse-messages';
import { resolveOrderNextFacilityId } from '../routing/facility_pipeline.helper';
import { isStandardReturningOrder } from '../returns/standard-return.util';

export const DEPARTED_FROM_OPEN_TOTE_ORDER_STATUSES: ReadonlySet<OrderStatus> = new Set([
  OrderStatus.OUT_FOR_DELIVERY,
  OrderStatus.IN_TRANSIT,
  OrderStatus.DELIVERED,
  OrderStatus.RETURNED,
  OrderStatus.COMPLETED,
  OrderStatus.CANCELLED,
]);

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

/**
 * Retry helper for Postgres deadlock (40P01) / serialization failure (40001) / Prisma P2034.
 */
export function isRetryableDbConcurrencyError(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || err.meta?.code || '');
  const msg = String(err.message || '');
  return (
    code === 'P2034' ||
    code === '40P01' ||
    code === '40001' ||
    msg.includes('40P01') ||
    msg.includes('40001') ||
    msg.toLowerCase().includes('deadlock detected') ||
    msg.toLowerCase().includes('could not serialize access')
  );
}

export async function withDbRetry<T>(
  fn: () => Promise<T>,
  maxRetries: number = 3
): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      attempt++;
      if (!isRetryableDbConcurrencyError(err) || attempt > maxRetries) {
        throw err;
      }
      const delayMs = 30 * attempt + Math.floor(Math.random() * 40);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

export interface EffectiveToteLoad {
  toteId: string;
  toteCode: string;
  shortCode: string;
  storageType: StorageType;
  isLegacy: boolean;
  goodsWeightKg: number;
  tareWeightKg: number;
  grossWeightKg: number;
  goodsVolumeCm3: number;
  outerLengthCm: number;
  outerWidthCm: number;
  outerHeightCm: number;
  /** Physical volume occupied on a truck (m³) = outerLengthCm × outerWidthCm × outerHeightCm / 1_000_000. */
  volumeM3: number;
}

export interface FrozenCrateAlertItem {
  toteId: string;
  toteCode: string;
  shortCode: string;
  zoneCode: string;
  openMinutes: number;
  maxOpenMinutes: number;
  message: string;
}

export interface ToteLoadRecalculationResult {
  toteId: string;
  toteCode: string;
  status: ToteStatus;
  packageCount: number;
  storedWeightKg: number;
  actualWeightKg: number;
  storedVolumeCm3: number;
  actualVolumeCm3: number;
  hasDrift: boolean;
  applied: boolean;
}

export interface PackPackageTxInput {
  pkg: {
    id: string;
    packageCode: string;
    orderId: string;
    weight: any;
    length: any;
    width: any;
    height: any;
    isFragile: boolean;
    temperatureRequirement: string | null;
    storageType: PrismaStorageType | null;
    keepUpright: boolean;
    placeOnTop: boolean;
  };
  order: {
    id: string;
    orderCode: string;
    status?: OrderStatus | string | null;
    service?: { serviceCode?: string | null } | null;
  };
  facilityId: string;
  facilityCode: string;
  zone: {
    id: string;
    zoneCode: string;
    zoneName: string;
  };
  scannedByUserId: string;
  targetShipmentId?: string;
  runtimeConfig: WarehouseRuntimeConfig;
}

export type PackPackageTxOutput =
  | {
      isException: true;
      exception: PackingExceptionRecord;
    }
  | {
      isException: false;
      toteId: string;
      toteCode: string;
      shortCode: string;
      storageType: StorageType;
      storageTypeLabel: string;
      alreadyInCrate: boolean;
      isNewCrate: boolean;
      crateAutoSealed: boolean;
      placementOrder: number;
      placeOnTop: boolean;
      rotatedDims: DimensionsCm | null;
      instruction: string;
      crateLoad: {
        currentWeightKg: number;
        maxWeightKg: number | null;
        weightRatio: number | null;
        currentVolumeCm3: number;
        maxUsableVolumeCm3: number | null;
        fillRatio: number | null;
        tareWeightKg: number | null;
        status: ToteStatus;
        openedAt: Date;
        frozenAlertSentAt?: Date | null;
      };
      warnings: string[];
    };

export function computeFrozenCrateStatus(
  tote: {
    id: string;
    toteCode: string;
    zoneCode: string;
    storageType: StorageType | PrismaStorageType;
    status: ToteStatus | string;
    openedAt: Date;
  },
  maxOpenMinutes: number,
  now: Date = new Date()
): {
  openMinutes: number;
  maxOpenMinutes: number;
  isFrozenOverdue: boolean;
  frozenWarning: string | null;
} {
  const openMinutes = Math.max(
    0,
    Math.floor((now.getTime() - new Date(tote.openedAt).getTime()) / 60000)
  );
  const isOpenFrozen = tote.storageType === 'FROZEN' && tote.status === 'OPEN';
  const isFrozenOverdue = isOpenFrozen && openMinutes >= maxOpenMinutes;
  const shortCode = extractShortToteCode(tote.toteCode);
  const frozenWarning = isFrozenOverdue
    ? WarehouseMessages.frozenCrateOverdue(shortCode, openMinutes)
    : null;

  return {
    openMinutes,
    maxOpenMinutes,
    isFrozenOverdue,
    frozenWarning,
  };
}

export class CratePackingService {
  /**
   * Atomically allocate the next sequential tote code for (facilityId, zoneCode, storageType)
   * using Postgres UPSERT + increment on `tote_code_counters`.
   */
  public async allocateNextToteCode(
    tx: Prisma.TransactionClient,
    facilityId: string,
    facilityCode: string,
    zoneCode: string,
    storageType: StorageType
  ): Promise<{ crateCode: string; shortCode: string; seq: number }> {
    const rows = await tx.$queryRaw<Array<{ last_seq: number }>>`
      INSERT INTO "tote_code_counters" ("id", "facility_id", "zone_code", "storage_type", "last_seq", "updated_at")
      VALUES (${crypto.randomUUID()}::uuid, ${facilityId}::uuid, ${zoneCode}, ${storageType}::"StorageType", 1, NOW())
      ON CONFLICT ("facility_id", "zone_code", "storage_type")
      DO UPDATE SET "last_seq" = "tote_code_counters"."last_seq" + 1, "updated_at" = NOW()
      RETURNING "last_seq"
    `;

    const seq = Number(rows[0]?.last_seq || 1);
    const { crateCode, shortCode } = formatToteCode(facilityCode, zoneCode, storageType, seq);
    return { crateCode, shortCode, seq };
  }

  /**
   * Recompute denormalized goods-only weight (`currentWeightKg`, EXCLUDING tareWeightKg)
   * and `currentVolumeCm3` for a tote from `warehouse_scans`.
   */
  public async recalculateToteLoad(
    toteId: string,
    options?: {
      apply?: boolean;
      dbClient?: Prisma.TransactionClient | typeof prisma;
    }
  ): Promise<ToteLoadRecalculationResult> {
    const db = options?.dbClient ?? prisma;
    const apply = options?.apply ?? true;

    const tote = await db.toteBag.findUnique({
      where: { id: toteId },
      include: {
        warehouseScans: {
          where: { packageId: { not: null } },
          include: {
            package: {
              include: {
                order: { select: { status: true } },
              },
            },
          },
          orderBy: { scannedAt: 'desc' },
        },
      },
    });

    if (!tote) {
      throw new NotFoundException(`Không tìm thấy sọt hàng ID=${toteId}`);
    }

    const isOpen = tote.status === ToteStatus.OPEN;
    const seenPkgIds = new Set<string>();
    let actualWeightKg = 0;
    let actualVolumeCm3 = 0;

    for (const scan of tote.warehouseScans) {
      if (!scan.packageId || !scan.package || seenPkgIds.has(scan.packageId)) continue;
      const ordStatus = scan.package.order?.status;
      if (isOpen && ordStatus && DEPARTED_FROM_OPEN_TOTE_ORDER_STATUSES.has(ordStatus)) {
        continue;
      }
      seenPkgIds.add(scan.packageId);
      const w = Number(scan.package.weight || 0);
      const l = Number(scan.package.length || 0);
      const wi = Number(scan.package.width || 0);
      const h = Number(scan.package.height || 0);
      if (Number.isFinite(w) && w > 0) actualWeightKg += w;
      if (Number.isFinite(l) && Number.isFinite(wi) && Number.isFinite(h) && l > 0 && wi > 0 && h > 0) {
        actualVolumeCm3 += l * wi * h;
      }
    }

    actualWeightKg = round2(actualWeightKg);
    actualVolumeCm3 = round2(actualVolumeCm3);

    const storedWeightKg = round2(Number(tote.currentWeightKg || 0));
    const storedVolumeCm3 = round2(Number(tote.currentVolumeCm3 || 0));
    const hasDrift =
      Math.abs(storedWeightKg - actualWeightKg) > 0.01 ||
      Math.abs(storedVolumeCm3 - actualVolumeCm3) > 0.01;

    if (apply && hasDrift) {
      await db.toteBag.update({
        where: { id: tote.id },
        data: {
          currentWeightKg: actualWeightKg,
          currentVolumeCm3: actualVolumeCm3,
        },
      });
    }

    return {
      toteId: tote.id,
      toteCode: tote.toteCode,
      status: tote.status,
      packageCount: seenPkgIds.size,
      storedWeightKg,
      actualWeightKg,
      storedVolumeCm3,
      actualVolumeCm3,
      hasDrift,
      applied: apply && hasDrift,
    };
  }

  /**
   * Shared helper used by both warehouse packing and truck loading:
   * Computes effective tote load (`goodsWeightKg + tareWeightKg = grossWeightKg`) and truck `volumeM3`.
   * - If the tote is legacy (null snapshot or legacy code format): computes goods weight directly from
   *   `warehouse_scans -> package`, and uses current `CRATE_TARE_WEIGHT_KG` & current outer dimensions.
   * - Truck volume ALWAYS equals the tote's OUTER dimensions (snapshot `outerLengthCm × outerWidthCm × outerHeightCm`,
   *   falling back to current `CRATE_OUTER_*` settings for legacy/pre-snapshot totes), regardless of inner fill (`currentVolumeCm3`).
   */
  public async getEffectiveToteLoad(
    tote: {
      id: string;
      toteCode: string;
      storageType: PrismaStorageType | StorageType;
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
    },
    runtimeConfig?: WarehouseRuntimeConfig,
    dbClient: Prisma.TransactionClient | typeof prisma = prisma
  ): Promise<EffectiveToteLoad> {
    const cfg = runtimeConfig ?? (await warehouseConfigService.getRuntimeConfig(dbClient));
    const storageType = (tote.storageType || 'NORMAL') as StorageType;
    const shortCode = extractShortToteCode(tote.toteCode);

    const hasSnapshot =
      tote.innerLengthCm !== null &&
      tote.innerWidthCm !== null &&
      tote.innerHeightCm !== null &&
      tote.maxWeightKg !== null &&
      tote.tareWeightKg !== null;
    const isLegacy = !isValidStandardToteCode(tote.toteCode, storageType) || !hasSnapshot;

    let goodsWeightKg = round2(Number(tote.currentWeightKg || 0));
    let goodsVolumeCm3 = round2(Number(tote.currentVolumeCm3 || 0));

    if (isLegacy) {
      const recalc = await this.recalculateToteLoad(tote.id, {
        apply: false,
        dbClient,
      });
      goodsWeightKg = recalc.actualWeightKg;
      goodsVolumeCm3 = recalc.actualVolumeCm3;
    }

    const tareWeightKg =
      !isLegacy && tote.tareWeightKg !== null
        ? round2(Number(tote.tareWeightKg))
        : round2(cfg.crateSpec.tareWeightKg);
    const grossWeightKg = round2(goodsWeightKg + tareWeightKg);

    const hasOuterSnapshot =
      !isLegacy &&
      tote.outerLengthCm !== null &&
      tote.outerLengthCm !== undefined &&
      tote.outerWidthCm !== null &&
      tote.outerWidthCm !== undefined &&
      tote.outerHeightCm !== null &&
      tote.outerHeightCm !== undefined &&
      Number(tote.outerLengthCm) > 0 &&
      Number(tote.outerWidthCm) > 0 &&
      Number(tote.outerHeightCm) > 0;

    const outerLengthCm = hasOuterSnapshot
      ? Number(tote.outerLengthCm)
      : cfg.crateSpec.outerLengthCm;
    const outerWidthCm = hasOuterSnapshot
      ? Number(tote.outerWidthCm)
      : cfg.crateSpec.outerWidthCm;
    const outerHeightCm = hasOuterSnapshot
      ? Number(tote.outerHeightCm)
      : cfg.crateSpec.outerHeightCm;

    // Truck volume is strictly the physical outer volume of the crate, never goodsVolumeCm3
    const volumeM3 = Math.round(((outerLengthCm * outerWidthCm * outerHeightCm) / 1_000_000) * 1_000_000) / 1_000_000;

    return {
      toteId: tote.id,
      toteCode: tote.toteCode,
      shortCode,
      storageType,
      isLegacy,
      goodsWeightKg,
      tareWeightKg,
      grossWeightKg,
      goodsVolumeCm3,
      outerLengthCm,
      outerWidthCm,
      outerHeightCm,
      volumeM3,
    };
  }

  /**
   * Audit (and optionally fix) denormalized load fields on all tote_bags from warehouse_scans.
   */
  public async reconcileAllToteLoads(options?: {
    facilityId?: string;
    fix?: boolean;
  }): Promise<{
    totalTotes: number;
    driftedCount: number;
    fixedCount: number;
    driftedTotes: ToteLoadRecalculationResult[];
  }> {
    const totes = await prisma.toteBag.findMany({
      where: options?.facilityId ? { facilityId: options.facilityId } : {},
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });

    const driftedTotes: ToteLoadRecalculationResult[] = [];
    let fixedCount = 0;

    for (const t of totes) {
      const res = await this.recalculateToteLoad(t.id, {
        apply: Boolean(options?.fix),
      });
      if (res.hasDrift) {
        driftedTotes.push(res);
        if (res.applied) fixedCount++;
      }
    }

    return {
      totalTotes: totes.length,
      driftedCount: driftedTotes.length,
      fixedCount,
      driftedTotes,
    };
  }

  /**
   * Core transactional crate-packing logic for a single scanned package.
   * Must be invoked inside an active `prisma.$transaction`.
   *
   * Concurrency guarantees:
   * - Acquires transaction-scoped advisory lock on (facilityId, zoneCode, storageType)
   *   AND row-locks existing OPEN totes (`FOR UPDATE`) so concurrent scans cannot create
   *   duplicate crates or exceed crate capacity.
   * - If package is already in a SEALED/LOADED tote at the same facility -> rejects with BadRequestException.
   * - If package is moved from another OPEN tote at the same facility -> locks old tote,
   *   removes old scan, and updates old tote load in the same transaction.
   */
  public async packSinglePackageInTx(
    tx: Prisma.TransactionClient,
    input: PackPackageTxInput
  ): Promise<PackPackageTxOutput> {
    const { pkg, order, facilityId, facilityCode, zone, scannedByUserId, targetShipmentId, runtimeConfig } =
      input;

    const resolved = resolveStorageType(
      {
        storageType: pkg.storageType,
        isFragile: pkg.isFragile,
        temperatureRequirement: pkg.temperatureRequirement,
        placeOnTop: pkg.placeOnTop,
      },
      { serviceCode: order.service?.serviceCode ?? null }
    );
    const storageType: StorageType = resolved.storageType;
    const placeOnTop: boolean = resolved.placeOnTop;

    const currentOrderStatus =
      order.status ??
      (await tx.order.findUnique({ where: { id: order.id }, select: { status: true } }))?.status ??
      null;
    const isReturningPkg = isStandardReturningOrder({
      status: currentOrderStatus,
      serviceCode: order.service?.serviceCode,
    });

    // 0. Resolve next-hop facility so totes never mix packages going to different next facilities
    const nextFacilityRes = await resolveOrderNextFacilityId(order, facilityId, {
      zoneCode: zone.zoneCode,
      dbClient: tx as any,
    });
    const destinationFacilityId: string | null = nextFacilityRes.nextFacilityId;
    const destBucketKey = destinationFacilityId ?? 'LOCAL';

    // 1. Serialize concurrent packing operations on the same (facilityId, zoneCode, storageType, destinationFacilityId) bucket
    const lockKey = `crate_pack:${facilityId}:${zone.zoneCode}:${storageType}:${destBucketKey}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;

    // 2. Check if package is already placed in an active tote at THIS facility
    const existingFacilityScans = await tx.warehouseScan.findMany({
      where: {
        packageId: pkg.id,
        facilityId,
        toteBagId: { not: null },
      },
      include: {
        toteBag: true,
      },
      orderBy: { scannedAt: 'desc' },
    });

    for (const scan of existingFacilityScans) {
      const oldTote = scan.toteBag;
      if (!oldTote) continue;
      if (oldTote.status === ToteStatus.SEALED || oldTote.status === ToteStatus.LOADED) {
        // Strict guard: only RETURNING orders (excluding RETURN totes) or DELIVERY_FAILED
        // orders returning from a delivery attempt may bypass historical forward-leg SEALED/LOADED totes.
        const canBypassForReturning =
          isReturningPkg && !oldTote.zoneCode.toUpperCase().includes('RETURN');
        const canBypassForRedelivery =
          currentOrderStatus === OrderStatus.DELIVERY_FAILED;

        if (canBypassForReturning || canBypassForRedelivery) {
          if (canBypassForReturning) {
            const leftFacilityAfterScan = await tx.warehouseScan.findFirst({
              where: {
                packageId: pkg.id,
                facilityId: { not: facilityId },
                scannedAt: { gt: scan.scannedAt },
              },
              select: { id: true },
            });
            if (leftFacilityAfterScan) {
              continue;
            }
          }
          const attemptedDeliveryAfterScan = await tx.orderStatusHistory.findFirst({
            where: {
              orderId: order.id,
              status: { in: [OrderStatus.OUT_FOR_DELIVERY, OrderStatus.DELIVERY_FAILED] },
              createdAt: { gte: scan.scannedAt },
            },
            select: { id: true },
          });
          if (attemptedDeliveryAfterScan) {
            continue;
          }
        }
        const shortOld = extractShortToteCode(oldTote.toteCode);
        throw new BadRequestException(
          WarehouseMessages.packageLockedInCrate(
            shortOld,
            oldTote.status === ToteStatus.LOADED ? 'LOADED' : 'SEALED'
          )
        );
      }
    }

    // Check idempotent re-scan: already inside an eligible OPEN standard tote of the exact same (facility, zone, storageType, destinationFacilityId)
    const sameBucketScan = existingFacilityScans.find(
      (s) =>
        s.toteBag &&
        s.toteBag.status === ToteStatus.OPEN &&
        s.toteBag.facilityId === facilityId &&
        s.toteBag.zoneCode === zone.zoneCode &&
        s.toteBag.storageType === storageType &&
        (s.toteBag.destinationFacilityId ?? null) === destinationFacilityId &&
        isValidStandardToteCode(s.toteBag.toteCode, storageType) &&
        s.toteBag.maxWeightKg !== null
    );

    if (sameBucketScan && sameBucketScan.toteBag) {
      const existingTote = sameBucketScan.toteBag;
      await tx.$queryRaw`SELECT id FROM "tote_bags" WHERE id = ${existingTote.id}::uuid FOR UPDATE`;

      await tx.warehouseScan.update({
        where: { id: sameBucketScan.id },
        data: {
          shipmentId: targetShipmentId ?? sameBucketScan.shipmentId,
          scannedBy: scannedByUserId,
          scannedAt: new Date(),
        },
      });

      const recalc = await this.recalculateToteLoad(existingTote.id, {
        apply: true,
        dbClient: tx,
      });

      await tx.package.update({
        where: { id: pkg.id },
        data: {
          currentZoneId: zone.id,
          currentFacilityId: facilityId,
          storageType: storageType as PrismaStorageType,
          placeOnTop,
        },
      });

      const shortCode = extractShortToteCode(existingTote.toteCode);
      const maxW = existingTote.maxWeightKg ? Number(existingTote.maxWeightKg) : null;
      const innerL = existingTote.innerLengthCm ? Number(existingTote.innerLengthCm) : null;
      const innerW = existingTote.innerWidthCm ? Number(existingTote.innerWidthCm) : null;
      const innerH = existingTote.innerHeightCm ? Number(existingTote.innerHeightCm) : null;
      const maxFill = existingTote.maxFillRatio ? Number(existingTote.maxFillRatio) : null;
      const innerVol = innerL && innerW && innerH ? innerL * innerW * innerH : null;
      const maxUsableVol = innerVol && maxFill ? round2(innerVol * maxFill) : null;
      const warnings: string[] = [];

      const frozenAlert = computeFrozenCrateStatus(
        existingTote,
        runtimeConfig.frozenMaxOpenMinutes
      );
      if (frozenAlert.frozenWarning) warnings.push(frozenAlert.frozenWarning);

      return {
        isException: false,
        toteId: existingTote.id,
        toteCode: existingTote.toteCode,
        shortCode,
        storageType,
        storageTypeLabel: STORAGE_TYPE_LABEL_VI[storageType],
        alreadyInCrate: true,
        isNewCrate: false,
        crateAutoSealed: false,
        placementOrder: sameBucketScan.placementOrder ?? 1,
        placeOnTop,
        rotatedDims: (sameBucketScan.rotatedDims as DimensionsCm | null) ?? null,
        instruction: WarehouseMessages.alreadyInCrate(shortCode),
        crateLoad: {
          currentWeightKg: recalc.actualWeightKg,
          maxWeightKg: maxW,
          weightRatio: maxW ? round4(recalc.actualWeightKg / maxW) : null,
          currentVolumeCm3: recalc.actualVolumeCm3,
          maxUsableVolumeCm3: maxUsableVol,
          fillRatio: innerVol ? round4(recalc.actualVolumeCm3 / innerVol) : null,
          tareWeightKg: existingTote.tareWeightKg ? Number(existingTote.tareWeightKg) : null,
          status: existingTote.status,
          openedAt: existingTote.openedAt,
          frozenAlertSentAt: existingTote.frozenAlertSentAt,
        },
        warnings,
      };
    }

    // 3. Collect any old OPEN totes at THIS facility that previously held this package (will subtract after engine succeeds)
    const oldOpenToteIds = Array.from(
      new Set(
        existingFacilityScans
          .filter((s) => s.toteBag && s.toteBag.status === ToteStatus.OPEN)
          .map((s) => s.toteBagId!)
      )
    );

    // 4. Row-lock all OPEN totes for (facilityId, zoneCode, storageType, destinationFacilityId) via FOR UPDATE
    const lockedRows = destinationFacilityId
      ? await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM "tote_bags"
          WHERE "facility_id" = ${facilityId}::uuid
            AND "zone_code" = ${zone.zoneCode}
            AND "storage_type" = ${storageType}::"StorageType"
            AND "destination_facility_id" = ${destinationFacilityId}::uuid
            AND "status" = 'OPEN'::"ToteStatus"
          ORDER BY "created_at" ASC
          FOR UPDATE
        `
      : await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM "tote_bags"
          WHERE "facility_id" = ${facilityId}::uuid
            AND "zone_code" = ${zone.zoneCode}
            AND "storage_type" = ${storageType}::"StorageType"
            AND "destination_facility_id" IS NULL
            AND "status" = 'OPEN'::"ToteStatus"
          ORDER BY "created_at" ASC
          FOR UPDATE
        `;
    const lockedIds = lockedRows.map((r) => r.id);

    const openTotesDb =
      lockedIds.length > 0
        ? await tx.toteBag.findMany({
            where: { id: { in: lockedIds } },
            include: {
              warehouseScans: {
                where: { packageId: { not: null } },
                include: {
                  package: {
                    include: {
                      order: {
                        select: {
                          orderCode: true,
                          status: true,
                          service: { select: { serviceCode: true } },
                        },
                      },
                    },
                  },
                },
                orderBy: { scannedAt: 'desc' },
              },
            },
            orderBy: { createdAt: 'asc' },
          })
        : [];

    // Convert DB rows into OpenCrateState[] for the pure packing engine (legacy totes safely filtered by engine)
    // Also isolate RETURNING packages from forward-leg packages so they never share an OPEN tote.
    const openCrateStates: OpenCrateState[] = openTotesDb.flatMap((t) => {
      const seen = new Set<string>();
      const activeItems: CratePlacementItem[] = [];
      let liveWeightKg = 0;
      let liveVolCm3 = 0;
      let hasMixedDirection = false;

      for (const s of t.warehouseScans) {
        if (!s.packageId || !s.package || seen.has(s.packageId)) continue;
        // Exclude the package being transferred if it happened to be in this tote
        if (s.packageId === pkg.id) continue;
        const ordStatus = s.package.order?.status;
        if (ordStatus && DEPARTED_FROM_OPEN_TOTE_ORDER_STATUSES.has(ordStatus)) continue;
        const siblingIsReturning = isStandardReturningOrder({
          status: ordStatus,
          serviceCode: s.package.order?.service?.serviceCode,
        });
        if (siblingIsReturning !== isReturningPkg) {
          hasMixedDirection = true;
          break;
        }
        seen.add(s.packageId);

        const w = Number(s.package.weight || 0);
        const l = Number(s.package.length || 0);
        const wi = Number(s.package.width || 0);
        const h = Number(s.package.height || 0);
        const vol = l > 0 && wi > 0 && h > 0 ? l * wi * h : 0;
        liveWeightKg += w;
        liveVolCm3 += vol;

        activeItems.push({
          itemId: s.packageId,
          code: s.package.order?.orderCode || s.package.packageCode,
          weightKg: w,
          volumeCm3: vol,
          placeOnTop: Boolean(s.placeOnTop || s.package.placeOnTop),
          placementOrder: s.placementOrder ?? activeItems.length + 1,
          rotatedDims: (s.rotatedDims as DimensionsCm | null) ?? null,
        });
      }

      if (hasMixedDirection) {
        return [];
      }

      return [
        {
          crateId: t.id,
          crateCode: t.toteCode,
          shortCode: extractShortToteCode(t.toteCode),
          facilityId: t.facilityId || facilityId,
          zoneCode: t.zoneCode,
          storageType: t.storageType as StorageType,
          status: t.status,
          innerLengthCm: t.innerLengthCm !== null ? Number(t.innerLengthCm) : null,
          innerWidthCm: t.innerWidthCm !== null ? Number(t.innerWidthCm) : null,
          innerHeightCm: t.innerHeightCm !== null ? Number(t.innerHeightCm) : null,
          maxWeightKg: t.maxWeightKg !== null ? Number(t.maxWeightKg) : null,
          tareWeightKg: t.tareWeightKg !== null ? Number(t.tareWeightKg) : null,
          maxFillRatio: t.maxFillRatio !== null ? Number(t.maxFillRatio) : null,
          openedAt: t.openedAt,
          currentWeightKg: round2(liveWeightKg),
          currentVolumeCm3: round2(liveVolCm3),
          items: activeItems,
        },
      ];
    });

    const packingItem: PackingItemInput = {
      itemId: pkg.id,
      code: order.orderCode,
      orderId: order.id,
      facilityId,
      zoneCode: zone.zoneCode,
      weightKg: pkg.weight !== null && pkg.weight !== undefined ? Number(pkg.weight) : null,
      lengthCm: pkg.length !== null && pkg.length !== undefined ? Number(pkg.length) : null,
      widthCm: pkg.width !== null && pkg.width !== undefined ? Number(pkg.width) : null,
      heightCm: pkg.height !== null && pkg.height !== undefined ? Number(pkg.height) : null,
      storageType,
      isFragile: pkg.isFragile,
      temperatureRequirement: pkg.temperatureRequirement,
      serviceCode: order.service?.serviceCode ?? null,
      keepUpright: pkg.keepUpright,
      placeOnTop,
    };

    // 5. Run pure packing engine (Best Fit + lazy crate creation + 95% auto-seal)
    const now = new Date();
    const packResult = packItemsOnline(
      [packingItem],
      runtimeConfig.crateSpec,
      runtimeConfig.fillRatios,
      openCrateStates,
      {
        now,
        facilityCode,
        autoSealRatio: runtimeConfig.autoSealRatio,
      }
    );

    // 6. Exception path: DO NOT change Package.currentZoneId or Order.status!
    if (packResult.exceptions.length > 0 || packResult.assignments.length === 0) {
      const fallback = formatWarehouseErrorMessage('PACKING_EXCEPTION', { rawCode: order.orderCode });
      const exc = packResult.exceptions[0] || {
        rawCode: order.orderCode,
        itemId: pkg.id,
        orderId: order.id,
        facilityId,
        reasonCode: 'OVERSIZED' as const,
        message: fallback.message,
        details: fallback.details,
      };
      return {
        isException: true,
        exception: exc,
      };
    }

    const assignment = packResult.assignments[0];

    // 7. If transferring from old OPEN tote(s) at THIS facility -> lock old totes, remove scans & subtract load atomically
    if (oldOpenToteIds.length > 0) {
      for (const oldToteId of oldOpenToteIds) {
        if (!lockedIds.includes(oldToteId)) {
          await tx.$queryRaw`SELECT id FROM "tote_bags" WHERE id = ${oldToteId}::uuid FOR UPDATE`;
        }
      }

      await tx.warehouseScan.deleteMany({
        where: {
          packageId: pkg.id,
          facilityId,
          toteBagId: { in: oldOpenToteIds },
        },
      });

      for (const oldToteId of oldOpenToteIds) {
        await this.recalculateToteLoad(oldToteId, { apply: true, dbClient: tx });
        // Re-sequence remaining items in old tote
        const remainingScans = await tx.warehouseScan.findMany({
          where: { toteBagId: oldToteId, packageId: { not: null } },
          include: { package: { include: { order: { select: { orderCode: true } } } } },
        });
        const oldToteRow = await tx.toteBag.findUnique({ where: { id: oldToteId } });
        if (oldToteRow && remainingScans.length > 0) {
          const reordered = sortCratePlacements(
            remainingScans
              .filter((s) => s.package)
              .map((s) => ({
                itemId: s.packageId!,
                code: s.package!.order?.orderCode || s.package!.packageCode,
                weightKg: Number(s.package!.weight || 0),
                volumeCm3:
                  Number(s.package!.length || 0) *
                  Number(s.package!.width || 0) *
                  Number(s.package!.height || 0),
                placeOnTop: Boolean(s.placeOnTop || s.package!.placeOnTop),
                rotatedDims: (s.rotatedDims as DimensionsCm | null) ?? null,
              })),
            oldToteRow.storageType as StorageType
          );
          for (const placed of reordered) {
            await tx.warehouseScan.updateMany({
              where: { toteBagId: oldToteId, packageId: placed.itemId },
              data: { placementOrder: placed.placementOrder },
            });
          }
        }
      }
    }

    // 8. Persist new ToteBag (with atomic sequence counter & snapshot) OR update existing ToteBag
    let persistedToteId = assignment.crateId;
    let persistedToteCode = assignment.crateCode;
    let persistedShortCode = assignment.shortCode;
    let persistedOpenedAt = now;
    let persistedFrozenAlertSentAt: Date | null = null;
    let persistedStatus: ToteStatus = assignment.crateAutoSealed
      ? ToteStatus.SEALED
      : ToteStatus.OPEN;
    let persistedTareKg = runtimeConfig.crateSpec.tareWeightKg;
    let persistedMaxWeightKg = assignment.crateMaxWeightKg;
    let persistedMaxUsableVol = assignment.crateMaxUsableVolumeCm3;

    if (assignment.isNewCrate) {
      const createdSpec = packResult.newCrates[0];
      const alloc = await this.allocateNextToteCode(
        tx,
        facilityId,
        facilityCode,
        zone.zoneCode,
        storageType
      );
      persistedToteCode = alloc.crateCode;
      persistedShortCode = alloc.shortCode;
      persistedOpenedAt = now;
      persistedFrozenAlertSentAt = null;
      persistedTareKg = Number(createdSpec.tareWeightKg ?? runtimeConfig.crateSpec.tareWeightKg);
      persistedMaxWeightKg = Number(createdSpec.maxWeightKg ?? runtimeConfig.crateSpec.maxWeightKg);
      persistedMaxUsableVol = round2(
        computeCrateMaxUsableVolumeCm3({
          innerLengthCm: Number(createdSpec.innerLengthCm ?? runtimeConfig.crateSpec.innerLengthCm),
          innerWidthCm: Number(createdSpec.innerWidthCm ?? runtimeConfig.crateSpec.innerWidthCm),
          innerHeightCm: Number(createdSpec.innerHeightCm ?? runtimeConfig.crateSpec.innerHeightCm),
          maxFillRatio: Number(createdSpec.maxFillRatio ?? runtimeConfig.fillRatios[storageType]),
        })
      );

      const newToteRow = await tx.toteBag.create({
        data: {
          toteCode: persistedToteCode,
          zoneCode: zone.zoneCode,
          facilityId,
          destinationFacilityId,
          storageType: storageType as PrismaStorageType,
          status: persistedStatus,
          innerLengthCm: createdSpec.innerLengthCm ?? runtimeConfig.crateSpec.innerLengthCm,
          innerWidthCm: createdSpec.innerWidthCm ?? runtimeConfig.crateSpec.innerWidthCm,
          innerHeightCm: createdSpec.innerHeightCm ?? runtimeConfig.crateSpec.innerHeightCm,
          outerLengthCm: runtimeConfig.crateSpec.outerLengthCm,
          outerWidthCm: runtimeConfig.crateSpec.outerWidthCm,
          outerHeightCm: runtimeConfig.crateSpec.outerHeightCm,
          maxWeightKg: createdSpec.maxWeightKg ?? runtimeConfig.crateSpec.maxWeightKg,
          tareWeightKg: createdSpec.tareWeightKg ?? runtimeConfig.crateSpec.tareWeightKg,
          maxFillRatio: createdSpec.maxFillRatio ?? runtimeConfig.fillRatios[storageType],
          currentWeightKg: assignment.crateWeightKg,
          currentVolumeCm3: assignment.crateVolumeCm3,
          openedAt: persistedOpenedAt,
          sealedAt: assignment.crateAutoSealed ? now : null,
        },
      });
      persistedToteId = newToteRow.id;
    } else {
      const updatedExisting = await tx.toteBag.update({
        where: { id: assignment.crateId },
        data: {
          currentWeightKg: assignment.crateWeightKg,
          currentVolumeCm3: assignment.crateVolumeCm3,
          ...(assignment.crateAutoSealed
            ? { status: ToteStatus.SEALED, sealedAt: now }
            : {}),
        },
      });
      persistedToteId = updatedExisting.id;
      persistedToteCode = updatedExisting.toteCode;
      persistedShortCode = extractShortToteCode(updatedExisting.toteCode);
      persistedOpenedAt = updatedExisting.openedAt;
      persistedFrozenAlertSentAt = updatedExisting.frozenAlertSentAt;
      persistedStatus = updatedExisting.status;
      persistedTareKg = Number(updatedExisting.tareWeightKg ?? runtimeConfig.crateSpec.tareWeightKg);
    }

    // 9. Create WarehouseScan for this package + sync sibling placement orders
    await tx.warehouseScan.create({
      data: {
        packageId: pkg.id,
        shipmentId: targetShipmentId ?? null,
        facilityId,
        scannedBy: scannedByUserId,
        toteBagId: persistedToteId,
        placementOrder: assignment.placementOrder,
        placeOnTop: assignment.placeOnTop,
        rotatedDims: assignment.rotatedDims as any,
      },
    });

    const finalPlacements = packResult.placementsByCrateId[assignment.crateId] || [];
    for (const placed of finalPlacements) {
      if (placed.itemId === pkg.id) continue;
      await tx.warehouseScan.updateMany({
        where: {
          toteBagId: persistedToteId,
          packageId: placed.itemId,
        },
        data: {
          placementOrder: placed.placementOrder,
        },
      });
    }

    // 10. Update Package zone/facility & resolved classification
    await tx.package.update({
      where: { id: pkg.id },
      data: {
        currentZoneId: zone.id,
        currentFacilityId: facilityId,
        storageType: storageType as PrismaStorageType,
        placeOnTop: assignment.placeOnTop,
      },
    });

    const warnings: string[] = [];
    if (assignment.crateAutoSealed) {
      warnings.push(WarehouseMessages.crateAutoSealed(persistedShortCode));
    }
    const frozenAlert = computeFrozenCrateStatus(
      {
        id: persistedToteId,
        toteCode: persistedToteCode,
        zoneCode: zone.zoneCode,
        storageType,
        status: persistedStatus,
        openedAt: persistedOpenedAt,
      },
      runtimeConfig.frozenMaxOpenMinutes,
      now
    );
    if (frozenAlert.frozenWarning) {
      warnings.push(frozenAlert.frozenWarning);
    }

    return {
      isException: false,
      toteId: persistedToteId,
      toteCode: persistedToteCode,
      shortCode: persistedShortCode,
      storageType,
      storageTypeLabel: STORAGE_TYPE_LABEL_VI[storageType],
      alreadyInCrate: false,
      isNewCrate: assignment.isNewCrate,
      crateAutoSealed: assignment.crateAutoSealed,
      placementOrder: assignment.placementOrder,
      placeOnTop: assignment.placeOnTop,
      rotatedDims: assignment.rotatedDims,
      instruction: WarehouseMessages.sortInstruction(persistedShortCode),
      crateLoad: {
        currentWeightKg: assignment.crateWeightKg,
        maxWeightKg: persistedMaxWeightKg,
        weightRatio: assignment.crateWeightRatio,
        currentVolumeCm3: assignment.crateVolumeCm3,
        maxUsableVolumeCm3: persistedMaxUsableVol,
        fillRatio: assignment.crateFillRatio,
        tareWeightKg: persistedTareKg,
        status: persistedStatus,
        openedAt: persistedOpenedAt,
        frozenAlertSentAt: persistedFrozenAlertSentAt,
      },
      warnings,
    };
  }

  /**
   * Persist or deduplicate an unresolved packing exception record.
   * If an unresolved row already exists for (facilityId, rawCode, reasonCode), increments
   * `occurrenceCount` and refreshes `lastSeenAt` instead of creating duplicate rows.
   */
  public async recordPackingException(record: PackingExceptionRecord) {
    const now = new Date();
    const existing = await prisma.packingException.findFirst({
      where: {
        facilityId: record.facilityId,
        rawCode: record.rawCode,
        reasonCode: record.reasonCode,
        resolved: false,
      },
      orderBy: { createdAt: 'desc' },
    });

    if (existing) {
      return await prisma.packingException.update({
        where: { id: existing.id },
        data: {
          occurrenceCount: { increment: 1 },
          lastSeenAt: now,
          message: record.message,
          orderId: record.orderId ?? existing.orderId,
          packageId: record.itemId ?? existing.packageId,
        },
      });
    }

    return await prisma.packingException.create({
      data: {
        rawCode: record.rawCode,
        reasonCode: record.reasonCode,
        message: record.message,
        facilityId: record.facilityId,
        orderId: record.orderId ?? null,
        packageId: record.itemId ?? null,
        resolved: false,
        occurrenceCount: 1,
        lastSeenAt: now,
      },
    });
  }

  /**
   * List packing exceptions for a facility (default: unresolved only).
   */
  public async getPackingExceptions(facilityId?: string, includeResolved: boolean = false) {
    return await prisma.packingException.findMany({
      where: {
        ...(facilityId ? { facilityId } : {}),
        ...(!includeResolved ? { resolved: false } : {}),
      },
      include: {
        order: { select: { id: true, orderCode: true, status: true } },
        package: {
          select: {
            id: true,
            packageCode: true,
            weight: true,
            length: true,
            width: true,
            height: true,
            storageType: true,
            isFragile: true,
            keepUpright: true,
          },
        },
        facility: { select: { id: true, facilityCode: true, facilityName: true } },
      },
      orderBy: [{ lastSeenAt: 'desc' }, { createdAt: 'desc' }],
      take: 100,
    });
  }

  /**
   * Mark a packing exception as resolved.
   */
  public async resolvePackingException(id: string) {
    const existing = await prisma.packingException.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException(`Không tìm thấy bản ghi ngoại lệ ID=${id}`);
    }
    return await prisma.packingException.update({
      where: { id },
      data: { resolved: true },
    });
  }

  /**
   * Atomically claim unsent overdue FROZEN crate alerts (`frozenAlertSentAt IS NULL -> NOW()`)
   * and broadcast Socket.IO event ONLY ONCE per overdue crate to prevent spam.
   */
  public async claimAndEmitFrozenAlerts(
    facilityId: string | null,
    overdueCandidates: Array<FrozenCrateAlertItem & { frozenAlertSentAt?: Date | null }>,
    emitSocket: boolean = true
  ): Promise<FrozenCrateAlertItem[]> {
    const unsent = overdueCandidates.filter((c) => !c.frozenAlertSentAt);
    if (unsent.length === 0) return [];

    const now = new Date();
    const newlyClaimed: FrozenCrateAlertItem[] = [];

    for (const item of unsent) {
      const updated = await prisma.toteBag.updateMany({
        where: {
          id: item.toteId,
          frozenAlertSentAt: null,
          status: ToteStatus.OPEN,
          storageType: PrismaStorageType.FROZEN,
        },
        data: { frozenAlertSentAt: now },
      });
      if (updated.count > 0) {
        newlyClaimed.push({
          toteId: item.toteId,
          toteCode: item.toteCode,
          shortCode: item.shortCode,
          zoneCode: item.zoneCode,
          openMinutes: item.openMinutes,
          maxOpenMinutes: item.maxOpenMinutes,
          message: item.message,
        });
      }
    }

    if (emitSocket && newlyClaimed.length > 0) {
      try {
        getTrackingGateway()?.broadcastFrozenCrateAlert(facilityId, newlyClaimed);
      } catch (e) {
        console.warn('[CratePackingService] Frozen crate alert socket broadcast failed:', e);
      }
    }

    return newlyClaimed;
  }

  /**
   * Compute overdue OPEN FROZEN crate alerts for a facility.
   * Always returns all overdue alerts in API payload, while emitting Socket.IO ONLY for unsent alerts.
   */
  public async getFrozenCrateAlerts(
    facilityId?: string,
    emitSocket: boolean = true
  ): Promise<{
    maxOpenMinutes: number;
    alerts: FrozenCrateAlertItem[];
    newlyEmittedCount: number;
  }> {
    const cfg = await warehouseConfigService.getRuntimeConfig();
    const openFrozenTotes = await prisma.toteBag.findMany({
      where: {
        ...(facilityId ? { facilityId } : {}),
        storageType: PrismaStorageType.FROZEN,
        status: ToteStatus.OPEN,
      },
      orderBy: { openedAt: 'asc' },
    });

    const now = new Date();
    const overdueWithMeta: Array<FrozenCrateAlertItem & { frozenAlertSentAt: Date | null }> = [];

    for (const tote of openFrozenTotes) {
      const st = computeFrozenCrateStatus(tote, cfg.frozenMaxOpenMinutes, now);
      if (st.isFrozenOverdue && st.frozenWarning) {
        overdueWithMeta.push({
          toteId: tote.id,
          toteCode: tote.toteCode,
          shortCode: extractShortToteCode(tote.toteCode),
          zoneCode: tote.zoneCode,
          openMinutes: st.openMinutes,
          maxOpenMinutes: st.maxOpenMinutes,
          message: st.frozenWarning,
          frozenAlertSentAt: tote.frozenAlertSentAt,
        });
      }
    }

    const newlyClaimed = await this.claimAndEmitFrozenAlerts(
      facilityId ?? null,
      overdueWithMeta,
      emitSocket
    );

    return {
      maxOpenMinutes: cfg.frozenMaxOpenMinutes,
      alerts: overdueWithMeta.map(({ frozenAlertSentAt: _ignored, ...rest }) => rest),
      newlyEmittedCount: newlyClaimed.length,
    };
  }
}

export const cratePackingService = new CratePackingService();
