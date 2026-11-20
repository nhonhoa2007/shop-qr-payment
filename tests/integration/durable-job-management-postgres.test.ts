import { after,it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Prisma,PrismaClient } from '@prisma/client';
import { processBackgroundQueue,enqueueAnalyticsReport } from '@server/modules/background-jobs/durable-job.service';
import { enqueueTelegramOutbox } from '@server/modules/telegram/telegram-outbox.service';
import { createReportJob } from '@server/modules/background-jobs/durable-job.types';
import { jobRevision,retryManagedJob,listManagedJobs,getManagedJob } from '@server/modules/background-jobs/job-management.service';
import { listAdminAuditLogs } from '@server/modules/admin/audit-log.service';

const db=new PrismaClient();
after(async()=>{await db.$disconnect();});
function scoped(actorId:string) {
  return new Proxy(db,{get(target,key) {
    if(key==='adminAuditLog')return {...target.adminAuditLog,findMany:(args:Prisma.AdminAuditLogFindManyArgs)=>target.adminAuditLog.findMany({
      ...args,where:{AND:[args.where??{},{entityId:actorId}]},
    })};
    const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }});
}
async function cleanup(actorId:string) {
  const rows=await db.adminAuditLog.findMany({where:{entityId:actorId},select:{id:true}});
  await db.adminAuditLog.deleteMany({where:{OR:[{entityId:actorId},{entityId:{in:rows.map(row=>row.id)}}]}});
}
it('PostgreSQL: idempotent report enqueue survives concurrent transactions and detects key reuse with different input',async()=>{
  const actor=`report-${randomUUID()}`;const key=randomUUID();
  try {
    const results=await Promise.all([enqueueAnalyticsReport(db,actor,'month',key),enqueueAnalyticsReport(db,actor,'month',key)]);
    assert.equal(results.filter(result=>result.created).length,1);assert.equal(results[0].id,results[1].id);
    await assert.rejects(enqueueAnalyticsReport(db,actor,'today',key),/IDEMPOTENCY_CONFLICT/);
    const replay=await enqueueAnalyticsReport(db,actor,'month',key);assert.equal(replay.created,false);
  }finally{await cleanup(actor);}
});
it('PostgreSQL: duplicate Telegram enqueue does not abort its parent business transaction',async()=>{
  const actor=`telegram-enqueue-${randomUUID()}`;
  try {
    const input={eventType:'ORDER_CREATED' as const,orderId:actor,orderCode:actor,payload:{text:'fixture'}};
    const results=await Promise.all([0,1].map(()=>db.$transaction(async tx=>{
      const result=await enqueueTelegramOutbox(tx as unknown as Parameters<typeof enqueueTelegramOutbox>[0],input);
      assert.equal(await tx.adminAuditLog.count({where:{entityId:actor}}),1);return result;
    })));
    assert.equal(results.filter(result=>result.created).length,1);
  }finally{await cleanup(actor);}
});
it('PostgreSQL: shared engine persists retries, respects retry time and completes a report after restart',async()=>{
  const actor=`report-retry-${randomUUID()}`;const now=new Date();
  try {
    const row=await enqueueAnalyticsReport(db,actor,'month',randomUUID(),now);
    const failed=await processBackgroundQueue({db:scoped(actor),now:()=>now,report:async()=>{throw new Error('credential must not be stored');}});
    assert.equal(failed.retried,1);
    const stored=await db.adminAuditLog.findUniqueOrThrow({where:{id:row.id}});
    assert.equal((stored.afterState as {status:string}).status,'RETRY');assert.ok(!JSON.stringify(stored.afterState).includes('credential'));
    let calls=0;const report=async()=>{calls++;return {summary:{totalRevenue:42}};};
    assert.equal((await processBackgroundQueue({db:scoped(actor),now:()=>now,report})).claimed,0);assert.equal(calls,0);
    const later=new Date(+now+61000);
    assert.equal((await processBackgroundQueue({db:scoped(actor),now:()=>later,report})).completed,1);
    assert.equal(calls,1);assert.equal((await getManagedJob(db,row.id)).status,'SUCCEEDED');
    assert.deepEqual((await getManagedJob(db,row.id)).result,{summary:{totalRevenue:42}});
  }finally{await cleanup(actor);}
});
it('PostgreSQL: two report workers cannot hold the same lease',async()=>{
  const actor=`report-lease-${randomUUID()}`;
  try {
    await enqueueAnalyticsReport(db,actor,'month',randomUUID());
    let entered!:()=>void;let release!:()=>void;let calls=0;
    const start=new Promise<void>(resolve=>{entered=resolve;});const block=new Promise<void>(resolve=>{release=resolve;});
    const first=processBackgroundQueue({db:scoped(actor),report:async()=>{calls++;entered();await block;return {summary:{}};}});
    await Promise.race([start,first.then(()=>{throw new Error('No report claimed');})]);
    try {assert.equal((await processBackgroundQueue({db:scoped(actor),report:async()=>{calls++;return {};}})).claimed,0);}
    finally{release();}
    assert.equal((await first).completed,1);assert.equal(calls,1);
  }finally{await cleanup(actor);}
});
it('PostgreSQL: manual retries are audited, revision-guarded, idempotent and keep private payloads out of DTOs',async()=>{
  const actor=`report-admin-${randomUUID()}`;const now=new Date();
  try {
    const row=await enqueueAnalyticsReport(db,actor,'month',randomUUID());
    const failed={...createReportJob('month',now),status:'FAILED',lastError:'NETWORK: fixture'};
    await db.adminAuditLog.update({where:{id:row.id},data:{afterState:failed}});
    const stored=await db.adminAuditLog.findUniqueOrThrow({where:{id:row.id}});const revision=jobRevision(stored.afterState);
    const input={id:row.id,revision,reason:'Reviewed fixture and requested retry',actorId:actor};
    const results=await Promise.allSettled([retryManagedJob(db,input,now),retryManagedJob(db,input,now)]);
    assert.ok(results.some(result=>result.status==='fulfilled'));
    const journal=await db.adminAuditLog.findMany({where:{entityId:row.id,action:'BACKGROUND_JOB_RETRY'}});assert.equal(journal.length,1);
    assert.equal((await retryManagedJob(db,input,now)).replay,true);
    const next=await db.adminAuditLog.findUniqueOrThrow({where:{id:row.id}});assert.equal((next.afterState as {status:string}).status,'RETRY');
    await assert.rejects(retryManagedJob(db,{...input,revision:'f'.repeat(64)},now));
    const jobs=await listManagedJobs(db,{limit:100});const dto=jobs.jobs.find(job=>job.id===row.id)!;
    assert.equal('payload' in dto,false);assert.equal('lastError' in dto,false);
    const audit=await listAdminAuditLogs(db,{entityId:actor,limit:100});assert.equal(audit.logs.some(log=>log.action==='BACKGROUND_JOB'),false);
  }finally{await cleanup(actor);}
});
it('PostgreSQL: malformed jobs beyond terminal rows are eventually validated with a persistent cursor',async()=>{
  const actor=`report-scan-${randomUUID()}`;const now=new Date();
  try {
    await db.adminAuditLog.deleteMany({where:{operationKey:'background:scan:BACKGROUND_JOB'}});
    await db.adminAuditLog.createMany({data:Array.from({length:4},(_,i)=>({id:`${actor}-${i}`,operationKey:`${actor}-${i}`,
      actorId:actor,actorRole:'SYSTEM',action:'BACKGROUND_JOB',entityType:'ANALYTICS',entityId:actor,
      createdAt:new Date(+now+i),afterState:i===3?{kind:'BACKGROUND_JOB',version:99}:{...createReportJob('month',now),status:'SUCCEEDED',completedAt:now.toISOString(),result:{summary:{}}},
    }))});
    for(let i=0;i<4;i++)await processBackgroundQueue({db:scoped(actor),batchSize:1,report:async()=>({})});
    const last=await db.adminAuditLog.findUniqueOrThrow({where:{id:`${actor}-3`}});
    assert.equal((last.afterState as {status:string}).status,'FAILED');
    assert.deepEqual(last.beforeState,{kind:'BACKGROUND_JOB',version:99});
    await assert.rejects(retryManagedJob(db,{id:last.id,revision:jobRevision(last.afterState),reason:'Invalid payload must not be retried',actorId:actor}));
  }finally{await cleanup(actor);}
});
it('PostgreSQL: null job documents are quarantined rather than left pending forever',async()=>{
  const actor=`report-null-${randomUUID()}`;
  try {
    await db.adminAuditLog.deleteMany({where:{operationKey:'background:scan:BACKGROUND_JOB'}});
    await db.adminAuditLog.createMany({data:[Prisma.JsonNull,Prisma.DbNull].map((afterState,i)=>({id:`${actor}-${i}`,operationKey:`${actor}-${i}`,actorId:actor,actorRole:'SYSTEM',
      action:'BACKGROUND_JOB',entityType:'ANALYTICS',entityId:actor,afterState}))});
    const result=await processBackgroundQueue({db:scoped(actor),batchSize:50,report:async()=>{throw new Error('must not run');}});
    assert.equal(result.failed,2);
    const rows=await db.adminAuditLog.findMany({where:{entityId:actor}});assert.ok(rows.every(row=>(row.afterState as {status:string}).status==='FAILED'));
  }finally{await cleanup(actor);}
});
it('PostgreSQL: a report enqueue rolls back with its parent transaction',async()=>{
  const actor=`report-rollback-${randomUUID()}`;
  try {
    await assert.rejects(db.$transaction(async tx=>{await enqueueAnalyticsReport(tx,actor,'month',randomUUID());throw new Error('parent rollback');}),/parent rollback/);
    assert.equal(await db.adminAuditLog.count({where:{entityId:actor}}),0);
  }finally{await cleanup(actor);}
});
