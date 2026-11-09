#!/usr/bin/env bash
# Demo 5: an unpaid hold (pending_hold_minutes = 1) expires: reservation EXPIRED, slot free again, payment CANCELLED.
# Needs the sweeper ON (normal `pnpm stack:up`): expiry takes up to about 2 minutes.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

demo_accounts
set_hold_minutes 1
trap 'set_hold_minutes 15 >/dev/null 2>&1 || true; _restart_stopped' EXIT

SLOT="$(pick_slot)"
step "book (hold = 1 minute) and do not pay"
RES="$(book_ok "$SLOT")"
PAY="$(wait_payment "$RES")"
say "reservation $RES PENDING, payment $(echo "$PAY" | jq -r .status) (checkout $(echo "$PAY" | jq -r .checkoutUrl))"

step "slot is taken while the hold lasts"
code="$(book "$SLOT" | cut -c1-3)"
say "second booking of the same slot -> $code"
[ "$code" = 409 ] || fail "expected 409 for a held slot, got $code"

step "wait for the sweeper (reservation.expired), up to 180 s"
wait_status "$RES" EXPIRED 180
say "reservation $RES EXPIRED"

step "payment follows the saga: reservation.expired -> payment CANCELLED"
for _ in $(seq 1 30); do
  PSTATUS="$(psql_q payment_db "SELECT status FROM payment.payment WHERE reservation_id = '$RES'")"
  [ "$PSTATUS" = CANCELLED ] && break
  sleep 1
done
say "payment status: $PSTATUS"
[ "$PSTATUS" = CANCELLED ] || fail "payment is $PSTATUS, expected CANCELLED"

step "slot is free again"
FREE="$(book_ok "$SLOT")"
say "the same slot books again: $FREE"
wait_notifications "$RES" 2 30
say "notifications for $RES: $(psql_q notification_db "SELECT string_agg(type, ', ' ORDER BY created_at) FROM notification.notification WHERE reservation_id = '$RES'")"
pass "hold expired, slot released, payment cancelled ($RES)"
