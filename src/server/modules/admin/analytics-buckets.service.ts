import { Prisma, type PrismaClient } from '@prisma/client';

export async function getRevenueBuckets(db: PrismaClient, start: Date, end: Date, hourly: boolean) {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const unit = hourly ? 'hour' : 'day';
  return db.$queryRaw<Array<{createdAt:Date;totalAmount:bigint;orders:number}>>(Prisma.sql`
    SELECT (date_trunc(${unit}, "createdAt" AT TIME ZONE 'UTC' AT TIME ZONE ${timezone}) AT TIME ZONE ${timezone}) AS "createdAt",
      SUM("totalAmount")::bigint AS "totalAmount", COUNT(*)::int AS orders
    FROM "Order" WHERE "paymentStatus" = 'PAID' AND "createdAt" >= (${start}::timestamptz AT TIME ZONE 'UTC') AND "createdAt" < (${end}::timestamptz AT TIME ZONE 'UTC')
    GROUP BY 1 ORDER BY 1`);
}
export async function getCustomerBuckets(db: PrismaClient, start: Date, end: Date) {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return db.$queryRaw<Array<{createdAt:Date;count:number}>>(Prisma.sql`
    SELECT (date_trunc('month', "createdAt" AT TIME ZONE 'UTC' AT TIME ZONE ${timezone}) AT TIME ZONE ${timezone}) AS "createdAt", COUNT(*)::int AS count
    FROM "User" WHERE role = 'CUSTOMER' AND "createdAt" >= (${start}::timestamptz AT TIME ZONE 'UTC') AND "createdAt" < (${end}::timestamptz AT TIME ZONE 'UTC')
    GROUP BY 1 ORDER BY 1`);
}
