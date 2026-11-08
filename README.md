# Reservation Engine Distributed

A NestJS reservation monolith ported into a distributed system (gateway, auth, catalog, reservation, payment,
notification) with gRPC, RabbitMQ events and one Postgres database per service. See [docs/plan.md](docs/plan.md).

## Prerequisites
Node 24 (`nvm use`), pnpm (`corepack enable pnpm`), Docker with Compose.

## Getting started
```bash
pnpm install
pnpm build && pnpm lint && pnpm test
pnpm infra:up      # Postgres (localhost:5433) + RabbitMQ
pnpm infra:ps
pnpm infra:down    # stops containers, keeps data
```

- RabbitMQ UI: http://localhost:15672 (`rd` / `rd`), AMQP `amqp://rd:rd@localhost:5672`
- Postgres: `postgresql://<svc>_app:<svc>_app@localhost:5433/<svc>_db`

## Docs
Plans per phase: [docs/plans/README.md](docs/plans/README.md). Infra details: `infra/postgres/README.md`,
`infra/rabbitmq/README.md`.
