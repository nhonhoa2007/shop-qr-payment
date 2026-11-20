import { redis } from './redis-client';
import { bumpCacheVersion } from './versioned-cache';
export { RedisClient, redis, UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN } from './redis-client';

// ============================================
// PRODUCT QUERY CACHING HELPERS
// ============================================

export const PRODUCT_CACHE_PREFIX = 'cache:products:';
export const PRODUCT_CACHE_TTL_SECONDS = 60; // 60s TTL

export function buildProductCacheKey(
  category?: string | null,
  search?: string | null,
  pagination?: { page?: number; limit?: number; sort?: string | null }
): string {
  const cat = category?.trim() || 'all';
  const q = search?.trim().toLowerCase() || 'none';
  const base = `${PRODUCT_CACHE_PREFIX}${cat}:${q}`;
  // Giữ format key cũ ở tham số mặc định để không vô hiệu cache đang tồn tại
  const page = pagination?.page ?? 1;
  const limit = pagination?.limit ?? 0;
  const sort = pagination?.sort?.trim() || 'newest';
  if (page === 1 && limit === 0 && sort === 'newest') {
    return base;
  }
  return `${base}:p${page}:l${limit}:s${sort}`;
}

export async function getCachedProductList<T>(cacheKey: string): Promise<T | null> {
  return await redis.get<T>(cacheKey);
}

export async function setCachedProductList(
  cacheKey: string,
  data: unknown,
  ttlSeconds = PRODUCT_CACHE_TTL_SECONDS
): Promise<void> {
  await redis.set(cacheKey, data, { ex: ttlSeconds });
}

export async function invalidateProductCache(productId?: string): Promise<number> {
  await Promise.all([bumpCacheVersion('catalog'),bumpCacheVersion('analytics')]);
  const count1 = await redis.delPattern(`${PRODUCT_CACHE_PREFIX}*`);
  const count2 = await redis.del('cache:categories');
  let count3 = 0;
  if (productId) {
    count3 = await redis.del(`cache:product:${productId}`);
  } else {
    count3 = await redis.delPattern('cache:product:*');
  }
  const count4 = await redis.delPattern('cache:catalog-query:*');
  const count5 = await redis.delPattern(productId ? `cache:product-detail:${productId}*` : 'cache:product-detail:*');
  return count1 + count2 + count3 + count4 + count5;
}

// ============================================
// ADMIN ANALYTICS CACHING HELPERS
// ============================================

export const ANALYTICS_CACHE_PREFIX = 'cache:analytics:';
export const ANALYTICS_CACHE_TTL_SECONDS = 60; // 60s TTL

export async function getCachedAnalytics<T>(range: string): Promise<T | null> {
  return await redis.get<T>(`${ANALYTICS_CACHE_PREFIX}${range}`);
}

export async function setCachedAnalytics(range: string, data: unknown, ttl = ANALYTICS_CACHE_TTL_SECONDS): Promise<void> {
  await redis.set(`${ANALYTICS_CACHE_PREFIX}${range}`, data, { ex: ttl });
}

export async function invalidateAnalyticsCache(): Promise<number> {
  await bumpCacheVersion('analytics');
  return await redis.delPattern(`${ANALYTICS_CACHE_PREFIX}*`);
}
