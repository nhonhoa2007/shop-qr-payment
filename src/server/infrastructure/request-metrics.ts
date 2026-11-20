import { randomUUID } from 'node:crypto';
import { after } from 'next/server';
import { operationalMetrics } from './operational-metrics';
import { flushPoolMetrics } from './pool-metrics';

export function withRequestMetrics<Args extends unknown[], R extends Response>(route: string, handler: (request: Request, ...args: Args) => Promise<R>) {
  return async (request: Request, ...args: Args) => {
    let requestId:string = randomUUID();
    const start = performance.now();
    let status = 500;
    try {
      // Pass the original request through: payment signatures depend on the
      // unchanged raw body, and some handlers can consume its stream only once.
      const response = await handler(request, ...args);
      status = response.status;
      const existing=response.headers.get('x-request-id');
      if(existing&&/^[a-f0-9-]{36}$/.test(existing))requestId=existing;
      response.headers.set('x-request-id', requestId);
      response.headers.append('server-timing', `app;dur=${(performance.now() - start).toFixed(1)}`);
      return response;
    } finally {
      operationalMetrics.record('api', `${request.method} ${route}`, Math.max(0, performance.now() - start), status >= 500);
      // after() is available in HTTP lifecycles; pure unit callers have none.
      try { after(async () => { await Promise.allSettled([operationalMetrics.flush({delayMs:1000}),flushPoolMetrics()]); }); } catch { /* Local callers keep local metrics. */ }
      console.info(JSON.stringify({ event: 'api_request', route, method: request.method,
        requestId, status, durationMs: Math.max(0, performance.now() - start) }));
    }
  };
}
