#!/usr/bin/env bash
# Creates the groups of the organizations through ldap-rest, rerunnable. Each
# write publishes b2b.group.* (created, member.added), which the stack and the
# side service read. Run it once the instances exist (setup.sh does): the stack
# copies a group to the instances of its organization, and events are not replayed.
#   scripts/ldap-groups.sh
# ldap-rest gives a group a generated id: it is printed with the id the stack
# keeps for it (b2b-group-<hash>, the id of its document in the contacts).
# The calls are signed in HMAC (scripts/ldap-rest.py), as the side service signs its own.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source ./.env; set +a

api() { python3 scripts/ldap-rest.py "$@"; }
field() { python3 -c 'import sys,json;print(json.load(sys.stdin)'"$1"')'; }

ensure_group() { # ensure_group <org> <name> <uid>...
  local org=$1 name=$2 id; shift 2
  local search
  search=$(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1]))' "$name")
  id=$(api GET "/v1/organizations/$org/groups?search=$search" |
    python3 -c 'import sys,json;print(next((g["id"] for g in json.load(sys.stdin)["groups"] if g["displayName"]==sys.argv[1]),""))' "$name")
  [ -n "$id" ] || id=$(api POST "/v1/organizations/$org/groups" "$(python3 -c 'import sys,json;print(json.dumps({"name":sys.argv[1]}))' "$name")" | field '["id"]')
  local have missing
  have=$(api GET "/v1/organizations/$org/groups/$id/members?limit=1000" | python3 -c 'import sys,json;print(*(m["uid"] for m in json.load(sys.stdin)["members"]))')
  missing=$(python3 -c 'import sys,json;print(json.dumps([u for u in sys.argv[2:] if u not in sys.argv[1].split()]))' "$have" "$@")
  [ "$missing" = "[]" ] || api POST "/v1/organizations/$org/groups/$id/members" "{\"usernames\":$missing}" >/dev/null
  echo "$org/$id $name ($*) stack id b2b-group-$(printf '%s\0%s' "$org" "$id" | sha256sum | cut -c1-32)"
}

ensure_group acme "Équipe RH" alice bob erin
