import { operationalMetrics } from './operational-metrics';
export interface BackgroundJob<T extends object = Record<string, unknown>> {
  name: string;
  version: number;
  run(): Promise<T>;
  isFailure?(result: T): boolean;
}

export interface BackgroundJobEvent {
  event: 'background_job';
  requestId?: string;
  job: string;
  version: number;
  status: 'completed' | 'failed';
  durationMs: number;
  counts?: Record<string, number | boolean | null>;
}

// Only numeric counters leave the handler. Never log payloads, addresses,
// tokens, exception messages or Prisma query parameters.
export async function runBackgroundJob<T extends object>(
  job: BackgroundJob<T>,
  options: { now?: () => number; report?: (event: BackgroundJobEvent) => void; requestId?: string } = {},
): Promise<T> {
  const now = options.now ?? (() => performance.now());
  const report = options.report ?? ((event) => console.info(JSON.stringify(event)));
  const start = now();
  let result: T;
  try {
    result = await job.run();
  } catch (error) {
    report({ event: 'background_job', ...(options.requestId ? { requestId: options.requestId } : {}),
      job: job.name, version: job.version, status: 'failed', durationMs: Math.max(0, now() - start) });
    operationalMetrics.record('job', job.name, Math.max(0, now() - start), true);
    throw error;
  }
  const counts = Object.fromEntries(Object.entries(result).filter(([, value]) =>
    (typeof value === 'number' && Number.isFinite(value)) || typeof value === 'boolean' || value === null
  ));
  const failed = job.isFailure?.(result) ?? false;
  report({ event: 'background_job', ...(options.requestId ? { requestId: options.requestId } : {}),
    job: job.name, version: job.version, status: failed ? 'failed' : 'completed',
    durationMs: Math.max(0, now() - start), counts });
  operationalMetrics.record('job', job.name, Math.max(0, now() - start), failed);
  if (failed) throw new Error('Background job reported failed operations');
  return result;
}
