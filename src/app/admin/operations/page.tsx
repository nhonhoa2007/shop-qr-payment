import { redirect } from 'next/navigation';
import { requireActiveAdmin } from '@server/modules/admin/active-operator.guard';
import { OperationsView } from '@client/views/admin/OperationsView';
export const dynamic = 'force-dynamic';
export const metadata = { title: 'Vận hành hệ thống | shop.' };
export default async function OperationsPage() {
  const guard = await requireActiveAdmin();
  if (!guard.authorized || guard.user.isBlocked) redirect('/admin');
  return <OperationsView />;
}
