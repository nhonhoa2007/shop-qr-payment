import type { PrismaClient } from '@prisma/client';
import { prisma } from '@server/database/prisma';
import { redis } from '@server/infrastructure/redis';
import { PAYMENT_EXPIRY_GRACE_MS } from '@shared/constants';

/** Read-only operational counters; no order/customer data is returned. */
export async function getBackgroundJobStatus(db: PrismaClient = prisma, now = new Date()) {
  const cutoff = new Date(now.getTime() - PAYMENT_EXPIRY_GRACE_MS);
  const expiredWhere = { status: 'PENDING' as const, paymentStatus: 'UNPAID' as const, expiresAt: { lt: cutoff } };
  const activeWhere = { action: 'TELEGRAM_OUTBOX', OR: ['PENDING', 'RETRY', 'PROCESSING'].map((status) => ({
    afterState: { path: ['status'], equals: status },
  })) };
  const [expiredOrders, oldestOrder, activeOutbox, oldestOutbox, failedOutbox] = await Promise.all([
    db.order.count({ where: expiredWhere }),
    db.order.findFirst({ where: expiredWhere, orderBy: { expiresAt: 'asc' }, select: { expiresAt: true } }),
    db.adminAuditLog.count({ where: activeWhere }),
    db.adminAuditLog.findFirst({ where: activeWhere, orderBy: { createdAt: 'asc' }, select: { createdAt: true } }),
    db.adminAuditLog.count({ where: { action: 'TELEGRAM_OUTBOX', afterState: { path: ['status'], equals: 'FAILED' } } }),
  ]);
  return {
    measuredAt: now.toISOString(), expiredOrders,
    oldestExpiredOrderLagMs: oldestOrder ? Math.max(0, cutoff.getTime() - oldestOrder.expiresAt.getTime()) : 0,
    activeOutbox, failedOutbox,
    oldestActiveOutboxAgeMs: oldestOutbox ? Math.max(0, now.getTime() - oldestOutbox.createdAt.getTime()) : 0,
    remoteRedisConfigured: redis.isRemoteConfigured(),
    distributedRedisRequired: process.env.REQUIRE_DISTRIBUTED_REDIS === 'true',
  };
}
