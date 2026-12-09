/**
 * Script đối soát tải trọng & thể tích denormalized (`current_weight_kg`, `current_volume_cm3`)
 * trên toàn bộ bảng `tote_bags` từ `warehouse_scans` + `packages`.
 *
 * Lưu ý: `current_weight_kg` CHỈ tính khối lượng hàng/kiện bên trong, KHÔNG gồm vỏ sọt (`tare_weight_kg`).
 *
 * Cách chạy:
 *   - Chế độ chỉ báo cáo (mặc định, không ghi DB):
 *       npx tsx -r dotenv/config scripts/reconcile_tote_load.ts
 *   - Chế độ tự động sửa các sọt bị lệch:
 *       npx tsx -r dotenv/config scripts/reconcile_tote_load.ts --fix
 *   - Lọc theo 1 kho cụ thể:
 *       npx tsx -r dotenv/config scripts/reconcile_tote_load.ts --facilityId=<uuid> [--fix]
 */
import { prisma } from '../src/config/prisma';
import { cratePackingService } from '../src/services/warehouse/crate-packing.service';

async function main() {
  const args = process.argv.slice(2);
  const fix = args.includes('--fix');
  const facilityArg = args.find((a) => a.startsWith('--facilityId='));
  const facilityId = facilityArg ? facilityArg.split('=')[1]?.trim() : undefined;

  console.log(
    `[reconcile_tote_load] Mode=${fix ? 'FIX (ghi DB)' : 'REPORT-ONLY (chỉ báo cáo)'}${
      facilityId ? ` | facilityId=${facilityId}` : ''
    }`
  );

  const summary = await cratePackingService.reconcileAllToteLoads({ facilityId, fix });

  console.log(
    `[reconcile_tote_load] Tổng sọt kiểm tra: ${summary.totalTotes} | Sọt bị lệch: ${summary.driftedCount} | Đã sửa: ${summary.fixedCount}`
  );

  if (summary.driftedTotes.length > 0) {
    console.table(
      summary.driftedTotes.map((d) => ({
        toteCode: d.toteCode,
        status: d.status,
        pkgs: d.packageCount,
        storedKg: d.storedWeightKg,
        actualKg: d.actualWeightKg,
        storedCm3: d.storedVolumeCm3,
        actualCm3: d.actualVolumeCm3,
        applied: d.applied,
      }))
    );
  } else {
    console.log('✅ Không phát hiện sọt hàng nào bị lệch tải trọng / thể tích.');
  }
}

main()
  .catch((err) => {
    console.error('❌ [reconcile_tote_load] Lỗi:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
