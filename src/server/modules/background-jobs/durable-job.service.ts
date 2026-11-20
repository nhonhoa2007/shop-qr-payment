import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { prisma } from '@server/database/prisma';
import { AdminService } from '@server/modules/admin/admin.service';
import { processDurableJobs, type DurableJobStore, type DurableProcessOptions } from './durable-job.engine';
import { createReportJob, parseReportJob, type ReportRange } from './durable-job.types';

export async function enqueueAnalyticsReport(
  db: Pick<PrismaClient,'adminAuditLog'>, actorId: string, range: ReportRange, idempotencyKey: string, now = new Date(),
) {
  const operationKey = `background:analytics:${actorId}:${idempotencyKey}`;
  const id = randomUUID();
  const document = createReportJob(range, now);
  // ON CONFLICT DO NOTHING is safe inside an existing PostgreSQL transaction.
  // Catching P2002 then querying in that transaction would leave it aborted.
  const inserted = await db.adminAuditLog.createMany({ data: [{ id, operationKey,
    actorId, actorRole: 'ADMIN', action: 'BACKGROUND_JOB', entityType: 'ANALYTICS', entityId: actorId,
    afterState: document as unknown as Prisma.InputJsonValue }], skipDuplicates: true });
  const row = await db.adminAuditLog.findUniqueOrThrow({ where: { operationKey } });
  const stored = parseReportJob(row.afterState);
  if (!stored || stored.payload.range !== range) throw new Error('IDEMPOTENCY_CONFLICT');
  return { id: row.id, created: inserted.count === 1 };
}

export async function processBackgroundQueue(options: DurableProcessOptions & {
  db?: PrismaClient; report?: (range: ReportRange) => Promise<Record<string, unknown>>;
} = {}) {
  const db = options.db ?? prisma;
  const report = options.report ?? (async (range) => {
    const data = await AdminService.getAdminAnalytics(range,{fresh:true});
    // Persist only bounded aggregates; recentOrders contains customer details.
    return { range, summary: data.summary, revenueTrend: data.revenueTrend,
      previousRevenueTrend: data.previousRevenueTrend, newCustomersTrend: data.newCustomersTrend,
      paymentMethodDistribution: data.paymentMethodDistribution };
  });
  return processDurableJobs(db as unknown as DurableJobStore, {
    action: 'BACKGROUND_JOB', parse: parseReportJob, leaseMs: 300_000,
    malformed: (_row, now) => ({ ...createReportJob('7days', now), status: 'FAILED', lastError: 'VALIDATION: Invalid report job' }),
    dispatch: async (document) => {
      const result = await report(document.payload.range);
      if (JSON.stringify(result).length > 65536) return { ok: false, retryable: false, error: 'RESULT_TOO_LARGE' };
      return { ok: true, result };
    },
    complete: (document, delivery, now) => ({ ...document, status: 'SUCCEEDED', leaseToken: null,
      leaseExpiresAt: null, completedAt: now.toISOString(), result: delivery.result as Record<string, unknown>, lastError: null }),
  }, options);
}
