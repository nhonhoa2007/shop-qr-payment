# Optimization completion checklist

Worktree: `nhonhoa2007/optimizeProject`. Baseline `29290f6`; merge to master only
after owner review. Latest documentation from master is incorporated separately.

- [x] Shared durable lifecycle used by Telegram and a second persisted job type.
- [x] Versioned payload validation, idempotent enqueue, lease recovery, retry, expiry.
- [x] Admin-only cursor listing, result inspection and audited/CAS manual retry.
- [x] Operational dashboard with bounded metrics, backlog and alert thresholds.
- [x] Cross-instance metrics storage and actual Prisma pool/webhook-lag visibility.
- [x] Catalog/dashboard/order-list benchmarks on a disposable database.
- [x] Query/projection/cache improvements justified by measurements; index experiments retained and unneeded indexes rejected.
- [x] Stable cursor pagination for admin orders with server-side filtering.
- [x] Worker deployment artifacts and production configuration validation.
- [x] Node 22 unit/integration/build/static/schema and production HTTP/worker/Redis-compatible smoke checks.
- [x] Overall review, fixes and verification report at `docs/verification/optimization-review.md`.

External rollout gates (not reported as completed local work):

- [ ] CI worker-image build; local Docker daemon is unavailable.
- [ ] Owner review/approval before merging optimization commits to master.
- [ ] Production secret/scheduler/pool configuration and deployment.
- [ ] Production observation, calibrated thresholds and a decision on further service/replica extraction.

Local performance results are synthetic fixture measurements, not production
SLOs. See the review report for PostgreSQL/runtime/browser/telemetry limits.
