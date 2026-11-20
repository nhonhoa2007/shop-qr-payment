import { POST as handlePost } from '@server/modules/payment/sepay-webhook.controller';
import { withRequestMetrics } from '@server/infrastructure/request-metrics';

export const POST = withRequestMetrics('/api/webhooks/sepay', handlePost);
