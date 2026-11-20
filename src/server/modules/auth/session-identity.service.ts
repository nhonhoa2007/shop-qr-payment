import type { JWT } from 'next-auth/jwt';
import { isStaffPermission } from '@shared/constants/permissions';
export interface CurrentSessionIdentity {role:string;isBlocked:boolean;staffPermissions:Array<{permission:string}>}
export async function refreshSessionIdentity(token:JWT, load:(id:string)=>Promise<CurrentSessionIdentity|null>):Promise<JWT> {
  if(typeof token.id!=='string'||!token.id||token.id.length>200)throw new Error('Session no longer available');
  const current=await load(token.id);
  if(!current||current.isBlocked||!['ADMIN','STAFF','CUSTOMER'].includes(current.role))throw new Error('Session no longer available');
  return {...token,role:current.role,isBlocked:false,permissions:current.role==='STAFF'
    ?current.staffPermissions.map(row=>row.permission).filter(isStaffPermission):[]};
}
