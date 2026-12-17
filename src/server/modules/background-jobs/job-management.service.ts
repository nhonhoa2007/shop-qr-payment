import { createHash } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { parseTelegramOutboxDocument } from '@server/modules/telegram/telegram-outbox.types';
import { parseReportJob } from './durable-job.types';

const actions = ['TELEGRAM_OUTBOX', 'BACKGROUND_JOB'];
const statuses = new Set(['PENDING','PROCESSING','RETRY','SENT','SUCCEEDED','FAILED']);
export class JobManagementError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}
export function jobRevision(document: unknown) {
  return createHash('sha256').update(JSON.stringify(document)).digest('hex');
}
function parseJob(action: string, value: unknown) {
  return action === 'TELEGRAM_OUTBOX' ? parseTelegramOutboxDocument(value) : action === 'BACKGROUND_JOB' ? parseReportJob(value) : null;
}
export function jobDto(row: { id: string; action: string; entityId: string; afterState: unknown; createdAt: Date; metadata?:unknown }) {
  const doc = parseJob(row.action, row.afterState);
  const category=doc?.lastError?.split(':',1)[0]?.slice(0,40)??null;
  const failureHints:Record<string,string>={CONFIGURATION:'Kiểm tra cấu hình dịch vụ gửi thông báo.',NETWORK:'Dịch vụ kết nối không thành công; có thể thử lại sau.',
    TIMEOUT:'Dịch vụ phản hồi quá chậm; kiểm tra trạng thái trước khi gửi lại.',RATE_LIMIT:'Nhà cung cấp đang giới hạn tần suất gửi.',HTTP:'Nhà cung cấp từ chối yêu cầu; cần kiểm tra cấu hình và nội dung liên quan.',
    EXPIRED:'Đã hết thời gian tự động xử lý; cần kiểm tra trước khi thử lại.',VALIDATION:'Dữ liệu không hợp lệ; cần xử lý dữ liệu trước khi chạy lại.',EXECUTION_FAILED:'Xử lý không hoàn tất; kiểm tra dịch vụ và thử lại sau.'};
  const metadata=row.metadata as {orderCode?:unknown}|null|undefined;
  const orderCode=typeof metadata?.orderCode==='string'&&/^[A-Z0-9_-]{1,100}$/.test(metadata.orderCode)?metadata.orderCode:null;
  const retryable = doc?.status === 'FAILED' && !doc.lastError?.startsWith('VALIDATION:');
  return { id: row.id, action: row.action, entityId: row.entityId,
    status: doc?.status ?? 'INVALID', eventType: doc?.eventType ?? 'UNKNOWN',
    attemptCount: doc?.attemptCount ?? 0, createdAt: row.createdAt.toISOString(),
    nextAttemptAt: doc?.nextAttemptAt ?? null, expiresAt: doc?.expiresAt ?? null,
    leaseExpiresAt: doc?.leaseExpiresAt ?? null, retryable,
    failureCategory:category,failureHint:category?(failureHints[category]??failureHints[category.split('_')[0]]??'Cần kiểm tra công việc trước khi thử lại.'):null,
    firstAttemptAt:doc?.firstAttemptAt??null,lastAttemptAt:doc?.lastAttemptAt??null,
    completedAt:doc&&'completedAt' in doc?doc.completedAt:doc&&'sentAt' in doc?doc.sentAt:null,
    relatedOrderCode:orderCode,
    revision: jobRevision(row.afterState),
  };
}
export function encodeJobCursor(row: { id: string; createdAt: Date }) {
  return Buffer.from(JSON.stringify({ id: row.id, createdAt: row.createdAt.toISOString() })).toString('base64url');
}
export function decodeJobCursor(value: string | null) {
  if (!value) return null;
  if (value.length > 600) throw new JobManagementError('Invalid cursor');
  try {
    const cursor = JSON.parse(Buffer.from(value, 'base64url').toString()) as { id?: unknown; createdAt?: unknown };
    if (typeof cursor.id !== 'string' || cursor.id.length > 200 || typeof cursor.createdAt !== 'string' ||
      !Number.isFinite(Date.parse(cursor.createdAt))) throw new Error();
    return { id: cursor.id, createdAt: new Date(cursor.createdAt) };
  } catch { throw new JobManagementError('Invalid cursor'); }
}
export async function listManagedJobs(db: PrismaClient, input: { status?: string | null; cursor?: string | null; limit?: number }) {
  if (input.status && !statuses.has(input.status)) throw new JobManagementError('Invalid job status');
  const limit = input.limit ?? 20;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new JobManagementError('Invalid limit');
  const cursor = decodeJobCursor(input.cursor ?? null);
  const rows = await db.adminAuditLog.findMany({ where: { action: { in: actions },
    ...(input.status ? { afterState: { path: ['status'], equals: input.status } } : {}),
    ...(cursor ? { OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }] } : {}),
  }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: limit + 1,
    select: { id: true, action: true, entityId: true, afterState: true, createdAt: true,metadata:true } });
  const page = rows.slice(0, limit);
  return { jobs: page.map(jobDto), nextCursor: rows.length > limit ? encodeJobCursor(page.at(-1)!) : null };
}
export async function getManagedJob(db: PrismaClient, id: string) {
  const row = await db.adminAuditLog.findFirst({ where: { id, action: { in: actions } } });
  if (!row) throw new JobManagementError('Job not found', 404);
  const doc = parseReportJob(row.afterState);
  return { ...jobDto(row), result: row.action === 'BACKGROUND_JOB' && doc?.status === 'SUCCEEDED' ? doc.result : null };
}
export async function retryManagedJob(db: PrismaClient, input: {
  id: string; revision: string; reason: string; actorId: string; confirmedDuplicateRisk?: boolean;
}, now = new Date()) {
  if (!/^[a-f0-9]{64}$/.test(input.revision) || input.reason.trim().length < 8 || input.reason.length > 500) {
    throw new JobManagementError('Provide the current revision and a reason of 8–500 characters');
  }
  return db.$transaction(async (tx) => {
    const operationKey = `background:manual-retry:${input.id}:${input.revision}`;
    const previous = await tx.adminAuditLog.findUnique({ where: { operationKey } });
    if (previous) return { retried: true, replay: true };
    const row = await tx.adminAuditLog.findFirst({ where: { id: input.id, action: { in: actions } } });
    if (!row) throw new JobManagementError('Job not found', 404);
    const doc = parseJob(row.action, row.afterState);
    if (jobRevision(row.afterState) !== input.revision) throw new JobManagementError('Job changed; refresh before retrying', 409);
    if (!doc || doc.status !== 'FAILED' || doc.lastError?.startsWith('VALIDATION:')) {
      throw new JobManagementError('Only valid failed jobs can be retried', 409);
    }
    if (row.action === 'TELEGRAM_OUTBOX' && input.confirmedDuplicateRisk !== true) {
      throw new JobManagementError('Confirm the possibility of a duplicate Telegram delivery');
    }
    const after = { ...doc, status: 'RETRY', nextAttemptAt: now.toISOString(),
      expiresAt: new Date(+now + 86400000).toISOString(), leaseToken: null, leaseExpiresAt: null,
      lastError: null, ...('adminAlertedAt' in doc ? { adminAlertedAt: null } : {}),...('result' in doc?{result:null,completedAt:null}:{}) };
    const changed = await tx.adminAuditLog.updateMany({ where: { id: row.id,
      afterState: { equals: row.afterState as Prisma.InputJsonValue } },
      data: { afterState: after as unknown as Prisma.InputJsonValue, reason: null } });
    if (changed.count !== 1) throw new JobManagementError('Job changed; refresh before retrying', 409);
    await tx.adminAuditLog.create({ data: { operationKey, actorId: input.actorId, actorRole: 'ADMIN',
      action: 'BACKGROUND_JOB_RETRY', entityType: 'BACKGROUND_JOB', entityId: row.id,
      beforeState: { status: doc.status, attemptCount: doc.attemptCount },
      afterState: { status: 'RETRY', attemptCount: doc.attemptCount }, reason: input.reason.trim(),
      metadata: { action: row.action, duplicateRiskConfirmed: input.confirmedDuplicateRisk === true } } });
    return { retried: true, replay: false };
  });
}
