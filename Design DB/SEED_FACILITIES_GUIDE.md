# Hướng Dẫn Chạy Seed Data Mạng Lưới Kho Bưu Cục 3 Cấp (Cấp 1 – Cấp 2 – Cấp 3)

> **Lưu ý chung:** Mọi lệnh dưới đây chạy tại thư mục `backend/` (`cd d:\smart-logistics-platform\backend`).  
> Mật khẩu mặc định của toàn bộ tài khoản test được seed: **`SlpTest@2026`**.

---

## Thứ tự chạy chuẩn (từ DB trống hoặc khi nạp lại toàn bộ mạng lưới)

### Bước 0 (Khuyên dùng) — Dọn sạch dữ liệu đơn hàng, kho, nhân viên, tài xế & xe cũ
Nếu DB trước đó đã từng nạp seed cũ (ví dụ còn `FAC-SC-NORTH`, `FAC-SC-SOUTH`, `FAC-HUB-HN`, `FAC-HUB-HCM` hoặc kho Cấp 3 cũ), cần dọn sạch trước khi nạp lại để tránh trùng mã nhân viên/xe hoặc sót kho cũ:

```powershell
cd backend
npx tsx prisma/reset_all_test_data.ts
npx tsx prisma/seeds/clear_facilities_staff.ts
```

> Lệnh trên giữ nguyên dữ liệu hành chính (`provinces`, `wards`), `Role`, `FacilityType`, `VehicleType`, tài khoản `ADMIN` và `CUSTOMER`.

---

### Bước 1 — Seed dữ liệu nền & Kho Cấp 1 (6 Kho Miền) + Kho Cấp 2 (34 Kho Tỉnh)
Tạo `Role`, `FacilityType`, `VehicleType`, đơn vị hành chính (`provinces`, `wards`), **6 Kho Tổng Miền** (`FAC-SC-REGION1` → `FAC-SC-REGION6`) và **34 Kho Tổng Tỉnh** (`FAC-HUB-PROV-*`):

```powershell
cd backend
npx tsx prisma/seed.ts
```

---

### Bước 2 — Seed Kho Cấp 3 (3.321 Bưu Cục Phường/Xã) theo từng Miền
Mỗi file sẽ tự động tạo đủ cho từng phường/xã thuộc miền đó:
- **1 Kho Cấp 3** (`FAC-W-<wardCode>`, gắn `parentFacilityId` về đúng `FAC-HUB-PROV-<provinceCode>`).
- **4 Phân khu** (`ZONE-W-REC`, `ZONE-W-LOCAL`, `ZONE-W-PROVINCE-DISPATCH`, `ZONE-W-RETURN`).
- **4 Tài khoản nhân sự**: `1` Nhân viên kho (`stf_w_<wardCode>`), `2` Tài xế thường (`shp_w_<wardCode>_1`, `shp_w_<wardCode>_2` — `HUB_DELIVERY`), `1` Tài xế Hỏa tốc (`exp_w_<wardCode>_1` — `ON_DEMAND`) kèm xe máy (`MOTORBIKE`), phân công xe và tọa độ GPS.

Chạy lần lượt từng miền (hoặc chạy vòng lặp cả 6 miền):

```powershell
# Chạy từng miền riêng lẻ:
npx tsx prisma/seeds/tier3/region-1.seed.ts   # Miền 1: 895 phường/xã
npx tsx prisma/seeds/tier3/region-2.seed.ts   # Miền 2: 473 phường/xã
npx tsx prisma/seeds/tier3/region-3.seed.ts   # Miền 3: 483 phường/xã
npx tsx prisma/seeds/tier3/region-4.seed.ts   # Miền 4: 616 phường/xã
npx tsx prisma/seeds/tier3/region-5.seed.ts   # Miền 5: 359 phường/xã
npx tsx prisma/seeds/tier3/region-6.seed.ts   # Miền 6: 495 phường/xã
```

Hoặc chạy gộp cả 6 miền bằng PowerShell:

```powershell
1..6 | ForEach-Object { npx tsx "prisma/seeds/tier3/region-$_.seed.ts"; if ($LASTEXITCODE -ne 0) { break } }
```

---

### Bước 3 — Bổ sung Nhân viên, Tài xế trung chuyển & Zone phân luồng Cấp 1 / Cấp 2
Tạo bổ sung **Nhân viên kho (`STAFF`)**, **Tài xế trung chuyển (`LINEHAUL_TRANSFER`)** kèm xe `CONTAINER` / `TRUCK_1T5`, và **Zone xuất tỉnh nội miền + liên miền** cho 6 Kho Tổng Miền:

```powershell
npx tsx prisma/seeds/tier1_2_staff_drivers.seed.ts
npx tsx prisma/seeds/tier1_zones.seed.ts
```

---

### Bước 4 (Tuỳ chọn) — Dọn kho Cấp 3 cũ (nếu DB trước đó từng seed dữ liệu cũ)
Nếu DB từng có các kho Cấp 3 cũ (`FAC-TD-*`, `FAC-WM-*`, `FAC-000050`, `FAC-000055`), chạy lệnh sau để xóa sạch kho cũ, tài khoản cũ và xe cũ mà **không** đụng tới `FAC-W-*`:

```powershell
npx tsx prisma/seeds/tier3/cleanup-old-tier3.ts
```

---

## Tính an toàn khi chạy lại (Idempotent)
- Tất cả các script trên đều kiểm tra tồn tại (`skipDuplicates` / check `facilityCode` / check `username`) nên **chạy lại nhiều lần không bị lỗi trùng**.
- Chi tiết quy ước mã kho & tài khoản test xem thêm tại [SEED_TEST_DATA_REPORT.md](./SEED_TEST_DATA_REPORT.md).
