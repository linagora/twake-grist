#!/usr/bin/env bash
# Publish one platform message by hand, through the management API of RabbitMQ:
#   scripts/publish.sh <exchange> <routing key> '<json>'
# Stands for the platform services that do not run on this stack: the instances
# plugin of ldap-rest (user.created) and common settings (user.settings.updated).
# The groups go through ldap-rest, see ldap-groups.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source ./.env; set +a
exchange=$1 key=$2 json=$3
id=$(python3 -c 'import uuid;print(uuid.uuid4())')
body=$(python3 -c 'import json,sys; print(json.dumps({"properties":{"message_id":sys.argv[1],"delivery_mode":2,"content_type":"application/json"},"routing_key":sys.argv[2],"payload":sys.argv[3],"payload_encoding":"string"}))' "$id" "$key" "$json")
curl -sf -u "twake:$RABBITMQ_PASSWORD" -H 'content-type: application/json' \
  -X POST "http://127.0.0.1:4684/api/exchanges/%2F/$exchange/publish" -d "$body" >/dev/null
echo "published $exchange/$key ($id)"
