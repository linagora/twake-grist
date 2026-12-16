#!/usr/bin/env bash
# Publish a message on an exchange of the platform, as the platform would:
#   scripts/rabbit-publish.sh <exchange> <routing-key> <json> [message-id]
# Used for the events no service of the stack emits (user.settings.updated),
# and to replay a b2b.group.* event with a chosen content.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source ./.env; set +a
exchange=$1 key=$2 body=$3 id=${4:-$(cat /proc/sys/kernel/random/uuid)}
python3 - "$exchange" "$key" "$body" "$id" <<'EOF' | curl -s -u "twake:$RABBITMQ_PASSWORD" -H 'Content-Type: application/json' --data-binary @- "http://127.0.0.1:4684/api/exchanges/%2F/$exchange/publish"
import json, sys
exchange, key, body, message_id = sys.argv[1:]
json.loads(body)
print(json.dumps({
    "properties": {"content_type": "application/json", "delivery_mode": 2, "message_id": message_id},
    "routing_key": key,
    "payload": body,
    "payload_encoding": "string",
}))
EOF
echo
