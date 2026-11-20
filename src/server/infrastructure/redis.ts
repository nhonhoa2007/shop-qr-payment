/**
 * Distributed Cache & Redis Client
 * Native HTTP REST-based client compatible with Upstash Redis and Serverless/Edge runtimes.
 * Includes zero-config in-memory fallback for local development and offline testing.
 */


export const UPSTASH_REDIS_REST_URL = process.env.UPSTASH_REDIS_REST_URL || '';
export const UPSTASH_REDIS_REST_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || '';

interface InMemoryEntry {
  value: unknown;
  expiresAt: number | null;
}

// In-memory fallback store for offline tests and development without Upstash credentials
const inMemoryCache = new Map<string, InMemoryEntry>();

export class RedisClient {
  private url: string;
  private token: string;

  constructor(url = UPSTASH_REDIS_REST_URL, token = UPSTASH_REDIS_REST_TOKEN) {
    this.url = url.replace(/\/$/, '');
    this.token = token;
  }

  public isRemoteConfigured(): boolean {
    return Boolean(this.url && this.token);
  }

  /**
   * Execute raw Upstash REST Command
   */
  private async executeCommand<T>(command: (string | number)[]): Promise<T | null> {
    if (!this.isRemoteConfigured()) {
      return null;
    }

    try {
      const res = await fetch(`${this.url}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(command),
        signal: AbortSignal.timeout(5_000),
      });

      if (!res.ok) {
        console.warn(`[Redis REST] Request failed with status ${res.status}`);
        return null;
      }

      const json = await res.json();
      return (json.result as T) ?? null;
    } catch {
      console.warn('[Redis REST] Connection unavailable');
      return null;
    }
  }

  /**
   * GET key
   */
  async get<T>(key: string): Promise<T | null> {
    if (this.isRemoteConfigured()) {
      const remoteRes = await this.executeCommand<string | T>(['GET', key]);
      if (remoteRes !== null && remoteRes !== undefined) {
        if (typeof remoteRes === 'string') {
          try {
            return JSON.parse(remoteRes) as T;
          } catch {
            return remoteRes as unknown as T;
          }
        }
        return remoteRes as T;
      }
      return null;
    }

    // In-memory fallback
    const entry = inMemoryCache.get(key);
    if (!entry) return null;

    if (entry.expiresAt && Date.now() > entry.expiresAt) {
      inMemoryCache.delete(key);
      return null;
    }

    return entry.value as T;
  }

  /**
   * SET key value [EX seconds]
   */
  async set(key: string, value: unknown, options?: { ex?: number }): Promise<boolean> {
    const serialized = typeof value === 'string' ? value : JSON.stringify(value);

    if (this.isRemoteConfigured()) {
      const cmd: (string | number)[] = ['SET', key, serialized];
      if (options?.ex && options.ex > 0) {
        cmd.push('EX', options.ex);
      }
      const res = await this.executeCommand<string>(cmd);
      return res === 'OK';
    }

    // In-memory fallback
    const expiresAt =
      options?.ex !== undefined ? Date.now() + options.ex * 1000 : null;
    inMemoryCache.set(key, { value, expiresAt });
    return true;
  }

  /**
   * DEL key ...
   */
  async del(...keys: string[]): Promise<number> {
    if (keys.length === 0) return 0;

    if (this.isRemoteConfigured()) {
      const res = await this.executeCommand<number>(['DEL', ...keys]);
      return Number(res || 0);
    }

    // In-memory fallback
    let deletedCount = 0;
    for (const key of keys) {
      if (inMemoryCache.delete(key)) {
        deletedCount++;
      }
    }
    return deletedCount;
  }

  /**
   * Wildcard deletion (chỉ định tiền tố e.g. "cache:products:*")
   */
  async delPattern(pattern: string): Promise<number> {
    if (this.isRemoteConfigured()) {
      let cursor = '0';
      let deleted = 0;
      do {
        const page = await this.executeCommand<[string, string[]]>(['SCAN', cursor, 'MATCH', pattern, 'COUNT', 200]);
        if (!page || !Array.isArray(page[1])) return deleted;
        cursor = String(page[0]);
        for (let offset = 0; offset < page[1].length; offset += 200) {
          deleted += await this.del(...page[1].slice(offset, offset + 200));
        }
      } while (cursor !== '0');
      return deleted;
    }
    const regex = new RegExp('^' + pattern.split('*').map((part) =>
      part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
    let deletedCount = 0;
    for (const key of inMemoryCache.keys()) {
      if (regex.test(key)) { inMemoryCache.delete(key); deletedCount++; }
    }
    return deletedCount;
  }

  /**
   * Flush all keys (chủ yếu phục vụ unit test)
   */
  async flushall(): Promise<boolean> {
    inMemoryCache.clear();
    if (this.isRemoteConfigured()) {
      const res = await this.executeCommand<string>(['FLUSHALL']);
      return res === 'OK';
    }
    return true;
  }

  /** One atomic operation: a process crash cannot leave an immortal counter. */
  async consumeRateLimit(key: string, windowMs: number): Promise<{ count: number; ttlMs: number }> {
    if (!this.isRemoteConfigured()) throw new Error('Distributed Redis is not configured');
    const script = "local n = redis.call('INCR', KEYS[1]); if n == 1 or redis.call('PTTL', KEYS[1]) < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]); end; return {n, redis.call('PTTL', KEYS[1])}";
    const result = await this.executeCommand<[number, number]>(['EVAL', script, 1, key, windowMs]);
    if (!Array.isArray(result) || !Number.isSafeInteger(result[0]) || result[0] < 1 ||
      !Number.isSafeInteger(result[1]) || result[1] < 0) {
      throw new Error('Distributed rate limiter is unavailable');
    }
    return { count: result[0], ttlMs: result[1] };
  }

  /**
   * INCR key (Tăng số đếm nguyên tử)
   */
  async incr(key: string): Promise<number> {
    if (this.isRemoteConfigured()) {
      const res = await this.executeCommand<number>(['INCR', key]);
      return Number(res || 0);
    }

    // In-memory fallback
    const entry = inMemoryCache.get(key);
    let val = 0;
    if (entry && (!entry.expiresAt || Date.now() <= entry.expiresAt)) {
      val = Number(entry.value) || 0;
    }
    val += 1;
    inMemoryCache.set(key, { value: val, expiresAt: entry?.expiresAt || null });
    return val;
  }

  /**
   * DECR key (Giảm số đếm nguyên tử)
   */
  async decr(key: string): Promise<number> {
    if (this.isRemoteConfigured()) {
      const res = await this.executeCommand<number>(['DECR', key]);
      return Number(res || 0);
    }

    // In-memory fallback
    const entry = inMemoryCache.get(key);
    let val = 0;
    if (entry && (!entry.expiresAt || Date.now() <= entry.expiresAt)) {
      val = Number(entry.value) || 0;
    }
    val = Math.max(0, val - 1);
    inMemoryCache.set(key, { value: val, expiresAt: entry?.expiresAt || null });
    return val;
  }

  /**
   * EXPIRE key seconds (Thiết lập thời gian sống)
   */
  async expire(key: string, seconds: number): Promise<boolean> {
    if (this.isRemoteConfigured()) {
      const res = await this.executeCommand<number>(['EXPIRE', key, seconds]);
      return res === 1;
    }

    const entry = inMemoryCache.get(key);
    if (!entry) return false;
    entry.expiresAt = Date.now() + seconds * 1000;
    return true;
  }

  /**
   * SET key value EX seconds NX (Khóa phân tán Distributed Lock)
   */
  async setNx(key: string, value: unknown, ttlSeconds: number): Promise<boolean> {
    const serialized = typeof value === 'string' ? value : JSON.stringify(value);

    if (this.isRemoteConfigured()) {
      const res = await this.executeCommand<string>(['SET', key, serialized, 'EX', ttlSeconds, 'NX']);
      return res === 'OK';
    }

    // In-memory fallback
    const entry = inMemoryCache.get(key);
    if (entry && (!entry.expiresAt || Date.now() <= entry.expiresAt)) {
      return false; // Key đang tồn tại
    }
    inMemoryCache.set(key, { value: serialized, expiresAt: Date.now() + ttlSeconds * 1000 });
    return true;
  }
}

export const redis = new RedisClient();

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
  return await redis.delPattern(`${ANALYTICS_CACHE_PREFIX}*`);
}
