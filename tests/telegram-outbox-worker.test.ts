import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { processTelegramOutbox } from '@server/modules/telegram/telegram-outbox.service';
import { createTelegramOutboxDocument } from '@server/modules/telegram/telegram-outbox.policy';

type Row = {
  id: string;
  operationKey: string;
  action: string;
  entityId: string;
  afterState: unknown;
  metadata: unknown;
  reason: string | null;
  createdAt: Date;
};

function createFakeDb(initialRows: Row[]) {
  const rows = structuredClone(initialRows) as Row[];
  const notifications: Array<Record<string, unknown>> = [];
  const db = {
    rows,
    notifications,
    adminAuditLog: {
      findMany: async (args: Record<string, unknown>) => {
        type Filter = { action?: string; AND?: Filter[]; OR?: Filter[];
          afterState?: { path?: string[]; equals?: unknown; lte?: unknown } };
        function matches(row: Row, where: Filter): boolean {
          if (where.action && row.action !== where.action) return false;
          if (where.AND && !where.AND.every((filter) => matches(row, filter))) return false;
          if (where.OR && !where.OR.some((filter) => matches(row, filter))) return false;
          if (where.afterState) {
            const filter = where.afterState;
            const value = filter.path?.reduce<unknown>((value, key) =>
              value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined,
              row.afterState);
            if ('equals' in filter) {
              const expected = typeof filter.equals === 'object' ? null : filter.equals;
              if (value !== expected) return false;
            }
            if ('lte' in filter && (typeof value !== 'string' || value > String(filter.lte))) return false;
          }
          return true;
        }
        const candidates = rows.filter((row) => matches(row, (args.where || {}) as Filter));
        return candidates.slice(0, Number(args.take ?? candidates.length));
      },
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        const row = rows.find((candidate) => candidate.id === where.id);
        const expectedState = (where.afterState as { equals?: unknown } | undefined)?.equals;
        if (!row || JSON.stringify(row.afterState) !== JSON.stringify(expectedState)) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    },
    user: {
      findMany: async () => [{ id: 'admin_1' }, { id: 'admin_2' }],
    },
    notification: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const notification = {
          id: `notification_${notifications.length + 1}`,
          createdAt: new Date('2026-10-20T00:00:00.000Z'),
          ...data,
        };
        notifications.push(notification);
        return notification;
      },
      count: async ({ where }: { where: { userId: string; isRead: boolean } }) =>
        notifications.filter(
          (notification) =>
            notification.userId === where.userId &&
            Boolean(notification.isRead ?? false) === where.isRead
        ).length,
    },
    $transaction: async <T>(callback: (tx: typeof db) => Promise<T>) => callback(db),
  };
  return db;
}

function pendingRow(overrides: Partial<Row> = {}): Row {
  const now = new Date('2026-10-20T00:00:00.000Z');
  return {
    id: 'outbox_1',
    operationKey: 'telegram:order-created:order_1',
    action: 'TELEGRAM_OUTBOX',
    entityId: 'order_1',
    afterState: createTelegramOutboxDocument(
      { eventType: 'ORDER_CREATED', payload: { text: 'Hello' } },
      now
    ),
    metadata: { eventType: 'ORDER_CREATED', orderCode: 'DH001' },
    reason: null,
    createdAt: now,
    ...overrides,
  };
}

describe('Telegram outbox worker', () => {
  const now = new Date('2026-10-20T00:00:00.000Z');

  it('claims a due row and persists the Telegram message id on success', async () => {
    const db = createFakeDb([pendingRow()]);
    const result = await processTelegramOutbox({
      db,
      now: () => now,
      randomUUID: () => 'lease_1',
      sender: async () => ({ ok: true, messageId: 42, httpStatus: 200 }),
      pusher: { trigger: async () => undefined },
    });

    assert.deepEqual(result, { scanned: 1, claimed: 1, sent: 1, retried: 0, failed: 0, skipped: 0 });
    assert.equal((db.rows[0].afterState as { status: string }).status, 'SENT');
    assert.equal((db.rows[0].afterState as { telegramMessageId: number }).telegramMessageId, 42);
  });

  it('stores a retry using Telegram retry_after when delivery is rate limited', async () => {
    const db = createFakeDb([pendingRow()]);
    await processTelegramOutbox({
      db,
      now: () => now,
      randomUUID: () => 'lease_1',
      sender: async () => ({
        ok: false,
        failureKind: 'RATE_LIMIT',
        description: 'Too many requests',
        httpStatus: 429,
        retryAfterSeconds: 600,
      }),
      pusher: { trigger: async () => undefined },
    });

    const state = db.rows[0].afterState as { status: string; nextAttemptAt: string; attemptCount: number };
    assert.equal(state.status, 'RETRY');
    assert.equal(state.attemptCount, 1);
    assert.equal(state.nextAttemptAt, '2026-10-20T00:10:00.000Z');
  });

  it('does not let a competing worker send a currently leased row', async () => {
    const db = createFakeDb([pendingRow()]);
    let releaseSend!: () => void;
    const waiting = new Promise<void>((resolve) => { releaseSend = resolve; });
    let sendCalls = 0;
    const first = processTelegramOutbox({
      db,
      now: () => now,
      randomUUID: () => 'lease_1',
      sender: async () => {
        sendCalls += 1;
        await waiting;
        return { ok: true, messageId: 1 };
      },
      pusher: { trigger: async () => undefined },
    });
    await new Promise((resolve) => setImmediate(resolve));

    const second = await processTelegramOutbox({
      db,
      now: () => now,
      randomUUID: () => 'lease_2',
      sender: async () => {
        sendCalls += 1;
        return { ok: true, messageId: 2 };
      },
      pusher: { trigger: async () => undefined },
    });
    releaseSend();
    await first;

    assert.equal(second.claimed, 0);
    assert.equal(sendCalls, 1);
  });

  it('reclaims a processing row after its lease expires', async () => {
    const stale = createTelegramOutboxDocument(
      { eventType: 'ORDER_CREATED', payload: { text: 'Hello' } },
      new Date('2026-10-19T23:00:00.000Z')
    );
    stale.status = 'PROCESSING';
    stale.leaseToken = 'dead_worker';
    stale.leaseExpiresAt = '2026-10-19T23:59:00.000Z';
    const db = createFakeDb([pendingRow({ afterState: stale })]);

    const result = await processTelegramOutbox({
      db,
      now: () => now,
      randomUUID: () => 'new_lease',
      sender: async () => ({ ok: true, messageId: 7 }),
      pusher: { trigger: async () => undefined },
    });

    assert.equal(result.sent, 1);
    assert.equal((db.rows[0].afterState as { status: string }).status, 'SENT');
  });

  it('marks an exhausted row failed and creates admin alerts only once even if Pusher fails', async () => {
    const expiredSoon = createTelegramOutboxDocument(
      { eventType: 'PAYMENT_RECEIVED', payload: { text: 'Paid' } },
      new Date('2026-10-19T00:00:30.000Z')
    );
    const db = createFakeDb([pendingRow({ afterState: expiredSoon })]);
    const options = {
      db,
      now: () => now,
      randomUUID: () => 'lease_1',
      sender: async () => ({ ok: false as const, failureKind: 'NETWORK' as const, description: 'offline' }),
      pusher: { trigger: async () => { throw new Error('pusher unavailable'); } },
    };

    const first = await processTelegramOutbox(options);
    const second = await processTelegramOutbox(options);

    assert.equal(first.failed, 1);
    assert.equal(second.claimed, 0);
    assert.equal((db.rows[0].afterState as { status: string }).status, 'FAILED');
    assert.equal(db.notifications.length, 2);
    assert.ok((db.rows[0].afterState as { adminAlertedAt: string | null }).adminAlertedAt);
    assert.ok(db.notifications.every((item) => item.type === 'SYSTEM_ALERT'));
  });

  it('fails closed on malformed outbox JSON instead of leaving it pending forever', async () => {
    const db = createFakeDb([pendingRow({ afterState: { kind: 'TELEGRAM_OUTBOX', version: 99 } })]);
    const result = await processTelegramOutbox({
      db,
      now: () => now,
      randomUUID: () => 'lease_1',
      sender: async () => ({ ok: true }),
      pusher: { trigger: async () => undefined },
    });

    assert.equal(result.failed, 1);
    assert.equal((db.rows[0].afterState as { status: string }).status, 'FAILED');
  });

  it('does not let old terminal rows starve a newer pending delivery', async () => {
    const terminal = createTelegramOutboxDocument(
      { eventType: 'ORDER_CREATED', payload: { text: 'Already sent' } },
      new Date('2026-10-19T00:00:00.000Z')
    );
    terminal.status = 'SENT';
    terminal.sentAt = '2026-10-19T00:01:00.000Z';
    const db = createFakeDb([
      pendingRow({ id: 'old_terminal', afterState: terminal, createdAt: new Date('2026-10-19T00:00:00.000Z') }),
      pendingRow({ id: 'new_pending', operationKey: 'telegram:order-created:order_2' }),
    ]);

    const result = await processTelegramOutbox({
      db,
      batchSize: 1,
      now: () => now,
      randomUUID: () => 'lease_1',
      sender: async () => ({ ok: true, messageId: 99 }),
      pusher: { trigger: async () => undefined },
    });

    assert.equal(result.sent, 1);
    assert.equal((db.rows[1].afterState as { status: string }).status, 'SENT');
  });

  it('pushes admin alerts with the unread count expected by the client', async () => {
    const expiredSoon = createTelegramOutboxDocument(
      { eventType: 'PAYMENT_RECEIVED', payload: { text: 'Paid' } },
      new Date('2026-10-19T00:00:30.000Z')
    );
    const db = createFakeDb([pendingRow({ afterState: expiredSoon, metadata: null })]);
    const pushed: Array<{ channel: string; event: string; data: unknown }> = [];

    await processTelegramOutbox({
      db,
      now: () => now,
      randomUUID: () => 'lease_1',
      sender: async () => ({ ok: false, failureKind: 'NETWORK', description: 'offline' }),
      pusher: {
        trigger: async (channel, event, data) => {
          pushed.push({ channel, event, data });
        },
      },
    });

    const userPushes = pushed.filter((item) => item.event === 'new-notification');
    assert.equal(userPushes.length, 2);
    assert.deepEqual(
      userPushes.map((item) => (item.data as { unreadCount?: number }).unreadCount),
      [1, 1]
    );
    assert.ok(
      db.notifications.every((notification) =>
        !Object.prototype.hasOwnProperty.call(notification.data as object, 'orderCode')
      )
    );
  });
});


it('does not let future retries consume the due-delivery batch', async () => {
  const now = new Date('2026-11-20T00:00:00.000Z');
  const future = createTelegramOutboxDocument({ eventType: 'ORDER_CREATED', payload: { text: 'future' } }, now);
  future.status = 'RETRY';
  future.nextAttemptAt = '2026-11-20T12:00:00.000Z';
  const due = createTelegramOutboxDocument({ eventType: 'ORDER_CREATED', payload: { text: 'due' } }, now);
  const db = createFakeDb([pendingRow({ id: 'future', afterState: future }), pendingRow({ id: 'due', afterState: due })]);
  const delivered: string[] = [];
  const result = await processTelegramOutbox({ db, now: () => now, batchSize: 1,
    sender: async (payload) => { delivered.push(payload.text); return { ok: true }; },
    pusher: { trigger: async () => undefined },
  });
  assert.equal(result.sent, 1);
  assert.deepEqual(delivered, ['due']);
});

it('does not send a notification after its delivery window has expired', async () => {
  const db = createFakeDb([pendingRow()]);
  let calls = 0;
  const result = await processTelegramOutbox({ db, now: () => new Date('2026-10-21T00:00:00.000Z'),
    sender: async () => { calls++; return { ok: true }; }, pusher: { trigger: async () => undefined },
  });
  assert.equal(result.failed, 1);
  assert.equal(calls, 0);
  assert.equal(db.notifications.length, 2);
});

it('persists a retry and continues other deliveries if the sender throws', async () => {
  const db = createFakeDb([pendingRow({ id: 'first' }), pendingRow({ id: 'second' })]);
  let calls = 0;
  const result = await processTelegramOutbox({ db, now: () => new Date('2026-10-20T00:00:00.000Z'),
    sender: async () => { if (++calls === 1) throw new Error('secret token'); return { ok: true }; },
    pusher: { trigger: async () => undefined },
  });
  assert.equal(result.retried, 1);
  assert.equal(result.sent, 1);
  assert.ok(!JSON.stringify(db.rows[0].afterState).includes('secret token'));
});

it('recovers a failed delivery alert after the previous alert transaction failed', async () => {
  const row = pendingRow();
  const document = row.afterState as ReturnType<typeof createTelegramOutboxDocument>;
  document.status = 'FAILED';
  document.lastError = 'HTTP: delivery failed';
  const db = createFakeDb([row]);
  const options = { db, now: () => new Date('2026-10-20T00:00:00.000Z'),
    sender: async () => { throw new Error('must not send'); }, pusher: { trigger: async () => undefined } };
  await processTelegramOutbox(options);
  await processTelegramOutbox(options);
  assert.equal(db.notifications.length, 2);
});

it('quarantines an inconsistent PROCESSING document without a recoverable lease',async()=>{
  const row=pendingRow();(row.afterState as {status:string}).status='PROCESSING';const db=createFakeDb([row]);let sent=false;
  const result=await processTelegramOutbox({db,now:()=>new Date('2026-10-20T00:00:00.000Z'),sender:async()=>{sent=true;return {ok:true};},pusher:{trigger:async()=>undefined}});
  assert.equal(result.failed,1);assert.equal(sent,false);assert.equal((db.rows[0].afterState as {status:string}).status,'FAILED');
});
