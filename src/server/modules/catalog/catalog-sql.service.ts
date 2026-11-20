import {unicodeLiteralPattern} from '@shared/utils/unicode-search';
import { Prisma, type PrismaClient } from '@prisma/client';
import type { NormalizedCatalogQuery } from '@shared/types/catalog-query';
import type { InventoryMode } from '@shared/types/inventory';
import type { ProductKind,ProductSegment,ProductSpecs } from '@shared/types/catalog';

export interface CatalogSqlProduct extends Record<string,unknown> {
  id:string;name:string;description:string|null;image:string|null;category:string|null;price:bigint;stock:number;isActive:boolean;inventoryMode:InventoryMode;
  kind:ProductKind;segment:ProductSegment|null;specs:ProductSpecs|null;createdAt:Date;updatedAt:Date;total:bigint;
  variants:Array<{id:string;price:bigint;stock:number;isActive:boolean;[key:string]:unknown}>;reviewSummary:{count:number;average:number|null};
}
type RawCatalogProduct=Omit<CatalogSqlProduct,'variants'>&{variants:Array<{id:string;price:string;stock:number;isActive:boolean;[key:string]:unknown}>};

const sqlAnd = (conditions: Prisma.Sql[]) => conditions.length ? Prisma.join(conditions,' AND ') : Prisma.sql`TRUE`;
export function catalogSqlWhere(query: NormalizedCatalogQuery,legacyCategory=false) {
  const conditions: Prisma.Sql[] = [Prisma.sql`p."isActive" = TRUE`];
  if (query.category) conditions.push(legacyCategory?Prisma.sql`p.category = ${query.category}`:Prisma.sql`(p.category = ${query.category} OR p."categoryId" = ${query.category}
    OR EXISTS (SELECT 1 FROM "Category" c WHERE c.id = p."categoryId" AND c.slug = ${query.category}))`);
  if (query.brand?.length) conditions.push(Prisma.sql`(p."brandId" IN (${Prisma.join(query.brand)}) OR EXISTS
    (SELECT 1 FROM "Brand" b WHERE b.id = p."brandId" AND b.slug IN (${Prisma.join(query.brand)})))`);
  if (query.segment?.length) conditions.push(Prisma.sql`p.segment::text IN (${Prisma.join(query.segment)})`);
  if (query.search) conditions.push(Prisma.sql`(p.name ~ ${unicodeLiteralPattern(query.search)} OR p.description ~ ${unicodeLiteralPattern(query.search)})`);
  if (query.inStock) conditions.push(Prisma.sql`p.stock > 0`);
  if (query.minPrice !== undefined || query.maxPrice !== undefined) {
    const base: Prisma.Sql[] = []; const variant: Prisma.Sql[] = [];
    if (query.minPrice !== undefined) {base.push(Prisma.sql`p.price >= ${query.minPrice}`);variant.push(Prisma.sql`v.price >= ${query.minPrice}`);}
    if (query.maxPrice !== undefined) {base.push(Prisma.sql`p.price <= ${query.maxPrice}`);variant.push(Prisma.sql`v.price <= ${query.maxPrice}`);}
    conditions.push(Prisma.sql`((p."inventoryMode" = 'BASE' AND ${sqlAnd(base)}) OR
      (p."inventoryMode" = 'VARIANT' AND EXISTS (SELECT 1 FROM "ProductVariant" v WHERE v."productId" = p.id AND v."isActive" = TRUE AND ${sqlAnd(variant)})))`);
  }
  for (const [code,values] of Object.entries(query.specs ?? {})) {
    const choices = values.flatMap(value => [Prisma.sql`p.specs #> ARRAY['attributes',${code},'value'] = ${JSON.stringify(value)}::jsonb`,
      ...(Number.isFinite(Number(value)) ? [Prisma.sql`p.specs #> ARRAY['attributes',${code},'value'] = ${JSON.stringify(Number(value))}::jsonb`] : [])]);
    conditions.push(Prisma.sql`(p.specs #>> ARRAY['attributes',${code},'state'] = 'KNOWN' AND (${Prisma.join(choices,' OR ')}))`);
  }
  return sqlAnd(conditions);
}
export async function queryCatalogSqlPage(db: PrismaClient, query: NormalizedCatalogQuery,options:{legacyCategory?:boolean;extendedVariants?:boolean}={}) {
  const effective = query.sort === 'newest' ? Prisma.sql`0::bigint` : Prisma.sql`CASE WHEN p."inventoryMode" = 'VARIANT'
    THEN COALESCE(v.minimum,p.price) ELSE p.price END`;
  const join = query.sort === 'newest' ? Prisma.empty : Prisma.sql`LEFT JOIN
    (SELECT "productId",MIN(price) AS minimum FROM "ProductVariant" WHERE "isActive" = TRUE GROUP BY "productId") v ON v."productId" = p.id`;
  const order = query.sort === 'price-desc' ? Prisma.sql`"effectivePrice" DESC` : query.sort === 'price-asc' ? Prisma.sql`"effectivePrice" ASC` : Prisma.sql`"createdAt" DESC`;
  const finalOrder = query.sort === 'price-desc' ? Prisma.sql`s."effectivePrice" DESC` : query.sort === 'price-asc' ? Prisma.sql`s."effectivePrice" ASC` : Prisma.sql`s."createdAt" DESC`;
  const where = catalogSqlWhere(query,options.legacyCategory);
  const variantFields=options.extendedVariants?Prisma.sql`jsonb_build_object('id',v.id,'productId',v."productId",'sku',v.sku,'title',v.title,'color',v.color,'size',v.size,'image',v.image,
    'price',v.price::text,'stock',v.stock,'isActive',v."isActive",'createdAtMs',EXTRACT(EPOCH FROM v."createdAt")*1000,'updatedAtMs',EXTRACT(EPOCH FROM v."updatedAt")*1000)`
    :Prisma.sql`jsonb_build_object('id',v.id,'price',v.price::text,'stock',v.stock,'isActive',v."isActive")`;
  const rows = await db.$queryRaw<RawCatalogProduct[]>(Prisma.sql`
    WITH matched AS (
      SELECT p.id,p."createdAt",${effective} AS "effectivePrice" FROM "Product" p ${join} WHERE ${where}
    ), page AS (
      SELECT *,COUNT(*) OVER () AS total FROM matched ORDER BY ${order},id ASC
      LIMIT ${query.limit} OFFSET ${(query.page-1)*query.limit}
    )
    SELECT p.id,p.name,p.description,p.image,p.price,p.category,p."updatedAt",p.stock,p."isActive",p."inventoryMode",p.kind,p.segment,p.specs,p."createdAt",s.total,
      (SELECT jsonb_build_object('id',b.id,'name',b.name,'slug',b.slug) FROM "Brand" b WHERE b.id = p."brandId") AS brand,
      (SELECT jsonb_build_object('id',c.id,'name',c.name,'slug',c.slug,'kind',c.kind) FROM "Category" c WHERE c.id = p."categoryId") AS "categoryRef",
      COALESCE((SELECT jsonb_agg(${variantFields} ORDER BY v."createdAt",v.id)
        FROM "ProductVariant" v WHERE v."productId" = p.id AND v."isActive" = TRUE),'[]'::jsonb) AS variants,
      (SELECT jsonb_build_object('count',COUNT(*),'average',AVG(r.rating)) FROM "Review" r
        WHERE r."productId" = p.id AND r."isApproved" = TRUE) AS "reviewSummary"
    FROM page s JOIN "Product" p ON p.id = s.id ORDER BY ${finalOrder},p.id ASC`);
  const total = rows.length ? Number(rows[0].total) : Number((await db.$queryRaw<Array<{total:bigint}>>(Prisma.sql`
    SELECT COUNT(*) AS total FROM "Product" p WHERE ${where}`))[0].total);
  const products=rows.map(row=>({...row,variants:row.variants.map(variant=>({...variant,price:BigInt(variant.price)}))})) as CatalogSqlProduct[];
  return {products,total};
}
