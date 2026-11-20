import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { RedisClient, redis } from '@server/infrastructure/redis';
import { checkDistributedRateLimit } from '@server/infrastructure/rate-limit';

const originalFetch = globalThis.fetch;
const originalConfigured = redis.isRemoteConfigured;
const originalConsume = redis.consumeRateLimit;
const originalRequired = process.env.REQUIRE_DISTRIBUTED_REDIS;
afterEach(() => {
  globalThis.fetch = originalFetch;
  redis.isRemoteConfigured = originalConfigured;
  redis.consumeRateLimit = originalConsume;
  if (originalRequired === undefined) delete process.env.REQUIRE_DISTRIBUTED_REDIS;
  else process.env.REQUIRE_DISTRIBUTED_REDIS = originalRequired;
});

it('increments the remote quota and establishes its TTL in one request', async () => {
  const commands: unknown[][] = [];
  globalThis.fetch = async (_url, init) => {
    commands.push(JSON.parse(String(init?.body)));
    assert.ok(init?.signal);
    return Response.json({ result: [3, 7000] });
  };
  const result = await new RedisClient('https://redis.invalid', 'test-token').consumeRateLimit('quota', 10000);
  assert.deepEqual(result, { count: 3, ttlMs: 7000 });
  assert.equal(commands.length, 1);
  assert.equal(commands[0][0], 'EVAL');
  assert.match(String(commands[0][1]), /PEXPIRE/);
  assert.deepEqual(commands[0].slice(2), [1, 'quota', 10000]);
});

it('denies remote quota checks on transport failure instead of using a separate local counter', async () => {
  redis.isRemoteConfigured = () => true;
  redis.consumeRateLimit = async () => { throw new Error('transport failed'); };
  const result = await checkDistributedRateLimit('remote-failure', 100, 1000);
  assert.equal(result.allowed, false);
  assert.equal(result.remaining, 0);
  assert.equal(result.source, 'UNAVAILABLE');
});

it('uses remaining TTL instead of starting a new reset window on every request', async () => {
  redis.isRemoteConfigured = () => true;
  redis.consumeRateLimit = async () => ({ count: 2, ttlMs: 100 });
  const result = await checkDistributedRateLimit('existing-window', 2, 60000);
  assert.equal(result.allowed, true);
  assert.equal(result.remaining, 0);
  assert.ok(result.resetAt - Date.now() <= 100);
});

it('can require a shared backend and fail closed when it is not configured', async () => {
  process.env.REQUIRE_DISTRIBUTED_REDIS = 'true';
  redis.isRemoteConfigured = () => false;
  const result = await checkDistributedRateLimit('production-quota');
  assert.equal(result.allowed, false);
  assert.equal(result.source, 'UNAVAILABLE');
});

it('treats an invalid Redis quota response as unavailable', async () => {
  globalThis.fetch = async () => Response.json({ result: null });
  await assert.rejects(new RedisClient('https://redis.invalid', 'test').consumeRateLimit('quota', 1000), /unavailable/);
});

it('invalidates remote caches by cursor without issuing blocking KEYS', async () => {
  const commands: unknown[][] = [];
  globalThis.fetch = async (_url, init) => {
    const command = JSON.parse(String(init?.body)) as unknown[];
    commands.push(command);
    if (command[0] === 'DEL') return Response.json({ result: command.length - 1 });
    assert.equal(command[0], 'SCAN');
    return Response.json({ result: command[1] === '0'
      ? ['11', ['cache:products:1']]
      : ['0', ['cache:products:2']] });
  };
  const deleted = await new RedisClient('https://redis.invalid', 'test').delPattern('cache:products:*');
  assert.equal(deleted, 2);
  assert.equal(commands.filter((command) => command[0] === 'SCAN').length, 2);
  assert.ok(commands.every((command) => command[0] !== 'KEYS'));
});
