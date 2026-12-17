# Kết quả đo thực tế Bảng 4.2 — Hiệu năng tối ưu lộ trình VRP
- **Thời gian đo:** 2026-12-13T10:11:22.396Z
- **Chế độ ma trận:** calibrated-haversine (trung bình 3 lần/mốc)
- **Phần cứng:** 12th Gen Intel(R) Core(TM) i5-12500H (16 luồng), RAM 15.7 GB

| Số lượng đơn hàng (N) | Số lượng Tài xế / Xe (K) | Số cụm thực tế | Nguồn ma trận | Thời gian gom cụm K-Means (ms) | Thời gian tính ma trận (ms) | Thời gian giải GA + 2-Opt (ms) | Tổng thời gian phản hồi (ms) | Quãng đường giảm được so với FIFO |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 10 điểm | 2 xe | 2 | haversine | 0.33 ms | 0.67 ms | 52.18 ms | 53.25 ms | Giảm 30.3% (95.79 km → 66.5 km) |
| 50 điểm | 5 xe | 5 | haversine | 2.47 ms | 1.77 ms | 189.88 ms | 194.33 ms | Giảm 40.0% (337.7 km → 202.17 km) |
| 100 điểm | 10 xe | 10 | haversine | 7.49 ms | 3.02 ms | 409.19 ms | 420.07 ms | Giảm 28.9% (489.85 km → 348.63 km) |
| 200 điểm | 15 xe | 15 | haversine | 8.49 ms | 4.52 ms | 772.78 ms | 786.36 ms | Giảm 34.1% (807.56 km → 532.07 km) |
| 500 điểm | 30 xe | 30 | haversine | 70.31 ms | 10.54 ms | 1980.27 ms | 2062.47 ms | Giảm 31.1% (1480.9 km → 1019.57 km) |