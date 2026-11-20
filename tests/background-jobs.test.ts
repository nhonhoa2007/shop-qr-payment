import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { runBackgroundJob, type BackgroundJobEvent } from '@server/infrastructure/background-job';
import { runBackgroundCycle } from '@server/modules/background-jobs/background-jobs.service';
import { createExpireOrdersHandler } from '@server/modules/orders/expire-orders.controller';

describe('Background job lifecycle', () => {
  it('reports duration and counters without leaking result payloads', async () => {
    const events: BackgroundJobEvent[] = [];
    let time = 10;
    const result = await runBackgroundJob({ name: 'test-job', version: 1,
      run: async () => { time = 25; return { sent: 2, text: 'private payload', token: 'secret' }; },
    }, { now: () => time, report: (event) => events.push(event) });
    assert.equal(result.sent, 2);
    assert.deepEqual(events, [{ event: 'background_job', job: 'test-job', version: 1,
      status: 'completed', durationMs: 15, counts: { sent: 2 } }]);
  });

  it('rethrows a job failure while keeping its message out of telemetry', async () => {
    const events: BackgroundJobEvent[] = [];
    const error = new Error('database password is secret');
    await assert.rejects(runBackgroundJob({ name: 'test-job', version: 1,
      run: async () => { throw error; },
    }, { report: (event) => events.push(event) }), (caught) => caught === error);
    assert.equal(events[0].status, 'failed');
    assert.ok(!JSON.stringify(events).includes('password'));
  });

  it('runs later jobs after a failure and never overlaps jobs in one cycle', async () => {
    const steps: string[] = [];
    const result = await runBackgroundCycle([
      { name: 'first', version: 1, run: async () => { steps.push('first'); throw new Error('offline'); } },
      { name: 'second', version: 1, run: async () => { steps.push('second'); return { sent: 1 }; } },
    ]);
    assert.deepEqual(steps, ['first', 'second']);
    assert.deepEqual(result, { success: false, results: [
      { job: 'first', success: false }, { job: 'second', success: true },
    ] });
  });

  it('does not start another job after shutdown is requested', async () => {
    const stop = new AbortController();
    const result = await runBackgroundCycle([
      { name: 'first', version: 1, run: async () => { stop.abort(); return {}; } },
      { name: 'second', version: 1, run: async () => { throw new Error('must not run'); } },
    ], { signal: stop.signal });
    assert.deepEqual(result.results, [{ job: 'first', success: true }]);
  });
});

describe('Order expiry cron handler', () => {
  const priorSecret = process.env.CRON_SECRET;
  afterEach(() => {
    if (priorSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = priorSecret;
  });
  const counts = { scanned: 2, expiredCount: 1, skipped: 1, failed: 0, expiredTopups: 0, hasMore: false };

  it('authenticates before touching storage, including when the secret is missing', async () => {
    const handler = createExpireOrdersHandler(async () => { throw new Error('must not run'); });
    delete process.env.CRON_SECRET;
    assert.equal((await handler(new Request('http://localhost/cron'))).status, 401);
    process.env.CRON_SECRET = 'test-secret';
    assert.equal((await handler(new Request('http://localhost/cron', {
      headers: { authorization: 'Bearer incorrect' },
    }))).status, 401);
  });

  it('returns processing counts with a fresh request ID, timings and no-store', async () => {
    process.env.CRON_SECRET = 'test-secret';
    const response = await createExpireOrdersHandler(async () => counts)(new Request('http://localhost/cron', {
      headers: { authorization: 'Bearer test-secret', 'x-request-id': 'untrusted' },
    }));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.match(response.headers.get('x-request-id')!, /^[a-f0-9-]{36}$/);
    assert.match(response.headers.get('server-timing')!, /^job;dur=\d/);
    assert.equal((await response.json()).expiredCount, 1);
  });

  it('reports partial transactional failures as a retryable 500', async () => {
    process.env.CRON_SECRET = 'test-secret';
    const response = await createExpireOrdersHandler(async () => ({ ...counts, failed: 1 }))(new Request('http://localhost/cron', {
      headers: { authorization: 'Bearer test-secret' },
    }));
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: 'Order expiry processing failed' });
  });
});

it('returns only aggregate operational status, without order or outbox payloads', async () => {
  const { getBackgroundJobStatus } = await import('@server/modules/background-jobs/background-jobs-status.service');
  const now = new Date('2026-11-20T00:10:00.000Z');
  const fake = {
    order: { count: async () => 2, findFirst: async () => ({ expiresAt: new Date('2026-11-20T00:00:00.000Z') }) },
    adminAuditLog: { count: async () => 3, findFirst: async () => ({ createdAt: new Date('2026-11-20T00:00:00.000Z') }) },
  } as unknown as Parameters<typeof getBackgroundJobStatus>[0];
  const result = await getBackgroundJobStatus(fake, now);
  assert.equal(result.expiredOrders, 2);
  assert.equal(result.oldestExpiredOrderLagMs, 5 * 60_000);
  assert.equal(result.oldestActiveOutboxAgeMs, 10 * 60_000);
  assert.ok(!JSON.stringify(result).includes('payload'));
});

it('records partial-failure counters once before signaling a failed job', async () => {
  const events: BackgroundJobEvent[] = [];
  await assert.rejects(runBackgroundJob({ name: 'partial', version: 1,
    run: async () => ({ expiredCount: 2, failed: 1, privateText: 'hidden' }),
    isFailure: (result) => result.failed > 0,
  }, { report: (event) => events.push(event) }), /failed operations/);
  assert.equal(events.length, 1);
  assert.equal(events[0].status, 'failed');
  assert.deepEqual(events[0].counts, { expiredCount: 2, failed: 1 });
});
