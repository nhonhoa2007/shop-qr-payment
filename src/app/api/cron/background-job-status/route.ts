import { createCronJobHandler } from '@server/infrastructure/cron-handler';
import { getBackgroundJobStatus } from '@server/modules/background-jobs/background-jobs-status.service';

export const GET = createCronJobHandler({
  name: 'background-job-status', version: 1, run: () => getBackgroundJobStatus(),
}, 'Background job status unavailable');
