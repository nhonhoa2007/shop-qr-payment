import { createCronJobHandler } from '@server/infrastructure/cron-handler';
import { processBackgroundQueue } from '@server/modules/background-jobs/durable-job.service';
export const POST = createCronJobHandler({ name: 'reports', version: 1, run: () => processBackgroundQueue() }, 'Background queue unavailable');
export const GET = POST;
export const maxDuration = 300;
