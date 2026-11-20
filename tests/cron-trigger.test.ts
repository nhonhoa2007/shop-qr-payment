import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import {
  readCronConfiguration,
  triggerCronJob,
} from '../scripts/trigger-cron-job.mjs';

const config = (extra: Record<string, string> = {}) => readCronConfiguration({
  APP_URL: 'https://shop.example/',
  CRON_SECRET: 'fixture-cron-secret',
  CRON_ENDPOINT: 'expire-orders',
  ...extra,
});
const success = () => Response.json({ success: true, expiredCount: 2, hasMore: false });
const servers: Server[] = [];
const directories: string[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
  await Promise.all(directories.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

it('validates configuration before any request and never echoes secret values', () => {
  for (const extra of [
    { APP_URL: '' }, { CRON_SECRET: '' }, { CRON_SECRET: 'private\nheader' },
    { APP_URL: 'http://public.example' }, { APP_URL: 'https://user:private@shop.example' },
    { APP_URL: 'https://shop.example?secret=private' }, { APP_URL: 'https://shop.example/#private' },
    { CRON_ENDPOINT: '../orders' }, { CRON_MAX_ATTEMPTS: '0' },
    { CRON_TIMEOUT_SECONDS: 'NaN' }, { CRON_TIMEOUT_SECONDS: '601' },
  ]) {
    assert.throws(() => config(extra), error => error instanceof Error && !error.message.includes('private'));
  }
});

it('sends a bearer-authenticated POST without following redirects or exposing response payloads', async () => {
  let called = 0;
  const events: unknown[] = [];
  const result = await triggerCronJob(config(), {
    fetch: async (url: string, options: RequestInit) => {
      called++;
      assert.equal(url, 'https://shop.example/api/cron/expire-orders');
      assert.equal(options.method, 'POST');
      assert.equal(options.redirect, 'manual');
      assert.equal(new Headers(options.headers).get('authorization'), 'Bearer fixture-cron-secret');
      assert.ok(options.signal);
      return Response.json({ success: true, expiredCount: 2, private: 'never-log-this' });
    },
    log: (event: unknown) => events.push(event),
  });
  assert.equal(called, 1);
  assert.deepEqual(result.counters, { expiredCount: 2 });
  assert.ok(!JSON.stringify(events).includes('never-log-this'));
  assert.ok(!JSON.stringify(events).includes('fixture-cron-secret'));
});

it('retries transient failures and respects a bounded Retry-After', async () => {
  let calls = 0;
  const waits: number[] = [];
  const result = await triggerCronJob(config(), {
    fetch: async () => ++calls === 1
      ? new Response('private upstream error', { status: 503, headers: { 'retry-after': '2' } })
      : success(),
    wait: async (milliseconds: number) => { waits.push(milliseconds); },
    log: () => {},
  });
  assert.equal(result.attempts, 2);
  assert.deepEqual(waits, [2000]);
});

it('retries transport errors within the attempt budget without logging exception details', async () => {
  let calls = 0;
  const events: unknown[] = [];
  await assert.rejects(triggerCronJob(config({ CRON_MAX_ATTEMPTS: '2' }), {
    fetch: async () => { calls++; throw new Error('private-token-in-transport-error'); },
    wait: async () => {}, log: (event: unknown) => events.push(event),
  }), (error: Error) => !error.message.includes('private-token'));
  assert.equal(calls, 2);
  assert.ok(!JSON.stringify(events).includes('private-token'));
});

it('retries retryable status codes and caps excessive Retry-After delays', async () => {
  for (const status of [408, 429, 500, 502, 503, 504]) {
    let calls = 0;
    const waits: number[] = [];
    await triggerCronJob(config(), {
      fetch: async () => ++calls === 1 ? new Response(null, { status, headers: { 'retry-after': '3600' } }) : success(),
      wait: async (milliseconds: number) => { waits.push(milliseconds); }, log: () => {},
    });
    assert.equal(calls, 2);
    assert.deepEqual(waits, [30_000]);
  }
});

it('honors an HTTP-date Retry-After without trusting arbitrary error bodies', async () => {
  const now = Date.UTC(2026, 10, 20);
  let calls = 0;
  const waits: number[] = [];
  await triggerCronJob(config(), {
    now: () => now,
    fetch: async () => ++calls === 1
      ? new Response('untrusted retry instructions', { status: 429, headers: { 'retry-after': new Date(now + 5000).toUTCString() } })
      : success(),
    wait: async (milliseconds: number) => { waits.push(milliseconds); }, log: () => {},
  });
  assert.deepEqual(waits, [5000]);
});

it('does not retry auth errors, missing endpoints or redirects', async () => {
  for (const status of [301, 302, 307, 400, 401, 403, 404]) {
    let calls = 0;
    await assert.rejects(triggerCronJob(config(), {
      fetch: async () => { calls++; return new Response('private-error', { status }); },
      wait: async () => { assert.fail('permanent errors must not be retried'); }, log: () => {},
    }));
    assert.equal(calls, 1);
  }
});

it('rejects HTML, unsuccessful application responses, malformed counts and oversized bodies', async () => {
  for (const response of [
    new Response('<html>login</html>', { headers: { 'content-type': 'text/html' } }),
    Response.json({ success: false, expiredCount: 0 }),
    Response.json({ success: true, expiredCount: -1 }),
    Response.json({ success: true }),
    new Response('{bad-json', { headers: { 'content-type': 'application/json' } }),
    new Response(' '.repeat(65_537), { headers: { 'content-type': 'application/json' } }),
  ]) {
    let calls = 0;
    await assert.rejects(triggerCronJob(config(), {
      fetch: async () => { calls++; return response; }, wait: async () => {}, log: () => {},
    }));
    assert.equal(calls, 1);
  }
});

it('accepts each processor contract without rerunning completed batches or failed terminal deliveries', async () => {
  for (const [endpoint, payload] of [
    ['expire-orders', { success: true, expiredCount: 50, hasMore: true }],
    ['process-telegram-outbox', { success: true, sent: 0, failed: 1 }],
    ['process-background-jobs', { success: true, completed: 1, failed: 0 }],
  ] as const) {
    let calls = 0;
    const result = await triggerCronJob(config({ CRON_ENDPOINT: endpoint }), {
      fetch: async () => { calls++; return Response.json(payload); }, log: () => {},
    });
    assert.equal(calls, 1);
    assert.equal(result.endpoint, endpoint);
  }
});

it('does not rerun a successful processor if diagnostic output fails', async () => {
  let calls = 0;
  const result = await triggerCronJob(config(), {
    fetch: async () => { calls++; return success(); },
    log: () => { throw new Error('diagnostic sink unavailable'); },
  });
  assert.equal(calls, 1);
  assert.equal(result.counters.expiredCount, 2);
});

it('preserves an optional deployment base path when building the endpoint URL', () => {
  assert.equal(config({ APP_URL: 'https://shop.example/store/' }).url, 'https://shop.example/store/api/cron/expire-orders');
});

it('runs the workflow entry point against loopback and writes a sanitized step summary', async () => {
  const received: Array<{ method?: string; url?: string; authorization?: string }> = [];
  const server = createServer((request, response) => {
    received.push({ method: request.method, url: request.url, authorization: request.headers.authorization });
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ success: true, expiredCount: 3, private: 'private-provider-body' }));
  });
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const dir = await mkdtemp(path.join(tmpdir(), 'shop-qr-cron-ci-'));
  directories.push(dir);
  const summaryPath = path.join(dir, 'summary.md');
  const { stdout, stderr } = await promisify(execFile)(process.execPath, ['scripts/trigger-cron-job.mjs'], {
    cwd: process.cwd(),
    env: { APP_URL: `http://127.0.0.1:${address.port}`, CRON_SECRET: 'fixture-secret',
      CRON_ENDPOINT: 'expire-orders', GITHUB_STEP_SUMMARY: summaryPath },
    timeout: 10_000,
  });
  assert.deepEqual(received, [{ method: 'POST', url: '/api/cron/expire-orders', authorization: 'Bearer fixture-secret' }]);
  const summary = await readFile(summaryPath, 'utf8');
  assert.match(summary, /expiredCount.*3/);
  assert.match(summary, /PASS/);
  assert.ok(!`${stdout}${stderr}${summary}`.includes('fixture-secret'));
  assert.ok(!`${stdout}${stderr}${summary}`.includes('private-provider-body'));
});

it('bounds a real slow request and exits nonzero with a failed summary', async () => {
  const server = createServer(() => { /* Deliberately never responds. */ });
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const dir = await mkdtemp(path.join(tmpdir(), 'shop-qr-cron-timeout-'));
  directories.push(dir);
  const summaryPath = path.join(dir, 'summary.md');
  await assert.rejects(promisify(execFile)(process.execPath, ['scripts/trigger-cron-job.mjs'], {
    cwd: process.cwd(),
    env: { APP_URL: `http://127.0.0.1:${address.port}`, CRON_SECRET: 'fixture-secret',
      CRON_ENDPOINT: 'expire-orders', CRON_TIMEOUT_SECONDS: '1', CRON_MAX_ATTEMPTS: '1', GITHUB_STEP_SUMMARY: summaryPath },
    timeout: 5000,
  }), (error: Error & { code?: number }) => error.code === 1 && !error.message.includes('fixture-secret'));
  assert.match(await readFile(summaryPath, 'utf8'), /FAIL/);
});
