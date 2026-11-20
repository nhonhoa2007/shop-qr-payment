/**
 * Rate Limiting Utility
 * Provides distributed fixed-window rate limiting backed by Redis (Upstash)
 * with transparent in-memory fallback for local development and unit tests.
 */

import { redis } from './redis.ts';

interface RateLimitRecord {
  count: number;
  resetAt: number;
}

const rateLimitStore = new Map<string, RateLimitRecord>();

// Cleanup stale records periodically (every 5 minutes)
if (typeof setInterval !== 'undefined') {
  setInterval(() => {
    const now = Date.now();
    for (const [key, record] of rateLimitStore.entries()) {
      if (now > record.resetAt) {
        rateLimitStore.delete(key);
      }
    }
  }, 5 * 60 * 1000).unref?.();
}

/**
 * Synchronous in-memory rate limiting check (backward compatible with all existing modules)
 */
export function checkRateLimit(
  key: string,
  limit: number = 10,
  windowMs: number = 60_000
): { allowed: boolean; remaining: number; resetAt: number } {
  const now = Date.now();
  const record = rateLimitStore.get(key);

  if (!record || now > record.resetAt) {
    const resetAt = now + windowMs;
    rateLimitStore.set(key, { count: 1, resetAt });
    return { allowed: true, remaining: limit - 1, resetAt };
  }

  if (record.count >= limit) {
    return { allowed: false, remaining: 0, resetAt: record.resetAt };
  }

  record.count += 1;
  return { allowed: true, remaining: limit - record.count, resetAt: record.resetAt };
}

/**
 * Distributed Fixed Window Rate Limiter
 * Tương thích Serverless Next.js, lưu trữ phiên gọi qua Redis HTTP
 * Dùng một Lua script cho INCR + PEXPIRE; không chuyển sang bộ nhớ riêng khi Redis lỗi
 */
export async function checkDistributedRateLimit(
  key: string,
  limit: number = 10,
  windowMs: number = 60_000
): Promise<{ allowed: boolean; remaining: number; resetAt: number; source: 'REDIS' | 'IN_MEMORY' | 'UNAVAILABLE' }> {
  const redisKey = `ratelimit:${key}`;
  if (!Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(windowMs) || windowMs < 1) {
    throw new RangeError('Rate limit and window must be positive integers');
  }

  if (redis.isRemoteConfigured()) {
    try {
      const { count, ttlMs } = await redis.consumeRateLimit(redisKey, windowMs);
      const allowed = count <= limit;
      return {
        allowed,
        remaining: Math.max(0, limit - count),
        resetAt: Date.now() + ttlMs,
        source: 'REDIS',
      };
    } catch {
      console.warn(JSON.stringify({ event: 'rate_limit', source: 'REDIS', status: 'unavailable' }));
      return { allowed: false, remaining: 0, resetAt: Date.now() + windowMs, source: 'UNAVAILABLE' };
    }
  }

  if (process.env.REQUIRE_DISTRIBUTED_REDIS === 'true') {
    return { allowed: false, remaining: 0, resetAt: Date.now() + windowMs, source: 'UNAVAILABLE' };
  }
  const syncResult = checkRateLimit(key, limit, windowMs);
  return { ...syncResult, source: 'IN_MEMORY' };
}

export function getClientIp(req: Request): string {
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) {
    return forwarded.split(',')[0].trim();
  }
  const realIp = req.headers.get('x-real-ip');
  if (realIp) {
    return realIp.trim();
  }
  return '127.0.0.1';
}
