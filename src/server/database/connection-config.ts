export function databaseConnectionUrl(value: string, limit = process.env.DATABASE_CONNECTION_LIMIT) {
  const url = new URL(value);
  if (!['postgres:','postgresql:'].includes(url.protocol)) throw new Error('Unsupported database provider');
  const requested = limit ?? url.searchParams.get('connection_limit') ?? '5';
  const count = Number(requested);
  if (!Number.isSafeInteger(count) || count < 1 || count > 200) throw new Error('DATABASE_CONNECTION_LIMIT must be between 1 and 200');
  url.searchParams.set('connection_limit',String(count));
  if (!url.searchParams.has('pool_timeout')) url.searchParams.set('pool_timeout','10');
  return url.toString();
}
