# Background operations and scaling foundations

## Scope

This change keeps the modular monolith and the existing 35-model schema. Order,
payment-request, inventory-ledger and coupon changes remain in their original
PostgreSQL transaction. No microservice, replica, managed queue or paid service
is provisioned by this change.

## Running work

Use one scheduling mechanism as the primary trigger:

- **Independent process:** `npm run worker:start`, with `DATABASE_URL` and the
  existing Telegram/Pusher configuration. The default delay between completed
  cycles is 60 seconds (`BACKGROUND_WORKER_INTERVAL_MS`). Jobs run sequentially;
  one failed job does not stop the next. SIGINT/SIGTERM waits for current work
  and prevents another job from starting. `npm run worker:once` performs a single
  pass and exits nonzero if a job fails. This process needs Node.js 22+ and the
  repository's alias-registration file; deploy the whole repository, not only `src`.
- **HTTP scheduler:** authenticated POSTs to `/api/cron/expire-orders` and
  `/api/cron/process-telegram-outbox`. The GitHub workflow now schedules both
  every five minutes, requires both secrets and bounds/retries requests. Scheduler
  delivery can be delayed; this is not a strict latency guarantee.
- **Existing Vercel configuration:** unchanged cadence: daily expiry fallback
  and minute outbox processing. Confirm support on the actual deployment plan
  before relying on these schedules. The daily expiry schedule alone cannot
  meet a five-minute release target. No deployment plan is assumed here.

Use `Authorization: Bearer <CRON_SECRET>`; avoid credentials in URLs. `master`
needs the workflow change and repository secrets before its scheduler is active.
This optimization branch has not been merged or deployed.

## Bounded expiry

Each expiry pass selects at most 51 candidate rows, processes at most 50 and
reports `hasMore`. Internal callers can choose 1–200 rows. A 20-second cooperative
budget stops starting more transactions; an in-flight transaction finishes or
uses its existing database timeout. Each later tick resumes the oldest backlog.
The existing five-minute payment grace is preserved. A five-minute scheduler
therefore adds scheduler delay **after expiry plus the payment grace**.

Reports distinguish scanned, expired, CAS-skipped, failed and expired top-up
counts. A failed order transaction rolls back and remains eligible for retry;
other candidates still run. HTTP/one-shot worker report a failed batch as an
error. Successful/paid orders cannot release stock again because the database
CAS and inventory operation key remain in place. An accumulation of failed
oldest rows needs operator investigation; this change does not invent an
automatic data repair policy.

## Telegram outbox

The existing version-1 document, operation key and lease remain authoritative.
Candidate queries filter due retries/stale leases **before** applying a batch
limit. Expired deliveries fail without sending, thrown sender errors become
retries, and failed rows with an unrecorded admin alert are eligible for alert
recovery. A small bounded validation window is retained for malformed documents;
this is not a complete historical audit of every stored JSON document.

Delivery is **at least once**. If Telegram accepts a message and the process dies
before persisting `SENT`, a later lease recovery can send it again. Database
leases prevent concurrent claims while valid; they cannot make an external send
and database commit atomic. Keep handlers idempotent where the provider allows.

## Redis

Quota increments and TTL assignment use a single Lua command, including repair
of a pre-existing counter without TTL. Remote errors deny the quota check rather
than switching each instance to its own local counter. Existing callers return
their existing rate-limit response (typically HTTP 429); `source: UNAVAILABLE`
distinguishes infrastructure failure internally. A dedicated HTTP 503 contract
would require a separately reviewed API change.

Set `REQUIRE_DISTRIBUTED_REDIS=true` for production with multiple instances;
missing remote configuration will then deny distributed quota checks. Local and
offline development may leave it false. Cache operations remain best effort.
Remote invalidation uses cursor SCAN and bounded DEL batches instead of KEYS.
Redis REST calls have a five-second timeout. Existing lock consumers are not
converted into a new generic Redis lock protocol.

## Observability and acceptance

Authenticated GET `/api/cron/background-job-status` returns aggregate backlog,
oldest expired-order lag after grace, active/failed outbox counts and Redis
configuration flags. Active outbox age includes scheduled retries and valid
leases; do not interpret it as exact due-work lag. No customer/payload data is
returned. Successful cron responses include generated `X-Request-ID`,
`Server-Timing` and `Cache-Control: no-store` headers.

`background_job` JSON events contain a job name, contract version, duration,
status and numeric counters. The Next.js request-error hook records route
**templates**, methods and route types. Opt-in `DB_QUERY_METRICS_ENABLED=true`
records database duration/target without SQL or parameters. Query logging is off
by default; account for log volume when enabling it. Production builds retain
info/warn/error logs so operational events are not compiled away.

Collect these logs centrally across instances. Compute p95 from collected API
and database samples; process-local counters are not a distributed dashboard.
API request events and timing headers cover order creation, wallet payment and
SePay webhooks as well as cron jobs. Other storefront routes are not instrumented
by this change. The webhook wrapper forwards the original request/body stream.
Baseline production traffic, pool saturation, webhook lag and query plans before
adding indexes, cache policies or read replicas. The existing order-expiry
composite index remains in use; no unmeasured schema indexes are added here.

Split the worker deployment first if it needs independent scaling. Split AI,
notification or shipping only when deployment/load measurements justify it.
Payment/inventory service extraction remains conditional on a reviewed data
ownership and consistency design.

## Review and rollback

Review the sync commit separately from optimization changes. Keep this branch
isolated until unit/integration/static/build checks pass and the owner approves.
There is no database migration in this change. To roll back the optimization,
revert its commit and use the pre-existing cron controllers/schedules; do not
reset payment, inventory or audit data. Stop the independent worker if returning
to a cron-only deployment.
