import { readPoolMetrics } from '@server/infrastructure/pool-metrics';
import { Prisma } from '@prisma/client';
import { prisma } from '@server/database/prisma';
import { operationalMetrics } from '@server/infrastructure/operational-metrics';
import { getBackgroundJobStatus } from './background-jobs-status.service';

function threshold(name: string, fallback: number) {
  const value = Number(process.env[name] ?? fallback);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}
export async function getOperationsOverview() {
  const [jobs,metrics,connections,pools] = await Promise.all([
    getBackgroundJobStatus(), operationalMetrics.read(),
    prisma.$queryRaw<Array<{ active: number; idle: number; total: number; serverMax: number }>>(Prisma.sql`
      SELECT COUNT(*) FILTER (WHERE state = 'active')::int AS active,
        COUNT(*) FILTER (WHERE state = 'idle')::int AS idle, COUNT(*)::int AS total,
        current_setting('max_connections')::int AS "serverMax"
      FROM pg_stat_activity WHERE datname = current_database()`),
    readPoolMetrics(),
  ]);
  const limits = { apiP95Ms: threshold('OPS_API_P95_MS',1000), jobLagMs: threshold('OPS_JOB_LAG_MS',300000),
    webhookLagMs:threshold('OPS_WEBHOOK_LAG_MS',300000),errorRate: threshold('OPS_ERROR_RATE',.05), minimumSamples: threshold('OPS_MIN_SAMPLES',20) };
  const alerts: Array<{ code: string; message: string }> = [];
  if (jobs.oldestExpiredOrderLagMs > limits.jobLagMs) alerts.push({ code: 'ORDER_LAG',message: 'Đơn hết hạn đang chờ lâu hơn ngưỡng vận hành.' });
  if (jobs.oldestDueReportLagMs > limits.jobLagMs) alerts.push({code:'REPORT_LAG',message:'Báo cáo đang chờ xử lý lâu hơn ngưỡng vận hành.'});
  if (jobs.failedOutbox + jobs.failedBackgroundJobs > 0) alerts.push({ code: 'FAILED_JOBS',message: 'Có công việc thất bại cần kiểm tra.' });
  if (jobs.distributedRedisRequired && !jobs.remoteRedisConfigured) alerts.push({ code: 'REDIS_REQUIRED',message: 'Redis dùng chung chưa được cấu hình.' });
  if (pools.instances.some(pool=>pool.waiting>0)) alerts.push({code:'POOL_WAIT',message:'Có truy vấn đang chờ kết nối database.'});
  if (metrics.source === 'UNAVAILABLE') alerts.push({ code: 'METRICS_UNAVAILABLE',message: 'Không đọc được số liệu tổng hợp từ Redis.' });
  for (const metric of metrics.series.filter(m=>m.category==='webhook'&&m.count>=limits.minimumSamples)) {
    if(metric.p95UpperBoundMs===null||metric.p95UpperBoundMs>limits.webhookLagMs)alerts.push({code:'WEBHOOK_LAG',message:'Độ trễ nhận webhook SePay vượt ngưỡng cấu hình.'});
  }
  for (const metric of metrics.series.filter(m => m.category === 'api' && m.count >= limits.minimumSamples)) {
    if (metric.p95UpperBoundMs === null || metric.p95UpperBoundMs > limits.apiP95Ms) alerts.push({ code: 'API_LATENCY',message: `${metric.label}: p95 vượt ngưỡng cấu hình.` });
    if (metric.errorRate > limits.errorRate) alerts.push({ code: 'API_ERRORS',message: `${metric.label}: tỷ lệ lỗi vượt ngưỡng cấu hình.` });
  }
  return { jobs,metrics,pools,connections: connections[0],limits,alerts,measuredAt: new Date().toISOString() };
}
