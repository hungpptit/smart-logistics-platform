# Code Review & Refactor — 12/2026

Nhánh: `refactor/code-quality-architecture-ux` (đã merge vào `main`).
Phạm vi kiểm tra: backend (Express + Prisma), ai-service, frontend (React + Vite), hạ tầng Docker.
App mobile Flutter **chưa được chạy** trong đợt này (máy review không cài Flutter SDK).

## 1. Cách đã kiểm tra

| Hạng mục | Kết quả |
| :--- | :--- |
| Dựng hạ tầng Docker, `prisma migrate deploy`, seed + seed Thủ Đức + case 2 + COD | OK |
| Đăng nhập 4 vai trò (admin / staff / shipper / customer) | OK |
| Quét tự động **55 endpoint GET × 4 vai trò** (220 request) | 1 lỗi 500 → đã sửa |
| Thử IDOR: khách hàng đọc/xem đơn của khách khác | Bị chặn đúng (403) |
| Duyệt UI: trang tra cứu, 11 tab admin, 9 tab staff, dashboard khách hàng | Không lỗi console |
| `npm run verify` (typecheck 3 gói + 23 unit test + build) | Pass |

## 2. Lỗi đã sửa

### Nghiêm trọng
1. **Biến môi trường được nạp quá muộn.** `dotenv.config()` chạy sau khi mọi `import` đã thực thi, nên Redis client,
   RabbitMQ, mail worker và Socket.IO gateway luôn dùng giá trị mặc định. Hệ quả: gateway xác thực JWT bằng secret
   hardcode khác secret ký token → **socket đăng nhập không bao giờ vào được room `user:<id>`** (thông báo realtime theo
   user không hoạt động); backend treo khi khởi động nếu Redis/RabbitMQ không ở cổng mặc định.
   → Thêm `src/config/env.ts` (import đầu tiên), mọi module đọc cấu hình từ đây.
2. **Lộ dữ liệu cá nhân qua endpoint kho.** `GET /orders/tote/:code/packages`, `sorting-history`, `zone-totes`,
   `seal-tote`, `assign-zone`, `:code/sort-zone` không giới hạn vai trò → tài khoản khách hàng đọc được tên, SĐT,
   địa chỉ của mọi kiện trong tote. → Giới hạn ADMIN/STAFF (tote packages thêm SHIPPER).
3. **Trang tra cứu công khai lộ SĐT, địa chỉ và toạ độ GPS chính xác** của người gửi/nhận, trong khi mã đơn đoán được
   tuần tự. → Che SĐT (`098****001`), làm tròn toạ độ ~110 m, rate limit 60 req/phút.
4. **`frontend` không build được trên `master`** (`tsc -b` lỗi do import thừa).
5. **`ai-service/node_modules` (997 file) và `ai-service/.env` chứa Goong API key bị commit.**

### Trung bình
- Tote không tồn tại → lỗi Prisma 500 thay vì 404.
- JWT secret có fallback hardcode ở 7 chỗ → bắt buộc khi production.
- Socket.IO CORS `origin: '*'`; REST CORS hardcode → cấu hình qua `FRONTEND_URL` / `CORS_ORIGINS`.
- Rate limiter dùng chung 1 Map cho mọi route và không bao giờ dọn → mỗi limiter có bucket riêng, tự dọn, trả `Retry-After`.
- Các script `npm run db:*` không nạp `.env` (lỗi `DATABASE_URL not found`).
- Cước vận chuyển có thể lẻ đồng (VD 16.350,37 đ) trong khi ZaloPay yêu cầu số nguyên → làm tròn từng thành phần.
- Dashboard admin: "+18.4% so với kỳ trước" và "Tiết kiệm +15.8% nhờ AI GA" là **chuỗi hardcode**; doanh thu tính cả đơn
  huỷ và hiển thị "1,686 Tr.đ" (dễ đọc thành 1.686 triệu, thực tế là 1.686.000 đ).

### UX
- Bundle JS ban đầu 2,6 MB → **286 kB** (lazy-load dashboard, bản đồ, trang quy định, trang thanh toán).
- F5 khi đã đăng nhập bị nháy trang chủ + nút "Đăng nhập" → hiển thị màn hình chờ.
- Lỗi tra cứu hiện 2 lần (inline + toast) → chỉ inline.
- Khách hàng thấy nhãn "Bảng quản trị hệ thống" → nhãn theo vai trò.
- `<html lang="en">` cho nội dung tiếng Việt; tiêu đề tab "Velocity" khác logo "Smart Logistics".
- Mô tả tab phân loại zone hiện nguyên ký tự `**markdown**`.

### Trợ lý AI (RAG)
- Lần chat đầu tiên khi chưa có cache bị treo khoảng 7 phút: 366 đoạn tài liệu được gửi lên NVIDIA lần lượt từng đoạn,
  ngay trong request của người dùng, và cache chỉ được lưu khi chạy xong toàn bộ.
  → Gửi theo lô 32 đoạn/request, lưu cache sau mỗi lô, đồng bộ chạy nền ngay khi server khởi động.
  Trong lúc đồng bộ, chat dùng tìm kiếm từ khoá. Thời gian đồng bộ từ đầu: ~7 phút → dưới 2 phút.

### Dọn dẹp
- Xoá `PricingEngine` + 3 calculator không được dùng; tách `computeShippingFee()` thuần để test.
- Gộp logic load user trùng lặp giữa `authMiddleware` và `optionalAuthMiddleware`.
- Bỏ dependency vòng `"smart-logistics-platform": "file:.."` trong backend/ai-service.
- `docker-compose.yml`: bỏ `version` lỗi thời, cổng/mật khẩu cấu hình được, healthcheck RabbitMQ.
- Chạy song song các truy vấn KPI analytics.

## 3. Việc cần làm tiếp (chưa sửa — cần team quyết định)

| Ưu tiên | Việc | Lý do |
| :--- | :--- | :--- |
| 🔴 | **Đổi (rotate) Goong API key** đã từng nằm trong `ai-service/.env` | Key vẫn còn trong lịch sử git |
| 🔴 | Thêm CI (GitHub Actions chạy `npm run verify`) | Lỗi build trên master đã lọt vào mà không ai biết |
| 🟠 | Tách các service "khổng lồ": `order.service.ts` (2.494 dòng), `zalopay.service.ts` (1.803), `routing.service.ts` (1.613), `cod.service.ts` (1.609) | Khó test, khó review, dễ xung đột merge |
| 🟠 | 8 controller truy vấn Prisma trực tiếp (VD `tracking.controller.ts`) | Bỏ qua tầng service, logic nghiệp vụ nằm rải rác |
| 🟠 | VRP/K-Means bị **nhân bản** ở `backend/src/services/routing` và `ai-service/src/services` | Hai bản sẽ lệch nhau; nên để ai-service là nguồn duy nhất |
| 🟠 | Frontend có 87 lời gọi `fetch(\`${CONFIG.API_BASE_URL}…\`)` thủ công, chỉ 2 file dùng `services/api.ts` | Xử lý token/refresh/lỗi không thống nhất |
| 🟠 | Frontend dùng state `view` thay cho router | Không có deep link, nút Back của trình duyệt không hoạt động |
| 🟡 | Component quá lớn: `map.tsx` (2.198 dòng), `CreateOrderModal.tsx` (2.005), `OrderTab.tsx` (1.460) | Nên tách theo bước/section |
| 🟡 | 34 cảnh báo `react-hooks/exhaustive-deps` | Cần sửa từng chỗ có kiểm thử, không sửa máy móc (dễ gây vòng lặp render) |
| 🟡 | Dùng cả `class-validator` (12 file) và `zod` (2 file) | Chọn một |
| 🟡 | 61 script ad-hoc trong `backend/scripts` + `backend/src/scripts`, file `.xlsx`/`.py` ở thư mục gốc | Gom vào `tools/`, xoá script một lần |
| 🟡 | Rate limiter & Socket.IO lưu trạng thái trong bộ nhớ | Khi chạy nhiều instance cần Redis adapter / Redis store |
| 🟡 | Goong key hardcode trong `mobile/lib/core/constants/api_constants.dart` | Nên đưa vào `--dart-define` |
| 🟠 | Tài liệu tri thức của AI nói cước gói Tiêu chuẩn tính theo khoảng cách, nhưng code chỉ tính khoảng cách cho EXPRESS/COLD_CHAIN | AI tư vấn sai cho khách; cần thống nhất tài liệu và logic tính cước |
| 🟡 | Thương hiệu chưa thống nhất: "Velocity" (dashboard, mobile, email) vs "Smart Logistics" (trang công khai) | Quyết định một tên |
