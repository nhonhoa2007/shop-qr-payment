# Review tổng thể tối ưu — 2026-11-20

## Kết luận và phạm vi

Đã hoàn thiện phần code và công cụ kiểm chứng có thể làm trong repo theo kế
hoạch. Review bao phủ nền tảng `29290f6` và toàn bộ diff hoàn thiện sau đó:
worker/queue, transaction, auth, retry API/UI, metrics/pool/quota, catalog,
dashboard, cursor/cache, scheduler, CI và artifact triển khai.

Không còn lỗi chặn merge **đã phát hiện trong phạm vi review và fixture local**
sau khi sửa và chạy regression. Đây là review mã và kiểm thử, không phải cam
kết không có lỗi, pentest production hoặc xác nhận SLO thực tế. Merge/deploy
vẫn chờ chủ dự án duyệt. Trong quá trình hoàn thiện, master có thêm commit tài
liệu `4f69d24`; commit này được đồng bộ riêng vào worktree để không bỏ sót tài
liệu của chủ dự án.

## Các vấn đề phát hiện và đã xử lý

| ID | Vấn đề | Sửa / bằng chứng |
|---|---|---|
| R1 | Enqueue trùng rồi catch P2002/query tiếp trong PostgreSQL transaction đã abort | createMany/skipDuplicates; integration chạy hai parent transaction đồng thời và kiểm tra rollback parent |
| R2 | Lease/retry còn gắn riêng Telegram, malformed row sau terminal history có thể bị bỏ quên | Engine chung; persisted validation cursor có CAS/generation; Telegram và report dùng cùng engine; null/unknown/inconsistent lease được quarantine |
| R3 | JWT giữ role ADMIN cũ khi tài khoản hạ quyền/khóa | Refresh identity/permission từ DB và active-operator guard; production smoke dùng JWT cũ sau demotion/block |
| R4 | Retry job có thể ghi đè trạng thái mới hoặc phát sinh nhiều yêu cầu | Revision hash + CAS + audit trong transaction; replay idempotent; chỉ FAILED hợp lệ, Telegram có xác nhận gửi trùng |
| R5 | Catalog sort giá chỉ đúng trong từng trang; rating tải toàn bộ review | Effective SKU price trong SQL trước LIMIT; COUNT/AVG tại DB; integration cross-page, price bounds và literal input |
| R6 | Aggregate thời gian có thể sai ngày khi parameter timestamptz so với timestamp | UTC conversion rõ ràng; giữ weights số đơn/khách; test UTC, Việt Nam và America/New_York, so sánh output dashboard baseline |
| R7 | Danh sách admin tải mọi đơn và filter chỉ trong client | Cursor `(createdAt,id)`, global server filters và page limit; test tie/new insert/no duplicates; UI server pagination |
| R8 | Fill cache cũ có thể ghi sau invalidation; query key có delimiter collision | Generation + atomic CAS cache write + canonical hashed key; test race và namespace isolation |
| R9 | Product projection và detail DTO dùng chung cache shape; source đã revoke có thể còn ở cache khi invalidation lỗi | Tách namespace/key, revision/source fingerprint, DB revalidation; integration giả lập lỗi bump sau commit và kiểm tra cả DTO/projection/evidence |
| R10 | Quota Redis HTTP/AI có thể fail-open hoặc settle/release nhiều lần | Lua atomic quota/TTL/lease, shared hash slot, HTTP 503 khi backend unavailable; 30 request đồng thời, concurrent AI global cap và idempotent token settlement |
| R11 | Metrics có thể đếm trùng sau mất phản hồi hoặc tách state giữa Next.js bundles | Deduplicated batch marker + shared process registry; REST bridge đóng kết nối sau commit; production smoke xác nhận API khác nhau cùng có số liệu |
| R12 | Products all=true có thể trả inactive data không có operator; public list không giới hạn | Active permission guard cho all=true, inactive-by-ID 404, public page mặc định 48; production test guest/staff/admin |
| R13 | Geocoding timeout timer còn sống sau fetch exception | AbortSignal.timeout thay timer thủ công; regression provider failure/no negative cache |
| R14 | Worker production phụ thuộc alias hook trong tests; thiếu runtime readiness/pool budget | Resolver chuyển sang scripts, worker chạy được ở layout không có tests; pool config, ops:check, Compose validation và CI image gate |

Các vấn đề có nguồn gốc cả ở baseline lẫn trong quá trình triển khai mới. Các
bản sửa nhỏ phát hiện trong review được đưa vào cùng diff cuối, không trình bày
chúng như lỗ hổng đã khai thác trên hệ thống thật.

## Mốc được kiểm tra

- Implementation: `6959113`.
- Đồng bộ tài liệu mới từ master: `d197455`, chứa `master` tại `4f69d24`.
- Sau đồng bộ đã chạy lại verify, schema, TypeScript và production smoke;
  báo cáo này và acceptance JSON là cập nhật tài liệu sau lượt xác nhận cuối.

## Kết quả kiểm tra

- Node.js **22.23.5**, tải từ nodejs.org và đối chiếu SHA256, không thay Node hệ thống.
- `npm run verify`: **PASS** — **1.211 unit**, **93 integration**, **0 fail, 0 skip**;
  lint **0 lỗi, 648 warning bằng baseline**; architecture **465 module / 1.427 dependency**;
  production webpack build và TypeScript PASS.
- Prisma validate và schema budget PASS: **35 model**, khớp registry, không migration.
- Bật `COUPON_DATABASE_TEST=1`, `INVENTORY_DATABASE_TEST=1`; PostgreSQL **18.6**
  riêng trong `/tmp`, không dùng DB/dev data có sẵn. PostgreSQL 16 của CI chưa
  chạy tại máy local; các gate CI được giữ và mở rộng.
- Offline assistant **100 case PASS**, commerce **100 case PASS**, không gọi LLM thật.
- Redis-compatible Valkey local: Lua/REST envelope, quota concurrency, TTL repair,
  SCAN 250 key, versioned invalidation, distributed histogram, deduplicated flush,
  pool snapshot và AI reserve/settle/release PASS.
- Production `next start`: HTML trang operations, guest/staff/customer/admin,
  cursor, report, retry/audit, old JWT revocation, metrics và public catalog PASS.
- Worker 3 job + report persisted + SIGTERM PASS; runtime layout không có tests PASS.
- Compose config PASS. Docker image **chưa build local**, vì không có Docker daemon;
  workflow CI thêm worker-image-gate để build mà không publish trước rollout.

Chi tiết: [production smoke](optimization-production-smoke.json),
[worker smoke](optimization-worker-smoke.json).

## Benchmark và tải local

Fixture: **5.000 sản phẩm**, **3.334 variant**, **30.000 đơn**, **30.000 review**;
Node 22, pool 5, mỗi biến thể 3 warm-up + 20 sample, clear cache trước sample.

| Truy vấn | p95 trước | p95 sau | Giảm |
|---|---:|---:|---:|
| Storefront trang đầu | 25.65 ms | 7.20 ms | 71.9% |
| Catalog mới nhất | 20.38 ms | 6.34 ms | 68.9% |
| Catalog giá tăng dần | 5.35 ms | 4.09 ms | 23.5% |
| Trang đầu đơn admin | 702.63 ms | 3.51 ms | 99.5% |
| Dashboard 30 ngày | 114.16 ms | 25.85 ms | 77.4% |

Trước/sau đều dùng cùng DB, runtime và pool. Danh sách đơn trước tải tất cả
30.000 row, sau chỉ lấy trang 50; đây là thay đổi pagination có chủ đích.
Baseline price sort có lỗi toàn cục; kiểm tra tính đúng được làm riêng trước
khi so tốc độ. Đã so sánh output mặc định storefront và toàn bộ revenue/customer
buckets để tránh tối ưu bằng cách làm sai dữ liệu.

Mixed service load 80 lượt/mức concurrency 1/5/10: **0 lỗi**, pool giữ 5 kết nối,
không còn query chờ khi kết thúc. p95 lần lượt khoảng **5,1 / 11,5 / 16,8 ms**.
Đây là load in-process có cache, không phải HTTP throughput hay production SLO.

Hai index experiment không chứng minh lợi ích đủ lớn/ổn định để thêm migration.
Đã chọn aggregate join/projection và SQL batching thay vì bổ sung index theo
phỏng đoán. Xem [benchmark](optimization-benchmark.json), [load](optimization-load.json),
[index giá](optimization-index-experiment.json),
[index outbox](optimization-outbox-index-experiment.json).

## Giới hạn và việc sau khi duyệt

1. Chưa merge ngược master, push hay triển khai production. Cần cấu hình secret,
   profile scheduler và budget pool theo số instance thực.
2. Docker image cần gate CI build pass; local đã validate Compose và chạy worker
   runtime không có tests nhưng không coi đó là image-build verification.
3. Production smoke là HTTP/SSR, chưa kiểm tra tương tác bằng browser thật.
4. Metrics p95 là cận trên histogram; cửa sổ theo bucket giờ, flush cuối có thể
   mất khi process bị kill đột ngột. Không dùng metrics để tính tiền hoặc ledger.
5. Pool snapshots có TTL 3 phút, giới hạn 128 process; app scale lớn hơn cần
   bộ thu telemetry chuyên dụng và đánh giá cardinality/cost thực tế.
6. Telegram vẫn at-least-once, có khả năng gửi trùng sau provider acceptance/
   process crash. Report aggregate dùng nhiều truy vấn đọc, không phải financial
   reconciliation có snapshot isolation.
7. Benchmark/load là fixture local. Cần đo pool wait/webhook lag/p95 thật để
   hiệu chỉnh OPS_* và quyết định replica/service extraction. Chưa có bằng chứng
   cần tách AI/payment/inventory, nên giữ chúng trong monolith như plan điều kiện.
8. Prisma metrics là preview feature của version đang khóa trong lockfile;
   giữ gate generate/type/integration khi nâng Prisma.

Hướng dẫn rollout và rollback: [OPTIMIZATION_IMPLEMENTATION.md](../architecture/OPTIMIZATION_IMPLEMENTATION.md).
