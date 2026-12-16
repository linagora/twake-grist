#!/usr/bin/env bash
# What the Workplace does when a person gets their account, once the instance
# exists: publish user.created (ldap-rest, ADR 057). The instance itself is
# created by setup.sh, or here for a person added later (story I2: carol).
#   scripts/add-user.sh <uid> <org>
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source ./.env; set +a
uid=$1 org=$2
BASE=$STACK_DOMAIN:4680
if ! docker compose exec -T cozy curl -sf "http://127.0.0.1:6060/instances/$uid.$BASE" >/dev/null 2>&1; then
  docker compose exec -T cozy curl -s -o /dev/null -X POST "http://127.0.0.1:6060/instances?Domain=$uid.$STACK_DOMAIN%3A4680&OrgID=$org&OIDCID=$uid&Email=$uid%40grist-drive.test&PublicName=${uid^}&Passphrase=$COZY_PASSPHRASE&Locale=fr&ContextName=dev&Apps=drive,settings,home"
  docker compose exec -T cozy cozy-stack --port 4680 features flags --domain "$uid.$BASE" '{"drive.shared-drive.enabled": true, "drive.lasuitedocs.enabled": false, "cozy.hide-sharing-cozy-to-cozy": true, "apps.enable-standalone-apps": true, "gristng.embedded-app-url": "http://grist.'"$STACK_DOMAIN"':4681"}' >/dev/null
  echo "instance $uid created"
fi
./scripts/publish.sh auth user.created "{\"twakeId\":\"$uid\",\"internalEmail\":\"$uid@grist-drive.test\",\"workplaceFqdn\":\"$uid.$BASE\",\"organizationId\":\"$org\",\"timestamp\":$(date +%s)000}"
