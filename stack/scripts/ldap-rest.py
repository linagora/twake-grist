"""One call to ldap-rest, signed as its auth/hmac plugin checks it:
METHOD|path with query|timestamp ms|sha256 of the body (empty without one).

    python3 scripts/ldap-rest.py <METHOD> <path under /api> [json body]

The service is grist-drive-scripts, with the secret LDAP_REST_HMAC_SECRET of .env.
Prints the body of the answer; exits 1 on an HTTP error.
"""
import hashlib
import hmac
import os
import sys
import time
import urllib.error
import urllib.request

method, path = sys.argv[1], "/api" + sys.argv[2]
body = sys.argv[3].encode() if len(sys.argv) > 3 else b""
base = os.environ.get("LDAP_REST_URL", "http://127.0.0.1:4688")
now = str(int(time.time() * 1000))
digest = hashlib.sha256(body).hexdigest() if body else ""
signature = hmac.new(os.environ["LDAP_REST_HMAC_SECRET"].encode(), f"{method}|{path}|{now}|{digest}".encode(),
                     hashlib.sha256).hexdigest()
request = urllib.request.Request(base + path, data=body or None, method=method, headers={
    "Authorization": f"HMAC-SHA256 grist-drive-scripts:{now}:{signature}",
    "Content-Type": "application/json", "Accept": "application/json",
})
try:
    with urllib.request.urlopen(request, timeout=15) as res:
        sys.stdout.write(res.read().decode())
except urllib.error.HTTPError as err:
    sys.stderr.write(f"{method} {path}: {err.code} {err.read().decode()}\n")
    sys.exit(1)
