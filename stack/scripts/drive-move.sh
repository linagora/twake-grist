#!/usr/bin/env bash
# A move between a Drive and a shared drive, as Drive asks it: with the token of the drive app, so the stack takes it
# as a gesture of the person, on the route that binds application/json only. Prints the HTTP status.
#   scripts/drive-move.sh <slug> <source json> <dest json>
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source ./.env; set +a
slug=$1 source=$2 dest=$3
BASE=$STACK_DOMAIN:4680
token=$(docker compose exec -T cozy cozy-stack --port 4680 instances token-app "$slug.$BASE" drive 2>/dev/null | tail -1)
docker compose exec -T cozy curl -s -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:4680/sharings/drives/move" \
  -H "Host: $slug.$BASE" -H "Authorization: Bearer $token" -H 'Content-Type: application/json' -H 'Accept: application/vnd.api+json' \
  --data-binary "{\"source\":$source,\"dest\":$dest}"
