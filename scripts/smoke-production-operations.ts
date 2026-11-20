import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createServer } from 'node:net';
import { spawn,type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { encode } from 'next-auth/jwt';
import { Prisma,PrismaClient } from '@prisma/client';
import { createTelegramOutboxDocument } from '../src/server/modules/telegram/telegram-outbox.policy.ts';

async function main() {
  const raw=process.env.DATABASE_URL;const url=new URL(raw??'');
  if(!['localhost','127.0.0.1','[::1]'].includes(url.hostname)||!url.pathname.startsWith('/optimize_'))throw new Error('Disposable optimize_* loopback database required');
  const db=new PrismaClient();const prefix=`production-smoke-${randomUUID()}`;
  const admin=`${prefix}-admin`,staff=`${prefix}-staff`,customer=`${prefix}-customer`;
  const users=[admin,staff,customer];const secret='fixture-auth-secret-for-local-smoke';
  let child:ChildProcess|null=null;const scratch=await fs.mkdtemp(path.join(os.tmpdir(),'shop-qr-http-smoke-'));
  const log=await fs.open(path.join(scratch,'server.log'),'w');const checks:Array<Record<string,unknown>>=[];
  const server=createServer();await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();
  if(!address||typeof address==='string')throw new Error('No temporary port');const port=address.port;await new Promise<void>(resolve=>server.close(()=>resolve()));
  const base=`http://127.0.0.1:${port}`;
  try {
    await db.user.createMany({data:users.map((id,i)=>({id,email:`${id}@fixture.invalid`,name:'Synthetic operator',passwordHash:'not-a-login-hash',isVerified:true,
      role:i===0?'ADMIN' as const:i===1?'STAFF' as const:'CUSTOMER' as const}))});
    await db.staffPermission.create({data:{userId:staff,permission:'orders',grantedBy:admin}});
    await db.product.createMany({data:Array.from({length:55},(_,i)=>({id:`${prefix}-p-${i}`,name:`${prefix} product ${i}`,category:prefix,price:100n,stock:10,onHandStock:10}))});
    await db.product.create({data:{id:`${prefix}-private`,name:'Synthetic unpublished product',category:prefix,price:100n,isActive:false}});
    await db.order.createMany({data:Array.from({length:3},(_,i)=>({id:`${prefix}-o-${i}`,orderCode:`${prefix}-o-${i}`,userId:customer,
      customerName:prefix,customerPhone:'0900000000',customerAddress:'Synthetic fixture',totalAmount:100n,expiresAt:new Date(Date.now()+3600000)}))});
    child=spawn(process.execPath,['node_modules/next/dist/bin/next','start','--hostname','127.0.0.1','--port',String(port)],{
      env:{PATH:process.env.PATH,LANG:'C.UTF-8',TZ:process.env.TZ??'Asia/Ho_Chi_Minh',NODE_ENV:'production',DATABASE_URL:raw!,DATABASE_CONNECTION_LIMIT:'5',
        CRON_SECRET:'fixture-cron',NEXTAUTH_SECRET:secret,NEXTAUTH_URL:base,SEPAY_WEBHOOK_SECRET:'fixture-sepay',
        UPSTASH_REDIS_REST_URL:'',UPSTASH_REDIS_REST_TOKEN:'',NEXT_TELEMETRY_DISABLED:'1',OPERATIONAL_METRICS_ENABLED:'true'},
      stdio:['ignore',log.fd,log.fd],
    });
    async function cookie(id:string,role:string){return `next-auth.session-token=${await encode({secret,token:{id,sub:id,role,email:`${id}@fixture.invalid`},maxAge:3600})}`;}
    const cookies={admin:await cookie(admin,'ADMIN'),staff:await cookie(staff,'STAFF'),customer:await cookie(customer,'CUSTOMER')};
    async function call(route:string,options:{cookie?:string;body?:unknown;cron?:boolean;origin?:string;method?:string}={}){
      const headers:Record<string,string>={};if(options.cookie)headers.cookie=options.cookie;if(options.cron)headers.authorization='Bearer fixture-cron';
      if(options.body!==undefined){headers['content-type']='application/json';headers.origin=options.origin??base;}
      const response=await fetch(base+route,{method:options.method??(options.body!==undefined?'POST':'GET'),headers,
        body:options.body===undefined?undefined:JSON.stringify(options.body),redirect:'manual',signal:AbortSignal.timeout(15000)});
      const text=await response.text();let data:Record<string,unknown>={};try{data=JSON.parse(text);}catch{/* HTML page responses are expected. */}
      return {response,data,text};
    }
    let ready=false;
    const startupDeadline=Date.now()+15000;
    for(let i=0;i<100&&Date.now()<startupDeadline;i++){try{if((await call('/api/cron/background-job-status')).response.status===401){ready=true;break;}}catch{/* Wait for Next.js. */}await new Promise(resolve=>setTimeout(resolve,100));}
    assert.ok(ready,'Production server failed to start');
    assert.equal((await call('/api/admin/operations')).response.status,401);
    assert.equal((await call('/api/admin/operations',{cookie:cookies.customer})).response.status,403);
    assert.equal((await call('/api/admin/operations',{cookie:cookies.staff})).response.status,403);
    const overview=await call('/api/admin/operations',{cookie:cookies.admin});assert.equal(overview.response.status,200,overview.text);
    assert.equal(overview.response.headers.get('cache-control'),'no-store');assert.ok((overview.data.pools as {instances:unknown[]}).instances.length>0);
    const html=await call('/admin/operations',{cookie:cookies.admin});assert.equal(html.response.status,200);assert.ok(html.text.includes('Vận hành hệ thống'));
    assert.ok([303,307,308].includes((await call('/admin/operations',{cookie:cookies.staff})).response.status));
    checks.push({case:'operations page and API role boundaries',status:'PASS'});
    const publicList=await call(`/api/products?category=${encodeURIComponent(prefix)}`);assert.equal(publicList.response.status,200);assert.equal((publicList.data.products as unknown[]).length,48);
    assert.ok([401,403].includes((await call('/api/products?all=true')).response.status));
    assert.equal((await call(`/api/products?id=${prefix}-private`)).response.status,404);
    assert.equal((await call(`/api/products?id=${prefix}-private&all=true`,{cookie:cookies.staff})).response.status,403);
    assert.equal((await call(`/api/products?id=${prefix}-private&all=true`,{cookie:cookies.admin})).response.status,200);
    const second=await call(`/api/products?category=${encodeURIComponent(prefix)}&page=2`);assert.equal((second.data.products as unknown[]).length,7);
    checks.push({case:'public catalog bounds and operator-only all=true',status:'PASS'});
    assert.equal((await call('/api/admin/orders',{cookie:cookies.customer})).response.status,403);
    const orders=await call(`/api/admin/orders?q=${prefix}&limit=2`,{cookie:cookies.staff});assert.equal(orders.response.status,200);assert.equal((orders.data.orders as unknown[]).length,2);assert.ok(orders.data.nextCursor);
    checks.push({case:'staff order permission and cursor page',status:'PASS'});
    const body={range:'month',idempotencyKey:randomUUID()};
    assert.equal((await call('/api/admin/background-jobs',{cookie:cookies.staff,body})).response.status,403);
    assert.equal((await call('/api/admin/background-jobs',{cookie:cookies.admin,body,origin:'https://attacker.invalid'})).response.status,403);
    const enqueue=await call('/api/admin/background-jobs',{cookie:cookies.admin,body});assert.equal(enqueue.response.status,202,enqueue.text);const id=String(enqueue.data.id);
    assert.equal((await call('/api/admin/background-jobs',{cookie:cookies.admin,body})).data.id,id);
    assert.equal((await call('/api/cron/process-background-jobs',{body:{}})).response.status,401);
    assert.equal((await call('/api/cron/process-background-jobs',{cron:true,body:{}})).response.status,200);
    const completed=await call(`/api/admin/background-jobs/${id}`,{cookie:cookies.admin});assert.equal(completed.data.status,'SUCCEEDED');assert.ok(completed.data.result);
    assert.ok(!JSON.stringify(completed.data.result).includes('customerName'));
    checks.push({case:'durable report enqueue, processing and safe result inspection',status:'PASS'});
    const row=await db.adminAuditLog.findUniqueOrThrow({where:{id}});
    await db.adminAuditLog.update({where:{id},data:{afterState:{...(row.afterState as Record<string,unknown>),status:'FAILED',lastError:'NETWORK: fixture',leaseToken:null,leaseExpiresAt:null}}});
    const current=await call(`/api/admin/background-jobs/${id}`,{cookie:cookies.admin});
    const retryBody={revision:current.data.revision,reason:'Reviewed by synthetic smoke operator'};
    assert.equal((await call(`/api/admin/background-jobs/${id}/retry`,{cookie:cookies.customer,body:retryBody})).response.status,403);
    assert.equal((await call(`/api/admin/background-jobs/${id}/retry`,{cookie:cookies.admin,body:{...retryBody,revision:completed.data.revision}})).response.status,409);
    assert.equal((await call(`/api/admin/background-jobs/${id}/retry`,{cookie:cookies.admin,body:retryBody})).response.status,200);
    assert.equal((await call(`/api/admin/background-jobs/${id}/retry`,{cookie:cookies.admin,body:retryBody})).data.replay,true);
    assert.equal(await db.adminAuditLog.count({where:{entityId:id,action:'BACKGROUND_JOB_RETRY'}}),1);
    const telegram=await db.adminAuditLog.create({data:{operationKey:`${prefix}-telegram`,actorId:'system:fixture',actorRole:'SYSTEM',action:'TELEGRAM_OUTBOX',entityType:'ORDER',entityId:prefix,
      afterState:{...createTelegramOutboxDocument({eventType:'ORDER_CREATED',payload:{text:'Synthetic fixture'}},new Date()),status:'FAILED',lastError:'NETWORK: fixture'} as unknown as Prisma.InputJsonValue}});
    const telegramDetails=await call(`/api/admin/background-jobs/${telegram.id}`,{cookie:cookies.admin});
    const telegramRetry={revision:telegramDetails.data.revision,reason:'Reviewed duplicate delivery implications'};
    assert.equal((await call(`/api/admin/background-jobs/${telegram.id}/retry`,{cookie:cookies.admin,body:telegramRetry})).response.status,400);
    assert.equal((await call(`/api/admin/background-jobs/${telegram.id}/retry`,{cookie:cookies.admin,body:{...telegramRetry,confirmedDuplicateRisk:true}})).response.status,200);
    checks.push({case:'audited retry, stale revision and duplicate-delivery acknowledgment',status:'PASS'});
    const health=await call('/api/cron/background-job-status',{cron:true});assert.equal(health.response.status,200);assert.equal(health.data.distributedRedisRequired,false);
    for(const [route,status]of[['/api/orders',400],['/api/wallet/pay',401],['/api/webhooks/sepay',401]]as const){const response=await call(route,{body:{}});assert.equal(response.response.status,status);assert.equal(response.response.headers.get('x-request-id')?.length,36);}
    const metrics=await call('/api/admin/operations',{cookie:cookies.admin});assert.ok((metrics.data.metrics as {series:Array<{label:string}>}).series.some(row=>row.label==='POST /api/orders'));
    assert.ok((metrics.data.metrics as {series:Array<{label:string}>}).series.some(row=>row.label==='POST /api/webhooks/sepay'));
    checks.push({case:'production metrics retain rejection behavior and local pool data',status:'PASS'});
    await db.user.update({where:{id:admin},data:{role:'CUSTOMER'}});
    assert.equal((await call('/api/admin/operations',{cookie:cookies.admin})).response.status,403);
    await db.user.update({where:{id:admin},data:{role:'ADMIN',isBlocked:true}});
    assert.equal((await call('/api/admin/operations',{cookie:cookies.admin})).response.status,401);
    checks.push({case:'existing JWT loses access after demotion and blocking',status:'PASS'});
    const report={generatedAt:new Date().toISOString(),runtime:process.version,status:'PASS',checks,
      notes:['Loopback-only next start, dummy identities and JWT secrets','No external email, Telegram or payment calls','SSR HTML and HTTP behavior tested; not a full browser interaction test']};
    await fs.writeFile('docs/verification/optimization-production-smoke.json',JSON.stringify(report,null,2)+'\n');console.info(JSON.stringify(report));
  }catch(error){console.error((await fs.readFile(path.join(scratch,'server.log'),'utf8')).slice(-6000));throw error;}
  finally {
    if(child){child.kill('SIGTERM');await Promise.race([new Promise(resolve=>child!.once('exit',resolve)),new Promise(resolve=>setTimeout(resolve,5000))]);if(child.exitCode===null)child.kill('SIGKILL');}
    await log.close();
    const rows=await db.adminAuditLog.findMany({where:{OR:[{actorId:admin},{entityId:prefix}]},select:{id:true}});
    await db.adminAuditLog.deleteMany({where:{OR:[{actorId:admin},{entityId:prefix},{entityId:{in:rows.map(row=>row.id)}}]}});
    await db.staffPermission.deleteMany({where:{userId:{in:users}}});await db.order.deleteMany({where:{id:{startsWith:prefix}}});
    await db.product.deleteMany({where:{id:{startsWith:prefix}}});await db.user.deleteMany({where:{id:{in:users}}});await db.$disconnect();await fs.rm(scratch,{recursive:true,force:true});
  }
}
main().catch(error=>{console.error(error instanceof Error?error.message:'Production smoke failed');process.exitCode=1;});
