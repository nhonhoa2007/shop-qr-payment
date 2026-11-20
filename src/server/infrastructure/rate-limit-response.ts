import { NextResponse } from 'next/server';
export function quotaUnavailableResponse(result: {source?: string}) {
  return result.source === 'UNAVAILABLE' ? NextResponse.json({error:'Dịch vụ tạm thời chưa sẵn sàng. Vui lòng thử lại sau.'},
    {status:503,headers:{'Retry-After':'5','Cache-Control':'no-store'}}) : null;
}
