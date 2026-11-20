import { randomUUID } from 'node:crypto';
import { redis } from './redis-client';
export interface PoolSnapshot { instance:string; measuredAt:number; limit:number; busy:number; idle:number; open:number; waiting:number; waitP95Ms:number | null }
type Provider=()=>Promise<Omit<PoolSnapshot,'instance'|'measuredAt'>>;
const shared=globalThis as unknown as {shopQrPoolMetrics?:{provider:Provider|null;instance:string;flushing:Promise<void>|null;lastPublished?:number}};
const state=shared.shopQrPoolMetrics??{provider:null,instance:randomUUID(),flushing:null};
shared.shopQrPoolMetrics=state;
export function registerPoolMetrics(value:Provider){state.provider=value;}
const WRITE=`local expired=redis.call('ZRANGEBYSCORE',KEYS[1],'-inf',ARGV[1]); for _,id in ipairs(expired) do redis.call('HDEL',KEYS[2],id); redis.call('ZREM',KEYS[1],id); end;
redis.call('ZADD',KEYS[1],ARGV[2],ARGV[3]); redis.call('HSET',KEYS[2],ARGV[3],ARGV[4]);
while redis.call('ZCARD',KEYS[1])>128 do local old=redis.call('ZPOPMIN',KEYS[1]); redis.call('HDEL',KEYS[2],old[1]); end;
redis.call('EXPIRE',KEYS[1],7200); redis.call('EXPIRE',KEYS[2],7200); return 1`;
const READ=`local ids=redis.call('ZRANGEBYSCORE',KEYS[1],ARGV[1],'+inf','LIMIT',0,128); local data={}; for _,id in ipairs(ids) do local row=redis.call('HGET',KEYS[2],id); if row then table.insert(data,row) end end; return data`;
const keys=['ops:{shop-ops}:pool:instances','ops:{shop-ops}:pool:snapshots'];
export async function localPoolSnapshot():Promise<PoolSnapshot|null> {
  return state.provider ? {...await state.provider(),instance:state.instance,measuredAt:Date.now()} : null;
}
export async function flushPoolMetrics(force=false) {
  if(!redis.isRemoteConfigured() || process.env.OPERATIONAL_METRICS_ENABLED==='false' || !state.provider)return;
  if(state.flushing)return state.flushing;
  if(!force&&Date.now()-(state.lastPublished??0)<5000)return;
  state.flushing=(async()=>{try{const row=await localPoolSnapshot();if(row){await redis.runScript(WRITE,keys,[Date.now()-180000,Date.now(),state.instance,JSON.stringify(row)]);state.lastPublished=Date.now();}}catch{/* Best-effort gauge publication. */}})().finally(()=>{state.flushing=null;});
  return state.flushing;
}
export async function readPoolMetrics() {
  if(process.env.OPERATIONAL_METRICS_ENABLED==='false')return{source:'DISABLED',instances:[] as PoolSnapshot[]};
  if(!redis.isRemoteConfigured())return {source:'LOCAL',instances:[await localPoolSnapshot()].filter((row):row is PoolSnapshot=>Boolean(row))};
  await flushPoolMetrics(true);
  try {
    const raw=await redis.runScript<unknown>(READ,keys,[Date.now()-180000]);
    if(!Array.isArray(raw))throw new Error();
    const instances=raw.map(row=>JSON.parse(String(row)) as PoolSnapshot).filter(row=>typeof row.instance==='string'&&Number.isFinite(row.measuredAt)&&row.measuredAt>Date.now()-180000);
    return {source:'REDIS',instances};
  }catch{return {source:'UNAVAILABLE',instances:[] as PoolSnapshot[]};}
}
