import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { withRequestMetrics } from '@server/infrastructure/request-metrics';

const originalInfo = console.info;
afterEach(() => { console.info = originalInfo; });

it('measures a request without consuming or changing its raw webhook body', async () => {
  const events: string[] = [];
  console.info = (event) => { events.push(String(event)); };
  const rawBody = ' { "amount": 1000, "description": "private" } ';
  const request = new Request('http://localhost/api/webhooks/sepay?secret=hidden', {
    method: 'POST', body: rawBody, headers: { authorization: 'private-token' },
  });
  const response = await withRequestMetrics('/api/webhooks/sepay', async (received) => {
    assert.equal(received, request);
    assert.equal(await received.text(), rawBody);
    return Response.json({ accepted: true }, { status: 202 });
  })(request);
  assert.equal(response.status, 202);
  const event = JSON.parse(events[0]);
  assert.equal(event.route, '/api/webhooks/sepay');
  assert.equal(event.status, 202);
  assert.equal(event.requestId, response.headers.get('x-request-id'));
  assert.ok(event.durationMs >= 0);
  assert.ok(!events[0].includes('private'));
  assert.ok(!events[0].includes('hidden'));
});

it('records failure status and preserves thrown errors for Next.js handling', async () => {
  const events: string[] = [];
  console.info = (event) => { events.push(String(event)); };
  const error = new Error('private database connection');
  await assert.rejects(withRequestMetrics('/api/orders', async () => { throw error; })(new Request('http://localhost/api/orders')),
    (caught) => caught === error);
  assert.equal(JSON.parse(events[0]).status, 500);
  assert.ok(!events[0].includes('private'));
});
