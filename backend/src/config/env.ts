/**
 * Centralised environment configuration.
 *
 * This module MUST be the first import of the application entry point:
 * ES imports are hoisted, so calling `dotenv.config()` inside `index.ts`
 * runs only after every other module has already read `process.env`.
 * Modules that capture env values at import time (Redis client, RabbitMQ
 * worker, Socket.IO gateway) would otherwise silently fall back to defaults.
 */
import dotenv from 'dotenv';

dotenv.config();

const DEV_JWT_SECRET = 'dev_only_jwt_secret_change_me';
const DEV_JWT_REFRESH_SECRET = 'dev_only_jwt_refresh_secret_change_me';

const nodeEnv = process.env.NODE_ENV || 'development';
const isProduction = nodeEnv === 'production';

const warned = new Set<string>();

function requireSecret(name: string, devFallback: string): string {
  const value = process.env[name];
  if (value && value.trim()) return value;
  if (isProduction) {
    throw new Error(`[env] Missing required secret ${name} in production`);
  }
  if (!warned.has(name)) {
    warned.add(name);
    console.warn(`[env] ${name} is not set — using an insecure development fallback.`);
  }
  return devFallback;
}

function parseList(value: string | undefined): string[] {
  return (value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:5173';

export const env = {
  nodeEnv,
  isProduction,
  isDevelopment: nodeEnv === 'development',
  port: Number(process.env.PORT) || 5000,
  frontendUrl,
  /** Allowed browser origins for REST + Socket.IO (FRONTEND_URL + CORS_ORIGINS). */
  corsOrigins: Array.from(
    new Set([
      frontendUrl,
      ...parseList(process.env.CORS_ORIGINS),
      ...(isProduction ? [] : ['http://localhost:5173', 'http://127.0.0.1:5173']),
    ])
  ),
  get jwtSecret(): string {
    return requireSecret('JWT_SECRET', DEV_JWT_SECRET);
  },
  get jwtRefreshSecret(): string {
    return requireSecret('JWT_REFRESH_SECRET', DEV_JWT_REFRESH_SECRET);
  },
  redis: {
    host: process.env.REDIS_HOST || 'localhost',
    port: Number(process.env.REDIS_PORT) || 6379,
    // Matches the docker-compose default so a fresh clone works out of the box.
    password: process.env.REDIS_PASSWORD ?? 'redis_password',
  },
  rabbitmqUrl: process.env.RABBITMQ_URL || 'amqp://guest:guest@localhost:5672',
  aiServiceUrl: process.env.AI_SERVICE_URL || 'http://localhost:5001',
} as const;
