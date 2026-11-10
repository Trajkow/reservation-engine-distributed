#!/usr/bin/env bash
# Demo 6: at-least-once delivery. An already processed payment.succeeded is published again (same envelope id) through
# the RabbitMQ management API. The idempotent consumers skip it: no second effect anywhere.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

demo_accounts
set_hold_minutes 15

step "make a paid booking (payment.succeeded is processed once)"
RES="$(book_ok "$(pick_slot)")"
PAY="$(wait_payment "$RES")"
say "MockPay: $(mockpay "$(echo "$PAY" | jq -r .checkoutUrl)" pay)"
wait_status "$RES" CONFIRMED 30
wait_notifications "$RES" 3 30
sleep 2

EVENT="$(psql_q payment_db "SELECT payload::text FROM payment.outbox WHERE routing_key = 'payment.succeeded' AND payload->'payload'->>'reservationId' = '$RES' LIMIT 1")"
EID="$(echo "$EVENT" | jq -r .id)"
[ -n "$EID" ] && [ "$EID" != null ] || fail "payment.succeeded not found in the payment outbox"
say "payment.succeeded envelope id: $EID"

counts() {
  printf 'reservation processed_message rows for this id : %s\n' "$(psql_q reservation_db "SELECT count(*) FROM reservation.processed_message WHERE message_id = '$EID'")"
  printf 'notification processed_message rows            : %s\n' "$(psql_q notification_db "SELECT count(*) FROM notification.processed_message WHERE message_id = '$EID'")"
  printf 'payment notifications for the reservation       : %s\n' "$(psql_q notification_db "SELECT count(*) FROM notification.notification WHERE reservation_id = '$RES' AND type = 'payment.succeeded'")"
  printf 'reservation.confirmed events emitted            : %s\n' "$(psql_q reservation_db "SELECT count(*) FROM reservation.outbox WHERE routing_key = 'reservation.confirmed' AND payload->'payload'->>'reservationId' = '$RES'")"
  printf 'status of the reservation                       : %s\n' "$(reservation_status "$RES")"
}

step "counts BEFORE"
BEFORE="$(counts)"; echo "$BEFORE" | sed 's/^/   /'

step "republish the same envelope (same id) to reservation.events"
ROUTED="$(publish_raw payment.succeeded "$EVENT" "$EID")"
say "management API says routed: $ROUTED (reservation.events and notification.events queues both receive it)"
[ "$ROUTED" = true ] || fail "message was not routed"
for _ in $(seq 1 20); do
  [ "$(queue_depth reservation.events)" = 0 ] && [ "$(queue_depth notification.events)" = 0 ] && break
  sleep 1
done
sleep 2

step "counts AFTER"
AFTER="$(counts)"; echo "$AFTER" | sed 's/^/   /'

step "the consumers say so themselves"
"${COMPOSE[@]}" logs --no-color --since 1m notification 2>/dev/null | grep -i "duplicate" | sed -E 's/^[^|]*\| //' | jq -r '"   \(.time[11:23])  \(.service)  \(.msg)  type=\(.type) id=\(.id)"' | tail -2 || true

[ "$BEFORE" = "$AFTER" ] || fail "counts changed: the duplicate had an effect"
pass "duplicate payment.succeeded ($EID) delivered and ignored: counts identical before and after"
