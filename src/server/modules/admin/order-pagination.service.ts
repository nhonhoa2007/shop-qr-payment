import {unicodeLiteralPattern} from '@shared/utils/unicode-search';
import { Prisma, type OrderStatus, type PaymentStatus, type PrismaClient } from '@prisma/client';
import { prisma } from '@server/database/prisma';
import { toAdminOrderListItem } from './admin-order-list';

export interface AdminOrderPageInput { cursor?: string; limit?: number; query?: string; status?: string; payment?: string }
export function adminOrderPageQuery(input: AdminOrderPageInput) {
  const limit = input.limit ?? 50;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new RangeError('Invalid page limit');
  const where: Prisma.OrderWhereInput = {};
  let anchor:{id:string;createdAt:Date}|null=null;
  if (input.status && input.status !== 'ALL') {
    if (!['PENDING','CONFIRMED','PROCESSING','SHIPPING','COMPLETED','CANCELLED'].includes(input.status)) throw new RangeError('Invalid order status');
    where.status = input.status as OrderStatus;
  }
  if (input.payment && input.payment !== 'ALL') {
    if (!['UNPAID','PAID','EXPIRED','REFUNDED'].includes(input.payment)) throw new RangeError('Invalid payment status');
    where.paymentStatus = input.payment as PaymentStatus;
  }
  const query = input.query?.trim();
  if (query && query.length > 120) throw new RangeError('Search query is too long');
  if (query) where.OR = ['orderCode','customerName','customerPhone'].map(field => ({ [field]: { contains: query, mode: 'insensitive' } }));
  if (input.cursor) {
    if (input.cursor.length > 600) throw new RangeError('Invalid order cursor');
    try {
      const cursor = JSON.parse(Buffer.from(input.cursor,'base64url').toString()) as { id?: unknown; createdAt?: unknown };
      if (typeof cursor.id !== 'string' || cursor.id.length > 200 || typeof cursor.createdAt !== 'string' || !Number.isFinite(Date.parse(cursor.createdAt))) throw new Error();
      const createdAt = new Date(cursor.createdAt);
      anchor={id:cursor.id,createdAt};
      where.createdAt = {lte:createdAt};
      where.AND = [{ OR: [{ createdAt: { lt: createdAt } },{ createdAt, id: { lt: cursor.id } }] }];
    } catch { throw new RangeError('Invalid order cursor'); }
  }
  return { where,limit,anchor };
}
export async function getAdminOrderPage(input: AdminOrderPageInput = {}, db: PrismaClient = prisma) {
  const { where,limit,anchor } = adminOrderPageQuery(input);
  let selected:Prisma.OrderWhereInput=where;
  if(input.query?.trim()) {
    const pattern=unicodeLiteralPattern(input.query.trim());
    const conditions:Prisma.Sql[]=[Prisma.sql`(o."orderCode" ~ ${pattern} OR o."customerName" ~ ${pattern} OR o."customerPhone" ~ ${pattern})`];
    if(where.status)conditions.push(Prisma.sql`o.status = ${String(where.status)}::"OrderStatus"`);
    if(where.paymentStatus)conditions.push(Prisma.sql`o."paymentStatus" = ${String(where.paymentStatus)}::"PaymentStatus"`);
    if(anchor)conditions.push(Prisma.sql`(o."createdAt",o.id) < ((${anchor.createdAt}::timestamptz AT TIME ZONE 'UTC'),${anchor.id})`);
    const ids=await db.$queryRaw<Array<{id:string}>>(Prisma.sql`SELECT o.id FROM "Order" o WHERE ${Prisma.join(conditions,' AND ')}
      ORDER BY o."createdAt" DESC,o.id DESC LIMIT ${limit+1}`);
    selected={id:{in:ids.map(row=>row.id)}};
  }
  const rows = await db.order.findMany({ where:selected, orderBy: [{ createdAt: 'desc' },{ id: 'desc' }], take: limit + 1,
    select: { id:true,orderCode:true,customerName:true,customerPhone:true,customerEmail:true,customerAddress:true,
      totalAmount:true,status:true,paymentStatus:true,note:true,createdAt:true,
      items: { select: { id:true,quantity:true,price:true,product:{select:{name:true,image:true}} } } },
  });
  const page = rows.slice(0,limit); const last = page.at(-1);
  return { orders: page.map(toAdminOrderListItem), nextCursor: rows.length > limit && last
    ? Buffer.from(JSON.stringify({ id:last.id,createdAt:last.createdAt.toISOString() })).toString('base64url') : null };
}
