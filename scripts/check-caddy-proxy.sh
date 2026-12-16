#!/bin/bash
# Runs the built proxy image against a stub upstream and checks the trusted-ingress behaviour with real requests (CI,
# "Check the Caddy proxy image"; the Mac has no Docker). Usage: scripts/check-caddy-proxy.sh IMAGE
#
# The image's own Caddyfile runs unchanged except for the tailnet site's tls block, which becomes `tls internal` (no
# Cloudflare, no network), bound to 127.0.0.2 and 127.0.0.3 instead of the tailnet addresses. The stub upstream on
# 127.0.0.1:8090 answers "matched" only when X-CineFilm-Trusted equals the fake CI secret; it never echoes it.
#
# Checks: the recovery site (127.0.0.1:8097): Host localhost:N and 127.0.0.1 reach the app with the secret, any other Host
# and every forwarding or Tailscale-* header (an empty X-Forwarded-For included) is 403, a client's own X-CineFilm-Trusted
# is replaced. The tailnet site: a request carrying Tailscale-Funnel-Request is 403 even with Host set to the domain, a
# plain one reaches the app with the secret, a client's own header is replaced. The access logs never show a client's
# X-CineFilm-Trusted value, nor the secret, even after a client drops a stream mid-body (Caddy's own WARN, default logger).
# Exit 0 when every check holds, 1 on the first mismatch (never printing a secret), 4 on misuse.

set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/.." && pwd)"
SECRET="TestOnlyIngressSecretNotARealOne0123456789"
DOMAIN="cinefilm.example.test"
NAME="cinefilm-proxy-check-$$"

# tls_internal_copy IN OUT: the Caddyfile with the tls { ... } block of the tailnet site replaced by `tls internal`.
tls_internal_copy() {
    awk '/^\ttls \{/{print "\ttls internal"; skip=1; next} skip&&/^\t\}/{skip=0; next} !skip' "$1" > "$2"
}

# When sourced (the shell test), only the function above is wanted.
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

tls_internal_copy "$REPO/deploy/caddy/Caddyfile" "$TMP/Caddyfile"
if ! grep -q '^	tls internal' "$TMP/Caddyfile" || grep -q 'cloudflare' "$TMP/Caddyfile"; then
    echo "check-caddy-proxy: could not swap the tls block" >&2; exit 1
fi

CI_SECRET="$SECRET" python3 "$HERE/caddy-proxy-stub.py" 8090 &
STUB_PID=$!
stub_ready=no
for _ in $(seq 1 50); do
    if [[ "$(curl -s --max-time 2 http://127.0.0.1:8090/)" == unmatched ]]; then stub_ready=yes; break; fi
    sleep 0.1
done
[[ "$stub_ready" == yes ]] || { echo "check-caddy-proxy: the stub upstream never answered" >&2; exit 1; }

docker run -d --name "$NAME" --network host \
    -e CINEFILM_DOMAIN="$DOMAIN" -e CINEFILM_TAILNET_IPV4=127.0.0.2 -e CINEFILM_TAILNET_IPV6=127.0.0.3 \
    -e CLOUDFLARE_API_TOKEN=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA -e CINEFILM_INGRESS_SECRET="$SECRET" \
    -v "$TMP/Caddyfile:/test/Caddyfile:ro" --entrypoint caddy "$IMAGE" run --config /test/Caddyfile --adapter caddyfile >/dev/null \
    || { echo "check-caddy-proxy: the proxy container did not start" >&2; exit 1; }

R=http://127.0.0.1:8097/
T="https://${DOMAIN}/"
RESOLVE=(--resolve "${DOMAIN}:443:127.0.0.2")
ready=no
for _ in $(seq 1 60); do
    if curl -sS -k --max-time 2 -o /dev/null "$R" 2>/dev/null && curl -sS -k --max-time 2 -o /dev/null "${RESOLVE[@]}" "$T" 2>/dev/null; then ready=yes; break; fi
    sleep 1
done
if [[ "$ready" != yes ]]; then echo "check-caddy-proxy: the proxy never answered" >&2; docker logs --tail 40 "$NAME" >&2; exit 1; fi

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

# A client that gives up mid-stream makes the proxy log "aborting with incomplete response" with the upstream request
# (after header_up, so it holds the secret) in Caddy's own default logger, which the site log filters do not cover.
curl -sS -k --max-time 1 -o /dev/null "${R}slow" 2>/dev/null
curl -sS -k --max-time 1 -o /dev/null "${RESOLVE[@]}" "${T}slow" 2>/dev/null
sleep 2

# The logs never carry a client's X-CineFilm-Trusted value.
sleep 1
docker logs "$NAME" > "$TMP/logs" 2>&1
if grep -q 'leakcheck-value' "$TMP/logs"; then fail "the access log shows a client's X-CineFilm-Trusted value"; else pass "the access log never shows X-CineFilm-Trusted"; fi
if grep -q "$SECRET" "$TMP/logs"; then fail "the access log shows the secret"; else pass "the access log never shows the secret"; fi
if ! grep -q '"request"' "$TMP/logs"; then fail "no access log lines were found (the log check proved nothing)"; fi
if ! grep -q 'aborting with incomplete response' "$TMP/logs"; then fail "no aborted-stream line was logged (the secret-in-WARN check proved nothing)"; else pass "an aborted stream was logged (and without the secret)"; fi

if [[ "$failures" -gt 0 ]]; then echo "check-caddy-proxy: ${failures} check(s) failed" >&2; exit 1; fi
echo "check-caddy-proxy: all checks passed"
