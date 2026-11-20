import {it}from'node:test';
import assert from'node:assert/strict';
import{refreshSessionIdentity}from'@server/modules/auth/session-identity.service';
it('replaces stale ADMIN claims with the current customer role',async()=>{
  const token=await refreshSessionIdentity({id:'fixture',role:'ADMIN',permissions:['orders']},async()=>({role:'CUSTOMER',isBlocked:false,staffPermissions:[]}));
  assert.equal(token.role,'CUSTOMER');assert.deepEqual(token.permissions,[]);
});
it('invalidates sessions for blocked, deleted and malformed identities',async()=>{
  await assert.rejects(refreshSessionIdentity({id:'fixture',role:'ADMIN'},async()=>({role:'ADMIN',isBlocked:true,staffPermissions:[]})),/Session no longer available/);
  await assert.rejects(refreshSessionIdentity({id:'fixture',role:'ADMIN'},async()=>null));
  await assert.rejects(refreshSessionIdentity({role:'ADMIN'},async()=>{throw new Error('must not read database');}));
});
it('refreshes staff permissions and does not grant unknown permission keys',async()=>{
  const token=await refreshSessionIdentity({id:'fixture',role:'ADMIN'},async()=>({role:'STAFF',isBlocked:false,staffPermissions:[{permission:'orders'},{permission:'administrator'}]}));
  assert.equal(token.role,'STAFF');assert.deepEqual(token.permissions,['orders']);
});
it('does not reuse stale authorization if the database check fails',async()=>{
  await assert.rejects(refreshSessionIdentity({id:'fixture',role:'ADMIN'},async()=>{throw new Error('storage unavailable');}));
});
