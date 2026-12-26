#!/usr/bin/env python3
"""Stand-in for the app behind the Caddy proxy, for scripts/check-caddy-proxy.sh and its test.

Usage: caddy-proxy-stub.py PORT       (secret to expect in the environment variable CI_SECRET)

Answers every GET with the single word "matched" when the X-CineFilm-Trusted header equals CI_SECRET and "unmatched"
otherwise, except: /slow, a 10-second drip of 500 KB; /bytes, ten digits that honour one "Range: bytes=a-b"; and
/headers, one "name: value" line for each header in REPORTED ("-" when absent) and "trusted: absent|matched|unmatched".
A POST is answered "read N", the number of body bytes that arrived (declared length or chunked), once it has all of
them. It never echoes the X-CineFilm-Trusted value, so a failing check cannot print a secret.
"""
import http.server
import os
import sys
import time

SECRET = os.environ["CI_SECRET"]
# What the app reads or is told by the proxy (never X-CineFilm-Trusted).
REPORTED = ("Host", "X-Forwarded-For", "X-Forwarded-Host", "X-Forwarded-Proto", "X-Forwarded-Port", "Forwarded",
            "X-Real-Ip")


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/slow":
            self.slow()
            return
        if self.path == "/bytes":
            self.bytes()
            return
        if self.path == "/headers":
            self.reply(200, self.report())
            return
        self.reply(200, self.trust().encode())

    def do_POST(self):
        length = self.body_length()
        if length is None:
            # The proxy gave up on the body part way: there is nobody to answer.
            self.close_connection = True
            return
        self.reply(200, f"read {length}".encode())

    def body_length(self):
        """Reads the whole body; None when it stops short."""
        if self.headers.get("Transfer-Encoding", "").lower() != "chunked":
            declared = int(self.headers.get("Content-Length", "0"))
            return declared if len(self.rfile.read(declared)) == declared else None
        total = 0
        while True:
            line = self.rfile.readline()
            if not line.strip():
                return None
            size = int(line.split(b";")[0], 16)
            if size == 0:
                self.rfile.readline()
                return total
            if len(self.rfile.read(size)) != size:
                return None
            total += size
            self.rfile.readline()

    def trust(self):
        return "matched" if self.headers.get("X-CineFilm-Trusted") == SECRET else "unmatched"

    def report(self):
        lines = [f"{name}: {', '.join(self.headers.get_all(name) or ['-'])}" for name in REPORTED]
        lines.append("trusted: " + ("absent" if self.headers.get("X-CineFilm-Trusted") is None else self.trust()))
        return ("\n".join(lines) + "\n").encode()

    def bytes(self):
        data = b"0123456789"
        asked = self.headers.get("Range", "")
        if asked.startswith("bytes="):
            first, last = (int(n) for n in asked[6:].split("-"))
            self.reply(206, data[first:last + 1], {"Content-Range": f"bytes {first}-{last}/{len(data)}"})
        else:
            self.reply(200, data)

    def reply(self, status, body, extra=None):
        self.send_response(status)
        self.send_header("Content-Type", "text/plain")
        self.send_header("Content-Length", str(len(body)))
        # What Spring Security sends on a secure request, which the public site removes.
        self.send_header("Strict-Transport-Security", "max-age=31536000 ; includeSubDomains")
        for name, value in (extra or {}).items():
            self.send_header(name, value)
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
    http.server.ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()  # NOSONAR loopback only
