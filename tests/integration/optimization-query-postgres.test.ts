import { after,it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { queryCatalogSqlPage } from '@server/modules/catalog/catalog-sql.service';
import { normalizeCatalogQuery,mapToCatalogItemDto } from '@server/modules/catalog/catalog-query.service';
import { getRevenueBuckets,getCustomerBuckets } from '@server/modules/admin/analytics-buckets.service';
import { buildRevenueTrend,buildNewCustomersTrend } from '@server/modules/admin/admin-analytics.service';
import { CatalogService } from '@server/modules/catalog/catalog.service';
import { getAdminOrderPage } from '@server/modules/admin/order-pagination.service';
const db=new PrismaClient();after(async()=>{await db.$disconnect();});

it('PostgreSQL: catalog filters and effective-price sorting apply globally before pagination and aggregate reviews',async()=>{
  const prefix=`catalog-query-${randomUUID()}`;const userId=`${prefix}-user`;const orderId=`${prefix}-order`;
  const ids=['a','b','c','d'].map(id=>`${prefix}-${id}`);
  try {
    await db.user.create({data:{id:userId,email:`${prefix}@fixture.invalid`,passwordHash:'fixture'}});
    await db.product.createMany({data:[
      {id:ids[0],name:prefix,price:1n,inventoryMode:'VARIANT',stock:4},
      {id:ids[1],name:prefix,price:50n,inventoryMode:'BASE',stock:4},
      {id:ids[2],name:prefix,price:5n,inventoryMode:'BASE',stock:4},
      {id:ids[3],name:prefix,price:70n,inventoryMode:'VARIANT',stock:4},
    ]});
    await db.product.updateMany({where:{id:{in:ids}},data:{category:prefix}});
    await db.productVariant.createMany({data:[
      {productId:ids[0],sku:`${prefix}-a`,title:'Variant',price:100n,stock:4},
      {productId:ids[3],sku:`${prefix}-d`,title:'Variant',price:10n,stock:4},
      {productId:ids[3],sku:`${prefix}-inactive`,title:'Inactive',price:1n,stock:4,isActive:false},
    ]});
    await db.order.create({data:{id:orderId,orderCode:prefix,userId,customerName:'Fixture',customerPhone:'0900000000',customerAddress:'Fixture',totalAmount:5n,expiresAt:new Date()}});
    await db.review.create({data:{productId:ids[2],orderId,userId,rating:4,isApproved:true}});
    const first=await queryCatalogSqlPage(db,normalizeCatalogQuery({search:prefix,sort:'price-asc',limit:2}));
    const second=await queryCatalogSqlPage(db,normalizeCatalogQuery({search:prefix,sort:'price-asc',limit:2,page:2}));
    assert.deepEqual(first.products.map(p=>p.id),[ids[2],ids[3]]);assert.deepEqual(second.products.map(p=>p.id),[ids[1],ids[0]]);assert.equal(first.total,4);
    const dto=mapToCatalogItemDto(first.products[0]);assert.equal(dto.avgRating,4);assert.equal(dto.reviewCount,1);
    const home=await CatalogService.getHomeCatalog({category:prefix,sort:'price-asc',limit:2},db);
    assert.deepEqual(home.products.map(product=>product.id),[ids[2],ids[3]]);assert.equal(home.products[0].avgRating,4);
    assert.equal(home.products[1].variants?.length,1);assert.equal(home.products[1].variants?.[0].price,'10');
    assert.ok(home.products[1].variants?.[0].createdAt);
    const range=await queryCatalogSqlPage(db,normalizeCatalogQuery({search:prefix,minPrice:'8',maxPrice:'60',sort:'price-asc'}));
    assert.deepEqual(range.products.map(p=>p.id),[ids[3],ids[1]]);
    const empty=await queryCatalogSqlPage(db,normalizeCatalogQuery({search:prefix,sort:'price-desc',page:100}));assert.deepEqual(empty.products,[]);assert.equal(empty.total,4);
    await db.product.update({where:{id:ids[2]},data:{name:`${prefix} ĐIỆN ThOẠI`}});
    const vietnamese=await queryCatalogSqlPage(db,normalizeCatalogQuery({search:`${prefix} điện thoại`}));assert.equal(vietnamese.total,1);
    const literal=await queryCatalogSqlPage(db,normalizeCatalogQuery({search:`${prefix}%' OR TRUE --`,sort:'price-asc'}));assert.equal(literal.total,0);
    const newest=await queryCatalogSqlPage(db,normalizeCatalogQuery({search:prefix}));assert.equal(newest.total,4);
  }finally {
    await db.review.deleteMany({where:{productId:{in:ids}}});await db.order.deleteMany({where:{id:orderId}});
    await db.productVariant.deleteMany({where:{productId:{in:ids}}});await db.product.deleteMany({where:{id:{in:ids}}});await db.user.deleteMany({where:{id:userId}});
  }
});
it('PostgreSQL: server-side analytics buckets preserve amounts, order counts and local day/month boundaries',async()=>{
  const prefix=`bucket-${randomUUID()}`;const day=new Date(2090,0,1);const end=new Date(2090,0,3);
  const dates=[new Date(2090,0,1,1,30),new Date(2090,0,1,23,50),new Date(2090,0,2,2)];
  try {
    await db.order.createMany({data:dates.map((createdAt,i)=>({id:`${prefix}-${i}`,orderCode:`${prefix}-${i}`,customerName:'Fixture',customerPhone:'0900000000',customerAddress:'Fixture',
      totalAmount:BigInt((i+1)*100),paymentStatus:'PAID' as const,status:'COMPLETED' as const,expiresAt:createdAt,createdAt}))});
    await db.user.createMany({data:dates.map((createdAt,i)=>({id:`${prefix}-u-${i}`,email:`${prefix}-${i}@fixture.invalid`,passwordHash:'fixture',createdAt}))});
    const daily=await getRevenueBuckets(db,day,end,false);assert.equal(daily.length,2);
    const trend=buildRevenueTrend(day,daily.map(row=>({...row,totalAmount:Number(row.totalAmount)})));
    assert.equal(trend[0].orders,2);assert.equal(trend[0].revenue,300);assert.equal(trend[1].orders,1);assert.equal(trend[1].revenue,300);
    const hourly=await getRevenueBuckets(db,day,new Date(2090,0,2),true);assert.deepEqual(hourly.map(row=>row.createdAt.getHours()),[1,23]);
    const customers=await getCustomerBuckets(db,day,end);assert.equal(customers[0].count,3);
    const customerTrend=buildNewCustomersTrend(day,customers);assert.equal(customerTrend.at(-1)?.count,3);
  }finally {
    await db.order.deleteMany({where:{id:{startsWith:prefix}}});await db.user.deleteMany({where:{id:{startsWith:prefix}}});
  }
});
it('PostgreSQL: order cursors survive ties and newly inserted rows without duplicates; filters remain global',async()=>{
  const prefix=`order-page-${randomUUID()}`;const createdAt=new Date();
  try {
    await db.order.createMany({data:Array.from({length:7},(_,i)=>({id:`${prefix}-${i}`,orderCode:`${prefix}-${i}`,customerName:prefix,customerPhone:'0900000000',customerAddress:'Fixture',
      totalAmount:100n,expiresAt:createdAt,createdAt,status:i%2?'CONFIRMED' as const:'PENDING' as const}))});
    const first=await getAdminOrderPage({query:prefix,limit:3},db);assert.equal(first.orders.length,3);assert.ok(first.nextCursor);
    await db.order.create({data:{id:`${prefix}-new`,orderCode:`${prefix}-new`,customerName:prefix,customerPhone:'0900000000',customerAddress:'Fixture',totalAmount:100n,expiresAt:createdAt,createdAt:new Date(+createdAt+1000)}});
    const second=await getAdminOrderPage({query:prefix,limit:3,cursor:first.nextCursor!},db);
    const third=await getAdminOrderPage({query:prefix,limit:3,cursor:second.nextCursor!},db);
    const all=[...first.orders,...second.orders,...third.orders];assert.equal(all.length,7);assert.equal(new Set(all.map(o=>o.id)).size,7);
    const filtered=await getAdminOrderPage({query:prefix,status:'CONFIRMED',limit:100},db);assert.equal(filtered.orders.length,3);
    await db.order.update({where:{id:`${prefix}-0`},data:{customerName:`${prefix} KhÁch HànG`}});
    assert.equal((await getAdminOrderPage({query:`${prefix} khách hàng`},db)).orders.length,1);
    assert.equal(filtered.orders.some(order=>'bankTransfers' in order),false);
  }finally{await db.order.deleteMany({where:{id:{startsWith:prefix}}});}
});
it('PostgreSQL: product projection and detail DTO use distinct cache shapes, invalidate prices and exclude revoked evidence',async()=>{
  const prefix=`catalog-cache-${randomUUID()}`;const productId=`${prefix}-product`;const sourceId=`${prefix}-source`;
  const {getProductDetailDto}=await import('@server/modules/catalog/product-detail-dto.service');
  const {invalidateProductCache}=await import('@server/infrastructure/redis');
  const {transitionDataSource}=await import('@server/modules/catalog/data-source.service');
  const {listActiveEvidence}=await import('@server/modules/intelligence/sources.service');
  try {
    await db.product.create({data:{id:productId,name:prefix,price:1000n,stock:5,onHandStock:5,inventoryMode:'BASE'}});
    await db.dataSource.create({data:{id:sourceId,name:prefix,sourceType:'MANUFACTURER',status:'ACTIVE',publisher:'Synthetic publisher',license:'CC0-1.0',market:'VN',payload:{mapping:{productId}}}});
    const detail=await getProductDetailDto(productId);assert.equal(detail?.price.amount,'1000');assert.ok(detail?.sources.some(source=>source.id===sourceId));
    const projection=await CatalogService.getProductDetail(productId);assert.equal(projection?.price,'1000');
    assert.equal((await getProductDetailDto(productId))?.price.amount,'1000');
    assert.ok((await listActiveEvidence({productId,market:'VN'})).some(source=>source.id===sourceId));
    await db.product.update({where:{id:productId},data:{price:2000n,catalogVersion:{increment:1}}});await invalidateProductCache(productId);
    assert.equal((await getProductDetailDto(productId))?.price.amount,'2000');assert.equal((await CatalogService.getProductDetail(productId))?.price,'2000');
    const {redis}=await import('@server/infrastructure/redis');const increment=redis.incr;
    redis.incr=async()=>{throw new Error('Simulated cache invalidation outage after DB commit');};
    try{await transitionDataSource({id:sourceId,targetStatus:'REVOKED',rejectionReason:'Synthetic revocation regression'},db as unknown as Parameters<typeof transitionDataSource>[1]);}
    finally{redis.incr=increment;}
    assert.equal((await listActiveEvidence({productId,market:'VN'})).some(source=>source.id===sourceId),false);
    assert.equal((await getProductDetailDto(productId))?.sources.some(source=>source.id===sourceId),false);
    assert.equal((await CatalogService.getProductDetail(productId))?.sources?.some(source=>source.id===sourceId),false);
  }finally{await db.dataSource.deleteMany({where:{id:sourceId}});await db.product.deleteMany({where:{id:productId}});}
});
