import { prisma } from '@server/database/prisma';
import { processExpiredOrders } from '@server/modules/inventory/inventory.service';
import { createCronJobHandler } from '@server/infrastructure/cron-handler';

export function createExpireOrdersHandler(processor = () => processExpiredOrders(prisma)) {
  return createCronJobHandler({
    name: 'expire-orders', version: 1,
    run: async () => {
      const result = await processor();
      return { ...result, timestamp: new Date().toISOString() };
    },
    isFailure: (result) => result.failed > 0,
  }, 'Order expiry processing failed');
}

export const GET = createExpireOrdersHandler();
export const POST = GET;
