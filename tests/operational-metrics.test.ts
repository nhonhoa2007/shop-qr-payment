import { afterEach,it } from 'node:test';
import assert from 'node:assert/strict';
import { createOperationalMetrics } from '@server/infrastructure/operational-metrics';
const prior = process.env.OPERATIONAL_METRICS_ENABLED;
afterEach(()=>{ if(prior===undefined)delete process.env.OPERATIONAL_METRICS_ENABLED;else process.env.OPERATIONAL_METRICS_ENABLED=prior; });
it('summarizes bounded histograms, failures and expiry without raw samples',async()=>{
  process.env.OPERATIONAL_METRICS_ENABLED='true'; let time=Date.UTC(2026,10,20,12);
  const metrics=createOperationalMetrics({now:()=>time,remote:()=>false});
  metrics.record('api','POST /api/orders',20);metrics.record('api','POST /api/orders',100,true);
  const data=await metrics.read();assert.equal(data.source,'LOCAL');assert.equal(data.series.length,1);
  assert.equal(data.series[0].count,2);assert.equal(data.series[0].averageMs,60);assert.equal(data.series[0].p95UpperBoundMs,100);assert.equal(data.series[0].errorRate,.5);
  time+=3*3600000;assert.deepEqual((await metrics.read()).series,[]);
});
it('retries an ambiguous remote write with the same deduplication marker',async()=>{
  process.env.OPERATIONAL_METRICS_ENABLED='true';const markers:string[]=[];let calls=0;
  const metrics=createOperationalMetrics({remote:()=>true,script:async <T>(_script:string,keys:string[])=>{
    markers.push(keys.at(-1)!);if(++calls===1)throw new Error('connection lost after commit');return 1 as T;
  }});
  metrics.record('job','reports',30);await metrics.flush();await metrics.flush();
  assert.equal(calls,2);assert.equal(markers[0],markers[1]);assert.match(markers[0],/flush:/);
});
it('does not present local partial data as distributed metrics when Redis is down',async()=>{
  process.env.OPERATIONAL_METRICS_ENABLED='true';const metrics=createOperationalMetrics({remote:()=>true,script:async()=>{throw new Error('offline');}});
  metrics.record('api','GET /api/admin/orders',20);const data=await metrics.read();assert.equal(data.source,'UNAVAILABLE');assert.deepEqual(data.series,[]);
});
it('bounds route cardinality and rejects invalid measurements',async()=>{
  process.env.OPERATIONAL_METRICS_ENABLED='true';const metrics=createOperationalMetrics({remote:()=>false});
  metrics.record('api','invalid',NaN);metrics.record('api','negative',-2);
  for(let i=0;i<400;i++)metrics.record('api',`route-${i}`,5);
  assert.equal((await metrics.read()).series.length,256);
});
