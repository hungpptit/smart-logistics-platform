# Kết quả đo thực tế Bảng 4.4 — Hiệu năng và Độ chính xác Trợ lý AI
- **Thời gian đo:** 2026-12-11T05:55:03.613Z
- **Model LLM:** `nvidia/nemotron-3.5-super-vl-120b-a12b`
- **Số lượt đo / kịch bản:** 3

| Kịch bản hội thoại | Loại tác vụ | RAG (ms) | Tool / CSDL (ms) | Suy luận LLM (ms) | Tổng phản hồi (ms) | Tỷ lệ chính xác |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| 1. Tra cứu hành trình đơn hàng (track_order) | Data Read Tool | 2885.2 ms | 24.5 ms | 3899.4 ms | 6879.3 ms | 100.0% (3/3) |
| 2. Liệt kê danh sách đơn gần đây (get_customer_orders) | Data Read Tool | 3108.3 ms | 13.6 ms | 4124.0 ms | 7306.1 ms | 100.0% (3/3) |
| 3. Ước tính cước phí vận chuyển (estimate_shipping_fee) | Data Read Tool | 2723.9 ms | 10.0 ms | 4881.1 ms | 7678.2 ms | 100.0% (3/3) |
| 4. Hủy đơn hàng tạo thẻ xác nhận (cancel_order) | Action Tool (Token Redis) | 2510.5 ms | 10.0 ms | 4483.0 ms | 7064.7 ms | 100.0% (3/3) |
| 5. Đặt đơn hàng mới qua hội thoại (create_draft_order) | Action Tool (Tính cước) | 1838.2 ms | 460.6 ms | 8817.0 ms | 11183.6 ms | 100.0% (3/3) |
| 6. Tra cứu chính sách bồi thường (RAG Khách hàng) | Semantic Vector Search | 2008.1 ms | - | 4463.0 ms | 6516.1 ms | 100.0% (3/3) |
| 7. Hướng dẫn sự cố tài xế (RAG Tài xế) | Semantic Vector Search | 10793.3 ms | 12.6 ms | 7772.0 ms | 18634.0 ms | 100.0% (3/3) |
| 8. Giám định kiện hàng hư hỏng qua ảnh | Multimodal Vision + RAG | 7406.7 ms | - | 487.8 ms | 7922.5 ms | 0.0% (0/3) |
| **Trung bình toàn hệ thống** | **8 kịch bản** | **4159.3 ms** | **66.4 ms** | **4865.9 ms** | **9148.1 ms** | **87.5% (21/24)** |