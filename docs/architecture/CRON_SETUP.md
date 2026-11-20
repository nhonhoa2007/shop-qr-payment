# Cấu hình lịch chạy tác vụ nền

Hướng dẫn vận hành chi tiết: [BACKGROUND_OPERATIONS.md](BACKGROUND_OPERATIONS.md).

## Endpoint và xác thực

- `POST /api/cron/expire-orders`: xử lý đơn quá hạn và payment request.
- `POST /api/cron/process-telegram-outbox`: gửi hoặc retry thông báo Telegram.
- `GET /api/cron/background-job-status`: xem số liệu backlog, chỉ đọc.

Thiết lập `CRON_SECRET` ở ứng dụng và scheduler, gửi qua header:

```http
Authorization: Bearer <CRON_SECRET>
```

Thiếu secret hoặc credential không hợp lệ sẽ bị từ chối trước khi truy cập DB.
Query parameter cũ còn được hỗ trợ để tương thích; nên dùng header để secret
không xuất hiện trong URL và access log.

## Scheduler hiện có

`.github/workflows/expire-orders-cron.yml` chạy **cả hai** endpoint xử lý theo lịch
`*/5 * * * *`. Mỗi endpoint là một job độc lập, có timeout và retry. Cấu hình hai
repository secret `APP_URL` và `CRON_SECRET`. Có thể chạy thủ công trong GitHub
Actions, workflow **Background Jobs Cron**. Lịch GitHub có thể trễ; không dùng
lịch này làm cam kết thời gian xử lý chính xác từng phút.

Workflow chỉ hoạt động trên nhánh mặc định sau khi thay đổi được duyệt và merge.
Không đưa secret thật vào repo, URL, log hoặc lệnh minh họa.

`vercel.json` hiện giữ lịch hết hạn đơn mỗi ngày (`0 0 * * *`) và outbox mỗi phút
(`* * * * *`). Kiểm tra khả năng hỗ trợ của môi trường triển khai trước khi dùng.
Lịch hết hạn mỗi ngày chỉ là fallback; không đủ để nhả tồn kho kịp thời khi bán
hàng thực tế. Chọn scheduler đáp ứng tần suất cần thiết, cấu hình gọi hai endpoint
trên và theo dõi lỗi/độ tuổi backlog.

## Worker độc lập

Trên hạ tầng chạy được tiến trình Node.js lâu dài, có thể dùng:

```sh
npm run worker:once
npm run worker:start
```

Cần `DATABASE_URL` đúng môi trường. Khoảng nghỉ giữa các vòng mặc định 60 giây,
điều chỉnh bằng `BACKGROUND_WORKER_INTERVAL_MS`. Worker và cron dùng chung nghiệp
vụ; an toàn khi chạy trùng nhờ CAS và lease trong PostgreSQL. Chọn một lịch chính
để tránh truy vấn thừa; không cần chạy đồng thời mọi cơ chế.

## Kiểm tra vận hành

Theo dõi `expiredOrders`, `oldestExpiredOrderLagMs`, `activeOutbox`,
`oldestActiveOutboxAgeMs`, `failedOutbox` từ endpoint status và các log
`background_job`. Tuổi outbox đang hoạt động bao gồm retry chưa đến giờ; không
đồng nhất số liệu này với độ trễ của công việc đã đến hạn.

Thời điểm hủy đơn vẫn giữ **grace 5 phút** sau `expiresAt`. Thời gian thực tế còn
phụ thuộc lịch scheduler, kích thước backlog và thời gian xử lý từng batch.
