"""A minimal apps registry for the stack: one app, built from APP_DIR.

cozy-stack asks `GET /registry/<slug>/<channel>/latest` or
`/registry/<slug>/<version>` for a version (its manifest, the URL and the
sha256 of the archive), then downloads the archive. The real registry would
serve the same manifest once the app is published there.
"""

import hashlib
import io
import json
import os
import tarfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

APP_DIR = os.environ.get("APP_DIR", "/app")
BASE_URL = os.environ.get("BASE_URL", "http://registry:8080")

manifest = json.load(open(os.path.join(APP_DIR, "manifest.webapp")))
SLUG = manifest["slug"]
VERSION = manifest["version"]

buffer = io.BytesIO()
with tarfile.open(fileobj=buffer, mode="w:gz") as tar:
    for name in sorted(os.listdir(APP_DIR)):
        tar.add(os.path.join(APP_DIR, name), arcname=name)
ARCHIVE = buffer.getvalue()
SHA256 = hashlib.sha256(ARCHIVE).hexdigest()

version_doc = {
    "slug": SLUG,
    "version": VERSION,
    "type": "webapp",
    "url": f"{BASE_URL}/registry/{SLUG}/{VERSION}/tarball/{SLUG}.tar.gz",
    "sha256": SHA256,
    "size": str(len(ARCHIVE)),
    "created_at": "2026-11-24T00:00:00Z",
    "manifest": manifest,
    "tar_prefix": "",
}
app_doc = {
    "slug": SLUG,
    "type": "webapp",
    "editor": manifest.get("editor", "Twake"),
    "versions": {"has_versions": True, "stable": [VERSION], "beta": [VERSION], "dev": [VERSION]},
    "latest_version": version_doc,
}


class Handler(BaseHTTPRequestHandler):
    def send_json(self, doc, status=200):
        body = json.dumps(doc).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):  # noqa: N802
        path = self.path.split("?")[0].rstrip("/")
        parts = path.split("/")
        if len(parts) < 3 or parts[1] != "registry" or parts[2] != SLUG:
            return self.send_json({"error": "not found"}, 404)
        if len(parts) == 3:
            return self.send_json(app_doc)
        if parts[-1] == "latest" or parts[3] == VERSION and len(parts) == 4:
            return self.send_json(version_doc)
        if parts[-1] == f"{SLUG}.tar.gz":
            self.send_response(200)
            self.send_header("Content-Type", "application/gzip")
            self.send_header("Content-Length", str(len(ARCHIVE)))
            self.end_headers()
            self.wfile.write(ARCHIVE)
            return None
        return self.send_json({"error": "not found"}, 404)

    def log_message(self, fmt, *args):
        print(fmt % args, flush=True)


if __name__ == "__main__":
    print(f"serving {SLUG} {VERSION} ({len(ARCHIVE)} bytes, sha256 {SHA256[:12]})", flush=True)
    ThreadingHTTPServer(("0.0.0.0", 8080), Handler).serve_forever()
