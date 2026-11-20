# Background operations

Implementation guide: [OPTIMIZATION_IMPLEMENTATION.md](OPTIMIZATION_IMPLEMENTATION.md).

The initial `29290f6` foundation is now extended with a shared durable engine,
admin inspection/retry, a persisted analytics report job, distributed metrics,
pool snapshots, query/cache improvements and deployment profiles. The current
behavior and validation limits are documented in the guide above.

Quick commands:

```sh
npm run ops:check -- worker
npm run worker:once
npm run worker:start
```

Choose one primary scheduler. The Vercel profile uses minute-level schedules and
requires a supporting plan; `deploy/vercel-external-scheduler.json` selects
external scheduling. GitHub triggers all three processors every five minutes.
The existing payment grace is still five minutes. Production SLOs require
measured traffic and operator configuration after review.

Telegram delivery remains at least once: a crash after provider acceptance but
before database completion can cause a later delivery to repeat. The admin retry
flow requires acknowledgment of this risk.
