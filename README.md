# Shop QR Payment

Ứng dụng thương mại điện tử dùng Next.js 16, React 19, TypeScript, PostgreSQL và Prisma. Kiến trúc modular monolith tách giao diện, nghiệp vụ phía server và shared kernel.

## Khởi chạy

Dùng Node.js 22 trở lên. Sao chép `.env.example` thành `.env` và cấu hình dịch vụ local trước khi chạy:

```sh
npm ci
npx prisma generate
npx prisma migrate deploy
npm run dev
```

Chỉ chạy migration hoặc seed khi đã xác nhận đúng database đích. Integration test cần database PostgreSQL riêng, có thể hủy sau khi kiểm tra.

## Dữ liệu và chức năng

Schema hiện có **35 Prisma models**, gồm 34 model nền tảng M7 và `PaymentRequest` cho SePay. Registry tại `docs/architecture/prisma-model-registry.md` là nguồn kiểm tra giới hạn 40 model.

Hệ thống gồm catalog điện tử, so sánh và tương thích sản phẩm, đơn hàng, SePay/VietQR, ví nội bộ, quản lý tồn kho, GHN, đổi trả, bảo hành, phân quyền và assistant có grounding. Mục tiêu bộ catalog mẫu trong thiết kế là **40–60** mẫu sản phẩm; đây không phải số bản ghi cố định của production.

## Kiểm tra

```sh
npm test
npm run test:integration
npm run lint
npm run arch:check
npm run schema:budget -- --expected=35 --lock-registry
npm run build
```

Các script liên quan:

- `scripts/check-prisma-model-budget.mjs`
- `scripts/import-electronics-catalog.ts`
- `scripts/reconcile-inventory.ts`
- `scripts/reconcile-money.ts`
- `scripts/eval-assistant.ts`
- `scripts/eval-commerce-intelligence.ts`
- `scripts/generate-uml.js`

## Tài liệu

- `docs/README.md`: mục lục tài liệu.
- `docs/architecture/PROJECT_FLOWS.md`: các luồng nghiệp vụ.
- `docs/architecture/CRON_SETUP.md`: lịch chạy tác vụ nền.
- `docs/architecture/BACKGROUND_OPERATIONS.md`: worker, retry, Redis và quan sát vận hành.
- `docs/architecture/prisma-model-registry.md`: registry model.
- `docs/adr/2026-10-17-compact-prisma-model-budget.md`: quyết định về schema.
- `prisma/schema.prisma`: schema hiện hành.
- `prisma/data/electronics-catalog.json`: dữ liệu catalog mẫu.

## Vận hành và tối ưu

- [Hướng dẫn triển khai tối ưu](docs/architecture/OPTIMIZATION_IMPLEMENTATION.md)
- [Checklist phạm vi](docs/architecture/OPTIMIZATION_CHECKLIST.md)
- [Báo cáo review tổng thể](docs/verification/optimization-review.md)
- `npm run ops:check -- worker` kiểm tra cấu hình trước khi chạy worker.
