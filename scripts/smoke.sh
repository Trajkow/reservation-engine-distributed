#!/usr/bin/env bash
# End-to-end smoke test of the distributed stack through the gateway (curl + jq).
#   scripts/smoke.sh [base-url]        default http://localhost:3000
# Needs: curl, jq, and the stack from `pnpm stack:up` (sweeper ON: the expiry step waits for the per-minute sweeper).
# Env: SMOKE_ORIGIN (default http://localhost:3001, must be in the auth service's trusted origins),
#      SMOKE_EXPIRY_WAIT (seconds to wait for the hold to expire, default 150).
# Note: auth rate-limits sign-ups (10/hour/IP by default); each run signs up 2 accounts.
set -euo pipefail

BASE="${1:-http://localhost:3000}"
ORIGIN="${SMOKE_ORIGIN:-http://localhost:3001}"
EXPIRY_WAIT="${SMOKE_EXPIRY_WAIT:-150}"
RUN="smoke-$(date +%s)-$RANDOM"
PASSWORD="smoke-password-123"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
PJAR="$TMP/provider.jar"
CJAR="$TMP/consumer.jar"

step() { printf '\n== %s\n' "$*"; }
fail() { printf 'SMOKE FAILED: %s\n' "$*" >&2; exit 1; }

# req <jar> <expected-status> <method> <path> [json-body] [extra curl args...]
# Prints the response body on stdout; fails when the status differs.
req() {
  local jar="$1" want="$2" method="$3" path="$4" body="${5:-}"
  shift 5 || shift $#
  local out="$TMP/out.json" code
  local args=(-s -o "$out" -w '%{http_code}' -X "$method" -b "$jar" -c "$jar" -H "Origin: $ORIGIN" "$@")
  if [ -n "$body" ]; then args+=(-H 'Content-Type: application/json' --data "$body"); fi
  code="$(curl "${args[@]}" "$BASE$path")" || fail "$method $path: curl error"
  if [ "$code" != "$want" ]; then
    fail "$method $path: expected $want, got $code: $(cat "$out")"
  fi
  cat "$out"
}

step "health"
code="$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/health/ready")"
[ "$code" = 200 ] || fail "GET /api/health/ready returned $code"
echo "ready: 200"

step "provider: sign up, onboard, configure"
SLUG="$RUN"
req "$PJAR" 200 POST /api/auth/sign-up/email "{\"name\":\"Smoke Studio\",\"email\":\"$RUN-provider@smoke.test\",\"password\":\"$PASSWORD\"}" >/dev/null
req "$PJAR" 201 POST /api/accounts/onboarding "{\"role\":\"PROVIDER\",\"slug\":\"$SLUG\",\"timeZone\":\"UTC\"}" >/dev/null
SCHEDULE="$(printf '[%s]' "$(for d in 0 1 2 3 4 5 6; do printf '{"dayOfWeek":%s,"start":"09:00","end":"17:00"},' "$d"; done | sed 's/,$//')")"
req "$PJAR" 200 PUT /api/provider/schedule "$SCHEDULE" >/dev/null
# pending_hold_minutes = 1 so the unpaid hold expires fast
req "$PJAR" 200 PATCH /api/provider/settings '{"autoConfirm":true,"minNoticeMinutes":0,"cancellationCutoffMinutes":0,"pendingHoldMinutes":1}' >/dev/null
SERVICE_ID="$(req "$PJAR" 201 POST /api/provider/services '{"title":"Smoke cut","price":"20.00","duration":60,"bufferMinutes":0,"currency":"EUR","paymentMode":"PAY_UPFRONT"}' | jq -r .id)"
[ -n "$SERVICE_ID" ] && [ "$SERVICE_ID" != null ] || fail "no service id"
echo "provider $SLUG, PAY_UPFRONT service $SERVICE_ID"

step "consumer: sign up, onboard"
req "$CJAR" 200 POST /api/auth/sign-up/email "{\"name\":\"Smoke Consumer\",\"email\":\"$RUN-consumer@smoke.test\",\"password\":\"$PASSWORD\"}" >/dev/null
req "$CJAR" 201 POST /api/accounts/onboarding '{"role":"CONSUMER"}' >/dev/null
req "$CJAR" 200 GET /api/accounts/me | jq -e '.role == "CONSUMER"' >/dev/null || fail "me is not a CONSUMER"

step "slots"
FROM="$(date -u -d '+1 day' +%F)"
TO="$(date -u -d '+2 day' +%F)"
SLOTS="$(req "$CJAR" 200 GET "/api/providers/$SLUG/slots?serviceIds=$SERVICE_ID&from=$FROM&to=$TO")"
SLOT1="$(echo "$SLOTS" | jq -r '.slots[0].startAt')"
# the first slot that starts after the 60-minute service of slot 1 has ended (slots are on a finer grid)
SLOT2="$(echo "$SLOTS" | jq -r --arg s "$SLOT1" '[.slots[] | select((.startAt | fromdate) >= (($s | fromdate) + 3600))][0].startAt')"
[ "$SLOT1" != null ] && [ "$SLOT2" != null ] || fail "not enough slots: $SLOTS"
echo "slot 1 $SLOT1, slot 2 $SLOT2"

step "book (idempotent) and replay"
KEY="$RUN-key-1"
BODY="{\"serviceIds\":[\"$SERVICE_ID\"],\"startAt\":\"$SLOT1\"}"
R1="$(req "$CJAR" 201 POST "/api/providers/$SLUG/reservations" "$BODY" -H "Idempotency-Key: $KEY")"
RES1="$(echo "$R1" | jq -r .id)"
[ "$(echo "$R1" | jq -r .status)" = PENDING ] || fail "expected PENDING: $R1"
R1B="$(req "$CJAR" 201 POST "/api/providers/$SLUG/reservations" "$BODY" -H "Idempotency-Key: $KEY")"
[ "$(echo "$R1B" | jq -r .id)" = "$RES1" ] || fail "replay returned another reservation: $R1B"
req "$CJAR" 422 POST "/api/providers/$SLUG/reservations" "{\"serviceIds\":[\"$SERVICE_ID\"],\"startAt\":\"$SLOT2\"}" -H "Idempotency-Key: $KEY" >/dev/null
echo "reservation $RES1 PENDING; replay returned the same id; key reuse with another body -> 422"

step "payment (created asynchronously by the saga)"
# the checkout url (a MockPay session) is stored by the checkout worker about a second after the payment row exists
PAY=""
for _ in $(seq 1 40); do
  code="$(curl -s -o "$TMP/pay.json" -w '%{http_code}' -b "$CJAR" "$BASE/api/reservations/$RES1/payment")"
  if [ "$code" = 200 ] && [ -n "$(jq -r '.checkoutUrl // empty' "$TMP/pay.json")" ]; then PAY="$(cat "$TMP/pay.json")"; break; fi
  [ "$code" = 200 ] || [ "$code" = 404 ] || fail "payment: unexpected $code: $(cat "$TMP/pay.json")"
  sleep 1
done
[ -n "$PAY" ] || fail "payment with a MockPay checkout url was not created within 40 s"
CHECKOUT="$(echo "$PAY" | jq -r .checkoutUrl)"
echo "$PAY" | jq -e '.status == "PENDING" and .amount == "20.00"' >/dev/null || fail "unexpected payment: $PAY"
echo "payment PENDING, checkout $CHECKOUT"

step "pay through MockPay (demo API, card 4242 4242 4242 4242)"
MOCKPAY_BASE="${CHECKOUT%/checkout/*}"
code="$(curl -s -o "$TMP/mp.json" -w '%{http_code}' -X POST -H 'Content-Type: application/json' \
  --data '{"card":"4242424242424242"}' "$MOCKPAY_BASE/demo/sessions/${CHECKOUT##*/}/pay")"
[ "$code" = 200 ] || [ "$code" = 201 ] || fail "MockPay pay returned $code: $(cat "$TMP/mp.json")"
[ "$(jq -r .outcome "$TMP/mp.json")" = succeeded ] || fail "MockPay outcome: $(cat "$TMP/mp.json")"
STATUS=""
for _ in $(seq 1 30); do
  STATUS="$(req "$CJAR" 200 GET /api/me/reservations | jq -r --arg id "$RES1" '.[] | select(.id == $id) | .status')"
  [ "$STATUS" = CONFIRMED ] && break
  sleep 1
done
[ "$STATUS" = CONFIRMED ] || fail "reservation is $STATUS, expected CONFIRMED"
echo "reservation $RES1 CONFIRMED"

step "double booking the same slot -> 409"
req "$CJAR" 409 POST "/api/providers/$SLUG/reservations" "$BODY" -H "Idempotency-Key: $RUN-key-2" >/dev/null
echo "409 as expected"

step "unpaid hold expires (hold = 1 minute, waiting for the sweeper, up to ${EXPIRY_WAIT}s)"
R2="$(req "$CJAR" 201 POST "/api/providers/$SLUG/reservations" "{\"serviceIds\":[\"$SERVICE_ID\"],\"startAt\":\"$SLOT2\"}" -H "Idempotency-Key: $RUN-key-3")"
RES2="$(echo "$R2" | jq -r .id)"
STATUS=""
deadline=$((SECONDS + EXPIRY_WAIT))
while [ $SECONDS -lt $deadline ]; do
  STATUS="$(req "$CJAR" 200 GET /api/me/reservations | jq -r --arg id "$RES2" '.[] | select(.id == $id) | .status')"
  [ "$STATUS" = EXPIRED ] && break
  sleep 5
done
[ "$STATUS" = EXPIRED ] || fail "reservation $RES2 is $STATUS, expected EXPIRED (is the sweeper enabled?)"
echo "reservation $RES2 EXPIRED"

printf '\nSMOKE OK (%s)\n' "$RUN"
