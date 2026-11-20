import { NextResponse } from 'next/server';
import { prisma } from '@server/database/prisma';
import type { StaffPermission } from '@shared/constants/permissions';
import { requireAdmin,requireOperatorPermission,resolveOperatorAccess,type GuardResult } from './guards';

async function revalidate(guard: GuardResult, permission?: StaffPermission):Promise<GuardResult> {
  if(!guard.authorized)return guard;
  const current=await prisma.user.findUnique({where:{id:guard.user.id},select:{role:true,isBlocked:true,staffPermissions:{select:{permission:true}}}});
  const permissions=current?.staffPermissions.map(row=>row.permission)??[];
  if(!current||current.isBlocked||(!permission?current.role!=='ADMIN':!resolveOperatorAccess({role:current.role,permissions},permission))) {
    return {authorized:false,response:NextResponse.json({error:'Forbidden'},{status:403,headers:{'cache-control':'no-store'}})};
  }
  return {authorized:true,user:{...guard.user,role:current.role,isBlocked:false,permissions:permissions as StaffPermission[]}};
}
export async function requireActiveAdmin(){return revalidate(await requireAdmin());}
export async function requireActiveOperatorPermission(permission:StaffPermission){return revalidate(await requireOperatorPermission(permission),permission);}
