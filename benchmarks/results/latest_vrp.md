# Kết quả đo thực tế Bảng 4.2 — Hiệu năng tối ưu lộ trình VRP
- **Thời gian đo:** 2026-12-11T05:42:07.642Z
- **Chế độ ma trận:** calibrated-haversine (trung bình 3 lần/mốc)
- **Phần cứng:** 12th Gen Intel(R) Core(TM) i5-12500H (16 luồng), RAM 15.7 GB

| Số lượng đơn hàng (N) | Số lượng Tài xế / Xe (K) | Số cụm thực tế | Nguồn ma trận | Thời gian gom cụm K-Means (ms) | Thời gian tính ma trận (ms) | Thời gian giải GA + 2-Opt (ms) | Tổng thời gian phản hồi (ms) | Quãng đường giảm được so với FIFO |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 10 điểm | 2 xe | 2 | haversine | 0.89 ms | 1.36 ms | 124.40 ms | 126.84 ms | Giảm 30.3% (95.79 km → 66.5 km) |
| 50 điểm | 5 xe | 5 | haversine | 5.77 ms | 3.68 ms | 462.74 ms | 472.65 ms | Giảm 37.5% (330.23 km → 206.08 km) |
| 100 điểm | 10 xe | 10 | haversine | 13.68 ms | 6.00 ms | 949.87 ms | 970.32 ms | Giảm 30.8% (503.68 km → 348.56 km) |
| 200 điểm | 15 xe | 15 | haversine | 31.99 ms | 9.55 ms | 1857.68 ms | 1900.25 ms | Giảm 33.7% (812.52 km → 538.81 km) |
| 500 điểm | 30 xe | 30 | haversine | 211.41 ms | 24.65 ms | 4935.47 ms | 5174.04 ms | Giảm 31.4% (1439.14 km → 987.35 km) |