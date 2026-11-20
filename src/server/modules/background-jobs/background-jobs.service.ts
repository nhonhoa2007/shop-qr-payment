import { runBackgroundJob, type BackgroundJob } from '@server/infrastructure/background-job';
import { prisma } from '@server/database/prisma';
import { processExpiredOrders } from '@server/modules/inventory/inventory.service';
import { processTelegramOutbox } from '@server/modules/telegram/telegram-outbox.service';

export const backgroundJobs: BackgroundJob[] = [
  {
    name: 'expire-orders', version: 1,
    run: async () => {
      const result = await processExpiredOrders(prisma);
      return { ...result };
    },
    isFailure: (result) => typeof result.failed === 'number' && result.failed > 0,
  },
  { name: 'telegram-outbox', version: 1, run: async () => ({ ...await processTelegramOutbox() }) },
];

// Sequential jobs bound database pressure. A failed job must not prevent the
// other jobs from running. Cross-process safety stays in the database CAS/leases.
export async function runBackgroundCycle(
  jobs: BackgroundJob[] = backgroundJobs,
  options: { signal?: AbortSignal } = {},
) {
  const results: Array<{ job: string; success: boolean }> = [];
  for (const job of jobs) {
    if (options.signal?.aborted) break;
    try {
      await runBackgroundJob(job);
      results.push({ job: job.name, success: true });
    } catch {
      results.push({ job: job.name, success: false });
    }
  }
  return { success: results.every((result) => result.success), results };
}
