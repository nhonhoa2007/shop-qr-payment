import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { serializeOrderDto } from '@server/modules/money/money-serialization';
import { validateAssistantAnswer } from '@server/modules/assistant/grounding.service';
import { parseCommerceQuery } from '@server/modules/assistant/commerce-search.service';
import { buildEvidenceBundle } from '@server/modules/assistant/evidence.service';
import { jobDto } from '@server/modules/background-jobs/job-management.service';
import { createReportJob } from '@server/modules/background-jobs/durable-job.types';
import { canAccessChatRoom } from '@server/modules/chat/chat-room-scope';
import { validateOrderTransition } from '@server/modules/orders/orders.fsm';
import { updateUserRbac } from '@server/modules/admin/admin-rbac.service';
import { quotePartialRefund, executeRefundCase } from '@server/modules/wallet/refund-case.service';
import type { EvidenceBundle } from '@shared/types/assistant';

describe('Bug Audit Regressions', () => {
  it('serializeOrderDto serializes bankTransfers and shipment BigInt fields cleanly', () => {
    const dto = serializeOrderDto({
      id: 'ord_1',
      subtotal: 1_000_000n,
      shippingFee: 30_000n,
      discountAmount: 0n,
      totalAmount: 1_030_000n,
      items: [],
      bankTransfers: [{ id: 'bt_1', amount: 1_030_000n }],
      shipment: { id: 'ship_1', shippingFee: 30_000n, codAmount: 0n },
    });

    const json = JSON.stringify(dto);
    const parsed = JSON.parse(json);
    assert.equal(parsed.bankTransfers[0].amount, '1030000');
    assert.equal(parsed.shipment.shippingFee, '30000');
    assert.equal(parsed.shipment.codAmount, '0');
  });

  it('validateAssistantAnswer consistently blocks <script> tags across consecutive calls', () => {
    const bundle: EvidenceBundle = {
      bundleId: 'b_1',
      generatedAt: new Date().toISOString(),
      query: 'test',
      products: [],
      citations: {},
      activeSourceIds: [],
      revokedSourceIds: [],
      systemInstructions: '',
    };

    for (let i = 0; i < 4; i++) {
      const res = validateAssistantAnswer(
        { answer: '<script>alert(1)</script>', citations: [], claims: [] },
        bundle
      );
      assert.equal(res.valid, false);
      assert.ok(res.violations.includes('PROMPT_INJECTION_DETECTED'));
    }
  });

  it('parseCommerceQuery handles decimal prices and conflicting multi-turn price refinements', () => {
    const decimal = parseCommerceQuery('chuột giá dưới 0.29 triệu');
    assert.equal(decimal.maxPrice, '289999');

    const turn1 = parseCommerceQuery('laptop trên 20 triệu');
    assert.equal(turn1.minPrice, '20000001');

    const turn2 = parseCommerceQuery('dưới 15 triệu', turn1);
    assert.equal(turn2.maxPrice, '14999999');
    assert.equal(turn2.minPrice, undefined);
  });

  it('buildEvidenceBundle keeps both variants in same-product comparison and mixed products', async () => {
    const db: any = {
      dataSource: { findMany: async () => [] },
      product: {
        findMany: async () => [
          {
            id: 'p1',
            name: 'MacBook Pro 14',
            price: 40_000_000n,
            stock: 5,
            inventoryMode: 'VARIANT',
            brand: { name: 'Apple' },
            categoryRef: { id: 'c1', name: 'Laptop' },
            variants: [
              { id: 'v1', title: '16GB / 512GB', price: 40_000_000n, stock: 3, isActive: true },
              { id: 'v2', title: '32GB / 1TB', price: 50_000_000n, stock: 2, isActive: true },
            ],
            reviews: [],
          },
          {
            id: 'p2',
            name: 'Dell XPS 13',
            price: 35_000_000n,
            stock: 4,
            inventoryMode: 'VARIANT',
            brand: { name: 'Dell' },
            categoryRef: { id: 'c1', name: 'Laptop' },
            variants: [
              { id: 'v3', title: '16GB / 512GB', price: 35_000_000n, stock: 4, isActive: true },
            ],
            reviews: [],
          },
        ],
      },
    };

    const sameProductBundle = await buildEvidenceBundle(
      {
        query: 'so sánh 2 bản MacBook Pro 14',
        productIds: ['p1'],
        variantIds: ['v1', 'v2'],
        productRefs: [
          { productId: 'p1', variantId: 'v1' },
          { productId: 'p1', variantId: 'v2' },
        ],
      },
      db
    );
    assert.deepEqual(
      sameProductBundle.products.map((p) => p.variantId),
      ['v1', 'v2']
    );

    const mixedBundle = await buildEvidenceBundle(
      {
        query: 'so sánh p1 v1 với p2',
        productIds: ['p1', 'p2'],
        variantIds: ['v1'],
        productRefs: [
          { productId: 'p1', variantId: 'v1' },
          { productId: 'p2' },
        ],
      },
      db
    );
    assert.deepEqual(
      mixedBundle.products.map((p) => p.productId),
      ['p1', 'p2']
    );
  });

  it('jobDto resolves hints for RATE_LIMIT and EXECUTION_FAILED', () => {
    const baseJob = createReportJob('today');
    const rateLimitDto = jobDto({
      id: 'j1',
      action: 'BACKGROUND_JOB',
      entityId: 'e1',
      afterState: { ...baseJob, status: 'FAILED', lastError: 'RATE_LIMIT: 429' },
      createdAt: new Date(),
    });
    assert.equal(rateLimitDto.failureCategory, 'RATE_LIMIT');
    assert.match(rateLimitDto.failureHint || '', /tần suất/);

    const execFailedDto = jobDto({
      id: 'j2',
      action: 'BACKGROUND_JOB',
      entityId: 'e2',
      afterState: { ...baseJob, status: 'FAILED', lastError: 'EXECUTION_FAILED: timeout' },
      createdAt: new Date(),
    });
    assert.equal(execFailedDto.failureCategory, 'EXECUTION_FAILED');
    assert.match(execFailedDto.failureHint || '', /Xử lý không hoàn tất/);
  });

  it('canAccessChatRoom allows STAFF to access their own customer chat room', () => {
    const allowed = canAccessChatRoom(
      { id: 'staff_1', role: 'STAFF', permissions: [] },
      { customerId: 'staff_1', assignedStaffId: 'admin_1' }
    );
    assert.equal(allowed, true);
  });

  it('validateOrderTransition blocks backward transitions and leaving COMPLETED', () => {
    assert.ok(
      validateOrderTransition({
        currentStatus: 'COMPLETED',
        currentPaymentStatus: 'PAID',
        nextStatus: 'SHIPPING',
      })
    );
    assert.ok(
      validateOrderTransition({
        currentStatus: 'SHIPPING',
        currentPaymentStatus: 'PAID',
        nextStatus: 'CONFIRMED',
      })
    );
  });

  it('updateUserRbac never exposes passwordHash in returned user', async () => {
    const mockUser = {
      id: 'u1',
      name: 'User',
      email: 'u1@example.com',
      role: 'CUSTOMER' as const,
      isVerified: false,
      isBlocked: false,
      passwordHash: '$argon2id$secret_hash',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const res = await updateUserRbac(
      { adminId: 'admin_1', userId: 'u1', isVerified: true },
      {
        findUnique: async () => mockUser,
        count: async () => 1,
        update: async ({ data }) => ({ ...mockUser, ...data }),
      }
    );
    assert.equal(res.success, true);
    assert.equal('passwordHash' in (res.user ?? {}), false);
  });

  it('quotePartialRefund handles FREE_SHIPPING without deducting shipping from item refunds and avoids sequential truncation drift', async () => {
    const refundCases: any[] = [];
    const tx: any = {
      order: {
        findUnique: async () => ({
          id: 'ord_fs',
          orderCode: 'DHFS1',
          userId: 'u1',
          paymentStatus: 'PAID',
          subtotal: 300_000n,
          discountAmount: 30_000n,
          shippingFee: 30_000n,
          totalAmount: 300_000n,
          coupon: { type: 'FREE_SHIPPING' },
        }),
        update: async () => ({}),
      },
      orderItem: {
        findMany: async () => [
          { id: 'oi_1', orderId: 'ord_fs', quantity: 3, unitPrice: 100_000n, price: 100_000n },
        ],
      },
      refundCase: {
        findMany: async () => refundCases,
        findUnique: async () => null,
        create: async ({ data }: any) => {
          const rc = { id: `rc_${refundCases.length + 1}`, createdAt: new Date(), ...data };
          refundCases.push(rc);
          return rc;
        },
      },
      userWallet: {
        findUnique: async () => ({ id: 'w1', userId: 'u1', balance: 0n }),
        update: async () => ({ id: 'w1', balance: 0n }),
      },
      walletTransaction: { create: async () => ({ id: 'wt1' }) },
      adminAuditLog: { create: async () => ({}), findUnique: async () => null },
    };

    const q1 = await quotePartialRefund(tx, {
      orderId: 'ord_fs',
      items: [{ orderItemId: 'oi_1', quantity: 3 }],
      includeShipping: true,
      actorRole: 'ADMIN',
      storeFaultReason: 'Lỗi kho',
    });
    assert.equal(q1.itemsRefundAmount, 300_000n);
    assert.equal(q1.shippingRefund, 0n);

    // Sequential 1 + 1 + 1 on 200,000đ line (no FREE_SHIPPING) avoids 2đ truncation loss
    const tx2: any = {
      ...tx,
      order: {
        findUnique: async () => ({
          id: 'ord_seq',
          orderCode: 'DHSEQ',
          userId: 'u1',
          paymentStatus: 'PAID',
          subtotal: 200_000n,
          discountAmount: 0n,
          shippingFee: 0n,
          totalAmount: 200_000n,
        }),
        update: async () => ({}),
      },
      orderItem: {
        findMany: async () => [
          { id: 'oi_seq', orderId: 'ord_seq', quantity: 3, price: 200_000n },
        ],
      },
    };
    const r1 = await executeRefundCase(tx2, {
      sourceKey: 'seq:1',
      orderId: 'ord_seq',
      items: [{ orderItemId: 'oi_seq', quantity: 1 }],
      reason: '1',
      actorId: 'a1',
      actorRole: 'ADMIN',
    });
    const r2 = await executeRefundCase(tx2, {
      sourceKey: 'seq:2',
      orderId: 'ord_seq',
      items: [{ orderItemId: 'oi_seq', quantity: 1 }],
      reason: '2',
      actorId: 'a1',
      actorRole: 'ADMIN',
    });
    const r3 = await executeRefundCase(tx2, {
      sourceKey: 'seq:3',
      orderId: 'ord_seq',
      items: [{ orderItemId: 'oi_seq', quantity: 1 }],
      reason: '3',
      actorId: 'a1',
      actorRole: 'ADMIN',
    });
    assert.equal(r1.amount + r2.amount + r3.amount, 200_000n);
  });
});
