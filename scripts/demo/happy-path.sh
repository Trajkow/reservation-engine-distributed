#!/usr/bin/env bash
# Demo 1: a paid booking end to end, and the event sequence behind it, followed by correlationId.
#   hold -> reservation.held -> payment checkout -> pay -> payment.succeeded -> reservation.confirmed -> notifications
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

demo_accounts
set_hold_minutes 15

step "book a PAY_UPFRONT slot"
SLOT="$(pick_slot)"
RES="$(book_ok "$SLOT")"
say "reservation $RES (PENDING) for $SLOT"

step "payment is created asynchronously by the saga"
PAY="$(wait_payment "$RES")"
CHECKOUT="$(echo "$PAY" | jq -r .checkoutUrl)"
say "payment PENDING, checkout $CHECKOUT"

step "pay through MockPay (webhook -> payment.succeeded -> reservation confirms)"
say "MockPay: $(mockpay "$CHECKOUT" pay)"
wait_status "$RES" CONFIRMED 30
say "reservation $RES CONFIRMED"
wait_notifications "$RES" 3 30

CORR="$(correlation_of "$RES")"
[ -n "$CORR" ] || fail "no correlationId found for $RES"

step "events of this booking, by correlationId $CORR (published through the outboxes)"
for pair in reservation:reservation_db payment:payment_db; do
  svc="${pair%%:*}"; db="${pair##*:}"
  psql_q "$db" "SELECT to_char(created_at, 'HH24:MI:SS.MS') || '  ' || rpad('$svc', 12) || routing_key FROM $svc.outbox WHERE payload->>'correlationId' = '$CORR'"
done | sort

step "the same id in the service logs (docker compose logs | grep correlationId)"
"${COMPOSE[@]}" logs --no-color --since 10m 2>/dev/null | grep "$CORR" | sed -E 's/^[^|]*\| //' \
  | jq -r '"\(.time[11:23])  \(.service)  correlationId=\(.correlationId[0:8])..  \(.msg)"' | cut -c1-200 || true
say "(only notification logs per event; reservation and payment publish through their outboxes, listed above)"

step "notifications sent (notification_db)"
psql_q notification_db "SELECT type || '  ->  ' || recipient_hint || '  : ' || body FROM notification.notification WHERE reservation_id = '$RES' ORDER BY created_at"

N="$(psql_q notification_db "SELECT count(*) FROM notification.notification WHERE reservation_id = '$RES'")"
[ "$N" -ge 3 ] || fail "expected held + payment + confirmed notifications, found $N"
pass "paid booking $RES confirmed; correlationId $CORR traced across reservation, payment and notification"
