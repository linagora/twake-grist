#!/usr/bin/env bash
# Query the management API of RabbitMQ: scripts/rabbit-api.sh <path>
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source ./.env; set +a
curl -s -u "twake:$RABBITMQ_PASSWORD" "http://127.0.0.1:4684/api$1"
