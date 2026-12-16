#!/usr/bin/env bash
# Call the API of an instance with a token minted by the admin API:
#   scripts/cozy-api.sh <slug> <method> <path> [json]
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source ./.env; set +a
slug=$1 method=$2 path=$3 body=${4:-}
BASE=$STACK_DOMAIN:4680
token=$(docker compose exec -T cozy curl -sf -X POST "http://127.0.0.1:6060/instances/token?Domain=$slug.$BASE&Audience=cli&Scope=io.cozy.files+io.cozy.sharings+io.cozy.contacts+io.cozy.contacts.groups+io.cozy.permissions" | tr -d '"')
docker compose exec -T cozy curl -s -X "$method" "http://127.0.0.1:4680$path" \
  -H "Host: $slug.$BASE" -H "Authorization: Bearer $token" -H 'Content-Type: application/vnd.api+json' -H 'Accept: application/vnd.api+json' \
  ${body:+--data-binary "$body"}
