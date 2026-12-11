# Káº¿t quáº£ Ä‘o thá»±c táº¿ Báº£ng 4.2 â€” Hiá»‡u nÄƒng tá»‘i Æ°u lá»™ trÃ¬nh VRP
- **Thá»i gian Ä‘o:** 2026-12-11T05:42:07.642Z
- **Cháº¿ Ä‘á»™ ma tráº­n:** calibrated-haversine (trung bÃ¬nh 3 láº§n/má»‘c)
- **Pháº§n cá»©ng:** 12th Gen Intel(R) Core(TM) i5-12500H (16 luá»“ng), RAM 15.7 GB

| Sá»‘ lÆ°á»£ng Ä‘Æ¡n hÃ ng (N) | Sá»‘ lÆ°á»£ng TÃ i xáº¿ / Xe (K) | Sá»‘ cá»¥m thá»±c táº¿ | Nguá»“n ma tráº­n | Thá»i gian gom cá»¥m K-Means (ms) | Thá»i gian tÃ­nh ma tráº­n (ms) | Thá»i gian giáº£i GA + 2-Opt (ms) | Tá»•ng thá»i gian pháº£n há»“i (ms) | QuÃ£ng Ä‘Æ°á»ng giáº£m Ä‘Æ°á»£c so vá»›i FIFO |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 10 Ä‘iá»ƒm | 2 xe | 2 | haversine | 0.89 ms | 1.36 ms | 124.40 ms | 126.84 ms | Giáº£m 30.3% (95.79 km â†’ 66.5 km) |
| 50 Ä‘iá»ƒm | 5 xe | 5 | haversine | 5.77 ms | 3.68 ms | 462.74 ms | 472.65 ms | Giáº£m 37.5% (330.23 km â†’ 206.08 km) |
| 100 Ä‘iá»ƒm | 10 xe | 10 | haversine | 13.68 ms | 6.00 ms | 949.87 ms | 970.32 ms | Giáº£m 30.8% (503.68 km â†’ 348.56 km) |
| 200 Ä‘iá»ƒm | 15 xe | 15 | haversine | 31.99 ms | 9.55 ms | 1857.68 ms | 1900.25 ms | Giáº£m 33.7% (812.52 km â†’ 538.81 km) |
| 500 Ä‘iá»ƒm | 30 xe | 30 | haversine | 211.41 ms | 24.65 ms | 4935.47 ms | 5174.04 ms | Giáº£m 31.4% (1439.14 km â†’ 987.35 km) |

---

# Káº¿t quáº£ Ä‘o thá»±c táº¿ Báº£ng 4.3 â€” Äá»™ trá»… Ä‘á»‹nh vá»‹ Real-time Socket.io vÃ  Redis
- **Thá»i gian Ä‘o:** 2026-12-11T05:45:48.414Z
- **Backend PID:** 17016 (12th Gen Intel(R) Core(TM) i5-12500H, 16 luá»“ng)

| Sá»‘ tÃ i xáº¿ giáº£ láº­p | Táº§n suáº¥t | CPU mÃ¡y chá»§ (Node.js) | RAM mÃ¡y chá»§ (Node.js) | Äá»™ trá»… trung bÃ¬nh E2E (ms) | P95 (ms) | Tá»· lá»‡ máº¥t gÃ³i |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 50 TÃ i xáº¿ | 3 giÃ¢y / láº§n | 0.26% | 104 MB | 11.2 ms | 18.78 ms | 0% (200/200) |
| 100 TÃ i xáº¿ | 3 giÃ¢y / láº§n | 0.27% | 105.2 MB | 15.27 ms | 58.2 ms | 0% (400/400) |
| 500 TÃ i xáº¿ | 3 giÃ¢y / láº§n | 0.33% | 124.3 MB | 15.12 ms | 22.35 ms | 0% (2000/2000) |
| 1000 TÃ i xáº¿ | 3 giÃ¢y / láº§n | 0.69% | 140.5 MB | 23.07 ms | 51.61 ms | 0% (4000/4000) |

---

# Káº¿t quáº£ Ä‘o thá»±c táº¿ Báº£ng 4.4 â€” Hiá»‡u nÄƒng vÃ  Äá»™ chÃ­nh xÃ¡c Trá»£ lÃ½ AI
- **Thá»i gian Ä‘o:** 2026-12-11T05:55:03.613Z
- **Model LLM:** `nvidia/nemotron-3.5-super-vl-120b-a12b`
- **Sá»‘ lÆ°á»£t Ä‘o / ká»‹ch báº£n:** 3

| Ká»‹ch báº£n há»™i thoáº¡i | Loáº¡i tÃ¡c vá»¥ | RAG (ms) | Tool / CSDL (ms) | Suy luáº­n LLM (ms) | Tá»•ng pháº£n há»“i (ms) | Tá»· lá»‡ chÃ­nh xÃ¡c |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| 1. Tra cá»©u hÃ nh trÃ¬nh Ä‘Æ¡n hÃ ng (track_order) | Data Read Tool | 2885.2 ms | 24.5 ms | 3899.4 ms | 6879.3 ms | 100.0% (3/3) |
| 2. Liá»‡t kÃª danh sÃ¡ch Ä‘Æ¡n gáº§n Ä‘Ã¢y (get_customer_orders) | Data Read Tool | 3108.3 ms | 13.6 ms | 4124.0 ms | 7306.1 ms | 100.0% (3/3) |
| 3. Æ¯á»›c tÃ­nh cÆ°á»›c phÃ­ váº­n chuyá»ƒn (estimate_shipping_fee) | Data Read Tool | 2723.9 ms | 10.0 ms | 4881.1 ms | 7678.2 ms | 100.0% (3/3) |
| 4. Há»§y Ä‘Æ¡n hÃ ng táº¡o tháº» xÃ¡c nháº­n (cancel_order) | Action Tool (Token Redis) | 2510.5 ms | 10.0 ms | 4483.0 ms | 7064.7 ms | 100.0% (3/3) |
| 5. Äáº·t Ä‘Æ¡n hÃ ng má»›i qua há»™i thoáº¡i (create_draft_order) | Action Tool (TÃ­nh cÆ°á»›c) | 1838.2 ms | 460.6 ms | 8817.0 ms | 11183.6 ms | 100.0% (3/3) |
| 6. Tra cá»©u chÃ­nh sÃ¡ch bá»“i thÆ°á»ng (RAG KhÃ¡ch hÃ ng) | Semantic Vector Search | 2008.1 ms | - | 4463.0 ms | 6516.1 ms | 100.0% (3/3) |
| 7. HÆ°á»›ng dáº«n sá»± cá»‘ tÃ i xáº¿ (RAG TÃ i xáº¿) | Semantic Vector Search | 10793.3 ms | 12.6 ms | 7772.0 ms | 18634.0 ms | 100.0% (3/3) |
| 8. GiÃ¡m Ä‘á»‹nh kiá»‡n hÃ ng hÆ° há»ng qua áº£nh | Multimodal Vision + RAG | 7406.7 ms | - | 487.8 ms | 7922.5 ms | 0.0% (0/3) |
| **Trung bÃ¬nh toÃ n há»‡ thá»‘ng** | **8 ká»‹ch báº£n** | **4159.3 ms** | **66.4 ms** | **4865.9 ms** | **9148.1 ms** | **87.5% (21/24)** |
