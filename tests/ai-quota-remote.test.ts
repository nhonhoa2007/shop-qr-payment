import { afterEach,it } from 'node:test';
import assert from 'node:assert/strict';
import { redis } from '@server/infrastructure/redis';
import { reserveAiBudget } from '@server/infrastructure/ai/quota';
const originalConfigured=redis.isRemoteConfigured;const originalScript=redis.runScript;const prior=process.env.REQUIRE_DISTRIBUTED_REDIS;
afterEach(()=>{redis.isRemoteConfigured=originalConfigured;redis.runScript=originalScript;if(prior===undefined)delete process.env.REQUIRE_DISTRIBUTED_REDIS;else process.env.REQUIRE_DISTRIBUTED_REDIS=prior;});
it('denies AI generation if the remote atomic quota operation fails',async()=>{
  redis.isRemoteConfigured=()=>true;redis.runScript=async()=>{throw new Error('offline');};
  const lease=await reserveAiBudget({ip:'fixture'});assert.equal(lease.granted,false);assert.equal(lease.reason,'QUOTA_BACKEND_ERROR');
});
it('denies per-process fallback when shared Redis is required for AI',async()=>{
  process.env.REQUIRE_DISTRIBUTED_REDIS='true';redis.isRemoteConfigured=()=>false;
  assert.equal((await reserveAiBudget({ip:'fixture'})).granted,false);
});
it('uses one hash slot for request counters and lease creation',async()=>{
  redis.isRemoteConfigured=()=>true;let calls=0;
  redis.runScript=async<T>(_script:string,keys:string[])=>{calls++;assert.equal(keys.length,4);assert.ok(keys.every(key=>key.includes('{shared}')));return 0 as T;};
  const lease=await reserveAiBudget({ip:'fixture',userId:'user'});assert.equal(lease.granted,true);assert.equal(lease.backend,'REDIS_V1');assert.equal(calls,1);
});
it('does not interpret a zero AI quota as unlimited remote capacity',async()=>{
  const {setAiQuotaConfig,getAiQuotaConfig}=await import('@server/infrastructure/ai/quota');
  const original=getAiQuotaConfig();redis.isRemoteConfigured=()=>true;let called=false;
  redis.runScript=async<T>()=>{called=true;return 0 as T;};
  try{setAiQuotaConfig({hourlyGlobalLimitRequests:0});assert.equal((await reserveAiBudget({ip:'fixture'})).granted,false);assert.equal(called,false);}
  finally{setAiQuotaConfig(original);}
});
