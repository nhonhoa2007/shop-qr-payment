import { NextResponse } from 'next/server';
import { requireActiveOperatorPermission } from '@server/modules/admin/active-operator.guard';
import { getAdminOrderPage } from '@server/modules/admin/order-pagination.service';
import { withRequestMetrics } from '@server/infrastructure/request-metrics';
export const GET = withRequestMetrics('/api/admin/orders', async request => {
  const guard = await requireActiveOperatorPermission('orders');
  if (!guard.authorized) return guard.response;
  if (guard.user.isBlocked) return NextResponse.json({error:'Forbidden'},{status:403});
  try {
    const params = new URL(request.url).searchParams;
    return NextResponse.json(await getAdminOrderPage({ cursor:params.get('cursor')??undefined,
      limit:params.has('limit')?Number(params.get('limit')):50, query:params.get('q')??undefined,
      status:params.get('status')??undefined,payment:params.get('payment')??undefined }), {headers:{'cache-control':'no-store'}});
  } catch (error) { return NextResponse.json({error:error instanceof RangeError?error.message:'Order list unavailable'},
    {status:error instanceof RangeError?400:503}); }
});
