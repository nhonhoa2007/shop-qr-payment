export function runtimeConfigurationIssues(env: Record<string,string | undefined>, mode: 'worker' | 'app' = 'worker') {
  const issues: string[] = [];
  try {
    const url = new URL(env.DATABASE_URL ?? '');
    if (!['postgres:','postgresql:'].includes(url.protocol)) issues.push('DATABASE_URL must reference PostgreSQL');
  } catch { issues.push('DATABASE_URL is required'); }
  const redisUrl = Boolean(env.UPSTASH_REDIS_REST_URL?.trim()); const redisToken = Boolean(env.UPSTASH_REDIS_REST_TOKEN?.trim());
  if (redisUrl !== redisToken) issues.push('Configure both Redis URL and token');
  if (redisUrl) try { if (!['https:','http:'].includes(new URL(env.UPSTASH_REDIS_REST_URL!).protocol)) issues.push('Redis URL must use HTTP(S)'); }
  catch { issues.push('Redis URL is invalid'); }
  const instances = Number(env.APP_INSTANCE_COUNT ?? 1);
  if (!Number.isSafeInteger(instances) || instances < 1) issues.push('APP_INSTANCE_COUNT must be a positive integer');
  if ((env.REQUIRE_DISTRIBUTED_REDIS === 'true' || instances > 1) && (!redisUrl || !redisToken)) issues.push('Shared Redis is required for this configuration');
  if (instances > 1 && env.REQUIRE_DISTRIBUTED_REDIS !== 'true') issues.push('Set REQUIRE_DISTRIBUTED_REDIS=true for multiple instances');
  const limit = Number(env.DATABASE_CONNECTION_LIMIT ?? 5);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) issues.push('DATABASE_CONNECTION_LIMIT must be 1–200');
  if (mode === 'app' && env.NODE_ENV === 'production') {
    if (!env.NEXTAUTH_SECRET) issues.push('NEXTAUTH_SECRET is required');
    if (!env.NEXTAUTH_URL) issues.push('NEXTAUTH_URL is required');
    if (!env.CRON_SECRET) issues.push('CRON_SECRET is required for authenticated scheduling');
  }
  return issues;
}
