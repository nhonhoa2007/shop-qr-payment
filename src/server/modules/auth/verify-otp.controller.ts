import { NextResponse } from 'next/server';
import { prisma } from '@server/database/prisma';
import { verifyOtp } from './otp.service.ts';
import { createNotification } from '@server/modules/notifications/notifications.service';
import { checkDistributedRateLimit, getClientIp } from '@server/infrastructure/rate-limit';
import { quotaUnavailableResponse } from '@server/infrastructure/rate-limit-response';

interface VerifyOtpBody {
  email?: unknown;
  otp?: unknown;
}

function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export async function POST(req: Request) {
  try {
    const clientIp = getClientIp(req);
    const ipLimit = await checkDistributedRateLimit(`verify-otp:ip:${clientIp}`, 10, 60_000);
    if (!ipLimit.allowed) {
      const unavailable = quotaUnavailableResponse(ipLimit);
      if (unavailable) return unavailable;
      return NextResponse.json(
        { error: 'Bạn đang thao tác quá nhanh. Vui lòng thử lại sau 1 phút.' },
        { status: 429 }
      );
    }

    const body = (await req.json()) as VerifyOtpBody;
    const email = normalizeText(body.email).toLowerCase();
    const otp = normalizeText(body.otp);

    if (!email || !otp) {
      return NextResponse.json({ error: 'Thiếu thông tin' }, { status: 400 });
    }

    const emailLimit = await checkDistributedRateLimit(`verify-otp:email:${email}`, 5, 60_000);
    if (!emailLimit.allowed) {
      const unavailable = quotaUnavailableResponse(emailLimit);
      if (unavailable) return unavailable;
      return NextResponse.json(
        { error: 'Bạn đang thao tác quá nhanh. Vui lòng thử lại sau 1 phút.' },
        { status: 429 }
      );
    }

    const isValid = await verifyOtp(email, otp);
    if (!isValid) {
      return NextResponse.json({ error: 'Mã OTP không hợp lệ hoặc đã hết hạn' }, { status: 400 });
    }

    const user = await prisma.user.update({
      where: { email },
      data: { isVerified: true },
    });

    await createNotification({
      userId: user.id,
      type: 'ORDER_CONFIRMED',
      title: 'Chào mừng bạn!',
      message: 'Tài khoản đã được xác thực thành công. Chúc bạn mua sắm vui vẻ!',
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Verify OTP error:', error);
    return NextResponse.json({ error: 'Lỗi hệ thống' }, { status: 500 });
  }
}
