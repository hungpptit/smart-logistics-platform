# 🚚 Smart Logistics Platform (SLP)

> Hệ thống Quản lý Vận tải & Tối ưu Lộ trình thời gian thực (Real-time Vehicle Routing Problem & Telemetry Engine).

Smart Logistics Platform (SLP) là giải pháp Enterprise-grade hỗ trợ số hóa toàn diện quy trình logistics từ khâu nhận đơn, xử lý kho bãi, gom cụm đơn hàng, tối ưu tuyến đường di chuyển (AI Routing) và theo dõi hành trình thời gian thực của tài xế thông qua thiết bị định vị/Mobile App.

---

## 🏗️ Kiến Trúc Hệ Thống (Tech Stack)

| Phân hệ | Công nghệ sử dụng | Vai trò |
| :--- | :--- | :--- |
| **Backend Core** | Node.js (TypeScript) + Express.js | API Gateway, Quản lý Nghiệp vụ & Điều phối |
| **Database** | PostgreSQL 15 + PostGIS Extension | Lưu trữ dữ liệu quan hệ và tính toán hình học bản đồ (Geospatial) |
| **Realtime Telemetry** | Redis 7 + Socket.io | Lưu cache GPS tần suất cao, đồng bộ realtime vị trí tài xế |
| **ORM Layer** | Prisma ORM (Schema-Driven) | Type-safe Database Mapping & Migration |
| **AI Routing Engine** | OR-Tools / Genetic Algorithm | Giải bài toán tối ưu hóa tuyến đường nhiều điểm đỗ (VRP) |

---

## 📂 Cấu Trúc Thư Mục Dự Án

```text
smart-logistics-platform/
├── backend/                  # Mã nguồn Backend API Service (Express + TypeScript)
│   ├── prisma/               # Cấu hình Prisma (Schema & Seeding)
│   │   ├── migrations/       # Nhật ký lịch sử thay đổi Database Schema
│   │   ├── schema.prisma     # File schema tối hậu chứa 38 bảng dữ liệu
│   │   └── seed.ts           # Script nạp dữ liệu Master/Lookup ban đầu
│   ├── src/                  # Mã nguồn TypeScript chính
│   │   ├── controllers/      # Bộ tiếp nhận request và trả response
│   │   ├── services/         # Tầng xử lý logic nghiệp vụ chính
│   │   ├── index.ts          # Điểm khởi chạy server (Express + Socket.io)
│   │   └── ...
│   ├── package.json          # Quản lý dependencies & scripts chạy dự án
│   └── tsconfig.json         # Cấu hình trình biên dịch TypeScript
├── Design DB/                # Tài liệu thiết kế chi tiết 9 Module Database
├── docker-compose.yml        # Orchestration file cho Postgres (PostGIS) & Redis
├── setup.md                  # Tài liệu kiến trúc và tech stack tối hậu
└── README.md                 # Hướng dẫn cài đặt và vận hành này
```

---

## ⚡ Hướng Dẫn Cài Đặt & Chạy Dự Án (Quick Start)

### Yêu cầu
* **Docker Desktop** (đang chạy) · **Node.js ≥ 20** · NPM

### 1. Hạ tầng (PostgreSQL + PostGIS, Redis, RabbitMQ)

```bash
docker compose up -d
```

Nếu máy đã có Postgres/Redis khác chiếm cổng `5432`/`6379`, đổi cổng host bằng biến môi trường:

```bash
SLP_POSTGRES_PORT=5442 SLP_REDIS_PORT=6389 SLP_RABBITMQ_PORT=5682 SLP_RABBITMQ_UI_PORT=15682 docker compose up -d
```

(và sửa `DATABASE_URL`, `REDIS_PORT`, `RABBITMQ_URL` trong `backend/.env` cho khớp).

### 2. Cấu hình môi trường

```bash
cp backend/.env.example backend/.env        # điền GOONG_API_KEY, NVIDIA_API_KEY, EMAIL_*, CLOUDINARY_* nếu cần
cp ai-service/.env.example ai-service/.env
```

> `JWT_SECRET` / `JWT_REFRESH_SECRET` là **bắt buộc** khi `NODE_ENV=production` — server từ chối khởi động nếu thiếu.

### 3. Cài đặt & khởi tạo CSDL

```bash
npm install && npm run install:all
cd backend
npx prisma migrate deploy      # áp dụng toàn bộ migrations
npx prisma db seed             # dữ liệu danh mục, 34 tỉnh, bưu cục, 4 tài khoản demo
npm run db:seed-case2          # (tuỳ chọn) 10 đơn hàng demo
cd ..
```

### 4. Chạy toàn bộ hệ thống

```bash
npm run dev:all
```

| Thành phần | URL |
| :--- | :--- |
| Web (React + Vite) | http://localhost:5173 |
| Backend API + Socket.IO | http://localhost:5000 (health: `/health`) |
| Swagger API Docs | http://localhost:5000/api-docs |
| AI Service (VRP / K-Means) | http://localhost:5001 |
| RabbitMQ UI | http://localhost:15672 |

**Tài khoản demo** (từ `prisma/seed.ts`): `admin / AdminPassword123`, `staff / StaffPassword123`,
`shipper / DriverPassword123`, `customer / CustomerPassword123`.

### 5. Kiểm tra chất lượng

```bash
npm run typecheck   # backend + ai-service + frontend
npm test            # unit test backend (node:test, không cần DB)
npm run lint        # oxlint frontend
npm run verify      # typecheck + test + build
```

### Vận hành hằng ngày

```bash
docker compose start     # bật lại hạ tầng (docker compose stop để tắt, giữ dữ liệu)
npm run dev:all
```

> Khi kéo code mới có migration: `cd backend && npx prisma migrate deploy`.

### 🔍 Prisma Studio

```bash
cd backend && npx prisma studio   # http://localhost:5555
```

---

## 🗄️ Danh sách 9 Module Database đã cấu hình

Hệ thống đã được thiết kế hoàn tất với cấu trúc 38 bảng liên kết chặt chẽ:
1. **Module 1: Authentication & Authorization** (Quản lý User, Roles, Permissions chuẩn RBAC).
2. **Module 2: Customers & Addresses** (Thông tin khách hàng B2C/B2B và Sổ địa chỉ chuẩn hóa).
3. **Module 3: Facility Network** (Mạng lưới tổng kho, kho khu vực, trạm giao nhận và phân khu kho).
4. **Module 4: Orders & Services** (Đơn hàng, gói cước dịch vụ và kiện hàng nhỏ lẻ).
5. **Module 5: Shipment Management** (Vận đơn chặng giữa, kiểm soát xuất nhập kho chặng).
6. **Module 6: Fleet & Driver Management** (Tài xế, đội xe, tải trọng xe và GPS thời gian thực).
7. **Module 7: Routing & Dispatch Engine** (Tuyến giao hàng tối ưu, thứ tự điểm dừng và log di chuyển của xe).
8. **Module 8: Tracking, Scan & POD** (Bằng chứng giao hàng POD: ảnh chụp, chữ ký, OTP; nhật ký quét barcode kiểm kho).
9. **Module 9: System Configuration** (Cấu hình tham số AI & nghiệp vụ động, không hard-code).

---

## 💡 Lưu ý cho Lập Trình Viên (Developer Rules)

1. **Thay đổi cấu trúc bảng**: 
   Nếu cần sửa đổi trường thông tin hoặc thêm bảng mới, hãy sửa file [schema.prisma](backend/prisma/schema.prisma) sau đó chạy lệnh dưới đây để tạo file migration mới:
   ```bash
   npx prisma migrate dev --name <ten_migration_goi_nho>
   ```
2. **Seeding dữ liệu thử nghiệm**:
   Bất kỳ dữ liệu danh mục tĩnh nào cần có sẵn khi chạy hệ thống mới, hãy bổ sung vào file [seed.ts](backend/prisma/seed.ts) để đồng bộ cho toàn bộ đội ngũ phát triển.
3. **Mã hóa tọa độ**:
   Cột tọa độ địa lý `latitude` và `longitude` trên bảng `addresses` luôn yêu cầu độ chính xác kiểu số thực (`Float` / `Double Precision`) để đảm bảo thuật toán AI Routing và Google Maps hoạt động chính xác.

---

Chúc nhóm **Hưng, Kiều và Quý** xây dựng đồ án thành công xuất sắc! 🚀
