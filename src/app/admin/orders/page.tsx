import { requireActiveOperatorPermission } from '@server/modules/admin/active-operator.guard';
import { getServerSession } from 'next-auth';
import { authOptions } from '@server/modules/auth/auth-options';
import { redirect } from 'next/navigation';
import { getAdminOrderPage } from '@server/modules/admin/order-pagination.service';
import { AdminOrdersView } from '@client/views/admin/AdminOrdersView';
import { initialOrderQuery, initialOrderStatus } from '@client/lib/admin-order-filter';
import { canAccessAdminPage } from '@shared/admin-page-access';
import type { Metadata } from 'next';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Quản lý đơn hàng | Quản trị viên Shop QR',
};

export default async function AdminOrdersPage({ searchParams }: { searchParams: Promise<{ q?: string | string[]; search?: string | string[]; status?: string | string[]; payment?: string; cursor?: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user || !canAccessAdminPage(session.user, '/admin/orders')) {
    redirect('/');
  }

  const params = await searchParams;
  const initialQuery = initialOrderQuery(params);
  const initialStatus = initialOrderStatus(params);

  const active=await requireActiveOperatorPermission('orders');
  if(!active.authorized)redirect('/admin');
  let page;
  try { page = await getAdminOrderPage({ query:initialQuery,status:initialStatus,payment:params.payment,cursor:params.cursor }); }
  catch (error) { if (error instanceof RangeError) redirect('/admin/orders'); throw error; }
  return <AdminOrdersView key={`${initialQuery}:${initialStatus}:${params.payment??'ALL'}:${params.cursor??''}`}
    initialOrders={page.orders} initialQuery={initialQuery} initialStatus={initialStatus} initialPayment={params.payment??'ALL'}
    nextCursor={page.nextCursor} hasCursor={Boolean(params.cursor)} />;
}
