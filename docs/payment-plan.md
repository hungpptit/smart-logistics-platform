# 📋 KẾ HOẠCH TRIỂN KHAI PHÂN HỆ ĐỐI SOÁT COD & CỔNG THANH TOÁN ZALOPAY (ĐÃ ĐIỀU CHỈNH & DUYỆT)

> **Dự án**: Smart Logistics Platform (SLP)  
> **Tác giả kế hoạch**: Hồ Thuận Kiều  
> **Trạng thái**: **ĐÃ ĐƯỢC DUYỆT** (Approved with 11 adjustments)  
> **Mục tiêu**: Hoàn thiện trọn vẹn 2 phân hệ thanh toán huyết mạch: Quản lý & Đối soát COD (Cash On Delivery) và Cổng thanh toán trực tuyến ZaloPay Sandbox.

---

## 1. Bối Cảnh Nghiệp Vụ & Quy Tắc Thiết Kế

1. **Cước vận chuyển (Shipping Fee)**: Người gửi (hoặc người nhận) thanh toán:
   - Trả online ngay lúc tạo đơn hoặc thanh toán chặng cuối thông qua Cổng ZaloPay (QR / Deeplink).
   - Trả bằng tiền mặt khi gửi/nhận hàng.
2. **Tiền thu hộ COD (Cash On Delivery)**:
   - Người nhận thanh toán tiền mặt cho Shipper khi giao hàng thành công.
   - Shipper giữ tiền mặt thu hộ và có nghĩa vụ nộp lại cho Bưu cục chặng cuối (`LAST_MILE_STATION`).
   - Bưu cục/Kế toán tiếp nhận tiền mặt, kiểm đếm thực tế, đối soát và xác nhận phiếu nộp tiền.
   - **Vòng đời trạng thái COD của đơn hàng**: `PENDING_COLLECTION` $\to$ `COLLECTED` $\to$ `REMITTED`.
   - *Lưu ý*: `IN_REMITTANCE_PENDING` chỉ là trạng thái suy ra trên giao diện/báo cáo khi đơn hàng có `codCollectionStatus === 'COLLECTED'` và `remittanceId !== null`, **tuyệt đối không thêm vào enum Database**.
3. **Quy tắc cốt lõi (11 điều chỉnh bắt buộc)**:
   - **Kiểm tra schema `OrderPayment`**: Chưa có trường `actual_cod_collected` (hiện chỉ có ở `delivery_proofs`), cần thêm `actualCodCollected` vào `OrderPayment`.
   - **Bỏ `facilityId` khỏi `CreateRemittanceDto`**: Server tự trích xuất bưu cục quản lý (`assignedFacilityId`) từ hồ sơ `Staff` của Shipper đang đăng nhập.
   - **Chống nộp trùng không dùng Partial Index**: Thực hiện bằng atomic transaction:
     ```typescript
     const updateCount = await tx.orderPayment.updateMany({
       where: {
         id: { in: orderPaymentIds },
         remittanceId: null,
         codCollectionStatus: CodCollectionStatus.COLLECTED,
         order: {
           routeStops: {
             some: {
               route: { driverId: currentStaff.id }
             }
           }
         }
       },
       data: { remittanceId: newRemittance.id }
     });
     if (updateCount.count !== orderPaymentIds.length) {
       throw new BadRequestException('Một hoặc nhiều đơn hàng không hợp lệ, không thuộc quyền quản lý hoặc đã nằm trong phiếu nộp khác');
     }
     ```
   - **Thêm model `CodRemittanceItem`**: Lưu vết lịch sử đơn hàng của từng phiếu nộp tiền (kể cả khi phiếu bị `REJECTED` và đơn được gỡ `remittanceId = null`).
   - **Chống xử lý phiếu trùng (Double-action prevention)**: Các API `confirm` và `reject` sử dụng:
     ```typescript
     const res = await tx.codRemittance.updateMany({
       where: { id: remittanceId, status: RemittanceStatus.PENDING },
       data: { ... }
     });
     if (res.count !== 1) {
       throw new BadRequestException('Phiếu nộp tiền không tồn tại hoặc đã được xử lý trước đó');
     }
     ```
   - **Kiểm tra quyền khi thu COD (`collect`)**: Phải xác thực đơn hàng nằm trong lộ trình (`Route`) hoặc nhiệm vụ (`DeliveryTask`) được giao cho chính Shipper đang gửi request.
   - **Ràng buộc Hook `DELIVERED`**: Khi đơn chuyển trạng thái sang `DELIVERED`, nếu `finalCodAmount > 0` thì bắt buộc phải có `actualCodCollected`, nếu thiếu phải ném `BadRequestException`.
   - **Chuẩn hóa ZaloPay Callback & Refund**:
     - Callback: Phải kiểm tra `app_trans_id` tồn tại trong hệ thống và số tiền `amount` khớp chính xác với `PaymentTransaction`.
     - Refund MAC: Theo [Tài liệu chính thức ZaloPay v2 Refund](https://docs.zalopay.vn/v2/refund/), chuỗi ký MAC dùng Key 1 có định dạng:
       $$\text{macInput} = \text{app\_id} \mid \text{zp\_trans\_id} \mid \text{amount} \mid \text{description} \mid \text{timestamp}$$
       *(Không chèn `refund_fee_amount` vào chuỗi MAC để tránh lỗi -402 Signature Mismatch).*
   - **Mọi phép tính tiền tệ**: Sử dụng `Prisma.Decimal`. Mã phiếu `NT-YYYYMMDD-xxx` lấy ngày theo múi giờ Việt Nam (`Asia/Ho_Chi_Minh` - GMT+7); nếu trùng unique code do ghi đồng thời thì tự động retry (tối đa 3 lần).
   - **Script kiểm thử**: Tạo script `npm run db:seed-cod` tạo sẵn các đơn hàng `DELIVERED` có COD sẵn sàng cho Shipper test luồng nộp tiền.

---

## 2. Thay Đổi Cơ Sở Dữ Liệu (Database Schema Changes)

File chỉnh sửa: `backend/prisma/schema.prisma`

### 2.1. Thêm Enum `RemittanceStatus`
```prisma
enum RemittanceStatus {
  PENDING    // Shipper đã tạo phiếu nộp, chờ Bưu cục kiểm đếm & xác nhận
  CONFIRMED  // Bưu cục đã nhận tiền và xác nhận thành công
  REJECTED   // Bưu cục từ chối phiếu (sai tiền, thiếu tiền chưa giải trình,...)
}
```

### 2.2. Thêm Model `CodRemittance` (Phiếu nộp tiền COD)
```prisma
model CodRemittance {
  id              String              @id @default(uuid()) @db.Uuid
  code            String              @unique @map("code") @db.VarChar(50) // Dạng: NT-YYYYMMDD-xxx (Asia/Ho_Chi_Minh)
  shipperId       String              @map("shipper_id") @db.Uuid
  facilityId      String              @map("facility_id") @db.Uuid
  expectedAmount  Decimal             @map("expected_amount") @db.Decimal(12, 2) // Tổng tiền COD server tự tính
  actualAmount    Decimal?            @map("actual_amount") @db.Decimal(12, 2)   // Tiền mặt thực tế Bưu cục nhận
  difference      Decimal?            @map("difference") @db.Decimal(12, 2)      // Chênh lệch = actualAmount - expectedAmount
  status          RemittanceStatus    @default(PENDING) @map("status")
  confirmedById   String?             @map("confirmed_by_id") @db.Uuid          // Staff hoặc Admin xác nhận
  confirmedAt     DateTime?           @map("confirmed_at") @db.Timestamptz
  note            String?             @db.Text                                   // Ghi chú (bắt buộc nếu có chênh lệch)
  rejectReason    String?             @map("reject_reason") @db.Text             // Lý do từ chối (bắt buộc nếu REJECTED)
  createdAt       DateTime            @default(now()) @map("created_at") @db.Timestamptz
  updatedAt       DateTime            @updatedAt @map("updated_at") @db.Timestamptz

  shipper         Staff               @relation("ShipperRemittances", fields: [shipperId], references: [id], onDelete: Restrict)
  facility        Facility            @relation("FacilityRemittances", fields: [facilityId], references: [id], onDelete: Restrict)
  confirmedBy     Staff?              @relation("StaffConfirmedRemittances", fields: [confirmedById], references: [id], onDelete: SetNull)
  orderPayments   OrderPayment[]
  items           CodRemittanceItem[]

  @@index([shipperId, status], name: "idx_remittance_shipper_status")
  @@index([facilityId, status], name: "idx_remittance_facility_status")
  @@index([createdAt], name: "idx_remittance_created_at")
  @@map("cod_remittances")
}
```

### 2.3. Thêm Model `CodRemittanceItem` (Lưu lịch sử chi tiết đơn của phiếu)
```prisma
model CodRemittanceItem {
  id              String        @id @default(uuid()) @db.Uuid
  remittanceId    String        @map("remittance_id") @db.Uuid
  orderPaymentId  String        @map("order_payment_id") @db.Uuid
  amount          Decimal       @db.Decimal(12, 2) // Giá trị COD của đơn tại thời điểm lập phiếu
  createdAt       DateTime      @default(now()) @map("created_at") @db.Timestamptz

  remittance      CodRemittance @relation(fields: [remittanceId], references: [id], onDelete: Cascade)
  orderPayment    OrderPayment  @relation(fields: [orderPaymentId], references: [id], onDelete: Restrict)

  @@index([remittanceId], name: "idx_remit_items_remittance")
  @@index([orderPaymentId], name: "idx_remit_items_payment")
  @@map("cod_remittance_items")
}
```

### 2.4. Cập nhật Model `OrderPayment`
```prisma
model OrderPayment {
  // ... các trường hiện hữu ...
  actualCodCollected   Decimal?            @map("actual_cod_collected") @db.Decimal(12, 2)
  codCollectedAt       DateTime?           @map("cod_collected_at") @db.Timestamptz
  codCollectionNote    String?             @map("cod_collection_note") @db.Text
  remittanceId         String?             @map("remittance_id") @db.Uuid

  remittance           CodRemittance?      @relation(fields: [remittanceId], references: [id], onDelete: SetNull)
  remittanceItems      CodRemittanceItem[]

  @@index([codCollectionStatus, remittanceId], name: "idx_order_payments_cod_remittance")
}
```

### 2.5. Cập nhật Model `Staff` và `Facility`
- `Staff`:
  - `remittancesCreated CodRemittance[] @relation("ShipperRemittances")`
  - `remittancesConfirmed CodRemittance[] @relation("StaffConfirmedRemittances")`
- `Facility`:
  - `remittances CodRemittance[] @relation("FacilityRemittances")`

---

## 3. Thiết Kế Chi Tiết Phân Hệ A: Đối Soát COD (Làm Trước)

### 3.1. Danh Sách API (Prefix: `/api/v1/cod`)

| STT | Endpoint | Method | Vai trò (Role) | Chức năng chi tiết & Quy tắc bảo vệ |
| :--- | :--- | :---: | :--- | :--- |
| 1 | `/collect/:orderId` | `POST` | `SHIPPER` | Ghi nhận tiền thu hộ khi giao hàng. **Kiểm tra**: đơn thuộc route/delivery task của chính shipper đang gọi; đơn đã `DELIVERED`. Nếu `actualAmount != finalCodAmount` $\to$ bắt buộc có `note`. Đổi `codCollectionStatus = 'COLLECTED'`, lưu `actualCodCollected` và `codCollectedAt`. |
| 2 | `/my-balance` | `GET` | `SHIPPER` | Lấy số dư COD cá nhân: tổng tiền đang giữ trên tay (`COLLECTED` và `remittanceId == null`), danh sách đơn chi tiết, và tổng tiền đang trong các phiếu `PENDING` chờ duyệt. |
| 3 | `/remittances` | `POST` | `SHIPPER` | Tạo phiếu nộp tiền. **Không truyền `facilityId`**, server tự lấy từ `Staff.assignedFacilityId`. Body nhận `{ orderIds?: string[], note?: string }`. Kiểm tra `updateMany` chống nộp trùng. Tạo `CodRemittanceItem` cho từng đơn. Sinh mã `NT-YYYYMMDD-xxx` (Asia/Ho_Chi_Minh). |
| 4 | `/remittances` | `GET` | `STAFF`, `ADMIN` | Tra cứu danh sách phiếu nộp. **ABAC**: Staff chỉ xem phiếu thuộc bưu cục mình (`facilityId = staff.assignedFacilityId`); Admin xem toàn bộ mạng lưới. Phân trang và lọc theo ngày, trạng thái, shipper. |
| 5 | `/remittances/:id` | `GET` | `STAFF`, `ADMIN`, `SHIPPER` | Chi tiết phiếu nộp: thông tin shipper, bưu cục, người duyệt, danh sách đơn (kèm theo lịch sử từ `CodRemittanceItem`). Kiểm tra quyền truy cập. |
| 6 | `/remittances/:id/confirm` | `PATCH` | `STAFF`, `ADMIN` | Bưu cục nhận tiền. Nhập `actualAmount`, tính `difference = actualAmount - expectedAmount`. Nếu khác 0 $\to$ bắt buộc có `note`. Dùng `updateMany({ where: { id, status: PENDING } })` chống xử lý trùng. Đổi đơn sang `REMITTED`, sinh `PaymentTransaction` (Gateway: `CASH`, Status: `SUCCESS`). |
| 7 | `/remittances/:id/reject` | `PATCH` | `STAFF`, `ADMIN` | Bưu cục từ chối phiếu. Bắt buộc có `rejectReason`. Dùng `updateMany` chống xử lý trùng. Gỡ `remittanceId = null` khỏi các `OrderPayment` để đơn trở lại trạng thái `COLLECTED`, nhưng vẫn giữ lịch sử trong `CodRemittanceItem`. |
| 8 | `/report` | `GET` | `ADMIN` | Báo cáo công nợ toàn hệ thống: tiền đang giữ, tiền chờ duyệt, tiền đã nộp vào quỹ, chênh lệch; nhóm theo Shipper và Bưu cục. |

---

## 4. Thiết Kế Chi Tiết Phân Hệ B: Cổng Thanh Toán ZaloPay (Làm Sau)

### 4.1. Chuẩn Hóa Theo Tài Liệu Chính Thức Của ZaloPay
- **Tài liệu tham chiếu chính thức**:
  - [ZaloPay Developer Portal - Payment v2](https://docs.zalopay.vn/v2/general/overview.html)
  - [ZaloPay Refund API v2 Specification](https://docs.zalopay.vn/v2/refund/)
- **Chuẩn hóa chữ ký số**:
  - Tạo đơn: `app_id|app_trans_id|app_user|amount|app_time|embed_data|item` (Key 1).
  - Callback: verify `data` bằng Key 2 với `crypto.timingSafeEqual`.
  - Tra cứu: `app_id|app_trans_id|key1` (Key 1).
  - Hoàn tiền: `app_id|zp_trans_id|amount|description|timestamp` (Key 1) — **không có refund_fee_amount**.
- **Xác thực Callback**:
  - Bắt buộc kiểm tra `app_trans_id` tồn tại trong bảng `payment_transactions`.
  - Bắt buộc đối chiếu `Math.round(amount)` khớp tuyệt đối giữa ZaloPay và DB.
  - Idempotent: nếu đã `SUCCESS` thì trả ngay `{ return_code: 2, return_message: "duplicate callback, already processed" }`.
  - Ghi log toàn bộ payload callback nhận được kể cả khi sai MAC để kiểm toán.
- **Lưu ý kiểm thử API Hoàn tiền (POST /v2/refund)**:
  - Khi test gọi hoàn tiền thật trên môi trường ZaloPay Sandbox với mã App ID dùng chung `2554`, request bị ZaloPay Gateway chặn lại với mã lỗi `HTTP 403 Forbidden` (`Server: nginx - 403 Error Permission Denied`).
  - **Nguyên nhân CHƯA xác minh**: Có thể do phân quyền API của app demo sandbox dùng chung hoặc do chính sách IP Whitelist của ZaloPay. Cần tài khoản Sandbox Merchant riêng để kiểm chứng. Hệ thống đã xử lý chuyển `RefundTransaction` sang `FAILED` ngay lập tức khi gateway lỗi và trả mã lỗi `502 Bad Gateway`, không để kẹt trạng thái `PENDING`.
- **Đối chiếu tài liệu & kiểm thử `callback_url` trong `POST /v2/create` (App ID `2554`)**:
  - **Tính hợp lệ & cơ chế ghi đè theo tài liệu chính thức ZaloPay v2**: Theo [ZaloPay Order Create API](https://docs.zalopay.vn/docs/specs/order-create) và [ZaloPay Base Definition](https://docs.zalopay.vn/docs/developer-tools/knowledge-base/basic-definition), `callback_url` (`string`, tùy chọn) là tham số hợp lệ trong **Request Body** (`application/json` hoặc `application/x-www-form-urlencoded`) của `/v2/create`. Tài liệu nêu rõ: *"The callback_url can be dynamically passed for each order or configured as default on the Zalopay system"* — tức khi truyền `callback_url` theo từng đơn hàng sẽ dùng URL đó (ghi đè URL mặc định cấu hình trên Merchant Portal), còn khi bỏ trống mới fallback về URL mặc định trên portal.
  - **Thực tế kiểm thử với App Sandbox dùng chung `2554`**:
    - Tài liệu công khai của ZaloPay không ghi nhận hạn chế riêng cho `callback_url` của `app_id = 2554`, nhưng vì `2554` là app demo dùng chung nên dự án không có quyền truy cập Sandbox Merchant Portal (`https://sbmc.zalopay.vn/`) của app này để kiểm tra *Callback Log* hay cấu hình mặc định trên portal.
    - Trong lần test đơn `ORD-ZALO-TEST-001` (`261125_OTEST001_1943`), ngrok (`https://impotence-july-designing.ngrok-free.dev`) không nhận được callback nào và giao dịch được cập nhật nhờ `/v2/query`. Ngoài nguyên nhân phía code cũ (`zalopay.config.ts` cache `ZALOPAY_CALLBACK_URL` lúc import module, `createPaymentOrder` gửi `params` trên URL thay vì Request Body và chưa log payload), cần lưu ý: nếu sau khi restart server với `.env` mới và xác nhận log `/v2/create` đã gửi đúng `callback_url` HTTPS ngrok mà ngrok vẫn không nhận được callback, thì App `2554` dùng chung không đảm bảo gửi/ghi đè callback tới URL tùy chỉnh (hoặc yêu cầu cấu hình trực tiếp trên Merchant Portal của app riêng). Khi test thật cần kiểm tra ngrok inspector (`http://127.0.0.1:4040`), dùng tài khoản Sandbox Merchant riêng trên `sbmc.zalopay.vn`, và luôn duy trì cơ chế đồng bộ chủ động qua `/v2/query` làm fallback bắt buộc như khuyến nghị của ZaloPay.

---

## 5. Sơ Đồ Chuyển Trạng Thái

```mermaid
stateDiagram-v2
    [*] --> PENDING_COLLECTION: Tạo đơn có COD
    PENDING_COLLECTION --> COLLECTED: Giao thành công (DELIVERED) & Thu tiền
    note right of COLLECTED
      actualCodCollected được ghi nhận.
      remittanceId = null
    end note
    COLLECTED --> PENDING_REMITTANCE: Shipper lập phiếu nộp tiền (POST /remittances)
    note right of PENDING_REMITTANCE
      Đơn gán remittanceId.
      Tạo bản ghi CodRemittanceItem.
    end note
    PENDING_REMITTANCE --> REMITTED: Staff xác nhận đã nhận tiền (PATCH /confirm)
    note right of REMITTED
      Sinh PaymentTransaction CASH.
      Hoàn tất nghĩa vụ COD.
    end note
    PENDING_REMITTANCE --> COLLECTED: Staff từ chối (PATCH /reject)
    note right of COLLECTED
      remittanceId gỡ về null.
      Đơn có thể nộp lại vào phiếu mới.
    end note
    REMITTED --> [*]
```

---

## 6. Kế Hoạch Thực Hiện Theo Từng Phase

| Phase | Nhiệm vụ chính | Trạng thái |
| :--- | :--- | :---: |
| **Phase 1** | **Database Migration & Seeding**: Cập nhật `schema.prisma`, chạy `db push` & `generate`, viết script `seed_cod_test_data.ts` (`npm run db:seed-cod`). | **Đang tiến hành** |
| **Phase 2** | **Backend COD**: Viết DTOs, Service, Controller, Routes, Swagger docs, hook `DELIVERED`, kiểm thử bằng curl / Swagger. | Chờ Phase 1 |
| **Phase 3** | **Backend ZaloPay**: Chuẩn hóa service, viết DTOs, Controller, Routes, Webhook IPN, test qua ngrok sandbox. | Chờ Phase 2 |
| **Phase 4** | **Frontend Web**: Giao diện Staff duyệt nộp tiền, Admin báo cáo công nợ, Modal thanh toán ZaloPay. | Chờ Phase 3 |
| **Phase 5** | **Mobile App**: Ô nhập tiền thu tại màn POD, màn hình Ví COD và tạo phiếu nộp. | Chờ Phase 4 |

---

> 🛑 **ĐIỂM DỪNG BÁO CÁO**: Hết mỗi Phase, hệ thống sẽ dừng lại để báo cáo chi tiết các file đã sửa đổi và hướng dẫn kiểm thử trước khi tiếp tục.