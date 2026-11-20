import { NextResponse } from 'next/server';
import type { PrismaClient } from '@prisma/client';
import { prisma } from '@server/database/prisma';
import type { GuardResult } from '@server/modules/admin/guards';
import { requireActiveAdmin } from '@server/modules/admin/active-operator.guard';
import { enqueueAnalyticsReport } from './durable-job.service';
import { JobManagementError, getManagedJob, listManagedJobs, retryManagedJob } from './job-management.service';
import type { ReportRange } from './durable-job.types';

type Context = { params: Promise<{ id: string }> };
async function readBody(req: Request) {
  if (!req.headers.get('content-type')?.toLowerCase().includes('application/json')) {
    throw new JobManagementError('Content-Type must be application/json', 415);
  }
  const origin = req.headers.get('origin');
  const expected = new URL(process.env.NEXTAUTH_URL ?? req.url).origin;
  if (origin && origin !== expected) throw new JobManagementError('Invalid request origin', 403);
  const reader = req.body?.getReader();
  if (!reader) throw new JobManagementError('JSON body is required');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 8192) { await reader.cancel(); throw new JobManagementError('Body too large', 413); }
      chunks.push(value);
    }
    const decoded: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) throw new Error();
    return decoded as Record<string, unknown>;
  } catch (error) {
    if (error instanceof JobManagementError) throw error;
    throw new JobManagementError('Invalid JSON body');
  }
}
function assertKeys(body: Record<string, unknown>, keys: string[]) {
  if (Object.keys(body).some(key => !keys.includes(key))) throw new JobManagementError('Unexpected field');
}
async function jobId(context: Context) {
  const { id } = await context.params;
  if (!/^[a-zA-Z0-9_-]{1,200}$/.test(id)) throw new JobManagementError('Invalid job ID');
  return id;
}
export function createJobManagementHandlers(deps: { db?: PrismaClient; authenticate?: () => Promise<GuardResult> } = {}) {
  const db = deps.db ?? prisma;
  const authenticate = deps.authenticate ?? requireActiveAdmin;
  async function guarded(run: (actorId: string) => Promise<NextResponse>) {
    try {
      const guard = await authenticate();
      if (!guard.authorized) { guard.response.headers.set('cache-control','no-store'); return guard.response; }
      if (guard.user.role !== 'ADMIN' || guard.user.isBlocked) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
      const response = await run(guard.user.id);
      response.headers.set('cache-control', 'no-store');
      return response;
    } catch (error) {
      const status = error instanceof JobManagementError ? error.status : error instanceof Error && error.message === 'IDEMPOTENCY_CONFLICT' ? 409 : 500;
      return NextResponse.json({ error: status === 500 ? 'Job operation failed' : error instanceof Error ? error.message : 'Invalid request' },
        { status, headers: { 'cache-control': 'no-store' } });
    }
  }
  return {
    GET: (req: Request) => guarded(async () => {
      const query = new URL(req.url).searchParams;
      return NextResponse.json(await listManagedJobs(db, { status: query.get('status'), cursor: query.get('cursor'),
        limit: query.has('limit') ? Number(query.get('limit')) : 20 }));
    }),
    POST: (req: Request) => guarded(async actorId => {
      const body = await readBody(req);
      assertKeys(body, ['range', 'idempotencyKey']);
      if (typeof body.range !== 'string' || !['today','7days','month'].includes(body.range) ||
        typeof body.idempotencyKey !== 'string' || !/^[a-zA-Z0-9_-]{16,100}$/.test(body.idempotencyKey)) {
        throw new JobManagementError('Invalid report request');
      }
      return NextResponse.json(await enqueueAnalyticsReport(db, actorId, body.range as ReportRange, body.idempotencyKey), { status: 202 });
    }),
    DETAIL: (_req: Request, context: Context) => guarded(async () => NextResponse.json(await getManagedJob(db, await jobId(context)))),
    RETRY: (req: Request, context: Context) => guarded(async actorId => {
      const body = await readBody(req);
      assertKeys(body, ['revision','reason','confirmedDuplicateRisk']);
      if (typeof body.revision !== 'string' || typeof body.reason !== 'string' ||
        (body.confirmedDuplicateRisk !== undefined && typeof body.confirmedDuplicateRisk !== 'boolean')) {
        throw new JobManagementError('Invalid retry request');
      }
      return NextResponse.json(await retryManagedJob(db, { id: await jobId(context), revision: body.revision,
        reason: body.reason, confirmedDuplicateRisk: body.confirmedDuplicateRisk, actorId }));
    }),
  };
}
export const jobManagementHandlers = createJobManagementHandlers();
