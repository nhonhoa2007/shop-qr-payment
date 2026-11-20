import { prisma } from '@server/database/prisma';
import type { EvidenceRef } from '@shared/types/product-detail';
export async function evidenceSnapshotCurrent(sources:EvidenceRef[]) {
  if(!sources.length)return true;
  const current=await prisma.dataSource.findMany({where:{id:{in:sources.map(source=>source.id)},status:'ACTIVE'},
    select:{id:true,version:true,checksum:true,license:true}});
  return current.length===sources.length&&sources.every(source=>{
    const row=current.find(row=>row.id===source.id);
    return row&&(row.version??undefined)===source.version&&(row.checksum??undefined)===source.checksum&&(row.license??undefined)===source.licenseDecision;
  });
}
