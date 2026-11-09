#!/usr/bin/env bash
# Demo 8: a poison message (invalid envelope) is never retried: it goes straight to the dead-letter queue.
# The routing key `demo.poison` matches only notification's `#` binding, so only notification.events.dlq gets a copy
# and no other service is involved.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

DLQ=notification.events.dlq
BEFORE="$(queue_depth "$DLQ")"
step "DLQ before: $DLQ has $BEFORE message(s)"

step "publish an invalid envelope ({\"nope\":true}) to reservation.events"
ROUTED="$(publish_raw demo.poison '{"nope":true}' "$(cat /proc/sys/kernel/random/uuid)")"
say "routed: $ROUTED"
[ "$ROUTED" = true ] || fail "message was not routed"

AFTER="$BEFORE"
for _ in $(seq 1 20); do
  AFTER="$(queue_depth "$DLQ")"
  [ "$AFTER" -gt "$BEFORE" ] && break
  sleep 1
done
step "DLQ after: $AFTER message(s)"
[ "$AFTER" -gt "$BEFORE" ] || fail "the poison message did not reach $DLQ"
say "notification.events.retry depth: $(queue_depth notification.events.retry) (never retried)"

step "what is in the DLQ (scripts/dlq.sh list notification)"
"$(dirname "${BASH_SOURCE[0]}")/../dlq.sh" list notification 2>&1 | head -15 | sed 's/^/   /'
SHOWN="$(curl -s -X POST "$RMQ_URL/api/queues/%2F/$DLQ/get" -H 'content-type: application/json' \
  --data '{"count":1,"ackmode":"ack_requeue_true","encoding":"auto"}' \
  | jq -r '.[] | "x-death: \((.properties.headers["x-death"] // [])[0] | {queue, reason, count})"')"
say "$SHOWN"

# Clean up our own message so the demo can be repeated (only when the DLQ was empty before).
if [ "$BEFORE" = 0 ] && [ "${DEMO_KEEP_DLQ:-}" != 1 ]; then
  "$(dirname "${BASH_SOURCE[0]}")/../dlq.sh" purge notification 2>&1 | sed 's/^/   /'
  [ "$(queue_depth "$DLQ")" = 0 ] || sleep 6
  say "purged $DLQ (set DEMO_KEEP_DLQ=1 to keep the message for the presentation)"
fi
pass "poison message dead-lettered after 1 delivery, no retries"
