// Must stay first: loads .env before any other module reads process.env.
import { env } from './config/env';
import 'reflect-metadata'; // Required by class-transformer decorators
import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import swaggerUi from 'swagger-ui-express';
import apiRouter from './routes';
import trackingRouter from './routes/tracking.route';
import documentRouter from './routes/document.routes';
import { errorMiddleware, NotFoundException } from './middlewares/error.middleware';
import { connectRedis, redis } from './config/redis';
import { prisma } from './config/prisma';
import { swaggerSpec } from './config/swagger';
import { mailWorker } from './workers/mail.worker';
import { zaloPayReconciliationWorker } from './workers/zalopay-reconciliation.worker';
import { TrackingGateway } from './gateways/tracking.gateway';
import { ragService } from './services/ai/rag.service';

const app = express();
const httpServer = createServer(app);

const corsOptions = {
  origin: env.corsOrigins,
  credentials: true,
};

const io = new Server(httpServer, {
  cors: { ...corsOptions, methods: ['GET', 'POST'] },
});

app.disable('x-powered-by');
app.set('trust proxy', 1); // Correct req.ip behind ngrok / reverse proxies (rate limiter)
app.use(cors(corsOptions));
app.use(express.json({ limit: '20mb' }));
app.use(express.urlencoded({ extended: true, limit: '20mb' }));

app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));

app.get('/health', (_req, res) => {
  res.json({
    success: true,
    status: 'ok',
    service: 'Smart Logistics API',
    redis: redis.isReady ? 'up' : 'down',
  });
});

app.use('/api/v1', apiRouter);
// Legacy unversioned aliases kept for older mobile builds. Prefer /api/v1/*.
app.use('/api/tracking', trackingRouter);
app.use('/api/documents', documentRouter);

// Unknown API routes → JSON 404 instead of Express' default HTML page.
app.use('/api', (req, _res, next) => next(new NotFoundException(`Không tìm thấy endpoint ${req.method} ${req.originalUrl}`)));

new TrackingGateway(io);

app.use(errorMiddleware);

const startServer = async () => {
  await connectRedis();
  // Mail worker is non-critical: do not block HTTP startup while RabbitMQ is (re)connecting.
  void mailWorker.start();
  zaloPayReconciliationWorker.start();
  // Warm the AI knowledge base (chunking + background embedding sync) so the first chat is fast.
  ragService.initialize().catch((err) => console.warn('[RagService] warm-up failed:', err?.message));

  httpServer.listen(env.port, () => {
    console.log(`🚀 Server running in ${env.nodeEnv} mode on port ${env.port}`);
    console.log(`📚 API Swagger Docs available at http://localhost:${env.port}/api-docs`);
  });
};

const shutdown = async (signal: string) => {
  console.log(`\n${signal} received — shutting down gracefully...`);
  zaloPayReconciliationWorker.stop();
  io.close();
  httpServer.close();
  await Promise.allSettled([prisma.$disconnect(), redis.isOpen ? redis.quit() : Promise.resolve()]);
  process.exit(0);
};

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason);
});

startServer().catch((error) => {
  console.error('❌ Failed to start server:', error);
  process.exit(1);
});
