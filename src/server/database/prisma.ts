if (typeof window !== 'undefined') {
  throw new Error('This module is server-only and cannot be executed on the client');
}

// Fallback an toàn cho local dev khi chưa cấu hình file .env
if (!process.env.DATABASE_URL) {
  if (process.env.NODE_ENV === 'production') throw new Error('DATABASE_URL is required in production');
  process.env.DATABASE_URL =
    process.env.NODE_ENV === 'test'
      ? 'postgresql://postgres:postgres@localhost:5432/shop_qr_test?schema=public'
      : 'postgresql://postgres:postgres@localhost:5432/shopqr?schema=public';
}

import { PrismaClient } from '@prisma/client';
import { databaseConnectionUrl } from './connection-config';
import { registerPoolMetrics } from '@server/infrastructure/pool-metrics';
import { operationalMetrics } from '@server/infrastructure/operational-metrics';

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

function createPrismaClient() {
  const queryMetricsEnabled = process.env.OPERATIONAL_METRICS_ENABLED !== 'false' || process.env.DB_QUERY_METRICS_ENABLED === 'true';
  const client = new PrismaClient({
    datasources: {db:{url:databaseConnectionUrl(process.env.DATABASE_URL!)}},
    log: queryMetricsEnabled
      ? [{ emit: 'event', level: 'query' }, 'error']
      : process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
  });
  if (queryMetricsEnabled) {
    client.$on('query', (event) => {
      operationalMetrics.record('database', event.target, event.duration);
      if (process.env.DB_QUERY_METRICS_ENABLED === 'true') console.info(JSON.stringify({ event: 'database_query', durationMs: event.duration, target: event.target }));
    });
  }
  return client;
}

export const prisma = globalForPrisma.prisma ?? createPrismaClient();

globalForPrisma.prisma = prisma;
registerPoolMetrics(async()=>{
  const metrics = await prisma.$metrics.json();
  const gauges = new Map(metrics.gauges.map(metric=>[metric.key,metric.value]));
  const wait = metrics.histograms.find(metric=>metric.key==='prisma_client_queries_wait_histogram_ms')?.value;
  let cumulative=0; let p95:number|null=wait && wait.count>0?null:0;
  if(wait && wait.count>0) for(const [upper,count] of wait.buckets) {
    cumulative+=count;
    if(cumulative>=Math.ceil(wait.count*.95)){p95=Number.isFinite(upper)?upper:null;break;}
  }
  return {limit:Number(new URL(databaseConnectionUrl(process.env.DATABASE_URL!)).searchParams.get('connection_limit')),
    busy:gauges.get('prisma_pool_connections_busy')??0,idle:gauges.get('prisma_pool_connections_idle')??0,
    open:gauges.get('prisma_pool_connections_open')??0,waiting:gauges.get('prisma_client_queries_wait')??0,waitP95Ms:p95};
});
