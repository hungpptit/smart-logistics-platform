# Smart Logistics Platform — Bộ Kiểm Thử & Đo Thông Số Thực Tế

Thư mục này hoàn toàn độc lập với mã nguồn sản phẩm (`backend/src`, `ai-service/src`, `frontend`, `mobile`), dùng để đo đạc thực nghiệm các chỉ số hiệu năng phục vụ mục **4.4.3 – 4.4.6** của báo cáo.

## Yêu cầu môi trường
- Đã cài dependencies trong `backend/` (`npm install` ở `backend/`).
- Đã cài `socket.io-client` trong `benchmarks/` (`npm install` ở `benchmarks/`).
- Đang bật **PostgreSQL**, **Redis** và **Backend (`PORT=5000`)** khi chạy bài đo `02_realtime_gps_benchmark.ts` và `03_ai_assistant_benchmark.ts`.

## Các lệnh chạy kiểm thử

1. **Bảng 4.2 — Đo hiệu năng tối ưu lộ trình VRP (K-Means + Matrix + GA + 2-Opt):**
   ```powershell
   # Mặc định: Haversine hiệu chỉnh (nhanh, đo trực tiếp 10..500 điểm)
   npx --prefix ../backend tsx 01_vrp_benchmark.ts

   # Chế độ đo kèm Goong Maps / OSRM thực tế (cẩn thận quota & timeout)
   npx --prefix ../backend tsx -r dotenv/config 01_vrp_benchmark.ts --live-matrix
   ```

2. **Bảng 4.3 — Đo tải & độ trễ Real-time GPS (Socket.io + Redis):**
   ```powershell
   # Mặc định đo đầy đủ 50, 100, 500, 1000 tài xế (mỗi mức chạy 15s, gửi 3s/lần)
   npm run bench:gps

   # Tùy chỉnh nhanh (ví dụ chỉ test 50,100 trong 9s):
   npx --prefix ../backend tsx -r dotenv/config 02_realtime_gps_benchmark.ts dotenv_config_path=../backend/.env --levels=50,100 --duration=9
   ```

3. **Bảng 4.4 — Đo hiệu năng & độ chính xác Trợ lý AI (8 kịch bản RAG + Tool + Vision):**
   ```powershell
   # Chạy nhanh kiểm chứng pipeline (mặc định 3 lượt / kịch bản)
   npm run bench:ai

   # Chạy đủ 50 lượt / kịch bản giống báo cáo (400 lượt gọi LLM - lưu ý tốc độ API NVIDIA NIM)
   npx --prefix ../backend tsx -r dotenv/config 03_ai_assistant_benchmark.ts dotenv_config_path=../backend/.env --runs=50
   ```

4. **Chạy toàn bộ & tổng hợp kết quả:**
   ```powershell
   npm run bench:all
   ```

Kết quả thô (`.json`) và bảng báo cáo Markdown (`.md`) được lưu tự động trong `benchmarks/results/`.
