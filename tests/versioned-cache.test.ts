import { it,beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { redis } from '@server/infrastructure/redis';
import { readVersionedCache,writeVersionedCache,bumpCacheVersion } from '@server/infrastructure/versioned-cache';
import { fillCacheOnce } from '@server/infrastructure/cache-fill';
beforeEach(async()=>{await redis.flushall();});
it('rejects a stale fill racing an invalidation and accepts the new generation',async()=>{
  const old=await readVersionedCache<{price:string}>('catalog','query');await bumpCacheVersion('catalog');
  assert.equal(await writeVersionedCache(old,{price:'old'},60),false);
  const fresh=await readVersionedCache<{price:string}>('catalog','query');assert.equal(fresh.value,null);
  assert.equal(await writeVersionedCache(fresh,{price:'new'},60),true);
  assert.deepEqual((await readVersionedCache('catalog','query')).value,{price:'new'});
});
it('keeps independent queries and namespaces separate',async()=>{
  const a=await readVersionedCache('catalog','a');const b=await readVersionedCache('analytics','a');
  await writeVersionedCache(a,{id:1},60);await writeVersionedCache(b,{id:2},60);await bumpCacheVersion('catalog');
  assert.equal((await readVersionedCache('catalog','a')).value,null);assert.deepEqual((await readVersionedCache('analytics','a')).value,{id:2});
});
it('coalesces concurrent misses but does not reuse an older generation',async()=>{
  let release!:()=>void;const blocked=new Promise<void>(resolve=>{release=resolve;});let calls=0;
  const old=fillCacheOnce({key:'coalesce',version:'1'},async()=>{calls++;await blocked;return 1;});
  const duplicate=fillCacheOnce({key:'coalesce',version:'1'},async()=>{calls++;return 99;});
  const fresh=fillCacheOnce({key:'coalesce',version:'2'},async()=>{calls++;return 2;});release();
  assert.deepEqual(await Promise.all([old,duplicate,fresh]),[1,1,2]);assert.equal(calls,2);
});
it('clears a rejected in-flight load so a later request can recover',async()=>{
  await assert.rejects(fillCacheOnce({key:'recovery',version:'1'},async()=>{throw new Error('offline');}));
  assert.equal(await fillCacheOnce({key:'recovery',version:'1'},async()=>42),42);
});
it('uses unambiguous catalog query keys for delimiter-bearing filter values',async()=>{
  const {buildCatalogQueryCacheKey,normalizeCatalogQuery}=await import('@server/modules/catalog/catalog-query.service');
  assert.notEqual(buildCatalogQueryCacheKey(normalizeCatalogQuery({brand:['a,b']})),buildCatalogQueryCacheKey(normalizeCatalogQuery({brand:['a','b']})));
  assert.equal(buildCatalogQueryCacheKey(normalizeCatalogQuery({brand:['b','a']})),buildCatalogQueryCacheKey(normalizeCatalogQuery({brand:['a','b']})));
});
