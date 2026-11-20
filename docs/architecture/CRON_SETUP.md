# Cấu hình scheduler và worker

Chi tiết: [OPTIMIZATION_IMPLEMENTATION.md](OPTIMIZATION_IMPLEMENTATION.md).

## Endpoint

- `/api/cron/expire-orders`: hết hạn đơn và payment requests.
- `/api/cron/process-telegram-outbox`: gửi/retry Telegram.
- `/api/cron/process-background-jobs`: xử lý job báo cáo.
- `/api/cron/background-job-status`: status chỉ đọc, GET.

Các endpoint xử lý hỗ trợ GET/POST. Gửi `Authorization: Bearer <CRON_SECRET>`;
thiếu/sai secret bị từ chối trước khi truy cập DB. Header được ưu tiên để secret
không nằm trong URL hoặc access log.

## Chọn lịch chính

1. **Worker độc lập:** `npm run worker:start`, nghỉ mặc định 60 giây giữa các vòng.
   Cấu hình `BACKGROUND_WORKER_INTERVAL_MS`, `DATABASE_URL`, Redis và Telegram.
2. **Vercel cron:** `vercel.json` lên lịch expiry/Telegram mỗi phút, reports mỗi
   5 phút. Xác nhận gói triển khai hỗ trợ; tài liệu Vercel hiện giới hạn Hobby
   mỗi ngày, Pro/Enterprise theo phút.
   [Nguồn Vercel](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing).
3. **Scheduler ngoài:** dùng profile `deploy/vercel-external-scheduler.json` thay
   cho `vercel.json`. Workflow **Background Jobs Cron** gọi cả ba processor mỗi
   5 phút, cần repository secrets `APP_URL` và `CRON_SECRET`. Có workflow_dispatch
   để chạy thủ công; GitHub schedule có thể trễ.

Lịch mỗi ngày không đáp ứng nhu cầu nhả tồn kho sau checkout. Chọn một trigger
chính, theo dõi backlog và counter; CAS/lease vẫn bảo vệ khi trigger bị lặp.
Vercel mô tả cron là best effort và không tự retry invocation lỗi; pending job
được xử lý lại theo persisted state ở lần trigger tiếp theo.
[Nguồn quản lý cron](https://vercel.com/docs/schedules/cron-jobs/manage-cron-jobs).

## Trước rollout

- `npm run ops:check -- app` và `npm run ops:check -- worker`.
- Cấu hình pool theo tổng số process và budget PostgreSQL.
- Multi-instance cần Redis chung và `REQUIRE_DISTRIBUTED_REDIS=true`.
- Kiểm tra `/admin/operations`, status auth, p95 bucket, pool wait và failed jobs.
- Merge/deploy chỉ sau khi chủ dự án duyệt; worktree chưa tự thay đổi production.

Thời gian hủy đơn vẫn gồm expiresAt + grace 5 phút + scheduler/backlog delay.
Các ngưỡng cảnh báo cần hiệu chỉnh từ dữ liệu thật.

Endpoint cũ `/api/cron/purge-conversations` hỗ trợ POST với Bearer auth, chưa
được khai báo lịch trong các profile hiện tại. Nếu cần tự dọn hội thoại, thêm
scheduler riêng và kiểm tra retention policy trước khi bật. Không nhầm endpoint
chỉ đọc status với các processor có ghi dữ liệu.
