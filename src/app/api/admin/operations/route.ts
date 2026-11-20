import { NextResponse } from 'next/server';
import { requireActiveAdmin } from '@server/modules/admin/active-operator.guard';
import { getOperationsOverview } from '@server/modules/background-jobs/operations.service';
import { withRequestMetrics } from '@server/infrastructure/request-metrics';
export const GET = withRequestMetrics('/api/admin/operations', async () => {
  const guard = await requireActiveAdmin();
  if (!guard.authorized) return guard.response;
  if (guard.user.isBlocked) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  try { return NextResponse.json(await getOperationsOverview(), { headers: { 'cache-control': 'no-store' } }); }
  catch { return NextResponse.json({ error: 'Operational status unavailable' }, { status: 503 }); }
});
