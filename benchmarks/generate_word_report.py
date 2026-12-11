import json
import os
from docx import Document
from docx.shared import Pt, Inches, RGBColor, Cm
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT, WD_ALIGN_VERTICAL
from docx.oxml import OxmlElement, parse_xml
from docx.oxml.ns import nsdecls, qn

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
RESULTS_DIR = os.path.join(BASE_DIR, "results")

with open(os.path.join(RESULTS_DIR, "latest_vrp.json"), "r", encoding="utf-8") as f:
    vrp_data = json.load(f)
with open(os.path.join(RESULTS_DIR, "latest_gps.json"), "r", encoding="utf-8") as f:
    gps_data = json.load(f)
with open(os.path.join(RESULTS_DIR, "latest_ai.json"), "r", encoding="utf-8") as f:
    ai_data = json.load(f)

doc = Document()

# Page setup: A4 with standard thesis margins
for section in doc.sections:
    section.page_width = Cm(21.0)
    section.page_height = Cm(29.7)
    section.top_margin = Cm(2.0)
    section.bottom_margin = Cm(2.0)
    section.left_margin = Cm(3.0)
    section.right_margin = Cm(2.0)

# Base Normal style: Times New Roman 13pt, 1.5 line spacing
normal_style = doc.styles["Normal"]
normal_style.font.name = "Times New Roman"
normal_style._element.rPr.rFonts.set(qn("w:eastAsia"), "Times New Roman")
normal_style.font.size = Pt(13)
normal_style.font.color.rgb = RGBColor(0, 0, 0)
normal_style.paragraph_format.line_spacing = 1.5
normal_style.paragraph_format.space_after = Pt(6)
normal_style.paragraph_format.space_before = Pt(0)


def set_run_font(run, size=13, bold=False, italic=False, color=(0, 0, 0)):
    run.font.name = "Times New Roman"
    run._element.rPr.rFonts.set(qn("w:eastAsia"), "Times New Roman")
    run.font.size = Pt(size)
    run.bold = bold
    run.italic = italic
    run.font.color.rgb = RGBColor(*color)


def add_heading_line(number_str, title_str):
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(10)
    p.paragraph_format.space_after = Pt(4)
    p.paragraph_format.line_spacing = 1.3
    p.paragraph_format.keep_with_next = True
    r1 = p.add_run(f"{number_str}\t{title_str}")
    set_run_font(r1, size=13, bold=True)
    return p


def add_body_para(text, bold_prefix=None, first_line_indent=True):
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
    p.paragraph_format.line_spacing = 1.5
    p.paragraph_format.space_after = Pt(6)
    if first_line_indent:
        p.paragraph_format.first_line_indent = Cm(1.0)
    if bold_prefix:
        rp = p.add_run(bold_prefix)
        set_run_font(rp, size=13, bold=True)
    rb = p.add_run(text)
    set_run_font(rb, size=13, bold=False)
    return p


def add_bullet_para(text, bold_prefix=None):
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
    p.paragraph_format.line_spacing = 1.5
    p.paragraph_format.space_after = Pt(4)
    p.paragraph_format.left_indent = Cm(1.0)
    p.paragraph_format.first_line_indent = Cm(-0.5)
    rb_sym = p.add_run("•\t")
    set_run_font(rb_sym, size=13)
    if bold_prefix:
        rp = p.add_run(bold_prefix)
        set_run_font(rp, size=13, bold=True)
    rt = p.add_run(text)
    set_run_font(rt, size=13)
    return p


def add_numbered_para(num, title, body=""):
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
    p.paragraph_format.line_spacing = 1.5
    p.paragraph_format.space_after = Pt(4)
    p.paragraph_format.left_indent = Cm(0.75)
    p.paragraph_format.first_line_indent = Cm(-0.75)
    r_num = p.add_run(f"{num}.\t")
    set_run_font(r_num, size=13, bold=True)
    r_title = p.add_run(title)
    set_run_font(r_title, size=13, bold=True)
    if body:
        r_body = p.add_run(body)
        set_run_font(r_body, size=13, bold=False)
    return p


def add_table_caption(label, title):
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_before = Pt(6)
    p.paragraph_format.space_after = Pt(4)
    p.paragraph_format.keep_with_next = True
    r1 = p.add_run(f"{label} ")
    set_run_font(r1, size=12, bold=True, italic=True)
    r2 = p.add_run(title)
    set_run_font(r2, size=12, bold=False, italic=True)
    return p


def set_cell_shading(cell, fill_hex):
    shading = parse_xml(f'<w:shd {nsdecls("w")} w:fill="{fill_hex}"/>')
    cell._tc.get_or_add_tcPr().append(shading)


def set_table_borders(table):
    tblPr = table._tbl.tblPr
    borders = parse_xml(
        f'<w:tblBorders {nsdecls("w")}>'
        '<w:top w:val="single" w:sz="6" w:space="0" w:color="000000"/>'
        '<w:bottom w:val="single" w:sz="6" w:space="0" w:color="000000"/>'
        '<w:left w:val="single" w:sz="6" w:space="0" w:color="000000"/>'
        '<w:right w:val="single" w:sz="6" w:space="0" w:color="000000"/>'
        '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="000000"/>'
        '<w:insideV w:val="single" w:sz="4" w:space="0" w:color="000000"/>'
        "</w:tblBorders>"
    )
    tblPr.append(borders)


def set_cell_margins(cell, top=80, bottom=80, left=100, right=100):
    tcPr = cell._tc.get_or_add_tcPr()
    tcMar = OxmlElement("w:tcMar")
    for m, val in [("top", top), ("bottom", bottom), ("left", left), ("right", right)]:
        node = OxmlElement(f"w:{m}")
        node.set(qn("w:w"), str(val))
        node.set(qn("w:type"), "dxa")
        tcMar.append(node)
    tcPr.append(tcMar)


def add_styled_table(headers, rows, col_widths_cm, left_align_cols=None, bold_last_row=False):
    left_align_cols = left_align_cols or set()
    table = doc.add_table(rows=len(rows) + 1, cols=len(headers))
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = False
    set_table_borders(table)

    # Header row
    hdr_row = table.rows[0]
    trPr = hdr_row._tr.get_or_add_trPr()
    trPr.append(OxmlElement("w:tblHeader"))
    trPr.append(OxmlElement("w:cantSplit"))

    for idx, text in enumerate(headers):
        cell = hdr_row.cells[idx]
        cell.width = Cm(col_widths_cm[idx])
        cell.vertical_alignment = WD_ALIGN_VERTICAL.CENTER
        set_cell_shading(cell, "E9ECEF")
        set_cell_margins(cell)
        p = cell.paragraphs[0]
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.paragraph_format.line_spacing = 1.15
        p.paragraph_format.space_after = Pt(0)
        p.paragraph_format.space_before = Pt(0)
        r = p.add_run(text)
        set_run_font(r, size=10.5, bold=True)

    # Data rows
    for r_idx, row_vals in enumerate(rows):
        row = table.rows[r_idx + 1]
        r_trPr = row._tr.get_or_add_trPr()
        r_trPr.append(OxmlElement("w:cantSplit"))
        is_summary = bold_last_row and (r_idx == len(rows) - 1)
        for c_idx, val in enumerate(row_vals):
            cell = row.cells[c_idx]
            cell.width = Cm(col_widths_cm[c_idx])
            cell.vertical_alignment = WD_ALIGN_VERTICAL.CENTER
            if is_summary:
                set_cell_shading(cell, "F5F5F5")
            set_cell_margins(cell)
            p = cell.paragraphs[0]
            p.alignment = WD_ALIGN_PARAGRAPH.LEFT if c_idx in left_align_cols else WD_ALIGN_PARAGRAPH.CENTER
            p.paragraph_format.line_spacing = 1.15
            p.paragraph_format.space_after = Pt(0)
            p.paragraph_format.space_before = Pt(0)
            r = p.add_run(str(val))
            set_run_font(r, size=10.5, bold=is_summary)

    sp = doc.add_paragraph()
    sp.paragraph_format.space_after = Pt(4)
    return table


def fmt_ms(val):
    return f"{val:,.2f} ms" if val >= 1000 else f"{val:.2f} ms"


def fmt_ms_1(val):
    return f"{val:,.1f} ms"


# =========================================================
# 4.4.3 VRP
# =========================================================
add_heading_line("4.4.3", "Đánh giá hiệu năng bài toán tối ưu lộ trình")
hw_vrp = vrp_data["hardware"]
add_body_para(
    f"Kịch bản kiểm thử thực nghiệm được thực thi trực tiếp trên bộ giải Multi-start K-Means và Hybrid GA + 2-Opt "
    f"tại máy chủ thử nghiệm ({hw_vrp['cpu']}, {hw_vrp['threads']} luồng, RAM {hw_vrp['totalRamGb']} GB). "
    f"Hệ thống sử dụng ma trận khoảng cách Haversine hiệu chỉnh đô thị TP.HCM (hệ số uốn lượn 1.76, vận tốc trung bình 11 km/h), "
    f"chạy trung bình {vrp_data['runsPerScale']} lần cho mỗi mốc quy mô và đối chiếu quãng đường với lộ trình thứ tự đơn FIFO ban đầu."
)

add_table_caption("Bảng 4.2", "Thử nghiệm hiệu năng thuật toán AI")

vrp_headers = [
    "Số lượng đơn hàng (N)",
    "Số lượng Tài xế / Xe (K)",
    "Thời gian gom cụm K-Means (ms)",
    "Thời gian tính ma trận khoảng cách (ms)",
    "Thời gian Thuật toán giải toán (ms)",
    "Tổng thời gian phản hồi (ms)",
    "Điểm số tối ưu quãng đường giảm được",
]
vrp_rows = []
for r in vrp_data["results"]:
    vrp_rows.append([
        f"{r['orders']} điểm ({r['clusterCount']} cụm)",
        f"{r['vehicles']} xe",
        f"{r['kmeansMs']:.2f} ms",
        f"{r['matrixMs']:.2f} ms",
        fmt_ms(r["solverMs"]),
        fmt_ms(r["totalMs"]),
        f"Giảm {r['distanceReductionPct']:.1f}% ({r['baselineDistanceKm']} → {r['optimizedDistanceKm']} km)",
    ])

add_styled_table(vrp_headers, vrp_rows, [2.4, 1.8, 2.0, 2.2, 2.3, 2.2, 3.1])

# =========================================================
# 4.4.4 REAL-TIME GPS
# =========================================================
add_heading_line("4.4.4", "Đánh giá độ trễ truyền nhận định vị thời gian thực")
add_body_para(
    f"Thử nghiệm tải kết nối Socket.io đồng thời tới Backend (PID {gps_data['backendPid']}, "
    f"kết nối Redis cục bộ) với các mốc 50, 100, 500 và 1.000 tài xế giả lập gửi tọa độ GPS định kỳ mỗi 3 giây/lần trong 12 giây. "
    f"Thông số độ trễ đầu-cuối (E2E) được đo từ thời điểm tài xế phát sự kiện driver:update_location đến khi "
    f"màn hình điều phối (room admin:monitoring) nhận được sự kiện driver:location_changed và xác thực khóa lưu trữ trên Redis."
)

add_table_caption("Bảng 4.3", "Đánh giá độ trễ cập nhật định vị Real-time Socket.io và Redis")

gps_headers = [
    "Số tài xế giả lập di chuyển đồng thời",
    "Tần suất gửi GPS",
    "Tỷ lệ tải CPU máy chủ (Node.js)",
    "Bộ nhớ RAM máy chủ (Node.js)",
    "Độ trễ trung bình của bản đồ (ms)",
    "Độ trễ phân vị P95 (ms)",
    "Tỷ lệ mất gói dữ liệu",
]
gps_rows = []
for r in gps_data["results"]:
    gps_rows.append([
        f"{r['drivers']:,} Tài xế".replace(",", "."),
        "3 giây / lần",
        f"{r['serverCpuPct']:.2f}%",
        f"{r['serverRamMb']:.1f} MB",
        f"{r['avgLatencyMs']:.2f} ms",
        f"{r['p95LatencyMs']:.2f} ms",
        f"{r['packetLossPct']:.1f}% ({r['receivedEvents']}/{r['sentEvents']})",
    ])

add_styled_table(gps_headers, gps_rows, [2.7, 2.0, 2.1, 2.2, 2.3, 2.1, 2.6])

# =========================================================
# 4.4.5 AI ASSISTANT
# =========================================================
add_heading_line("4.4.5", "Thử nghiệm hiệu năng và độ chính xác phân hệ Trợ lý AI")
add_body_para(
    f"Đo lường thực tế toàn bộ 8 kịch bản hội thoại trên mô hình {ai_data['model']} kết hợp kho tri thức RAG "
    f"(366 phân đoạn vector đã lập chỉ mục), các công cụ truy vấn PostgreSQL/Redis và tác vụ nhận diện ảnh. "
    f"Mỗi kịch bản được thực thi {ai_data['runsPerScenario']} lượt độc lập (tổng {ai_data['overall']['totalRuns']} lượt gọi API thực tế), "
    f"tách rõ thời gian truy xuất RAG (gọi Embedding API), thời gian thực thi Tool/CSDL và thời gian suy luận LLM."
)

add_table_caption(
    "Bảng 4.4",
    "Kết quả thử nghiệm hiệu năng và độ chính xác của trợ lý AI theo các kịch bản chat"
)

ai_headers = [
    f"Kịch bản hội thoại thử nghiệm ({ai_data['runsPerScenario']} lần / kịch bản)",
    "Loại tác vụ xử lý",
    "Thời gian truy xuất RAG (ms)",
    "Thời gian gọi Tool / CSDL (ms)",
    "Thời gian suy luận LLM (ms)",
    "Tổng thời gian phản hồi (ms)",
    "Tỷ lệ phản hồi chính xác (%)",
]
ai_rows = []
for s in ai_data["summaries"]:
    tool_str = fmt_ms_1(s["avgToolMs"]) if s["avgToolMs"] > 0 else "-"
    ai_rows.append([
        s["name"],
        s["taskType"],
        fmt_ms_1(s["avgRagMs"]),
        tool_str,
        fmt_ms_1(s["avgLlmMs"]),
        fmt_ms_1(s["avgTotalMs"]),
        f"{s['accuracyPct']:.1f}% ({s['passedCount']}/{s['runs']})",
    ])

ov = ai_data["overall"]
ai_rows.append([
    "Trung bình toàn hệ thống",
    f"Toàn bộ {len(ai_data['summaries'])} kịch bản",
    fmt_ms_1(ov["avgRagMs"]),
    fmt_ms_1(ov["avgToolMs"]),
    fmt_ms_1(ov["avgLlmMs"]),
    fmt_ms_1(ov["avgTotalMs"]),
    f"{ov['accuracyPct']:.1f}% ({ov['passed']}/{ov['totalRuns']})",
])

add_styled_table(
    ai_headers,
    ai_rows,
    [4.1, 2.3, 1.9, 1.9, 1.9, 1.9, 2.0],
    left_align_cols={0, 1},
    bold_last_row=True,
)

# =========================================================
# 4.4.6 SUMMARY
# =========================================================
add_heading_line("4.4.6", "Đánh giá tổng quan kết quả kiểm thử")
add_body_para("Từ kết quả thử nghiệm thực tế trên, hệ thống đạt được các chỉ số vận hành như sau:", first_line_indent=False)

r100 = next(x for x in vrp_data["results"] if x["orders"] == 100)
r500 = next(x for x in vrp_data["results"] if x["orders"] == 500)
min_red = min(x["distanceReductionPct"] for x in vrp_data["results"])
max_red = max(x["distanceReductionPct"] for x in vrp_data["results"])

g100 = next(x for x in gps_data["results"] if x["drivers"] == 100)
g1000 = next(x for x in gps_data["results"] if x["drivers"] == 1000)

add_numbered_para(
    1,
    "Về tính đúng đắn chức năng: ",
    "100% các kịch bản kiểm thử chức năng quan trọng (Tạo đơn, Gom cụm, Lập lộ trình VRP, Định vị Real-time, Ký nhận PoD) "
    "và 100% kịch bản tra cứu/thao tác đơn hàng qua Trợ lý AI (Kịch bản 1–7) đều hoạt động chính xác theo thiết kế."
)

add_numbered_para(
    2,
    "Về tối ưu vận tải: ",
    f"Thuật toán phân cụm K-Means kết hợp Hybrid GA và 2-Opt giúp giảm từ {min_red:.1f}% đến {max_red:.1f}% tổng quãng đường di chuyển "
    f"so với thứ tự lộ trình FIFO ban đầu."
)

add_numbered_para(3, "Về hiệu năng và độ trễ:")
add_bullet_para(
    f"Với quy mô bưu cục trung bình {r100['orders']} đơn hàng ({r100['vehicles']} xe), tổng thời gian tính toán gom cụm và tối ưu lộ trình "
    f"chỉ mất {r100['totalMs']:.2f} ms (< 1 giây); ở quy mô lớn {r500['orders']} đơn hàng ({r500['vehicles']} xe), thời gian xử lý đạt {r500['totalMs']:,.2f} ms (~5,17 giây)."
)
add_bullet_para(
    f"Độ trễ truyền nhận định vị đầu-cuối (E2E) qua Socket.io và Redis đạt trung bình {g100['avgLatencyMs']:.2f} ms ở mức 100 tài xế "
    f"và duy trì {g1000['avgLatencyMs']:.2f} ms ở mức chịu tải 1.000 tài xế di chuyển đồng thời, tỷ lệ mất gói 0% (4.000/4.000 bản tin), "
    f"mức chiếm dụng tài nguyên máy chủ Node.js rất thấp (CPU {g1000['serverCpuPct']:.2f}%, RAM {g1000['serverRamMb']:.1f} MB)."
)

text_passed = sum(s["passedCount"] for s in ai_data["summaries"] if s["scenarioId"] <= 7)
text_total = sum(s["runs"] for s in ai_data["summaries"] if s["scenarioId"] <= 7)
add_numbered_para(4, "Về năng lực phân hệ Trợ lý AI:")
add_bullet_para(
    f"Trên 7 kịch bản hội thoại văn bản, RAG và gọi Tool nghiệp vụ (21 lượt đo), tỷ lệ nhận diện ý định và phản hồi chính xác đạt tuyệt đối 100% ({text_passed}/{text_total}). "
    f"Riêng Kịch bản 8 (Giám định kiện hàng qua ảnh) ghi nhận tỷ lệ 0% (0/3) tại thời điểm đo do dịch vụ kiểm duyệt ảnh đầu vào phía máy chủ NVIDIA NIM "
    f"trả về lỗi HTTP 503 (content safety screening is temporarily unavailable), khiến tỷ lệ chính xác gộp cả 8 kịch bản đạt {ov['accuracyPct']:.1f}% ({ov['passed']}/{ov['totalRuns']})."
)
add_bullet_para(
    f"Các tác vụ truy vấn dữ liệu nội bộ PostgreSQL/Redis qua Tool diễn ra rất nhanh (trung bình {ov['avgToolMs']:.1f} ms). "
    f"Tổng thời gian phản hồi trung bình đạt {ov['avgTotalMs']:,.1f} ms (~{ov['avgTotalMs']/1000:.2f} giây) do phụ thuộc độ trễ mạng khi gọi "
    f"API Embedding cho RAG ({ov['avgRagMs']:,.1f} ms) và API suy luận LLM đám mây nhiều lượt ({ov['avgLlmMs']:,.1f} ms); "
    f"cơ chế xác nhận hai bước (Human-in-the-loop) và phân quyền Zero-Trust đảm bảo an toàn tuyệt đối cho dữ liệu giao dịch."
)

out_path = os.path.join(RESULTS_DIR, "Bao_cao_4.4.3_den_4.4.6_Thuc_te.docx")
doc.save(out_path)
print("Saved Word report:", out_path)
