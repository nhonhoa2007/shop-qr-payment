# Hoàn thiện tối ưu kiến trúc và vận hành

Phạm vi là các hạng mục trong kế hoạch mở rộng modular monolith. Việc triển khai
production và merge vào master vẫn chờ chủ dự án duyệt. Các số liệu benchmark
đi kèm là kết quả local trên fixture, không phải SLO production.

## 1. Tác vụ nền và scheduler

Đơn quá hạn xử lý theo batch 50, chọn đúng trường hoàn kho, CAS trạng thái và
transaction giữ nguyên ranh giới order/payment/inventory/coupon. Lỗi từng đơn
không làm mất kết quả các đơn khác; batch có lỗi báo trạng thái failed với
counter, để lịch tiếp theo retry. Giữ grace thanh toán 5 phút.

- `vercel.json`: expiry và Telegram mỗi phút, báo cáo mỗi 5 phút.
- `deploy/vercel-external-scheduler.json`: profile không đăng ký Vercel cron,
  dùng khi chọn worker ngoài hoặc GitHub scheduler.
- `.github/workflows/expire-orders-cron.yml`: ba processor mỗi 5 phút, bearer auth,
  retry/timeout theo endpoint, từng endpoint có nhóm concurrency riêng. Client
  Node.js kiểm tra JSON/counter và ghi step summary; xem [CRON_SETUP.md](CRON_SETUP.md).
- `npm run worker:once` / `npm run worker:start`: cùng nghiệp vụ với HTTP cron,
  thoát có kiểm soát, xử lý SIGTERM, không khởi động job mới sau yêu cầu dừng.

Profile Vercel có lịch theo phút cần gói hỗ trợ. Vercel mô tả Hobby giới hạn một
lần/ngày, Pro/Enterprise hỗ trợ theo phút; kiểm tra trên tài khoản triển khai.
Nguồn: [Vercel Cron usage](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing).
Nếu chọn external scheduler, copy profile đó sang `vercel.json` trước deploy.
Không dựa vào cron mỗi ngày để đạt mục tiêu nhả hàng kịp thời.

## 2. Engine job bền vững dùng chung

`durable-job.engine.ts` sở hữu lifecycle thực tế: chọn việc đến hạn, claim CAS,
lease, stale-lease recovery, retry/backoff, expiry, completion và quarantine.
Telegram và `ANALYTICS_REPORT` đều dùng engine này, không còn hai implementation
claim/lease/retry riêng.

Job row có operation key unique; JSON document có kind/version, event type và
version, payload được kiểm tra, attempt count, next attempt, expiry, lease và
result. Telegram giữ contract version 1 để tương thích dữ liệu cũ. Job báo cáo
lưu trong action `BACKGROUND_JOB`, không thêm model Prisma.

Validation có cursor lưu trong DB, đi tiếp qua lịch sử terminal rows và reset
khi hết lượt quét. Cursor update dùng CAS/generation để worker chạy đồng thời
không ghi đè tiến độ đã thay đổi. Unknown version hoặc malformed payload thành
FAILED, giữ bản gốc ở beforeState và chặn thao tác retry tự động/qua admin.

Enqueue dùng INSERT ON CONFLICT DO NOTHING qua createMany/skipDuplicates,
không catch unique-violation rồi tiếp tục query trong transaction đã abort.
Report enqueue có thể nằm trong transaction nghiệp vụ; rollback transaction
cũng rollback job. Idempotency key của report gắn với actor và payload range.

Report queue tạo snapshot aggregate mới, không trả recentOrders/customer data.
Report result giới hạn 64 KiB, contract input không cho gọi handler tùy ý. Các
thay đổi tiền/tồn kho giữ trong transaction PostgreSQL hiện tại.

## 3. Công cụ quản trị

Trang `/admin/operations` và các API quản trị:

- Xem backlog, tuổi việc chờ, failed jobs, histogram API/DB/job/webhook, pool.
- Danh sách job phân trang cursor; lọc trạng thái, xem thời điểm và failure hint.
- Tạo báo cáo doanh thu nền và xem kết quả aggregate khi hoàn tất.
- Retry chỉ cho FAILED hợp lệ, bắt buộc lý do và revision hiện tại. Telegram
  yêu cầu xác nhận nguy cơ gửi lại. Retry ghi audit append-only trong cùng
  transaction CAS; replay cùng revision không tạo thêm lệnh retry.

API kiểm tra admin hiện tại trong DB, chặn staff/customer, blocked hoặc role đã
bị thu hồi. JWT session cũng refresh role/block/permissions từ DB cho các luồng
hiện có. JSON mutation kiểm tra origin, content type, allowlist field và body
8 KiB. DTO không trả message payload, token, raw provider error hoặc lease token.
Audit viewer tách mutable job/cursor namespaces khỏi lịch sử audit nghiệp vụ.

## 4. Metrics, Redis và pool

- Histogram fixed-size theo hai bucket giờ, TTL 2 giờ, lưu trong Redis khi có
  cấu hình; default local được gắn nhãn rõ khi chỉ có một instance.
- Flush gộp theo một giây trong HTTP lifecycle; batch marker chống đếm hai lần
  nếu Redis đã commit nhưng phản hồi bị mất. Redis Cluster keys dùng cùng slot.
- p95 là cận trên bucket; không phải percentile chính xác từ toàn bộ raw sample.
- Prisma metrics trả pool busy/idle/open/wait và histogram thời gian chờ thực tế.
  Snapshot theo instance có TTL 3 phút, giới hạn 128 instance; ghi tối đa một
  lần/5 giây trên đường HTTP. Đây là số liệu khác với pg_stat_activity của DB.
- Pool mặc định 5 connection/process, có `DATABASE_CONNECTION_LIMIT`, pool timeout
  10 giây; giữ tham số proxy/PgBouncer có sẵn. Tổng pool phải tính cả app và worker.
- Log query chi tiết tắt mặc định; histogram vẫn hoạt động. Không ghi SQL hoặc
  parameters vào event query do thay đổi này tạo.
- Ngưỡng API p95, error rate, job lag, webhook ingestion lag và minimum samples
  cấu hình qua OPS_*. Dashboard hiển thị cảnh báo; chưa gửi thông báo ra dịch vụ
  bên ngoài vì không có yêu cầu gửi tin.
- Quota HTTP và AI dùng Lua atomic, TTL và lease; backend unavailable trả 503
  trên các caller HTTP thay vì coi là hết quota cá nhân. AI settle/release chạy
  idempotent ở Redis, ghi đúng total token usage và không dùng local fallback khi
  production yêu cầu Redis dùng chung.

## 5. Truy vấn và cache

Catalog/storefront lấy page tại SQL trước khi fetch variants/rating, aggregate
review bằng COUNT/AVG, không tải hàng nghìn rating về Node.js. Price sort tính
MIN của active SKU trên toàn tập trước LIMIT; không sort riêng từng trang.
SQL là prepared statement với parameters, filter có allowlist và bounds. Search
literal xử lý case Unicode độc lập locale C để giữ hành vi tìm tiếng Việt.

Dashboard aggregate revenue/customer theo hour/day/month trong PostgreSQL,
chuyển về builder cũ với weights để giữ số tiền và số đơn. Timestamp boundary
được convert UTC rõ ràng; đã kiểm tra ở UTC, Việt Nam và America/New_York.

Admin orders dùng cursor `(createdAt,id)`, take limit+1, search/filter ở server,
UI có trang tiếp và debounce. Public `/api/products` mặc định tối đa 48 item,
trả page/limit/nextPage; `all=true` cần quyền products của operator đang hoạt động.

Cache catalog/analytics có generation, key hash canonical, CAS write ở Redis
để fill bắt đầu trước invalidation không ghi dữ liệu cũ thành cache hợp lệ.
Coalesce concurrent cache miss trong một instance, tách theo version, giới hạn
128 fill đang chạy. Không cache stock storefront lâu hơn hành vi hiện tại.

## 6. Triển khai và bước mở rộng có điều kiện

`Dockerfile.worker` / `deploy/worker.compose.yml` tách tiến trình worker khỏi web:
Node 22, user không đặc quyền, filesystem read-only, resource budget và graceful
stop. Alias resolver chạy production nằm trong scripts, không phụ thuộc tests.

```sh
npm run ops:check -- app
npm run ops:check -- worker
docker compose --env-file .env -f deploy/worker.compose.yml up --build -d
```

Lệnh cuối là hướng dẫn, chưa được thực thi trên production. Docker daemon không
có sẵn trong phiên kiểm tra local; Compose đã được validate, CI có gate build
image mà không publish. Cần CI/image build pass trước rollout container.

Không tách AI/payment/inventory thành service hoặc thêm replica chỉ để đạt số
lượng service. Local mixed-load dùng pool 5 không có request lỗi và không còn
query chờ khi hoàn tất. Thu metrics production, xác nhận ngưỡng và topology
trước khi có ADR/data-ownership contract cho lần extraction tiếp theo. Giữ
payment/inventory trên primary; không phát sinh read-replica consistency gap.

Không thêm schema index từ các thử nghiệm có lợi ích nhỏ/không ổn định. Hai
index experiment và benchmark JSON được giữ làm bằng chứng lựa chọn query thay
vì thêm schema theo phỏng đoán. Tổng model vẫn 35; chỉ bật Prisma metrics.

## Review và rollback

Xem `docs/verification/optimization-review.md` và các báo cáo JSON benchmark,
load, production smoke. Review bao phủ diff tối ưu, concurrency, auth, data
consistency, caching, query shape, scheduler và deployment boundaries.

Không có migration mới. Dừng worker riêng trước khi rollback, revert commit
hoàn thiện tương ứng và giữ dữ liệu order/payment/inventory. Rollback code auth
sẽ đưa lại hành vi JWT cũ; cần cân nhắc rõ khi rollback toàn bộ.
