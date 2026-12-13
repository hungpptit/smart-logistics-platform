# Kết quả đo thực tế Bảng 4.2 — Hiệu năng tối ưu lộ trình VRP
- **Thời gian đo:** 2026-12-13T04:00:14.766Z
- **Chế độ ma trận:** calibrated-haversine (trung bình 3 lần/mốc)
- **Phần cứng:** 12th Gen Intel(R) Core(TM) i5-12500H (16 luồng), RAM 15.7 GB

| Số lượng đơn hàng (N) | Số lượng Tài xế / Xe (K) | Số cụm thực tế | Nguồn ma trận | Thời gian gom cụm K-Means (ms) | Thời gian tính ma trận (ms) | Thời gian giải GA + 2-Opt (ms) | Tổng thời gian phản hồi (ms) | Quãng đường giảm được so với FIFO |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 10 điểm | 2 xe | 2 | haversine | 0.60 ms | 0.98 ms | 89.11 ms | 90.81 ms | Giảm 30.3% (95.79 km → 66.5 km) |
| 50 điểm | 5 xe | 5 | haversine | 4.52 ms | 3.14 ms | 403.55 ms | 411.59 ms | Giảm 36.7% (330.23 km → 208.68 km) |
| 100 điểm | 10 xe | 10 | haversine | 15.65 ms | 5.34 ms | 823.46 ms | 845.09 ms | Giảm 31.2% (476.68 km → 328.07 km) |
| 200 điểm | 15 xe | 15 | haversine | 16.83 ms | 7.36 ms | 1480.41 ms | 1505.47 ms | Giảm 32.3% (785.91 km → 531.39 km) |
| 500 điểm | 30 xe | 30 | haversine | 128.10 ms | 18.68 ms | 4028.38 ms | 4177.23 ms | Giảm 31.1% (1477.06 km → 1017.39 km) |