# Demo scripts

One script per distributed-systems property. Each prints what it does, runs against the normal stack
(`pnpm stack:up`, sweeper ON) and ends with `PASS <name>: ...` or `FAIL <name>: ...` (exit code 1).
Needs `curl`, `jq`, `docker`.

```bash
pnpm stack:up                       # once
for s in scripts/demo/*.sh; do bash "$s" || break; done
```

`lib.sh` holds the shared helpers (not a demo). The first script creates one demo Provider (slug `demo...`, a
`PAY_UPFRONT` service, open every day 09:00-17:00) and one Consumer, caches them in `/tmp/rd-demo` (sign-ups are
rate limited to 10/hour/IP) and every other script reuses them. Each run picks a random free slot in the next 40 days.

## Order for the presentation

| # | Script | Shows | Takes |
|---|---|---|---|
| 1 | `happy-path.sh` | saga end to end: hold -> checkout -> pay -> confirmed; the events of one booking by `correlationId`; notifications | ~10 s |
| 2 | `race.sh` | 10 parallel bookings of one slot -> one `201`, nine `409 SLOT_UNAVAILABLE` | ~5 s (+61 s if the gateway booking rate window is not clean) |
| 3 | `payment-down.sh` | payment stopped: hold still works, `reservation.held` waits in `payment.events`, catch-up after restart, paid -> `CONFIRMED` | ~25 s |
| 4 | `catalog-down.sh` | catalog stopped: slots and booking fail fast (`503 UPSTREAM_UNAVAILABLE` with a stopped container, `504 UPSTREAM_TIMEOUT` after 2 s if catalog hangs), readiness `503 catalog: down`, recovery | ~30 s |
| 5 | `duplicate-message.sh` | the same `payment.succeeded` envelope published again: counts before = after | ~15 s |
| 6 | `poison.sh` | invalid envelope -> `notification.events.dlq` after one delivery, no retries | ~5 s |
| 7 | `expire.sh` | hold of 1 minute expires: `EXPIRED`, payment `CANCELLED`, slot free again | ~1-2.5 min |
| 8 | `late-payment.sh` | pay after expiry: `payment.refunded {LATE_PAYMENT}`, ledger `SUCCEEDED` + `REFUNDED`, `provider_refund` `SUCCEEDED`, reservation stays `EXPIRED` | ~1-2.5 min |
| 9 | `webhook-retry.sh` | payment stopped while MockPay's webhook is sent: failing delivery attempts, retry succeeds after the restart, `CONFIRMED` | ~40 s |
| 10 | `webhook-duplicate.sh` | the same webhook twice plus a stale `checkout.failed` after the success: payment logs `duplicate` / `ignored`, one ledger row | ~15 s |

Payment goes through **MockPay**, a separate provider service (http://localhost:3060, started by `pnpm stack:up`).
The scripts pay through its demo API (`POST /demo/sessions/:id/pay`, card `4242 4242 4242 4242`; the form takes the
same card, `4000 0000 0000 0002` is declined). The payment is created on `reservation.held` and the checkout url about
a second later, so the scripts wait for `checkoutUrl` before paying. **MockPay dashboard:** http://localhost:3060/dashboard
(sessions, webhook deliveries with every attempt, refunds; refreshes every 2 s): keep it open while running 3, 8, 9, 10.

For a live talk run 7 and 8 in the background first (they wait for the per-minute sweeper), show 1-6 meanwhile.
They both change the Provider's hold length to 1 minute and set it back to 15 at the end, so do not run them at the
same time as each other.

Scripts 9 and 10 do not need the sweeper; 9 stops `payment` like 3 (and starts it again on exit).

Useful screens while presenting: MockPay dashboard http://localhost:3060/dashboard, RabbitMQ UI http://127.0.0.1:15672 (rd/rd), `docker compose -p rd logs -f notification`,
`scripts/smoke.sh` (the all-in-one check).

## Expected output (shortened)

- `happy-path`: outbox event list `reservation.held`, `payment.succeeded`, `reservation.confirmed` with one
  `correlationId`; three notification rows; the notification log lines carry the same `correlationId`.
- `race`: `1 201 / 9 409`.
- `payment-down`: `payment.events: 0 -> 1 message(s) waiting`, payment endpoint `503` while down, payment `PENDING`
  after restart, `CONFIRMED` after paying.
- `catalog-down`: slots and booking `503 UPSTREAM_UNAVAILABLE` in 0.0 s (connection refused), `/api/health/ready` `503` with `catalog: down...`.
- `duplicate-message`: five counters identical before and after.
- `poison`: DLQ `0 -> 1`, `x-death reason: rejected, count 1`; the script purges its own message afterwards
  (`DEMO_KEEP_DLQ=1` keeps it for the slides).
- `expire`: second booking of the held slot `409`, then `EXPIRED`, payment `CANCELLED`, slot books again.
- `webhook-retry`: two or more failing attempts (`error=...` / no status), then the delivery `delivered` with a `200`
  after `payment` is back; reservation `CONFIRMED`, payment `SUCCEEDED`.
- `webhook-duplicate`: three delivered webhooks (success, same success, stale failure); payment log lines
  `... duplicate: already processed` and `... ignored: payment ... is SUCCEEDED`; ledger one `SUCCEEDED`, one
  `payment.succeeded`, no `payment.failed`.
- `late-payment`: ledger rows `PENDING`, `SUCCEEDED`, `REFUNDED`; payment `CANCELLED` (or `REFUNDED` when the webhook
  wins the race: both accepted, the script prints which happened).

## Reset between runs

Nothing is required: every run uses fresh slots and idempotency keys. To start from a clean slate:

- `rm -rf /tmp/rd-demo` creates a new demo Provider and Consumer on the next run (uses 2 of the 10 sign-ups/hour).
- Scripts that stop a service (`payment-down`, `webhook-retry`, `catalog-down`) start it again on exit, also on failure. If a run was
  killed: `docker start rd-payment-1 rd-catalog-1`.
- A leftover poison message: `scripts/dlq.sh purge notification`.
- Hold length stuck at 1 minute after an aborted `expire`/`late-payment`: any other script sets it back to 15.
- Rate limits: the gateway allows 10 booking requests/min per actor (`race.sh` waits for a clean window) and auth
  5 sign-ins/min; the scripts reuse cookies instead of signing in again.

Environment overrides: `BASE` (gateway, default `http://localhost:3000`), `DEMO_STATE`, `COMPOSE_PROJECT` (default
`rd`), `RMQ_URL`, `DEMO_ORIGIN`.
