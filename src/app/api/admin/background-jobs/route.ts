import { jobManagementHandlers } from '@server/modules/background-jobs/job-management.controller';
import { withRequestMetrics } from '@server/infrastructure/request-metrics';
export const GET = withRequestMetrics('/api/admin/background-jobs', jobManagementHandlers.GET);
export const POST = withRequestMetrics('/api/admin/background-jobs', jobManagementHandlers.POST);
