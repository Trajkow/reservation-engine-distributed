#!/usr/bin/env bash
# Shared helpers of the demo scripts (source it, do not run it). Needs: curl, jq, docker, and `pnpm stack:up`.
#
# Env:
#   BASE            gateway URL (default http://localhost:3000)
#   DEMO_ORIGIN     Origin header (default http://localhost:3001, must be a trusted origin of the auth service)
#   DEMO_STATE      directory for the cached accounts (default /tmp/rd-demo). Sign-ups are rate limited to
#                   10/hour/IP, so one Provider + one Consumer are created once and reused by every demo script.
#   COMPOSE_PROJECT compose project name (default rd; containers are <project>-<service>-1)
#   RMQ_URL         RabbitMQ management API (default http://rd:rd@127.0.0.1:15672)
set -euo pipefail

BASE="${BASE:-http://localhost:3000}"
ORIGIN="${DEMO_ORIGIN:-http://localhost:3001}"
STATE="${DEMO_STATE:-/tmp/rd-demo}"
PROJECT="${COMPOSE_PROJECT:-rd}"
RMQ_URL="${RMQ_URL:-http://rd:rd@127.0.0.1:15672}"
COMPOSE=(docker compose -p "$PROJECT" -f "$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/infra/docker-compose.yml" --profile app)
PASSWORD="demo-password-123"
PJAR="$STATE/provider.jar"
CJAR="$STATE/consumer.jar"
TMP="$(mktemp -d)"
DEMO_NAME="$(basename "${0%.sh}")"
mkdir -p "$STATE"
trap 'rm -rf "$TMP"' EXIT

step() { printf '\n== %s\n' "$*"; }
say() { printf '   %s\n' "$*"; }
fail() { printf '\nFAIL %s: %s\n' "$DEMO_NAME" "$*" >&2; exit 1; }
pass() { printf '\nPASS %s: %s\n' "$DEMO_NAME" "$*"; }

# ---- HTTP through the gateway

# req <jar> <expected-status> <method> <path> [json-body] [extra curl args...] -> body on stdout
req() {
  local jar="$1" want="$2" method="$3" path="$4" body="${5:-}"
  shift 5 || shift $#
  local out="$TMP/out.json" code
  local args=(-s -o "$out" -w '%{http_code}' -X "$method" -b "$jar" -c "$jar" -H "Origin: $ORIGIN" "$@")
  if [ -n "$body" ]; then args+=(-H 'Content-Type: application/json' --data "$body"); fi
  code="$(curl "${args[@]}" "$BASE$path")" || fail "$method $path: curl error"
  [ "$code" = "$want" ] || fail "$method $path: expected $want, got $code: $(cat "$out")"
  cat "$out"
}

# status_of <jar> <method> <path> [body] [extra args] -> prints "<code> <body>" (no assertion)
raw() {
  local jar="$1" method="$2" path="$3" body="${4:-}"
  shift 4 || shift $#
  local out="$TMP/raw.$RANDOM.json" code
  local args=(-s -o "$out" -w '%{http_code}' -X "$method" -b "$jar" -H "Origin: $ORIGIN" "$@")
  if [ -n "$body" ]; then args+=(-H 'Content-Type: application/json' --data "$body"); fi
  code="$(curl "${args[@]}" "$BASE$path" || echo 000)"
  printf '%s %s\n' "$code" "$(cat "$out" 2>/dev/null || true)"
  rm -f "$out"
}

# ---- accounts (cached across scripts)

sign_up_or_in() { # <jar> <email> <name>
  local jar="$1" email="$2" name="$3" code
  code="$(curl -s -o /dev/null -w '%{http_code}' -c "$jar" -H "Origin: $ORIGIN" -H 'Content-Type: application/json' \
    --data "{\"email\":\"$email\",\"password\":\"$PASSWORD\"}" "$BASE/api/auth/sign-in/email")"
  if [ "$code" != 200 ]; then
    req "$jar" 200 POST /api/auth/sign-up/email "{\"name\":\"$name\",\"email\":\"$email\",\"password\":\"$PASSWORD\"}" >/dev/null
    return 1 # created: needs onboarding
  fi
}

# Creates (once) or reuses a Provider with a PAY_UPFRONT service and a Consumer. Sets SLUG, SERVICE_ID.
# Hold length is set per script with `set_hold_minutes`.
demo_accounts() {
  local file="$STATE/accounts.env"
  if [ ! -f "$file" ]; then
    local run="demo$(date +%s)$RANDOM"
    printf 'RUN=%s\n' "$run" >"$file"
  fi
  # shellcheck disable=SC1090
  . "$file"
  SLUG="$RUN"
  local pemail="$RUN-provider@demo.test" cemail="$RUN-consumer@demo.test"

  if [ -z "${SERVICE_ID:-}" ]; then
    step "creating the demo Provider and Consumer (once; cached in $STATE)"
    rm -f "$PJAR" "$CJAR"
    req "$PJAR" 200 POST /api/auth/sign-up/email "{\"name\":\"Demo Studio\",\"email\":\"$pemail\",\"password\":\"$PASSWORD\"}" >/dev/null
    req "$PJAR" 201 POST /api/accounts/onboarding "{\"role\":\"PROVIDER\",\"slug\":\"$SLUG\",\"timeZone\":\"UTC\"}" >/dev/null
    local schedule
    schedule="$(printf '[%s]' "$(for d in 0 1 2 3 4 5 6; do printf '{"dayOfWeek":%s,"start":"09:00","end":"17:00"},' "$d"; done | sed 's/,$//')")"
    req "$PJAR" 200 PUT /api/provider/schedule "$schedule" >/dev/null
    req "$PJAR" 200 PATCH /api/provider/settings '{"autoConfirm":true,"minNoticeMinutes":0,"cancellationCutoffMinutes":0,"pendingHoldMinutes":15}' >/dev/null
    local sid
    sid="$(req "$PJAR" 201 POST /api/provider/services '{"title":"Demo cut","price":"20.00","duration":60,"bufferMinutes":0,"currency":"EUR","paymentMode":"PAY_UPFRONT"}' | jq -r .id)"
    req "$CJAR" 200 POST /api/auth/sign-up/email "{\"name\":\"Demo Consumer\",\"email\":\"$cemail\",\"password\":\"$PASSWORD\"}" >/dev/null
    req "$CJAR" 201 POST /api/accounts/onboarding '{"role":"CONSUMER"}' >/dev/null
    printf 'SERVICE_ID=%s\n' "$sid" >>"$file"
    SERVICE_ID="$sid"
    say "provider $SLUG, service $SERVICE_ID"
  else
    # cached: refresh the session cookies if they went stale
    if [ "$(raw "$PJAR" GET /api/accounts/me '' | cut -c1-3)" != 200 ]; then sign_up_or_in "$PJAR" "$pemail" "Demo Studio" || true; fi
    if [ "$(raw "$CJAR" GET /api/accounts/me '' | cut -c1-3)" != 200 ]; then sign_up_or_in "$CJAR" "$cemail" "Demo Consumer" || true; fi
  fi
}

set_hold_minutes() { # <minutes>
  req "$PJAR" 200 PATCH /api/provider/settings "{\"autoConfirm\":true,\"minNoticeMinutes\":0,\"cancellationCutoffMinutes\":0,\"pendingHoldMinutes\":$1}" >/dev/null
  say "provider hold length: $1 min"
}

# ---- slots and bookings

# pick_slot [count]: prints <count> (default 1) free, non-overlapping slot starts (random day within the next 40
# days, so repeated runs do not collide with earlier bookings).
pick_slot() {
  local n="${1:-1}" off from to slots
  off=$((2 + RANDOM % 40))
  from="$(date -u -d "+$off day" +%F)"
  to="$(date -u -d "+$((off + 1)) day" +%F)"
  slots="$(req "$CJAR" 200 GET "/api/providers/$SLUG/slots?serviceIds=$SERVICE_ID&from=$from&to=$to")"
  echo "$slots" | jq -r --argjson n "$n" '
    reduce .slots[] as $s ({last: 0, out: []};
      if ($s.startAt | fromdate) >= .last and (.out | length) < $n
      then .out += [$s.startAt] | .last = (($s.startAt | fromdate) + 3600) else . end) | .out[]'
}

# book <slot> [key]: POST a reservation as the Consumer; prints "<code> <body>". Retries politely on 429.
book() {
  local slot="$1" key="${2:-demo-$RANDOM-$(date +%s%N)}" r tries=0
  while :; do
    date +%s >"$STATE/last-booking"
    r="$(raw "$CJAR" POST "/api/providers/$SLUG/reservations" "{\"serviceIds\":[\"$SERVICE_ID\"],\"startAt\":\"$slot\"}" -H "Idempotency-Key: $key")"
    if [ "${r%% *}" = 429 ] && [ $tries -lt 3 ]; then
      tries=$((tries + 1))
      say "gateway booking rate limit (10/min), waiting 20 s" >&2
      sleep 20
      continue
    fi
    printf '%s\n' "$r"
    return
  done
}

# wait_booking_window: the gateway allows 10 booking requests/min per actor; wait until the last minute is clean.
wait_booking_window() {
  local last now wait
  last="$(cat "$STATE/last-booking" 2>/dev/null || echo 0)"; now="$(date +%s)"; wait=$((last + 61 - now))
  if [ "$wait" -gt 0 ]; then say "waiting ${wait}s so the gateway booking rate limit window (10/min) is clean"; sleep "$wait"; fi
}

# book_ok <slot> -> reservation id (asserts 201)
book_ok() {
  local r
  r="$(book "$1")"
  [ "${r%% *}" = 201 ] || fail "booking returned ${r%% *}: ${r#* }"
  echo "${r#* }" | jq -r .id
}

reservation_status() { # <id>
  req "$CJAR" 200 GET /api/me/reservations | jq -r --arg id "$1" '.[] | select(.id == $id) | .status'
}

# wait_status <id> <STATUS> [timeout-seconds]
wait_status() {
  local id="$1" want="$2" max="${3:-30}" got="" deadline=$((SECONDS + ${3:-30}))
  while [ $SECONDS -lt $deadline ]; do
    got="$(reservation_status "$id")"
    [ "$got" = "$want" ] && return 0
    sleep 1
  done
  fail "reservation $id is ${got:-unknown}, expected $want after ${max}s"
}

# wait_payment <reservation-id> -> prints the payment JSON once the saga created the payment AND the checkout worker
# stored the MockPay checkout url (payment is created on reservation.held, the session about a second later)
wait_payment() {
  local id="$1" code
  for _ in $(seq 1 60); do
    code="$(curl -s -o "$TMP/pay.json" -w '%{http_code}' -b "$CJAR" "$BASE/api/reservations/$id/payment")"
    if [ "$code" = 200 ] && [ -n "$(jq -r '.checkoutUrl // empty' "$TMP/pay.json")" ]; then cat "$TMP/pay.json"; return 0; fi
    sleep 1
  done
  fail "no payment with a checkout url for reservation $id"
}

# ---- MockPay (separate provider service, http://localhost:3060)

MOCKPAY_CARD_OK="4242424242424242"
MOCKPAY_CARD_DECLINE="4000000000000002"

# mockpay_session <checkout-url> -> session id (last path segment of .../checkout/cs_...)
mockpay_session() { echo "${1##*/}"; }

# mockpay_base <checkout-url> -> http://host:port of MockPay
mockpay_base() { echo "${1%/checkout/*}"; }

# mockpay <checkout-url> pay|decline [extra options as JSON, e.g. '{"duplicate":true}'] -> prints the outcome JSON
# Pays like the card form would, through MockPay's demo API (4242... pays, 4000 0000 0000 0002 is declined).
mockpay() {
  local url="$1" action="$2" extra="${3:-}" card out code
  [ -n "$extra" ] || extra='{}'
  case "$action" in
    pay) card="$MOCKPAY_CARD_OK" ;;
    decline) card="$MOCKPAY_CARD_DECLINE" ;;
    *) fail "mockpay: unknown action $action" ;;
  esac
  out="$TMP/mockpay.json"
  code="$(curl -s -o "$out" -w '%{http_code}' -X POST -H 'Content-Type: application/json' \
    --data "$(jq -cn --arg card "$card" --argjson extra "$extra" '{card: $card} + $extra')" \
    "$(mockpay_base "$url")/demo/sessions/$(mockpay_session "$url")/pay")"
  [ "$code" = 200 ] || [ "$code" = 201 ] || fail "MockPay $action returned $code: $(cat "$out")"
  cat "$out"
}

# mockpay_session_json <checkout-url> -> the session with its webhook deliveries (MockPay demo API)
mockpay_session_json() { curl -s "$(mockpay_base "$1")/demo/sessions/$(mockpay_session "$1")"; }

# ---- infrastructure helpers

# psql_q <database> <sql>: runs as the superuser inside the postgres container (bypasses RLS: demo/inspection only)
psql_q() {
  docker exec "$PROJECT-postgres-1" psql -U postgres -d "$1" -Atc "$2"
}

# queue_depth <queue> -> message count (ready + unacked)
queue_depth() {
  curl -s "$RMQ_URL/api/queues/%2F/$1" | jq -r '.messages // 0'
}

# publish_raw <routing-key> <json-payload-string> [message-id]: publishes to reservation.events via the management API
publish_raw() {
  local props='{}'
  [ -n "${3:-}" ] && props="{\"message_id\":\"$3\"}"
  curl -s -X POST "$RMQ_URL/api/exchanges/%2F/reservation.events/publish" -H 'content-type: application/json' \
    --data "$(jq -n --arg rk "$1" --arg p "$2" --argjson props "$props" \
      '{properties: $props, routing_key: $rk, payload: $p, payload_encoding: "string"}')" | jq -r .routed
}

# correlation_of <reservation-id>: the correlationId of the reservation.held event
correlation_of() {
  psql_q reservation_db "SELECT payload->>'correlationId' FROM reservation.outbox WHERE routing_key = 'reservation.held' AND payload->'payload'->>'reservationId' = '$1' LIMIT 1"
}

# wait_notifications <reservation-id> <min-count> [timeout]
wait_notifications() {
  local n=0 deadline=$((SECONDS + ${3:-30}))
  while [ $SECONDS -lt $deadline ]; do
    n="$(psql_q notification_db "SELECT count(*) FROM notification.notification WHERE reservation_id = '$1'")"
    [ "$n" -ge "$2" ] && return 0
    sleep 1
  done
  fail "expected >= $2 notifications for $1, found $n"
}

# stack_wait_healthy <service> [timeout]
stack_wait_healthy() {
  local deadline=$((SECONDS + ${2:-90})) s
  while [ $SECONDS -lt $deadline ]; do
    s="$(docker inspect -f '{{.State.Health.Status}}' "$PROJECT-$1-1" 2>/dev/null || true)"
    [ "$s" = healthy ] && return 0
    sleep 2
  done
  fail "$1 did not become healthy"
}

# Restarts a service stopped by a demo even when the script fails half way.
RESTART_ON_EXIT=()
restart_on_exit() { RESTART_ON_EXIT+=("$@"); }
_restart_stopped() {
  local s
  for s in "${RESTART_ON_EXIT[@]:-}"; do
    [ -n "$s" ] || continue
    if [ "$(docker inspect -f '{{.State.Running}}' "$PROJECT-$s-1" 2>/dev/null)" != true ]; then
      echo "   (cleanup) starting $s again"
      docker start "$PROJECT-$s-1" >/dev/null || true
    fi
  done
  rm -rf "$TMP"
}
trap _restart_stopped EXIT
