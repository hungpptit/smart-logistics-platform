import fs from 'fs';
import path from 'path';
import os from 'os';
import { performance } from 'perf_hooks';
import { KMeansService } from '../backend/src/services/routing/kmeans.service';
import { VRPService, resolveClusterRouteFlags } from '../backend/src/services/routing/vrp.service';
import {
  BENCH_HUB_LOCATION,
  computeRouteDistanceMeters,
  generateSyntheticHcmcOrders,
} from './fixtures/hcmc_orders';

interface ScaleConfig {
  orders: number;
  vehicles: number;
}

interface ScaleResult {
  orders: number;
  vehicles: number;
  clusterCount: number;
  matrixSource: string;
  matrixMs: number;
  kmeansMs: number;
  solverMs: number;
  totalMs: number;
  baselineDistanceKm: number;
  optimizedDistanceKm: number;
  distanceReductionPct: number;
}

const DEFAULT_SCALES: ScaleConfig[] = [
  { orders: 10, vehicles: 2 },
  { orders: 50, vehicles: 5 },
  { orders: 100, vehicles: 10 },
  { orders: 200, vehicles: 15 },
  { orders: 500, vehicles: 30 },
];

function parseArgs() {
  const args = process.argv.slice(2);
  const liveMatrix = args.includes('--live-matrix');
  const runsArg = args.find((a) => a.startsWith('--runs='));
  const runs = runsArg ? Math.max(1, Number(runsArg.split('=')[1]) || 3) : liveMatrix ? 1 : 3;
  return { liveMatrix, runs };
}

async function runSingleScale(
  scale: ScaleConfig,
  liveMatrix: boolean,
  runSeedOffset: number
): Promise<ScaleResult> {
  const kmeansService = new KMeansService();
  const vrpService = new VRPService();
  const baseStartTime = new Date('2026-12-11T01:00:00.000Z');
  const orders = generateSyntheticHcmcOrders(scale.orders, 20261211 + runSeedOffset, baseStartTime);

  const savedGoongKeys: Record<string, string | undefined> = {
    GOONG_API_KEY: process.env.GOONG_API_KEY,
    GOONG_API_KEY_1: process.env.GOONG_API_KEY_1,
    GOONG_API_KEY_2: process.env.GOONG_API_KEY_2,
    GOONG_API_KEY_3: process.env.GOONG_API_KEY_3,
  };
  const originalFetch = globalThis.fetch;

  if (!liveMatrix) {
    // Co lap offline Haversine chuan khi khong bat --live-matrix (tranh goi mang/rate-limit Goong/OSRM)
    delete process.env.GOONG_API_KEY;
    delete process.env.GOONG_API_KEY_1;
    delete process.env.GOONG_API_KEY_2;
    delete process.env.GOONG_API_KEY_3;
    globalThis.fetch = (async () => {
      throw new Error('Offline benchmark mode: skipping external OSRM HTTP call');
    }) as typeof fetch;
  }

  try {
    const totalStart = performance.now();

    // 1. Do phan cum Multi-start K-Means (khop routing.service.ts)
    const kmeansStart = performance.now();
    const clusters = kmeansService.clusterOrders(orders as any, scale.vehicles);
    const kmeansMs = performance.now() - kmeansStart;

    let totalMatrixMs = 0;
    let totalSolverMs = 0;
    let totalBaselineMeters = 0;
    let totalOptimizedMeters = 0;
    const sourcesUsed = new Set<string>();

    // 2. Voi tung cum: tinh ma tran -> do baseline FIFO -> giai GA + 2-Opt (khop routing.service.ts)
    for (const cluster of clusters) {
      const clusterOrders = cluster.orders as any[];
      const flags = resolveClusterRouteFlags(clusterOrders, 'DELIVERY');
      const locations = [
        { lat: BENCH_HUB_LOCATION.lat, lng: BENCH_HUB_LOCATION.lng },
        ...clusterOrders.map((o) => ({
          lat: o.deliveryLatitude as number,
          lng: o.deliveryLongitude as number,
        })),
      ];

      const matrixStart = performance.now();
      const matrices = await vrpService.calculateDistanceAndDurationMatrices(locations);
      totalMatrixMs += performance.now() - matrixStart;
      sourcesUsed.add(matrices.matrixSource);

      const indexMap = new Map<string, number>();
      clusterOrders.forEach((o, idx) => indexMap.set(o.id, idx + 1));

      // Baseline: thu tu don nguyen thuy trong cum (FIFO chua toi uu bang GA + 2-Opt)
      const baselineDist = computeRouteDistanceMeters(
        clusterOrders,
        indexMap,
        matrices.distanceMatrix,
        flags.includeStartFromHub,
        flags.returnToHub
      );
      totalBaselineMeters += baselineDist;

      const solverStart = performance.now();
      const optimized = await vrpService.optimizeRouteWithMetrics(
        clusterOrders,
        { lat: BENCH_HUB_LOCATION.lat, lng: BENCH_HUB_LOCATION.lng },
        baseStartTime,
        flags.returnToHub,
        matrices,
        flags.includeStartFromHub
      );
      totalSolverMs += performance.now() - solverStart;
      totalOptimizedMeters += optimized.metrics.plannedDistanceMeters;
    }

    const totalMs = performance.now() - totalStart;
    const baselineDistanceKm = totalBaselineMeters / 1000;
    const optimizedDistanceKm = totalOptimizedMeters / 1000;
    const distanceReductionPct =
      totalBaselineMeters > 0
        ? ((totalBaselineMeters - totalOptimizedMeters) / totalBaselineMeters) * 100
        : 0;

    return {
      orders: scale.orders,
      vehicles: scale.vehicles,
      clusterCount: clusters.length,
      matrixSource: Array.from(sourcesUsed).join('+'),
      matrixMs: Math.round(totalMatrixMs * 100) / 100,
      kmeansMs: Math.round(kmeansMs * 100) / 100,
      solverMs: Math.round(totalSolverMs * 100) / 100,
      totalMs: Math.round(totalMs * 100) / 100,
      baselineDistanceKm: Math.round(baselineDistanceKm * 100) / 100,
      optimizedDistanceKm: Math.round(optimizedDistanceKm * 100) / 100,
      distanceReductionPct: Math.round(distanceReductionPct * 100) / 100,
    };
  } finally {
    for (const [k, v] of Object.entries(savedGoongKeys)) {
      if (v !== undefined) process.env[k] = v;
    }
    globalThis.fetch = originalFetch;
  }
}

async function main() {
  const { liveMatrix, runs } = parseArgs();
  console.log(`\n=== BENCHMARK 01: VRP ROUTE OPTIMIZATION (${liveMatrix ? 'LIVE MATRIX' : 'CALIBRATED HAVERSINE'}, runs=${runs}) ===`);
  console.log(`Hardware: ${os.cpus()[0]?.model || 'Unknown CPU'} (${os.cpus().length} threads), RAM ${(os.totalmem() / 1024 ** 3).toFixed(1)} GB\n`);

  // Warm-up JIT V8
  await runSingleScale({ orders: 10, vehicles: 2 }, false, 0);

  const summary: ScaleResult[] = [];

  for (const scale of DEFAULT_SCALES) {
    const runResults: ScaleResult[] = [];
    for (let r = 0; r < runs; r++) {
      const res = await runSingleScale(scale, liveMatrix, r * 1000);
      runResults.push(res);
    }

    const avg = (getter: (x: ScaleResult) => number) =>
      Math.round((runResults.reduce((s, x) => s + getter(x), 0) / runResults.length) * 100) / 100;

    const aggregated: ScaleResult = {
      orders: scale.orders,
      vehicles: scale.vehicles,
      clusterCount: Math.round(avg((x) => x.clusterCount)),
      matrixSource: runResults[0].matrixSource,
      matrixMs: avg((x) => x.matrixMs),
      kmeansMs: avg((x) => x.kmeansMs),
      solverMs: avg((x) => x.solverMs),
      totalMs: avg((x) => x.totalMs),
      baselineDistanceKm: avg((x) => x.baselineDistanceKm),
      optimizedDistanceKm: avg((x) => x.optimizedDistanceKm),
      distanceReductionPct: avg((x) => x.distanceReductionPct),
    };
    summary.push(aggregated);

    console.log(
      `[N=${scale.orders}, K=${scale.vehicles}] clusters=${aggregated.clusterCount}, src=${aggregated.matrixSource} | ` +
        `kmeans=${aggregated.kmeansMs}ms | matrix=${aggregated.matrixMs}ms | solver=${aggregated.solverMs}ms | total=${aggregated.totalMs}ms | ` +
        `dist: ${aggregated.baselineDistanceKm}km -> ${aggregated.optimizedDistanceKm}km (-${aggregated.distanceReductionPct}%)`
    );
  }

  const outDir = path.resolve(__dirname, 'results');
  fs.mkdirSync(outDir, { recursive: true });
  const payload = {
    benchmark: '01_vrp_benchmark',
    executedAt: new Date().toISOString(),
    mode: liveMatrix ? 'live-matrix' : 'calibrated-haversine',
    runsPerScale: runs,
    hardware: {
      cpu: os.cpus()[0]?.model,
      threads: os.cpus().length,
      totalRamGb: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
      nodeVersion: process.version,
    },
    results: summary,
  };

  fs.writeFileSync(path.join(outDir, 'latest_vrp.json'), JSON.stringify(payload, null, 2));

  const mdLines = [
    `# Kết quả đo thực tế Bảng 4.2 — Hiệu năng tối ưu lộ trình VRP`,
    `- **Thời gian đo:** ${payload.executedAt}`,
    `- **Chế độ ma trận:** ${payload.mode} (trung bình ${runs} lần/mốc)`,
    `- **Phần cứng:** ${payload.hardware.cpu} (${payload.hardware.threads} luồng), RAM ${payload.hardware.totalRamGb} GB`,
    '',
    '| Số lượng đơn hàng (N) | Số lượng Tài xế / Xe (K) | Số cụm thực tế | Nguồn ma trận | Thời gian gom cụm K-Means (ms) | Thời gian tính ma trận (ms) | Thời gian giải GA + 2-Opt (ms) | Tổng thời gian phản hồi (ms) | Quãng đường giảm được so với FIFO |',
    '| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |',
    ...summary.map(
      (r) =>
        `| ${r.orders} điểm | ${r.vehicles} xe | ${r.clusterCount} | ${r.matrixSource} | ${r.kmeansMs.toFixed(2)} ms | ${r.matrixMs.toFixed(2)} ms | ${r.solverMs.toFixed(2)} ms | ${r.totalMs.toFixed(2)} ms | Giảm ${r.distanceReductionPct.toFixed(1)}% (${r.baselineDistanceKm} km → ${r.optimizedDistanceKm} km) |`
    ),
  ];
  fs.writeFileSync(path.join(outDir, 'latest_vrp.md'), mdLines.join('\n'), 'utf-8');
  console.log(`\nDa luu ket qua vao benchmarks/results/latest_vrp.json va latest_vrp.md`);
}

main().catch((err) => {
  console.error('VRP Benchmark failed:', err);
  process.exit(1);
});
