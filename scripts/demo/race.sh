#!/usr/bin/env bash
# Demo 2: 10 parallel bookings for the same slot -> exactly one 201, nine 409 (exclusion constraint + advisory lock).
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

demo_accounts
set_hold_minutes 15
SLOT="$(pick_slot)"

# The gateway allows 10 booking requests per minute per actor: make sure the window is clean.
wait_booking_window
date +%s >"$STATE/last-booking"
step "10 parallel bookings for $SLOT"
for i in $(seq 1 10); do
  ( raw "$CJAR" POST "/api/providers/$SLUG/reservations" "{\"serviceIds\":[\"$SERVICE_ID\"],\"startAt\":\"$SLOT\"}" \
      -H "Idempotency-Key: race-$RANDOM-$i-$(date +%s%N)" >"$TMP/race.$i" ) &
done
wait

CODES="$(cat "$TMP"/race.* | cut -d' ' -f1 | sort | uniq -c | sort -rn)"
echo "$CODES" | sed 's/^/   /'

# Requests turned away by the gateway rate limit (429) because an earlier demo used the window: retry them.
LIMITED="$(cat "$TMP"/race.* | cut -d' ' -f1 | grep -c '^429$' || true)"
if [ "$LIMITED" -gt 0 ]; then
  say "$LIMITED request(s) hit the gateway rate limit, retrying after 61 s"
  sleep 61
  for f in $(grep -l '^429 ' "$TMP"/race.*); do
    raw "$CJAR" POST "/api/providers/$SLUG/reservations" "{\"serviceIds\":[\"$SERVICE_ID\"],\"startAt\":\"$SLOT\"}" \
      -H "Idempotency-Key: race-retry-$RANDOM-$(date +%s%N)" >"$f"
  done
  cat "$TMP"/race.* | cut -d' ' -f1 | sort | uniq -c | sort -rn | sed 's/^/   /'
fi

OK="$(cat "$TMP"/race.* | cut -d' ' -f1 | grep -c '^201$' || true)"
CONFLICT="$(cat "$TMP"/race.* | cut -d' ' -f1 | grep -c '^409$' || true)"
step "409 bodies"
cat "$TMP"/race.* | grep '^409 ' | cut -d' ' -f2- | jq -r .error | sort | uniq -c | sed 's/^/   /'

[ "$OK" = 1 ] && [ "$CONFLICT" = 9 ] || fail "expected 1x201 + 9x409, got ${OK}x201 + ${CONFLICT}x409"
RES="$(cat "$TMP"/race.* | grep '^201 ' | cut -d' ' -f2- | jq -r .id)"
pass "1 booking won ($RES), 9 lost with 409"
