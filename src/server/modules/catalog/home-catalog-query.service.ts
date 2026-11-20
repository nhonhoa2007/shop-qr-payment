import type { PrismaClient } from '@prisma/client';
import type { Product } from '@shared/types';
import { readVersionedCache,writeVersionedCache } from '@server/infrastructure/versioned-cache';
import { normalizeCatalogQuery,resolveProductPricing } from './catalog-query.service';
import { queryCatalogSqlPage } from './catalog-sql.service';

export async function queryHomeCatalog(db:PrismaClient,input:{category?:string|null;search?:string|null;page?:number;limit?:number;sort?:'newest'|'price-asc'|'price-desc'}={}) {
  const query=normalizeCatalogQuery({category:input.category??undefined,search:input.search??undefined,page:input.page,limit:input.limit,sort:input.sort});
  const categoryCache=await readVersionedCache<string[]>('catalog','home:categories');
  let allCategories=categoryCache.value;
  if(!allCategories) {
    allCategories=(await db.product.findMany({where:{isActive:true,category:{not:null}},distinct:['category'],select:{category:true},orderBy:{category:'asc'}})).map(row=>row.category!);
    await writeVersionedCache(categoryCache,allCategories,600);
  }
  // Keep stock reads fresh on the actual storefront; only categories are cached.
  const {products:rows,total}=await queryCatalogSqlPage(db,query,{legacyCategory:true,extendedVariants:true});
  const products:Product[]=rows.map(raw=>{
    const pricing=resolveProductPricing({price:raw.price as bigint,stock:raw.stock as number,inventoryMode:raw.inventoryMode as string,variants:raw.variants});
    const summary=raw.reviewSummary as {count:number;average:number|null};
    return {id:raw.id,name:raw.name as string,description:raw.description as string|null,price:pricing.price,effectivePrice:pricing.effectivePrice,
      priceRange:pricing.priceRange,image:raw.image as string|null,category:raw.category as string|null,stock:pricing.totalStock,isActive:Boolean(raw.isActive),
      createdAt:(raw.createdAt as Date).toISOString(),updatedAt:(raw.updatedAt as Date).toISOString(),
      avgRating:summary.average===null?undefined:Number(summary.average.toFixed(1)),reviewCount:summary.count,
      variants:raw.variants.map(variant=>{
        const row=variant as unknown as Record<string,unknown>;
        return {id:row.id as string,productId:row.productId as string,sku:row.sku as string,title:row.title as string,
          color:row.color as string|null,size:row.size as string|null,price:String(variant.price),stock:row.stock as number,
          image:row.image as string|null,isActive:Boolean(row.isActive),createdAt:new Date(Number(row.createdAtMs)).toISOString(),updatedAt:new Date(Number(row.updatedAtMs)).toISOString()};
      }),
    };
  });
  return {products,allCategories,total,page:query.page,limit:query.limit};
}
