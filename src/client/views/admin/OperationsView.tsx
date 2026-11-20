'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import Link from 'next/link';
import { formatVND } from '@shared/utils';

type Job = { id: string; action: string; status: string; eventType: string; attemptCount: number;
  createdAt: string; retryable: boolean; revision: string; failureCategory: string | null };
type Overview = {
  jobs: { expiredOrders: number; oldestExpiredOrderLagMs: number; activeOutbox: number; failedOutbox: number; activeBackgroundJobs:number; failedBackgroundJobs:number };
  metrics: { source: string; windowStart: string; series: Array<{ category: string; label: string; count: number;
    errors: number; averageMs: number; p95UpperBoundMs: number | null; errorRate: number }> };
  pools: {source:string;instances:Array<{instance:string;limit:number;busy:number;idle:number;open:number;waiting:number;waitP95Ms:number|null}>};
  connections: { active: number; idle: number; total: number; serverMax: number };
  alerts: Array<{ code: string; message: string }>; measuredAt: string;
};
const labels: Record<string,string> = { PENDING:'Đang chờ',PROCESSING:'Đang xử lý',RETRY:'Chờ thử lại',
  SENT:'Đã gửi',SUCCEEDED:'Hoàn tất',FAILED:'Thất bại',INVALID:'Cần kiểm tra dữ liệu' };
const button = 'rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm disabled:opacity-50 hover:bg-slate-50';
async function read<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, { cache: 'no-store', ...options });
  const data = await response.json().catch(()=>{throw new Error('Không thể đọc phản hồi. Vui lòng thử lại.');});
  if (!response.ok) throw new Error(data.error || 'Không thể tải dữ liệu vận hành');
  return data;
}
export function OperationsView() {
  const [overview,setOverview] = useState<Overview | null>(null);
  const [jobs,setJobs] = useState<Job[]>([]);
  const [status,setStatus] = useState('FAILED');
  const [nextCursor,setNextCursor] = useState<string | null>(null);
  const [cursor,setCursor] = useState('');
  const [loading,setLoading] = useState(false);
  const [error,setError] = useState('');
  const [retry,setRetry] = useState<Job | null>(null);
  const [reason,setReason] = useState('');
  const [confirmed,setConfirmed] = useState(false);
  const [saving,setSaving] = useState(false);
  const [range,setRange] = useState('7days');
  const [details,setDetails]=useState<Record<string,unknown>|null>(null);
  const [report,setReport] = useState<Record<string,unknown> | null>(null);
  const active = useRef<AbortController | null>(null);
  const reportKey=useRef<{range:string;id:string}|null>(null);
  const creatingReport=useRef(false);
  const refresh = useCallback(async () => {
    active.current?.abort(); const controller = new AbortController(); active.current = controller;
    setLoading(true);
    try {
      const [metrics,page] = await Promise.all([
        read<Overview>('/api/admin/operations',{signal:controller.signal}),
        read<{jobs:Job[];nextCursor:string | null}>(`/api/admin/background-jobs?limit=20&status=${status}&cursor=${encodeURIComponent(cursor)}`,
          {signal:controller.signal}),
      ]);
      if (controller.signal.aborted) return;
      setOverview(metrics); setJobs(page.jobs); setNextCursor(page.nextCursor); setError('');
    } catch (caught) {
      if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : 'Không thể tải dữ liệu');
    } finally { if (!controller.signal.aborted) setLoading(false); }
  },[status,cursor]);
  useEffect(() => {
    const initial = setTimeout(() => { void refresh(); },0);
    const timer = setInterval(() => { void refresh(); },30_000);
    return () => { clearTimeout(initial); clearInterval(timer); active.current?.abort(); };
  },[refresh]);
  async function submitRetry() {
    if (!retry) return;
    setSaving(true);
    try {
      await read(`/api/admin/background-jobs/${encodeURIComponent(retry.id)}/retry`,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({revision:retry.revision,reason,confirmedDuplicateRisk:confirmed})});
      setRetry(null); toast.success('Đã đưa công việc vào lịch thử lại'); await refresh();
    } catch (caught) { toast.error(caught instanceof Error ? caught.message : 'Không thể thử lại'); }
    finally { setSaving(false); }
  }
  async function enqueueReport() {
    if(creatingReport.current)return;
    creatingReport.current=true;
    setSaving(true);
    try {
      if(reportKey.current?.range!==range)reportKey.current={range,id:Array.from(crypto.getRandomValues(new Uint8Array(16)),value=>value.toString(16).padStart(2,'0')).join('')};
      await read('/api/admin/background-jobs',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({range,idempotencyKey:reportKey.current!.id})});
      reportKey.current=null;
      toast.success('Đã lên lịch tạo báo cáo');
      if(status==='PENDING'&&!cursor)await refresh();else{setCursor('');setStatus('PENDING');}
    } catch (caught) { toast.error(caught instanceof Error ? caught.message : 'Không thể tạo báo cáo'); }
    finally { creatingReport.current=false;setSaving(false); }
  }
  async function openDetails(job:Job) {
    try {const data=await read<Record<string,unknown>>(`/api/admin/background-jobs/${encodeURIComponent(job.id)}`);
      setDetails(data);setReport(data.result as Record<string,unknown>|null);}
    catch(caught){toast.error(caught instanceof Error?caught.message:'Không đọc được chi tiết công việc');}
  }
  const summary = report?.summary as Record<string,unknown> | undefined;
  return <div className="mx-auto max-w-7xl space-y-6 p-4 md:p-8">
    <div className="flex flex-wrap items-center justify-between gap-3"><div><h1 className="text-2xl font-semibold">Vận hành hệ thống</h1>
      <p className="mt-1 text-sm text-slate-500">Theo dõi độ trễ, công việc nền và các mục cần xử lý.</p></div>
      <button className={button} disabled={loading} onClick={() => void refresh()}>{loading ? 'Đang tải…' : 'Làm mới'}</button></div>
    {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-red-800">{error}</p>}
    {overview && <>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{[
        ['Đơn quá hạn đang chờ',overview.jobs.expiredOrders],['Chậm nhả hàng sau grace',`${Math.round(overview.jobs.oldestExpiredOrderLagMs/1000)} giây`],
        ['Thông báo đang xử lý',overview.jobs.activeOutbox],['Thông báo thất bại',overview.jobs.failedOutbox],['Báo cáo đang chờ',overview.jobs.activeBackgroundJobs],['Báo cáo thất bại',overview.jobs.failedBackgroundJobs],
      ].map(([name,value]) => <div key={name} className="rounded-xl border bg-white p-4"><p className="text-sm text-slate-500">{name}</p><p className="mt-2 text-2xl font-semibold">{value}</p></div>)}</div>
      {overview.alerts.length > 0 && <section aria-label="Cảnh báo" className="rounded-xl border border-amber-200 bg-amber-50 p-4"><h2 className="font-semibold">Cần kiểm tra</h2>
        <ul className="mt-2 space-y-1 text-sm">{overview.alerts.map((alert,i) => <li key={`${alert.code}-${i}`}>{alert.message}</li>)}</ul></section>}
      <section className="rounded-xl border bg-white p-4"><h2 className="font-semibold">Độ trễ và tỷ lệ lỗi</h2>
        <p className="my-2 text-xs text-slate-500">{overview.metrics.source === 'REDIS' ? 'Số liệu tổng hợp từ các instance' : overview.metrics.source === 'LOCAL' ? 'Số liệu của instance hiện tại' : 'Chưa có nguồn số liệu khả dụng'}.
          Cửa sổ theo giờ từ {new Date(overview.metrics.windowStart).toLocaleString('vi-VN')}. p95 hiển thị cận trên của khoảng đo.</p>
        <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr className="border-b"><th className="py-2">Luồng</th><th>Lượt đo</th><th>Trung bình</th><th>p95 ≤</th><th>Lỗi</th></tr></thead>
          <tbody>{overview.metrics.series.map(row => <tr className="border-b last:border-0" key={`${row.category}:${row.label}`}><td className="py-2">{row.label}</td><td>{row.count}</td>
            <td>{row.averageMs.toFixed(1)} ms</td><td>{row.p95UpperBoundMs === null ? '> 600.000 ms' : `${row.p95UpperBoundMs} ms`}</td><td>{(row.errorRate*100).toFixed(1)}%</td></tr>)}</tbody></table></div>
        {!overview.metrics.series.length && <p className="py-3 text-sm text-slate-500">Chưa đủ dữ liệu. Các lượt gọi tiếp theo sẽ được ghi nhận.</p>}
        <p className="mt-3 text-xs text-slate-500">Kết nối PostgreSQL của database: {overview.connections.total}, đang chạy {overview.connections.active}, chờ {overview.connections.idle}.
          Giới hạn toàn server: {overview.connections.serverMax}.</p>
        <h3 className="mt-4 font-medium">Pool theo instance</h3><p className="mt-1 text-xs text-slate-500">Snapshot từ các instance có cập nhật trong 3 phút gần nhất.</p><div className="overflow-x-auto"><table className="mt-2 w-full text-left text-sm"><thead><tr className="border-b"><th>Instance</th><th>Đang dùng / giới hạn</th><th>Đang chờ</th><th>p95 chờ ≤</th></tr></thead>
          <tbody>{overview.pools.instances.map(pool=><tr key={pool.instance}><td className="py-2">{pool.instance.slice(0,8)}</td><td>{pool.busy} / {pool.limit}</td><td>{pool.waiting}</td><td>{pool.waitP95Ms??'>50.000'} ms</td></tr>)}</tbody></table></div>
        {overview.pools.source==='UNAVAILABLE'&&<p className="text-sm text-amber-700">Chưa đọc được pool dùng chung.</p>}
      </section>
    </>}
    <section className="rounded-xl border bg-white p-4"><div className="flex flex-wrap items-center justify-between gap-3"><h2 className="font-semibold">Công việc nền</h2>
      <label className="text-sm">Trạng thái <select className="ml-2 rounded-lg border p-2" value={status} onChange={e => {setStatus(e.target.value);setCursor('');}}>
        <option value="">Tất cả</option>{Object.entries(labels).filter(([value])=>value!=='INVALID').map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label></div>
      <div className="my-4 flex flex-wrap gap-2"><label className="text-sm">Báo cáo doanh thu <select className="ml-2 rounded-lg border p-2" value={range} onChange={e=>setRange(e.target.value)}>
        <option value="today">Hôm nay</option><option value="7days">7 ngày</option><option value="month">30 ngày</option></select></label>
        <button className={button} disabled={saving} onClick={()=>void enqueueReport()}>Tạo báo cáo</button></div>
      <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr className="border-b"><th className="py-2">Công việc</th><th>Trạng thái</th><th>Lượt thử</th><th>Tạo lúc</th><th>Thao tác</th></tr></thead>
        <tbody>{jobs.map(job=><tr className="border-b last:border-0" key={job.id}><td className="py-3">{job.action==='TELEGRAM_OUTBOX'?'Thông báo đơn hàng':'Báo cáo doanh thu'}<p className="text-xs text-slate-400">{job.id}</p></td>
          <td>{labels[job.status]??job.status}{job.failureCategory&&<p className="text-xs text-red-700">{job.failureCategory}</p>}</td><td>{job.attemptCount}</td><td>{new Date(job.createdAt).toLocaleString('vi-VN')}</td>
          <td><button className={button} onClick={()=>void openDetails(job)}>Chi tiết</button> {job.retryable&&<button className={button} onClick={()=>{setRetry(job);setReason('');setConfirmed(false);}}>Thử lại</button>}
            {job.action==='BACKGROUND_JOB'&&job.status==='SUCCEEDED'&&<button className={button} onClick={()=>void openDetails(job)}>Xem báo cáo</button>}</td></tr>)}</tbody></table></div>
      {!jobs.length&&<p className="py-4 text-sm text-slate-500">Không có công việc ở trạng thái này.</p>}
      <div className="mt-4 flex gap-2">{cursor&&<button className={button} onClick={()=>setCursor('')}>Về đầu</button>}
        {nextCursor&&<button className={button} disabled={loading} onClick={()=>setCursor(nextCursor)}>Trang tiếp</button>}</div>
    </section>
    {retry&&<section role="dialog" aria-modal="false" aria-labelledby="retry-title" className="rounded-xl border border-amber-300 bg-amber-50 p-4">
      <h2 id="retry-title" className="font-semibold">Thử lại công việc</h2><label className="mt-3 block text-sm">Lý do xử lý
        <textarea className="mt-1 w-full rounded-lg border bg-white p-2" maxLength={500} value={reason} onChange={e=>setReason(e.target.value)} /></label>
      {retry.action==='TELEGRAM_OUTBOX'&&<label className="my-3 flex gap-2 text-sm"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} />
        Tôi hiểu Telegram có thể gửi lại thông báo đã nhận trước đó.</label>}
      <div className="mt-3 flex gap-2"><button className={button} disabled={saving||reason.trim().length<8||(retry.action==='TELEGRAM_OUTBOX'&&!confirmed)} onClick={()=>void submitRetry()}>Xác nhận thử lại</button>
        <button className={button} disabled={saving} onClick={()=>setRetry(null)}>Hủy</button></div></section>}
    {details&&<section className="rounded-xl border bg-white p-4"><div className="flex justify-between"><h2 className="font-semibold">Chi tiết công việc</h2>
      <button className={button} onClick={()=>{setDetails(null);setReport(null);}}>Đóng</button></div>
      <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2">{[['Mã công việc','id'],['Trạng thái','status'],['Lượt thử','attemptCount'],['Lần thử gần nhất','lastAttemptAt'],['Lần xử lý tiếp','nextAttemptAt'],['Hết hạn','expiresAt']].map(([label,key])=>
        <div key={key}><dt className="text-slate-500">{label}</dt><dd className="break-all">{details[key]===null?'—':String(details[key]??'—')}</dd></div>)}</dl>
      {typeof details.failureHint==='string'&&<p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{details.failureHint}</p>}
      {typeof details.relatedOrderCode==='string'&&<Link className="mt-3 inline-block text-sm text-blue-700" href={`/admin/orders?q=${encodeURIComponent(details.relatedOrderCode)}`}>Xem đơn hàng liên quan</Link>}
    </section>}
    {summary&&<section className="rounded-xl border bg-white p-4"><div className="flex justify-between"><h2 className="font-semibold">Báo cáo đã hoàn tất</h2><button className={button} onClick={()=>setReport(null)}>Đóng</button></div>
      <dl className="mt-3 grid gap-3 sm:grid-cols-2"><div><dt>Tổng doanh thu</dt><dd>{formatVND(Number(summary.totalRevenue??0))}</dd></div>
        <div><dt>Doanh thu kỳ đã chọn</dt><dd>{formatVND(Number(summary.periodRevenue??0))}</dd></div><div><dt>Tổng đơn hàng</dt><dd>{String(summary.totalOrders??0)}</dd></div>
        <div><dt>Tổng khách hàng</dt><dd>{String(summary.totalCustomers??0)}</dd></div></dl></section>}
  </div>;
}
