import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { verifyCronAuth } from './cron-auth';
import { runBackgroundJob, type BackgroundJob } from './background-job';

export function createCronJobHandler<T extends object>(job: BackgroundJob<T>, errorMessage: string) {
  return async (req: Request) => {
    if (!verifyCronAuth(req)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const requestId = randomUUID();
    const start = performance.now();
    const headers = new Headers({ 'cache-control': 'no-store', 'x-request-id': requestId });
    try {
      const result = await runBackgroundJob(job, { requestId });
      headers.set('server-timing', `job;dur=${(performance.now() - start).toFixed(1)}`);
      return NextResponse.json({ success: true, ...result }, { headers });
    } catch {
      return NextResponse.json({ error: errorMessage }, { status: 500, headers });
    }
  };
}
