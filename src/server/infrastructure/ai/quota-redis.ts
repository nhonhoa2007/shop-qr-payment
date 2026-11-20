import { redis } from '../redis-client';
import type { AiQuotaConfig,BudgetInput,BudgetLease,Usage } from './quota';
const prefix='ai:quota:{shared}:v1';
function keys(lease: BudgetLease) {
  if (!lease.bucket || !/^\d{10}$/.test(lease.bucket)) throw new Error('Invalid shared quota lease');
  return [`${prefix}:ip:${lease.ip}:${lease.bucket}`,`${prefix}:peer:${lease.userId?`user:${lease.userId}`:lease.anonymousTokenHash?`anon:${lease.anonymousTokenHash}`:`none:${lease.leaseId}`}:${lease.bucket}`,
    `${prefix}:global:${lease.bucket}`,`${prefix}:lease:${lease.leaseId}`];
}
const RESERVE=`local limits=cjson.decode(ARGV[1]); for i=1,3 do if limits[i]>0 and tonumber(redis.call('GET',KEYS[i]) or '0')>=limits[i] then return i end end;
for i=1,3 do if limits[i]>0 then redis.call('INCR',KEYS[i]); if redis.call('TTL',KEYS[i])<0 then redis.call('EXPIRE',KEYS[i],3600) end end end;
redis.call('SET',KEYS[4],ARGV[2],'EX',ARGV[3]); return 0`;
const SETTLE=`local raw=redis.call('GET',KEYS[1]); if not raw then return 0 end; local data=cjson.decode(raw); if data.settled then return 0 end;
data.settled=true; data.actualUsage=cjson.decode(ARGV[1]); redis.call('INCRBY',KEYS[2],ARGV[2]); redis.call('EXPIRE',KEYS[2],3600);
redis.call('SET',KEYS[1],cjson.encode(data),'EX',3600); return 1`;
const RELEASE=`local raw=redis.call('GET',KEYS[4]); if not raw then return 0 end; local data=cjson.decode(raw); if data.settled then return 0 end;
for i=1,3 do if (i~=2 or data.hasPeer) and tonumber(redis.call('GET',KEYS[i]) or '0')>0 then redis.call('DECR',KEYS[i]) end end;
redis.call('DEL',KEYS[4]); return 1`;
export async function reserveRemoteAiBudget(input: BudgetInput,config: AiQuotaConfig,lease: BudgetLease,bucket: string) {
  const shared={...lease,backend:'REDIS_V1' as const,bucket};
  const limits=[config.hourlyIpLimitRequests,input.userId||input.anonymousTokenHash?config.hourlyUserLimitRequests:0,config.hourlyGlobalLimitRequests];
  if ([config.hourlyIpLimitRequests,config.hourlyUserLimitRequests,config.hourlyGlobalLimitRequests].some(limit=>!Number.isSafeInteger(limit)||limit<1) || !Number.isSafeInteger(config.leaseTtlSeconds) || config.leaseTtlSeconds<1) throw new Error('Invalid quota configuration');
  const result=await redis.runScript<number>(RESERVE,keys(shared),[JSON.stringify(limits),JSON.stringify({settled:false,hasPeer:Boolean(input.userId||input.anonymousTokenHash)}),config.leaseTtlSeconds]);
  if (![0,1,2,3].includes(result)) throw new Error('Invalid quota response');
  return {...shared,granted:result===0,...(result?{reason:result===1?'IP_RATE_LIMITED':result===2?input.userId?'USER_RATE_LIMITED':'ANON_RATE_LIMITED':'GLOBAL_QUOTA_EXCEEDED'}:{})};
}
export async function settleRemoteAiBudget(lease: BudgetLease,usage: Usage) {
  if (!Number.isSafeInteger(usage.totalTokens)||usage.totalTokens<0) throw new Error('Invalid AI usage');
  const list=keys(lease);
  await redis.runScript(SETTLE,[list[3],`${prefix}:tokens:${lease.bucket}`],[JSON.stringify(usage),usage.totalTokens]);lease.settled=true;
}
export async function releaseRemoteAiBudget(lease: BudgetLease) {
  await redis.runScript(RELEASE,keys(lease));lease.settled=true;
}
