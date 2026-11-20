import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

// This harness is deliberately restricted to an explicitly disposable local DB.
async function main() {
  const raw = process.env.DATABASE_URL;
  if (!raw) throw new Error('DATABASE_URL is required');
  const url = new URL(raw);
  if (!['127.0.0.1','localhost','[::1]'].includes(url.hostname) || !url.pathname.startsWith('/optimize_benchmark_') ||
    process.env.BENCHMARK_ALLOW_DISPOSABLE !== '1') throw new Error('Use a local optimize_benchmark_* database and BENCHMARK_ALLOW_DISPOSABLE=1');
  if (process.env.UPSTASH_REDIS_REST_URL || process.env.UPSTASH_REDIS_REST_TOKEN) throw new Error('Benchmark must use local cache only');
  const args = process.argv.slice(2); const outputIndex = args.indexOf('--output');
  if (args.length !== 0 && (args.length !== 2 || args[0] !== '--output' || !args[1])) throw new Error('Usage: benchmark-optimization.ts [--output path]');
  const output = outputIndex >= 0 ? args[outputIndex+1] : 'docs/verification/optimization-benchmark.json';
  if (!output) throw new Error('Missing output path');
  const scratch = await fs.mkdtemp(path.join(process.cwd(),'scripts/.benchmark-'));
  process.env.OPERATIONAL_METRICS_ENABLED = 'false'; process.env.DB_QUERY_METRICS_ENABLED = 'false';
  const {prisma:db} = await import('../src/server/database/prisma.ts');
  const {redis} = await import('../src/server/infrastructure/redis.ts');
  const {queryCatalog} = await import('../src/server/modules/catalog/catalog-query.service.ts');
  const {AdminService} = await import('../src/server/modules/admin/admin.service.ts');
  const {getAdminOrderPage} = await import('../src/server/modules/admin/order-pagination.service.ts');
  try {
    if (await db.product.count() || await db.user.count() || await db.order.count() || await db.adminAuditLog.count()) {
      throw new Error('Benchmark database must be empty; refusing to alter existing data');
    }
    const counts = {products:5000,variants:3400,orders:30000,reviews:30000};
    const prefix = 'optimization-benchmark'; const now = new Date();
    const users = ['admin','customer'].map((role,index)=>({id:`${prefix}-${role}`,email:`${role}@benchmark.invalid`,passwordHash:'not-a-login-hash',
      name:'Synthetic benchmark',role:index===0?'ADMIN' as const:'CUSTOMER' as const,isVerified:true}));
    await db.user.createMany({data:users});
    const products = Array.from({length:counts.products},(_,i)=>({id:`${prefix}-p-${String(i).padStart(6,'0')}`,
      name:`Benchmark laptop ${i}`,price:BigInt(10000+i*100),stock:10,onHandStock:10,
      inventoryMode:i%3===0?'VARIANT' as const:'BASE' as const,createdAt:new Date(+now-(counts.products-i)*1000),
      description:'Synthetic benchmark catalog item'}));
    for(let offset=0;offset<products.length;offset+=500) await db.product.createMany({data:products.slice(offset,offset+500)});
    const variants = products.filter(p=>p.inventoryMode==='VARIANT').flatMap((product,i)=>[0,1].map(j=>({
      id:`${product.id}-v-${j}`,productId:product.id,sku:`${prefix}-sku-${i}-${j}`,title:`Variant ${j}`,
      price:BigInt(5000+(counts.products-i)*50+j*100),stock:5,onHandStock:5})));
    counts.variants = variants.length;
    for(let offset=0;offset<variants.length;offset+=500) await db.productVariant.createMany({data:variants.slice(offset,offset+500)});
    for(let offset=0;offset<counts.orders;offset+=500) {
      const orders = Array.from({length:Math.min(500,counts.orders-offset)},(_,j)=>{
        const i=offset+j;return{id:`${prefix}-o-${String(i).padStart(6,'0')}`,orderCode:`${prefix}-${i}`,userId:users[1].id,
          customerName:'Synthetic customer',customerPhone:'0900000000',customerAddress:'Synthetic fixture',
          totalAmount:100000n,subtotal:100000n,status:'COMPLETED' as const,paymentStatus:'PAID' as const,
          createdAt:new Date(+now-(i%60)*86400000-Math.floor(i/60)*1000),expiresAt:now};});
      await db.order.createMany({data:orders});
      await db.orderItem.createMany({data:orders.map((order,j)=>({orderId:order.id,productId:products[(offset+j)%products.length].id,quantity:1,price:100000n}))});
      await db.review.createMany({data:orders.map((order,j)=>({productId:products[counts.products-1-((offset+j)%100)].id,
        userId:users[1].id,orderId:order.id,rating:4+((offset+j)%2),isApproved:true}))});
    }
    const legacyCatalogPath = path.join(scratch,'catalog.ts');
    const legacyAdminPath = path.join(scratch,'admin.ts');
    await fs.writeFile(legacyCatalogPath,execFileSync('git',['show','29290f6:src/server/modules/catalog/catalog-query.service.ts']));
    const legacyAdmin = execFileSync('git',['show','29290f6:src/server/modules/admin/admin.service.ts'],{encoding:'utf8'})
      .replace(/from '\.\//g,"from '@server/modules/admin/");
    await fs.writeFile(legacyAdminPath,legacyAdmin);
    const {queryCatalog:beforeCatalog} = await import(pathToFileURL(legacyCatalogPath).href);
    const legacyHomePath=path.join(scratch,'home.ts');
    await fs.writeFile(legacyHomePath,execFileSync('git',['show','29290f6:src/server/modules/catalog/catalog.service.ts'],{encoding:'utf8'}).replace(/from '\.\//g,"from '@server/modules/catalog/"));
    const {CatalogService:beforeHome}=await import(pathToFileURL(legacyHomePath).href);
    const {CatalogService:afterHome}=await import('../src/server/modules/catalog/catalog.service.ts');
    const {AdminService:beforeAdmin} = await import(pathToFileURL(legacyAdminPath).href);
    const results: Array<Record<string,unknown>>=[];
    async function measure(name:string,variant:string,run:()=>Promise<unknown>) {
      for(let i=0;i<3;i++) {await redis.flushall();await run();}
      const samples:number[]=[];const heaps:number[]=[];
      for(let i=0;i<20;i++) {
        await redis.flushall();(globalThis as {gc?:()=>void}).gc?.();
        const heap=process.memoryUsage().heapUsed;const start=performance.now();
        const result=await run();samples.push(performance.now()-start);heaps.push(Math.max(0,process.memoryUsage().heapUsed-heap));
        if(result === undefined) throw new Error('Benchmark returned no result');
      }
      const sorted=[...samples].sort((a,b)=>a-b);
      const row={name,variant,iterations:samples.length,meanMs:samples.reduce((a,b)=>a+b,0)/samples.length,
        p95Ms:sorted[Math.ceil(sorted.length*.95)-1],maximumHeapDeltaBytes:Math.max(...heaps)};
      results.push(row);console.info(JSON.stringify(row));
    }
    const originalDashboard = await beforeAdmin.getAdminAnalytics('month');
    const optimizedDashboard = await AdminService.getAdminAnalytics('month',{fresh:true});
    if (JSON.stringify(originalDashboard.revenueTrend)!==JSON.stringify(optimizedDashboard.revenueTrend) ||
      JSON.stringify(originalDashboard.previousRevenueTrend)!==JSON.stringify(optimizedDashboard.previousRevenueTrend) ||
      JSON.stringify(originalDashboard.newCustomersTrend)!==JSON.stringify(optimizedDashboard.newCustomersTrend)) {
      throw new Error('Analytics aggregation changed amounts, counts or date buckets');
    }
    const beforeHomeResult=await beforeHome.getHomeCatalog({limit:24,sort:'newest'});
    const afterHomeResult=await afterHome.getHomeCatalog({limit:24,sort:'newest'});
    if(JSON.stringify(beforeHomeResult)!==JSON.stringify(afterHomeResult)) throw new Error('Storefront optimized read changed the default page result');
    await measure('storefront-home-cold','before',()=>beforeHome.getHomeCatalog({limit:24,sort:'newest'}));
    await measure('storefront-home-cold','after',()=>afterHome.getHomeCatalog({limit:24,sort:'newest'}));
    await measure('catalog-newest-cold','before',()=>beforeCatalog({limit:24,sort:'newest'}));
    await measure('catalog-newest-cold','after',()=>queryCatalog({limit:24,sort:'newest'}));
    await measure('catalog-price-cold','before',()=>beforeCatalog({limit:24,sort:'price-asc'}));
    await measure('catalog-price-cold','after',()=>queryCatalog({limit:24,sort:'price-asc'}));
    await measure('admin-orders-first-page','before',()=>beforeAdmin.getAdminOrders());
    await measure('admin-orders-first-page','after',()=>getAdminOrderPage({limit:50}));
    await measure('dashboard-month-cold','before',()=>beforeAdmin.getAdminAnalytics('month'));
    await measure('dashboard-month-cold','after',()=>AdminService.getAdminAnalytics('month'));
    const report={generatedAt:new Date().toISOString(),baseline:'29290f6',runtime:process.version,
      database:(await db.$queryRaw<Array<{version:string}>>`SELECT version()`)[0].version,
      counts,connectionLimit:5,warmupIterations:3,cache:'in-memory; cleared before each sample',results,
      limitations:['Synthetic local fixture; not a production SLO','Heap delta is a process observation, not an allocation profiler',
        'Price-ordering baseline has the known page-local sorting bug; correctness is checked separately']};
    await fs.mkdir(path.dirname(output),{recursive:true});await fs.writeFile(output,JSON.stringify(report,null,2)+'\n');
  } finally {await db.$disconnect();await fs.rm(scratch,{recursive:true,force:true});}
}
main().catch(error=>{console.error(error instanceof Error?error.message:'Benchmark failed');process.exitCode=1;});
