# Kiểm tra tối ưu tác vụ nền — 2026-11-20

> Báo cáo lịch sử cho đợt nền tảng `29290f6`. Báo cáo hoàn thiện và review mới
> nằm tại [optimization-review.md](optimization-review.md).

## Phạm vi và nhánh

- Worktree: `/home/nhonhoa/orca/workspaces/shop-qr-payment/optimizeProject`.
- Nhánh: `nhonhoa2007/optimizeProject`.
- Mốc `master` và `origin/master` sau fetch: `60a69d3`.
- Commit đồng bộ: `3d3f903` (`chore: sync optimization worktree with master`).
- Phần tối ưu được commit riêng sau commit đồng bộ, để xem và rollback độc lập.
- Chưa push, deploy hay merge phần tối ưu trở lại `master`.

Đồng bộ giữ lịch sử hai commit riêng cũ và giải quyết 37 file xung đột theo mã
nghiệp vụ mới trên `master`. Những phần cần thích nghi gồm seed sử dụng model
`BankTransfer` thay cho `Transaction` đã bỏ, tài liệu đếm đúng 35 model và cơ chế
kiểm tra/cache định vị của nhánh cũ được ghép với bộ so khớp địa chỉ hiện tại.
Các thay đổi chưa commit ở worktree `master` không bị đụng tới.

Thay đổi `package-lock.json` có sẵn được lưu trong stash chuyên biệt
`dd605138129275c345536198a3ab4799bed80dfb`. Nội dung loại bỏ `bcryptjs` và
`@types/bcryptjs` đã có trên mốc mới nên không áp lại patch cũ lên lockfile mới.
Nhánh `backup/optimizeProject-before-master-sync-20261120` giữ HEAD cũ.

## Nội dung triển khai

1. Hết hạn đơn theo batch mặc định 50, thứ tự ổn định, giới hạn thời gian hợp tác,
   chọn đúng trường cần hoàn kho và đếm số CAS thành công thực tế. Lỗi một đơn
   rollback nguyên transaction, báo lỗi batch và cho các đơn còn lại chạy tiếp.
2. Vòng đời job dùng chung cho cron và worker độc lập, hợp đồng có version,
   log thời gian/counter, nhận biết lỗi từng phần, graceful shutdown và tiếp tục
   job tiếp theo khi một job lỗi.
3. Outbox lọc công việc đến hạn trước giới hạn batch; xử lý hết hạn, ngoại lệ
   sender và phục hồi thông báo admin chưa ghi nhận. Lease và operation key giữ
   nguyên; không thay schema hoặc cơ chế enqueue trong transaction nghiệp vụ.
4. Redis quota dùng một Lua command để tăng counter và gắn/sửa TTL. Redis remote
   lỗi sẽ từ chối quota, không chuyển sang counter riêng của từng instance.
   Cache invalidation dùng SCAN/DEL theo batch; REST call có timeout.
5. Endpoint status chỉ đọc và có cron auth; request ID và timing cho cron,
   checkout, wallet payment, SePay webhook. Có log lỗi theo route template và
   query timing opt-in, không ghi SQL/parameters trong các event query mới.
6. GitHub scheduler gọi độc lập cả hai job, bắt buộc secret, giới hạn thời gian
   và retry. Lịch Vercel giữ nguyên, cần xác nhận hạ tầng trước triển khai.

## Môi trường kiểm tra

- Node.js `v26.8.1`, npm `11.19.0`, Next.js `16.3.4`, Prisma `6.4.1`.
- PostgreSQL tạm `18.6`, riêng cho lượt kiểm tra, khởi tạo trong `/tmp` trên
  loopback cổng 55439. Migration được áp trên database trống, không dùng DB thật.
- Redis-compatible smoke chạy trên Valkey `9.1.3` local qua Unix socket. Một HTTP
  bridge local mô phỏng envelope REST để chạy đúng Lua và SCAN của RedisClient;
  không sử dụng credential hoặc endpoint Upstash thật.
- Kiểm tra local không thay thế việc chạy CI trên Node.js 22/PostgreSQL 16 hoặc
  kiểm chứng hạ tầng production. Không có benchmark tải production trong lượt này.

## Kết quả

| Kiểm tra | Kết quả |
|---|---|
| `npm run verify` | PASS, exit 0 |
| Unit test trong verify | 1.179 pass, 0 fail, 0 skip |
| Integration test trong verify | 81 pass, 0 fail, 0 skip |
| TypeScript `tsc --noEmit --incremental false` | PASS |
| ESLint | PASS, 0 error; 648 warning bằng baseline trước tối ưu |
| Architecture boundaries | PASS, 434 module, 1.304 dependency |
| Prisma validate | PASS |
| Schema registry/budget | PASS, 35/35 model khớp registry, hard cap 40 |
| Production build | PASS |
| Offline assistant eval | 100 case PASS, không network |
| Offline commerce eval | 100 case PASS, không network |
| Worker one-shot | PASS, cả hai job hoàn tất, exit 0 |
| Worker watch + SIGTERM | PASS, không bắt đầu job mới sau khi yêu cầu dừng, exit 0 |
| Redis-compatible smoke | PASS, 30 counter đồng thời duy nhất, sửa TTL bị thiếu, xóa 250 cache key qua SCAN, giữ key ngoài pattern |
| Production HTTP smoke | PASS, 7 trường hợp bên dưới |
| `git diff --check` | PASS cho phần tối ưu |

Các cờ `COUPON_DATABASE_TEST=1` và `INVENTORY_DATABASE_TEST=1` đã bật khi chạy
integration suite. Hai test PostgreSQL mới kiểm chứng rollback/CAS/ledger hoàn
kho đúng một lần và query JSON/lease của hai outbox worker cạnh tranh. Fixture
được giới hạn theo ID để không quét nhầm dữ liệu của test chạy đồng thời.

Production HTTP smoke dùng bản `next build`/`next start` local, database smoke
riêng và secret giả:

- Status không auth: 401.
- Status có auth: 200, không có backlog và không trả payload/khách hàng.
- Expire-orders và Telegram outbox có auth: 200, counter hợp lệ.
- Order POST không hợp lệ: 400; wallet pay không auth: 401; SePay webhook thiếu
  chữ ký hợp lệ: 401. Cả ba có request ID và Server-Timing.
- Đã kiểm tra log production còn event API/query và không chứa secret smoke.

Hai CLI reconciliation read-only cũng exit 0 sau khi fixture đã được dọn. Lúc đó
DB có 0 entity cần đối soát; đây chỉ là sanity check, **không** phải bằng chứng
đối soát dữ liệu kinh doanh thực tế. Tính nhất quán khi có dữ liệu được kiểm
chứng bằng integration fixtures ở trên.

Log cục bộ của lượt chạy nằm trong `/tmp/shop-qr-optimizeProject-*`; unit/eval
có sinh lại timestamp báo cáo, các thay đổi báo cáo sinh tự động đó được phục
hồi để diff chỉ chứa nội dung cần duyệt. Không có migration mới.

## Điều kiện vận hành và phần chưa thực hiện

- Cần cấu hình scheduler hoặc triển khai worker sau khi duyệt và merge; thay
  đổi trong worktree không tự kích hoạt scheduler production.
- Giữ grace thanh toán 5 phút. Độ trễ giải phóng tồn kho phụ thuộc grace, lịch
  trigger, thời gian xử lý và độ lớn backlog; chưa cam kết SLO production.
- Đặt `REQUIRE_DISTRIBUTED_REDIS=true` cho môi trường nhiều instance. Những
  caller hiện tại vẫn trả phản hồi rate-limit khi backend quota unavailable;
  chưa đổi hợp đồng HTTP của tất cả route sang 503.
- Delivery Telegram vẫn at-least-once: chết sau khi gửi nhưng trước commit SENT
  có thể dẫn đến gửi lại. Không tuyên bố exactly-once với API bên ngoài.
- Bộ quét JSON malformed có cửa sổ giới hạn, không phải lịch sử audit đầy đủ.
- Chưa tách AI/payment/inventory thành service, chưa thêm queue trả phí, replica,
  index hoặc cache policy chưa có benchmark chứng minh. Các bước này giữ theo
  điều kiện số liệu trong kế hoạch ban đầu.
- Query logging tắt mặc định. Thu log tập trung để tính p95, đo pool saturation,
  webhook lag và query plan trước bước tối ưu dữ liệu tiếp theo.

Hướng dẫn chạy, quan sát và rollback:
[BACKGROUND_OPERATIONS.md](../architecture/BACKGROUND_OPERATIONS.md).
