#!/usr/bin/env bash
# Demo 3: payment is down. Booking still works (hold created); reservation.held waits in the payment.events queue;
# when payment is back it catches up and the payment completes the booking.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

demo_accounts
set_hold_minutes 15
restart_on_exit payment
wait_booking_window

step "stop the payment service"
docker stop "$PROJECT-payment-1" >/dev/null
say "payment.events depth now: $(queue_depth payment.events)"

step "book while payment is down"
SLOT="$(pick_slot)"
BEFORE="$(queue_depth payment.events)"
RES="$(book_ok "$SLOT")"
say "reservation $RES created, status $(reservation_status "$RES") (the hold does not need payment)"

step "reservation.held waits in the payment.events queue (RabbitMQ management API)"
DEPTH=0
for _ in $(seq 1 20); do
  DEPTH="$(queue_depth payment.events)"
  [ "$DEPTH" -gt "$BEFORE" ] && break
  sleep 1
done
say "payment.events: $BEFORE -> $DEPTH message(s) waiting"
[ "$DEPTH" -gt "$BEFORE" ] || fail "reservation.held did not arrive in payment.events"
code="$(curl -s -o /dev/null -w '%{http_code}' -b "$CJAR" "$BASE/api/reservations/$RES/payment")"
say "GET /api/reservations/$RES/payment -> $code (payment is unreachable, no checkout yet)"
[ "$code" != 200 ] || fail "expected no payment yet, got 200"

step "start the payment service again"
docker start "$PROJECT-payment-1" >/dev/null
stack_wait_healthy payment 90
PAY="$(wait_payment "$RES")"
say "payment appeared after the restart: $(echo "$PAY" | jq -c '{status, amount}')"
for _ in $(seq 1 12); do [ "$(queue_depth payment.events)" = 0 ] && break; sleep 1; done
say "payment.events depth after catch-up: $(queue_depth payment.events)"

step "pay -> reservation CONFIRMED"
say "MockPay: $(mockpay "$(echo "$PAY" | jq -r .checkoutUrl)" pay)"
wait_status "$RES" CONFIRMED 30
pass "no event lost: the hold made while payment was down was paid and CONFIRMED ($RES)"
