#!/usr/bin/env bash
# Demo 7: money arrives after the hold expired. The reservation stays EXPIRED, the money is refunded:
# payment.refunded {reason: LATE_PAYMENT} and ledger rows SUCCEEDED + REFUNDED.
# Needs the sweeper ON (normal `pnpm stack:up`): the expiry takes up to about 2 minutes.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

demo_accounts
set_hold_minutes 1
trap 'set_hold_minutes 15 >/dev/null 2>&1 || true; _restart_stopped' EXIT

step "book (hold = 1 minute), keep the checkout page, do not pay yet"
RES="$(book_ok "$(pick_slot)")"
PAY="$(wait_payment "$RES")"
CHECKOUT="$(echo "$PAY" | jq -r .checkoutUrl)"
say "reservation $RES, checkout $CHECKOUT"

step "wait until the hold expires (up to 180 s)"
wait_status "$RES" EXPIRED 180
say "reservation $RES EXPIRED"
sleep 3

step "pay now, too late (MockPay does not know the hold is over)"
say "MockPay: $(mockpay "$CHECKOUT" pay)"

step "wait for payment.refunded {LATE_PAYMENT}"
REFUND=""
for _ in $(seq 1 40); do
  REFUND="$(psql_q payment_db "SELECT payload->'payload' FROM payment.outbox WHERE routing_key = 'payment.refunded' AND payload->'payload'->>'reservationId' = '$RES' LIMIT 1")"
  [ -n "$REFUND" ] && break
  sleep 1
done
[ -n "$REFUND" ] || fail "no payment.refunded event for $RES"
say "payment.refunded payload: $REFUND"
[ "$(echo "$REFUND" | jq -r .reason)" = LATE_PAYMENT ] || fail "refund reason is not LATE_PAYMENT"

step "ledger"
psql_q payment_db "SELECT '   ' || status || '  ' || amount || ' ' || currency FROM payment.ledger WHERE reservation_id = '$RES' ORDER BY created_at, status"
LED="$(psql_q payment_db "SELECT string_agg(DISTINCT status::text, ',' ORDER BY status::text) FROM payment.ledger WHERE reservation_id = '$RES'")"
case ",$LED," in *,REFUNDED,*) ;; *) fail "no REFUNDED ledger row ('$LED')" ;; esac
case ",$LED," in *,SUCCEEDED,*) ;; *) fail "no SUCCEEDED ledger row ('$LED')" ;; esac

step "refund outbox: provider_refund goes SUBMITTED -> SUCCEEDED (refund worker -> MockPay -> refund.succeeded webhook)"
RSTATUS=""
for _ in $(seq 1 40); do
  RSTATUS="$(psql_q payment_db "SELECT r.status FROM payment.provider_refund r JOIN payment.payment p ON p.id = r.payment_id WHERE p.reservation_id = '$RES'")"
  [ "$RSTATUS" = SUCCEEDED ] && break
  sleep 1
done
say "provider_refund status: ${RSTATUS:-none}"
[ "$RSTATUS" = SUCCEEDED ] || fail "provider_refund is '${RSTATUS:-missing}', expected SUCCEEDED"
say "MockPay refunds for the session: $(mockpay_session_json "$CHECKOUT" | jq -c '[.refunds[]? | {id, amount, status}]')"

PSTATUS="$(psql_q payment_db "SELECT status FROM payment.payment WHERE reservation_id = '$RES'")"
case "$PSTATUS" in
  CANCELLED) say "payment status CANCELLED: the expiry was processed first (the usual order)" ;;
  REFUNDED) say "payment status REFUNDED: the webhook was processed first" ;;
  *) fail "payment status is $PSTATUS, expected CANCELLED or REFUNDED" ;;
esac
[ "$(reservation_status "$RES")" = EXPIRED ] || fail "reservation must stay EXPIRED"
wait_notifications "$RES" 3 30
say "notifications: $(psql_q notification_db "SELECT string_agg(type, ', ' ORDER BY created_at) FROM notification.notification WHERE reservation_id = '$RES'")"
pass "late payment refunded (payment $PSTATUS, ledger $LED, provider_refund $RSTATUS), reservation still EXPIRED ($RES)"
