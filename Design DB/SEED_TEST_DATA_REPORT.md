# 📊 BÁO CÁO DỮ LIỆU SEED MẠNG LƯỚI BƯU CỤC 3 CẤP & TÀI KHOẢN TEST (3.321 PHƯỜNG/XÃ)

> **Mật khẩu dùng chung cho tất cả tài khoản test**: `SlpTest@2026`

---

## 🗺️ 1. Tổng Quan Mạng Lưới Kho Bãi Chuẩn Đơn Vị Hành Chính Mới

| Cấp kho | Loại kho (`FacilityType`) | Số lượng | Quy ước mã | Liên kết cha (`parentFacilityId`) |
| :--- | :--- | :---: | :--- | :--- |
| **Cấp 1** | `SORTING_CENTER` (Kho Tổng Miền) | **6** | `FAC-SC-REGION1` → `FAC-SC-REGION6` | `null` (Gốc toàn quốc theo 6 vùng) |
| **Cấp 2** | `PROVINCIAL_HUB` (Kho Tổng Tỉnh) | **34** | `FAC-HUB-PROV-<provinceCode>` | Trỏ đúng về 1 trong 6 Kho Tổng Miền |
| **Cấp 3** | `WARD_STATION` (Bưu cục Phường/Xã) | **3.321** | `FAC-W-<wardCode>` | Trỏ đúng về `FAC-HUB-PROV-<provinceCode>` |

### Phân bổ 3.321 Bưu Cục Cấp 3 theo 6 Miền (`backend/prisma/seeds/tier3/`)

| Miền | File Seed | Số Phường/Xã & Kho Cấp 3 | Tổng Tài Khoản (1 Staff + 2 Tài xế thường + 1 Hỏa tốc / kho) |
| :---: | :--- | :---: | :---: |
| Miền 1 | `backend/prisma/seeds/tier3/region-1.seed.ts` | **895** | **3.580** |
| Miền 2 | `backend/prisma/seeds/tier3/region-2.seed.ts` | **473** | **1.892** |
| Miền 3 | `backend/prisma/seeds/tier3/region-3.seed.ts` | **483** | **1.932** |
| Miền 4 | `backend/prisma/seeds/tier3/region-4.seed.ts` | **616** | **2.464** |
| Miền 5 | `backend/prisma/seeds/tier3/region-5.seed.ts` | **359** | **1.436** |
| Miền 6 | `backend/prisma/seeds/tier3/region-6.seed.ts` | **495** | **1.980** |
| **Tổng** | **6 files + `seed-tier3-region.helper.ts`** | **3.321** | **13.284** (`3.321` Staff + `6.642` Shipper thường + `3.321` Shipper Hỏa tốc) |

---

## 🏢 2. Cấu Trúc Chuẩn Của Mỗi Bưu Cục Cấp 3 (`FAC-W-<wardCode>`)

Mỗi trong **3.321** bưu cục Cấp 3 đều được khởi tạo đầy đủ:
1. **Địa chỉ & Tọa độ (`Address`)**: gắn `wardCode` chuẩn với bảng `wards`, tọa độ `latitude / longitude` phân bổ quanh Kho Tổng Tỉnh cha.
2. **4 Phân khu kho (`FacilityZone`)**:
   - `ZONE-W-REC` (`RECEIVING`) — Khu Tiếp Nhận & Hạ Tải
   - `ZONE-W-LOCAL` (`SHIPPING`) — Khu Chia Tuyến Giao Nội Vùng
   - `ZONE-W-PROVINCE-DISPATCH` (`SORTING`) — Khu Xuất Hàng Đi Kho Tổng Tỉnh
   - `ZONE-W-RETURN` (`RETURN`) — Khu Hàng Hoàn & Xử Lý Sự Cố
3. **4 Tài khoản nhân sự (`User` + `Staff`)**:
   - **1 Nhân viên kho (`STAFF`)**:
     - `username`: `stf_w_<wardCode>` | `employeeCode`: `STF-W-<wardCode>`
   - **2 Tài xế giao hàng thường (`SHIPPER` — `DriverType.HUB_DELIVERY`)**:
     - `username`: `shp_w_<wardCode>_1`, `shp_w_<wardCode>_2`
     - `employeeCode`: `DRV-W-<wardCode>-1`, `DRV-W-<wardCode>-2`
     - `driverLicenseNumber`: `GPLX-W-<wardCode>-1`, `GPLX-W-<wardCode>-2` (`A1`)
     - Xe máy gắn sẵn (`MOTORBIKE`, `50 kg`, `0.20 m³`): `VEH-W-<wardCode>-1`, `VEH-W-<wardCode>-2` + `DriverVehicleAssignment` (`isActive = true`) + `DriverLocation`.
   - **1 Tài xế Hỏa tốc 2h (`SHIPPER` — `DriverType.ON_DEMAND`)**:
     - `username`: `exp_w_<wardCode>_1`
     - `employeeCode`: `EXP-W-<wardCode>-1`
     - `driverLicenseNumber`: `GPLX-E-<wardCode>-1` (`A1`)
     - Xe máy gắn sẵn (`MOTORBIKE`, `50 kg`, `0.20 m³`): `VEH-E-<wardCode>-1` + `DriverVehicleAssignment` (`isActive = true`) + `DriverLocation`.

### Ví dụ Tài Khoản Bưu Cục Cấp 3 Hay Dùng Để Test (TP.HCM – Tây Ninh – Hà Nội)

> **Mật khẩu chung:** `SlpTest@2026`

#### 1. TP. Hồ Chí Minh (Kho Cấp 2 cha: `FAC-HUB-PROV-79` → Miền 5 `FAC-SC-REGION5`)

| Phường/Xã | Mã Kho Cấp 3 | Nhân viên (`STAFF`) | 2 Tài xế thường (`HUB_DELIVERY`) | Tài xế Hỏa tốc (`ON_DEMAND`) |
| :--- | :--- | :--- | :--- | :--- |
| Phường Tăng Nhơn Phú | `FAC-W-26842` | `stf_w_26842` | `shp_w_26842_1`, `shp_w_26842_2` | `exp_w_26842_1` |
| Phường Thủ Đức | `FAC-W-26824` | `stf_w_26824` | `shp_w_26824_1`, `shp_w_26824_2` | `exp_w_26824_1` |
| Phường Linh Xuân | `FAC-W-26800` | `stf_w_26800` | `shp_w_26800_1`, `shp_w_26800_2` | `exp_w_26800_1` |
| Phường Bến Thành | `FAC-W-26743` | `stf_w_26743` | `shp_w_26743_1`, `shp_w_26743_2` | `exp_w_26743_1` |
| Xã Xuân Sơn | `FAC-W-26584` | `stf_w_26584` | `shp_w_26584_1`, `shp_w_26584_2` | `exp_w_26584_1` |

#### 2. Tây Ninh (Kho Cấp 2 cha: `FAC-HUB-PROV-80` → Miền 5 `FAC-SC-REGION5`)

| Phường/Xã | Mã Kho Cấp 3 | Nhân viên (`STAFF`) | 2 Tài xế thường (`HUB_DELIVERY`) | Tài xế Hỏa tốc (`ON_DEMAND`) |
| :--- | :--- | :--- | :--- | :--- |
| Xã Dương Minh Châu | `FAC-W-25552` | `stf_w_25552` | `shp_w_25552_1`, `shp_w_25552_2` | `exp_w_25552_1` |
| Phường Tân Ninh | `FAC-W-25459` | `stf_w_25459` | `shp_w_25459_1`, `shp_w_25459_2` | `exp_w_25459_1` |
| Phường Gò Dầu | `FAC-W-25654` | `stf_w_25654` | `shp_w_25654_1`, `shp_w_25654_2` | `exp_w_25654_1` |
| Phường Trảng Bàng | `FAC-W-25708` | `stf_w_25708` | `shp_w_25708_1`, `shp_w_25708_2` | `exp_w_25708_1` |

#### 3. Hà Nội (Kho Cấp 2 cha: `FAC-HUB-PROV-01` → Miền 2 `FAC-SC-REGION2`)

| Phường/Xã | Mã Kho Cấp 3 | Nhân viên (`STAFF`) | 2 Tài xế thường (`HUB_DELIVERY`) | Tài xế Hỏa tốc (`ON_DEMAND`) |
| :--- | :--- | :--- | :--- | :--- |
| Phường Hoàn Kiếm | `FAC-W-00070` | `stf_w_00070` | `shp_w_00070_1`, `shp_w_00070_2` | `exp_w_00070_1` |
| Phường Hà Đông | `FAC-W-09556` | `stf_w_09556` | `shp_w_09556_1`, `shp_w_09556_2` | `exp_w_09556_1` |
| Phường Cầu Giấy | `FAC-W-00166` | `stf_w_00166` | `shp_w_00166_1`, `shp_w_00166_2` | `exp_w_00166_1` |
| Phường Ba Đình | `FAC-W-00004` | `stf_w_00004` | `shp_w_00004_1`, `shp_w_00004_2` | `exp_w_00004_1` |
| Phường Long Biên | `FAC-W-00145` | `stf_w_00145` | `shp_w_00145_1`, `shp_w_00145_2` | `exp_w_00145_1` |

---

## 🚛 3. Tài Khoản Kho Cấp 1 & Cấp 2 (Trung Chuyển Liên Tỉnh / Liên Miền)

### 3.1. Nhân Viên Kho Cấp 1 & Cấp 2 (`STAFF`)

| Username | Mật khẩu | Họ và Tên | Mã NV | Kho Công Tác | Cấp Kho |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `stf_hub_hcm_1` | `SlpTest@2026` | Đặng Hoàng Lâm | `STF-HUB-02` | `FAC-HUB-PROV-79` (Kho Tổng TP. Hồ Chí Minh) | Cấp 2 |
| `stf_hub_tayninh_1` | `SlpTest@2026` | Trần Văn Hòa | `STF-TN-01` | `FAC-HUB-PROV-80` (Kho Tổng Tỉnh Tây Ninh) | Cấp 2 |
| `stf_hub_hn_1` | `SlpTest@2026` | Bùi Đức Thắng | `STF-HN-02` | `FAC-HUB-PROV-01` (Kho Tổng Thành phố Hà Nội) | Cấp 2 |
| `stf_sorter_south_1` | `SlpTest@2026` | Trần Văn Thắng | `STF-HUB-01` | `FAC-SC-REGION5` (Tổng Kho Miền 5 - Đông Nam Bộ) | Cấp 1 |
| `stf_sorter_danang_1` | `SlpTest@2026` | Trần Văn An | `STF-DN-01` | `FAC-SC-REGION4` (Tổng Kho Miền 4 - Đà Nẵng) | Cấp 1 |
| `stf_sorter_north_1` | `SlpTest@2026` | Nguyễn Tiến Dũng | `STF-HN-01` | `FAC-SC-REGION2` (Tổng Kho Miền 2 - Hà Nội) | Cấp 1 |

### 3.2. Tài Xế Trung Chuyển Cấp 1 & Cấp 2 (`SHIPPER`)

| Username | Mật khẩu | Họ và Tên Tài Xế | Mã NV | Kho Công Tác |
| :--- | :--- | :--- | :--- | :--- |
| `TQUY` | `SlpTest@2026` | Nguyễn Tấn Quý | `DRV-000003` | `FAC-HUB-PROV-79` (Kho Tổng TP. Hồ Chí Minh) |
| `drv_linehaul_hcm` | `SlpTest@2026` | Phạm Quốc Hùng | `DRV-LH-01` | `FAC-HUB-PROV-79` (Kho Tổng TP. Hồ Chí Minh) |
| `drv_linehaul_hcm_2` | `SlpTest@2026` | Nguyễn Văn Minh | `DRV-LH-04` | `FAC-HUB-PROV-79` (Kho Tổng TP. Hồ Chí Minh) |
| `drv_linehaul_dongnai` | `SlpTest@2026` | Nguyễn Tấn Đạt | `DRV-LH-02` | `FAC-SC-REGION5` (Tổng Kho Miền 5 - Đông Nam Bộ) |
| `drv_linehaul_south_1` | `SlpTest@2026` | Lê Hoàng Long | `DRV-LH-05` | `FAC-SC-REGION5` (Tổng Kho Miền 5 - Đông Nam Bộ) |
| `drv_linehaul_south_2` | `SlpTest@2026` | Võ Thành Đạt | `DRV-LH-06` | `FAC-SC-REGION5` (Tổng Kho Miền 5 - Đông Nam Bộ) |

---

### 3.3. Quy ước Tài Khoản Bổ Sung Cho Các Kho Cấp 1 & Cấp 2 Còn Lại (`tier1_2_staff_drivers.seed.ts`)

- **Cấp 1 (`FAC-SC-REGION1`..`6` — trừ `REGION5` đã có đủ):**
  - Nhân viên (`STAFF`): `stf_sc_region<1..6>` (vd `stf_sc_region1`, `stf_sc_region3`, `stf_sc_region6`)
  - Tài xế trung chuyển (`LINEHAUL_TRANSFER`, bằng `FC`, xe Container): `drv_lh_sc_region<1..6>`
- **Cấp 2 (`FAC-HUB-PROV-<provinceCode>` — trừ `79` đã có đủ):**
  - Nhân viên (`STAFF`): `stf_prov_<provinceCode>` (trừ `01` dùng `stf_hub_hn_1`, `80` dùng `stf_hub_tayninh_1`)
  - Tài xế trung chuyển (`LINEHAUL_TRANSFER`, bằng `C`, xe tải `TRUCK_1T5`): `drv_lh_prov_<provinceCode>` (vd `drv_lh_prov_01`, `drv_lh_prov_04`, `drv_lh_prov_80`...)

---

## 🛍️ 4. Tài Khoản Khách Hàng (`CUSTOMER`)

| Username | Mật khẩu | Tên Khách hàng / Shop |
| :--- | :--- | :--- |
| `cust_thuduc_1` → `cust_thuduc_6` | `SlpTest@2026` | Các shop mẫu khu vực TP. Thủ Đức |

---

## ⚙️ 5. Lệnh Chạy Seed Kho Cấp 3 Theo Từng Miền

```bash
cd backend
npx tsx prisma/seeds/tier3/region-1.seed.ts
npx tsx prisma/seeds/tier3/region-2.seed.ts
npx tsx prisma/seeds/tier3/region-3.seed.ts
npx tsx prisma/seeds/tier3/region-4.seed.ts
npx tsx prisma/seeds/tier3/region-5.seed.ts
npx tsx prisma/seeds/tier3/region-6.seed.ts
```
