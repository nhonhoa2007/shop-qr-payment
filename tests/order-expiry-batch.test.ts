import { it } from 'node:test';
import assert from 'node:assert/strict';
import type { PrismaClient } from '@prisma/client';
import { processExpiredOrders, expireUnpaidOrders } from '@server/modules/inventory/inventory.service';

function fixture(outcomes: Array<'expired' | 'paid' | 'error'>) {
  const transactions: string[] = [];
  let query: Record<string, unknown> = {};
  let index = 0;
  const tx = { order: { updateMany: async () => ({ count: 1 }) },
    paymentRequest: { updateMany: async () => ({ count: 1 }) } };
  const db = {
    order: { findMany: async (args: Record<string, unknown>) => {
      query = args;
      return outcomes.map((_, i) => ({ id: String(i), couponId: null, userId: null, items: [] }));
    } },
    paymentRequest: { updateMany: async () => ({ count: 3 }) },
    $transaction: async <T>(work: (client: typeof tx) => Promise<T>) => {
      const outcome = outcomes[index++];
      transactions.push(outcome);
      if (outcome === 'error') throw new Error('temporary failure');
      return work({ ...tx, order: { updateMany: async () => ({ count: outcome === 'paid' ? 0 : 1 }) } });
    },
  };
  return { db: db as unknown as PrismaClient, transactions, query: () => query };
}

it('limits a pass, selects only stock-release fields and reports remaining work', async () => {
  const fake = fixture(['expired', 'expired', 'expired']);
  const result = await processExpiredOrders(fake.db, { batchSize: 2 });
  assert.equal(result.scanned, 2);
  assert.equal(result.expiredCount, 2);
  assert.equal(result.hasMore, true);
  assert.equal(fake.transactions.length, 2);
  assert.equal(fake.query().take, 3);
  assert.deepEqual(fake.query().orderBy, [{ expiresAt: 'asc' }, { id: 'asc' }]);
  assert.ok(!('include' in fake.query()));
});

it('counts only successful CAS transitions when a payment wins the race', async () => {
  const fake = fixture(['paid', 'expired']);
  const result = await processExpiredOrders(fake.db);
  assert.equal(result.expiredCount, 1);
  assert.equal(result.skipped, 1);
  assert.equal(result.expiredTopups, 3);
});

it('continues the batch after a rolled-back transaction and reports the failure', async () => {
  const fake = fixture(['error', 'expired']);
  const result = await processExpiredOrders(fake.db);
  assert.equal(result.expiredCount, 1);
  assert.equal(result.failed, 1);
  await assert.rejects(expireUnpaidOrders(fixture(['error']).db), /failed transactions/);
});

it('rejects unbounded, fractional or invalid batch sizes before accessing storage', async () => {
  for (const batchSize of [0, -1, 201, NaN, Infinity, 2.5]) {
    const fake = fixture([]);
    await assert.rejects(processExpiredOrders(fake.db, { batchSize }), RangeError);
    assert.deepEqual(fake.query(), {});
  }
});

it('yields between transactions when its time budget is exhausted', async () => {
  const fake = fixture(['expired', 'expired']);
  const original = fake.db.$transaction.bind(fake.db);
  fake.db.$transaction = (async (...args: Parameters<typeof original>) => {
    const result = await (original as (...args: unknown[]) => Promise<unknown>)(...args);
    await new Promise((resolve) => setTimeout(resolve, 25));
    return result;
  }) as typeof fake.db.$transaction;
  const result = await processExpiredOrders(fake.db, { timeBudgetMs: 10 });
  assert.equal(result.expiredCount, 1);
  assert.equal(result.scanned, 1);
  assert.equal(result.hasMore, true);
});
