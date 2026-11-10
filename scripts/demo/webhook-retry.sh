#!/usr/bin/env bash
# Demo 9: the payment provider's webhook arrives while payment is down. MockPay (an external system with its own
# delivery queue) keeps retrying with backoff; when payment is back the next retry succeeds and the booking confirms.
#   book -> checkout -> stop payment -> pay on MockPay -> attempts fail -> start payment -> retry delivered -> CONFIRMED
# Watch the same thing live on http://localhost:3060/dashboard.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

demo_accounts
set_hold_minutes 15
restart_on_exit payment
wait_booking_window

# delivery_field <jq-expr over the checkout.succeeded delivery>
delivery_field() {
  mockpay_session_json "$CHECKOUT" | jq -r "[.deliveries[]? | select(.type == \"checkout.succeeded\")] | first | $1"
}

show_deliveries() {
  mockpay_session_json "$CHECKOUT" | jq -r '.deliveries[]? | "   \(.type)  \(.status)  (\(.attempts | length) attempt(s))", (.attempts[] | "      attempt at \(.at[11:19])  status=\(.statusCode // "-")  error=\(.error // "-")  \(.ms) ms")'
}

step "book a PAY_UPFRONT slot and wait for the MockPay checkout"
RES="$(book_ok "$(pick_slot)")"
PAY="$(wait_payment "$RES")"
CHECKOUT="$(echo "$PAY" | jq -r .checkoutUrl)"
say "reservation $RES, checkout $CHECKOUT"

step "stop the payment service, then pay on MockPay (the card is charged, the webhook cannot be delivered)"
docker stop "$PROJECT-payment-1" >/dev/null
say "MockPay: $(mockpay "$CHECKOUT" pay)"

step "MockPay's delivery attempts fail while payment is down (GET /demo/sessions/:id)"
ATTEMPTS=0
for _ in $(seq 1 30); do
  ATTEMPTS="$(delivery_field '.attempts | length' 2>/dev/null || echo 0)"
  [ "$ATTEMPTS" -ge 2 ] && break
  sleep 1
done
show_deliveries
[ "$ATTEMPTS" -ge 2 ] || fail "expected at least 2 failed delivery attempts, saw $ATTEMPTS"
[ "$(delivery_field .status)" = pending ] || fail "the delivery should still be pending"
say "reservation is still $(reservation_status "$RES") (nothing told reservation about the payment yet)"
[ "$(reservation_status "$RES")" = PENDING ] || fail "reservation must still be PENDING"

step "start the payment service again; the next MockPay retry gets a 200"
docker start "$PROJECT-payment-1" >/dev/null
stack_wait_healthy payment 90
wait_status "$RES" CONFIRMED 90
say "reservation $RES CONFIRMED"

step "MockPay deliveries now"
for _ in $(seq 1 10); do
  [ "$(delivery_field .status)" = delivered ] && break
  sleep 1
done
show_deliveries
[ "$(delivery_field .status)" = delivered ] || fail "the delivery is not marked delivered"
[ "$(psql_q payment_db "SELECT status FROM payment.payment WHERE reservation_id = '$RES'")" = SUCCEEDED ] || fail "payment is not SUCCEEDED"
pass "webhook delivered on attempt $(delivery_field '.attempts | length'); payment was down, nothing lost, reservation CONFIRMED ($RES)"
