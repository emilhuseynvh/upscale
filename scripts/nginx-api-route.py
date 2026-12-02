#!/usr/bin/env python3
"""Routes /api/ straight to the backend in the miqyas nginx site (idempotent).

Large uploads and downloads must not pass through the Next.js rewrite proxy, which cuts requests off after 30s.
"""
import shutil
import subprocess
import sys

PATH = "/etc/nginx/sites-enabled/miqyas"
BLOCK = """    location /api/ {
        proxy_pass http://127.0.0.1:3401;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_request_buffering off;
        proxy_buffering off;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }

"""

conf = open(PATH).read()
if "location /api/" in conf:
    print("already routed")
    sys.exit(0)

marker = "    location / {"
if conf.count(marker) != 1:
    sys.exit("unexpected nginx config layout; not changing it")

shutil.copy(PATH, "/root/miqyas.nginx.bak")
open(PATH, "w").write(conf.replace(marker, BLOCK + marker))
if subprocess.run(["nginx", "-t"], capture_output=True).returncode != 0:
    shutil.copy("/root/miqyas.nginx.bak", PATH)
    sys.exit("nginx test failed; restored previous config")
subprocess.run(["systemctl", "reload", "nginx"], check=True)
print("routed /api/ to backend")
