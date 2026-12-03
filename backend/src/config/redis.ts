import { createClient } from 'redis';
import { env } from './env';
import { sanitizeLogMessage } from '../utils/mask.util';

const { host, port, password } = env.redis;
const auth = password ? `:${encodeURIComponent(password)}@` : '';

export const redis = createClient({
  url: `redis://${auth}${host}:${port}`,
  socket: {
    connectTimeout: 5000,
    // Back off up to 5s between reconnect attempts instead of hammering the server.
    reconnectStrategy: (retries) => Math.min(retries * 200, 5000),
  },
});

let lastErrorLog = 0;
redis.on('error', (err) => {
  // Throttle: a down Redis would otherwise flood the console on every retry.
  const now = Date.now();
  if (now - lastErrorLog < 10_000) return;
  lastErrorLog = now;
  console.error('Redis Client Error:', sanitizeLogMessage(err?.message || String(err)));
});

export const connectRedis = async (): Promise<void> => {
  if (redis.isOpen) return;
  try {
    // Do not block server startup forever if Redis is unreachable.
    await Promise.race([
      redis.connect(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Redis connect timeout')), 8000)),
    ]);
    console.log(`✅ Connected to Redis at ${host}:${port}`);
  } catch (error: any) {
    console.error('❌ Redis connection error:', sanitizeLogMessage(error?.message || String(error)));
  }
};
