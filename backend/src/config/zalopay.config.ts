import dotenv from 'dotenv';
dotenv.config();

const DEFAULT_CALLBACK_URL = 'http://localhost:5000/api/v1/payments/zalopay/callback';

export const zalopayConfig = {
  get appId(): string {
    return process.env.ZALOPAY_APP_ID || '';
  },
  get key1(): string {
    return process.env.ZALOPAY_KEY1 || '';
  },
  get key2(): string {
    return process.env.ZALOPAY_KEY2 || '';
  },
  get endpoint(): string {
    return (process.env.ZALOPAY_ENDPOINT || 'https://sb-openapi.zalopay.vn').replace(/\/$/, '');
  },
  get callbackUrl(): string {
    return process.env.ZALOPAY_CALLBACK_URL?.trim() || DEFAULT_CALLBACK_URL;
  },
  get frontendUrl(): string {
    return (process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/$/, '');
  },
};

if (!zalopayConfig.appId || !zalopayConfig.key1 || !zalopayConfig.key2) {
  console.warn('⚠️ [ZaloPay] Cảnh báo: Chưa cấu hình đầy đủ ZALOPAY_APP_ID, ZALOPAY_KEY1 hoặc ZALOPAY_KEY2 trong file .env');
}

