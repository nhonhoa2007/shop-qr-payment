import { POST as handlePost } from '@server/modules/orders/orders.controller';
import { withRequestMetrics } from '@server/infrastructure/request-metrics';

export const POST = withRequestMetrics('/api/orders', handlePost);
