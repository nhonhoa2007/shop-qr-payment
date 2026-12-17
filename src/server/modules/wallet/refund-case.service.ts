import {
  allocateOrderDiscount,
  type AllocationItem,
  type RefundQuoteInput,
  type RefundQuote,
  type ExecuteRefundInput,
  type RefundCaseDto,
} from '@server/modules/returns/refund-allocation';
import { appendAdminAudit } from '@server/modules/admin/audit-log.service';

function mapRefundCaseToDto(rc: any): RefundCaseDto {
  return {
    id: rc.id,
    sourceKey: rc.sourceKey,
    orderId: rc.orderId ?? null,
    amount: BigInt(rc.amount),
    reason: rc.reason,
    status: rc.status,
    resolvedById: rc.resolvedById ?? null,
    resolutionNote: rc.resolutionNote ?? null,
    resolvedAt: rc.resolvedAt ?? null,
    createdAt: rc.createdAt,
  };
}

/**
 * Tính báo giá hoàn tiền một phần cho các `OrderItem` được chọn theo tỷ lệ giảm giá đã phân bổ.
 * Chỉ tài khoản `ADMIN` có lý do lỗi từ cửa hàng mới được phép hoàn thêm phí vận chuyển.
 */
export async function quotePartialRefund(
  tx: any,
  input: RefundQuoteInput
): Promise<RefundQuote> {
  const order = await tx.order.findUnique({
    where: { id: input.orderId },
    include: { coupon: { select: { type: true } } },
  });

  if (!order) {
    throw new Error(`Order ${input.orderId} not found`);
  }

  let couponType: string | undefined = order.coupon?.type;
  if (!couponType && order.couponId && 'coupon' in tx && typeof tx.coupon?.findUnique === 'function') {
    const coupon = await tx.coupon.findUnique({
      where: { id: order.couponId },
      select: { type: true },
    });
    couponType = coupon?.type;
  }

  const orderItems = await tx.orderItem.findMany({
    where: { orderId: input.orderId },
  });

  if (!orderItems || orderItems.length === 0) {
    throw new Error(`No items found for order ${input.orderId}`);
  }

  // 1. Allocate order discount across all items
  // In production, OrderItem.price and unitPrice represent the unit price.
  // Compute line gross = unitPrice * quantity, with fallback if price is already line-total.
  const totalAsLineTotal = orderItems.reduce((sum: bigint, oi: any) => sum + BigInt(oi.price), BigInt(0));
  const isAlreadyLineTotal = order.subtotal && totalAsLineTotal === BigInt(order.subtotal);

  const allocationItems: AllocationItem[] = orderItems.map((oi: any) => ({
    orderItemId: oi.id,
    grossAmount: isAlreadyLineTotal
      ? BigInt(oi.price)
      : BigInt(oi.unitPrice ?? oi.price) * BigInt(oi.quantity),
    quantity: oi.quantity,
  }));

  const rawDiscount = order.discountAmount ? BigInt(order.discountAmount) : BigInt(0);
  const itemDiscountAmount = couponType === 'FREE_SHIPPING' ? BigInt(0) : rawDiscount;

  const allocationResult = allocateOrderDiscount(
    allocationItems,
    itemDiscountAmount
  );

  const allocationMap = new Map(
    allocationResult.allocations.map((a) => [a.orderItemId, a])
  );

  // 2. Shipping fee refund handling
  let shippingRefund = BigInt(0);
  if (input.includeShipping) {
    if (input.actorRole !== 'ADMIN') {
      throw new Error('Only ADMIN can approve shipping fee refund');
    }
    if (!input.storeFaultReason || !input.storeFaultReason.trim()) {
      throw new Error('Store fault reason is required to refund shipping fee');
    }

    const orderShipping = order.shippingFee ? BigInt(order.shippingFee) : BigInt(0);
    const shippingDiscount = couponType === 'FREE_SHIPPING' ? rawDiscount : BigInt(0);
    const netPaidShipping =
      orderShipping > shippingDiscount ? orderShipping - shippingDiscount : BigInt(0);
    if (netPaidShipping > BigInt(0)) {
      shippingRefund = netPaidShipping;
    }
  }

  // 3. Aggregate requested quantities per orderItemId to prevent duplicate item multiplication
  const aggregatedRequests = new Map<string, number>();
  for (const item of input.items) {
    if (!Number.isSafeInteger(item.quantity) || item.quantity <= 0) {
      throw new Error(
        `Invalid return quantity (${item.quantity}) for order item ${item.orderItemId}`
      );
    }
    const curr = aggregatedRequests.get(item.orderItemId) ?? 0;
    aggregatedRequests.set(item.orderItemId, curr + item.quantity);
  }

  for (const [orderItemId, totalRequested] of aggregatedRequests.entries()) {
    const alloc = allocationMap.get(orderItemId);
    if (!alloc) {
      throw new Error(`OrderItem ${orderItemId} not part of order ${input.orderId}`);
    }
    if (totalRequested <= 0 || totalRequested > alloc.quantity) {
      throw new Error(
        `Invalid total return quantity (${totalRequested}) for order item ${orderItemId} (purchased ${alloc.quantity})`
      );
    }
  }

  // Inspect prior completed refunds for this order to prevent remainder truncation loss
  const priorRefundedQtyByItem = new Map<string, number>();
  const priorRefundedAmountByItem = new Map<string, bigint>();
  if ('refundCase' in tx && typeof tx.refundCase?.findMany === 'function') {
    const completedCases = await tx.refundCase.findMany({
      where: { orderId: input.orderId, status: 'COMPLETED' },
    });
    for (const rc of completedCases) {
      if (!Array.isArray(rc.allocationSnapshot)) continue;
      for (const snap of rc.allocationSnapshot) {
        if (!snap?.orderItemId) continue;
        priorRefundedQtyByItem.set(
          snap.orderItemId,
          (priorRefundedQtyByItem.get(snap.orderItemId) ?? 0) + Number(snap.quantity ?? 0)
        );
        priorRefundedAmountByItem.set(
          snap.orderItemId,
          (priorRefundedAmountByItem.get(snap.orderItemId) ?? BigInt(0)) +
            BigInt(snap.allocatedNetRefund ?? 0)
        );
      }
    }
  }

  // 4. Calculate refund for requested items
  let itemsRefundAmount = BigInt(0);
  const itemsAllocation: {
    orderItemId: string;
    quantity: number;
    allocatedNetRefund: bigint;
  }[] = [];
  const runningQtyByItem = new Map<string, number>(priorRefundedQtyByItem);
  const runningAmtByItem = new Map<string, bigint>(priorRefundedAmountByItem);

  for (const item of input.items) {
    const alloc = allocationMap.get(item.orderItemId)!;
    const prevQty = runningQtyByItem.get(item.orderItemId) ?? 0;
    const prevAmt = runningAmtByItem.get(item.orderItemId) ?? BigInt(0);
    const nextQty = prevQty + item.quantity;

    // Give the exact remaining line balance on the final unit(s) to avoid integer division drift.
    let allocatedNetRefund: bigint;
    if (nextQty === alloc.quantity) {
      allocatedNetRefund =
        alloc.netPaidAmount > prevAmt ? alloc.netPaidAmount - prevAmt : BigInt(0);
    } else {
      allocatedNetRefund =
        (alloc.netPaidAmount * BigInt(item.quantity)) / BigInt(alloc.quantity);
    }

    runningQtyByItem.set(item.orderItemId, nextQty);
    runningAmtByItem.set(item.orderItemId, prevAmt + allocatedNetRefund);

    itemsRefundAmount += allocatedNetRefund;
    itemsAllocation.push({
      orderItemId: item.orderItemId,
      quantity: item.quantity,
      allocatedNetRefund,
    });
  }

  const totalRefundAmount = itemsRefundAmount + shippingRefund;

  return {
    orderId: input.orderId,
    itemsRefundAmount,
    shippingRefund,
    totalRefundAmount,
    itemsAllocation,
  };
}

/**
 * Thực thi hoàn tiền một phần hoặc toàn phần vào Ví Shop và ghi nhận `RefundCase` trong transaction.
 *
 * Đảm bảo idempotency theo `sourceKey`, chặn hoàn vượt quá tổng tiền đã thanh toán (`totalAmount`),
 * liên kết `ReturnRequest`/`WarrantyClaim`, cập nhật `paymentStatus = 'REFUNDED'` khi hoàn đủ và ghi audit log.
 */
export async function executeRefundCase(
  tx: any,
  input: ExecuteRefundInput
): Promise<RefundCaseDto> {
  // Serialize concurrent refunds on the same order when running against PostgreSQL.
  if (typeof tx.$queryRaw === 'function') {
    await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${input.orderId} FOR UPDATE`;
  }

  // 1. Replay idempotency check
  const existing = await tx.refundCase.findUnique({
    where: { sourceKey: input.sourceKey },
  });

  // 2. Calculate quote
  const quote = await quotePartialRefund(tx, {
    orderId: input.orderId,
    items: input.items,
    includeShipping: input.includeShipping,
    actorRole: input.actorRole,
    storeFaultReason: input.storeFaultReason,
  });

  if (existing) {
    if (
      existing.orderId === input.orderId &&
      BigInt(existing.amount) === quote.totalRefundAmount
    ) {
      return mapRefundCaseToDto(existing);
    }
    throw new Error(
      `Operation key conflict: sourceKey '${input.sourceKey}' already exists with different payload`
    );
  }

  const order = await tx.order.findUnique({
    where: { id: input.orderId },
  });

  if (!order || (order.paymentStatus !== 'PAID' && order.paymentStatus !== 'REFUNDED')) {
    throw new Error('Order must be PAID before executing a refund');
  }

  // 3. Enforce cumulative entitlement cap
  const existingCompleted = await tx.refundCase.findMany({
    where: { orderId: input.orderId, status: 'COMPLETED' },
  });

  const alreadyRefunded = existingCompleted.reduce(
    (sum: bigint, r: any) => sum + BigInt(r.amount),
    BigInt(0)
  );

  if (order.paymentStatus === 'REFUNDED' && alreadyRefunded === BigInt(0)) {
    throw new Error('Order has already been REFUNDED (exceeds entitlement)');
  }

  const orderTotalAmount = BigInt(order.totalAmount);
  if (alreadyRefunded + quote.totalRefundAmount > orderTotalAmount) {
    throw new Error(
      `Refund amount (${quote.totalRefundAmount}) exceeds cumulative paid amount / entitlement for this order (total ${orderTotalAmount}, already refunded ${alreadyRefunded})`
    );
  }

  // 4. Credit internal customer wallet
  if (order.userId && quote.totalRefundAmount > BigInt(0)) {
    let wallet = await tx.userWallet.findUnique({
      where: { userId: order.userId },
    });

    if (!wallet) {
      wallet = await tx.userWallet.create({
        data: {
          userId: order.userId,
          balance: BigInt(0),
        },
      });
    }

    await tx.userWallet.update({
      where: { id: wallet.id },
      data: {
        balance: { increment: quote.totalRefundAmount },
      },
    });

    await tx.walletTransaction.create({
      data: {
        walletId: wallet.id,
        amount: quote.totalRefundAmount,
        type: 'REFUND',
        orderId: order.id,
        description: input.reason || `Hoàn tiền một phần cho đơn hàng ${order.orderCode}`,
      },
    });
  }

  // 5. Create RefundCase record (guest orders stay OPEN until manual payout is resolved)
  const isGuestOrder = !order.userId;
  const refundCase = await tx.refundCase.create({
    data: {
      sourceKey: input.sourceKey,
      orderId: input.orderId,
      amount: quote.totalRefundAmount,
      reason: input.reason,
      status: isGuestOrder ? 'OPEN' : 'COMPLETED',
      resolvedById: isGuestOrder ? null : input.actorId,
      resolvedAt: isGuestOrder ? null : new Date(),
      resolutionNote: isGuestOrder ? null : (input.storeFaultReason ?? input.reason),
      entitlementSnapshot: {
        itemsRefundAmount: quote.itemsRefundAmount.toString(),
        shippingRefund: quote.shippingRefund.toString(),
        totalRefundAmount: quote.totalRefundAmount.toString(),
        orderTotalAmount: orderTotalAmount.toString(),
      },
      allocationSnapshot: quote.itemsAllocation.map((ia) => ({
        orderItemId: ia.orderItemId,
        quantity: ia.quantity,
        allocatedNetRefund: ia.allocatedNetRefund.toString(),
      })),
    },
  });

  // 6. Link ReturnRequest and WarrantyClaim if applicable
  if (input.returnRequestId && 'returnRequest' in tx && typeof (tx as any).returnRequest?.update === 'function') {
    await tx.returnRequest.update({
      where: { id: input.returnRequestId },
      data: { refundCaseId: refundCase.id },
    });
  }

  if (input.warrantyClaimId && 'warrantyClaim' in tx && typeof (tx as any).warrantyClaim?.update === 'function') {
    await tx.warrantyClaim.update({
      where: { id: input.warrantyClaimId },
      data: { refundCaseId: refundCase.id },
    });
  }

  // 7. Update order paymentStatus to REFUNDED if fully refunded to wallet
  if (!isGuestOrder && alreadyRefunded + quote.totalRefundAmount >= orderTotalAmount) {
    await tx.order.update({
      where: { id: order.id },
      data: { paymentStatus: 'REFUNDED' },
    });
  }

  // 8. Create notification for customer
  if (order.userId && 'notification' in tx && typeof (tx as any).notification?.create === 'function') {
    await tx.notification.create({
      data: {
        userId: order.userId,
        type: 'REFUND_COMPLETED',
        title: `Hoàn tiền đơn hàng #${order.orderCode}`,
        message: `Đã hoàn ${quote.totalRefundAmount.toString()} đ vào ví tài khoản của bạn`,
        data: { orderId: order.id, amount: quote.totalRefundAmount.toString(), refundCaseId: refundCase.id },
      },
    });
  }

  // 9. Admin audit log
  await appendAdminAudit(tx, {
    operationKey: input.sourceKey,
    actorId: input.actorId,
    actorRole: input.actorRole,
    action: 'EXECUTE_REFUND',
    entityType: 'RefundCase',
    entityId: refundCase.id,
    reason: input.reason,
    metadata: {
      itemsRefundAmount: quote.itemsRefundAmount.toString(),
      shippingRefund: quote.shippingRefund.toString(),
      totalRefundAmount: quote.totalRefundAmount.toString(),
    },
  });

  return mapRefundCaseToDto(refundCase);
}
