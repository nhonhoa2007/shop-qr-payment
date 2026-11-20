import { it } from 'node:test';
import assert from 'node:assert/strict';
import { NextResponse } from 'next/server';
import type { PrismaClient } from '@prisma/client';
import { createJobManagementHandlers } from '@server/modules/background-jobs/job-management.controller';
import { parseReportJob,createReportJob } from '@server/modules/background-jobs/durable-job.types';
import { adminOrderPageQuery } from '@server/modules/admin/order-pagination.service';
import { databaseConnectionUrl } from '@server/database/connection-config';
const request=(body:unknown,origin='http://localhost')=>new Request('http://localhost/api/admin/background-jobs',{method:'POST',headers:{'content-type':'application/json',origin},body:JSON.stringify(body)});
it('denies unauthenticated and staff job mutations before accessing storage',async()=>{
  const db=new Proxy({},{get(){throw new Error('storage must not be accessed');}}) as PrismaClient;
  const anonymous=createJobManagementHandlers({db,authenticate:async()=>({authorized:false,response:NextResponse.json({error:'Unauthorized'},{status:401})})});
  assert.equal((await anonymous.GET(new Request('http://localhost/api/admin/background-jobs'))).status,401);
  const staff=createJobManagementHandlers({db,authenticate:async()=>({authorized:true,user:{id:'staff',role:'STAFF'}})});
  assert.equal((await staff.POST(request({range:'month',idempotencyKey:'1234567890123456'}))).status,403);
});
it('rejects cross-origin, unknown fields, oversize and malformed report requests',async()=>{
  const handlers=createJobManagementHandlers({db:{} as PrismaClient,authenticate:async()=>({authorized:true,user:{id:'admin',role:'ADMIN'}})});
  assert.equal((await handlers.POST(request({range:'month',idempotencyKey:'1234567890123456'},'https://attacker.invalid'))).status,403);
  assert.equal((await handlers.POST(request({range:'month',idempotencyKey:'1234567890123456',actorId:'other'}))).status,400);
  assert.equal((await handlers.POST(request({range:'invalid',idempotencyKey:'1234567890123456'}))).status,400);
  assert.equal((await handlers.POST(request({text:'x'.repeat(9000)}))).status,413);
});
it('rejects unknown report versions and malformed durable payloads',()=>{
  const job=createReportJob('month');assert.ok(parseReportJob(job));
  assert.equal(parseReportJob({...job,version:2}),null);assert.equal(parseReportJob({...job,payload:{range:'month',secret:'hidden'}}),null);
  assert.equal(parseReportJob({...job,attemptCount:-1}),null);assert.equal(parseReportJob({...job,expiresAt:'not-a-date'}),null);
});
it('bounds order pages and rejects malformed cursors and filters',()=>{
  for(const input of [{limit:0},{limit:101},{status:'unknown'},{payment:'unknown'},{cursor:'not-json'},{query:'x'.repeat(121)}])assert.throws(()=>adminOrderPageQuery(input),RangeError);
  const query=adminOrderPageQuery({limit:20,status:'PENDING'});assert.ok(query);
});
it('caps connection pools while preserving explicit proxy parameters',()=>{
  const url=new URL(databaseConnectionUrl('postgresql://fixture:dummy@localhost/test?pgbouncer=true','4'));
  assert.equal(url.searchParams.get('connection_limit'),'4');assert.equal(url.searchParams.get('pgbouncer'),'true');assert.equal(url.searchParams.get('pool_timeout'),'10');
  assert.throws(()=>databaseConnectionUrl('postgresql://localhost/test','0'));assert.throws(()=>databaseConnectionUrl('mysql://localhost/test'));
});
it('does not accept a forged completed report without a persisted completion result',()=>{
  const job=createReportJob('month');assert.equal(parseReportJob({...job,status:'SUCCEEDED'}),null);
});
