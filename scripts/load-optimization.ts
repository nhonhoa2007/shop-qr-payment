import fs from 'node:fs/promises';
import { prisma } from '../src/server/database/prisma.ts';
import { queryCatalog } from '../src/server/modules/catalog/catalog-query.service.ts';
import { CatalogService } from '../src/server/modules/catalog/catalog.service.ts';
import { AdminService } from '../src/server/modules/admin/admin.service.ts';
import { getAdminOrderPage } from '../src/server/modules/admin/order-pagination.service.ts';
import { redis } from '../src/server/infrastructure/redis.ts';

async function main() {
  const target=new URL(process.env.DATABASE_URL??'');
  if(!['localhost','127.0.0.1','[::1]'].includes(target.hostname)||!target.pathname.startsWith('/optimize_benchmark_')||process.env.BENCHMARK_ALLOW_DISPOSABLE!=='1')throw new Error('Disposable local benchmark database required');
  if(redis.isRemoteConfigured())throw new Error('Use local cache for this load rehearsal');
  const before=await prisma.$metrics.json();const initialQueries=before.counters.find(row=>row.key==='prisma_client_queries_total')?.value??0;
  const results=[];
  for(const concurrency of [1,5,10]) {
    await redis.flushall();const times:number[]=[];let index=0;let failures=0;const start=performance.now();
    await Promise.all(Array.from({length:concurrency},async()=>{
      while(true){const current=index++;if(current>=80)break;const begin=performance.now();
        try {switch(current%4){case 0:await CatalogService.getHomeCatalog({page:1+(current%5),limit:24});break;
          case 1:await queryCatalog({sort:'price-asc',limit:24});break;case 2:await getAdminOrderPage({limit:50});break;
          default:await AdminService.getAdminAnalytics('month');}}
        catch{failures++;}times.push(performance.now()-begin);
      }
    }));
    times.sort((a,b)=>a-b);const elapsed=performance.now()-start;
    results.push({concurrency,requests:times.length,failures,totalMs:elapsed,requestsPerSecond:times.length/elapsed*1000,p95Ms:times[Math.ceil(times.length*.95)-1]});
  }
  const after=await prisma.$metrics.json();const pool=Object.fromEntries(after.gauges.map(row=>[row.key,row.value]));
  const report={generatedAt:new Date().toISOString(),runtime:process.version,dataset:'optimization-benchmark.json fixture',
    connectionLimit:5,results,totalDatabaseQueries:(after.counters.find(row=>row.key==='prisma_client_queries_total')?.value??0)-initialQueries,pool,
    limitations:['In-process mixed service calls, not an HTTP network throughput test','Synthetic local data; no production SLO claim']};
  await fs.writeFile('docs/verification/optimization-load.json',JSON.stringify(report,null,2)+'\n');console.info(JSON.stringify(report));
  if(results.some(row=>row.failures>0))throw new Error('Load rehearsal had failures');
}
main().catch(error=>{console.error(error instanceof Error?error.message:'Load test failed');process.exitCode=1;}).finally(()=>prisma.$disconnect());
