import { POST as handlePost } from '@server/modules/wallet/wallet-pay.controller';
import { withRequestMetrics } from '@server/infrastructure/request-metrics';

export const POST = withRequestMetrics('/api/wallet/pay', handlePost);
