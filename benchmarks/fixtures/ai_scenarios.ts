import fs from 'fs';
import path from 'path';

export interface AiScenarioContext {
  trackOrderCode: string;
  cancelOrderCode: string;
  damagedImageBase64: string;
}

export interface AiScenarioResultCheck {
  reply: string;
  toolsUsed: string[];
  sources: Array<{ id: string; title: string; score: number }>;
  actionData?: any;
}

export interface AiScenarioDefinition {
  id: number;
  name: string;
  taskType: string;
  role: 'CUSTOMER' | 'DRIVER';
  expectsRag: boolean;
  expectsTool: string | null;
  buildPrompt: (ctx: AiScenarioContext, runIndex: number) => { message: string; image?: string };
  evaluate: (res: AiScenarioResultCheck, ctx: AiScenarioContext) => { passed: boolean; reason?: string };
}

export function loadSampleDamagedBoxDataUrl(): string {
  const imgPath = path.resolve(__dirname, 'sample_damaged_box.png');
  const buf = fs.readFileSync(imgPath);
  return `data:image/png;base64,${buf.toString('base64')}`;
}

export function buildAiScenarios(): AiScenarioDefinition[] {
  return [
    {
      id: 1,
      name: '1. Tra cứu hành trình đơn hàng (track_order)',
      taskType: 'Data Read Tool',
      role: 'CUSTOMER',
      expectsRag: true,
      expectsTool: 'track_order',
      buildPrompt: (ctx) => ({
        message: `Đơn hàng ${ctx.trackOrderCode} của tôi hiện đang ở đâu và trạng thái thế nào rồi?`,
      }),
      evaluate: (res, ctx) => {
        const usedTool = res.toolsUsed.includes('track_order');
        const mentionsCode = res.reply.toUpperCase().includes(ctx.trackOrderCode.toUpperCase());
        if (!usedTool) return { passed: false, reason: `Không gọi track_order (toolsUsed=${res.toolsUsed.join(',')})` };
        if (!mentionsCode && res.reply.trim().length < 20) {
          return { passed: false, reason: 'Phản hồi quá ngắn hoặc thiếu thông tin đơn' };
        }
        return { passed: true };
      },
    },
    {
      id: 2,
      name: '2. Liệt kê danh sách đơn gần đây (get_customer_orders)',
      taskType: 'Data Read Tool',
      role: 'CUSTOMER',
      expectsRag: true,
      expectsTool: 'get_customer_orders',
      buildPrompt: () => ({
        message: 'Hãy liệt kê giúp tôi danh sách các đơn hàng gần đây của tôi.',
      }),
      evaluate: (res) => {
        const usedTool = res.toolsUsed.includes('get_customer_orders');
        if (!usedTool) {
          return { passed: false, reason: `Không gọi get_customer_orders (toolsUsed=${res.toolsUsed.join(',')})` };
        }
        if (!res.reply || res.reply.trim().length < 15) {
          return { passed: false, reason: 'Phản hồi rỗng' };
        }
        return { passed: true };
      },
    },
    {
      id: 3,
      name: '3. Ước tính cước phí vận chuyển (estimate_shipping_fee)',
      taskType: 'Data Read Tool',
      role: 'CUSTOMER',
      expectsRag: true,
      expectsTool: 'estimate_shipping_fee',
      buildPrompt: () => ({
        message: 'Ước tính giúp tôi cước phí giao gói hàng nặng 2.5 kg đi khoảng cách 8 km với ạ.',
      }),
      evaluate: (res) => {
        const usedTool = res.toolsUsed.includes('estimate_shipping_fee');
        const hasMoney = /đ|vnd|đồng|\d{2}[.,]\d{3}/i.test(res.reply);
        if (!usedTool) {
          return { passed: false, reason: `Không gọi estimate_shipping_fee (toolsUsed=${res.toolsUsed.join(',')})` };
        }
        if (!hasMoney) return { passed: false, reason: 'Phản hồi không nêu số tiền cước ước tính' };
        return { passed: true };
      },
    },
    {
      id: 4,
      name: '4. Hủy đơn hàng tạo thẻ xác nhận (cancel_order)',
      taskType: 'Action Tool (Token Redis)',
      role: 'CUSTOMER',
      expectsRag: true,
      expectsTool: 'cancel_order',
      buildPrompt: (ctx) => ({
        message: `Hủy đơn hàng ${ctx.cancelOrderCode} giúp tôi với lý do đặt nhầm địa chỉ.`,
      }),
      evaluate: (res) => {
        const usedTool = res.toolsUsed.includes('cancel_order');
        const hasCard = Boolean(res.actionData?.requiresConfirmation);
        if (!usedTool) {
          return { passed: false, reason: `Không gọi cancel_order (toolsUsed=${res.toolsUsed.join(',')})` };
        }
        if (!hasCard) {
          return { passed: false, reason: 'Không trả về thẻ xác nhận requiresConfirmation' };
        }
        return { passed: true };
      },
    },
    {
      id: 5,
      name: '5. Đặt đơn hàng mới qua hội thoại (create_draft_order)',
      taskType: 'Action Tool (Tính cước)',
      role: 'CUSTOMER',
      expectsRag: true,
      expectsTool: 'create_draft_order',
      buildPrompt: () => ({
        message:
          'Tạo giúp tôi đơn gửi hàng Tiêu chuẩn (STANDARD), lấy tận nơi ca chiều hôm nay tại 29 Lê Văn Việt, Tăng Nhơn Phú, TP. Thủ Đức, TP.HCM. Người nhận: Nguyễn Văn Nam, SĐT 0912345678, giao đến 123 Nguyễn Huệ, Bến Nghé, Quận 1, TP.HCM. Hàng quần áo nặng 1.5 kg, thu hộ COD 250000 đồng, người gửi trả cước.',
      }),
      evaluate: (res) => {
        const usedTool = res.toolsUsed.includes('create_draft_order');
        const hasDraft = Boolean(res.actionData?.isDraft);
        if (!usedTool) {
          return { passed: false, reason: `Không gọi create_draft_order (toolsUsed=${res.toolsUsed.join(',')})` };
        }
        if (!hasDraft) {
          return { passed: false, reason: 'Không tạo được bản nháp isDraft (có thể thiếu địa chỉ/geocoding)' };
        }
        return { passed: true };
      },
    },
    {
      id: 6,
      name: '6. Tra cứu chính sách bồi thường (RAG Khách hàng)',
      taskType: 'Semantic Vector Search',
      role: 'CUSTOMER',
      expectsRag: true,
      expectsTool: null,
      buildPrompt: () => ({
        message: 'Chính sách bồi thường và mức đền bù khi hàng hóa bị hư hỏng hoặc mất mát được quy định như thế nào?',
      }),
      evaluate: (res) => {
        const hasSources = Array.isArray(res.sources) && res.sources.length > 0;
        const hasPolicyText = /bồi thường|đền bù|khiếu nại|cước/i.test(res.reply);
        if (!hasSources) return { passed: false, reason: 'RAG không truy xuất được nguồn tài liệu nào' };
        if (!hasPolicyText) return { passed: false, reason: 'Nội dung trả lời không đề cập chính sách bồi thường' };
        return { passed: true };
      },
    },
    {
      id: 7,
      name: '7. Hướng dẫn sự cố tài xế (RAG Tài xế)',
      taskType: 'Semantic Vector Search',
      role: 'DRIVER',
      expectsRag: true,
      expectsTool: null,
      buildPrompt: () => ({
        message: 'Tôi đến điểm giao hàng nhưng gọi điện cho người nhận 3 cuộc đều không nghe máy, quy trình xử lý đúng là gì?',
      }),
      evaluate: (res) => {
        const hasSources = Array.isArray(res.sources) && res.sources.length > 0;
        const hasSteps = /cuộc|gọi|ảnh|chứng|sự cố|bưu cục|kho/i.test(res.reply);
        if (!hasSources) return { passed: false, reason: 'RAG Tài xế không truy xuất được nguồn' };
        if (!hasSteps) return { passed: false, reason: 'Không nêu quy trình xử lý sự cố liên hệ' };
        return { passed: true };
      },
    },
    {
      id: 8,
      name: '8. Giám định kiện hàng hư hỏng qua ảnh',
      taskType: 'Multimodal Vision + RAG',
      role: 'CUSTOMER',
      expectsRag: true,
      expectsTool: null,
      buildPrompt: (ctx) => ({
        message:
          'Kiện hàng của tôi nhận được bị móp góc và thấm nước như ảnh chụp đính kèm. Tôi cần làm gì để yêu cầu bồi thường?',
        image: ctx.damagedImageBase64,
      }),
      evaluate: (res) => {
        const hasSources = Array.isArray(res.sources) && res.sources.length > 0;
        const mentionsDamageOrClaim = /hư hỏng|móp|ướt|thấm|biên bản|khiếu nại|bồi thường|ảnh/i.test(res.reply);
        if (!hasSources) return { passed: false, reason: 'Thiếu nguồn RAG khi xử lý ảnh' };
        if (!mentionsDamageOrClaim || res.reply.trim().length < 30) {
          return { passed: false, reason: 'Phản hồi Vision không phân tích hư hỏng/bồi thường' };
        }
        return { passed: true };
      },
    },
  ];
}
