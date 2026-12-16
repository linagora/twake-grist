#!/usr/bin/env bash
# Provisions the cozy side of the stack, rerunnable:
# - the organization instance acme (shared drives), beta (another organization),
#   and one instance per person, oidc_id = uid as in the Workplace;
# - feature flags and contacts;
# - the "Équipe" shared drive on acme: alice and frank read-write, gina read-only;
#   "Projet": alice and erin read-write; the members accept them in Drive;
# - a user.created per person, as ldap-rest publishes it, for the side service
#   and the locator;
# - the groups of the organizations, written through ldap-rest (Équipe RH).
# carol is left out: story I2 creates her account later (./scripts/add-user.sh carol).
set -euo pipefail
cd "$(dirname "$0")"
set -a; source ./.env; set +a

BASE=$STACK_DOMAIN:4680
GRIST_URL=http://grist.$STACK_DOMAIN:4681
in_cozy() { docker compose exec -T cozy "$@"; }
token() { in_cozy curl -sf -X POST "http://127.0.0.1:6060/instances/token?Domain=$1.$BASE&Audience=cli&Scope=io.cozy.files+io.cozy.sharings+io.cozy.contacts+io.cozy.contacts.groups+io.cozy.permissions" | tr -d '"'; }
api() { # api <user> <method> <path> [json]
  in_cozy curl -sf -X "$2" "http://127.0.0.1:4680$3" \
    -H "Host: $1.$BASE" -H "Authorization: Bearer $(token "$1")" \
    -H 'Content-Type: application/vnd.api+json' ${4:+--data-binary "$4"}
}

ensure_instance() { # ensure_instance <slug> <Name> <org>
  in_cozy curl -s -o /dev/null -X POST "http://127.0.0.1:6060/instances?Domain=$1.$STACK_DOMAIN%3A4680&OrgID=$3&OIDCID=$1&Email=$1%40grist-drive.test&PublicName=$2&Passphrase=$COZY_PASSPHRASE&Locale=fr&ContextName=dev&Apps=drive,settings,home"
  in_cozy cozy-stack --port 4680 features flags --domain "$1.$BASE" "{
    \"drive.shared-drive.enabled\": true,
    \"drive.federated-shared-folder.enabled\": true,
    \"drive.lasuitedocs.enabled\": false,
    \"sharing.auto-open-settings.enabled\": true,
    \"drive.move-to-picker.enabled\": true,
    \"cozy.hide-sharing-cozy-to-cozy\": true,
    \"apps.enable-standalone-apps\": true,
    \"drive.docs-v2.enabled\": true,
    \"gristng.embedded-app-url\": \"$GRIST_URL\"
  }" >/dev/null
  # Drive reads the pointers of the apps installed: gristng declares those of Grist
  in_cozy cozy-stack --port 4680 apps install gristng registry://gristng --domain "$1.$BASE" >/dev/null 2>&1 ||
    in_cozy cozy-stack --port 4680 apps update gristng --domain "$1.$BASE" >/dev/null
  echo "instance $1 ($3)"
}

ensure_instance acme Acme acme
ensure_instance beta Beta beta
for u in alice:Alice bob:Bob erin:Erin frank:Frank gina:Gina; do
  ensure_instance "${u%%:*}" "${u##*:}" acme
done
ensure_instance dave Dave beta

contact_id() { # contact_id <owner> <Fullname>
  api "$1" GET '/data/io.cozy.contacts/_all_docs?include_docs=true' |
    python3 -c 'import sys,json;print(next((r["id"] for r in json.load(sys.stdin)["rows"] if r.get("doc",{}).get("fullname")==sys.argv[1]),""))' "$2"
}
ensure_contact() { # ensure_contact <owner> <user>
  [ -n "$(contact_id "$1" "${2^}")" ] || api "$1" POST /data/io.cozy.contacts/ "{
    \"fullname\": \"${2^}\",
    \"email\": [{\"address\": \"$2@grist-drive.test\", \"primary\": true}],
    \"cozy\": [{\"url\": \"http://$2.$BASE\", \"primary\": true}]
  }" >/dev/null
}
for owner in alice bob erin frank gina; do
  for other in alice bob erin frank gina; do
    [ "$owner" = "$other" ] || ensure_contact "$owner" "$other"
  done
done
ensure_contact acme alice; ensure_contact acme frank; ensure_contact acme gina; ensure_contact acme erin

if api acme GET /sharings/drives | grep -q '"description":"Équipe"'; then
  echo "shared drive Équipe already there"
else
  api acme POST /sharings/drives "{\"data\": {\"type\": \"io.cozy.sharings\",
    \"attributes\": {\"name\": \"Équipe\", \"description\": \"Équipe\"},
    \"relationships\": {
      \"recipients\": {\"data\": [{\"id\": \"$(contact_id acme Alice)\", \"type\": \"io.cozy.contacts\"}, {\"id\": \"$(contact_id acme Frank)\", \"type\": \"io.cozy.contacts\"}]},
      \"read_only_recipients\": {\"data\": [{\"id\": \"$(contact_id acme Gina)\", \"type\": \"io.cozy.contacts\"}]}
    }}}" >/dev/null && echo "shared drive Équipe created"
fi
# A second drive, for the moves from one drive to another (S12): alice and erin write in it
if api acme GET /sharings/drives | grep -q '"description":"Projet"'; then
  echo "shared drive Projet already there"
else
  api acme POST /sharings/drives "{\"data\": {\"type\": \"io.cozy.sharings\",
    \"attributes\": {\"name\": \"Projet\", \"description\": \"Projet\"},
    \"relationships\": {
      \"recipients\": {\"data\": [{\"id\": \"$(contact_id acme Alice)\", \"type\": \"io.cozy.contacts\"}, {\"id\": \"$(contact_id acme Erin)\", \"type\": \"io.cozy.contacts\"}]}
    }}}" >/dev/null && echo "shared drive Projet created"
fi

for u in alice bob erin frank gina; do ./scripts/add-user.sh "$u" acme; done
./scripts/add-user.sh dave beta

./scripts/ldap-groups.sh

# The members accept the drives in Drive (a browser): a move into a drive needs it (e2e/moves.test.ts)
node scripts/accept-drives.cjs alice frank gina erin
