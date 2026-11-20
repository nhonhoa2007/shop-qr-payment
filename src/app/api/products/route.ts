import { GET as handleGET, POST as handlePOST, PUT as handlePUT, DELETE as handleDELETE } from '@server/modules/products/products.controller';
import { withRequestMetrics } from '@server/infrastructure/request-metrics';
export const GET = withRequestMetrics('/api/products',handleGET);
export const POST = withRequestMetrics('/api/products',handlePOST);
export const PUT = withRequestMetrics('/api/products',handlePUT);
export const DELETE = withRequestMetrics('/api/products',handleDELETE);
