#!/usr/bin/env bash
# Demo 4: catalog is down. The gateway fails fast (503 UPSTREAM_UNAVAILABLE when the container is stopped, 504 UPSTREAM_TIMEOUT after the 2 s deadline if it hangs; readiness 503
# catalog: down) instead of hanging; everything works again after catalog restarts.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

demo_accounts
set_hold_minutes 15
SLOT="$(pick_slot)" # picked while catalog is up
restart_on_exit catalog

step "stop the catalog service"
docker stop "$PROJECT-catalog-1" >/dev/null

FROM="$(date -u -d '+3 day' +%F)"; TO="$(date -u -d '+4 day' +%F)"
timed() { # <label> <expected codes regex> <curl args...>
  local label="$1" want="$2"; shift 2
  local t0 t1 code
  t0=$(date +%s.%N)
  code="$(curl -s -o "$TMP/down.json" -w '%{http_code}' "$@")"
  t1=$(date +%s.%N)
  local took
  took="$(awk -v a="$t0" -v b="$t1" 'BEGIN{printf "%.1f", b-a}')"
  printf '   %-34s -> %s in %ss  %s\n' "$label" "$code" "$took" "$(jq -c '{error}' <"$TMP/down.json" 2>/dev/null || true)"
  echo "$code" | grep -Eq "^($want)$" || fail "$label returned $code, expected $want"
  awk -v t="$took" 'BEGIN{exit !(t < 4)}' || fail "$label took too long (no deadline?)"
}

step "calls that need catalog fail fast with a clean error"
timed "GET slots" "503|504" -b "$CJAR" "$BASE/api/providers/$SLUG/slots?serviceIds=$SERVICE_ID&from=$FROM&to=$TO"
timed "POST booking" "503|504" -b "$CJAR" -X POST -H "Origin: $ORIGIN" -H 'Content-Type: application/json' \
  -H "Idempotency-Key: catalog-down-$RANDOM-$(date +%s)" \
  --data "{\"serviceIds\":[\"$SERVICE_ID\"],\"startAt\":\"$SLOT\"}" "$BASE/api/providers/$SLUG/reservations"
step "readiness shows which dependency is down"
code="$(curl -s -o "$TMP/ready.json" -w '%{http_code}' "$BASE/api/health/ready")"
say "GET /api/health/ready -> $code $(jq -c .checks <"$TMP/ready.json")"
[ "$code" = 503 ] && jq -e '.checks.catalog | startswith("down")' <"$TMP/ready.json" >/dev/null || fail "readiness should be 503 with catalog: down"
say "(my reservations, which do not touch catalog, still answer: $(raw "$CJAR" GET /api/me/reservations '' | cut -c1-3))"

step "start the catalog service again"
docker start "$PROJECT-catalog-1" >/dev/null
stack_wait_healthy catalog 90
OK=""
for _ in $(seq 1 40); do
  code="$(curl -s -o /dev/null -w '%{http_code}' -b "$CJAR" "$BASE/api/providers/$SLUG/slots?serviceIds=$SERVICE_ID&from=$FROM&to=$TO")"
  [ "$code" = 200 ] && { OK=1; break; }
  sleep 2
done
[ -n "$OK" ] || fail "slots did not recover after catalog restart"
say "slots -> 200 again"
RES="$(book_ok "$SLOT")"
pass "catalog down -> fast 5xx + readiness 503; after restart booking works again ($RES)"
