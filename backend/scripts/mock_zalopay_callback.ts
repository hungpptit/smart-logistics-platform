import crypto from 'crypto';
import dotenv from 'dotenv';
import axios from 'axios';
import { PrismaClient } from '@prisma/client';

dotenv.config();

const prisma = new PrismaClient();

async function main() {
  const args = process.argv.slice(2);

  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    console.log(`
📖 HƯỚNG DẪN SỬ DỤNG SCRIPT MOCK CALLBACK ZALOPAY:
  npm run zalopay:mock-callback -- <appTransId> [amount] [options]

Các tham số:
  <appTransId>       : Mã giao dịch ZaloPay (bắt buộc, ví dụ: 261123_ZALOTEST_1234)
  [amount]           : Số tiền thanh toán (tùy chọn, mặc định lấy từ DB)
  --bad-mac          : Tạo chữ ký MAC sai để kiểm thử bảo mật
  --post             : Tự động gửi POST request tới http://localhost:5000/api/v1/payments/zalopay/callback

Ví dụ:
  npm run zalopay:mock-callback -- 261123_ZALOTEST_1234
  npm run zalopay:mock-callback -- 261123_ZALOTEST_1234 22000 --post
  npm run zalopay:mock-callback -- 261123_ZALOTEST_1234 --bad-mac --post
    `);
    process.exit(0);
  }

  const isBadMac = args.includes('--bad-mac');
  const shouldPost = args.includes('--post');

  // Lọc ra các tham số vị trí (không bắt đầu bằng --)
  const positionalArgs = args.filter((arg) => !arg.startsWith('--'));
  const appTransId = positionalArgs[0];

  if (!appTransId) {
    console.error('❌ Lỗi: Thiếu tham số <appTransId>!');
    process.exit(1);
  }

  const appId = process.env.ZALOPAY_APP_ID || '2553';
  const key2 = process.env.ZALOPAY_KEY2 || '';

  if (!key2) {
    console.error('❌ Lỗi: Chưa cấu hình ZALOPAY_KEY2 trong file .env');
    process.exit(1);
  }

  // Xác định số tiền
  let amount = 22000;
  if (positionalArgs[1] && !isNaN(Number(positionalArgs[1]))) {
    amount = Number(positionalArgs[1]);
  } else {
    // Tự động tìm trong DB nếu có kết nối
    try {
      const trans = await prisma.paymentTransaction.findFirst({
        where: { merchantTransCode: appTransId },
      });
      if (trans) {
        amount = Math.round(Number(trans.amount));
        console.log(`🔍 [DB Lookup] Tìm thấy giao dịch trong DB với số tiền: ${amount.toLocaleString()} VND (Status: ${trans.transactionStatus})`);
      }
    } catch (e) {
      // Bỏ qua lỗi DB nếu chưa chạy DB
    }
  }

  const zpTransId = Math.floor(240000000000 + Math.random() * 9000000000);
  const serverTime = Date.now();

  const payloadData = {
    app_id: Number(appId),
    app_trans_id: appTransId,
    app_time: serverTime - 5000,
    app_user: 'mock_sandbox_user',
    amount: Math.round(amount),
    embed_data: '{}',
    item: '[]',
    zp_trans_id: zpTransId,
    server_time: serverTime,
    channel: 38,
    merchant_user_id: 'mock_sandbox_user',
  };

  const dataStr = JSON.stringify(payloadData);
  let mac = crypto.createHmac('sha256', key2).update(dataStr).digest('hex');

  if (isBadMac) {
    mac = 'deadbeef' + mac.slice(8);
    console.log('⚠️ [Cảnh báo] Đang sử dụng MAC giả lập sai chữ ký (--bad-mac)!');
  }

  const requestBody = {
    data: dataStr,
    mac,
    type: 1,
  };

  console.log('\n=================== 📦 BODY JSON GỬI CHO WEBHOOK CALLBACK ===================');
  console.log(JSON.stringify(requestBody, null, 2));
  console.log('=============================================================================\n');

  if (shouldPost) {
    const baseUrl = process.env.API_BASE_URL || process.env.BACKEND_URL || 'http://localhost:5000';
    const callbackUrl = process.env.ZALOPAY_CALLBACK_URL?.includes('/v1/')
      ? process.env.ZALOPAY_CALLBACK_URL
      : `${baseUrl.replace(/\/$/, '')}/api/v1/payments/zalopay/callback`;
    console.log(`🚀 Đang tự động gửi HTTP POST tới: ${callbackUrl} ...`);
    try {
      const response = await axios.post(callbackUrl, requestBody, {
        headers: { 'Content-Type': 'application/json' },
        timeout: 5000,
      });
      console.log('✅ Kết quả phản hồi từ Server Backend:');
      console.log('   Status Code:', response.status);
      console.log('   Response Body:', response.data);
    } catch (error: any) {
      console.error('❌ Lỗi khi gửi request POST callback:', error.response?.data || error.message);
    }
  } else {
    console.log('👉 Bạn có thể copy toàn bộ JSON trên và dán vào Swagger UI tại endpoint:');
    console.log('   POST /api/v1/payments/zalopay/callback');
    console.log('👉 Hoặc thêm cờ --post để script tự động gửi trực tiếp:');
    console.log(`   npm run zalopay:mock-callback -- ${appTransId} --post\n`);
  }
}

main()
  .catch((e) => {
    console.error('❌ Lỗi thực thi script:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
