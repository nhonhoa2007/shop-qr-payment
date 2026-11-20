import { setTimeout } from 'node:timers/promises';
import { runtimeConfigurationIssues } from '../src/server/infrastructure/runtime-config.ts';

async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== '--watch')) throw new Error('Usage: process-background-jobs.ts [--watch]');
  const issues = runtimeConfigurationIssues(process.env,'worker');
  if (issues.length) { console.error(JSON.stringify({event:'worker_configuration',issues})); throw new Error('Invalid worker configuration'); }
  const intervalMs = Number(process.env.BACKGROUND_WORKER_INTERVAL_MS ?? 60_000);
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1_000 || intervalMs > 3_600_000) {
    throw new Error('BACKGROUND_WORKER_INTERVAL_MS must be between 1000 and 3600000');
  }
  const { runBackgroundCycle } = await import('../src/server/modules/background-jobs/background-jobs.service.ts');
  const { prisma } = await import('../src/server/database/prisma.ts');
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  try {
    do {
      const result = await runBackgroundCycle(undefined, { signal: controller.signal });
      if (!result.success && !args.includes('--watch')) process.exitCode = 1;
      if (!args.includes('--watch') || controller.signal.aborted) break;
      try {
        await setTimeout(intervalMs, undefined, { signal: controller.signal });
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      }
    } while (!controller.signal.aborted);
  } finally {
    process.removeListener('SIGTERM', stop);
    process.removeListener('SIGINT', stop);
    await prisma.$disconnect();
  }
}

main().catch(() => {
  console.error(JSON.stringify({ event: 'background_worker', status: 'failed' }));
  process.exitCode = 1;
});
