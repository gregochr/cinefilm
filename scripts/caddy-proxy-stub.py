#!/usr/bin/env python3
"""Stand-in for the app behind the Caddy proxy, for scripts/check-caddy-proxy.sh and its test.

Usage: caddy-proxy-stub.py PORT       (secret to expect in the environment variable CI_SECRET)

Answers every GET with the single word "matched" when the X-CineFilm-Trusted header equals CI_SECRET and "unmatched"
otherwise. It never echoes the header's value, so a failing check cannot print a secret.
"""
import http.server
import os
import sys

SECRET = os.environ["CI_SECRET"]


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = b"matched" if self.headers.get("X-CineFilm-Trusted") == SECRET else b"unmatched"
        self.send_response(200)
        self.send_header("Content-Type", "text/plain")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    http.server.ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
