# DEPLOY NOTES — Nâng cấp Phân loại Sọt & Cảnh báo Tải Xe

Tài liệu hướng dẫn triển khai các migration, seed và script đối soát lên **staging / production** theo đúng thứ tự an toàn, không làm gián đoạn vận hành.

---

## 1. Kiểm tra trước triển khai (Pre-flight)

1. Xác nhận biến môi trường `DATABASE_URL` trỏ đúng DB mục tiêu và đã backup snapshot PostgreSQL trước khi chạy migration.
2. Kiểm tra trạng thái migration hiện tại:
   ```bash
   cd smart-logistics-platform/backend
   npm exec -- prisma migrate status
   ```
3. **Xử lý trường hợp DB cũ đã có bảng nhưng chưa đồng bộ `_prisma_migrations`** (tương tự môi trường local khi có bản migration lịch sử `20260811094117_update_schema` chồng với `20261201072500_sync_pre_phase_a1_schema`):
   - Kiểm tra xem các enum/bảng của `20261201072500_sync_pre_phase_a1_schema` (ví dụ `ChatRole`, `chat_conversations`) đã tồn tại trong DB hay chưa.
   - Nếu **đã tồn tại** nhưng `prisma migrate deploy` báo lỗi `P3018 / type "ChatRole" already exists`, chạy:
     ```bash
     npm exec -- prisma migrate resolve --applied 20261201072500_sync_pre_phase_a1_schema
     ```
   - Tuyệt đối **không** dùng `prisma migrate reset` trên staging/production.

---

## 2. Áp dụng Migration & Generate Prisma Client

1. Áp dụng toàn bộ migration mới (gồm `20261207120000_add_warehouse_crate_packing_and_truck_load`, `20261207150000_add_frozen_alert_sent_and_exception_dedup`, và `20261207180000_add_crate_outer_dims_snapshot`):
   ```bash
   npm exec -- prisma migrate deploy
   ```
   - Mọi cột mới đều nullable hoặc có giá trị mặc định (`DEFAULT`), backfill tự động `tote_bags.opened_at = created_at` và `packing_exceptions.last_seen_at = created_at`.
   - Sọt cũ (legacy) trước migration giữ `storage_type = 'NORMAL'` và snapshot `NULL`; engine tự động loại sọt legacy khỏi ứng viên nhồi hàng mới nhưng vẫn cho chốt (`SEALED`), bốc lên xe (`LOADED`) và tính tải thực qua `getEffectiveToteLoad()`.
2. Sinh lại Prisma Client đúng phiên bản lock trong dự án (`package-lock.json` — `5.22.0`):
   ```bash
   npm exec -- prisma generate
   ```

---

## 3. Seed cấu hình & Xác minh 16 `SystemSetting`

1. Chạy seed (an toàn idempotent — dùng `upsert`):
   ```bash
   npm exec -- prisma db seed
   ```
2. Xác minh đủ **16 tham số `SystemSetting` mới** đang `is_active = true`:
   - `CRATE_INNER_LENGTH_CM` = `60`
   - `CRATE_INNER_WIDTH_CM` = `40`
   - `CRATE_INNER_HEIGHT_CM` = `35`
   - `CRATE_OUTER_LENGTH_CM` = `64` *(ngoài ≥ lòng; dùng tính thể tích chiếm chỗ trên xe tải)*
   - `CRATE_OUTER_WIDTH_CM` = `44` *(ngoài ≥ lòng)*
   - `CRATE_OUTER_HEIGHT_CM` = `38` *(ngoài ≥ lòng)*
   - `CRATE_MAX_WEIGHT_KG` = `25`
   - `CRATE_TARE_WEIGHT_KG` = `1.5`
   - `CRATE_FILL_RATIO_FROZEN` = `0.90`
   - `CRATE_FILL_RATIO_FRAGILE` = `0.70`
   - `CRATE_FILL_RATIO_NORMAL` = `0.90`
   - `CRATE_AUTO_SEAL_RATIO` = `0.95`
   - `FROZEN_CRATE_MAX_OPEN_MINUTES` = `15`
   - `TRUCK_MIN_LOAD_RATIO` = `0.80`
   - `TRUCK_BULKY_VOLUME_RATIO` = `0.95`
   - `TRUCK_UNDERLOAD_ALLOW_LEGACY_CLIENT` = `true`
3. **Chuyển sang chế độ chặt sau khi phát hành đủ Client (Post-Release Cutover)**:
   - Mặc định `TRUCK_UNDERLOAD_ALLOW_LEGACY_CLIENT = true` để các bản Web/Mobile cũ không truyền `confirmUnderload` không bị lỗi trong giai đoạn rollout.
   - **Sau khi Web Kho (Bước 4) và Mobile App (Bước 5) đã phát hành đầy đủ**, quản trị viên mở tab **Cấu hình hệ thống (`SystemConfigTab`)** chuyển `TRUCK_UNDERLOAD_ALLOW_LEGACY_CLIENT` sang **`false`** để mọi request xuất xe thiếu tải không truyền `confirmUnderload` đều bị chặn bằng HTTP `409 UNDERLOAD_CONFIRM_REQUIRED`.

---

## 4. Đối soát & Backfill tải sọt sau migration

1. Chạy chế độ **chỉ báo cáo** trước để kiểm tra số lượng sọt bị lệch `current_weight_kg` / `current_volume_cm3` (lưu ý: `current_weight_kg` chỉ tính khối lượng hàng, không gồm vỏ sọt):
   ```bash
   npx --no-install tsx -r dotenv/config scripts/reconcile_tote_load.ts
   ```
2. Nếu có sọt cũ đang mở/đã đóng chưa có giá trị denormalized (`current_weight_kg = 0` trong khi có kiện), chạy chế độ **sửa dữ liệu**:
   ```bash
   npx --no-install tsx -r dotenv/config scripts/reconcile_tote_load.ts --fix
   ```
3. Chạy lại chế độ chỉ báo cáo lần 2 để xác nhận `Sọt bị lệch: 0`.

---

## 5. Thứ tự phát hành (Release Order) & Cấu hình thực tế trước Go-Live

Thực hiện đúng thứ tự để không gián đoạn kho đang vận hành:

1. **Bước 1 — Backend (API + DB)**:
   - Chạy `prisma migrate deploy` (3 migration: `20261207120000`, `20261207150000`, `20261207180000`), `prisma generate`, `prisma db seed` (đủ 16 `SystemSetting` mới) và `reconcile_tote_load.ts --fix`.
   - Build & restart backend:
     ```bash
     npm run build
     ```
   - Smoke test các endpoint chính:
     - `GET /api/v1/settings` → thấy đủ 16 key cấu hình sọt & tải xe.
     - `GET /api/v1/orders/zone-totes?facilityId=<id>` → không tự sinh sọt rỗng.
     - `POST /api/v1/orders/assign-zone` → trả `shortCode`, `storageType`, `instruction: "Bỏ vào sọt ..."`, `crateLoad`.
     - `GET /api/v1/shipments/:id/load-summary` → trả tải/thể tích phủ bì, cảnh báo và gợi ý thứ tự xếp xe.
   - **Lưu ý đo sọt thực tế tại kho**: trước khi mở vận hành chính thức, quản lý kho cần **đo kích thước thật của loại sọt chuẩn đang dùng** (chiều dài/rộng/cao **lòng trong**, kích thước **phủ bì bên ngoài**, **khối lượng vỏ rỗng**, và **tải tối đa**) rồi cập nhật ngay trong màn hình `Cấu hình hệ thống` (`SystemConfigTab`) — thay đổi sẽ tự động áp dụng cho mọi sọt mới tạo sau đó.
2. **Bước 2 — Web Kho (Frontend)**:
   - Chạy `npm ci && npm run build` tại `frontend/` và deploy static bundle mới.
   - Sau bước này, Web Kho đã luôn gửi `confirmUnderload: false` tường minh khi xuất xe và hiển thị hộp thoại xác nhận khi nhận HTTP `409`.
3. **Bước 3 — Mobile App (Flutter)**:
   - Phát hành bản cập nhật mới cho tài xế (`driver_service.dart`, `qr_scanner_dialog.dart`, `tote_detail_dialog.dart`) để nhận diện mã sọt `DL/DV/TH`, hiện `% tải xe`, gợi ý xếp sọt và hộp thoại đỏ nguyên văn lỗi chặn.
4. **Bước 4 — Khóa công tắc client cũ (Cutover)**:
   - Sau khi Web Kho đã phát hành **và đa số tài xế đã cập nhật Mobile App mới**, mở `SystemConfigTab` → nhóm **Tải xe & Cảnh báo xuất bến** → chuyển `TRUCK_UNDERLOAD_ALLOW_LEGACY_CLIENT` từ `true` sang **`false`**.
   - Từ thời điểm này, mọi request `PATCH /shipments/:id/status` sang `IN_TRANSIT` thiếu tải mà không truyền `confirmUnderload: true` đều bị chặn bằng HTTP `409 UNDERLOAD_CONFIRM_REQUIRED`.

---

## 6. Kế hoạch Rollback (Rollback Plan)

- **Rollback nhanh ứng dụng (không mất dữ liệu)**:
  - Nếu gặp sự cố sau khi bật chế độ chặt `TRUCK_UNDERLOAD_ALLOW_LEGACY_CLIENT = false`, có thể bật lại về `true` ngay trong `SystemConfigTab` (không cần restart server).
  - Nếu cần lùi bản phát hành backend/web: deploy lại bản build trước đó. Vì toàn bộ cột mới trên `packages`, `tote_bags`, `warehouse_scans` đều nullable hoặc có `DEFAULT`, backend cũ vẫn đọc/ghi bình thường mà không cần drop cột ngay lập tức.
- **Rollback DB hoàn toàn (chỉ khi cần khôi phục sạch schema)**:
  1. Khôi phục từ bản backup snapshot PostgreSQL trước triển khai, **HOẶC**
  2. Chạy SQL rollback thủ công theo thứ tự ngược (`ALTER TABLE tote_bags DROP COLUMN outer_length_cm, outer_width_cm, outer_height_cm`, `DROP TABLE packing_exceptions`, `DROP TABLE tote_code_counters`, `ALTER TABLE ... DROP COLUMN ...`, `DROP TYPE "StorageType"`) và xóa 3 dòng tương ứng trong `_prisma_migrations` (`20261207180000_...`, `20261207150000_...`, `20261207120000_...`).

---

## 7. Technical Debt đã ghi nhận (chưa xử lý trong đợt này)

1. **Drift cũ ở 3 bảng Phase C (`20261204152000_add_phase_c_shop_settlements`)**:
   - Đã được chuẩn hóa trong migration `20261207080530_add_camera_types_and_driver_violations` (PR #17); `prisma migrate diff` hiện báo `No difference detected`.
2. **Quan hệ `Order – Package` hiện đang là 1–1 (`Package.orderId @unique`)**:
   - Đợt này giữ nguyên 1–1 (đơn vị xếp sọt = `Package`).
   - Để hỗ trợ nghiệp vụ *"đơn hỗn hợp = 1 đơn nhiều kiện/SKU tách 3 loại sọt gắn chung `orderId`"* cần chuyển `Order – Package` sang 1–N (hoặc tách bảng `OrderItem`) và rà soát toàn bộ nơi đang dùng `order.package`.
   - **Bug tồn đọng trong `order.service.ts` (`createOrder`)**: hàm hiện lặp `for (const pkg of dto.packages)` nhưng `Package.orderId` có ràng buộc `@unique` → nếu gọi API tạo đơn với `dto.packages.length > 1` sẽ văng lỗi unique constraint. Giữ nguyên để xử lý đồng bộ khi chuyển 1–N.
3. **Flake `P2002 shipment_code` trong `scripts/test_incident_stop_handover_real_db.ts` (PR #17)**:
   - Hàm `attachOrderToRoute` sinh `shipmentCode` theo `Date.now()`; khi 2 lời gọi rơi vào cùng 1 mili-giây có thể phát sinh lỗi `Unique constraint failed on (shipment_code)`. Chạy lại sẽ PASS 8/8; ghi nhận để thêm bộ đếm tăng dần/UUID ở đợt riêng.

---

## 8. Hướng dẫn thiết lập Mobile Flutter trên Windows (Local Dev)

1. **Tạo file cấu hình cục bộ `app_config.dart`** (file này bị `.gitignore` bỏ qua, không commit):
   ```powershell
   cd smart-logistics-platform\mobile
   Copy-Item lib\core\config\app_config.example.dart lib\core\config\app_config.dart
   ```
   - Android Emulator: giữ `baseUrl = 'http://10.0.2.2:5000/api/v1'`.
   - Điện thoại thật (cùng Wi-Fi/LAN): đổi sang `http://<IP LAN máy tính>:5000/api/v1`.
2. **Cài package, phân tích tĩnh, chạy test và build APK debug** (chạy trong PowerShell / Windows Terminal ngoài môi trường có proxy tự ký):
   ```powershell
   flutter pub get
   flutter analyze
   flutter test
   flutter build apk --debug
   ```
   - Lưu ý: nếu `flutter pub get` trên Windows làm thay đổi xuống dòng (`LF → CRLF`) các file generated trong `mobile/linux/flutter/*`, `mobile/macos/Flutter/GeneratedPluginRegistrant.swift`, `mobile/windows/flutter/*`, hãy `git restore` trước khi commit.
   - Lưu ý Android 9+ (API 28+): `AndroidManifest.xml` hiện chưa bật `android:usesCleartextTraffic="true"`; nếu gặp lỗi `CLEARTEXT communication not permitted` khi test HTTP local trên máy thật/WebView, chỉ nên bật trong `android/app/src/debug/` (không bật ở cấu hình release).
