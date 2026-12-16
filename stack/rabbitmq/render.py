"""Render the RabbitMQ definitions: the exchanges the platform owns, and the
user of the stack (loading definitions skips the default user of the image)."""
import base64
import hashlib
import json
import os
import sys

password = os.environ["RABBITMQ_PASSWORD"]
salt = os.urandom(4)
digest = hashlib.sha256(salt + password.encode()).digest()
definitions = {
    "users": [{"name": "twake", "password_hash": base64.b64encode(salt + digest).decode(),
               "hashing_algorithm": "rabbit_password_hashing_sha256", "tags": ["administrator"]}],
    "vhosts": [{"name": "/"}],
    "permissions": [{"user": "twake", "vhost": "/", "configure": ".*", "write": ".*", "read": ".*"}],
    "exchanges": [
        {"name": name, "vhost": "/", "type": "topic", "durable": True, "auto_delete": False, "arguments": {}}
        for name in ("auth", "settings", "b2b", "activity", "drive")
    ],
}
json.dump(definitions, open(sys.argv[1], "w"), indent=1)
print(f"rendered {sys.argv[1]}")
