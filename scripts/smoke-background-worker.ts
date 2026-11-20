import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {spawn}from'node:child_process';
import {randomUUID}from'node:crypto';
import {PrismaClient}from'@prisma/client';
import {enqueueAnalyticsReport}from'../src/server/modules/background-jobs/durable-job.service.ts';
async function main(){
  const url=new URL(process.env.DATABASE_URL??'');
  if(!['localhost','127.0.0.1','[::1]'].includes(url.hostname)||!url.pathname.startsWith('/optimize_'))throw new Error('Disposable local database required');
  const db=new PrismaClient();const actor=`worker-smoke-${randomUUID()}`;let output='';let errors='';
  const child=spawn(process.execPath,['--experimental-strip-types','--import','./scripts/register-alias.mjs','scripts/process-background-jobs.ts','--watch'],{
    env:{PATH:process.env.PATH,TZ:process.env.TZ??'Asia/Ho_Chi_Minh',NODE_ENV:'production',DATABASE_URL:process.env.DATABASE_URL!,DATABASE_CONNECTION_LIMIT:'5',
      BACKGROUND_WORKER_INTERVAL_MS:'1000',UPSTASH_REDIS_REST_URL:'',UPSTASH_REDIS_REST_TOKEN:'',OPERATIONAL_METRICS_ENABLED:'true'},stdio:['ignore','pipe','pipe']});
  let stopping=false;
  const closed=new Promise<number|null>((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
  child.stderr.on('data',chunk=>{errors+=chunk;});
  child.stdout.on('data',chunk=>{
    output+=chunk;
    if(!stopping&&output.split('\n').some(line=>{try{const e=JSON.parse(line);return e.event==='background_job'&&e.job==='reports'&&e.counts?.completed===1;}catch{return false;}})){
      stopping=true;child.kill('SIGTERM');
    }
  });
  const timer=setTimeout(()=>{child.kill('SIGKILL');},20000);
  try {
    const job=await enqueueAnalyticsReport(db,actor,'month',randomUUID());
    const code=await closed;assert.equal(code,0,errors+'\n'+output);assert.ok(stopping,'Report did not complete before shutdown');
    const stored=await db.adminAuditLog.findUniqueOrThrow({where:{id:job.id}});assert.equal((stored.afterState as {status:string}).status,'SUCCEEDED');
    const events=output.split('\n').flatMap(line=>{try{return[JSON.parse(line)];}catch{return[];}});
    const finished=events.filter(e=>e.event==='background_job'&&e.status==='completed').map(e=>e.job);
    for(const name of ['expire-orders','telegram-outbox','reports'])assert.ok(finished.includes(name));
    const report={generatedAt:new Date().toISOString(),runtime:process.version,status:'PASS',gracefulSigterm:true,completedJobs:finished,persistedReport:'SUCCEEDED',startupUsesTestsDirectory:false};
    await fs.writeFile('docs/verification/optimization-worker-smoke.json',JSON.stringify(report,null,2)+'\n');console.info(JSON.stringify(report));
  }finally{
    clearTimeout(timer);if(child.exitCode===null){child.kill('SIGKILL');await closed.catch(()=>{});}
    const rows=await db.adminAuditLog.findMany({where:{entityId:actor},select:{id:true}});
    await db.adminAuditLog.deleteMany({where:{OR:[{entityId:actor},{entityId:{in:rows.map(row=>row.id)}}]}});await db.$disconnect();
  }
}
main().catch(error=>{console.error(error instanceof Error?error.message:'Worker smoke failed');process.exitCode=1;});
