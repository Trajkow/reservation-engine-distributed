#!/usr/bin/env bash
# Seeds demo data for design review. curl only, idempotent, safe to run repeatedly.
#
#   BACKEND_URL=http://localhost:3000 ./scripts/seed-demo.sh
#
# Creates:
#   demo-provider@reserve.test  (Mila Studio, slug mila-studio, Europe/Skopje, 3 services,
#                                Mon-Fri 09:00-17:00, one time-off block)
#   demo-consumer@reserve.test  (Ana Petrova, 2 upcoming reservations with Mila Studio)
# Both passwords: demo-password-123
set -euo pipefail

BACKEND_URL="${BACKEND_URL:-http://localhost:3000}"
API="$BACKEND_URL/api"
PASSWORD="demo-password-123"
PROVIDER_EMAIL="demo-provider@reserve.test"
CONSUMER_EMAIL="demo-consumer@reserve.test"
SLUG="mila-studio"
TZ_NAME="Europe/Skopje"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
PJAR="$TMP/provider.jar"
CJAR="$TMP/consumer.jar"

# request <jar> <method> <path> [json-body] [extra curl args...]; prints "<body>\n<status>"
req() {
  local jar="$1" method="$2" path="$3" body="${4:-}"
  shift 4 || shift $#
  local args=(-sS -X "$method" -b "$jar" -c "$jar" -H "Origin: $BACKEND_URL" -w $'\n%{http_code}' "$API$path")
  if [ -n "$body" ]; then args+=(-H "Content-Type: application/json" --data "$body"); fi
  curl "${args[@]}" "$@"
}
status_of() { tail -n1 <<<"$1"; }
body_of() { sed '$d' <<<"$1"; }

# sign_in <jar> <name> <email>: signs up (ignored when the email exists), then signs in.
sign_in() {
  local jar="$1" name="$2" email="$3" out
  req "$jar" POST /auth/sign-up/email "{\"name\":\"$name\",\"email\":\"$email\",\"password\":\"$PASSWORD\"}" >/dev/null || true
  out="$(req "$jar" POST /auth/sign-in/email "{\"email\":\"$email\",\"password\":\"$PASSWORD\"}")"
  if [ "$(status_of "$out")" != "200" ]; then
    echo "Could not sign in $email: $(body_of "$out")" >&2
    exit 1
  fi
}

# json_field <json> <key>: first string value for "key" (no jq needed).
json_field() { grep -o "\"$2\":\"[^\"]*\"" <<<"$1" | head -n1 | cut -d'"' -f4; }

echo "Provider: $PROVIDER_EMAIL"
sign_in "$PJAR" "Mila Studio" "$PROVIDER_EMAIL"
me="$(body_of "$(req "$PJAR" GET /accounts/me)")"
if grep -q '"role":null' <<<"$me"; then
  out="$(req "$PJAR" POST /accounts/onboarding "{\"role\":\"PROVIDER\",\"slug\":\"$SLUG\",\"timeZone\":\"$TZ_NAME\"}")"
  [ "$(status_of "$out")" -lt 300 ] || { echo "Onboarding failed: $(body_of "$out")" >&2; exit 1; }
  echo "  onboarded as Provider"
fi

req "$PJAR" PATCH /provider/settings '{"bio":"A calm studio in Skopje for massage, facials and consultations. Book online, pay on site.","autoConfirm":true}' >/dev/null

services="$(body_of "$(req "$PJAR" GET /provider/services)")"
add_service() {
  local title="$1" body="$2"
  if grep -q "\"title\":\"$title\"" <<<"$services"; then return; fi
  req "$PJAR" POST /provider/services "$body" >/dev/null
  echo "  created service: $title"
}
add_service "Relaxing massage" '{"title":"Relaxing massage","price":"45.00","duration":60,"bufferMinutes":10,"paymentMode":"PAY_ON_SITE"}'
add_service "Express facial" '{"title":"Express facial","price":"25.00","duration":30,"bufferMinutes":5,"paymentMode":"PAY_ON_SITE"}'
add_service "Intro consultation" '{"title":"Intro consultation","price":"0","duration":20,"bufferMinutes":0,"paymentMode":"FREE"}'

schedule=""
for d in 1 2 3 4 5; do schedule="$schedule{\"dayOfWeek\":$d,\"start\":\"09:00\",\"end\":\"17:00\"},"; done
req "$PJAR" PUT /provider/schedule "[${schedule%,}]" >/dev/null

if [ "$(body_of "$(req "$PJAR" GET /provider/exceptions)")" = "[]" ]; then
  start="$(date -u -d '+10 days' +%Y-%m-%dT09:00:00Z)"
  end="$(date -u -d '+12 days' +%Y-%m-%dT17:00:00Z)"
  req "$PJAR" POST /provider/exceptions "{\"startAt\":\"$start\",\"endAt\":\"$end\",\"reason\":\"Studio holiday\"}" >/dev/null
  echo "  created time-off block"
fi

echo "Consumer: $CONSUMER_EMAIL"
sign_in "$CJAR" "Ana Petrova" "$CONSUMER_EMAIL"
me="$(body_of "$(req "$CJAR" GET /accounts/me)")"
if grep -q '"role":null' <<<"$me"; then
  req "$CJAR" POST /accounts/onboarding '{"role":"CONSUMER"}' >/dev/null
  echo "  onboarded as Consumer"
fi

mine="$(body_of "$(req "$CJAR" GET /me/reservations)")"
existing="$( (grep -o '"status":"\(PENDING\|CONFIRMED\)"' <<<"$mine" || true) | wc -l)"
if [ "$existing" -lt 2 ]; then
  page="$(curl -sS "$API/providers/$SLUG")"
  svc_ids=()
  while IFS= read -r id; do svc_ids+=("$id"); done < <(grep -o '"id":"[0-9a-f-]\{36\}"' <<<"$page" | cut -d'"' -f4 || true)
  need=$((2 - existing))
  booked=0
  for svc in "${svc_ids[@]}"; do
    [ "$booked" -lt "$need" ] || break
    # Spread the bookings over different days: the 2nd one is searched a few days later.
    from="$(date -u -d "+$((2 + (existing + booked) * 3)) days" +%F)"
    to="$(date -u -d "+$((8 + (existing + booked) * 3)) days" +%F)"
    slots="$(curl -sS "$API/providers/$SLUG/slots?serviceIds=$svc&from=$from&to=$to&tz=$TZ_NAME")"
        start_at="$( (grep -o '"startAt":"[^"]*"' <<<"$slots" || true) | cut -d'"' -f4 | sed -n "3p")"
    [ -n "$start_at" ] || continue
    out="$(req "$CJAR" POST "/providers/$SLUG/reservations" "{\"serviceIds\":[\"$svc\"],\"startAt\":\"$start_at\"}" -H "Idempotency-Key: seed-demo-$SLUG-$svc-$start_at")"
    if [ "$(status_of "$out")" -lt 300 ]; then
      booked=$((booked + 1))
      echo "  booked $start_at"
    else
      echo "  could not book $start_at: $(body_of "$out")" >&2
    fi
  done
fi

echo
echo "Done. Sign in at http://localhost:3001/sign-in with password $PASSWORD:"
echo "  Provider: $PROVIDER_EMAIL  (dashboard at /dashboard, public page /providers/$SLUG)"
echo "  Consumer: $CONSUMER_EMAIL  (reservations at /me/reservations)"
