# Giải thích dễ hiểu: Lõi AI & Thuật toán tối ưu trong Smart Logistics Platform

> **Tài liệu này dành cho người lần đầu tiếp cận đồ án** — giải thích bằng ngôn ngữ đời thường: hệ thống giải quyết bài toán gì, dùng kỹ thuật nào, **tại sao phải chọn kỹ thuật đó**, và từng phần nằm ở đâu trong mã nguồn.

---

## 1. Bức tranh tổng thể: Hệ thống đang giải quyết bài toán gì?

Hãy tưởng tượng một công ty giao hàng mỗi ngày nhận hàng trăm đến hàng nghìn đơn ở khắp thành phố và liên tỉnh. Nếu **con người tự chia bằng tay** (nhân viên tự nhẩm xem gói nào bỏ sọt nào, gom đơn nào cho tài xế nào, đi đường nào trước):
- Hàng dễ bị nhét lộn sọt, quá tải hoặc đi nhầm kho.
- Tài xế chạy lòng vòng, người đi quãng đường quá dài trong khi người khác rảnh.
- Đơn Hỏa tốc 2h không tìm được tài xế ở gần nhất ngay lập tức.

Vì vậy, hệ thống kết hợp **Logic nghiệp vụ phân tích địa chỉ + Thuật toán tối ưu (Operations Research / Evolutionary AI)** theo **2 chặng rõ ràng**:
1. **Tại kho (Không phải AI — Rule nghiệp vụ + Thuật toán xếp thùng):** Phân tích địa chỉ hành chính để chia đúng zone & đúng hướng sọt, sau đó dùng thuật toán *Best-Fit 3D Bin Packing* để xếp kiện vào sọt gọn và chống quá tải.
2. **Ngoài đường (Lõi tối ưu lộ trình — K-Means, Hungarian, GA + 2-Opt, Cheapest Insertion):** Chia cụm đơn cho tài xế, sắp thứ tự giao đi ngắn nhất hoặc điều phối Hỏa tốc tức thời.

```mermaid
flowchart LR
    A["1. Tại Kho (Rule + Heuristic)\nChia hướng theo địa chỉ & Xếp sọt Best-Fit 3D"] --> B["2. Đơn thường: Multi-start K-Means\n(Gom đơn gần nhau thành cụm)"]
    B --> C["3. Thuật toán Hungarian\n(Ghép tài xế phù hợp nhất với cụm)"]
    C --> D["4. GA + 2-Opt\n(Sắp thứ tự điểm giao ngắn nhất)"]
    E["Đơn Hỏa tốc 2h (EXPRESS)"] --> F["5. Cheapest Insertion + GPS\n(Chèn điểm & chọn tài xế gần nhất tức thời)"]
```

---

## 2. Chi tiết từng kỹ thuật & Lý do áp dụng

### Phần 1 (Tại kho — Rule nghiệp vụ & Thuật toán xếp thùng): Chia hướng theo địa chỉ + *Best-Fit 3D Bin Packing*
- **Nằm ở đâu trong code:** `backend/src/services/warehouse/zone-matcher.util.ts`, `backend/src/services/routing/facility_pipeline.helper.ts`, `backend/src/services/warehouse/packing.engine.ts`, `backend/src/services/warehouse/crate-packing.service.ts`
- **Lưu ý quan trọng:** Phần này **không phải AI**, mà gồm 2 lớp xử lý xác định (deterministic):
  1. **Phân tích địa chỉ hành chính để chia hướng (Rule-based):** Đối chiếu cấp hành chính (Phường/Xã, Tỉnh/TP, Vùng miền) giữa nơi gửi – nơi nhận để đưa kiện hàng vào đúng Zone và gắn đúng **kho chặng kế tiếp** (nhờ đó hàng đi Phường Sài Gòn không bị bỏ nhầm vào sọt đi Phường Vũng Tàu).
  2. **Thuật toán xếp sọt (*Online 3D Bin Packing — Best Fit*):** Sau khi đã biết kiện hàng thuộc hướng nào và loại bảo quản nào (*Thường / Dễ vỡ / Đông lạnh*), thuật toán kiểm tra xoay 6 hướng 3D xem kiện có vừa lòng sọt không, rồi chọn sọt đang mở **vừa khít nhất** (ít dư thừa chỗ nhất) và tự đóng sọt khi đạt **95%** (`DEFAULT_AUTO_SEAL_RATIO = 0.95`).
- **Tại sao dùng kỹ thuật này?**
  - Chia hướng bằng **rule địa giới hành chính** đảm bảo chính xác 100% theo mô hình kho 3 cấp, không bao giờ đoán sai hướng như AI xác suất.
  - Kết hợp *Best Fit 3D* để tận dụng tối đa thể tích sọt thực tế và chạy tức thì mỗi lần nhân viên quét mã.

---

### Kỹ thuật 2: Phân cụm đơn hàng theo khu vực — *Multi-start Constrained K-Means*
- **Nằm ở đâu trong code:** `backend/src/services/routing/kmeans.service.ts` (áp dụng riêng cho đơn thường: `STANDARD`, `SAVING`, `COLD_CHAIN` — không gộp đơn Hỏa tốc `EXPRESS`)
- **Bài toán thực tế:** Buổi sáng tại một bưu cục có 100 đơn hàng rải rác khắp các tuyến đường và có 10 shipper chuẩn bị đi giao/lấy. Nếu chia đại theo thứ tự tạo đơn, mỗi shipper có thể phải chạy chéo qua nhau khắp thành phố; ngược lại nếu ép chia đều cho cả 10 người khi các đơn nằm sát nhau cùng một shop thì lại lãng phí xe.
- **Cách hoạt động (dễ hiểu):**
  1. **K-Means** tự động nhóm các đơn hàng có tọa độ gần nhau (tính theo khoảng cách địa lý **Haversine** trên bề mặt Trái Đất) thành các cụm gọn nhất, kết hợp tính số cụm tối thiểu hợp lý (`spatialK`) để **không xé lẻ** các đơn nằm gần nhau (`≤ 1–3 km`) nếu một xe chở đủ.
  2. **Ràng buộc tải đa chiều & Điểm dừng thực tế (Constrained):** Thay vì đếm đơn thô, hệ thống đếm theo **điểm dừng thực tế (`effectiveStops`)** — nhiều đơn lấy hàng (`PICKUP`) tại cùng một shop chỉ tính là **1 điểm dừng** — với trần mỗi cụm tối đa **25 điểm dừng**, **50 gói lấy hàng**, **50 kg** và **0,20 m³** (tránh trường hợp một cụm toàn đơn nhỏ nhẹ còn cụm kia quá tải thùng xe máy).
  3. **Chia tải cân bằng khi 1 shop quá tải (LPT):** Nếu toàn bộ đơn tập trung tại đúng 1 điểm shop nhưng vượt sức chứa của 1 xe, hệ thống dùng thuật toán **LPT (Longest Processing Time first)** để chia đều tải trọng/thể tích cho nhiều xe mà không chạy K-Means vô nghĩa.
  4. **Multi-start (`restarts = 5`):** K-Means truyền thống phụ thuộc vào điểm khởi tạo ngẫu nhiên ban đầu (có lần chia đẹp, có lần chia xấu). Chạy độc lập 5 lần rồi chọn bộ cụm gọn nhất giúp kết quả ổn định.
- **Tại sao dùng kỹ thuật này?**
  - Chia 100–500 đơn cho nhiều xe cùng lúc (bài toán VRP nhiều xe) là bài toán rất nặng nếu giải gộp ngay từ đầu. Dùng K-Means chia nhỏ thành các vùng gọn gàng, đúng tải trọng và không xé lẻ shop trước giúp bài toán tìm đường phía sau chạy cực nhanh (tính bằng mili-giây đến vài giây).

---

### Kỹ thuật 3: Ghép tài xế phù hợp nhất với từng cụm — *Thuật toán Hungarian (Kuhn-Munkres)*
- **Nằm ở đâu trong code:** `backend/src/services/routing/assignment.service.ts`
- **Bài toán thực tế:** Đã có 10 cụm đơn hàng và 10 tài xế. Tài xế A đang đứng gần Cụm 1 nhưng xe nhỏ, tài xế B xe lớn hơn hoặc quen khu vực Cụm 2. Làm sao ghép cặp **1 tài xế – 1 cụm** sao cho **tổng chi phí cả đội là nhỏ nhất**?
- **Cách hoạt động (dễ hiểu):**
  - Nếu chỉ chọn tham lam (*ai gần cụm nào lấy trước*), người đến sau có thể bị đẩy đi rất xa, làm tổng quãng đường cả đội tệ đi.
  - **Thuật toán Hungarian** lập bảng chi phí giữa mọi cặp `(Tài xế i, Cụm j)` rồi tìm phương án ghép cặp 1-1 tối ưu toàn cục (tổng chi phí cộng lại của tất cả tài xế là nhỏ nhất).
- **Tại sao dùng kỹ thuật này?**
  - Hungarian là thuật toán kinh điển giải **chính xác 100%** (không phải đoán mò) bài toán ghép cặp hai phía trong thời gian rất nhanh.

---

### Kỹ thuật 4: Sắp xếp thứ tự đi giao ngắn nhất — *Multi-start GA + 2-Opt Local Search*
- **Nằm ở đâu trong code:** `backend/src/services/routing/vrp.service.ts`
- **Bài toán thực tế:** Khi một tài xế đã nhận một cụm gồm 20 điểm giao, **nên giao điểm nào trước, điểm nào sau** để tổng quãng đường ngắn nhất mà vẫn kịp giờ cam kết (deadline)?
  - *Tại sao không thử hết mọi cách?* Với chỉ 20 điểm dừng, số thứ tự có thể thử là `20! ≈ 2,4 × 10¹⁸` (2,4 tỷ tỷ) cách — máy tính thông thường không thể vét cạn nổi.
- **Cách hoạt động (dễ hiểu):**
  1. **Giải thuật di truyền (Genetic Algorithm — GA):** Mô phỏng quá trình tiến hóa tự nhiên (`5` lần khởi tạo độc lập, quần thể `50` lộ trình qua `100` thế hệ, tỷ lệ đột biến `0,15`, giữ lại `2` lộ trình tốt nhất mỗi thế hệ). Các lộ trình tốt được *"lai ghép"* và *"đột biến"* để dần hội tụ về lộ trình ngắn và ít trễ hạn nhất.
  2. **2-Opt Local Search (Gỡ chéo đường đi):** Sau khi GA tìm ra thứ tự tốt, thuật toán 2-Opt quét lại các cặp đoạn đường bị bắt chéo hình chữ `X` và đảo chiều để biến thành hai cạnh song song — giúp quãng đường rút ngắn thêm ngay lập tức.
  3. Dùng ma trận khoảng cách & thời gian di chuyển thực tế (Goong / OSRM hoặc Haversine hiệu chỉnh).
- **Tại sao dùng kỹ thuật này?**
  - Kết quả đo thực tế (`benchmarks/01_vrp_benchmark.ts` trên mô phỏng 9 khu vực TP.HCM) cho thấy tổ hợp `K-Means + GA + 2-Opt` giúp **giảm trung bình ~32% tổng quãng đường** so với cách đi theo thứ tự tạo đơn truyền thống, với thời gian xử lý ~`0,1 giây` (10 đơn) đến ~`4,4 giây` (500 đơn).

---

### Kỹ thuật 5: Điều phối đơn Hỏa tốc 2h tức thời — *Cheapest Insertion + Xếp hạng GPS*
- **Nằm ở đâu trong code:** `backend/src/services/routing/express_insertion.ts`, `backend/src/services/routing/express_dispatch.service.ts`
- **Bài toán thực tế:** Đơn **Hỏa tốc 2h (`EXPRESS`)** không thể chờ đến cuối buổi để gom cụm K-Means như đơn thường — khách đặt là phải tìm tài xế chạy thẳng lấy và giao ngay.
- **Cách hoạt động (dễ hiểu):**
  1. Lọc các tài xế `ON_DEMAND` đang hoạt động có **tín hiệu GPS mới** (không dùng GPS quá cũ).
  2. Với mỗi tài xế ứng viên (kể cả đang rảnh hoặc đang trên đường hoàn tất đơn Hỏa tốc trước đó), thuật toán **Cheapest Insertion** thử **chèn cặp điểm (Lấy hàng → Giao hàng)** vào lộ trình còn lại của tài xế đó, tính xem quãng đường/thời gian bị vòng thêm (`detour`) là bao nhiêu và có làm trễ hạn SLA 2h hay không.
  3. Loại bỏ các tài xế quá xa hoặc có nguy cơ trễ hạn, rồi **xếp hạng** để chọn tài xế có chi phí tổng hợp thấp nhất.
- **Tại sao dùng kỹ thuật này?**
  - Phản hồi gần như tức thời (vài chục mili-giây) khi đơn Hỏa tốc vừa chuyển sang *Sẵn sàng lấy hàng*, đảm bảo giao thẳng **Point-to-Point** không qua kho trung chuyển.

---

## 3. Phân biệt nhanh với nhánh AI Chatbot (nếu người nghe hỏi thêm)

Ngoài 5 thuật toán **AI Tối ưu vận hành** ở trên, hệ thống còn có một nhánh **AI Hội thoại (Trợ lý ảo)** nằm riêng tại `backend/src/services/ai/`:
- **Chức năng:** Hỗ trợ khách hàng & tài xế hỏi đáp, tra cứu/tạo/hủy đơn bằng tiếng Việt tự nhiên, và kiểm tra ảnh kiện hàng hư hỏng.
- **Kỹ thuật:** Mô hình ngôn ngữ lớn + Thị giác (`nvidia/nemotron-3.5-super-vl-120b-a12b`), tìm kiếm tài liệu **RAG** (`pgvector`), và gọi hàm nghiệp vụ trực tiếp (**Tool Calling**).

---

## 4. Câu tóm tắt 30 giây khi trình bày

> *"Hệ thống tách rõ nghiệp vụ kho và tối ưu lộ trình: **Tại kho**, hệ thống phân tích địa chỉ hành chính 3 cấp để chia đúng sọt theo hướng đi và xếp gọn bằng thuật toán **Best-Fit 3D Bin Packing**. **Khi giao hàng**, hệ thống dùng **Multi-start K-Means** (phân cụm theo vị trí & tải trọng), **Hungarian** (ghép tài xế–cụm), và **Giải thuật di truyền (GA) kết hợp 2-Opt** để tìm thứ tự giao ngắn nhất, giúp giảm khoảng **32% quãng đường**; riêng **đơn Hỏa tốc 2h** dùng **Cheapest Insertion theo GPS** để điều phối ngay lập tức."*
