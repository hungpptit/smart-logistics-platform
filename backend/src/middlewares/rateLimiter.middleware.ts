import { Request, Response, NextFunction } from 'express';

interface ClientRequestData {
  count: number;
  resetTime: number;
}

const CLEANUP_INTERVAL_MS = 60_000;

/**
 * In-memory fixed-window rate limiter.
 * Each limiter instance keeps its own bucket map (so a strict limit on one
 * route does not consume the budget of another) and periodically evicts
 * expired entries to avoid unbounded memory growth.
 *
 * Note: state is per-process; use a Redis-backed limiter when scaling out.
 */
export const rateLimiter = (maxRequests: number, windowMs: number) => {
  const buckets = new Map<string, ClientRequestData>();

  const sweeper = setInterval(() => {
    const now = Date.now();
    for (const [key, data] of buckets) {
      if (now > data.resetTime) buckets.delete(key);
    }
  }, CLEANUP_INTERVAL_MS);
  sweeper.unref();

  return (req: Request, res: Response, next: NextFunction): void => {
    const key = req.ip || req.socket.remoteAddress || 'unknown-ip';
    const now = Date.now();
    const current = buckets.get(key);

    if (!current || now > current.resetTime) {
      buckets.set(key, { count: 1, resetTime: now + windowMs });
      next();
      return;
    }

    current.count++;
    if (current.count > maxRequests) {
      res.setHeader('Retry-After', Math.ceil((current.resetTime - now) / 1000));
      res.status(429).json({
        success: false,
        message: 'Bạn đã thực hiện quá nhiều yêu cầu trong thời gian ngắn. Vui lòng thử lại sau ít phút.',
      });
      return;
    }
    next();
  };
};
