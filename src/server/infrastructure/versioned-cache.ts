import { createHash } from 'node:crypto';
import { redis } from './redis-client';

type Namespace = 'catalog' | 'analytics';
export interface CacheTicket<T> { namespace: Namespace; key: string; version: string | null; value: T | null }
const versionKey = (namespace: Namespace) => `cache:{${namespace}}:version`;
const READ = "return {redis.call('GET',KEYS[1]) or '0', redis.call('GET',KEYS[2]) or false}";
const WRITE = "if (redis.call('GET',KEYS[1]) or '0') ~= ARGV[1] then return 0 end; redis.call('SET',KEYS[2],ARGV[2],'EX',ARGV[3]); return 1";
export async function readVersionedCache<T>(namespace: Namespace, query: string): Promise<CacheTicket<T>> {
  const key = `cache:{${namespace}}:${createHash('sha256').update(query).digest('hex')}`;
  let version: string | null = null; let entry: {version:string;value:T} | null = null;
  try {
    if (redis.isRemoteConfigured()) {
      const result = await redis.runScript<[string,string | false]>(READ,[versionKey(namespace),key]);
      if (!Array.isArray(result) || typeof result[0] !== 'string') throw new Error();
      version = result[0];
      if (typeof result[1] === 'string') entry = JSON.parse(result[1]);
    } else {
      const result = await Promise.all([redis.get<string | number>(versionKey(namespace)),redis.get<{version:string;value:T}>(key)]);
      version = String(result[0] ?? '0'); entry = result[1];
    }
  } catch { return {namespace,key,version:null,value:null}; }
  return {namespace,key,version,value:entry?.version === version ? entry.value : null};
}
export async function writeVersionedCache<T>(ticket: CacheTicket<T>, value: T, ttlSeconds: number) {
  if (ticket.version === null || !Number.isSafeInteger(ttlSeconds) || ttlSeconds < 1) return false;
  try {
    const entry = {version:ticket.version,value};
    if (redis.isRemoteConfigured()) {
      return (await redis.runScript<number>(WRITE,[versionKey(ticket.namespace),ticket.key],
        [ticket.version,JSON.stringify(entry),ttlSeconds])) === 1;
    }
    if (String(await redis.get(versionKey(ticket.namespace)) ?? '0') !== ticket.version) return false;
    return redis.set(ticket.key,entry,{ex:ttlSeconds});
  } catch { return false; }
}
export async function bumpCacheVersion(namespace: Namespace) {
  try {
    if (redis.isRemoteConfigured()) await redis.runScript<number>("return redis.call('INCR',KEYS[1])",[versionKey(namespace)]);
    else await redis.incr(versionKey(namespace));
  } catch { console.warn(JSON.stringify({event:'cache_invalidation',namespace,status:'unavailable'})); }
}

export async function captureCacheVersion(namespace:Namespace):Promise<string|null> {
  try {
    return redis.isRemoteConfigured()?await redis.runScript<string>("return redis.call('GET',KEYS[1]) or '0'",[versionKey(namespace)])
      :String(await redis.get(versionKey(namespace))??'0');
  }catch{return null;}
}
