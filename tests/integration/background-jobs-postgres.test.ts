import { after, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { processExpiredOrders, reserveOrderStock } from '@server/modules/inventory/inventory.service';
import { processTelegramOutbox, type ProcessTelegramOutboxOptions } from '@server/modules/telegram/telegram-outbox.service';
import { createTelegramOutboxDocument } from '@server/modules/telegram/telegram-outbox.policy';

const db = new PrismaClient();
after(async () => { await db.$disconnect(); });

it('PostgreSQL: expiry rolls back atomically and concurrent workers release stock once', async () => {
  const prefix = `worker-expiry-${randomUUID()}`;
  const productId = `${prefix}-product`;
  const orderId = `${prefix}-order`;
  const now = new Date();
  const items = [{ productId, quantity: 1 }];
  // Scope only candidate discovery to our fixture. Every transaction and CAS
  // uses the real PostgreSQL client, without sweeping another test's orders.
  const scoped = {
    order: { findMany: (args: Prisma.OrderFindManyArgs) => db.order.findMany({
      ...args, where: { AND: [args.where ?? {}, { id: orderId }] },
    }) },
    paymentRequest: { updateMany: async () => ({ count: 0 }) },
    $transaction: db.$transaction.bind(db),
  } as unknown as PrismaClient;
  try {
    await db.product.create({ data: { id: productId, name: prefix, price: 100n,
      inventoryMode: 'BASE', stock: 1, onHandStock: 1 } });
    await db.order.create({ data: { id: orderId, orderCode: prefix,
      customerName: 'Worker fixture', customerPhone: '0900000000', customerAddress: 'Fixture',
      totalAmount: 100n, expiresAt: new Date(now.getTime() - 3_600_000),
      items: { create: [{ productId, quantity: 1, price: 100n }] },
    } });
    await db.$transaction((tx) => reserveOrderStock(tx, items, `${prefix}:reserve`));

    const failed = { ...scoped,
      $transaction: async (work: (tx: Prisma.TransactionClient) => Promise<unknown>) => db.$transaction(async (tx) => {
        await work(tx);
        throw new Error('simulate a transaction failure after stock release');
      }),
    } as unknown as PrismaClient;
    const rollback = await processExpiredOrders(failed, { now });
    assert.equal(rollback.failed, 1);
    assert.equal((await db.order.findUniqueOrThrow({ where: { id: orderId } })).status, 'PENDING');
    assert.equal((await db.product.findUniqueOrThrow({ where: { id: productId } })).reservedStock, 1);
    assert.equal(await db.inventoryMovement.count({ where: { productId, kind: 'RELEASE' } }), 0);

    const results = await Promise.all([processExpiredOrders(scoped, { now }), processExpiredOrders(scoped, { now })]);
    assert.equal(results.reduce((sum, result) => sum + result.expiredCount, 0), 1);
    assert.equal(results.reduce((sum, result) => sum + result.failed, 0), 0);
    const product = await db.product.findUniqueOrThrow({ where: { id: productId } });
    assert.equal(product.stock, 1);
    assert.equal(product.reservedStock, 0);
    assert.equal(await db.inventoryMovement.count({ where: { productId, kind: 'RELEASE' } }), 1);
    assert.equal((await processExpiredOrders(scoped, { now })).expiredCount, 0);
  } finally {
    await db.orderItem.deleteMany({ where: { orderId } });
    await db.order.deleteMany({ where: { id: orderId } });
    await db.inventoryMovement.deleteMany({ where: { productId } });
    await db.product.deleteMany({ where: { id: productId } });
  }
});

it('PostgreSQL: due JSON filtering bypasses future retries and leases prevent concurrent sends', async () => {
  const prefix = `worker-outbox-${randomUUID()}`;
  const now = new Date();
  const due = createTelegramOutboxDocument({ eventType: 'ORDER_CREATED', payload: { text: 'due fixture' } }, now);
  const future = { ...due, status: 'RETRY' as const,
    nextAttemptAt: new Date(now.getTime() + 3_600_000).toISOString(), payload: { text: 'future fixture' } };
  const audit = (document: unknown, suffix: string, createdAt: Date) => ({
    id: `${prefix}-${suffix}`, operationKey: `${prefix}-${suffix}`, actorId: 'system:test', actorRole: 'SYSTEM',
    action: 'TELEGRAM_OUTBOX', entityType: 'ORDER', entityId: prefix,
    afterState: document as Prisma.InputJsonValue, createdAt,
  });
  const scoped = {
    adminAuditLog: {
      findMany: (args: Prisma.AdminAuditLogFindManyArgs) => db.adminAuditLog.findMany({
        ...args, where: { AND: [args.where ?? {}, { entityId: prefix }] },
      }),
      updateMany: db.adminAuditLog.updateMany.bind(db.adminAuditLog),
    },
    $transaction: db.$transaction.bind(db), user: db.user, notification: db.notification,
  } as unknown as NonNullable<ProcessTelegramOutboxOptions['db']>;
  try {
    await db.adminAuditLog.createMany({ data: [audit(future, 'future', new Date(now.getTime() - 1000)), audit(due, 'due', now)] });
    let sends = 0;
    let entered!: () => void;
    let release!: () => void;
    const sending = new Promise<void>((resolve) => { entered = resolve; });
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const options: ProcessTelegramOutboxOptions = { db: scoped, batchSize: 1, now: () => now,
      pusher: { trigger: async () => undefined },
      sender: async (payload) => {
        assert.equal(payload.text, 'due fixture');
        sends++;
        entered();
        await pending;
        return { ok: true, messageId: 42 };
      },
    };
    const first = processTelegramOutbox(options);
    // Await either entry or a failed first worker so query regressions cannot hang the suite.
    await Promise.race([sending, first.then(() => { throw new Error('Due row was not claimed'); })]);
    try {
      assert.equal((await processTelegramOutbox({ ...options, sender: async () => {
        sends++; return { ok: true };
      } })).claimed, 0);
    } finally { release(); }
    assert.equal((await first).sent, 1);
    assert.equal(sends, 1);
    const persisted = await db.adminAuditLog.findUniqueOrThrow({ where: { id: `${prefix}-due` } });
    assert.equal((persisted.afterState as { status: string }).status, 'SENT');
    assert.equal((await processTelegramOutbox(options)).claimed, 0);
  } finally {
    await db.adminAuditLog.deleteMany({ where: { entityId: prefix } });
  }
});
