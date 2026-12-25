#!/bin/bash
# Runs the built proxy image against a stub upstream and checks the trusted-ingress behaviour with real requests (CI,
# "Check the Caddy proxy image"; the Mac has no Docker). Usage: scripts/check-caddy-proxy.sh IMAGE
#
# The image runs through its own entrypoint and its own Caddyfile, changed in two places only: the tailnet site's tls
# block becomes `tls internal` (no Cloudflare, no network) and its HTTPS port 18443 (something on the runner sometimes
# holds 443), bound to 127.0.0.2 and 127.0.0.3 instead of the tailnet addresses. The stub upstream on 127.0.0.1:8090
# says whether X-CineFilm-Trusted equals the fake CI secret and which forwarding headers it saw; it never echoes it.
#
# Checks: the recovery site (127.0.0.1:8097): Host localhost:N and 127.0.0.1 reach the app with the secret, any other Host
# and every forwarding or Tailscale-* header (an empty X-Forwarded-For included) is 403, a client's own X-CineFilm-Trusted
# is replaced. The tailnet site: a request carrying Tailscale-Funnel-Request is 403 even with Host set to the domain, a
# plain one reaches the app with the secret, a client's own header is replaced. The access logs never show a client's
# X-CineFilm-Trusted value, nor the secret, even after a client drops a stream mid-body (Caddy's own WARN, default logger).
# The public site (127.0.0.1:8750), first with CINEFILM_PUBLIC_HOST set: the secret never reaches the app (the right one
# sent by the client included), Host and X-Forwarded-Host are the fixed name, X-Forwarded-Proto is https, the client's
# address arrives as Funnel would send it with 127.0.0.1 appended, /actuator however written is 404, robots.txt and
# the noindex header, no HSTS (the app's is removed), a body over 64,000 bytes is 413 (declared length or chunked),
# a deep link, a byte range and an early first byte; it does not answer on 127.0.0.2.
# Then without the name (a second container): every request to it is 403 and the other two sites still answer.
# Exit 0 when every check holds, 1 on the first mismatch (never printing a secret), 4 on misuse.

set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/.." && pwd)"
SECRET="TestOnlyIngressSecretNotARealOne0123456789"
DOMAIN="cinefilm.example.test"
PUBLIC_HOST="cinefilm-host.example-net.ts.net"
HTTPS_PORT=18443
NAME="cinefilm-proxy-check-$$"

# test_copy IN OUT: the Caddyfile with the tls { ... } block of the tailnet site replaced by `tls internal`, and the
# HTTPS port moved from 443 to HTTPS_PORT.
test_copy() {
    awk -v port="$HTTPS_PORT" '/^\thttps_port 443$/{print "\thttps_port " port; next}
        /^\ttls \{/{print "\ttls internal"; skip=1; next} skip&&/^\t\}/{skip=0; next} !skip' "$1" > "$2"
}

# port_free ADDRESS PORT: non-zero only when something already listens there (an address this host lacks counts as free).
port_free() {
    python3 -c 'import errno, socket, sys
s = socket.socket()
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
try:
    s.bind((sys.argv[1], int(sys.argv[2])))
except OSError as error:
    sys.exit(1 if error.errno == errno.EADDRINUSE else 0)' "$1" "$2"
}

# When sourced (the shell test), only the functions above are wanted.
if [[ "${BASH_SOURCE[0]}" != "$0" ]]; then return 0; fi

IMAGE="${1:-}"
[[ -n "$IMAGE" ]] || { echo "usage: check-caddy-proxy.sh IMAGE" >&2; exit 4; }

TMP="$(mktemp -d)"
STUB_PID=""
cleanup() {
    docker rm -f "$NAME" >/dev/null 2>&1
    [[ -n "$STUB_PID" ]] && kill "$STUB_PID" 2>/dev/null
    rm -rf "$TMP"
}
trap cleanup EXIT

failures=0
fail() { echo "FAIL $*" >&2; failures=$((failures + 1)); }
pass() { echo "ok   $*"; }

# expect NAME WANT_CODE WANT_BODY_OR_EMPTY CURL_ARGS...: one request; the body is compared, never printed on a mismatch.
expect() {
    local name="$1" want_code="$2" want_body="$3"; shift 3
    local code
    code="$(curl -sS -k --max-time 10 -o "$TMP/body" -w '%{http_code}' "$@" 2>/dev/null)" || code="000"
    if [[ "$code" != "$want_code" ]]; then fail "${name}: status ${code}, wanted ${want_code}"; return; fi
    if [[ -n "$want_body" ]] && [[ "$(cat "$TMP/body")" != "$want_body" ]]; then
        fail "${name}: the app saw '$(cat "$TMP/body")', wanted '${want_body}'"; return
    fi
    pass "$name"
}

# seen NAME WANT_LINE CURL_ARGS...: the headers the app was sent (/headers) hold exactly this line.
seen() {
    local name="$1" want="$2"; shift 2
    curl -sS -k --max-time 10 -o "$TMP/body" "$@" 2>/dev/null
    if grep -qxF -- "$want" "$TMP/body"; then pass "$name"; else fail "${name}: the app did not see '${want}'"; fi
}

# answered NAME CURL_ARGS...: the response headers carry noindex and no HSTS at all.
answered() {
    local name="$1"; shift
    curl -sS -k --max-time 10 -D "$TMP/head" -o /dev/null "$@" 2>/dev/null
    tr -d '\r' < "$TMP/head" > "$TMP/head.lf"
    if ! grep -qi '^strict-transport-security:' "$TMP/head.lf" && grep -qix 'x-robots-tag: noindex' "$TMP/head.lf"; then
        pass "$name"
    else
        fail "${name}: there is an HSTS header, or no X-Robots-Tag"
    fi
}

test_copy "$REPO/deploy/caddy/Caddyfile" "$TMP/Caddyfile"
if ! grep -q '^	tls internal' "$TMP/Caddyfile" || grep -q 'cloudflare' "$TMP/Caddyfile" \
    || ! grep -q "^	https_port ${HTTPS_PORT}$" "$TMP/Caddyfile"; then
    echo "check-caddy-proxy: could not swap the tls block and the HTTPS port" >&2; exit 1
fi

for listener in 127.0.0.1:8090 127.0.0.1:8097 127.0.0.1:8750 "127.0.0.2:${HTTPS_PORT}" "127.0.0.3:${HTTPS_PORT}"; do
    if ! port_free "${listener%:*}" "${listener##*:}"; then
        echo "check-caddy-proxy: the port is taken: something already listens on ${listener}" >&2; exit 1
    fi
done

CI_SECRET="$SECRET" python3 "$HERE/caddy-proxy-stub.py" 8090 &
STUB_PID=$!
stub_ready=no
for _ in $(seq 1 50); do
    if [[ "$(curl -s --max-time 2 http://127.0.0.1:8090/)" == unmatched ]]; then stub_ready=yes; break; fi
    sleep 0.1
done
[[ "$stub_ready" == yes ]] || { echo "check-caddy-proxy: the stub upstream never answered" >&2; exit 1; }

R=http://127.0.0.1:8097/
P=http://127.0.0.1:8750/
T="https://${DOMAIN}:${HTTPS_PORT}/"
RESOLVE=(--resolve "${DOMAIN}:${HTTPS_PORT}:127.0.0.2")

# start_proxy PUBLIC_HOST: the image through its own entrypoint (blank: the public site is shut), waiting for all three.
start_proxy() {
    docker run -d --name "$NAME" --network host \
        -e CINEFILM_DOMAIN="$DOMAIN" -e CINEFILM_TAILNET_IPV4=127.0.0.2 -e CINEFILM_TAILNET_IPV6=127.0.0.3 \
        -e CLOUDFLARE_API_TOKEN=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA -e CINEFILM_INGRESS_SECRET="$SECRET" \
        -e CINEFILM_PUBLIC_HOST="$1" -v "$TMP/Caddyfile:/etc/caddy/Caddyfile:ro" "$IMAGE" >/dev/null \
        || { echo "check-caddy-proxy: the proxy container did not start" >&2; exit 1; }
    local ready=no
    for _ in $(seq 1 60); do
        if curl -sS -k --max-time 2 -o /dev/null "$R" 2>/dev/null && curl -sS -k --max-time 2 -o /dev/null "$P" 2>/dev/null \
            && curl -sS -k --max-time 2 -o /dev/null "${RESOLVE[@]}" "$T" 2>/dev/null; then ready=yes; break; fi
        sleep 1
    done
    if [[ "$ready" != yes ]]; then
        echo "check-caddy-proxy: the proxy never answered (look below for 'address already in use': a port is taken)" >&2
        docker logs --tail 40 "$NAME" >&2; exit 1
    fi
}

start_proxy "$PUBLIC_HOST"

# The recovery site.
expect "recovery: Host 127.0.0.1:8097 (curl's own)" 200 matched "$R"
expect "recovery: Host localhost:18097" 200 matched -H 'Host: localhost:18097' "$R"
expect "recovery: Host 127.0.0.1" 200 matched -H 'Host: 127.0.0.1' "$R"
expect "recovery: a client's wrong secret is replaced" 200 matched -H 'X-CineFilm-Trusted: leakcheck-value' "$R"
expect "recovery: Host evil.test is refused" 403 "" -H 'Host: evil.test' "$R"
expect "recovery: Host localhost.evil.test is refused" 403 "" -H 'Host: localhost.evil.test' "$R"
for h in 'X-Forwarded-For: 1.2.3.4' 'X-Forwarded-For;' 'X-Forwarded-Proto: https' 'X-Forwarded-Host: x' 'Forwarded: for=1.2.3.4' \
    'X-Real-Ip: 1.2.3.4' 'Tailscale-Funnel-Request: ?1' 'Tailscale-User-Login: a@b.c' 'Tailscale-User-Name: a' \
    'Tailscale-User-Profile-Pic: x' 'Tailscale-Headers-Info: x' 'Tailscale-App-Capabilities: x'; do
    expect "recovery: ${h%%[:;]*} is refused" 403 "" -H "$h" "$R"
done

# The tailnet site (tls internal here, the same routes): Funnel's marker with the domain as Host is refused.
expect "tailnet: a plain request reaches the app with the secret" 200 matched "${RESOLVE[@]}" "$T"
expect "tailnet: a client's wrong secret is replaced" 200 matched "${RESOLVE[@]}" -H 'X-CineFilm-Trusted: leakcheck-value' "$T"
expect "tailnet: Funnel's marker is refused with Host set to the domain" 403 "" "${RESOLVE[@]}" -H "Host: ${DOMAIN}" -H 'Tailscale-Funnel-Request: ?1' "$T"

# The public site, open.
seen "public: no secret is added" "trusted: absent" "${P}headers"
for forged in "X-CineFilm-Trusted: ${SECRET}" 'x-cinefilm-TRUSTED: leakcheck-value' 'X-CINEFILM-TRUSTED: leakcheck-value'; do
    seen "public: the client's ${forged%%:*} is deleted" "trusted: absent" -H "$forged" "${P}headers"
done
seen "public: Host is the fixed name" "Host: ${PUBLIC_HOST}" -H 'Host: localhost' "${P}headers"
seen "public: X-Forwarded-Host is the fixed name" "X-Forwarded-Host: ${PUBLIC_HOST}" -H 'X-Forwarded-Host: evil.test' -H 'Host: evil.test' "${P}headers"
seen "public: X-Forwarded-Proto is https" "X-Forwarded-Proto: https" -H 'X-Forwarded-Proto: http' "${P}headers"
seen "public: Funnel's client address is kept, the loopback peer appended" "X-Forwarded-For: 203.0.113.7, 127.0.0.1" -H 'X-Forwarded-For: 203.0.113.7' "${P}headers"
seen "public: an IPv6 client address is kept" "X-Forwarded-For: 2001:db8::7, 127.0.0.1" -H 'X-Forwarded-For: 2001:db8::7' "${P}headers"
seen "public: without one, only the loopback peer" "X-Forwarded-For: 127.0.0.1" "${P}headers"
for gone in X-Forwarded-Port Forwarded X-Real-Ip; do
    seen "public: the client's ${gone} is deleted" "${gone}: -" -H "${gone}: 1234" "${P}headers"
done

for path in actuator actuator/ actuator/health actuator/info ACTUATOR/Info '%61ctuator/info' 'actuator%2Finfo' \
    /actuator//info api/../actuator/info 'api/%2e%2e/actuator/info' 'actuator;x=1/info' 'x;/actuator/info' 'actuator/info?x=1'; do
    expect "public: /${path} is not found" 404 "" --path-as-is "${P}${path}"
done
expect "public: a path that only starts like it reaches the app" 200 unmatched "${P}actuatorial"
expect "public: a deep link reaches the app" 200 unmatched "${P}films/12"
expect "public: robots.txt disallows everything" 200 "$(printf 'User-agent: *\nDisallow: /')" "${P}robots.txt"
answered "public: a proxied response carries noindex and not the app's HSTS" "${P}films/12"
answered "public: the 404 carries them too" "${P}actuator/info"
answered "public: robots.txt carries them too" "${P}robots.txt"
# Bodies: a health record at its largest passes; over the cap is 413, with a Content-Length and without one.
head -c 60000 /dev/zero | tr '\0' a > "$TMP/ordinary"
head -c 70000 /dev/zero | tr '\0' a > "$TMP/oversized"
expect "public: an ordinary body passes" 200 "read 60000" -H 'Expect:' --data-binary "@$TMP/ordinary" "${P}body"
expect "public: an oversized body is refused" 413 "" -H 'Expect:' --data-binary "@$TMP/oversized" "${P}body"
expect "public: an oversized chunked body is refused" 413 "" -H 'Expect:' -H 'Transfer-Encoding: chunked' --data-binary "@$TMP/oversized" "${P}body"
expect "public: a byte range passes through" 206 2345 -H 'Range: bytes=2-5' "${P}bytes"
curl -sS --max-time 1 -o "$TMP/early" "${P}slow" 2>/dev/null
if [[ -s "$TMP/early" ]]; then pass "public: a long response is not held back"; else fail "public: nothing of the long response arrived in a second"; fi
expect "public: it listens on 127.0.0.1 only" 000 "" http://127.0.0.2:8750/

# The other two sites forward what they did before.
curl -sS -k --max-time 10 -o "$TMP/body" "${RESOLVE[@]}" -H 'X-Forwarded-For: 203.0.113.7' "${T}headers" 2>/dev/null
if grep -q '^X-Forwarded-For: ' "$TMP/body" && ! grep -q '203\.0\.113\.7' "$TMP/body"; then
    pass "tailnet: a client's X-Forwarded-For is replaced"
else
    fail "tailnet: a client's X-Forwarded-For got through"
fi

# A client that gives up mid-stream makes the proxy log "aborting with incomplete response" with the upstream request
# (after header_up, so it holds the secret) in Caddy's own default logger, which the site log filters do not cover.
curl -sS -k --max-time 1 -o /dev/null "${R}slow" 2>/dev/null
curl -sS -k --max-time 1 -o /dev/null "${P}slow" 2>/dev/null
curl -sS -k --max-time 1 -o /dev/null "${RESOLVE[@]}" "${T}slow" 2>/dev/null
sleep 2

# The logs never carry a client's X-CineFilm-Trusted value.
sleep 1
docker logs "$NAME" > "$TMP/logs" 2>&1
if grep -q 'leakcheck-value' "$TMP/logs"; then fail "the access log shows a client's X-CineFilm-Trusted value"; else pass "the access log never shows X-CineFilm-Trusted"; fi
if grep -q "$SECRET" "$TMP/logs"; then fail "the access log shows the secret"; else pass "the access log never shows the secret"; fi
if ! grep -q '"request"' "$TMP/logs"; then fail "no access log lines were found (the log check proved nothing)"; fi
if ! grep -q 'aborting with incomplete response' "$TMP/logs"; then fail "no aborted-stream line was logged (the secret-in-WARN check proved nothing)"; else pass "an aborted stream was logged (and without the secret)"; fi

# The public site, shut: the name is not set. Nothing else changes.
docker rm -f "$NAME" >/dev/null 2>&1
start_proxy ""
for path in "" films/12 api/session robots.txt actuator/health; do
    expect "shut: /${path} is refused" 403 Forbidden "${P}${path}"
done
expect "shut: the fixed name, the secret and a POST change nothing" 403 Forbidden -X POST -H "Host: ${PUBLIC_HOST}" -H "X-CineFilm-Trusted: ${SECRET}" "${P}api/session"
answered "shut: the refusal carries noindex and no HSTS" "$P"
expect "shut: the recovery site still answers" 200 matched "$R"
expect "shut: the tailnet site still answers" 200 matched "${RESOLVE[@]}" "$T"
docker logs "$NAME" > "$TMP/logs" 2>&1
if grep -q "$SECRET" "$TMP/logs"; then fail "the shut site's log shows the secret"; else pass "the shut site's log never shows the secret"; fi

if [[ "$failures" -gt 0 ]]; then echo "check-caddy-proxy: ${failures} check(s) failed" >&2; exit 1; fi
echo "check-caddy-proxy: all checks passed"
