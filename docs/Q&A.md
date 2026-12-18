# Q&A — Nghiệp Vụ & Thuật Toán Hệ Thống Smart Logistics

## Câu 1: Phân biệt Đơn Lấy hàng, Đơn Giao hàng, Đơn Trung chuyển và Đơn Hoàn hàng trong hệ thống

Trong hệ thống Smart Logistics, 4 loại đơn/luồng xử lý này được phân biệt dựa trên **kho gốc (`originFacilityId`)**, **kho đích (`destinationFacilityId`)**, **vị trí thực tế của kiện hàng (`package.currentFacilityId` & `package.currentZone`)** và **trạng thái đơn (`OrderStatus`)**:

| Tiêu chí | 1. Đơn Lấy hàng (`PICKUP`) | 2. Đơn Giao hàng (`DELIVERY`) | 3. Đơn Trung chuyển (`LINEHAUL`) | 4. Đơn Hoàn hàng (`RETURNING` / `RETURNED`) |
|---|---|---|---|---|
| **Kho xử lý** | Bưu cục gốc (`originFacilityId === facilityId`) | Bưu cục đích (`destinationFacilityId === facilityId`) | Giữa Bưu cục ↔ Kho Tổng Tỉnh (Cấp 2) ↔ Trung Tâm Phân Loại (Cấp 1) | Bưu cục đích / Trung chuyển → quay về Bưu cục gốc (`originFacilityId`) |
| **Hình thức / Điều kiện** | `pickupType === 'PICKUP'` (không tính đơn `DROP_OFF` tự mang ra kho) | `destinationFacilityId === facilityId` và kiện hàng **đã tới kho đích** (`package.currentFacilityId === facilityId`) | `destinationFacilityId !== facilityId` (đích ở bưu cục/tỉnh khác) hoặc đang nằm ở kho trung gian cấp 1 / cấp 2 | Đơn giao thất bại quá số lần quy định (mặc định ≥ 3 lần) hoặc khách/nhân viên kích hoạt hoàn về người gửi |
| **Trạng thái (`OrderStatus`)** | `CREATED`, `READY_FOR_PICKUP` (khi chưa phân công) → `PICKUP_ASSIGNED` → `PICKING` → `PICKED_UP` | `AT_HUB` (chờ chia tuyến) → `READY_FOR_DISPATCH` → `OUT_FOR_DELIVERY` → `DELIVERED` / `COMPLETED` | `ARRIVED_ORIGIN_FACILITY` / `AT_HUB` tại kho gửi hoặc kho trung gian ↔ `IN_TRANSIT` trên xe tải | `RETURNING` (đang quay về kho gốc) → `RETURNED` (đã trả lại người gửi) |
| **Phân khu (`FacilityZone`) liên quan** | Sau khi shipper lấy về và quét nhập kho: vào `ZONE-W-LOCAL` (nếu cùng phường) hoặc `ZONE-W-PROVINCE-DISPATCH` (nếu đi kho khác) | Phải được quét chia từ `ZONE-W-REC` (*Khu Tiếp Nhận & Hạ Tải*, `zoneType: 'RECEIVING'`) sang **`ZONE-W-LOCAL`** (*Khu Chia Tuyến Giao Nội Vùng*, `zoneType: 'SHIPPING'`) trước khi AI gom giao | Xuất đi qua `ZONE-W-PROVINCE-DISPATCH` / `ZONE-P-INTRA-PROVINCE` / `ZONE-P-INTER-HUB` / `ZONE-S-*`; nhập bãi qua `RECEIVING` (`ZONE-P-INBOUND`, `ZONE-S-UNLOADING`...) | Khi về tới bưu cục gốc (`originFacilityId`): quét vào khu hoàn **`ZONE-*-RETURN`** (`zoneType: 'RETURN'`) |
| **Cách AI Gom Cụm (`optimizeRoutesForFacility`) xử lý** | Gom ở chế độ **`PICKUP`** / **`ALL`** (loại trừ `EXPRESS`), lọc theo ca lấy hàng (`pickupShift`) trong ngày | Gom ở chế độ **`DELIVERY`** / **`ALL`**: chỉ lấy đơn `AT_HUB` có `destinationFacilityId === facilityId`, `package.currentFacilityId === facilityId` và **không còn nằm ở bãi hạ `zoneType === 'RECEIVING'`** | **Không bao giờ** bị AI gom cụm bưu cục lấy nhầm, vì `destinationFacilityId !== facilityId` hoặc `package.currentFacilityId !== destinationFacilityId` | Nhánh riêng trong chế độ **`DELIVERY`**: chỉ gom trả người gửi khi `status === 'RETURNING'`, `originFacilityId === facilityId`, kiện đã nằm tại `ZONE-*-RETURN` và chưa có stop giao đang mở |

### Tóm tắt nhanh các chốt chặn an toàn
1. **Đơn Lấy hàng vs Giao hàng:** Dựa vào `originFacilityId` + `CREATED`/`READY_FOR_PICKUP` (Lấy) so với `destinationFacilityId` + `AT_HUB` + `package.currentFacilityId` (Giao).
2. **Đơn Giao hàng vs Trung chuyển:** Dù đều mang trạng thái `AT_HUB` khi nằm kho, đơn đang ở kho trung gian cấp 1 / cấp 2 có `package.currentFacilityId !== destinationFacilityId` nên **không bị bưu cục đích gom nhầm**.
3. **Bãi hạ (`ZONE-W-REC`) vs Khu chia tuyến (`ZONE-W-LOCAL`):** Hàng xe tải mới hạ xuống `ZONE-W-REC` (`zoneType: 'RECEIVING'`) sẽ bị giữ lại, chỉ khi nhân viên quét phân loại sang `ZONE-W-LOCAL` thì AI Gom Giao Hàng mới gom đi giao.

---

## Phần 2: Bộ Câu Hỏi Ôn Tập Phản Biện (Giải thích dễ hiểu cho người mới / Non-tech)

> **Phạm vi dự án:** Đã **loại bỏ** các chủ đề không có trong đồ án (Đặt lịch trùng giờ, Ví nạp-rút tiền, Đánh giá sao/Tranh chấp, Gợi ý mua sắm) và viết lại toàn bộ câu hỏi + câu trả lời theo ngôn ngữ **đời thường, dễ hiểu**, bám sát đúng hệ thống **Smart Logistics** thực tế.

---

### Nhóm 1. Kiến trúc hệ thống & Cách các phần nói chuyện với nhau

1. **Dự án của bạn xây dựng theo kiến trúc nào? Có phải MVC không?**
   - **Trả lời dễ hiểu:**
     - **Tổng thể hệ thống:** Xây dựng theo mô hình **Client–Server đa nền tảng** (tách riêng phần giao diện Web React & App Mobile Flutter khỏi phần xử lý Backend qua REST API và WebSocket).
     - **Bên trong Backend:** Tổ chức theo **Kiến trúc phân lớp (Layered Architecture)** gồm 4 lớp rõ ràng: **Routes** (tiếp nhận đường dẫn) → **Middlewares** (kiểm tra đăng nhập, phân quyền, kiểm tra dữ liệu đầu vào) → **Controllers** (nhận/trả yêu cầu) → **Services** (xử lý nghiệp vụ & gọi PostgreSQL qua Prisma / Redis).
     - **So với MVC truyền thống:** Hệ thống **không dùng MVC thuần** (nơi máy chủ tự vẽ ra trang HTML View), mà tách hẳn phần giao diện (View) sang **React (Web)** và **Flutter (Mobile)** — mô hình này gọi là **RESTful Client–Server kết hợp Layered Backend** (và **Feature-based** bên Frontend, chia thư mục theo từng tính năng).

2. **Hệ thống của bạn gồm những phần nào? Hoạt động với nhau ra sao?**
   - **Trả lời dễ hiểu:** Hãy tưởng tượng giống một nhà hàng:
     - **Khách hàng & Nhân viên** dùng **Trang Web** (React) và **Tài xế** dùng **App Điện thoại** (Flutter) — đây là *phần mặt tiền* để bấm nút, quét mã QR, xem bản đồ.
     - **Máy chủ xử lý ở giữa (Backend - Node.js/Express)** — giống như *bộ phận điều phối / nhà bếp*, nhận yêu cầu từ Web/App, kiểm tra quy tắc đúng sai rồi mới ghi sổ.
     - **Kho lưu trữ dữ liệu (PostgreSQL)** — giống *cuốn sổ cái* lưu vĩnh viễn mọi đơn hàng, sọt hàng, tiền COD.
     - **Bộ nhớ tạm siêu nhanh (Redis)** — giống *bảng thông báo điện tử*, chỉ lưu vị trí GPS xe chạy liên tục từng giây cho nhẹ, không làm nặng sổ cái.

3. **REST API là gì? Tại sao lại chia `GET`, `POST`, `PUT/PATCH`, `DELETE`?**
   - **Trả lời dễ hiểu:** REST API là "quy ước đặt món" giữa Web/App và Máy chủ qua mạng:
     - `GET`: **Xem / Lấy thông tin** (ví dụ: xem danh sách đơn hàng, tra cứu vận đơn).
     - `POST`: **Tạo mới hoặc thực hiện hành động** (ví dụ: tạo đơn hàng mới, quét mã đóng sọt, bấm thanh toán).
     - `PUT` / `PATCH`: **Cập nhật thông tin** (ví dụ: sửa địa chỉ đơn, cập nhật trạng thái đang giao → đã giao).
     - `DELETE`: **Xóa** (ví dụ: xóa dòng đơn nháp khi tạo hàng loạt).
   - **→ Áp dụng trong code dự án:** **Có**, toàn bộ 19 nhóm API trong `backend/src/routes/` (`/auth`, `/orders`, `/routes`, `/shipments`, `/payments`, `/cod`, `/analytics`...) đều chuẩn REST API với tiền tố `/api/v1`.

4. **Khi người dùng bấm nút trên Web/App, máy chủ xử lý qua những bước nào?**
   - **Trả lời dễ hiểu:** Đi qua 4 trạm kiểm soát tuần tự:
     1. **Cổng bảo vệ (Middleware):** Kiểm tra xem bạn đã đăng nhập chưa, có đúng quyền không (ví dụ tài xế không được mở màn hình của nhân viên kho).
     2. **Kiểm tra dữ liệu (Validation):** Xem bạn nhập đủ thông tin chưa (SĐT, cân nặng, địa chỉ...).
     3. **Tiếp nhận (Controller):** Nhận yêu cầu rồi chuyển cho bộ phận chuyên môn.
     4. **Xử lý nghiệp vụ (Service) & Lưu sổ (Database):** Tính cước, kiểm tra hàng có ở đúng kho không, lưu vào PostgreSQL rồi báo kết quả về màn hình.
   - **→ Áp dụng trong code dự án:** **Có**, ví dụ khi bấm quét phân loại đơn hàng: `order.routes.ts` → `authMiddleware` & `requireRoles` → `order.controller.ts` → `order.service.ts` + `crate-packing.service.ts` → `prisma.$transaction`.

---

### Nhóm 2. Phân tích & Thiết kế hệ thống

1. **Hệ thống có những nhóm người dùng (Actor) nào?**
   - **Trả lời dễ hiểu:** Có 5 vai trò chính:
     1. **Khách hàng:** Tạo đơn lẻ/hàng loạt, thanh toán cước, tra cứu hành trình, chat với trợ lý AI.
     2. **Nhân viên kho/bưu cục:** Quét nhập/xuất kho, chia hàng vào sọt theo phân khu, bấm AI gom cụm chia tuyến, duyệt tiền COD tài xế nộp.
     3. **Tài xế nội vùng (Xe máy):** Đi lấy hàng từ khách về kho và giao hàng từ kho tới người nhận, thu tiền COD/cước.
     4. **Tài xế trung chuyển (Xe tải):** Chở các sọt hàng đã niêm phong giữa Bưu cục Phường ↔ Kho Tổng Tỉnh ↔ Trung Tâm Phân Loại Miền.
     5. **Quản trị viên (Admin):** Xem tổng quan toàn mạng lưới, quản lý kho bãi, nhân sự, phương tiện.

2. **Trong sơ đồ thiết kế (Use Case), `Include` và `Extend` khác nhau thế nào?**
   - **Trả lời dễ hiểu:**
     - **`Include` (Bắt buộc đi kèm):** Làm việc A thì *chắc chắn phải làm* bước B. Ví dụ: Muốn *"Quét phân loại kiện vào sọt"* thì bắt buộc phải *"Kiểm tra đăng nhập & xác định đúng kho"*.
     - **`Extend` (Tùy chọn mở rộng thêm):** Làm việc A bình thường, *chỉ khi có tình huống đặc biệt* mới bật thêm B. Ví dụ: *"Giao hàng cho khách"* bình thường là giao xong, nhưng nếu khách không nghe máy thì mở rộng thêm bước *"Báo giao thất bại / hẹn giao lại"*.

3. **Cơ sở dữ liệu (ERD) lưu những thông tin chính nào?**
   - **Trả lời dễ hiểu:** Chia thành 4 nhóm bảng chính:
     - **Con người & Kho bãi:** Tài khoản, Khách hàng, Nhân viên, Tài xế, Xe, Kho/Bưu cục (3 cấp) và các Phân khu trong kho.
     - **Đơn hàng & Thanh toán:** Đơn hàng, Kiện hàng (kích thước, cân nặng, dễ vỡ/đông lạnh), Thông tin cước & tiền thu hộ COD.
     - **Đóng sọt & Quét kho:** Sọt hàng (Tote), Lịch sử quét mã vạch nhập/xuất/phân khu.
     - **Vận chuyển & Tài chính:** Chuyến xe nội vùng (`Route`), Chuyến xe tải liên tỉnh (`Shipment`), Phiếu nộp tiền COD, Phiếu trả tiền cho Shop.

---

### Nhóm 3. Cơ sở dữ liệu & Xử lý khi nhiều người thao tác cùng lúc

1. **Transaction (Giao dịch) là gì? Tại sao rất quan trọng trong giao nhận & tiền bạc?**
   - **Trả lời dễ hiểu:** Transaction giống quy tắc **"Được ăn cả, ngã về không"**. Ví dụ khi tài xế nộp tiền COD về kho, hệ thống phải làm 2 việc cùng lúc: *(1) Đánh dấu đơn hàng đã nộp tiền* và *(2) Ghi nhận phiếu thu tiền của bưu cục*. Nếu đang làm bước (1) thì mất điện/lỗi mạng, Transaction sẽ **hủy sạch bước (1) quay lại như cũ**, tuyệt đối không để chuyện đơn đã báo thu tiền mà sổ quỹ lại không có tiền.

2. **Nếu 2 nhân viên kho cùng quét 2 kiện hàng vào chung 1 cái sọt cùng một tích tắc thì sao?**
   - **Trả lời dễ hiểu:** Nếu không khóa lại, cả 2 máy có thể tưởng cái sọt đang trống và nhét quá tải trọng cho phép (hoặc đẻ ra 2 cái sọt giống nhau). Hệ thống dùng **Khóa hàng chờ (Lock)** — ai bấm trước thì máy chủ khóa cái sọt đó lại trong vài mili-giây để cộng cân nặng & thể tích xong xuôi rồi mới mở khóa cho người thứ hai kiểm tra tiếp. Nhờ vậy sọt **không bao giờ bị quá tải hoặc trùng mã**.
   - **→ Áp dụng trong code dự án:** **Có**, triển khai bằng **Pessimistic Lock** (`SELECT ... FOR UPDATE` + PostgreSQL Advisory Lock) bên trong `prisma.$transaction` ở `backend/src/services/warehouse/crate-packing.service.ts` (`packSinglePackageInTx`).

3. **Tại sao lưu lịch sử đơn hàng vào PostgreSQL nhưng vị trí GPS xe chạy lại lưu vào Redis?**
   - **Trả lời dễ hiểu:** Tài xế chạy ngoài đường gửi vị trí GPS mỗi vài giây một lần — lượng dữ liệu rất nhiều nhưng chỉ có giá trị tức thời (*"hiện tại xe đang ở đâu"*). Lưu vào **Redis** (bộ nhớ RAM siêu nhanh, tự xóa dữ liệu cũ) giúp bản đồ chạy mượt mà không làm nghẽn kho dữ liệu chính **PostgreSQL**.
   - **→ Áp dụng trong code dự án:** **Có**, `routing.service.ts` (`readRouteLiveGps`) đọc tọa độ theo key `driver:location:<routeId>` từ Redis; còn toàn bộ đơn hàng, sọt, thanh toán lưu trong PostgreSQL qua `backend/prisma/schema.prisma`.

---

### Nhóm 4. Đăng nhập & Phân quyền bảo mật

1. **Authentication và Authorization khác nhau thế nào?**
   - **Trả lời dễ hiểu:**
     - **Authentication (Xác thực):** Trả lời câu hỏi *"Bạn là ai?"* — giống việc bảo vệ kiểm tra thẻ nhân viên khi bạn đăng nhập (username/mật khẩu → cấp thẻ thông hành **JWT**).
     - **Authorization (Phân quyền):** Trả lời câu hỏi *"Bạn được phép vào phòng nào?"* — ví dụ nhân viên **Bưu cục Thủ Đức** chỉ được xem đơn và mở sọt của **Bưu cục Thủ Đức**, không thể xem đơn của **Bưu cục Hà Đông**; tài xế 1 không được quét nhận chuyến xe của tài xế 2.
   - **→ Áp dụng trong code dự án:** **Có**, `auth.routes.ts` cấp Access Token + Refresh Token (JWT); `authMiddleware` xác thực token, còn `requireRoles(...)` + `resolveScopedFacilityId` / `assignedFacilityId` phân quyền theo vai trò và khóa chặt theo từng kho.

2. **Tại sao không chỉ ẩn nút trên Web/App mà phải kiểm tra quyền ở Máy chủ (Backend)?**
   - **Trả lời dễ hiểu:** Giao diện Web/App nằm trên máy của người dùng nên người rành kỹ thuật có thể tự sửa giao diện hoặc dùng phần mềm khác gọi thẳng vào máy chủ. Vì vậy **mọi cửa kiểm tra quyền đều phải đặt ở Máy chủ (Backend)** — ví dụ nếu tài xế 1 cố tình gọi API để nhận chuyến của tài xế 2, máy chủ vẫn chặn thẳng và báo lỗi `403`.
   - **→ Áp dụng trong code dự án:** **Có**, ví dụ `POST /routes/:id/start` (`confirmRouteStart` ở `routing.service.ts`) kiểm tra đúng `assignedDriverUserId === userId` (chặn `403` nếu sai tài xế), `GET /routes` tự lọc theo `staff.assignedFacilityId`.

---

### Nhóm 5. Tìm kiếm, Lọc & Phân trang

1. **Tìm kiếm (Search) và Lọc (Filter) khác nhau thế nào trên màn hình Quản lý đơn hàng?**
   - **Trả lời dễ hiểu:**
     - **Tìm kiếm:** Gõ từ khóa tự do (như mã đơn `ORD-...`, địa chỉ, tên người nhận) để tìm đúng đơn cần xem.
     - **Lọc:** Chọn theo nhóm có sẵn, ví dụ lọc *"Hàng đang ở trong kho"* (hệ thống kiểm tra chính xác kiện hàng đang nằm vật lý tại kho đó, tránh hiện nhầm đơn đang kẹt ở kho trung chuyển tỉnh), lọc theo *"Trạng thái"*, hoặc lọc theo *"Tài xế phụ trách"*.
   - **→ Áp dụng trong code dự án:** **Có**, triển khai ở `OrderTab.tsx` (giao diện) và `order.service.ts` (`filterScope = 'CURRENT' | 'ALL'`, lọc `status`, `driverId`, `search`).

2. **Tại sao phải Phân trang (Pagination)?**
   - **Trả lời dễ hiểu:** Nếu kho có 50.000 đơn hàng mà mở trang web lên tải một lúc cả 50.000 dòng thì trình duyệt sẽ bị đơ và mạng rất chậm. Phân trang chia thành từng trang nhỏ (ví dụ mỗi trang 10–20 đơn) để mở trang nhanh tức thì.
   - **→ Áp dụng trong code dự án:** **Có**, dùng **Offset Pagination** (`page`, `limit` → `skip`/`take` trong Prisma) ở danh sách đơn hàng `order.service.ts`.

---

### Nhóm 6. Thanh toán ZaloPay, Chống thanh toán trùng & Hoàn tiền

1. **Tại sao khi thanh toán ZaloPay, số tiền phải do Máy chủ tự tính thay vì lấy từ Web/App gửi lên?**
   - **Trả lời dễ hiểu:** Để chống gian lận. Nếu tin số tiền từ trình duyệt gửi lên, người xấu có thể sửa thành `1.000đ` cho đơn `500.000đ`. Máy chủ luôn tự tra cứu lại giá cước/COD gốc trong database rồi mới gửi sang ZaloPay.
   - **→ Áp dụng trong code dự án:** **Có**, `POST /payments/zalopay/create` (`payment.routes.ts`) tự đọc số tiền cước/COD từ `Order` / `OrderPayment` trong database.

2. **Webhook (Callback) từ ZaloPay là gì? Nếu khách vừa trả tiền xong thì tắt trình duyệt thì sao?**
   - **Trả lời dễ hiểu:** Webhook là việc **ZaloPay tự động gọi điện báo trực tiếp cho Máy chủ của mình** ngay khi khách chuyển tiền thành công — hoàn toàn độc lập với trình duyệt của khách. Nhờ vậy, kể cả khách vừa quét QR trả tiền xong thì cúp điện/tắt app, hệ thống vẫn nhận được báo cáo từ ZaloPay để chuyển đơn sang trạng thái *Đã thanh toán*.
   - Nếu chẳng may mạng chập chờn làm tin báo từ ZaloPay chưa tới kịp, hệ thống có nút/API **chủ động hỏi lại ZaloPay** để đối chiếu và cập nhật đúng trạng thái.
   - **→ Áp dụng trong code dự án:** **Có**, `payment.routes.ts` có endpoint nhận Callback từ ZaloPay và endpoint truy vấn trạng thái giao dịch ZaloPay; toàn bộ route thanh toán gắn `Cache-Control: no-store`.

3. **Làm thế nào để tránh khách bị ghi nhận/thanh toán 2 lần cho cùng một đơn hàng?**
   - **Trả lời dễ hiểu:** Hệ thống chặn ở 3 lớp:
     1. Nếu tạo giao dịch ZaloPay mới cho đơn hàng, hệ thống **tự động hủy các giao dịch đang chờ cũ** để không bị mở nhiều mã QR cùng lúc.
     2. Nếu ZaloPay gửi tin báo thành công lặp lại 2–3 lần (do mạng), máy chủ kiểm tra thấy giao dịch đã `PAID` rồi thì **bỏ qua các lần sau**, chỉ cộng tiền đúng 1 lần.
     3. Nếu đơn đã thanh toán xong cước/COD rồi thì chặn không cho tạo giao dịch thu tiền lại nữa.
   - **→ Áp dụng trong code dự án:** **Có**, xử lý trong `payment.routes.ts` / `payment.service.ts` (hủy giao dịch `PENDING` cũ khi tạo mới, kiểm tra trạng thái đã thanh toán khi callback, và dùng `reqId` idempotency cho thao tác tài xế xác nhận lấy/giao hàng).

---

### Nhóm 7. Dòng tiền COD, Cước thu hộ & Doanh thu từng kho

1. **Hệ thống quản lý tiền mặt tài xế thu hộ như thế nào để không thất thoát?**
   - **Trả lời dễ hiểu:** Tiền mặt đi theo vòng đời 3 bước rõ ràng:
     1. **Chưa thu (`PENDING`):** Đơn đang đi giao, chưa thu tiền.
     2. **Tài xế đang giữ (`COLLECTED`):** Tài xế giao xong, bấm thu tiền → tiền nhảy vào *"Ví tiền mặt đang giữ"* trên app của tài xế.
     3. **Đã nộp về bưu cục (`REMITTED`):** Tài xế mang tiền mặt về bưu cục, tạo phiếu nộp → nhân viên kho kiểm đếm tiền mặt thực tế và bấm xác nhận duyệt phiếu (`CodRemittance`), lúc này tiền mới chính thức vào quỹ bưu cục.
   - **→ Áp dụng trong code dự án:** **Có** (thay cho ví nạp/rút điện tử), dùng `OrderPayment`, `CodRemittance`, `ShopSettlement` qua `/cod` (`cod.routes.ts`) và màn hình **Nộp tiền COD** của nhân viên.

2. **Doanh thu của từng kho trên Dashboard được tính thế nào?**
   - **Trả lời dễ hiểu:** **"Kho nào thu tiền thì tính vào kho đó"** và **"Chỉ tính tiền đã thực thu / đơn đã giao thành công"**:
     - Đơn đi từ Kho A → Kho B: Nếu **người gửi trả cước**, tiền cước tính cho **Kho A**; nếu **người nhận trả cước + tiền COD**, tính cho **Kho B**.
     - Các đơn mới tạo hoặc đang nằm trên xe trung chuyển mà chưa thu tiền/chưa giao xong thì **chưa cộng** vào doanh thu thực tế để tránh báo cáo ảo.
   - **→ Áp dụng trong code dự án:** **Có**, tính trong `backend/src/services/analytics/dashboard.service.ts` (`scopedFeeParts`, `revenueOf`, và phần COD theo `destinationFacilityId`).

---

### Nhóm 8. Thông báo Thời gian thực (Socket.IO) & Trợ lý AI

1. **WebSocket (Socket.IO) khác gì cách tải web bình thường? Dùng để làm gì trong dự án?**
   - **Trả lời dễ hiểu:** Cách tải web bình thường giống việc bạn phải *tự bấm nút F5 (Làm mới)* mới thấy thông tin mới. Còn **WebSocket** giống như *một đường dây điện thoại mở sẵn 2 chiều*: khi có sự kiện mới, máy chủ tự đẩy thẳng lên màn hình ngay lập tức mà không cần tải lại trang.
   - Dự án dùng WebSocket cho:
     - Chấm xe tài xế **di chuyển trực tiếp trên bản đồ** của nhân viên và khách hàng.
     - Tự động cập nhật danh sách chuyến khi tài xế nhận/hoàn thành chuyến.
     - Bật **cảnh báo đỏ ngay lập tức** trên màn hình kho nếu có sọt hàng **Đông lạnh (DL)** mở quá thời gian quy định mà chưa đóng niêm phong.
   - **→ Áp dụng trong code dự án:** **Có**, triển khai qua Socket.IO ở `backend/src/gateways/tracking.gateway.ts`, `ZoneSortingTab.tsx` (`warehouse:frozen_crate_alert`), `PickupHandoverPanel.tsx` (`routes_updated`), và `LiveTrackingTab.tsx` (GPS tài xế). (Lưu ý: hệ thống không làm chat P2P giữa 2 người dùng, mà làm **Trợ lý AI Chatbot** qua `/chat`).

---

### Nhóm 9. Thuật toán AI Gom cụm & Tối ưu lộ trình

1. **AI Gom Cụm (K-Means + VRP) giúp ích gì cho bưu cục thay vì chia tay?**
   - **Trả lời dễ hiểu:** Nếu chia tay 50 đơn cho 2–3 tài xế rất dễ bị tình trạng 2 người chạy đan chéo đường nhau. AI làm tự động 3 bước:
     1. **Lọc đúng hàng sẵn sàng:** Chỉ lấy đơn thực sự đang nằm tại kho đó (không lấy nhầm đơn còn kẹt ở kho trung chuyển tỉnh, không lấy đơn mới hạ bãi chưa phân khu).
     2. **Gom cụm theo địa lý (K-Means):** Gom các đơn gần nhau thành từng khu vực gọn gàng, đảm bảo vừa tải trọng xe và thời gian ca.
     3. **Chọn tài xế & Sắp xếp thứ tự đường đi (VRP):** Chọn tài xế đứng gần cụm nhất (theo GPS) hoặc chia đều cho tài xế ít chuyến hơn trong ngày, rồi sắp xếp thứ tự giao `#1 → #2 → #3...` theo đường đi thực tế ngắn nhất.
   - **→ Áp dụng trong code dự án:** **Có** (thay cho Scoring/Recommendation), triển khai trong `backend/src/services/routing/` (`kmeans.service.ts`, `assignment.service.ts`, `vrp.service.ts`, `routing.service.ts`).

2. **Nếu dịch vụ bản đồ (Goong Maps) bị lỗi hoặc hết lượt gọi miễn phí thì hệ thống có bị đứng không?**
   - **Trả lời dễ hiểu:** Không. Hệ thống có **3 tầng dự phòng tự động**: ưu tiên dùng **Goong Maps** (có nhiều key tự xoay vòng) → nếu Goong lỗi thì tự chuyển sang **OSRM (OpenStreetMap)** → nếu mất mạng hoàn toàn thì tự tính khoảng cách đường chim bay (**Haversine**) để bưu cục vẫn chia tuyến giao hàng bình thường, không bao giờ bị tê liệt.
   - **→ Áp dụng trong code dự án:** **Có**, trong `vrp.service.ts` (tự động xoay key Goong khi gặp HTTP 429 và fallback sang OSRM / Haversine).

---

### Nhóm 10. Bảo mật & Đóng gói triển khai (Docker)

1. **Hệ thống bảo vệ dữ liệu khỏi các tấn công phổ biến thế nào?**
   - **Trả lời dễ hiểu:**
     - **Chống chèn mã độc vào database (SQL Injection):** Dùng công cụ Prisma tự động tách biệt câu lệnh và dữ liệu người dùng nhập, nên không thể gõ ký tự lạ để phá database.
     - **Bảo vệ thông tin nhạy cảm (`.env`):** Mật khẩu database, khóa bảo mật JWT, khóa thanh toán ZaloPay, khóa bản đồ đều cất riêng trong file cấu hình môi trường (`.env`), không viết cứng vào code.
     - **Giới hạn tần suất (Rate Limit) & Chống lưu cache trang tài chính:** Chặn spam đăng nhập liên tục và không cho trình duyệt lưu lại dữ liệu thanh toán cũ.
   - **→ Áp dụng trong code dự án:** **Có**, Prisma ORM chống SQLi mặc định, `env.ts` đọc từ `.env`, `rateLimiter.middleware.ts` gắn ở `auth.routes.ts`, và `Cache-Control: no-store` gắn ở `payment.routes.ts`.

2. **Docker dùng để làm gì trong dự án này?**
   - **Trả lời dễ hiểu:** Docker giống như đóng gói cả hệ thống (Database PostgreSQL, Redis, Backend, Frontend) vào các *"thùng container chuẩn"*. Nhờ đó khi chuyển từ máy cá nhân lên máy chủ thật (Production) hoặc sang máy thành viên khác trong nhóm, chỉ cần một lệnh khởi động là chạy giống hệt nhau, không bị lỗi *"máy em chạy được mà máy thầy/bạn lỗi"*.
   - **→ Áp dụng trong code dự án:** **Có**, dùng Docker chạy PostgreSQL & Redis local (`docker-compose`) để dev/test giống môi trường thật.

---

### Nhóm 11. 8 Câu Hỏi Tình Huống Phản Biện Thường Gặp (Trả lời nhanh & trúng trọng tâm)

1. **Nếu 2 nhân viên cùng quét hàng vào 1 cái sọt cùng lúc thì có bị quá tải hoặc lỗi không?**
   → **Không**, vì máy chủ khóa tạm cái sọt đó trong giao dịch (`FOR UPDATE`), xử lý xong từng người một rồi mới cộng tiếp; nếu vượt tải trọng/thể tích thì tự động mở sọt mới (`002`, `003`...).
2. **Nếu khách thanh toán ZaloPay xong rồi tắt ngang trình duyệt, đơn có bị treo "Chưa thanh toán" không?**
   → **Không**, vì ZaloPay gửi kết quả trực tiếp về máy chủ qua **Webhook** độc lập với trình duyệt; ngoài ra còn có API đối chiếu lại trực tiếp với ZaloPay nếu webhook bị trễ.
3. **Nếu ZaloPay gửi thông báo thành công 2 lần hoặc khách bấm trả tiền 2 lần thì sao?**
   → Hệ thống kiểm tra trạng thái đơn đã `PAID` thì **bỏ qua**, đồng thời hủy các giao dịch chờ cũ khi tạo mã mới nên không bao giờ ghi nhận trùng tiền.
4. **Nếu máy chủ bị lỗi/sập giữa chừng lúc tài xế nộp tiền COD hoặc quét xuất kho thì dữ liệu có bị cập nhật nửa vời không?**
   → **Không**, vì toàn bộ các bước quan trọng đều bọc trong **Transaction** — lỗi ở bước cuối thì toàn bộ các bước trước tự động quay lui như chưa từng xảy ra.
5. **Làm sao đảm bảo tài xế 1 không thể quét nhầm sọt/chuyến của tài xế 2 khi 2 sọt để cạnh nhau ở bưu cục?**
   → Chặn ở cả **2 lớp**: App điện thoại kiểm tra mã QR chuyến (`RT-...`) và mã đơn (`ORD-...`) phải thuộc đúng chuyến được phân công cho tài xế đó; đồng thời Backend cũng kiểm tra chủ sở hữu chuyến trước khi cho phép bắt đầu chuyến.
6. **Vì sao đơn mới chở từ kho tổng tỉnh về bãi hạ của bưu cục phường nhưng AI chưa chịu gom đi giao?**
   → Để tránh shipper đi giao khi hàng chưa được kiểm đếm phân loại. Hàng nằm ở bãi hạ (`ZONE-W-REC`) bắt buộc phải được nhân viên quét chia sang khu giao nội vùng (`ZONE-W-LOCAL`) thì AI mới đưa vào lộ trình giao.
7. **Làm sao đảm bảo đơn ở kho cấp 2 (trạng thái đang ở kho `AT_HUB`) không bị bưu cục cấp 3 gom giao sớm?**
   → Vì khi AI gom giao ở bưu cục cấp 3, hệ thống kiểm tra **vị trí thực tế của kiện hàng (`currentFacilityId`)** phải đang nằm đúng ở bưu cục cấp 3 đó chứ không chỉ nhìn vào đích đến trên phiếu gửi.
8. **Nếu dịch vụ bản đồ Goong Maps bị hết lượt gọi hoặc chậm thì hệ thống có chết không?**
   → **Không**, hệ thống tự động chuyển sang OSRM (OpenStreetMap) và cuối cùng là công thức Haversine để luôn trả về lộ trình cho tài xế.

