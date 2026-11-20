import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';

export interface DurableJobState {
  status: 'PENDING' | 'PROCESSING' | 'RETRY' | 'SENT' | 'SUCCEEDED' | 'FAILED';
  attemptCount: number;
  firstAttemptAt: string | null;
  lastAttemptAt: string | null;
  nextAttemptAt: string;
  expiresAt: string;
  leaseToken: string | null;
  leaseExpiresAt: string | null;
  lastError: string | null;
}
export interface DurableJobRow {
  id: string; operationKey: string; action: string; entityId: string;
  afterState: unknown; metadata: unknown; reason: string | null; createdAt: Date;
}
export interface DurableJobStore {
  adminAuditLog: {
    findMany(args: Record<string, unknown>): Promise<DurableJobRow[]>;
    updateMany(args: { where: Record<string, unknown>; data: Record<string, unknown> }): Promise<{ count: number }>;
    findUnique?(args: Record<string, unknown>): Promise<{ afterState: unknown } | null>;
    upsert?(args: Record<string, unknown>): Promise<unknown>;
    createMany?(args:Record<string,unknown>):Promise<{count:number}>;
  };
}
export interface DurableDelivery {
  ok: boolean; error?: string; retryAfterSeconds?: number; retryable?: boolean; result?: unknown;
}
export interface DurableJobAdapter<D extends DurableJobState> {
  action: 'TELEGRAM_OUTBOX' | 'BACKGROUND_JOB';
  parse(value: unknown): D | null;
  malformed(row: DurableJobRow, now: Date): D;
  dispatch(document: D, row: DurableJobRow): Promise<DurableDelivery>;
  complete(document: D, delivery: DurableDelivery, now: Date): D;
  onFailure?(row: DurableJobRow, document: D, now: Date): Promise<void>;
  needsAlert?(document: D): boolean;
  leaseMs?: number;
}
export interface DurableProcessOptions {
  batchSize?: number; timeBudgetMs?: number; now?: () => Date; randomUUID?: () => string;
}
export interface DurableProcessResult {
  scanned: number; claimed: number; completed: number; retried: number; failed: number; skipped: number;
}

export function nextJobAttempt(attempt: number, now: Date, expires: Date, retryAfterSeconds = 0): Date | null {
  const minutes = [1, 2, 5, 10, 30, 60][Math.max(0, Math.min(attempt - 1, 5))];
  const delay = Math.max(minutes * 60_000, Number.isFinite(retryAfterSeconds) ? Math.max(0, retryAfterSeconds) * 1000 : 0);
  const next = new Date(now.getTime() + delay);
  return next < expires ? next : null;
}

export function dueJobWhere(action: string, now: Date, includeAlerts = false): Prisma.AdminAuditLogWhereInput {
  const time = now.toISOString();
  return { action, OR: [
    ...['PENDING', 'RETRY'].map((status) => ({ AND: [
      { afterState: { path: ['status'], equals: status } },
      { OR: [ { afterState: { path: ['nextAttemptAt'], lte: time } },
        { afterState: { path: ['expiresAt'], lte: time } } ] },
    ] })),
    { AND: [ { afterState: { path: ['status'], equals: 'PROCESSING' } },
      { afterState: { path: ['leaseExpiresAt'], lte: time } } ] },
    ...(includeAlerts ? [{ AND: [
      { afterState: { path: ['status'], equals: 'FAILED' } },
      { afterState: { path: ['adminAlertedAt'], equals: Prisma.JsonNull } },
    ] }] : []),
  ] };
}
function isDue(document: DurableJobState, now: Date) {
  return (['PENDING', 'RETRY'].includes(document.status) &&
    (Date.parse(document.nextAttemptAt) <= +now || Date.parse(document.expiresAt) <= +now)) ||
    (document.status === 'PROCESSING' && document.leaseExpiresAt !== null && Date.parse(document.leaseExpiresAt) <= +now);
}
function jsonEquals(value: unknown) { return { equals: value == null ? Prisma.AnyNull : value as Prisma.InputJsonValue }; }

export async function processDurableJobs<D extends DurableJobState>(
  db: DurableJobStore, adapter: DurableJobAdapter<D>, options: DurableProcessOptions = {},
): Promise<DurableProcessResult> {
  const batchSize = options.batchSize ?? 50;
  const budget = options.timeBudgetMs ?? 20_000;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 200) throw new RangeError('Invalid job batch size');
  if (!Number.isSafeInteger(budget) || budget < 1 || budget > 60_000) throw new RangeError('Invalid job time budget');
  const deadline = performance.now() + budget;
  const clock = options.now ?? (() => new Date());
  const token = options.randomUUID ?? randomUUID;
  const leaseMs = adapter.leaseMs ?? 120_000;
  const orderBy = [{ createdAt: 'asc' }, { id: 'asc' }];
  const active = await db.adminAuditLog.findMany({
    where: dueJobWhere(adapter.action, clock(), Boolean(adapter.onFailure)), orderBy, take: batchSize,
  });
  // Persist the validation cursor so old terminal records do not pin the
  // validation window forever. Legacy test/store adapters can omit this facility.
  const cursorKey = `background:scan:${adapter.action}`;
  const checkpoint = db.adminAuditLog.findUnique && (db.adminAuditLog.upsert || db.adminAuditLog.createMany)
    ? await db.adminAuditLog.findUnique({ where: { operationKey: cursorKey } }) : null;
  const value = checkpoint?.afterState as { id?: unknown; createdAt?: unknown } | undefined;
  const cursor = value && typeof value.id === 'string' && typeof value.createdAt === 'string' &&
    Number.isFinite(Date.parse(value.createdAt)) ? { id: value.id, createdAt: new Date(value.createdAt) } : null;
  const validation = await db.adminAuditLog.findMany({
    where: { action: adapter.action, ...(cursor ? { createdAt:{gte:cursor.createdAt}, OR: [
      { createdAt: { gt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { gt: cursor.id } },
    ] } : {}) }, orderBy, take: batchSize,
  });
  const rows = [...new Map([...active, ...validation].map(row => [row.id, row])).values()];
  const visited = new Set<string>();
  const result: DurableProcessResult = { scanned: rows.length, claimed: 0, completed: 0, retried: 0, failed: 0, skipped: 0 };
  let alertFailed = false;
  async function notify(row: DurableJobRow, document: D, now: Date) {
    if (!adapter.onFailure || (adapter.needsAlert && !adapter.needsAlert(document))) return;
    try { await adapter.onFailure(row, document, now); } catch { alertFailed = true; }
  }
  for (const [index, row] of rows.entries()) {
    if (performance.now() >= deadline) { result.skipped += rows.length - index; break; }
    visited.add(row.id);
    const now = clock();
    const parsed = adapter.parse(row.afterState);
    const validLease=parsed&&(parsed.status==='PROCESSING'?Boolean(parsed.leaseToken&&parsed.leaseExpiresAt)
      :parsed.leaseToken===null&&parsed.leaseExpiresAt===null);
    const document=validLease?parsed:null;
    if (!document) {
      const failed = adapter.malformed(row, now);
      const changed = await db.adminAuditLog.updateMany({ where: { id: row.id, afterState: jsonEquals(row.afterState) },
        data: { beforeState: row.afterState == null ? Prisma.JsonNull : row.afterState as Prisma.InputJsonValue, afterState: failed as unknown as Prisma.InputJsonValue, reason: failed.lastError } });
      if (changed.count === 1) { result.failed++; await notify(row, failed, now); } else result.skipped++;
      continue;
    }
    if (document.status === 'FAILED') { await notify(row, document, now); result.skipped++; continue; }
    if (!isDue(document, now)) { result.skipped++; continue; }
    if (Date.parse(document.expiresAt) <= +now) {
      const failed = { ...document, status: 'FAILED', leaseToken: null, leaseExpiresAt: null,
        lastError: 'EXPIRED: Delivery window elapsed' } as D;
      const changed = await db.adminAuditLog.updateMany({ where: { id: row.id, afterState: jsonEquals(row.afterState) },
        data: { afterState: failed as unknown as Prisma.InputJsonValue, reason: failed.lastError } });
      if (changed.count === 1) { result.failed++; await notify(row, failed, now); } else result.skipped++;
      continue;
    }
    const claimed = { ...document, status: 'PROCESSING', attemptCount: document.attemptCount + 1,
      firstAttemptAt: document.firstAttemptAt ?? now.toISOString(), lastAttemptAt: now.toISOString(),
      leaseToken: token(), leaseExpiresAt: new Date(+now + leaseMs).toISOString() } as D;
    const changed = await db.adminAuditLog.updateMany({ where: { id: row.id, afterState: jsonEquals(row.afterState) },
      data: { afterState: claimed as unknown as Prisma.InputJsonValue } });
    if (changed.count !== 1) { result.skipped++; continue; }
    result.claimed++;
    let delivery: DurableDelivery;
    try { delivery = await adapter.dispatch(claimed, row); }
    catch { delivery = { ok: false, error: 'EXECUTION_FAILED: Handler unavailable' }; }
    const finished = clock();
    if (delivery.ok) {
      const completed = adapter.complete(claimed, delivery, finished);
      const saved = await db.adminAuditLog.updateMany({ where: { id: row.id, afterState: jsonEquals(claimed) },
        data: { afterState: completed as unknown as Prisma.InputJsonValue, reason: null } });
      if (saved.count === 1) result.completed++; else result.skipped++;
      continue;
    }
    const next = delivery.retryable === false ? null : nextJobAttempt(claimed.attemptCount, finished,
      new Date(claimed.expiresAt), delivery.retryAfterSeconds);
    const failed = { ...claimed, status: next ? 'RETRY' : 'FAILED', nextAttemptAt: next?.toISOString() ?? claimed.nextAttemptAt,
      leaseToken: null, leaseExpiresAt: null, lastError: (delivery.error ?? 'EXECUTION_FAILED').slice(0, 500) } as D;
    const saved = await db.adminAuditLog.updateMany({ where: { id: row.id, afterState: jsonEquals(claimed) },
      data: { afterState: failed as unknown as Prisma.InputJsonValue, reason: failed.lastError } });
    if (saved.count !== 1) { result.skipped++; continue; }
    if (next) result.retried++; else { result.failed++; await notify(row, failed, finished); }
  }
  if (db.adminAuditLog.upsert || db.adminAuditLog.createMany) {
    let last: DurableJobRow | undefined;
    for (const row of validation) { if (!visited.has(row.id)) break; last = row; }
    if (last || validation.length === 0) {
      const afterState = validation.length < batchSize && (!last || last.id === validation.at(-1)?.id)
        ? { id: null, createdAt: null } : { id: last!.id, createdAt: last!.createdAt.toISOString() };
      const state = {...afterState,generation:token()};
      if(checkpoint) await db.adminAuditLog.updateMany({where:{operationKey:cursorKey,afterState:jsonEquals(checkpoint.afterState)},data:{afterState:state}});
      else {
        const data={operationKey:cursorKey,actorId:'system:jobs',actorRole:'SYSTEM',action:'BACKGROUND_SCAN_CURSOR',entityType:'SYSTEM',entityId:adapter.action,afterState:state};
        if(db.adminAuditLog.createMany)await db.adminAuditLog.createMany({data:[data],skipDuplicates:true});
        else await db.adminAuditLog.upsert!({where:{operationKey:cursorKey},update:{},create:data});
      }
    }
  }
  if (alertFailed) throw new Error('Background job failure alert could not be persisted');
  return result;
}
