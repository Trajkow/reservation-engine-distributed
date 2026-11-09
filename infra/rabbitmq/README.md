# RabbitMQ

Management UI: http://localhost:15672 (`rd` / `rd`). AMQP: `amqp://rd:rd@localhost:5672`.
Topology is preloaded from `definitions.json` via `rabbitmq.conf`. Uses the core `load_definitions` key: the older `management.load_definitions` hangs at boot in
RabbitMQ 4 (stuck on "Importing concurrently 1 users").
Definitions load only on a node's first boot with an empty volume; to change topology on an existing volume, import
the file in the UI (Overview > Import definitions) or via `POST /api/definitions`.

## Exchanges
`reservation.events` (topic), `reservation.events.dlx` (topic), `reservation.events.retry` (topic), all durable.

## Bindings of `reservation.events`

| Routing key | Queue |
|---|---|
| `payment.succeeded`, `payment.failed` | `reservation.events` |
| `reservation.held`, `reservation.expired`, `reservation.cancelled`, `payment.refund_requested` | `payment.events` |
| `#` | `notification.events` |
| (none yet) | `catalog.events` |

Reservation is bound to exactly `payment.succeeded` and `payment.failed` (not `payment.*`), so it never receives
`payment.refund_requested` or `payment.refunded`.

## Retry and dead-letter flow (per consumer service `svc`)

```
publisher -> reservation.events --key--> svc.events (x-dead-letter-exchange=reservation.events.dlx,
                                           |          x-dead-letter-routing-key=svc.dead)
                                           v
                                        consumer
        handler fails (attempt < 3)                handler fails (attempt 3) / reject
                  |                                         |
 republish with per-message TTL (1s, 5s, 25s)               v
 to reservation.events.retry, key svc.retry        reservation.events.dlx --svc.dead--> svc.events.dlq
                  |
                  v
          svc.events.retry (no consumers; x-dead-letter-exchange="" ,
                  |          x-dead-letter-routing-key=svc.events)
        TTL expires -> default exchange -> svc.events   (only this service gets it back)
```

The consumer sets the message `expiration` (TTL) per attempt when republishing to the retry exchange. The retry queue
dead-letters through the default exchange straight into the service's own queue, so other subscribers never see the
retry.

## Dead letters

`scripts/dlq.sh list|replay|purge <svc>` (curl + jq over the management API). Replay republishes the message to
`reservation.events` with its original routing key and a reset `x-attempt`, so it gets the full 3 retries again.
