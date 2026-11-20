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
   cho `vercel.json`. Workflow **Expire Orders and Background Jobs** gọi cả ba processor mỗi
   5 phút, cần repository secrets `APP_URL` và `CRON_SECRET`. Có workflow_dispatch
   để chạy thủ công; GitHub schedule có thể trễ.

## Workflow GitHub Actions

File `.github/workflows/expire-orders-cron.yml` chạy theo lịch `*/5 * * * *`
(UTC) hoặc khi chọn **Run workflow**. Workflow chỉ thực thi trên nhánh mặc định
của repository, kể cả khi chạy thủ công. Chọn đúng nhánh mặc định trong giao diện
Actions; các nhánh chưa được duyệt không gọi endpoint production qua workflow này.

Thiết lập hai repository secret:

- `APP_URL`: URL triển khai HTTPS, không kèm thông tin đăng nhập, query hoặc
  fragment; ví dụ `https://shop.example`. Có thể chứa base path nếu ứng dụng dùng nó.
- `CRON_SECRET`: cùng giá trị với secret của ứng dụng, gửi qua Bearer header.

Workflow dùng Node.js 22 và `scripts/trigger-cron-job.mjs`, không cần cài dependency
hoặc kết nối database từ runner. Mỗi processor có nhóm concurrency riêng,
`cancel-in-progress: false`; báo cáo chạy lâu không chặn lịch hết hạn đơn.

| Processor | Timeout mỗi request | Số lần thử tối đa | Timeout job CI |
| --- | ---: | ---: | ---: |
| `expire-orders` | 90 giây | 3 | 8 phút |
| `process-telegram-outbox` | 90 giây | 3 | 8 phút |
| `process-background-jobs` | 330 giây | 2 | 14 phút |

Client chỉ retry lỗi kết nối/timeout, HTTP 408, 429 và 5xx; dùng backoff và
`Retry-After` có giới hạn tối đa 30 giây. HTTP 401/403/404, redirect, phản hồi
không phải JSON hoặc không đúng contract sẽ làm CI fail ngay. Client không tự
theo redirect mang theo Bearer header.

HTTP 2xx phải trả `success: true` và counter tương ứng (`expiredCount`, `sent`
hoặc `completed`). Mỗi lượt thành công chỉ xử lý một batch theo giới hạn của
server. `hasMore: true` và số job chuyển sang `FAILED` được đưa vào warning/summary,
không tự gọi lại một lượt đã hoàn tất. Kiểm tra `/admin/operations` khi có cảnh báo.

Step summary ghi trạng thái, số lần thử, mã HTTP và counter đã kiểm tra. Client
không in URL, secret, response body hoặc nội dung exception từ provider.
Chạy kiểm tra client local bằng:

```sh
node --experimental-strip-types --import ./tests/register-alias.mjs --test tests/cron-trigger.test.ts tests/scheduler-contract.test.ts
```

Các test dùng server loopback và secret giả. Không dùng secret production để
chạy test. Sau khi merge và triển khai, kiểm tra một lượt **Run workflow** và
step summary trên nhánh mặc định.

Tham khảo: [GitHub workflow schedule](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#onschedule)
và [concurrency theo job](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency).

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
