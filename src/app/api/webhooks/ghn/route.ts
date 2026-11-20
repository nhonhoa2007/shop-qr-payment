import { POST as handlePOST } from '@server/modules/shipping/ghn-webhook.controller';
import { withRequestMetrics } from '@server/infrastructure/request-metrics';
export const POST = withRequestMetrics('/api/webhooks/ghn',handlePOST);
