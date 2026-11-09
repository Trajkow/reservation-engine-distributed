#!/usr/bin/env bash
# Dead letter inspection and replay through the RabbitMQ management API (curl + jq).
#   scripts/dlq.sh list   <svc>                       messages in <svc>.events.dlq (id, type, correlationId, attempts, reason)
#   scripts/dlq.sh replay <svc> [--all|<messageId>]   republish to reservation.events with the original routing key
#                                                     and a reset x-attempt (default --all); removes them from the DLQ
#   scripts/dlq.sh purge  <svc>                       delete everything in the DLQ
# Env: RABBITMQ_API (default http://127.0.0.1:15672), RABBITMQ_USER / RABBITMQ_PASS (rd / rd), RABBITMQ_VHOST (default /).
# Note: replay publishes to the shared exchange, so every queue bound to the routing key sees the message again;
# consumers absorb that through processed_message. A message that still fails ends in the DLQ again, by design.
set -euo pipefail

API="${RABBITMQ_API:-http://127.0.0.1:15672}"
AUTH="${RABBITMQ_USER:-rd}:${RABBITMQ_PASS:-rd}"
VHOST="${RABBITMQ_VHOST:-/}"
VH="$(printf '%s' "$VHOST" | jq -sRr @uri)"
EXCHANGE=reservation.events
DLX=reservation.events.dlx

usage() { sed -n '2,6p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }
die() { printf 'dlq: %s\n' "$*" >&2; exit 1; }
api() { curl -sS --fail-with-body -u "$AUTH" -H 'content-type: application/json' "$@"; }

[ $# -ge 2 ] || usage
CMD="$1" SVC="$2"
shift 2
case "$SVC" in
  *[!a-z]* | '') die "invalid service name: $SVC" ;;
esac
QUEUE="$SVC.events.dlq"
QPATH="$API/api/queues/$VH/$QUEUE"

depth() { api "$QPATH" | jq -r '.messages // 0'; }

# get <ackmode> <count>: JSON array of messages (ack_requeue_false removes them from the queue)
get() { api -X POST "$QPATH/get" -d "{\"count\":$2,\"ackmode\":\"$1\",\"encoding\":\"auto\",\"truncate\":10000000}"; }

# publish_to <exchange> <routing-key> <message-json> <reset-headers>
# Keeps message id, type, timestamp and the correlation id; with reset=true drops x-attempt, x-death and friends.
publish_to() {
  local exchange="$1" key="$2" msg="$3" reset="$4" body routed
  body="$(jq -c --arg key "$key" --argjson reset "$reset" '
    {routing_key: $key, payload: .payload, payload_encoding: (.payload_encoding // "string"),
     properties: ({delivery_mode: 2, content_type: (.properties.content_type // "application/json")}
       + (if .properties.message_id then {message_id: .properties.message_id} else {} end)
       + (if .properties.type then {type: .properties.type} else {} end)
       + (if .properties.timestamp then {timestamp: .properties.timestamp} else {} end)
       + {headers: ((.properties.headers // {}) | if $reset then with_entries(select(.key == "x-correlation-id")) else . end)})}' <<<"$msg")"
  routed="$(api -X POST "$API/api/exchanges/$VH/$exchange/publish" -d "$body" | jq -r '.routed')"
  [ "$routed" = true ] || { echo "dlq: not routed by $exchange ($key)" >&2; return 1; }
}

summary() {
  jq -r '.[] | (.payload | fromjson? // {}) as $e |
    [(.properties.message_id // $e.id // "?"), ($e.type // .properties.type // "?"),
     ($e.correlationId // .properties.headers["x-correlation-id"] // "?"),
     ("attempts=" + ((.properties.headers["x-attempt"] // 0) | tostring)),
     ("died=" + ((.properties.headers["x-first-death-reason"] // "?") | tostring))] | @tsv'
}

case "$CMD" in
  list)
    n="$(depth)"
    printf '%s: %s message(s)\n' "$QUEUE" "$n"
    if [ "$n" -gt 0 ]; then
      printf 'messageId\ttype\tcorrelationId\tattempts\treason\n'
      get ack_requeue_true "$n" | summary
    fi
    ;;
  replay)
    target="${1:---all}"
    n="$(depth)"
    if [ "$n" -eq 0 ]; then
      echo "$QUEUE is empty"
      exit 0
    fi
    # Take everything off the queue, republish the selected messages, put the others back through the DLX.
    msgs="$(get ack_requeue_false "$n")"
    replayed=0
    while IFS= read -r msg; do
      id="$(jq -r '.properties.message_id // ((.payload | fromjson? // {}).id) // ""' <<<"$msg")"
      key="$(jq -r '((.payload | fromjson? // {}).type) // .properties.type // empty' <<<"$msg")"
      if [ "$target" = --all ] || [ "$target" = "$id" ]; then
        if [ -n "$key" ] && publish_to "$EXCHANGE" "$key" "$msg" true; then
          printf 'replayed %s (%s)\n' "$id" "$key"
          replayed=$((replayed + 1))
          continue
        fi
        echo "dlq: could not replay $id, leaving it in the DLQ" >&2
      fi
      publish_to "$DLX" "$SVC.dead" "$msg" false || echo "dlq: WARNING message $id could not be put back" >&2
    done < <(jq -c '.[]' <<<"$msgs")
    printf '%s message(s) replayed\n' "$replayed"
    if [ "$target" != --all ] && [ "$replayed" -eq 0 ]; then die "no replayable message with id $target in $QUEUE"; fi
    ;;
  purge)
    api -X DELETE "$QPATH/contents" >/dev/null
    echo "$QUEUE purged"
    ;;
  *) usage ;;
esac
