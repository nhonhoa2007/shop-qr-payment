# Result: Codebase Bug Audit & Fixes (`shop-qr-payment`)

- **Date:** 2026-12-17
- **Scope:** Full read-only security/correctness/UI audit across `src/server/modules/`, `src/app/api/`, and `src/client/`, followed by targeted bug fixes and regression tests while preserving all existing uncommitted user changes.

## Summary of Findings & Fixes

1. **`BigInt` JSON Serialization & Admin UI Money Display**
   - Added `serializeBigIntJson` and extended `serializeOrderDto` (`bankTransfers[].amount`, `shipment.shippingFee`, `shipment.codAmount`) in `src/server/modules/money/money-serialization.ts`.
   - Fixed raw `BigInt` crashes in `src/server/modules/orders/order-detail.controller.ts`, `src/server/modules/wallet/wallet-topup.controller.ts` (`HandleSimulateWalletTopup`), `src/server/modules/admin/bank-review.controller.ts`, `src/server/modules/admin/transactions.controller.ts`, `src/server/modules/admin/shipments.controller.ts`, `src/server/modules/reviews/admin-reviews.controller.ts`, `src/server/modules/admin/fulfillment-review.controller.ts`, and `src/server/modules/procurement/procurement.controller.ts`.
   - Rolled back `fulfillmentState: 'REQUESTING'` via `ManualFulfillmentRollbackError` in `resolveManualFulfillment` when `order.shipment` already exists.
   - Fixed string concatenation in `src/client/views/admin/AdminTransactionsView.tsx` (`Number(tx.amount)`) and `BigInt`-string formatting in `src/client/components/admin/BankReviewPanel.tsx` (`formatVND`).

2. **Auth, RBAC, Webhooks & Input Validation**
   - Stripped `passwordHash` from `updateUserRbac` output in `src/server/modules/admin/admin-rbac.service.ts`.
   - Added IP + per-email rate limiting in `src/server/modules/auth/verify-otp.controller.ts` and atomic `updateMany` attempt claiming / used marking (with mock fallback) in `src/server/modules/auth/password-reset.service.ts`.
   - Stopped trimming passwords in `src/server/modules/auth/register.controller.ts` and `src/server/modules/auth/reset-password.controller.ts`.
   - Enforced fail-closed `TELEGRAM_WEBHOOK_SECRET` verification in production in `src/server/modules/telegram/telegram-webhook.controller.ts`.
   - Fixed compatibility rules RBAC (`staffPermissions` + `requireActiveOperatorPermission('knowledge')`) in `src/server/modules/compatibility/compatibility.service.ts` and `compatibility.controller.ts`.
   - Fixed `STAFF` customer chat access in `src/server/modules/chat/chat-room-scope.ts`, revoked-staff chat filtering in `chat-rooms.controller.ts` / `chat.service.ts`, message validation in `chat-messages.controller.ts` (`TEXT` | `IMAGE`, max 2000 chars), notification `limit` clamping in `notifications.controller.ts`, and constant-time cron auth (`verifyCronAuth`) in `assistant.controller.ts`.

3. **Payment, Wallet, Orders, Coupon & Shipping**
   - Serialized `executeRefundCase` and `refundOrderToWallet` with `FOR UPDATE` row lock (when `$queryRaw` is present), added `paymentStatus` guard, kept guest `RefundCase` as `OPEN`, handled `FREE_SHIPPING` discounts and sequential final-unit rounding in `quotePartialRefund` (`src/server/modules/wallet/refund-case.service.ts`).
   - Used `upsert` in `getOrCreateWallet`, marked `PaymentRequest` `COMPLETED`/`EXPIRED`, and fixed guest `refundOrderToWallet` prior-refund subtraction in `src/server/modules/wallet/wallet.service.ts`.
   - Namespaced topup idempotency keys by user and mapped conflicts to HTTP 409 in `src/server/modules/wallet/wallet-topup.controller.ts`.
   - Serialized per-user coupon claims with `pg_advisory_xact_lock` in `orders.controller.ts` and `coupon-compaction.service.ts`.
   - Added explicit forward-only transition map to `validateOrderTransition` in `orders.fsm.ts`.
   - Updated `casso-webhook.controller.ts` (`paymentRequestCode`, isolated post-commit notifications, guarded `PENDING_REVIEW` updates) and `ghn-webhook.controller.ts` (consume stock on direct `DELIVERED`, quarantine instead of release on shipped COD `RETURNED`).

4. **Inventory, Returns, Warranties, Assistant & Background Jobs**
   - Restricted `isActive: true` filter in `inventory-ledger.service.ts` to `RESERVE` only; enforced `variantId` null-equality and `orderItemId` ownership in `serialized-unit.service.ts`.
   - Removed `disposition` mutation from `transitionReturn`, blocked `INSPECTED -> REJECTED` after terminal stock disposition, and added atomic CAS guards on `orderItem.returnedQuantity` and `applyReturnDisposition` in `return.service.ts`.
   - Added atomic `AVAILABLE` CAS guard on `serializedUnit` in `transitionWarranty` and allowed manual-review warranty claims in `warranty.service.ts`.
   - Removed `/g` flag from `<script>` regex in `grounding.service.ts`; fixed decimal price rounding and conflicting multi-turn price bounds in `commerce-search.service.ts`; preserved multi-variant same-product and mixed-product comparisons in `evidence.service.ts` / `assistant.service.ts` (`productRefs`) and ensured `releaseAiBudget(lease)` on errors before LLM generation.
   - Fixed `failureHints` lookup in `job-management.service.ts` for `RATE_LIMIT` and `EXECUTION_FAILED`.

5. **Client UI, Stores & Realtime Pusher**
   - Fixed `Header.tsx` cart count Zustand selector (`s.items.reduce(...)`), `DraggablePetWidget.tsx` hover-drag bug (`isPointerDownRef`), `AdminChatView.tsx` / `ChatRoomView.tsx` room switch stale messages (`key`), `order-fulfillment.service.ts` Pusher event name (`order-status-changed`), `QRPayment.tsx` empty `qrUrl` guard, and `useNotifications.ts` / `NotificationDropdown.tsx` / `notification-store.ts` initial unread count fetch, topup toast formatting, and `markAllRead`.
   - Added ref-counted `subscribePusherChannel` / `unsubscribePusherChannel` in `src/client/infrastructure/pusher-client.ts` and adopted across all `private-user-${userId}` subscribers (`useNotifications`, `QRPayment`, `WalletTopupModal`, `WalletView`, `OrdersView`).

## Verification

- **Executed after final edit:**
  - `npx tsc --noEmit` → PASS (0 errors).
  - `npm run lint` → PASS (0 errors, 665 warnings; pre-existing `@typescript-eslint/no-explicit-any` warnings plus 1 unused `_passwordHash` destructure warning).
  - `npm run arch:check` → PASS (`no dependency violations found (465 modules, 1440 dependencies cruised)`).
  - `npm run test:integration` → PASS (`93` tests: `91` passed, `0` failed, `2` skipped).
  - `node --experimental-strip-types --import ./tests/register-alias.mjs --test tests/bug-audit-regressions.test.ts` → PASS (`9/9` tests passed).
  - `npm run test` → `1236` tests: `1221` passed, `15` failed (exact same 15 pre-existing failures present in baseline due to uncommitted deleted `docs/` files, `job-management-auth.test.ts`, and `assistant` eval tests; 0 regressions).
  - `npm run build` (`next build --webpack`) → PASS (compiled and generated 74 static/dynamic routes).
