#!/usr/bin/env bash
# Demo 10: the provider delivers the same webhook twice and, after the success, a stale "declined" event that was
# created earlier (out of order). Payment's idempotent handler absorbs both: one payment row, one ledger row.
#   MockPay demo API: POST /demo/sessions/:id/pay {"duplicate":true,"outOfOrder":true}
# Payment logs "duplicate: already processed" for the second copy and "ignored: payment ... is SUCCEEDED" for the
# stale event.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

demo_accounts
set_hold_minutes 15
wait_booking_window

step "book a PAY_UPFRONT slot and wait for the MockPay checkout"
RES="$(book_ok "$(pick_slot)")"
PAY="$(wait_payment "$RES")"
CHECKOUT="$(echo "$PAY" | jq -r .checkoutUrl)"
say "reservation $RES, checkout $CHECKOUT"

step "pay with the duplicate and out-of-order controls on"
SINCE="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
say "MockPay: $(mockpay "$CHECKOUT" pay '{"duplicate":true,"outOfOrder":true}')"
wait_status "$RES" CONFIRMED 30
say "reservation $RES CONFIRMED"

step "MockPay delivered three webhooks (success, the same success again, the stale failure after it)"
N=0
for _ in $(seq 1 30); do
  N="$(mockpay_session_json "$CHECKOUT" | jq '[.deliveries[]? | select(.status == "delivered")] | length')"
  [ "$N" -ge 3 ] && break
  sleep 1
done
mockpay_session_json "$CHECKOUT" | jq -r '.deliveries[] | "   \(.eventId)  \(.type)  \(.status)  http \(.attempts[-1].statusCode // "-")"'
[ "$N" -ge 3 ] || fail "expected 3 delivered webhooks, saw $N"

step "payment's answer, from its own log"
sleep 1
LOG="$("${COMPOSE[@]}" logs --no-color --since "$SINCE" payment 2>/dev/null | sed -E 's/^[^|]*\| //' | grep -E 'duplicate|ignored' | jq -r '"   \(.time[11:23])  \(.msg)"' || true)"
echo "$LOG"
echo "$LOG" | grep -q 'duplicate' || fail "payment did not log a duplicate"
echo "$LOG" | grep -q 'ignored' || fail "payment did not log an ignored stale event"

step "payment and ledger are still correct"
PSTATUS="$(psql_q payment_db "SELECT status FROM payment.payment WHERE reservation_id = '$RES'")"
LED="$(psql_q payment_db "SELECT string_agg(status::text, ',' ORDER BY status::text) FROM payment.ledger WHERE reservation_id = '$RES'")"
OK_EVENTS="$(psql_q payment_db "SELECT count(*) FROM payment.outbox WHERE routing_key = 'payment.succeeded' AND payload->'payload'->>'reservationId' = '$RES'")"
BAD_EVENTS="$(psql_q payment_db "SELECT count(*) FROM payment.outbox WHERE routing_key = 'payment.failed' AND payload->'payload'->>'reservationId' = '$RES'")"
say "payment $PSTATUS, ledger rows [$LED], payment.succeeded events $OK_EVENTS, payment.failed events $BAD_EVENTS"
[ "$PSTATUS" = SUCCEEDED ] || fail "payment is $PSTATUS, expected SUCCEEDED"
[ "$LED" = PENDING,SUCCEEDED ] || fail "ledger is [$LED], expected PENDING + exactly one SUCCEEDED row"
[ "$OK_EVENTS" = 1 ] || fail "expected one payment.succeeded event, found $OK_EVENTS"
[ "$BAD_EVENTS" = 0 ] || fail "the stale failure must not produce payment.failed"
[ "$(reservation_status "$RES")" = CONFIRMED ] || fail "reservation must stay CONFIRMED"
pass "duplicate and out-of-order webhooks absorbed: payment SUCCEEDED, ledger PENDING + one SUCCEEDED, one payment.succeeded, reservation CONFIRMED ($RES)"
