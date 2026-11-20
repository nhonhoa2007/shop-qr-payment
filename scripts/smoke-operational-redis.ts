import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile,execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

async function main() {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'shop-qr-redis-smoke-'));const socket=path.join(dir,'redis.sock');
  const execute=promisify(execFile);let started=false;let server:ReturnType<typeof createServer>|null=null;
  const command=async(...args:Array<string|number>)=>JSON.parse((await execute('redis-cli',['-s',socket,'--json',...args.map(String)])).stdout);
  try {
    execFileSync('redis-server',['--port','0','--unixsocket',socket,'--daemonize','yes','--pidfile',path.join(dir,'pid'),
      '--logfile',path.join(dir,'redis.log'),'--save','','--appendonly','no']);started=true;
    let ambiguousWrite=false;
    server=createServer(async(request,response)=>{
      try {
        let body='';for await(const chunk of request)body+=chunk;
        const args=JSON.parse(body) as Array<string|number>;const result=await command(...args);
        if(ambiguousWrite&&args[0]==='EVAL'&&String(args[1]).includes('HINCRBYFLOAT')){ambiguousWrite=false;response.destroy();return;}
        response.writeHead(200,{'content-type':'application/json'});response.end(JSON.stringify({result}));
      }catch{response.writeHead(500);response.end('{}');}
    });
    await new Promise<void>(resolve=>server!.listen(0,'127.0.0.1',resolve));
    const address=server.address();if(!address||typeof address==='string')throw new Error('No bridge address');
    process.env.UPSTASH_REDIS_REST_URL=`http://127.0.0.1:${address.port}`;process.env.UPSTASH_REDIS_REST_TOKEN='smoke-fixture';
    process.env.OPERATIONAL_METRICS_ENABLED='true';
    const {redis}=await import('../src/server/infrastructure/redis-client.ts');
    const counters=await Promise.all(Array.from({length:30},()=>redis.consumeRateLimit('fixture:quota',60000)));
    assert.deepEqual(counters.map(row=>row.count).sort((a,b)=>a-b),Array.from({length:30},(_,i)=>i+1));
    await command('SET','fixture:quota-repair',7);assert.ok((await redis.consumeRateLimit('fixture:quota-repair',60000)).ttlMs>0);
    await command('MSET',...Array.from({length:250},(_,i)=>[`cache:smoke:${i}`,'value']).flat(),'fixture:preserved','keep');
    assert.equal(await redis.delPattern('cache:smoke:*'),250);assert.equal(await command('GET','fixture:preserved'),'keep');
    const {readVersionedCache,writeVersionedCache,bumpCacheVersion}=await import('../src/server/infrastructure/versioned-cache.ts');
    const old=await readVersionedCache('catalog','query');await bumpCacheVersion('catalog');assert.equal(await writeVersionedCache(old,'old',60),false);
    const current=await readVersionedCache('catalog','query');assert.equal(await writeVersionedCache(current,'fresh',60),true);
    assert.equal((await readVersionedCache('catalog','query')).value,'fresh');
    const {createOperationalMetrics}=await import('../src/server/infrastructure/operational-metrics.ts');
    const first=createOperationalMetrics();const second=createOperationalMetrics();
    for(let i=0;i<10;i++)first.record('api','GET /fixture',25);second.record('api','GET /fixture',100,true);
    await Promise.all([first.flush(),second.flush()]);
    const combined=await first.read();assert.equal(combined.source,'REDIS');assert.equal(combined.series[0].count,11);assert.equal(combined.series[0].errors,1);
    first.record('api','GET /fixture',50);ambiguousWrite=true;await first.flush();await first.flush();assert.equal((await first.read()).series[0].count,12);
    const {registerPoolMetrics,flushPoolMetrics,readPoolMetrics}=await import('../src/server/infrastructure/pool-metrics.ts');
    registerPoolMetrics(async()=>({limit:5,busy:1,idle:2,open:3,waiting:0,waitP95Ms:1}));await flushPoolMetrics();
    const pools=await readPoolMetrics();assert.equal(pools.source,'REDIS');assert.equal(pools.instances[0].busy,1);
    const {reserveAiBudget,settleAiBudget,releaseAiBudget,setAiQuotaConfig}=await import('../src/server/infrastructure/ai/quota.ts');
    setAiQuotaConfig({hourlyIpLimitRequests:100,hourlyUserLimitRequests:100,hourlyGlobalLimitRequests:3,leaseTtlSeconds:60});
    const reservations=await Promise.all(Array.from({length:10},()=>reserveAiBudget({ip:'fixture',userId:'fixture'})));
    const granted=reservations.filter(row=>row.granted);assert.equal(granted.length,3);
    await Promise.all([settleAiBudget({...granted[0]},{promptTokens:100,completionTokens:50,totalTokens:150}),settleAiBudget({...granted[0]},{promptTokens:100,completionTokens:50,totalTokens:150})]);
    assert.equal(await redis.get(`ai:quota:{shared}:v1:tokens:${granted[0].bucket}`),150);
    await Promise.all([releaseAiBudget({...granted[1]}),releaseAiBudget({...granted[1]}),releaseAiBudget({...granted[2]}),releaseAiBudget({...granted[2]})]);
    assert.equal(await redis.get(`ai:quota:{shared}:v1:global:${granted[0].bucket}`),1);
    console.info(JSON.stringify({status:'PASS',quotaConcurrency:30,cacheInvalidationRace:'PASS',distributedHistogram:'PASS',ambiguousFlushDeduplication:'PASS',sharedPoolSnapshot:'PASS',atomicAiBudget:'PASS',idempotentAiSettlement:'PASS',scannedCacheKeys:250}));
  } finally {
    if(server)await new Promise<void>(resolve=>server!.close(()=>resolve()));
    if(started)try{await command('SHUTDOWN','NOSAVE');}catch{/* The server closes its socket before replying. */}
    await fs.rm(dir,{recursive:true,force:true});
  }
}
main().catch(error=>{console.error(error instanceof Error?error.message:'Redis smoke failed');process.exitCode=1;});
