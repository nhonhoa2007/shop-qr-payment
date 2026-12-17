<div align="center">

# Shop QR Payment

**An electronics storefront with VietQR payments and a workspace for store operations.**

A Vietnamese-language web application connecting product discovery, bank transfer reconciliation, an internal wallet, shipping, and after-sales support.

[![Next.js 16](https://img.shields.io/badge/Next.js-16-000000?style=flat-square&logo=next.js)](package.json)
[![React 19](https://img.shields.io/badge/React-19-149ECA?style=flat-square&logo=react&logoColor=white)](package.json)
[![TypeScript 5](https://img.shields.io/badge/TypeScript-5-3178C6?style=flat-square&logo=typescript&logoColor=white)](package.json)
[![PostgreSQL · Prisma](https://img.shields.io/badge/PostgreSQL-Prisma-4169E1?style=flat-square&logo=postgresql&logoColor=white)](prisma/schema.prisma)

</div>

[Quick start](#quick-start) · [Features](#features) · [Architecture](#architecture-and-stack) · [Configuration](#configuration) · [Deployment](#background-jobs-and-deployment) · [Documentation](#reference-docs)

Shop QR Payment brings the customer and operator sides of an online store into one codebase. Customers browse products, choose variants, compare devices, and pay by bank transfer or wallet. Staff work with orders, shipments, customer conversations, returns, and warranties through a permission-aware admin workspace.

This repository contains the application source, a standalone background worker, and database and maintenance scripts. Start with a local PostgreSQL database; configure external services when you need to exercise their integrations.

## Features

| Area | What is implemented |
| --- | --- |
| **Product discovery** | Search, category filters, variant selection, product comparison, accessory compatibility, wishlist, and a persisted cart. |
| **Payments & wallet** | VietQR payment requests, SePay bank transfer reconciliation, wallet top-ups, wallet checkout, and refund records. |
| **Shipping & inventory** | GHN fee quotes and shipment tracking, stock reservations, an inventory movement ledger, and Serial/IMEI tracking. |
| **Store operations** | Admin dashboard, order and product management, coupons, customer roles, audit logs, returns, and warranty workflows. |
| **Customer support** | Pusher chat and notifications, Telegram order alerts, and an assistant for catalog search, comparison, and product questions. |
| **Identity & access** | Credentials login, Argon2id password hashing, email OTP, and `CUSTOMER`, `STAFF`, and `ADMIN` roles with granular staff permissions. |

### From checkout to fulfillment

```mermaid
flowchart TD
    A[Product and variant] --> B[Checkout and reserve stock]
    B --> C{Payment method}
    C --> D[VietQR bank transfer]
    D --> E[SePay webhook]
    C --> F[Internal wallet]
    E --> G[Paid order]
    F --> G
    G --> H[Fulfillment and GHN shipment]
```

Payment confirmation and shipment creation are separate steps. SePay is the current bank payment integration; the Casso webhook remains for legacy compatibility. Order payment requests expire after 15 minutes, with a further five-minute grace period before automatic cancellation releases reservations. The grace period does not extend the bank transfer deadline.

## Quick start

### Requirements

- **Node.js 22** and npm, matching the version line configured in CI and the worker image. The TypeScript scripts use `--experimental-strip-types` and the alias loader uses `node:module`'s `registerHooks`; use a recent Node.js 22 patch release with these APIs.
- **PostgreSQL** with an empty local development database. CI integration tests use PostgreSQL 16.
- A Git checkout of this repository. Run the commands below from its root in a Bash-compatible shell.

The initial walkthrough covers browsing, cart interactions, and seeded account login. Email delivery, payment confirmation, shipping quotes, and realtime delivery require the corresponding service credentials listed under [Configuration](#configuration).

### 1. Install dependencies

```bash
git clone https://github.com/nhonhoa2007/shop-qr-payment.git
cd shop-qr-payment
npm ci
cp .env.example .env
```

If you already have a checkout, begin with `npm ci` at the repository root. Keep an existing `.env` instead of overwriting it.

### 2. Configure the local environment

Edit `.env` before running database commands:

```dotenv
# Replace the user, password, and database with your local PostgreSQL values.
DATABASE_URL="postgresql://shopqr:local_password@localhost:5432/shopqr?schema=public"
NEXTAUTH_URL="http://localhost:3000"
NEXTAUTH_SECRET="replace-with-a-random-secret"

# Empty values select the in-memory Redis fallback for local development.
UPSTASH_REDIS_REST_URL=""
UPSTASH_REDIS_REST_TOKEN=""
REQUIRE_DISTRIBUTED_REDIS="false"
APP_INSTANCE_COUNT="1"

# Both must be empty to select the offline assistant provider.
AI_API_BASE_URL=""
AI_API_KEY=""

# Disable Telegram delivery until you configure a bot.
TELEGRAM_BOT_TOKEN=""
TELEGRAM_CHAT_ID=""
```

Generate a value for `NEXTAUTH_SECRET` and paste it into `.env`:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

[`.env.example`](.env.example) includes sample values for external services. Replace those values with real credentials before using the associated feature. Setting `AI_PROVIDER="fake"` alone does **not** select the offline provider: the application checks `AI_API_BASE_URL` and `AI_API_KEY`.

### 3. Prepare the database

Apply the checked-in migrations and generate Prisma Client:

```bash
npx prisma migrate deploy
npx prisma generate
```

For a disposable local database, add sample accounts and products, then the electronics catalog:

```bash
node --env-file=.env --experimental-strip-types prisma/seed.ts
node --env-file=.env --experimental-strip-types --import ./scripts/register-alias.mjs prisma/seed-electronics-catalog.ts
```

These commands load `.env` explicitly; the electronics seed also needs the alias loader for its server imports. The base seed writes sample store records and resets seeded account passwords and staff permissions. Use these fixtures only in a development database.

| Role | Email | Password |
| --- | --- | --- |
| Admin | `admin@shop.com` | `admin123` |
| Staff | `staff@shop.com` | `staff123` |
| Customer | `khachhang@gmail.com` | `user123` |

The base seed includes legacy general-store products; the electronics seed adds categories, brands, variants, and data sources. Seed records are synthetic fixtures. The documented catalog target is **40–60 product models**, which is a design target rather than the number guaranteed by a seed run.

### 4. Start and explore

```bash
npm run ops:check -- app
npm run dev
```

The configuration check should report `"status":"PASS"`. It validates configuration shape; it does not test database connectivity or service credentials.

Open [localhost:3000](http://localhost:3000). After seeding, the storefront should display products you can search, open, and add to the cart. Sign in at `/login` with a sample account; the admin and staff accounts can open `/admin`, with staff navigation limited by their permissions.

## Configuration

Use [`.env.example`](.env.example) as the complete variable reference. Configure each integration before testing its end-to-end flow.

| Integration | Configuration | Enables |
| --- | --- | --- |
| **Bank payments** | `BANK_ID`, `BANK_ACCOUNT`, `BANK_NAME`, `SEPAY_WEBHOOK_SECRET` | VietQR generation and authenticated `POST /api/webhooks/sepay` reconciliation. `SEPAY_QR_MEMO_PREFIX` is optional. |
| **Shipping** | `GHN_TOKEN`, `GHN_SHOP_ID`, `GHN_FROM_DISTRICT_ID`, `GHN_FROM_WARD_CODE`, `GHN_WEBHOOK_TOKEN` | Fee quotes, shipment creation, and delivery updates. The example `GHN_API_BASE_URL` uses the development gateway. |
| **Email** | `RESEND_API_KEY`, `EMAIL_FROM` | Registration OTP and password reset email. Seeded verified accounts allow local login without sending OTP. |
| **Realtime** | `PUSHER_APP_ID`, `NEXT_PUBLIC_PUSHER_KEY`, `PUSHER_SECRET`, `NEXT_PUBLIC_PUSHER_CLUSTER` | Chat, notifications, and payment status events. |
| **Redis** | `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Shared cache, rate limits, quotas, and locks. Empty values allow local in-memory behavior. |
| **Telegram** | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `TELEGRAM_WEBHOOK_SECRET` | Bot notifications and inbound webhook authentication. Outgoing delivery uses a persistent outbox. |
| **Media storage** | `R2_*` or `CLOUDINARY_*` | Product image uploads, with R2 preferred, then Cloudinary, then local storage. |
| **AI assistant** | `AI_API_BASE_URL`, `AI_API_KEY`, optional `AI_MODEL_NAME` | An OpenAI-compatible HTTP provider. Leave the endpoint and key empty for the offline fake provider. |

Configure `CASSO_WEBHOOK_SECRET` only when using the legacy `POST /api/webhooks/payment` integration. For production scheduling, also set `CRON_SECRET`.

## Architecture and stack

The application is a modular monolith built with **Next.js 16.3.4**, **React 19.2.8**, **TypeScript 5**, **Tailwind CSS 4**, and **Zustand 5**. PostgreSQL and Prisma 6 persist catalog, identity, commerce, and operations data. Authentication uses NextAuth v4 with credentials and JWT sessions.

```text
src/
├── app/       Next.js pages, layouts, and API route handlers
├── client/    Views, components, hooks, and browser stores
├── server/    Domain modules, controllers, services, and infrastructure
├── shared/    DTOs, types, constants, validation, and money helpers
└── types/     Type augmentations
prisma/        Schema, migrations, seed scripts, and catalog fixtures
scripts/       Worker, evaluations, reconciliation, and maintenance tools
deploy/        Worker Compose and external scheduler configuration
```

- **Layer boundaries:** `npm run arch:check` enforces [dependency rules](.dependency-cruiser.cjs). Client code cannot import server code or Prisma; shared code cannot depend on the client or server layers.
- **Commerce data:** The schema contains **35 Prisma models**. Monetary values use PostgreSQL `BigInt` and decimal strings at API boundaries through [money helpers](src/shared/utils/money.ts).
- **Inventory & concurrency:** Stock reservations and movements use transactional writes and conditional updates. Serial/IMEI tracking supports serialized items; payment handlers deduplicate bank transactions.
- **Background work:** Order expiry, Telegram delivery, and report jobs run through cron endpoints or the standalone worker. The outbox and job engine persist work in `AdminAuditLog` namespaces.

For domain boundaries and a deeper flow map, read [the system design](SYSTEM_DESIGN.md).

<a id="background-jobs-and-deployment"></a>

## Background jobs and deployment

Build and run the web application in production mode with a configured database and integrations:

```bash
npm run build
npm run start
```

Production also needs scheduling for unpaid order expiry, Telegram outbox delivery, and background reports. Choose a scheduling approach for your environment:

| Approach | Repository configuration |
| --- | --- |
| **Vercel Cron** | [`vercel.json`](vercel.json) schedules order expiry and Telegram delivery every minute, and background reports every five minutes. Set `CRON_SECRET` for authenticated calls. |
| **Standalone worker** | [`scripts/process-background-jobs.ts`](scripts/process-background-jobs.ts) runs one cycle or polls using `BACKGROUND_WORKER_INTERVAL_MS` (default: 60 seconds). |
| **Docker worker** | [`Dockerfile.worker`](Dockerfile.worker) and [`deploy/worker.compose.yml`](deploy/worker.compose.yml) define a separate worker process. The Compose profile requires PostgreSQL, shared Redis, and Telegram credentials. |
| **External scheduler** | [`deploy/vercel-external-scheduler.json`](deploy/vercel-external-scheduler.json) disables built-in Vercel schedules; configure your scheduler to call the cron endpoints using `Authorization: Bearer <CRON_SECRET>`. |

To run the standalone worker from the repository root, after configuring `.env`:

```bash
npm run ops:check -- worker
npm run worker:once
# Or keep polling:
npm run worker:start
```

Worker cycles update database records and can send Telegram notifications. For multiple app instances, set `APP_INSTANCE_COUNT` accordingly, configure shared Redis, and set `REQUIRE_DISTRIBUTED_REDIS=true`. Local in-memory state is scoped to a single process.

The additional `/api/cron/purge-conversations` endpoint is present in source but is not scheduled by the default `vercel.json`.

<a id="commands-and-testing"></a>

## Commands and testing

Run development checks from the repository root:

```bash
npm test
npm run lint
npm run arch:check
npm run schema:budget -- --expected=35
```

| Task | Command | Requirements / result |
| --- | --- | --- |
| Production build | `npm run build` | Builds the Next.js application with Webpack. |
| Integration tests | `npm run test:integration` | Use a migrated, disposable PostgreSQL test database via `DATABASE_URL`; tests write fixtures and some skip when a database is unavailable. |
| Full verification | `npm run verify` | Runs unit tests, integration tests, lint, architecture checks, and build, in that order. |
| Assistant evaluation | `npm run eval:assistant` | Offline grounding evaluation. |
| Commerce evaluation | `npm run eval:commerce` | Offline commerce intelligence evaluation. |
| Runtime configuration | `npm run ops:check -- app` | Checks environment shape; use `-- worker` for worker mode. |

The `eval:assistant:online` and `eval:commerce:online` scripts are gated entry points; live provider transport remains disabled in the current harnesses. See [`package.json`](package.json) for all scripts and [the CI workflow](.github/workflows/quality.yml) for its checks and ephemeral database setup.

Read-only ledger checks are available in [`scripts/reconcile-inventory.ts`](scripts/reconcile-inventory.ts) and [`scripts/reconcile-money.ts`](scripts/reconcile-money.ts).

## Reference docs

| Reference | Use it for |
| --- | --- |
| [System design](SYSTEM_DESIGN.md) | Architecture, domain boundaries, and core flows; Vietnamese. |
| [Business walkthrough](docs/BAO_CAO_SHOP_QR_PAYMENT.md) | Detailed business rules and source navigation; Vietnamese. |
| [Prisma schema](prisma/schema.prisma) | Models, relations, and persisted state. |
| [Environment example](.env.example) | Configuration variables and integration defaults. |
| [Dependency rules](.dependency-cruiser.cjs) | Enforced source layer boundaries. |
| [Quality workflow](.github/workflows/quality.yml) | CI validation and integration database setup. |
