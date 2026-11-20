import { POST as handlePOST } from '@server/modules/shipping/shipping-fee.controller';
import { withRequestMetrics } from '@server/infrastructure/request-metrics';
export const POST = withRequestMetrics('/api/shipping/fee',handlePOST);
