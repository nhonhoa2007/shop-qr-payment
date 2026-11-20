import { randomUUID } from 'node:crypto';
import { redis } from './redis-client';

export const METRIC_BUCKETS = [5,10,25,50,100,250,500,1000,2500,5000,10000,30000,60000,120000,300000,600000,Infinity];
type Histogram = { count: number; errors: number; sum: number; buckets: number[] };
export interface MetricSeries { category: string; label: string; count: number; errors: number; errorRate: number;
  averageMs: number; p95UpperBoundMs: number | null }
const empty = (): Histogram => ({ count: 0, errors: 0, sum: 0, buckets: METRIC_BUCKETS.map(() => 0) });
function add(target: Histogram, source: Histogram) {
  target.count += source.count; target.errors += source.errors; target.sum += source.sum;
  source.buckets.forEach((count, i) => { target.buckets[i] += count; });
}
function summarize(series: string, h: Histogram): MetricSeries {
  let cumulative = 0; let p95 = 0;
  for (let i = 0; i < METRIC_BUCKETS.length; i++) {
    cumulative += h.buckets[i];
    if (cumulative >= Math.ceil(h.count * .95)) { p95 = METRIC_BUCKETS[i]; break; }
  }
  const [category,label] = series.split('|');
  return { category, label: decodeURIComponent(label), count: h.count, errors: h.errors,
    errorRate: h.count ? h.errors / h.count : 0, averageMs: h.count ? h.sum / h.count : 0,
    p95UpperBoundMs: Number.isFinite(p95) ? p95 : null };
}
const WRITE = `if redis.call('EXISTS',KEYS[#KEYS]) == 1 then return 1 end; local data = cjson.decode(ARGV[1]); for _,m in ipairs(data) do local k = KEYS[m.key]; for f,v in pairs(m.fields) do redis.call('HINCRBYFLOAT', k, m.series .. '|' .. f, v); end; redis.call('EXPIRE', k, 7200); end; redis.call('SET',KEYS[#KEYS],'1','EX',7200); return 1`;
const READ = `local result = {}; for i,k in ipairs(KEYS) do result[i] = redis.call('HGETALL', k); end; return result`;
const keyFor = (hour: number) => `ops:{shop-ops}:metrics:v1:${hour}`;

export function createOperationalMetrics(options: { now?: () => number; remote?: () => boolean;
  script?: <T>(script: string, keys: string[], args?: Array<string | number>) => Promise<T> } = {}) {
  const now = options.now ?? Date.now;
  const remote = options.remote ?? (() => redis.isRemoteConfigured());
  const script = options.script ?? (<T>(text: string, keys: string[], args: Array<string | number> = []) => redis.runScript<T>(text, keys, args));
  const local = new Map<number, Map<string, Histogram>>();
  let pending = new Map<number, Map<string, Histogram>>();
  let flushing: Promise<void> | null = null;
  let wakeFlush:(()=>void)|null=null;
  let retryBatch: {id:string;hours:number[];data:unknown[]} | null = null;
  function prune() {
    const hour = Math.floor(now() / 3_600_000);
    for (const map of [local,pending]) for (const key of map.keys()) if (key < hour - 1 || key > hour) map.delete(key);
  }
  function record(category: 'api' | 'database' | 'job' | 'webhook', label: string, durationMs: number, failed = false) {
    if (process.env.OPERATIONAL_METRICS_ENABLED === 'false' || !Number.isFinite(durationMs) || durationMs < 0 || label.length > 200) return;
    prune();
    const hour = Math.floor(now() / 3_600_000);
    const series = `${category}|${encodeURIComponent(label)}`;
    for (const window of remote() ? [local,pending] : [local]) {
      let entries = window.get(hour);
      if (!entries) { entries = new Map(); window.set(hour, entries); }
      if (!entries.has(series) && entries.size >= 256) continue;
      const h = entries.get(series) ?? empty();
      h.count++; h.errors += Number(failed); h.sum += durationMs;
      h.buckets[METRIC_BUCKETS.findIndex(bound => durationMs <= bound)]++;
      entries.set(series, h);
    }
  }
  async function flush(options:{delayMs?:number}={}) {
    if (flushing) {if(!options.delayMs)wakeFlush?.();return flushing;}
    if (!remote() || (!pending.size && !retryBatch) || process.env.OPERATIONAL_METRICS_ENABLED === 'false') return;
    flushing = (async () => {
      if(options.delayMs)await new Promise<void>(resolve=>{
        const timer=setTimeout(()=>{wakeFlush=null;resolve();},Math.min(1000,options.delayMs!));
        wakeFlush=()=>{clearTimeout(timer);wakeFlush=null;resolve();};
      });
      for (let pass = 0; pass < 2 && (pending.size || retryBatch); pass++) {
        if (!retryBatch) {
          const batch = pending; pending = new Map();
          const hours = [...batch.keys()];
          const data = hours.flatMap((hour,index) => [...batch.get(hour)!].map(([series,h]) => ({ key:index+1,series,
            fields:{count:h.count,errors:h.errors,sum:h.sum,...Object.fromEntries(h.buckets.map((count,i)=>[`b${i}`,count]))} })));
          retryBatch = {id:randomUUID(),hours,data};
        }
        try {
          await script(WRITE,[...retryBatch.hours.map(keyFor),`ops:{shop-ops}:flush:${retryBatch.id}`],[JSON.stringify(retryBatch.data)]);
          retryBatch = null;
        } catch { prune(); break; }
      }
    })().finally(() => { flushing = null; });
    return flushing;
  }
  async function read() {
    prune();
    const hour = Math.floor(now() / 3_600_000);
    const combined = new Map<string,Histogram>();
    let source: 'REDIS' | 'LOCAL' | 'UNAVAILABLE' | 'DISABLED' = remote() ? 'REDIS' : 'LOCAL';
    if (process.env.OPERATIONAL_METRICS_ENABLED === 'false') source = 'DISABLED';
    else if (remote()) {
      await flush();
      try {
        const raw = await script<unknown>(READ,[keyFor(hour - 1),keyFor(hour)]);
        if (!Array.isArray(raw)) throw new Error();
        for (const fields of raw) {
          if (!Array.isArray(fields)) throw new Error();
          for (let i = 0; i < fields.length; i += 2) {
            const full = String(fields[i]); const cut = full.lastIndexOf('|');
            const series = full.slice(0,cut); const field = full.slice(cut + 1); const value = Number(fields[i + 1]);
            if (!Number.isFinite(value) || value < 0 || !/^(api|database|job|webhook)\|/.test(series)) continue;
            const h = combined.get(series) ?? empty();
            if (field === 'count' || field === 'errors' || field === 'sum') h[field] += value;
            else if (/^b\d+$/.test(field) && Number(field.slice(1)) < METRIC_BUCKETS.length) h.buckets[Number(field.slice(1))] += value;
            combined.set(series,h);
          }
        }
      } catch { source = 'UNAVAILABLE'; }
    } else for (const entries of local.values()) for (const [series,h] of entries) {
      const target = combined.get(series) ?? empty(); add(target,h); combined.set(series,target);
    }
    return { source, windowStart: new Date((hour - 1) * 3_600_000).toISOString(), measuredAt: new Date(now()).toISOString(),
      series: [...combined].filter(([,h]) => h.count > 0).map(([series,h]) => summarize(series,h)).sort((a,b) => b.count - a.count) };
  }
  return { record,flush,read };
}
const sharedMetrics=globalThis as unknown as {shopQrOperationalMetrics?:ReturnType<typeof createOperationalMetrics>};
export const operationalMetrics=sharedMetrics.shopQrOperationalMetrics??createOperationalMetrics();
sharedMetrics.shopQrOperationalMetrics=operationalMetrics;
