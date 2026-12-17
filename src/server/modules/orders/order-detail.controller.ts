import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import type { OrderStatus, PaymentStatus } from '@/types';
import { prisma } from '@server/database/prisma';
import { authOptions } from '@server/modules/auth/auth-options';
import { createNotification } from '@server/modules/notifications/notifications.service';
import { pusherServer } from '@server/infrastructure/pusher';
import { formatVND } from '@shared/utils';
import { releaseOrderStock, consumeShippedStock } from '@server/modules/inventory/inventory.service';
import { markOrderUnitsSold } from '@server/modules/inventory/serialized-unit.service';
import { approveAndFulfillOrder } from '@server/modules/orders/order-fulfillment.service';
import { refundOrderToWallet } from '@server/modules/wallet/wallet.service';
import {
  STATUS_NOTIFICATION_MAP,
  canCustomerCancelOrder,
  isOrderStatus,
  isPaymentStatus,
  validateOrderTransition,
} from '@server/modules/orders/orders.fsm';
import { resolveOperatorAccess } from '@server/modules/admin/guards';
import { serializeMoneyVnd, serializeOrderDto } from '@server/modules/money/money-serialization';

interface UpdateOrderBody {
  status?: unknown;
  paymentStatus?: unknown;
}

/**
 * Controller lấy chi tiết một đơn hàng theo ID kèm sản phẩm, giao dịch ngân hàng và vận đơn.
 *
 * @endpoint GET /api/orders/[id]
 * @security
 * - Bắt buộc đăng nhập; chỉ chủ đơn hàng hoặc Operator có quyền `orders` mới được truy cập
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const session = await getServerSession(authOptions);

    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const order = await prisma.order.findUnique({
      where: { id },
      include: {
        items: { include: { product: true, variant: true } },
        bankTransfers: true,
        shipment: true,
        user: { select: { id: true, name: true, email: true, phone: true } },
      },
    });

    if (!order) {
      return NextResponse.json({ error: 'Không tìm thấy đơn hàng' }, { status: 404 });
    }

    const isOperator = resolveOperatorAccess(session.user, 'orders');
    if (!isOperator && order.userId !== session.user.id) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    return NextResponse.json({ order: serializeOrderDto(order) });
  } catch (error) {
    console.error('Get order error:', error);
    return NextResponse.json({ error: 'Lỗi hệ thống' }, { status: 500 });
  }
}

/**
 * Controller cập nhật trạng thái đơn hàng, duyệt vận đơn GHN hoặc hủy/hoàn tiền đơn.
 *
 * @endpoint PATCH /api/orders/[id]
 * @security
 * - Không cho phép cập nhật trực tiếp `paymentStatus` qua API này (chỉ đổi qua ngân hàng, ví hoặc hoàn tiền)
 * - Khách hàng chỉ được phép tự hủy đơn của mình khi còn ở trạng thái `PENDING`
 * - Kiểm tra hợp lệ chuyển trạng thái qua FSM (`validateOrderTransition`) và CAS theo `status`/`paymentStatus`
 * - Tự động trừ kho/ghi nhận Serial khi chuyển `SHIPPING`, hoàn tiền về ví khi hủy đơn đã trả, hoặc nhả kho/mã giảm giá khi hủy đơn chưa trả
 */
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const session = await getServerSession(authOptions);

    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = (await req.json()) as UpdateOrderBody;
    const status = body.status === undefined ? undefined : body.status;
    const paymentStatus = body.paymentStatus === undefined ? undefined : body.paymentStatus;

    if (status !== undefined && !isOrderStatus(status)) {
      return NextResponse.json({ error: 'Trạng thái đơn hàng không hợp lệ' }, { status: 400 });
    }
    if (paymentStatus !== undefined && !isPaymentStatus(paymentStatus)) {
      return NextResponse.json({ error: 'Trạng thái thanh toán không hợp lệ' }, { status: 400 });
    }

    const currentOrder = await prisma.order.findUnique({
      where: { id },
      include: { chatRoom: true, items: { include: { product: true } }, shipment: true },
    });

    if (!currentOrder) {
      return NextResponse.json({ error: 'Không tìm thấy đơn hàng' }, { status: 404 });
    }

    const isAdmin = session.user.role === 'ADMIN';
    const isOperator = resolveOperatorAccess(session.user, 'orders');

    if (paymentStatus !== undefined) {
      return NextResponse.json({ error: 'Trạng thái thanh toán chỉ được đổi qua giao dịch ngân hàng, ví hoặc quy trình hoàn tiền' }, { status: 400 });
    }

    if (!isOperator) {
      // 1. Phải là chủ nhân đơn hàng
      if (currentOrder.userId !== session.user.id) {
        return NextResponse.json({ error: 'Không có quyền truy cập' }, { status: 403 });
      }

      // 2. Khách hàng không được can thiệp trạng thái thanh toán
      if (paymentStatus !== undefined) {
        return NextResponse.json(
          { error: 'Khách hàng không được phép cập nhật trạng thái thanh toán' },
          { status: 403 }
        );
      }

      // 3. Khách hàng chỉ được phép yêu cầu hủy đơn hàng
      if (status !== 'CANCELLED') {
        return NextResponse.json(
          { error: 'Khách hàng chỉ có quyền yêu cầu hủy đơn hàng' },
          { status: 403 }
        );
      }

      // 4. Kiểm tra điều kiện hủy (chỉ khi đơn ở trạng thái PENDING)
      const cancelCheck = canCustomerCancelOrder(currentOrder, session.user.id);
      if (!cancelCheck.allowed) {
        return NextResponse.json({ error: cancelCheck.reason }, { status: 400 });
      }
    }

    const nextStatus = status as OrderStatus | undefined;
    const nextPaymentStatus = paymentStatus as PaymentStatus | undefined;
    if (nextStatus === 'CONFIRMED' && currentOrder.paymentStatus !== 'PAID') {
      return NextResponse.json({ error: 'Chỉ xác nhận đơn sau khi thanh toán được ghi nhận qua ngân hàng hoặc ví' }, { status: 409 });
    }
    if ((nextStatus === 'SHIPPING' || nextStatus === 'COMPLETED') && !currentOrder.shipment) {
      return NextResponse.json({ error: 'Đơn chưa có vận đơn GHN' }, { status: 409 });
    }
    if (nextStatus && ['PROCESSING', 'SHIPPING', 'COMPLETED'].includes(nextStatus) && (currentOrder.fulfillmentState === 'REVIEW' || currentOrder.fulfillmentState === 'REQUESTING')) {
      return NextResponse.json({ error: 'Cần kiểm tra trạng thái tạo vận đơn trên GHN trước khi tiếp tục' }, { status: 409 });
    }
    if (nextStatus === 'CANCELLED' && (currentOrder.shipment || currentOrder.fulfillmentState !== 'NONE')) {
      return NextResponse.json({ error: 'Đơn đã gửi yêu cầu vận đơn GHN; kiểm tra hoặc hủy vận đơn trên GHN trước khi hoàn hàng' }, { status: 409 });
    }
    const transitionError = validateOrderTransition({
      currentStatus: currentOrder.status,
      currentPaymentStatus: currentOrder.paymentStatus,
      nextStatus,
      nextPaymentStatus,
    });
    if (transitionError) {
      return NextResponse.json({ error: transitionError }, { status: 400 });
    }

    if (nextStatus === 'PROCESSING' && !currentOrder.shipment) {
      const fulfillment = await approveAndFulfillOrder(currentOrder.id);
      if (!fulfillment.success) return NextResponse.json({ error: fulfillment.error }, { status: 502 });
      const order = await prisma.order.findUnique({ where: { id }, include: { items: { include: { product: true, variant: true } } } });
      return NextResponse.json({ order: order ? serializeOrderDto(order) : null });
    }

    const shouldRefundPaidOrder =
      nextStatus === 'CANCELLED' &&
      currentOrder.status !== 'CANCELLED' &&
      currentOrder.paymentStatus === 'PAID';

    const shouldReleaseStock =
      nextStatus === 'CANCELLED' &&
      currentOrder.status !== 'CANCELLED' &&
      currentOrder.paymentStatus !== 'PAID';

    const updatedOrder = await prisma.$transaction(async (tx) => {
      if (!shouldRefundPaidOrder && nextStatus) {
        const updateData: { status: OrderStatus; completedAt?: Date } = { status: nextStatus };
        if (nextStatus === 'COMPLETED') {
          updateData.completedAt = new Date();
        }
        const claimed = await tx.order.updateMany({
          where: { id, status: currentOrder.status, paymentStatus: currentOrder.paymentStatus },
          data: updateData,
        });
        if (claimed.count !== 1) throw new Error('Trạng thái đơn đã thay đổi; vui lòng tải lại');

        if (nextStatus === 'SHIPPING' && currentOrder.status !== 'SHIPPING') {
          await consumeShippedStock(tx, currentOrder.items, `order:${currentOrder.id}:ship`);
          if ('serializedUnit' in tx && typeof (tx as any).serializedUnit?.updateMany === 'function') {
            await markOrderUnitsSold(tx, currentOrder.id);
          }
        }
      }

      if (shouldRefundPaidOrder) {
        const refund = await refundOrderToWallet(
          tx,
          currentOrder.id,
          isAdmin
            ? 'Hủy đơn hàng bởi Quản trị viên'
            : isOperator
            ? 'Hủy đơn hàng bởi Nhân viên vận hành'
            : 'Hủy đơn hàng bởi khách hàng'
        );
        if (!refund.success) throw new Error(refund.error || 'Không thể xử lý hoàn tiền');
      } else if (shouldReleaseStock) {
        await releaseOrderStock(tx, currentOrder.items, `order:${currentOrder.id}:release`);

        if ('paymentRequest' in tx && typeof (tx as any).paymentRequest?.updateMany === 'function') {
          await (tx as any).paymentRequest.updateMany({
            where: { orderId: currentOrder.id, status: 'PENDING' },
            data: { status: 'EXPIRED' },
          });
        }

        // Revert coupon usage if cancelled unpaid
        if (currentOrder.couponId) {
          await tx.coupon.update({
            where: { id: currentOrder.couponId },
            data: { usedCount: { decrement: 1 } },
          });

          await tx.order.update({
            where: { id: currentOrder.id },
            data: { couponUsageClaimedAt: null },
          });

          if (currentOrder.userId && 'couponUsage' in tx && typeof (tx as any).couponUsage?.deleteMany === 'function') {
            await (tx as any).couponUsage.deleteMany({
              where: {
                couponId: currentOrder.couponId,
                userId: currentOrder.userId,
                orderId: currentOrder.id,
              },
            });
          }
        }
      }

      return tx.order.findUniqueOrThrow({ where: { id }, include: { items: { include: { product: true, variant: true } } } });
    });

    if (currentOrder.userId) {
      try {
        if (nextPaymentStatus === 'PAID' && currentOrder.paymentStatus !== 'PAID') {
          await createNotification({
            userId: currentOrder.userId,
            type: 'PAYMENT_RECEIVED',
            title: 'Thanh toán đã được xác nhận',
            message: `Đơn hàng ${currentOrder.orderCode} (${formatVND(currentOrder.totalAmount)}) đã được xác nhận thanh toán.`,
            data: { orderId: currentOrder.id, orderCode: currentOrder.orderCode },
          });

          await pusherServer.trigger(
            `private-user-${currentOrder.userId}`,
            'payment-success',
            { orderId: currentOrder.orderCode, amount: serializeMoneyVnd(currentOrder.totalAmount) }
          );
        }

        if (nextStatus && nextStatus !== currentOrder.status) {
          if (shouldRefundPaidOrder) {
            await pusherServer.trigger(`private-user-${currentOrder.userId}`, 'wallet-updated', {});
            await createNotification({
              userId: currentOrder.userId,
              type: 'PAYMENT_RECEIVED',
              title: 'Đơn hàng đã hủy & hoàn tiền',
              message: `Đơn hàng ${currentOrder.orderCode} đã bị hủy và được hoàn ${formatVND(currentOrder.totalAmount)} vào Ví Shop.`,
              data: {
                orderId: currentOrder.id,
                refundedAmount: serializeMoneyVnd(currentOrder.totalAmount),
              },
            });
          } else {
            const notif = STATUS_NOTIFICATION_MAP[nextStatus];
            if (notif) {
              await createNotification({
                userId: currentOrder.userId,
                type: notif.type,
                title: notif.title,
                message: notif.message(currentOrder.orderCode),
                data: { orderId: currentOrder.id, orderCode: currentOrder.orderCode },
              });
            }
          }
        }
      } catch (notifyErr) {
        console.error('[Order Detail] Post-commit notification error:', notifyErr);
      }
    }

    if (currentOrder.chatRoom) {
      let sysMsg = '';
      if (nextPaymentStatus === 'PAID' && currentOrder.paymentStatus !== 'PAID') {
        sysMsg = `Đơn hàng ${currentOrder.orderCode} đã được xác nhận thanh toán thành công.`;
      } else if (nextStatus && nextStatus !== currentOrder.status) {
        sysMsg = nextStatus === 'CANCELLED'
          ? (isAdmin
              ? `Quản trị viên đã hủy đơn hàng ${currentOrder.orderCode}.`
              : isOperator
              ? `Nhân viên vận hành đã hủy đơn hàng ${currentOrder.orderCode}.`
              : `Khách hàng đã hủy đơn hàng ${currentOrder.orderCode}.`)
          : `Trạng thái đơn hàng cập nhật: ${nextStatus}`;
      }

      if (sysMsg) {
        try {
          await prisma.message.create({
            data: {
              roomId: currentOrder.chatRoom.id,
              senderId: session.user.id,
              content: sysMsg,
              type: 'SYSTEM',
            },
          });

          await pusherServer.trigger(`private-chat-${currentOrder.chatRoom.id}`, 'new-message', {
            content: sysMsg,
            type: 'SYSTEM',
            createdAt: new Date().toISOString(),
          });
        } catch (chatErr) {
          console.error('[Order Detail] Post-commit chat notification error:', chatErr);
        }
      }
    }

    if (currentOrder.userId && nextStatus) {
      try {
        await pusherServer.trigger(`private-user-${currentOrder.userId}`, 'order-status-changed', {
          orderId: currentOrder.id,
          orderCode: currentOrder.orderCode,
          status: nextStatus,
        });
      } catch (pusherUserErr) {
        console.error('[Order Detail] Pusher user trigger error:', pusherUserErr);
      }
    }

    try {
      await pusherServer.trigger('private-admin-channel', 'analytics-updated', {
        type: 'ORDER_STATUS_CHANGED',
        timestamp: Date.now(),
      });
    } catch (pusherErr) {
      console.error('[Order Detail] Pusher admin trigger error:', pusherErr);
    }

    return NextResponse.json({ order: serializeOrderDto(updatedOrder) });
  } catch (error) {
    console.error('Update order error:', error);
    return NextResponse.json({ error: 'Lỗi cập nhật đơn hàng' }, { status: 500 });
  }
}
