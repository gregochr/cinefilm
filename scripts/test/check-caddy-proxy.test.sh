#!/bin/bash
# Tests for the parts of scripts/check-caddy-proxy.sh that run without Docker: the Caddyfile copy it runs, the stub
# upstream it runs against, and its failure paths. The real requests run in CI (the Mac has no Docker).

set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
# shellcheck source=scripts/test/helpers.sh
. "${HERE}/helpers.sh"

TMP="$(mktemp -d)"
STUB_PID=""
trap '[ -n "$STUB_PID" ] && kill "$STUB_PID" 2>/dev/null; rm -rf "$TMP"' EXIT
CHECK="$REPO/scripts/check-caddy-proxy.sh"

# --- the Caddyfile copy: only the tailnet site's tls block and the HTTPS port change -------------------------------------
# shellcheck source=scripts/check-caddy-proxy.sh
. "$CHECK"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
test_copy "$REPO/deploy/caddy/Caddyfile" "$TMP/Caddyfile"
assert_file_has "the copy uses an internal certificate" "$TMP/Caddyfile" "	tls internal"
assert_file_lacks "the copy has no Cloudflare" "$TMP/Caddyfile" "cloudflare"
assert_file_lacks "the copy has no resolvers line" "$TMP/Caddyfile" "resolvers"
assert_file_has "the funnel refusal is untouched" "$TMP/Caddyfile" "@funnel header Tailscale-Funnel-Request *"
assert_file_has "the recovery site is untouched" "$TMP/Caddyfile" "http://:8097 {"
assert_file_has "the public site is untouched" "$TMP/Caddyfile" "http://:8750 {"
assert_file_has "the copy moves HTTPS off 443" "$TMP/Caddyfile" "	https_port 18443"
assert_file_lacks "the copy does not use 443" "$TMP/Caddyfile" "https_port 443"
assert_file_has "the real Caddyfile keeps 443" "$REPO/deploy/caddy/Caddyfile" "	https_port 443"
assert_eq "everything else is identical (the diff is the port and the tls block only)" "7" \
    "$(diff "$REPO/deploy/caddy/Caddyfile" "$TMP/Caddyfile" | grep -c '^[<>]')"

# --- the stub upstream: matched / unmatched, never the value -------------------------------------------------------------
CI_SECRET=SomeFakeSecretForTheStubTest0123456789 python3 "$REPO/scripts/caddy-proxy-stub.py" 18091 &
STUB_PID=$!
for _ in $(seq 1 50); do curl -s -o /dev/null http://127.0.0.1:18091/ 2>/dev/null && break; sleep 0.1; done
assert_eq "the stub says matched for the right secret" "matched" \
    "$(curl -s -H 'X-CineFilm-Trusted: SomeFakeSecretForTheStubTest0123456789' http://127.0.0.1:18091/)"
assert_eq "the stub says unmatched for a wrong secret" "unmatched" "$(curl -s -H 'X-CineFilm-Trusted: wrong' http://127.0.0.1:18091/)"
assert_eq "the stub says unmatched for none" "unmatched" "$(curl -s http://127.0.0.1:18091/)"
assert_eq "the stub says unmatched for an empty one" "unmatched" "$(curl -s -H 'X-CineFilm-Trusted;' http://127.0.0.1:18091/)"
assert_not_contains "the stub never echoes the secret" "$(curl -si -H 'X-CineFilm-Trusted: SomeFakeSecretForTheStubTest0123456789' http://127.0.0.1:18091/)" "SomeFake"

HEADERS="$(curl -s -H 'X-CineFilm-Trusted: SomeFakeSecretForTheStubTest0123456789' -H 'X-Forwarded-For: 203.0.113.7' http://127.0.0.1:18091/headers)"
assert_contains "/headers reports the forwarding headers" "$HEADERS" "X-Forwarded-For: 203.0.113.7"
assert_contains "/headers says - for an absent one" "$HEADERS" "X-Real-Ip: -"
assert_contains "/headers says the secret matched" "$HEADERS" "trusted: matched"
assert_not_contains "/headers never echoes the secret" "$HEADERS" "SomeFake"
assert_contains "/headers says a secret is absent" "$(curl -s http://127.0.0.1:18091/headers)" "trusted: absent"
assert_eq "a POST is answered with the bytes read" "read 5" "$(curl -s -H 'Expect:' --data-binary 'abcde' http://127.0.0.1:18091/body)"
assert_eq "a chunked POST is read too" "read 70000" \
    "$(head -c 70000 /dev/zero | curl -s -H 'Expect:' -H 'Transfer-Encoding: chunked' --data-binary @- http://127.0.0.1:18091/body)"
assert_eq "/bytes answers a range" "2345" "$(curl -s -H 'Range: bytes=2-5' http://127.0.0.1:18091/bytes)"
assert_eq "/bytes without a range is whole" "0123456789" "$(curl -s http://127.0.0.1:18091/bytes)"

assert_eq "/slow starts a 200 response and keeps dripping" "200" "$(curl -s --max-time 1 -o /dev/null -w '%{http_code}' http://127.0.0.1:18091/slow)"

# --- failure paths -----------------------------------------------------------------------------------------------------------
OUT="$(bash "$CHECK" 2>&1)"; RC=$?
assert_eq "no image: exit 4" "4" "$RC"
mkdir -p "$TMP/bin"
printf '#!/bin/bash\nexit 1\n' > "$TMP/bin/docker"
chmod +x "$TMP/bin/docker"
OUT="$(PATH="$TMP/bin:$PATH" bash "$CHECK" some-image 2>&1)"; RC=$?
assert_eq "a container that will not start: exit 1" "1" "$RC"
assert_contains "says so" "$OUT" "did not start"
assert_not_contains "the failure prints no secret" "$OUT" "TestOnlyIngress"

# --- a taken port is named before anything is started ------------------------------------------------------------------------
kill "$STUB_PID" 2>/dev/null; wait "$STUB_PID" 2>/dev/null
CI_SECRET=unused python3 "$REPO/scripts/caddy-proxy-stub.py" 8750 &
STUB_PID=$!
for _ in $(seq 1 50); do curl -s -o /dev/null http://127.0.0.1:8750/ 2>/dev/null && break; sleep 0.1; done
if port_free 127.0.0.1 8750; then bad "a port something listens on is taken"; else ok "a port something listens on is taken"; fi
if port_free 127.0.0.1 18092; then ok "a port nothing listens on is free"; else bad "port 18092 counted as taken"; fi
OUT="$(PATH="$TMP/bin:$PATH" bash "$CHECK" some-image 2>&1)"; RC=$?
assert_eq "a taken port: exit 1" "1" "$RC"
assert_contains "names the taken port" "$OUT" "something already listens on 127.0.0.1:8750"

finish_tests
