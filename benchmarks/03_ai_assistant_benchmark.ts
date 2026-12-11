import fs from 'fs';
import path from 'path';
import os from 'os';
import { performance } from 'perf_hooks';
import { prisma } from '../backend/src/config/prisma';
import { connectRedis, redis } from '../backend/src/config/redis';
import { ragService } from '../backend/src/services/ai/rag.service';
import { toolRegistry } from '../backend/src/services/ai/tool_registry';
import { nvidiaAIService } from '../backend/src/services/ai/nvidia.service';
import { customerAgentService } from '../backend/src/services/ai/customer_agent.service';
import { driverAgentService } from '../backend/src/services/ai/driver_agent.service';
import {
  AiScenarioDefinition,
  buildAiScenarios,
  loadSampleDamagedBoxDataUrl,
} from './fixtures/ai_scenarios';

interface RunMetric {
  scenarioId: number;
  runIndex: number;
  ragMs: number;
  toolMs: number;
  llmMs: number;
  otherMs: number;
  totalMs: number;
  llmTurns: number;
  toolsUsed: string[];
  sourcesCount: number;
  passed: boolean;
  reason?: string;
}

interface ScenarioSummary {
  scenarioId: number;
  name: string;
  taskType: string;
  runs: number;
  passedCount: number;
  accuracyPct: number;
  avgRagMs: number;
  avgToolMs: number;
  avgLlmMs: number;
  avgTotalMs: number;
  avgLlmTurns: number;
}

interface BenchActorBundle {
  customerUsers: Array<{
    userId: string;
    customerId: string;
    trackOrderId: string;
    trackOrderCode: string;
    cancelOrderId: string;
    cancelOrderCode: string;
  }>;
  driverUserId: string;
  driverStaffId: string;
  createdUserIds: string[];
  createdOrderIds: string[];
}

function parseArgs() {
  const args = process.argv.slice(2);
  const runsArg = args.find((a) => a.startsWith('--runs='));
  const delayArg = args.find((a) => a.startsWith('--delay='));
  const scenariosArg = args.find((a) => a.startsWith('--scenarios='));

  const runs = runsArg ? Math.max(1, Number(runsArg.split('=')[1]) || 3) : 3;
  const delayMs = delayArg ? Math.max(0, Number(delayArg.split('=')[1]) || 250) : 250;
  const scenarioIds = scenariosArg
    ? scenariosArg
        .split('=')[1]
        .split(',')
        .map((n) => Number(n.trim()))
        .filter((n) => Number.isFinite(n))
    : null;

  return { runs, delayMs, scenarioIds };
}

async function setupBenchActors(actorCount: number): Promise<BenchActorBundle> {
  const stamp = Date.now();
  const [customerRole, driverRole, standardService, facility] = await Promise.all([
    prisma.role.findFirst({ where: { roleCode: 'CUSTOMER' } }),
    prisma.role.findFirst({ where: { roleCode: { in: ['SHIPPER', 'DRIVER'] } } }),
    prisma.service.findFirst({ where: { serviceCode: 'STANDARD', isActive: true } }),
    prisma.facility.findFirst({ where: { operatingStatus: 'ACTIVE' } }),
  ]);

  if (!customerRole || !driverRole || !standardService || !facility) {
    throw new Error(
      `Thieu du lieu nen trong PostgreSQL (customerRole=${!!customerRole}, driverRole=${!!driverRole}, standardService=${!!standardService}, facility=${!!facility}).`
    );
  }

  const createdUserIds: string[] = [];
  const createdOrderIds: string[] = [];
  const customerUsers: BenchActorBundle['customerUsers'] = [];

  for (let i = 0; i < actorCount; i++) {
    const u = await prisma.user.create({
      data: {
        username: `bench_cust_${stamp}_${i}`,
        passwordHash: 'BENCHMARK_ONLY_NO_LOGIN',
        status: 'ACTIVE',
        roleId: customerRole.id,
      },
    });
    createdUserIds.push(u.id);

    const cust = await prisma.customer.create({
      data: {
        userId: u.id,
        customerCode: `BENCH-CUST-${stamp}-${i}`,
        fullName: `Khach Hang Benchmark ${i + 1}`,
        phone: `0909${String(100000 + i).slice(-6)}`,
        customerType: 'INDIVIDUAL',
      },
    });

    const trackCode = `ORD-BTR-${String(stamp).slice(-5)}${i}`;
    const trackOrder = await prisma.order.create({
      data: {
        customerId: cust.id,
        orderCode: trackCode,
        status: 'IN_TRANSIT',
        serviceId: standardService.id,
        pickupAddressText: '29 Le Van Viet, Tang Nhon Phu, TP. Thu Duc, TP.HCM',
        pickupLatitude: 10.844,
        pickupLongitude: 106.789,
        receiverName: 'Nguyen Thi Minh',
        receiverPhone: '0911222333',
        deliveryAddressText: '123 Nguyen Hue, Ben Nghe, Quan 1, TP.HCM',
        deliveryLatitude: 10.776,
        deliveryLongitude: 106.701,
        estimatedShippingFee: 28000,
        estimatedCodAmount: 120000,
        estimatedDistance: 12.5,
        estimatedDuration: 35,
        estimatedDeliveryDate: new Date(Date.now() + 24 * 3600_000),
        originFacilityId: facility.id,
        destinationFacilityId: facility.id,
        createdBy: u.id,
      },
    });
    createdOrderIds.push(trackOrder.id);

    await prisma.package.create({
      data: {
        orderId: trackOrder.id,
        packageCode: `PKG-BTR-${String(stamp).slice(-5)}${i}`,
        description: 'Quan ao thoi trang benchmark',
        weight: 1.5,
        length: 25,
        width: 20,
        height: 15,
        volume: 0.0075,
      },
    });

    await prisma.orderStatusHistory.create({
      data: {
        orderId: trackOrder.id,
        status: 'IN_TRANSIT',
        changedByUserId: u.id,
        reason: 'Benchmark fixture IN_TRANSIT',
      },
    });

    const cancelCode = `ORD-BCN-${String(stamp).slice(-5)}${i}`;
    const cancelOrder = await prisma.order.create({
      data: {
        customerId: cust.id,
        orderCode: cancelCode,
        status: 'CREATED',
        serviceId: standardService.id,
        pickupAddressText: '29 Le Van Viet, Tang Nhon Phu, TP. Thu Duc, TP.HCM',
        pickupLatitude: 10.844,
        pickupLongitude: 106.789,
        receiverName: 'Tran Van An',
        receiverPhone: '0988777666',
        deliveryAddressText: '45 Le Loi, Ben Thanh, Quan 1, TP.HCM',
        deliveryLatitude: 10.774,
        deliveryLongitude: 106.698,
        estimatedShippingFee: 24000,
        estimatedCodAmount: 0,
        estimatedDistance: 11.2,
        estimatedDuration: 30,
        originFacilityId: facility.id,
        destinationFacilityId: facility.id,
        createdBy: u.id,
      },
    });
    createdOrderIds.push(cancelOrder.id);

    customerUsers.push({
      userId: u.id,
      customerId: cust.id,
      trackOrderId: trackOrder.id,
      trackOrderCode: trackCode,
      cancelOrderId: cancelOrder.id,
      cancelOrderCode: cancelCode,
    });
  }

  // Tai khoan tai xe rieng cho benchmark
  const drvUser = await prisma.user.create({
    data: {
      username: `bench_drv_${stamp}`,
      passwordHash: 'BENCHMARK_ONLY_NO_LOGIN',
      status: 'ACTIVE',
      roleId: driverRole.id,
    },
  });
  createdUserIds.push(drvUser.id);

  const drvStaff = await prisma.staff.create({
    data: {
      userId: drvUser.id,
      employeeCode: `BENCH-DRV-${String(stamp).slice(-6)}`,
      fullName: 'Tai Xe Benchmark AI',
      phone: `0933${String(stamp).slice(-6)}`,
      position: 'DRIVER',
      assignedFacilityId: facility.id,
      employmentStatus: 'ACTIVE',
    },
  });

  return {
    customerUsers,
    driverUserId: drvUser.id,
    driverStaffId: drvStaff.id,
    createdUserIds,
    createdOrderIds,
  };
}

async function cleanupBenchActors(bundle: BenchActorBundle | null): Promise<void> {
  if (!bundle) return;
  try {
    if (bundle.createdUserIds.length > 0) {
      await prisma.chatConversation.deleteMany({
        where: { userId: { in: bundle.createdUserIds } },
      });
    }
    if (bundle.createdOrderIds.length > 0) {
      await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: bundle.createdOrderIds } } });
      await prisma.package.deleteMany({ where: { orderId: { in: bundle.createdOrderIds } } });
      await prisma.order.deleteMany({ where: { id: { in: bundle.createdOrderIds } } });
    }
    if (bundle.createdUserIds.length > 0) {
      await prisma.staff.deleteMany({ where: { userId: { in: bundle.createdUserIds } } });
      await prisma.customer.deleteMany({ where: { userId: { in: bundle.createdUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: bundle.createdUserIds } } });
    }
  } catch (err) {
    console.warn('Canh bao khi don dep du lieu benchmark:', err);
  }
}

async function main() {
  const { runs, delayMs, scenarioIds } = parseArgs();

  if (!process.env.NVIDIA_API_KEY || process.env.NVIDIA_API_KEY === 'your_nvidia_api_key_here') {
    throw new Error('Thieu NVIDIA_API_KEY trong backend/.env — khong the do AI Chatbot thuc te.');
  }

  console.log(`\n=== BENCHMARK 03: AI ASSISTANT REAL LATENCY & ACCURACY (runs=${runs}/scenario) ===`);
  console.log(`Model: ${nvidiaAIService.getModel()}\n`);

  await connectRedis();
  await ragService.initialize();

  // Cho dong bo embedding cache hoan tat neu chua xong
  const syncPromise = (ragService as any).embeddingSync as Promise<void> | null;
  if (syncPromise) {
    console.log('[Setup] Dang cho RagService dong bo embedding vectors...');
    await syncPromise;
  }

  // Cai dat bo do thoi gian thuc te (khong gia lap bat ky ham nao)
  const activeTimings = { ragMs: 0, toolMs: 0, llmMs: 0, llmTurns: 0 };

  const origRagSearch = ragService.search.bind(ragService);
  (ragService as any).search = async (...args: Parameters<typeof ragService.search>) => {
    const t0 = performance.now();
    try {
      return await origRagSearch(...args);
    } finally {
      activeTimings.ragMs += performance.now() - t0;
    }
  };

  const origToolExecute = toolRegistry.execute.bind(toolRegistry);
  (toolRegistry as any).execute = async (...args: Parameters<typeof toolRegistry.execute>) => {
    const t0 = performance.now();
    try {
      return await origToolExecute(...args);
    } finally {
      activeTimings.toolMs += performance.now() - t0;
    }
  };

  const origChatCompletion = nvidiaAIService.createChatCompletion.bind(nvidiaAIService);
  (nvidiaAIService as any).createChatCompletion = async (
    ...args: Parameters<typeof nvidiaAIService.createChatCompletion>
  ) => {
    const t0 = performance.now();
    activeTimings.llmTurns += 1;
    try {
      return await origChatCompletion(...args);
    } finally {
      activeTimings.llmMs += performance.now() - t0;
    }
  };

  const damagedImageBase64 = loadSampleDamagedBoxDataUrl();
  const allScenarios = buildAiScenarios();
  const scenarios: AiScenarioDefinition[] = scenarioIds
    ? allScenarios.filter((s) => scenarioIds.includes(s.id))
    : allScenarios;

  let actors: BenchActorBundle | null = null;
  const allRuns: RunMetric[] = [];

  try {
    const actorCount = Math.min(5, Math.max(1, runs));
    actors = await setupBenchActors(actorCount);

    for (const sc of scenarios) {
      console.log(`--- Kich ban ${sc.name} (${runs} luot) ---`);
      for (let r = 0; r < runs; r++) {
        const custActor = actors.customerUsers[r % actors.customerUsers.length];
        const ctx = {
          trackOrderCode: custActor.trackOrderCode,
          cancelOrderCode: custActor.cancelOrderCode,
          damagedImageBase64,
        };
        const prompt = sc.buildPrompt(ctx, r);

        activeTimings.ragMs = 0;
        activeTimings.toolMs = 0;
        activeTimings.llmMs = 0;
        activeTimings.llmTurns = 0;

        let passed = false;
        let reason: string | undefined;
        let toolsUsed: string[] = [];
        let sourcesCount = 0;

        const tTotal0 = performance.now();
        try {
          const result =
            sc.role === 'DRIVER'
              ? await driverAgentService.handleDriverMessage({
                  userId: actors.driverUserId,
                  message: prompt.message,
                  image: prompt.image,
                })
              : await customerAgentService.handleCustomerMessage({
                  userId: custActor.userId,
                  message: prompt.message,
                  image: prompt.image,
                });

          toolsUsed = result.toolsUsed || [];
          sourcesCount = Array.isArray(result.sources) ? result.sources.length : 0;
          const evalRes = sc.evaluate(
            {
              reply: result.reply || '',
              toolsUsed,
              sources: result.sources || [],
              actionData: result.actionData,
            },
            ctx
          );
          passed = evalRes.passed;
          reason = evalRes.reason;
        } catch (err: any) {
          passed = false;
          reason = err?.message || String(err);
        }
        const totalMs = performance.now() - tTotal0;
        const otherMs = Math.max(0, totalMs - activeTimings.ragMs - activeTimings.toolMs - activeTimings.llmMs);

        const metric: RunMetric = {
          scenarioId: sc.id,
          runIndex: r + 1,
          ragMs: Math.round(activeTimings.ragMs * 100) / 100,
          toolMs: Math.round(activeTimings.toolMs * 100) / 100,
          llmMs: Math.round(activeTimings.llmMs * 100) / 100,
          otherMs: Math.round(otherMs * 100) / 100,
          totalMs: Math.round(totalMs * 100) / 100,
          llmTurns: activeTimings.llmTurns,
          toolsUsed,
          sourcesCount,
          passed,
          reason,
        };
        allRuns.push(metric);

        console.log(
          `  [${r + 1}/${runs}] ${passed ? 'PASS' : 'FAIL'} | rag=${metric.ragMs}ms tool=${metric.toolMs}ms llm=${metric.llmMs}ms (${metric.llmTurns} turns) total=${metric.totalMs}ms` +
            (reason ? ` | note: ${reason}` : '')
        );

        if (delayMs > 0 && r < runs - 1) {
          await new Promise((res) => setTimeout(res, delayMs));
        }
      }
    }
  } finally {
    (ragService as any).search = origRagSearch;
    (toolRegistry as any).execute = origToolExecute;
    (nvidiaAIService as any).createChatCompletion = origChatCompletion;
    await cleanupBenchActors(actors);
    await prisma.$disconnect();
    if (redis.isOpen) {
      await redis.quit();
    }
  }

  const summaries: ScenarioSummary[] = scenarios.map((sc) => {
    const items = allRuns.filter((x) => x.scenarioId === sc.id);
    const passedCount = items.filter((x) => x.passed).length;
    const avg = (fn: (x: RunMetric) => number) =>
      items.length > 0 ? Math.round((items.reduce((s, x) => s + fn(x), 0) / items.length) * 10) / 10 : 0;

    return {
      scenarioId: sc.id,
      name: sc.name,
      taskType: sc.taskType,
      runs: items.length,
      passedCount,
      accuracyPct: items.length > 0 ? Math.round((passedCount / items.length) * 1000) / 10 : 0,
      avgRagMs: avg((x) => x.ragMs),
      avgToolMs: avg((x) => x.toolMs),
      avgLlmMs: avg((x) => x.llmMs),
      avgTotalMs: avg((x) => x.totalMs),
      avgLlmTurns: avg((x) => x.llmTurns),
    };
  });

  const overallRuns = allRuns.length;
  const overallPassed = allRuns.filter((x) => x.passed).length;
  const overallAccuracy = overallRuns > 0 ? Math.round((overallPassed / overallRuns) * 1000) / 10 : 0;
  const avgAll = (fn: (x: RunMetric) => number) =>
    overallRuns > 0 ? Math.round((allRuns.reduce((s, x) => s + fn(x), 0) / overallRuns) * 10) / 10 : 0;

  const outDir = path.resolve(__dirname, 'results');
  fs.mkdirSync(outDir, { recursive: true });
  const payload = {
    benchmark: '03_ai_assistant_benchmark',
    executedAt: new Date().toISOString(),
    model: nvidiaAIService.getModel(),
    runsPerScenario: runs,
    hardware: {
      cpu: os.cpus()[0]?.model,
      threads: os.cpus().length,
    },
    summaries,
    overall: {
      totalRuns: overallRuns,
      passed: overallPassed,
      accuracyPct: overallAccuracy,
      avgRagMs: avgAll((x) => x.ragMs),
      avgToolMs: avgAll((x) => x.toolMs),
      avgLlmMs: avgAll((x) => x.llmMs),
      avgTotalMs: avgAll((x) => x.totalMs),
    },
    rawRuns: allRuns,
  };

  const suffix = scenarioIds ? '_subset' : '';
  fs.writeFileSync(path.join(outDir, `latest_ai${suffix}.json`), JSON.stringify(payload, null, 2));

  const mdLines = [
    `# Kết quả đo thực tế Bảng 4.4 — Hiệu năng và Độ chính xác Trợ lý AI`,
    `- **Thời gian đo:** ${payload.executedAt}`,
    `- **Model LLM:** \`${payload.model}\``,
    `- **Số lượt đo / kịch bản:** ${runs}`,
    '',
    '| Kịch bản hội thoại | Loại tác vụ | RAG (ms) | Tool / CSDL (ms) | Suy luận LLM (ms) | Tổng phản hồi (ms) | Tỷ lệ chính xác |',
    '| :--- | :--- | :---: | :---: | :---: | :---: | :---: |',
    ...summaries.map(
      (s) =>
        `| ${s.name} | ${s.taskType} | ${s.avgRagMs.toFixed(1)} ms | ${s.avgToolMs > 0 ? `${s.avgToolMs.toFixed(1)} ms` : '-'} | ${s.avgLlmMs.toFixed(1)} ms | ${s.avgTotalMs.toFixed(1)} ms | ${s.accuracyPct.toFixed(1)}% (${s.passedCount}/${s.runs}) |`
    ),
    `| **Trung bình toàn hệ thống** | **${scenarios.length} kịch bản** | **${payload.overall.avgRagMs.toFixed(1)} ms** | **${payload.overall.avgToolMs.toFixed(1)} ms** | **${payload.overall.avgLlmMs.toFixed(1)} ms** | **${payload.overall.avgTotalMs.toFixed(1)} ms** | **${overallAccuracy.toFixed(1)}% (${overallPassed}/${overallRuns})** |`,
  ];

  fs.writeFileSync(path.join(outDir, `latest_ai${suffix}.md`), mdLines.join('\n'), 'utf-8');
  console.log(`\nDa luu ket qua vao benchmarks/results/latest_ai${suffix}.json va latest_ai${suffix}.md`);
}

main().catch((err) => {
  console.error('AI Benchmark failed:', err);
  process.exit(1);
});
