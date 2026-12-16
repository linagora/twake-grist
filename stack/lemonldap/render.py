"""Render the LemonLDAP config of the stack from the Twake Workplace LDAP template.

Usage: python3 render.py <lmConf-1.json.ldap.template> <out lmConf-1.json> <out bootstrap.ldif>
Secrets come from the environment (../.env); fresh OIDC signing keys are generated.
The Workplace checkout is only read.
"""

import copy
import json
import os
import subprocess
import sys
import tempfile

# The hosts of the stack, from ../.env
DOMAIN = os.environ["STACK_DOMAIN"]
PORTAL = f"http://auth.{DOMAIN}:4682/"
GRIST = f"http://grist.{DOMAIN}:4681"
COZY_PORT = 4680
BASE_DN = "dc=grist-drive,dc=test"
B2B_DN = f"ou=b2b,{BASE_DN}"
ORGS = ["acme", "beta"]
# The people of the user stories, with their organization. carol has an LDAP
# entry but no instance until she is given one.
USERS = [
    ("alice", "Alice", "Martin", "acme"),
    ("bob", "Bob", "Durand", "acme"),
    ("carol", "Carol", "Petit", "acme"),
    ("dave", "Dave", "Moreau", "beta"),
    ("erin", "Erin", "Lefebvre", "acme"),
    ("frank", "Frank", "Garcia", "acme"),
    ("gina", "Gina", "Roux", "acme"),
]

template, conf_out, ldif_out = sys.argv[1:4]
env = os.environ
raw = open(template).read().replace("${BASE_DOMAIN}", DOMAIN).replace("${LDAP_BASE_DN}", BASE_DN)
conf = json.loads(raw)

with tempfile.TemporaryDirectory() as tmp:
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "365",
                    "-subj", "/CN=grist-drive", "-keyout", f"{tmp}/k.pem", "-out", f"{tmp}/c.pem"],
                   check=True, capture_output=True)
    conf["oidcServicePrivateKeySig"] = open(f"{tmp}/k.pem").read()
    conf["oidcServicePublicKeySig"] = open(f"{tmp}/c.pem").read()
for key in ("oidcServiceOldPrivateKeySig", "oidcServiceOldPublicKeySig"):
    conf.pop(key, None)
conf["oidcServiceKeyIdSig"] = "grist-drive"

conf["portal"] = PORTAL
conf["domain"] = DOMAIN
conf["cookieName"] = "lemonldapgrist"
conf["ldapServer"] = "ldap://openldap"
conf["managerDn"] = f"cn=admin,{BASE_DN}"
conf["managerPassword"] = env["LDAP_ADMIN_PASSWORD"]
conf["ldapBase"] = B2B_DN
conf["ldapExportedVars"]["workplaceFqdn"] = "twakeWorkspaceUrl"
conf["ldapExportedVars"]["organizationId"] = "twakeOrganizationId"

# The grist client takes the place of the docs one of the template
options = conf["oidcRPMetaDataOptions"]
options["grist"] = copy.deepcopy(options.pop("docs"))
exported = conf["oidcRPMetaDataExportedVars"]
exported["grist"] = copy.deepcopy(exported.pop("docs"))
for section in ("oidcRPMetaDataMacros", "oidcRPMetaDataScopeRules", "oidcRPMetaDataOptionsExtraClaims"):
    if "docs" in conf.get(section, {}):
        conf[section]["grist"] = conf[section].pop("docs")
rp = options["grist"]
rp["oidcRPMetaDataOptionsClientID"] = "grist"
rp["oidcRPMetaDataOptionsClientSecret"] = env["GRIST_OIDC_SECRET"]
rp["oidcRPMetaDataOptionsRedirectUris"] = f"{GRIST}/oauth2/callback"
rp["oidcRPMetaDataOptionsPostLogoutRedirectUris"] = f"{GRIST}/"
rp.pop("oidcRPMetaDataOptionsLogoutUrl", None)
# Grist reads the claims in the userinfo (GRIST_IDP_EXTRA_PROPS), the id token
# carries them for token_exchange with the stack
rp["oidcRPMetaDataOptionsIDTokenForceClaims"] = 1
exported["grist"]["workplaceFqdn"] = "workplaceFqdn"
exported["grist"]["organizationId"] = "organizationId"

cozy = options["cozy"]
cozy["oidcRPMetaDataOptionsClientSecret"] = env["COZY_OIDC_SECRET"]
cozy["oidcRPMetaDataOptionsRedirectUris"] = f"http://oauthcallback.{DOMAIN}:{COZY_PORT}/oidc/redirect"
cozy["oidcRPMetaDataOptionsLogoutUrl"] = f"http://oauthcallback.{DOMAIN}:{COZY_PORT}/oidc/dev/logout"
cozy["oidcRPMetaDataOptionsPostLogoutRedirectUris"] = GRIST

with open(conf_out, "w") as f:
    json.dump(conf, f, indent=1)

entries = [f"dn: {B2B_DN}\nobjectClass: organizationalUnit\nou: b2b\n"]
for org in ORGS:
    entries.append(
        f"dn: ou={org},{B2B_DN}\nobjectClass: organizationalUnit\nobjectClass: twakeOrganization\n"
        f"ou: {org}\ntwakeOrgStatus: active\n"
    )
    for branch in ("users", "groups"):
        entries.append(f"dn: ou={branch},ou={org},{B2B_DN}\nobjectClass: organizationalUnit\nou: {branch}\n")
for uid, given, family, org in USERS:
    entries.append(
        f"dn: uid={uid},ou=users,ou={org},{B2B_DN}\nobjectClass: inetOrgPerson\nobjectClass: twakeAccount\n"
        f"uid: {uid}\ncn: {given} {family}\ngivenName: {given}\nsn: {family}\ndisplayName: {given} {family}\n"
        f"mail: {uid}@grist-drive.test\ntwakeOrganizationId: {org}\n"
        f"twakeWorkspaceUrl: {uid}.{DOMAIN}:{COZY_PORT}\nuserPassword: {env['USER_PASSWORD']}\n"
    )
with open(ldif_out, "w") as f:
    f.write("\n".join(entries))
print(f"rendered {conf_out} and {ldif_out}")
