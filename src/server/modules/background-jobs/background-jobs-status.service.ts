import type { PrismaClient } from '@prisma/client';
import { prisma } from '@server/database/prisma';
import { redis } from '@server/infrastructure/redis';
import { PAYMENT_EXPIRY_GRACE_MS } from '@shared/constants';
import { dueJobWhere } from './durable-job.engine';

/** Read-only operational counters; no order/customer data is returned. */
export async function getBackgroundJobStatus(db: PrismaClient = prisma, now = new Date()) {
  const cutoff = new Date(now.getTime() - PAYMENT_EXPIRY_GRACE_MS);
  const expiredWhere = { status: 'PENDING' as const, paymentStatus: 'UNPAID' as const, expiresAt: { lt: cutoff } };
  const activeWhere = { action: 'TELEGRAM_OUTBOX', OR: ['PENDING', 'RETRY', 'PROCESSING'].map((status) => ({
    afterState: { path: ['status'], equals: status },
  })) };
  const [expiredOrders, oldestOrder, activeOutbox, oldestOutbox, failedOutbox,activeBackgroundJobs,failedBackgroundJobs,oldestDueReport] = await Promise.all([
    db.order.count({ where: expiredWhere }),
    db.order.findFirst({ where: expiredWhere, orderBy: { expiresAt: 'asc' }, select: { expiresAt: true } }),
    db.adminAuditLog.count({ where: activeWhere }),
    db.adminAuditLog.findFirst({ where: activeWhere, orderBy: { createdAt: 'asc' }, select: { createdAt: true } }),
    db.adminAuditLog.count({ where: { action: 'TELEGRAM_OUTBOX', afterState: { path: ['status'], equals: 'FAILED' } } }),
    db.adminAuditLog.count({where:{action:'BACKGROUND_JOB',OR:['PENDING','RETRY','PROCESSING'].map(status=>({afterState:{path:['status'],equals:status}}))}}),
    db.adminAuditLog.count({where:{action:'BACKGROUND_JOB',afterState:{path:['status'],equals:'FAILED'}}}),
    db.adminAuditLog.findFirst({where:dueJobWhere('BACKGROUND_JOB',now),orderBy:{createdAt:'asc'},select:{afterState:true}}),
  ]);
  const reportDoc=oldestDueReport?.afterState as {status?:string;nextAttemptAt?:string;leaseExpiresAt?:string;expiresAt?:string} | undefined;
  const due = reportDoc?.status === 'PROCESSING' ? Date.parse(reportDoc.leaseExpiresAt??'')
    : Math.min(Date.parse(reportDoc?.nextAttemptAt??''),Date.parse(reportDoc?.expiresAt??''));
  return {
    activeBackgroundJobs,failedBackgroundJobs,oldestDueReportLagMs:Number.isFinite(due)?Math.max(0,+now-due):0,
    measuredAt: now.toISOString(), expiredOrders,
    oldestExpiredOrderLagMs: oldestOrder ? Math.max(0, cutoff.getTime() - oldestOrder.expiresAt.getTime()) : 0,
    activeOutbox, failedOutbox,
    oldestActiveOutboxAgeMs: oldestOutbox ? Math.max(0, now.getTime() - oldestOutbox.createdAt.getTime()) : 0,
    remoteRedisConfigured: redis.isRemoteConfigured(),
    distributedRedisRequired: process.env.REQUIRE_DISTRIBUTED_REDIS === 'true',
  };
}
