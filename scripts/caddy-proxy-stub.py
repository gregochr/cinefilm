#!/usr/bin/env python3
"""Stand-in for the app behind the Caddy proxy, for scripts/check-caddy-proxy.sh and its test.

Usage: caddy-proxy-stub.py PORT       (secret to expect in the environment variable CI_SECRET)

Answers every GET (except /slow, a 10-second drip of 500 KB) with the single word "matched" when the X-CineFilm-Trusted header equals CI_SECRET and "unmatched"
otherwise. It never echoes the header's value, so a failing check cannot print a secret.
"""
import http.server
import os
import sys
import time

SECRET = os.environ["CI_SECRET"]


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/slow":
            self.slow()
            return
        body = b"matched" if self.headers.get("X-CineFilm-Trusted") == SECRET else b"unmatched"
        self.send_response(200)
        self.send_header("Content-Type", "text/plain")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def slow(self):
        """A long body written slowly, so a client that gives up mid-stream makes the proxy abort the copy."""
        self.send_response(200)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(50 * 1024 * 10))
        self.end_headers()
        try:
            for _ in range(50):
                self.wfile.write(b"x" * 10 * 1024)
                self.wfile.flush()
                time.sleep(0.2)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    http.server.ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
