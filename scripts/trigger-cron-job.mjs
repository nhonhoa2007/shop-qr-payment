import { appendFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const PROCESSORS = {
  'expire-orders': 'expiredCount',
  'process-telegram-outbox': 'sent',
  'process-background-jobs': 'completed',
};
const COUNTERS = ['scanned', 'claimed', 'expiredCount', 'expiredTopups', 'sent', 'completed', 'retried', 'failed', 'skipped'];
const MAX_RESPONSE_BYTES = 65_536;

class CronTriggerError extends Error {
  constructor(code, { retryable = false, httpStatus = null, retryAfter = null } = {}) {
    super(code);
    this.code = code;
    this.retryable = retryable;
    this.httpStatus = httpStatus;
    this.retryAfter = retryAfter;
    this.attempts = 0;
  }
}

function positiveInteger(value, fallback, maximum, code) {
  const number = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(number) || number < 1 || number > maximum) throw new CronTriggerError(code);
  return number;
}

export function readCronConfiguration(env = process.env) {
  let url;
  try { url = new URL(env.APP_URL); } catch { throw new CronTriggerError('INVALID_APP_URL'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
    url.username || url.password || url.search || url.hash) throw new CronTriggerError('INVALID_APP_URL');
  const secret = env.CRON_SECRET;
  if (typeof secret !== 'string' || !secret || secret.length > 4096 || /[\u0000-\u0020\u007f-\uffff]/.test(secret)) {
    throw new CronTriggerError('INVALID_CRON_SECRET');
  }
  const endpoint = env.CRON_ENDPOINT ?? 'expire-orders';
  if (!Object.hasOwn(PROCESSORS, endpoint)) throw new CronTriggerError('INVALID_CRON_ENDPOINT');
  const timeoutMs = positiveInteger(env.CRON_TIMEOUT_SECONDS, 90, 600, 'INVALID_CRON_TIMEOUT') * 1000;
  const maxAttempts = positiveInteger(env.CRON_MAX_ATTEMPTS, 3, 5, 'INVALID_CRON_ATTEMPTS');
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/api/cron/${endpoint}`;
  return { url: url.href, secret, endpoint, timeoutMs, maxAttempts };
}

async function discardBody(response) {
  try { await response.body?.cancel(); } catch { /* Preserve the known HTTP/protocol failure. */ }
}

async function processingCounters(response, endpoint) {
  if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
    await discardBody(response);
    throw new CronTriggerError('NON_JSON_RESPONSE');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new CronTriggerError('EMPTY_RESPONSE');
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new CronTriggerError('RESPONSE_TOO_LARGE');
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks, length).toString('utf8')); }
  catch { throw new CronTriggerError('INVALID_JSON_RESPONSE'); }
  if (!body || body.success !== true) throw new CronTriggerError('PROCESSOR_REPORTED_FAILURE');
  const counters = {};
  for (const key of COUNTERS) {
    if (!Object.hasOwn(body, key)) continue;
    if (!Number.isSafeInteger(body[key]) || body[key] < 0) throw new CronTriggerError('INVALID_PROCESSOR_COUNTERS');
    counters[key] = body[key];
  }
  if (!Object.hasOwn(counters, PROCESSORS[endpoint])) throw new CronTriggerError('MISSING_PROCESSOR_COUNTERS');
  if (Object.hasOwn(body, 'hasMore')) {
    if (typeof body.hasMore !== 'boolean') throw new CronTriggerError('INVALID_PROCESSOR_COUNTERS');
    counters.hasMore = body.hasMore;
  }
  return counters;
}

function retryDelay(attempt, header, now) {
  const backoff = Math.min(30_000, 1000 * 2 ** (attempt - 1));
  if (!header || header.length > 100) return backoff;
  const suggested = /^\d+$/.test(header.trim()) ? Number(header.trim()) * 1000 : Date.parse(header) - now;
  return Number.isFinite(suggested) ? Math.max(backoff, Math.min(30_000, suggested)) : backoff;
}

export async function triggerCronJob(config, dependencies = {}) {
  const fetcher = dependencies.fetch ?? fetch;
  const wait = dependencies.wait ?? setTimeout;
  const now = dependencies.now ?? Date.now;
  const log = event => {
    try { (dependencies.log ?? (entry => console.info(JSON.stringify(entry))))(event); }
    catch { /* Diagnostics must not cause a completed processor to run again. */ }
  };
  for (let attempt = 1; attempt <= config.maxAttempts; attempt++) {
    let failure;
    try {
      const response = await fetcher(config.url, {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(config.timeoutMs),
        headers: { authorization: `Bearer ${config.secret}`, accept: 'application/json' },
      });
      if (response.status < 200 || response.status >= 300) {
        const retryable = [408, 429].includes(response.status) || response.status >= 500;
        const retryAfter = response.headers.get('retry-after');
        await discardBody(response);
        throw new CronTriggerError(response.status >= 300 && response.status < 400 ? 'UNEXPECTED_REDIRECT' : 'HTTP_ERROR',
          { retryable, httpStatus: response.status, retryAfter });
      }
      const counters = await processingCounters(response, config.endpoint);
      const result = { endpoint: config.endpoint, attempts: attempt, httpStatus: response.status, counters };
      log({ event: 'cron_trigger', status: 'PASS', ...result });
      return result;
    } catch (error) {
      failure = error instanceof CronTriggerError ? error : new CronTriggerError(
        error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'REQUEST_TIMEOUT' : 'REQUEST_FAILED', { retryable: true });
    }
    failure.attempts = attempt;
    log({ event: 'cron_trigger', endpoint: config.endpoint, status: 'FAIL', attempt,
      httpStatus: failure.httpStatus, code: failure.code });
    if (!failure.retryable || attempt === config.maxAttempts) throw failure;
    await wait(retryDelay(attempt, failure.retryAfter, now()));
  }
}

async function main() {
  let config;
  let result;
  let failure;
  try {
    config = readCronConfiguration();
    result = await triggerCronJob(config);
    if (result.counters.hasMore) console.warn('::warning::Expiry backlog remains; the next scheduled pass will continue.');
    if (result.counters.failed > 0) console.warn('::warning::Processor recorded failed jobs; inspect /admin/operations before retrying them.');
  } catch (error) {
    failure = error instanceof CronTriggerError ? error : new CronTriggerError('CRON_TRIGGER_FAILED');
    console.error(`::error::Cron trigger failed: ${failure.code}${failure.httpStatus ? ` (HTTP ${failure.httpStatus})` : ''}.`);
    process.exitCode = 1;
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    const rows = [
      `### Cron: ${config?.endpoint ?? 'configuration'}`, '',
      '| Result | Attempts | HTTP |', '| --- | ---: | ---: |',
      `| ${failure ? 'FAIL' : 'PASS'} | ${result?.attempts ?? failure?.attempts ?? 0} | ${result?.httpStatus ?? failure?.httpStatus ?? '—'} |`,
    ];
    if (failure) rows.push('', `Error code: \`${failure.code}\``);
    else {
      rows.push('', '| Counter | Value |', '| --- | ---: |',
        ...Object.entries(result.counters).map(([key, value]) => `| ${key} | ${value} |`));
      if (result.counters.hasMore) rows.push('', 'Backlog remains for the next scheduled pass.');
      if (result.counters.failed > 0) rows.push('', 'Failed jobs require inspection in `/admin/operations`.');
    }
    try { await appendFile(process.env.GITHUB_STEP_SUMMARY, `${rows.join('\n')}\n`); }
    catch { console.warn('::warning::Could not write the cron step summary.'); }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
