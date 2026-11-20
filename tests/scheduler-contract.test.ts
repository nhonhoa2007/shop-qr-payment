import {it}from'node:test';
import assert from'node:assert/strict';
import fs from'node:fs';
it('schedules all processors and prevents a daily-only order expiry configuration',()=>{
  const config=JSON.parse(fs.readFileSync('vercel.json','utf8')) as{crons:Array<{path:string;schedule:string}>};
  assert.equal(config.crons.find(job=>job.path==='/api/cron/expire-orders')?.schedule,'* * * * *');
  for(const job of config.crons)assert.ok(fs.existsSync(`src/app${job.path}/route.ts`));
  assert.deepEqual(JSON.parse(fs.readFileSync('deploy/vercel-external-scheduler.json','utf8')).crons,[]);
  const workflow=fs.readFileSync('.github/workflows/expire-orders-cron.yml','utf8');
  for(const name of ['expire-orders','process-telegram-outbox','process-background-jobs'])assert.ok(workflow.includes(name));
  assert.ok(!workflow.includes('?secret='));
});
