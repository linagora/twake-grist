#!/usr/bin/env bash
# Adds what .env lacks, once: the secrets, random, and the settings of .env.example,
# taken from the environment when set (STACK_DOMAIN=… ./init-env.sh), else as written there.
# Then writes the files derived from it.
set -euo pipefail
cd "$(dirname "$0")"
touch .env
grep -E '^[A-Z0-9_]+=$' .env.example | while IFS== read -r key _; do
  grep -q "^$key=" .env || {
    echo "$key=$(python3 -c 'import secrets;print(secrets.token_urlsafe(32))')" >> .env
    echo "added $key to .env"
  }
done
grep -E '^[A-Z0-9_]+=.+$' .env.example | while IFS== read -r key value; do
  grep -q "^$key=" .env || {
    echo "$key=${!key:-$value}" >> .env
    echo "added $key to .env"
  }
done
set -a; source ./.env; set +a
TEMPLATE=$LEMONLDAP_TEMPLATE
mkdir -p lemonldap/out rabbitmq/out
python3 rabbitmq/render.py rabbitmq/out/definitions.json
python3 lemonldap/render.py "$TEMPLATE" lemonldap/out/lmConf-1.json lemonldap/out/bootstrap.ldif
cat > test.env <<EOF
# The stack the tests run against: node --env-file=test.env
STACK_ENV=$PWD/.env
GRIST_URL=http://grist.$STACK_DOMAIN:4681
AUTH_URL=http://auth.$STACK_DOMAIN:4682
INSTANCE_SUFFIX=$STACK_DOMAIN:4680
RABBIT_API=http://127.0.0.1:4684/api
EOF
echo "wrote test.env"
echo "ready: docker compose up -d"
