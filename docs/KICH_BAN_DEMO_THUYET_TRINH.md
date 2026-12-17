# KỊCH BẢN THUYẾT TRÌNH & DEMO HỆ THỐNG SMART LOGISTICS PLATFORM

> **Mật khẩu dùng chung cho tất cả tài khoản test:** `SlpTest@2026`  
> **Bộ file Excel test gom cụm & đa địa chỉ:** `E:\CASE-SLP\` (`Case1-CungPhuong.xlsx` → `Case5-TongHop.xlsx`, mỗi file **200 đơn**)  
> **Chuẩn bị trước khi demo:** Mở sẵn 2 tab trình duyệt (1 tab **Khách hàng `cust_thuduc_1`**, 1 tab **Staff/Admin**) và 2 app/giả lập Mobile (**Khách hàng**, **Tài xế Shipper**).

---

## 1. BẢNG TRA CỨU NHANH TÀI KHOẢN DEMO (Theo `TAI_KHOAN_TEST_THEO_CASE_V2.docx`)

| Kịch bản / Vai trò | Kho / Đơn vị | Mã Kho | Username | Ghi chú |
| :--- | :--- | :--- | :--- | :--- |
| **Khách hàng (Gửi đơn)** | Bách Hóa Xanh Linh Trung | - | `cust_thuduc_1` | Dùng upload Excel `E:\CASE-SLP` & tạo đơn lẻ |
| **Kho 3 Gửi (Case 1,2,3,4,5)** | Bưu cục P. Tăng Nhơn Phú (TP.HCM) | `FAC-W-26842` | Staff: `stf_w_26842`<br>Shipper thường: `shp_w_26842_1`, `shp_w_26842_2`<br>Shipper Hỏa tốc: `exp_w_26842_1` | Kho đầu nguồn tại 97 Man Thiện |
| **Kho 2 TP.HCM (Case 2,3,4)** | Kho Tổng TP.HCM (Provincial Hub) | `FAC-HUB-PROV-79` | Staff: `stf_hub_hcm_1`<br>Tài xế xe tải: `TQUY`, `drv_linehaul_hcm`, `drv_linehaul_hcm_2` | Hub tỉnh TP.HCM |
| **Kho 3 Nhận (Case 2)** | Các Bưu cục TP.HCM trong `Case2` | VD:<br>- P. Thủ Đức: `FAC-W-26824`<br>- P. Linh Xuân: `FAC-W-26800`<br>- P. An Khánh: `FAC-W-27094` | Staff / Shipper:<br>- `stf_w_26824` / `shp_w_26824_1`<br>- `stf_w_26800` / `shp_w_26800_1`<br>- `stf_w_27094` / `shp_w_27094_1` | Nhận sọt tách riêng từng phường từ Kho 2 |
| **Kho 1 Miền Nam (Case 3,4)** | Tổng Kho Miền 5 (Q.12, TP.HCM) | `FAC-SC-REGION5` | Staff: `stf_sorter_south_1`<br>Container: `drv_linehaul_south_1`, `drv_linehaul_south_2` | Trung chuyển liên tỉnh / liên miền |
| **Kho 2 Tây Ninh (Case 3)** | Kho Tổng Tỉnh Tây Ninh | `FAC-HUB-PROV-80` | Staff: `stf_hub_tayninh_1`<br>Tài xế: `drv_lh_prov_80` | Hub tỉnh Tây Ninh |
| **Kho 3 Nhận (Case 3)** | Bưu cục Xã Dương Minh Châu (Tây Ninh) | `FAC-W-25552` | Staff: `stf_w_25552`<br>Shipper: `shp_w_25552_1` | Địa chỉ mẫu: 257 Nguyễn Chí Thanh |
| **Kho 1 Miền Bắc (Case 4)** | Tổng Kho Miền 2 (Long Biên, Hà Nội) | `FAC-SC-REGION2` | Staff: `stf_sorter_north_1`<br>Container: `drv_lh_sc_region2` | Trung chuyển Miền Bắc |
| **Kho 2 Hà Nội (Case 4)** | Kho Tổng TP. Hà Nội (Cầu Giấy) | `FAC-HUB-PROV-01` | Staff: `stf_hub_hn_1`<br>Tài xế: `drv_lh_prov_01` | Hub tỉnh Hà Nội |
| **Kho 3 Nhận (Case 4)** | Bưu cục P. Hà Đông (Hà Nội) | `FAC-W-09556` | Staff: `stf_w_09556`<br>Shipper: `shp_w_09556_1` | Địa chỉ mẫu: 10 Quang Trung, P. Hà Đông |

---

## 2. KỊCH BẢN 1 (TRỌNG TÂM): CÙNG PHƯỜNG + GOM CỤM AI + THANH TOÁN 2 CHIỀU

> **File Excel test gom cụm:** `E:\CASE-SLP\Case1-CungPhuong.xlsx` (**200 đơn** rải khắp các tuyến đường tại Phường Tăng Nhơn Phú: *97 Man Thiện, 12 Lê Văn Việt, 45 Đình Phong Phú, 8 Lã Xuân Oai, 210 Dương Đình Hội, 33 Tăng Nhơn Phú, 120 Lò Lu...*)  
> **Luồng kho:** `Khách gửi` -> `Kho 3 (FAC-W-26842 - P. Tăng Nhơn Phú)` -> `Khách nhận`

### Phần A: Upload nhiều đơn từ Excel & Demo Gom Cụm AI (Lấy hàng)
1. **Tạo hàng loạt đơn bằng Excel (`cust_thuduc_1`):**
   - **Thao tác:** Vào **Đặt đơn hàng -> Hàng loạt (Excel)** -> Tải lên file `E:\CASE-SLP\Case1-CungPhuong.xlsx` (hoặc tạo 10–20 đơn đầu tiên để demo nhanh) -> Bấm **Tạo đơn** -> Bấm nút **Chuyển tất cả sang Sẵn sàng lấy hàng** (`READY_FOR_PICKUP`).
   - **Lời nói:** *"Để chứng minh khả năng xử lý nhiều đơn cùng lúc và bài toán gom cụm AI, em sử dụng bộ dữ liệu thực tế `Case1-CungPhuong.xlsx` gồm nhiều địa chỉ trên các trục đường như Man Thiện, Lê Văn Việt, Đình Phong Phú, Lã Xuân Oai, Lò Lu... Sau khi tạo đơn, khách hàng xác nhận Sẵn sàng lấy hàng."*
2. **Kích hoạt AI Gom Cụm & Tối ưu Lộ Trình (`stf_w_26842`):**
   - **Thao tác:** Đăng nhập Web bằng `stf_w_26842` -> Vào **Giám sát lộ trình** -> Bấm **Kích hoạt AI Điều Phối** -> Chọn **Chỉ gom lấy hàng** -> Xem bản đồ AI phân cụm cho `shp_w_26842_1` và `shp_w_26842_2` -> Bấm **Xác nhận áp dụng**.
   - **Lời nói:** *"Tại Bưu cục Tăng Nhơn Phú, nhân viên kích hoạt AI. Thuật toán K-Means tự động chia các đơn gần nhau theo tọa độ thành K cụm cho 2 tài xế `shp_w_26842_1` và `shp_w_26842_2`, đảm bảo ràng buộc tải trọng xe máy (tối đa 25 đơn / 50 kg / 0,20 m³) và tối ưu thứ tự ghé lấy bằng Genetic Algorithm + 2-Opt dựa trên ma trận đường thực Goong/OSRM."*

### Phần B: Thanh toán 2 chiều (Người gửi trả ZaloPay & Người nhận trả COD)
1. **Đơn 1A — Người gửi trả cước trước qua ZaloPay Sandbox (`cust_thuduc_1`):**
   - **Thao tác:** Tạo 1 đơn lẻ từ `97 Man Thiện` -> `400 Lê Văn Việt` (P. Tăng Nhơn Phú), chọn **Người gửi trả** -> **Thanh toán ZaloPay** -> Quét/xác nhận trên ZaloPay Sandbox (`PAID`).
   - **Lời nói:** *"Song song với các đơn trên, em demo 2 hình thức thanh toán: Đơn thứ nhất người gửi trả trước qua ZaloPay Sandbox (`PAID`), hệ thống tự động khóa sửa địa chỉ để bảo toàn cước phí."*
2. **Đơn 1B — Người nhận trả + Thu hộ COD 150.000đ (`cust_thuduc_1`):**
   - **Thao tác:** Tạo 1 đơn lẻ cùng tuyến trên, chọn **Người nhận trả**, nhập **Tiền thu hộ COD: `150.000`** -> Bấm dấu `?` ở mục **Cước cân nặng & bảo hiểm** để chỉ cho hội đồng thấy rõ phí bảo hiểm COD `0,5%` (`750đ`) và khung **Tiền thu hộ COD** tách riêng.
3. **Tài xế lấy hàng -> Nhập bưu cục -> Giao hàng -> Nộp COD (`shp_w_26842_1` & `stf_w_26842`):**
   - `shp_w_26842_1` nhận tuyến trên Mobile, lấy hàng mang về `FAC-W-26842`.
   - `stf_w_26842` quét nhập kho -> Hệ thống phân vào **`ZONE-W-LOCAL`** (cùng phường) -> Bật AI **Chỉ gom giao hàng** để chia cụm giao cho `shp_w_26842_1` & `shp_w_26842_2`.
   - `shp_w_26842_1` giao **Đơn 1A** (thu `0đ`), giao **Đơn 1B** (thu `Cước + 150.000đ COD`) -> Vào **Ví COD** tạo phiếu nộp tiền -> `stf_w_26842` duyệt xác nhận thu đủ COD.

---

## 3. KỊCH BẢN 2: KHÁC PHƯỜNG/XÃ CÙNG TỈNH (`Kho 3 -> Kho 2 -> Kho 3`)

> **File Excel test nhiều địa chỉ nội tỉnh:** `E:\CASE-SLP\Case2-CungTinhKhacPhuong.xlsx` (**200 đơn** từ `P. Tăng Nhơn Phú` đi nhiều phường khác nhau ở TP.HCM: *15 Nguyễn Duy Trinh (P. Long Trường), 180 Đặng Văn Bi (P. Thủ Đức), 250 Linh Trung (P. Linh Xuân), 72 Quang Trung (P. An Khánh)...*)  
> **Luồng kho:** `FAC-W-26842` -> `FAC-HUB-PROV-79 (TP.HCM)` -> `FAC-W-26824 / FAC-W-26800 / FAC-W-27094 ...`

### Thao tác & Lời nói:
1. **Upload `Case2-CungTinhKhacPhuong.xlsx` (`cust_thuduc_1`) & Lấy về `FAC-W-26842` (`stf_w_26842`):**
   - Quét nhập kho tại `FAC-W-26842` -> Tất cả đơn đi phường khác vào **`ZONE-W-OUT`** -> Đóng sọt gắn đích `FAC-HUB-PROV-79` -> Niêm phong và tạo chuyến xe lên Kho Tổng TP.HCM.
2. **Tại Kho Tổng TP.HCM (`stf_hub_hcm_1` - `FAC-HUB-PROV-79`, Tài xế `TQUY`):**
   - Quét nhận sọt -> Hệ thống phân loại vào `ZONE-P-INTRA-PROVINCE`.
   - **Lời nói (Điểm nhấn):** *"Ở đây có 200 đơn đi hơn 20 phường khác nhau tại TP.HCM. Hệ thống dùng khóa gom sọt theo chặng kế tiếp `(Kho, Zone, Loại hàng, Kho đích)`, nên các đơn đi P. Thủ Đức (`FAC-W-26824`) vào riêng sọt Thủ Đức, đơn đi P. An Khánh (`FAC-W-27094`) vào riêng sọt An Khánh. Khi bốc sọt lên xe tải của tài xế `TQUY`, hệ thống kiểm tra cứng hướng đi, tuyệt đối không để lẫn sọt khác phường."*
3. **Tại Kho 3 Nhận (`stf_w_26824` - P. Thủ Đức & Shipper `shp_w_26824_1`):**
   - `stf_w_26824` quét nhập kho -> Bật **AI Gom giao hàng** tại P. Thủ Đức -> `shp_w_26824_1` đi giao theo tuyến tối ưu.

---

## 4. KỊCH BẢN 3: CÙNG MIỀN KHÁC TỈNH (`Kho 3 -> Kho 2 -> Kho 1 -> Kho 2 -> Kho 3`)

> **File Excel test:** `E:\CASE-SLP\Case3-CungMienKhacTinh.xlsx` (**200 đơn** đi Đồng Nai, Tây Ninh, Vĩnh Long, Đồng Tháp, Đắk Lắk... như *39 Hùng Vương (P. Biên Hòa), 257 Nguyễn Chí Thanh (Xã Dương Minh Châu, Tây Ninh)...*)  
> **Luồng kho (VD đi Tây Ninh):** `FAC-W-26842` -> `FAC-HUB-PROV-79` -> `FAC-SC-REGION5` -> `FAC-HUB-PROV-80 (Tây Ninh)` -> `FAC-W-25552 (Dương Minh Châu)`

### Thao tác & Lời nói:
1. **Đầu gửi (`stf_w_26842` -> `stf_hub_hcm_1`):**
   - Tại `FAC-HUB-PROV-79`, đơn đi ngoài TP.HCM tự động vào `ZONE-P-INTER-HUB` và đóng sọt đẩy lên Tổng Kho Miền 5 (`FAC-SC-REGION5`).
2. **Tại Kho 1 Miền Nam (`stf_sorter_south_1` - `FAC-SC-REGION5`, Tài xế `drv_linehaul_south_1`):**
   - Nhập kho -> Tách sọt theo từng Kho Tổng Tỉnh đích (`FAC-HUB-PROV-80` Tây Ninh, `FAC-HUB-PROV-75` Đồng Nai...) -> Bốc xe đi `FAC-HUB-PROV-80`.
   - **Lời nói:** *"Từ Tổng Kho Miền Nam, sọt đi Tây Ninh và sọt đi Đồng Nai được tách riêng theo kho đích, không thể bốc nhầm lên cùng một xe khác tuyến."*
3. **Đầu nhận (`stf_hub_tayninh_1` -> `stf_w_25552` -> `shp_w_25552_1`):**
   - `stf_hub_tayninh_1` chia về `FAC-W-25552` -> `shp_w_25552_1` giao hàng tại Xã Dương Minh Châu.

---

## 5. KỊCH BẢN 4: KHÁC MIỀN (`Kho 3 -> Kho 2 -> Kho 1 Nam -> Kho 1 Bắc -> Kho 2 HN -> Kho 3`)

> **File Excel test:** `E:\CASE-SLP\Case4-KhacMien.xlsx` (**200 đơn** ra Miền Bắc: *25 Hàng Bạc (Hoàn Kiếm), 10 Quang Trung (Hà Đông), 37 Nguyễn Huệ (Ba Đình), 48 Hùng Vương (Cầu Giấy), Hải Phòng, Quảng Ninh...*)  
> **Luồng kho (VD đi Hà Đông):** `FAC-W-26842` -> `FAC-HUB-PROV-79` -> `FAC-SC-REGION5` -> `FAC-SC-REGION2 (Miền Bắc)` -> `FAC-HUB-PROV-01 (Hà Nội)` -> `FAC-W-09556 (Hà Đông)`

### Thao tác & Lời nói:
1. **Tuyến trục liên miền (`stf_sorter_south_1` -> `drv_linehaul_south_1` -> `stf_sorter_north_1`):**
   - Tại `FAC-SC-REGION5`, các đơn Miền Bắc gom sọt đích `FAC-SC-REGION2` -> Xe container chạy tuyến Bắc - Nam -> `stf_sorter_north_1` tại Long Biên (Hà Nội) quét nhập kho.
2. **Tuyến phân phối Miền Bắc (`stf_sorter_north_1` -> `stf_hub_hn_1` -> `stf_w_09556` -> `shp_w_09556_1`):**
   - `FAC-SC-REGION2` chia về `FAC-HUB-PROV-01` -> `stf_hub_hn_1` chia về từng bưu cục Hà Nội (`FAC-W-09556` Hà Đông) -> `shp_w_09556_1` giao tận tay khách.
   - *(Mẹo test tổng hợp 4 kịch bản trong 1 lần: có thể upload file `E:\CASE-SLP\Case5-TongHop.xlsx` chứa đủ cả 4 loại tuyến cùng lúc để show hệ thống tự phân luồng đồng thời!)*

---

## 6. KỊCH BẢN 5: QUY TRÌNH GIAO HỎA TỐC 2H (`EXPRESS`) — ĐIỀU PHỐI TỨC THỜI

> **Luồng đi:** `Khách gửi` -> `Shipper Hỏa tốc (exp_w_26842_1)` -> `Khách nhận` *(Đi thẳng, KHÔNG qua kho)*  
> **Điều kiện hợp lệ:** Nội tỉnh, khoảng cách `<= 20 km`, khối lượng `<= 30 kg`, không phải hàng đông lạnh (`FROZEN`).  
> **Địa chỉ demo:** `97 Đường Man Thiện, P. Tăng Nhơn Phú` -> `180 Đặng Văn Bi, P. Thủ Đức` *(hoặc `400 Lê Văn Việt, P. Tăng Nhơn Phú`)*

1. **Tạo đơn Hỏa tốc (`cust_thuduc_1`):**
   - Chọn gói **`Velocity Express (Hỏa Tốc 2h)`** -> Hệ thống tự khóa hình thức gửi thành `PICKUP`, gọi **Goong Matrix API** hiển thị ETA thực tế (~30–45 phút).
   - Chọn thanh toán ZaloPay Sandbox (hoặc Người nhận trả + COD) -> Bấm **Sẵn sàng lấy hàng**.
2. **Điều phối tức thời & Chuông báo (`exp_w_26842_1`):**
   - **Lời nói:** *"Khác với đơn thường chạy qua K-Means gom cụm theo ca và qua các cấp kho, đơn Hỏa tốc được tách riêng hoàn toàn. Ngay khi khách bấm Sẵn sàng lấy hàng, thuật toán Dynamic Insertion tìm ngay Shipper Hỏa tốc gần nhất (`exp_w_26842_1`) và bắn thông báo + chuông báo về app tài xế."*
   - Trên app Mobile `exp_w_26842_1`: Bấm **Chấp nhận** -> Dẫn đường lấy hàng tại `97 Man Thiện` -> Chạy thẳng giao tới người nhận -> Thu tiền (nếu COD) & hoàn tất dưới 2h.
