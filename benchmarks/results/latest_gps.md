# Kết quả đo thực tế Bảng 4.3 — Độ trễ định vị Real-time Socket.io và Redis
- **Thời gian đo:** 2026-12-11T05:45:48.414Z
- **Backend PID:** 17016 (12th Gen Intel(R) Core(TM) i5-12500H, 16 luồng)

| Số tài xế giả lập | Tần suất | CPU máy chủ (Node.js) | RAM máy chủ (Node.js) | Độ trễ trung bình E2E (ms) | P95 (ms) | Tỷ lệ mất gói |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 50 Tài xế | 3 giây / lần | 0.26% | 104 MB | 11.2 ms | 18.78 ms | 0% (200/200) |
| 100 Tài xế | 3 giây / lần | 0.27% | 105.2 MB | 15.27 ms | 58.2 ms | 0% (400/400) |
| 500 Tài xế | 3 giây / lần | 0.33% | 124.3 MB | 15.12 ms | 22.35 ms | 0% (2000/2000) |
| 1000 Tài xế | 3 giây / lần | 0.69% | 140.5 MB | 23.07 ms | 51.61 ms | 0% (4000/4000) |