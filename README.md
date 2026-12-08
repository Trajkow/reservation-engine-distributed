# Reservation Engine Distributed

An online booking platform built as a **distributed system**. Providers (salons, clinics, studios, trainers) publish
services and working hours; clients see free slots, book, pay by card and get notified. Under the hood it is eight
independent services that talk over **gRPC** and **RabbitMQ**, each with its own database.

It started as a NestJS monolith (`reservation-engine`) and was split into services for the
*Distributed Systems* course. Author: Глигорчо Трајков.

**What it shows**

- **A transaction across services (saga):** hold the slot → pay → confirm. If payment fails or the hold expires, the
  slot is released; a late payment is refunded automatically.
- **No double booking:** 10 clients booking the same slot at the same moment → exactly one wins (a Postgres exclusion
  constraint).
- **No lost or duplicated messages:** transactional outbox, idempotent consumers, retry queues and a dead-letter queue.
- **Failure handling:** 2 s deadlines on every call, clear `503`/`504` errors, queued work catches up after a service
  restarts, signed payment webhooks retried with backoff.
- **Scaling:** `reservation` runs as 2 replicas with client-side load balancing; the gateway rate-limits clients.

## Architecture

```
  Browser ──► web (Next.js) ──REST──► gateway ──gRPC──┬──► auth
                                                      ├──► catalog ◄──gRPC── reservation (×2)
                                                      ├──► reservation
                                                      └──► payment ◄──HTTP + signed webhooks──► mockpay
                       reservation, payment, notification ◄──► RabbitMQ (events: reservation.events)
                       PostgreSQL: one database and one DB user per service, no cross-service queries
```

| Service | Does | Ports (HTTP / gRPC) |
|---|---|---|
| `web` | Next.js UI for providers and clients; talks only to the gateway | 3001 |
| `gateway` | Single entry point: sessions, rate limits, REST → gRPC, error mapping | 3000 |
| `auth` | Sign-up, sign-in, sessions, roles (Better Auth) | 3010 / 50051 |
| `catalog` | Providers, services, schedules, exceptions, booking rules, fees | 3020 / 50052 |
| `reservation` | Free slots, holds, confirm, cancel, expiry sweeper; 2 replicas | internal / 50053 |
| `payment` | Payments, ledger, checkout and refund workers, provider webhooks | 3040 / 50054 |
| `notification` | Consumes events and records notifications | 3050 |
| `mockpay` | Simulated external payment provider: card form, signed webhooks, dashboard | 3060 |
| Postgres / RabbitMQ | Databases / message broker | 5433 / 5672, UI 15672 |

The full design is in Macedonian: [docs/architecture/arhitektura.md](docs/architecture/arhitektura.md) (diagrams,
sequence flows, data model, trade-offs). The events are listed in
[docs/architecture/event-catalog.md](docs/architecture/event-catalog.md).

## Tech stack

TypeScript (ESM), NestJS, Next.js, PostgreSQL 16 + Prisma, gRPC + Protobuf, RabbitMQ 4, Better Auth, zod,
Vitest + Playwright, oxlint, pnpm workspaces, Docker Compose.

## Quick start

Prerequisites: **Node 24** (`nvm use`), **pnpm** (`corepack enable pnpm`), **Docker** with Compose. The demo scripts
also need `curl` and `jq`.

```bash
pnpm install
pnpm stack:up          # builds and starts everything; first time 5 to 10 minutes
```

Then open:

| What | URL |
|---|---|
| The app | http://localhost:3001 |
| API health | http://localhost:3000/api/health/ready |
| MockPay dashboard (sessions, webhooks, refunds) | http://localhost:3060/dashboard |
| RabbitMQ UI (`rd` / `rd`) | http://localhost:15672 |

Sign up as a provider, add a service and working hours, then sign up as a client in another browser and book.
For "pay upfront" services, pay on the MockPay form with test cards:

| Card | Result |
|---|---|
| `4242 4242 4242 4242` | paid |
| `4000 0000 0000 0077` | paid, slowly |
| `4000 0000 0000 0002` | declined |
| `4000 0000 0000 9995` | insufficient funds |

Any future expiry date and any CVC work. No real money moves.

```bash
pnpm stack:logs        # follow the logs
pnpm stack:down        # stop, keeps the data
```

## Security note

Every password, API key and secret in `.env.compose`, `.env.example` and `infra/` is a local development value. The
Compose stack publishes its ports on all interfaces and is meant for local demos only, never for a public server.

## Demos

One script per distributed-systems property; each ends with `PASS` or `FAIL`.

```bash
scripts/smoke.sh http://localhost:3000                   # all-in-one check, ends with SMOKE OK
for s in scripts/demo/*.sh; do bash "$s" || break; done   # all 10 demos
```

| Script | Shows |
|---|---|
| `happy-path.sh` | the saga end to end, events of one booking linked by `correlationId` |
| `race.sh` | 10 parallel bookings of one slot → one `201`, nine `409` |
| `payment-down.sh` | payment stopped: booking still works, events wait in the queue, catch-up after restart |
| `catalog-down.sh` | catalog stopped or hanging: fast `503` / `504`, recovery |
| `duplicate-message.sh` | the same event delivered twice is processed once |
| `poison.sh` | an invalid message goes to the dead-letter queue |
| `expire.sh` | an unpaid hold expires and the slot is free again |
| `late-payment.sh` | payment after expiry is refunded automatically |
| `webhook-retry.sh` | MockPay retries a webhook until payment is back |
| `webhook-duplicate.sh` | duplicate and out-of-order webhooks are ignored safely |

Details and expected output: [scripts/demo/README.md](scripts/demo/README.md). The step-by-step presentation script
(Macedonian): [docs/presentation/demo-runbook.md](docs/presentation/demo-runbook.md).

## Development

```bash
pnpm build && pnpm lint && pnpm test             # everything, unit tests
pnpm infra:up                                    # only Postgres + RabbitMQ, for running services with `pnpm dev`
pnpm --filter @rd/payment test:e2e               # one service's e2e tests (needs infra:up)
pnpm --filter @rd/payment test:db                # SQL tests: RLS, grants, constraints
pnpm stack:e2e && pnpm --filter @rd/web test:e2e # browser tests (Playwright) against the stack
pnpm bench && pnpm bench:latency                 # JSON vs Protobuf size, gRPC latency
```

Each service has `test`, `test:e2e` and (where it owns a database) `test:db` and `db:migrate`. Inspect or replay
dead-lettered messages with `scripts/dlq.sh`.

## Repository layout

```
apps/        auth, catalog, reservation, payment, notification, gateway, web, mockpay
packages/    proto (gRPC contracts), contracts (event schemas, zod), service-kit (outbox, consumers, gRPC, logging)
infra/       docker-compose.yml, Postgres roles and databases, RabbitMQ topology
scripts/     smoke test, demos, DLQ tool, benchmarks
docs/        architecture (Macedonian), presentation, course submissions, plans per phase
```

## Project status

| Tag | Milestone |
|---|---|
| `v0.3-demo` | Services, gateway, web and the saga working end to end |
| `v0.4-reliability` | Retries, DLQ, replicas, notification service, demo scripts |
| `v1.0` | Final architecture document, presentation, runbook |
| `v1.1-mockpay` | MockPay as a separate payment provider with signed webhooks and refund workers |

Planned, not built: Stripe test mode as a second provider, database
replication on separate disks and multi-region deployment.

## License

MIT, see [LICENSE](LICENSE).
