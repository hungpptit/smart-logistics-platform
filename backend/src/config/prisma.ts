import { PrismaClient } from '@prisma/client';

const logOptions: ('query' | 'info' | 'warn' | 'error')[] =
  process.env.PRISMA_LOG_QUERIES === 'true'
    ? ['query', 'info', 'warn', 'error']
    : ['warn', 'error'];

export const prisma = new PrismaClient({
  log: logOptions,
});
