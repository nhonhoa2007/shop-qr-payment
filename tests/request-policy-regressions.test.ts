import { afterEach,it } from 'node:test';
import assert from 'node:assert/strict';
import {quotaUnavailableResponse} from '@server/infrastructure/rate-limit-response';
import {checkDistributedRateLimit} from '@server/infrastructure/rate-limit';
import { redis } from '@server/infrastructure/redis';
import { withRequestMetrics } from '@server/infrastructure/request-metrics';
const configured=redis.isRemoteConfigured;const consume=redis.consumeRateLimit;
afterEach(()=>{redis.isRemoteConfigured=configured;redis.consumeRateLimit=consume;});
it('returns retryable 503 for an unavailable quota backend',async()=>{
  redis.isRemoteConfigured=()=>true;redis.consumeRateLimit=async()=>{throw new Error('offline');};
  const response=quotaUnavailableResponse(await checkDistributedRateLimit('fixture-checkout'))!;
  assert.equal(response.status,503);assert.equal(response.headers.get('retry-after'),'5');
});
it('keeps the generated cron correlation ID aligned with the API event',async()=>{
  const original=console.info;const logs:string[]=[];console.info=(text)=>logs.push(String(text));
  try {
    const expected='12345678-1234-1234-1234-123456789abc';
    const handler=withRequestMetrics('/api/cron/test',async()=>Response.json({success:true},{headers:{'x-request-id':expected}}));
    const response=await handler(new Request('http://localhost/api/cron/test'));
    assert.equal(response.headers.get('x-request-id'),expected);assert.equal(JSON.parse(logs.at(-1)!).requestId,expected);
  }finally{console.info=original;}
});
