import { randomUUID } from 'node:crypto';

export function withRequestMetrics(route: string, handler: (request: Request) => Promise<Response>) {
  return async (request: Request) => {
    const requestId = randomUUID();
    const start = performance.now();
    let status = 500;
    try {
      // Pass the original request through: payment signatures depend on the
      // unchanged raw body, and some handlers can consume its stream only once.
      const response = await handler(request);
      status = response.status;
      response.headers.set('x-request-id', requestId);
      response.headers.append('server-timing', `app;dur=${(performance.now() - start).toFixed(1)}`);
      return response;
    } finally {
      console.info(JSON.stringify({ event: 'api_request', route, method: request.method,
        requestId, status, durationMs: Math.max(0, performance.now() - start) }));
    }
  };
}
