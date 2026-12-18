import QRCode from 'qrcode';

export interface BulkQrOrderItem {
  orderCode: string;
  receiverName?: string;
  deliveryAddressText?: string;
  service?: {
    serviceName?: string;
    serviceCode?: string;
  };
}

function drawTruncatedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number
) {
  let out = text;
  if (ctx.measureText(out).width <= maxWidth) {
    ctx.fillText(out, x, y);
    return;
  }
  while (out.length > 3 && ctx.measureText(`${out}...`).width > maxWidth) {
    out = out.slice(0, -1);
  }
  ctx.fillText(`${out}...`, x, y);
}

/**
 * Kết xuất danh sách đơn hàng thành 1 ảnh PNG dạng lưới (3 cột) gồm mã QR + mã đơn + người nhận
 * để khách hàng gửi qua Zalo hoặc in ra cắt dán lên kiện hàng khi test.
 */
export async function downloadBulkOrderQrSheet(orders: BulkQrOrderItem[]): Promise<void> {
  if (!orders || orders.length === 0) return;

  const cols = Math.min(3, orders.length);
  const rows = Math.ceil(orders.length / cols);

  const padding = 28;
  const headerHeight = 64;
  const gap = 20;
  const cardW = 320;
  const cardH = 360;
  const qrSize = 230;

  const canvasW = padding * 2 + cols * cardW + (cols - 1) * gap;
  const canvasH = padding * 2 + headerHeight + rows * cardH + (rows - 1) * gap;

  const canvas = document.createElement('canvas');
  canvas.width = canvasW;
  canvas.height = canvasH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Không thể khởi tạo canvas để tạo ảnh QR.');

  // Nền trắng sạch để in/gửi Zalo rõ nét
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvasW, canvasH);

  // Header
  ctx.fillStyle = '#991B1B';
  ctx.font = 'bold 22px system-ui, -apple-system, Segoe UI, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(`MÃ QR ĐƠN HÀNG TEST (${orders.length} ĐƠN)`, padding, padding + 24);

  ctx.fillStyle = '#64748B';
  ctx.font = '13px system-ui, -apple-system, Segoe UI, sans-serif';
  const nowStr = new Date().toLocaleString('vi-VN');
  ctx.fillText(`Xuất lúc ${nowStr} • Cắt theo viền nét đứt để dán lên bưu kiện`, padding, padding + 46);

  for (let i = 0; i < orders.length; i++) {
    const order = orders[i];
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = padding + col * (cardW + gap);
    const y = padding + headerHeight + row * (cardH + gap);

    // Viền nét đứt để cắt dán
    ctx.save();
    ctx.strokeStyle = '#94A3B8';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(x, y, cardW, cardH);
    ctx.restore();

    // Render QR vào canvas tạm
    const qrCanvas = document.createElement('canvas');
    await QRCode.toCanvas(qrCanvas, order.orderCode, {
      width: qrSize,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#000000',
        light: '#FFFFFF',
      },
    });

    const qrX = x + Math.round((cardW - qrSize) / 2);
    const qrY = y + 18;
    ctx.drawImage(qrCanvas, qrX, qrY, qrSize, qrSize);

    // Mã đơn hàng in đậm dưới QR
    ctx.fillStyle = '#0F172A';
    ctx.font = 'bold 20px Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(order.orderCode, x + cardW / 2, qrY + qrSize + 28);

    // Tên người nhận + gói dịch vụ
    ctx.fillStyle = '#334155';
    ctx.font = 'bold 13px system-ui, -apple-system, Segoe UI, sans-serif';
    const receiverLine = [order.receiverName, order.service?.serviceName].filter(Boolean).join(' • ');
    if (receiverLine) {
      drawTruncatedText(ctx, receiverLine, x + cardW / 2, qrY + qrSize + 52, cardW - 24);
    }

    // Địa chỉ nhận rút gọn
    if (order.deliveryAddressText) {
      ctx.fillStyle = '#64748B';
      ctx.font = '12px system-ui, -apple-system, Segoe UI, sans-serif';
      drawTruncatedText(ctx, order.deliveryAddressText, x + cardW / 2, qrY + qrSize + 74, cardW - 24);
    }
  }

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Không thể xuất file ảnh PNG.');

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  a.href = url;
  a.download = `QR_DonHang_${orders.length}don_${stamp}.png`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
