import fs from 'fs';
import path from 'path';
import os from 'os';
import { exec, execSync } from 'child_process';
import { promisify } from 'util';
const execAsync = promisify(exec);
import { performance } from 'perf_hooks';
import { io, Socket } from 'socket.io-client';
import { createClient } from '../backend/node_modules/redis';

interface GpsLoadLevelResult {
  drivers: number;
  intervalMs: number;
  durationSec: number;
  sentEvents: number;
  receivedEvents: number;
  redisPersistedKeys: number;
  serverCpuPct: number;
  serverRamMb: number;
  avgLatencyMs: number;
  p95LatencyMs: number;
  maxLatencyMs: number;
  packetLossPct: number;
}

function parseArgs() {
  const args = process.argv.slice(2);
  const levelsArg = args.find((a) => a.startsWith('--levels='));
  const durArg = args.find((a) => a.startsWith('--duration='));
  const urlArg = args.find((a) => a.startsWith('--url='));

  const levels = levelsArg
    ? levelsArg
        .split('=')[1]
        .split(',')
        .map((n) => Number(n.trim()))
        .filter((n) => Number.isFinite(n) && n > 0)
    : [50, 100, 500, 1000];

  const durationSec = durArg ? Math.max(6, Number(durArg.split('=')[1]) || 12) : 12;
  const serverUrl = urlArg ? urlArg.split('=')[1] : `http://localhost:${process.env.PORT || 5000}`;
  return { levels, durationSec, serverUrl };
}

function getBackendPid(port: number): number | null {
  try {
    const out = execSync(
      `powershell -NoProfile -Command "(Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty OwningProcess)"`,
      { encoding: 'utf-8' }
    ).trim();
    const pid = Number(out);
    return Number.isFinite(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

async function sampleProcessStatsAsync(pid: number): Promise<{ cpuSec: number; ramMb: number; wallMs: number } | null> {
  try {
    const { stdout } = await execAsync(
      `powershell -NoProfile -Command "$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($p) { Write-Output ('{0}|{1}' -f $p.CPU, [math]::Round($p.WorkingSet64 / 1MB, 2)) }"`
    );
    const out = stdout.trim();
    if (!out || !out.includes('|')) return null;
    const [cpuStr, ramStr] = out.split('|');
    return {
      cpuSec: Number(cpuStr) || 0,
      ramMb: Number(ramStr) || 0,
      wallMs: performance.now(),
    };
  } catch {
    return null;
  }
}

async function connectSocketBatch(serverUrl: string, count: number): Promise<Socket[]> {
  const sockets: Socket[] = [];
  const batchSize = 50;

  for (let start = 0; start < count; start += batchSize) {
    const end = Math.min(count, start + batchSize);
    const batchPromises: Promise<Socket>[] = [];
    for (let i = start; i < end; i++) {
      batchPromises.push(
        new Promise<Socket>((resolve, reject) => {
          const s = io(serverUrl, {
            transports: ['websocket'],
            reconnection: false,
            timeout: 15000,
          });
          const timer = setTimeout(() => {
            s.close();
            reject(new Error(`Socket #${i} connect timeout`));
          }, 15000);
          s.once('connect', () => {
            clearTimeout(timer);
            resolve(s);
          });
          s.once('connect_error', (err) => {
            clearTimeout(timer);
            reject(err);
          });
        })
      );
    }
    const connected = await Promise.all(batchPromises);
    sockets.push(...connected);
    if (end < count) {
      await new Promise((r) => setTimeout(r, 35));
    }
  }
  return sockets;
}

async function cleanupBenchRedis(redisClient: any, maxRouteCount: number): Promise<void> {
  if (!redisClient?.isOpen) return;
  const routeIds: string[] = [];
  const keysToDel: string[] = [];
  for (let i = 1; i <= maxRouteCount; i++) {
    const routeId = `bench-route-${String(i).padStart(4, '0')}`;
    routeIds.push(routeId);
    keysToDel.push(`driver:location:${routeId}`, `driver:location_history:${routeId}`);
  }
  for (let i = 0; i < keysToDel.length; i += 200) {
    await redisClient.del(keysToDel.slice(i, i + 200));
  }
  for (let i = 0; i < routeIds.length; i += 200) {
    await redisClient.sRem('active_routes_location_tracking', routeIds.slice(i, i + 200));
  }
}

async function runLoadLevel(
  driverCount: number,
  durationSec: number,
  serverUrl: string,
  backendPid: number | null,
  redisClient: any
): Promise<GpsLoadLevelResult> {
  const intervalMs = 3000;
  const numTicks = Math.max(2, Math.floor(durationSec / 3));
  const logicalCores = Math.max(1, os.cpus().length);

  // 1. Admin monitoring listener
  const adminSocket = io(serverUrl, { transports: ['websocket'], reconnection: false });
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Admin socket timeout')), 10000);
    adminSocket.once('connect', () => {
      clearTimeout(t);
      adminSocket.emit('join:admin');
      resolve();
    });
    adminSocket.once('connect_error', (e) => {
      clearTimeout(t);
      reject(e);
    });
  });

  // 2. Connect N driver sockets
  const drivers = await connectSocketBatch(serverUrl, driverCount);
  await new Promise((r) => setTimeout(r, 250));

  const sentMap = new Map<string, number>();
  const latencies: number[] = [];
  const seenKeys = new Set<string>();
  let sentEvents = 0;

  adminSocket.on('driver:location_changed', (payload: any) => {
    if (!payload?.routeId || typeof payload.routeId !== 'string' || !payload.routeId.startsWith('bench-route-')) {
      return;
    }
    const tick = payload.accuracyMeters;
    const key = `${payload.routeId}:${tick}`;
    const sentAt = sentMap.get(key);
    if (sentAt !== undefined && !seenKeys.has(key)) {
      seenKeys.add(key);
      latencies.push(performance.now() - sentAt);
    }
  });

  const beforeStat = backendPid ? await sampleProcessStatsAsync(backendPid) : null;
  const ramSamples: number[] = beforeStat ? [beforeStat.ramMb] : [];

  // 3. Emit ticks every 3000ms (khong chay execSync trong luc do de tranh chan event loop client)
  for (let tick = 1; tick <= numTicks; tick++) {
    const tickStart = performance.now();
    const spreadChunks = 10;
    const chunkSize = Math.ceil(driverCount / spreadChunks);

    for (let c = 0; c < spreadChunks; c++) {
      const sIdx = c * chunkSize;
      const eIdx = Math.min(driverCount, sIdx + chunkSize);
      for (let i = sIdx; i < eIdx; i++) {
        const routeId = `bench-route-${String(i + 1).padStart(4, '0')}`;
        const key = `${routeId}:${tick}`;
        sentMap.set(key, performance.now());
        sentEvents++;
        drivers[i].emit('driver:update_location', {
          routeId,
          latitude: 10.8 + (i % 50) * 0.001 + tick * 0.0001,
          longitude: 106.7 + Math.floor(i / 50) * 0.001,
          speedMps: 8.5,
          headingDegrees: 90,
          accuracyMeters: tick,
          isSimulated: true,
        });
      }
      if (c < spreadChunks - 1) {
        await new Promise((r) => setTimeout(r, 25));
      }
    }

    const elapsedTickMs = performance.now() - tickStart;
    if (tick < numTicks && elapsedTickMs < intervalMs) {
      await new Promise((r) => setTimeout(r, intervalMs - elapsedTickMs));
    }
  }

  // Cho toi da 2s cho cac goi tin cuoi ve het admin:monitoring roi moi lay CPU/RAM backend
  await new Promise((r) => setTimeout(r, 2000));
  const afterStat = backendPid ? await sampleProcessStatsAsync(backendPid) : null;

  let serverCpuPct = 0;
  let serverRamMb = 0;
  if (beforeStat && afterStat) {
    const deltaCpuSec = Math.max(0, afterStat.cpuSec - beforeStat.cpuSec);
    const deltaWallSec = Math.max(0.1, (afterStat.wallMs - beforeStat.wallMs) / 1000);
    serverCpuPct = Math.min(100, (deltaCpuSec / (deltaWallSec * logicalCores)) * 100);
    serverRamMb = Math.max(...ramSamples, afterStat.ramMb);
  }

  // Count how many bench route keys actually persisted in Redis
  let redisPersistedKeys = 0;
  if (redisClient?.isOpen) {
    const keys = await redisClient.keys('driver:location:bench-route-*');
    redisPersistedKeys = keys.length;
  }

  // Cleanup connections + Redis
  adminSocket.close();
  for (const s of drivers) s.close();
  await cleanupBenchRedis(redisClient, driverCount);

  latencies.sort((a, b) => a - b);
  const receivedEvents = latencies.length;
  const avgLatencyMs =
    receivedEvents > 0 ? latencies.reduce((s, x) => s + x, 0) / receivedEvents : 0;
  const p95LatencyMs =
    receivedEvents > 0 ? latencies[Math.min(receivedEvents - 1, Math.floor(receivedEvents * 0.95))] : 0;
  const maxLatencyMs = receivedEvents > 0 ? latencies[receivedEvents - 1] : 0;
  const packetLossPct = sentEvents > 0 ? Math.max(0, ((sentEvents - receivedEvents) / sentEvents) * 100) : 0;

  return {
    drivers: driverCount,
    intervalMs,
    durationSec: numTicks * 3,
    sentEvents,
    receivedEvents,
    redisPersistedKeys,
    serverCpuPct: Math.round(serverCpuPct * 100) / 100,
    serverRamMb: Math.round(serverRamMb * 10) / 10,
    avgLatencyMs: Math.round(avgLatencyMs * 100) / 100,
    p95LatencyMs: Math.round(p95LatencyMs * 100) / 100,
    maxLatencyMs: Math.round(maxLatencyMs * 100) / 100,
    packetLossPct: Math.round(packetLossPct * 100) / 100,
  };
}

async function main() {
  const { levels, durationSec, serverUrl } = parseArgs();
  const parsedPort = Number(new URL(serverUrl).port) || 5000;
  const backendPid = getBackendPid(parsedPort);

  console.log(`\n=== BENCHMARK 02: REAL-TIME GPS SOCKET.IO + REDIS ===`);
  console.log(`Target: ${serverUrl} (Backend PID=${backendPid ?? 'unknown'}) | Levels=${levels.join(',')} | Duration/level=${durationSec}s\n`);

  const redisUrl =
    process.env.REDIS_URL ||
    `redis://${process.env.REDIS_PASSWORD ? `:${encodeURIComponent(process.env.REDIS_PASSWORD)}@` : ''}${process.env.REDIS_HOST || 'localhost'}:${process.env.REDIS_PORT || 6379}`;
  const redisClient = createClient({ url: redisUrl });
  await redisClient.connect();

  const results: GpsLoadLevelResult[] = [];
  try {
    await cleanupBenchRedis(redisClient, Math.max(...levels, 1000));
    for (const count of levels) {
      const res = await runLoadLevel(count, durationSec, serverUrl, backendPid, redisClient);
      results.push(res);
      console.log(
        `[${res.drivers} drivers] sent=${res.sentEvents} recv=${res.receivedEvents} redisKeys=${res.redisPersistedKeys} | ` +
          `CPU=${res.serverCpuPct}% RAM=${res.serverRamMb}MB | avg=${res.avgLatencyMs}ms p95=${res.p95LatencyMs}ms max=${res.maxLatencyMs}ms | loss=${res.packetLossPct}%`
      );
      await new Promise((r) => setTimeout(r, 1000));
    }
  } finally {
    await cleanupBenchRedis(redisClient, Math.max(...levels, 1000));
    await redisClient.quit();
  }

  const outDir = path.resolve(__dirname, 'results');
  fs.mkdirSync(outDir, { recursive: true });
  const payload = {
    benchmark: '02_realtime_gps_benchmark',
    executedAt: new Date().toISOString(),
    serverUrl,
    backendPid,
    hardware: {
      cpu: os.cpus()[0]?.model,
      threads: os.cpus().length,
      totalRamGb: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
    },
    results,
  };

  fs.writeFileSync(path.join(outDir, 'latest_gps.json'), JSON.stringify(payload, null, 2));
  const mdLines = [
    `# Kết quả đo thực tế Bảng 4.3 — Độ trễ định vị Real-time Socket.io và Redis`,
    `- **Thời gian đo:** ${payload.executedAt}`,
    `- **Backend PID:** ${backendPid ?? 'N/A'} (${payload.hardware.cpu}, ${payload.hardware.threads} luồng)`,
    '',
    '| Số tài xế giả lập | Tần suất | CPU máy chủ (Node.js) | RAM máy chủ (Node.js) | Độ trễ trung bình E2E (ms) | P95 (ms) | Tỷ lệ mất gói |',
    '| :---: | :---: | :---: | :---: | :---: | :---: | :---: |',
    ...results.map(
      (r) =>
        `| ${r.drivers} Tài xế | 3 giây / lần | ${r.serverCpuPct}% | ${r.serverRamMb} MB | ${r.avgLatencyMs} ms | ${r.p95LatencyMs} ms | ${r.packetLossPct}% (${r.receivedEvents}/${r.sentEvents}) |`
    ),
  ];
  fs.writeFileSync(path.join(outDir, 'latest_gps.md'), mdLines.join('\n'), 'utf-8');
  console.log(`\nDa luu ket qua vao benchmarks/results/latest_gps.json va latest_gps.md`);
}

main().catch((err) => {
  console.error('GPS Benchmark failed:', err);
  process.exit(1);
});
