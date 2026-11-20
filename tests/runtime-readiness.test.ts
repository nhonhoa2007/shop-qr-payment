import { it } from 'node:test';
import assert from 'node:assert/strict';
import { runtimeConfigurationIssues } from '@server/infrastructure/runtime-config';
import { quotaUnavailableResponse } from '@server/infrastructure/rate-limit-response';
it('requires shared Redis for a multi-instance production configuration',()=>{
  assert.ok(runtimeConfigurationIssues({DATABASE_URL:'postgresql://localhost/test',APP_INSTANCE_COUNT:'2'}).includes('Shared Redis is required for this configuration'));
  assert.deepEqual(runtimeConfigurationIssues({DATABASE_URL:'postgresql://localhost/test',APP_INSTANCE_COUNT:'2',REQUIRE_DISTRIBUTED_REDIS:'true',UPSTASH_REDIS_REST_URL:'https://fixture.invalid',UPSTASH_REDIS_REST_TOKEN:'fixture'}),[]);
});
it('reports configuration problems without printing connection URLs or tokens',()=>{
  const issues=runtimeConfigurationIssues({DATABASE_URL:'invalid-private-url',UPSTASH_REDIS_REST_URL:'invalid-secret',UPSTASH_REDIS_REST_TOKEN:'private-token',DATABASE_CONNECTION_LIMIT:'0'});
  assert.ok(issues.length>=2);assert.ok(!JSON.stringify(issues).includes('private-token'));assert.ok(!JSON.stringify(issues).includes('invalid-private-url'));
});
it('distinguishes quota infrastructure failure from an exhausted user quota',async()=>{
  assert.equal(quotaUnavailableResponse({source:'REDIS'}),null);
  const response=quotaUnavailableResponse({source:'UNAVAILABLE'})!;assert.equal(response.status,503);assert.equal(response.headers.get('retry-after'),'5');
  assert.ok((await response.json()).error);
});
