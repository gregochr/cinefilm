#!/bin/bash
# The proxy's safety properties, read from the committed files only (no Docker, no network): it never listens on port
# 80, never binds a wildcard address, takes the token from the environment, and compose passes it only what it needs.
# Everything is checked through files and here-strings, never `printf | grep -q`: with pipefail the early exit of
# grep -q can SIGPIPE the printf and flip a result on a large input.

# The needles are literal Caddy and compose placeholders ({$VAR}, ${VAR:?}), never meant to expand here.
# shellcheck disable=SC2016

set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
# shellcheck source=scripts/test/helpers.sh
. "${HERE}/helpers.sh"

CADDYFILE="$REPO/deploy/caddy/Caddyfile"
DOCKERFILE="$REPO/deploy/caddy/Dockerfile"
COMPOSE="$REPO/deploy/docker-compose.yml"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
CODE="$TMP/caddyfile.code"
PROXY="$TMP/proxy.service"
# Strip comments so a warning in prose cannot satisfy or fail a check.
sed -E 's/#.*$//' "$CADDYFILE" > "$CODE"
# Just the cinefilm-proxy service block of the compose file, and the app's.
awk '/^  cinefilm-proxy:/{f=1;next} /^  [a-z]/{f=0} f' "$COMPOSE" > "$PROXY"
APP="$TMP/app.service"
awk '/^  cinefilm:/{f=1;next} /^  [a-z]/{f=0} f' "$COMPOSE" > "$APP"
# The two sites of the Caddyfile (comments already stripped): the tailnet one and the loopback recovery one.
TAILNET="$TMP/tailnet.site"
RECOVERY="$TMP/recovery.site"
awk '/^https:\/\//{f=1} f{print} f&&/^}/{exit}' "$CODE" > "$TAILNET"
awk '/^http:\/\/:8097 \{/{f=1} f{print} f&&/^}/{exit}' "$CODE" > "$RECOVERY"
# The public site: its block, and the two snippets it imports one of.
PUBLIC="$TMP/public.site"; OPEN="$TMP/public.open"; SHUT="$TMP/public.shut"
awk '/^http:\/\/:8750 \{/{f=1} f{print} f&&/^}/{exit}' "$CODE" > "$PUBLIC"
awk '/^\(cinefilm_public_open\) \{/{f=1} f{print} f&&/^}/{exit}' "$CODE" > "$OPEN"
awk '/^\(cinefilm_public_shut\) \{/{f=1} f{print} f&&/^}/{exit}' "$CODE" > "$SHUT"

# has_not DESCRIPTION FILE ERE: passes when the file has no line matching the extended regex.
has_not() {
    if grep -Eq -- "$3" "$2"; then bad "$1"; else ok "$1"; fi
}

assert_file_has "no admin API" "$CODE" "admin off"
assert_file_has "no HTTP redirect listener" "$CODE" "auto_https disable_redirects"
assert_file_has "the HTTP port is moved off 80" "$CODE" "http_port 18080"
assert_file_has "the site is bound to the tailnet IPv4" "$CODE" '{$CINEFILM_TAILNET_IPV4}'
assert_file_has "the site is bound to the tailnet IPv6" "$CODE" '{$CINEFILM_TAILNET_IPV6}'
assert_file_has "the token comes from the environment" "$CODE" "dns cloudflare {env.CLOUDFLARE_API_TOKEN}"
assert_file_has "streaming is not buffered" "$CODE" "flush_interval -1"
assert_file_has "the cookie is kept out of the access log" "$CODE" "request>headers>Cookie delete"
assert_file_has "the Authorization header is kept out of the access log" "$CODE" "request>headers>Authorization delete"
has_not "no wildcard address and no port 80 in the Caddyfile" "$CODE" '0\.0\.0\.0|\[::\]|:80([^0-9]|$)|http_port 80([^0-9]|$)'

# --- Trusted ingress (second-user-plan.md, "Where the request came from") ---------------------------------------------
# The two sites were found: an empty block would make every check below pass or fail for the wrong reason.
if [ -s "$TAILNET" ] && [ -s "$RECOVERY" ]; then ok "both sites are found in the Caddyfile"; else bad "tailnet or recovery site missing"; fi
assert_file_has "the tailnet site is the custom domain" "$TAILNET" 'https://{$CINEFILM_DOMAIN} {'

# The tailnet site adds the secret, replacing any copy the client sent (header_up sets), and never spells it out.
assert_file_has "the tailnet site adds the trusted header from the environment" "$TAILNET" 'header_up X-CineFilm-Trusted {$CINEFILM_INGRESS_SECRET}'
has_not "the Caddyfile never carries a literal secret" "$CODE" 'X-CineFilm-Trusted +[A-Za-z0-9]{8,}'
has_not "the tailnet site does not append the header (+Field would keep the client's copy)" "$TAILNET" 'header_up \+'

# Funnel: its marker is refused whatever Host the client sends (the matcher has no Host condition), before the proxy.
assert_file_has "the funnel marker is matched on its header" "$TAILNET" '@funnel header Tailscale-Funnel-Request *'
has_not "the funnel matcher has no Host condition (Funnel passes the client's Host through)" "$TAILNET" '@funnel .*host'
awk '/handle @funnel \{/{f=1;next} f&&/^\t\}/{exit} f' "$TAILNET" > "$TMP/funnel.handle"
assert_file_has "a funnel request is answered 403" "$TMP/funnel.handle" 'respond "Forbidden" 403'
has_not "a funnel request is never proxied" "$TMP/funnel.handle" 'reverse_proxy|header_up'
funnel_line="$(grep -n 'handle @funnel' "$TAILNET" | head -1 | cut -d: -f1)"
proxy_line="$(grep -n 'reverse_proxy' "$TAILNET" | head -1 | cut -d: -f1)"
if [ -n "$funnel_line" ] && [ -n "$proxy_line" ] && [ "$funnel_line" -lt "$proxy_line" ]; then ok "the funnel refusal comes before the proxy"; else bad "funnel refusal ($funnel_line) must precede reverse_proxy ($proxy_line)"; fi
assert_eq "the tailnet site has exactly one reverse_proxy" "1" "$(grep -c 'reverse_proxy 127.0.0.1:8090' "$TAILNET")"

# The recovery site: plain HTTP, 127.0.0.1 only, the secret only for a plain local browser.
assert_file_has "the recovery site listens on port 8097 over plain HTTP" "$RECOVERY" 'http://:8097 {'
assert_eq "the recovery site has one bind line" "1" "$(grep -cE '^\s*bind ' "$RECOVERY")"
assert_eq "the recovery site binds 127.0.0.1 and nothing else" "bind 127.0.0.1" "$(grep -E '^\s*bind ' "$RECOVERY" | tr -d '\t ' | sed 's/^bind/bind /')"
has_not "the recovery site is never bound to a wildcard" "$RECOVERY" '0\.0\.0\.0|\[::\]'
has_not "the recovery site has no TLS (plain HTTP, no certificate)" "$RECOVERY" '^\s*tls\b'
assert_file_has "the recovery site adds the trusted header" "$RECOVERY" 'header_up X-CineFilm-Trusted {$CINEFILM_INGRESS_SECRET}'
assert_file_has "the recovery site answers only Host localhost or 127.0.0.1 (any port)" "$RECOVERY" 'host localhost 127.0.0.1'
for forbidden in X-Forwarded-For X-Forwarded-Proto X-Forwarded-Host Forwarded X-Real-Ip Tailscale-Funnel-Request \
    Tailscale-User-Login Tailscale-User-Name Tailscale-User-Profile-Pic Tailscale-Headers-Info Tailscale-App-Capabilities; do
    assert_file_has "the recovery site refuses a request carrying ${forbidden}" "$RECOVERY" "not header ${forbidden} *"
done
awk '/handle @local \{/{f=1;next} f&&/^\t\}/{exit} f' "$RECOVERY" > "$TMP/local.handle"
assert_file_has "only a plain local request is proxied" "$TMP/local.handle" 'reverse_proxy 127.0.0.1:8090'
assert_eq "the recovery site has exactly one reverse_proxy, inside the local handle" "1" "$(grep -c 'reverse_proxy' "$RECOVERY")"
awk '/^\thandle \{/{f=1;next} f&&/^\t\}/{exit} f' "$RECOVERY" > "$TMP/refuse.handle"
assert_file_has "every other request is answered 403" "$TMP/refuse.handle" 'respond "Forbidden" 403'
has_not "the refusal handle never proxies" "$TMP/refuse.handle" 'reverse_proxy|header_up'

# Every site's access log deletes the header (both spellings: Go canonicalises X-CineFilm-Trusted to X-Cinefilm-Trusted).
for site in "$TAILNET" "$RECOVERY"; do
    name="$(basename "$site")"
    assert_file_has "the ${name} log deletes the trusted header" "$site" 'request>headers>X-CineFilm-Trusted delete'
    assert_file_has "the ${name} log deletes its canonical spelling" "$site" 'request>headers>X-Cinefilm-Trusted delete'
    assert_file_has "the ${name} log still deletes the cookie" "$site" 'request>headers>Cookie delete'
done
assert_eq "every site has an access log (three sites, three logs)" "3" "$(grep -c '^\s*log {' "$CODE")"
assert_eq "every access log and the default logger delete the trusted header" "4" "$(grep -c 'request>headers>X-CineFilm-Trusted delete' "$CODE")"
assert_eq "...in both spellings" "4" "$(grep -c 'request>headers>X-Cinefilm-Trusted delete' "$CODE")"
assert_file_has "the default logger is configured globally (it logs the upstream request on an aborted stream)" "$CODE" "log default {"
assert_eq "the Caddyfile has exactly three sites" "3" "$(grep -cE '^https?://.* \{$' "$CODE")"

# --- The public site (second-user-plan.md, "The public Caddy site (U6)") --------------------------------------------------
if [ -s "$PUBLIC" ] && [ -s "$OPEN" ] && [ -s "$SHUT" ]; then ok "the public site and both snippets are found"; else bad "public site or a snippet missing"; fi
assert_eq "the public site has one bind line, 127.0.0.1" "bind 127.0.0.1" "$(grep -E '^\s*bind ' "$PUBLIC" | tr -d '\t')"
for f in "$PUBLIC" "$OPEN" "$SHUT"; do
    has_not "$(basename "$f") never has the secret" "$f" 'CINEFILM_INGRESS_SECRET|header_up X-CineFilm-Trusted'
    has_not "$(basename "$f") has no wildcard or TLS" "$f" '0\.0\.0\.0|\[::\]|^\s*tls\b'
done
assert_file_has "the public site is shut unless told otherwise" "$PUBLIC" 'import cinefilm_public_{$CINEFILM_PUBLIC_SITE:shut}'
assert_eq "shut refuses everything and does nothing else" 'respond "Forbidden" 403' "$(sed '1d;$d' "$SHUT" | tr -d '\t' | grep -v '^$')"
assert_file_has "the client's secret header is deleted" "$OPEN" 'header_up -X-CineFilm-Trusted'
assert_file_has "only the loopback peer is trusted for X-Forwarded-For" "$OPEN" 'trusted_proxies 127.0.0.1/32'
assert_eq "one trusted_proxies line in the whole file" "1" "$(grep -c 'trusted_proxies' "$CODE")"
has_not "X-Forwarded-For is left to Caddy" "$OPEN" 'header_up [-+>]?X-Forwarded-For'
assert_file_has "Host is the fixed name" "$OPEN" 'header_up Host {$CINEFILM_PUBLIC_HOST}'
assert_file_has "X-Forwarded-Host is the fixed name" "$OPEN" 'header_up X-Forwarded-Host {$CINEFILM_PUBLIC_HOST}'
assert_file_has "X-Forwarded-Proto is https" "$OPEN" 'header_up X-Forwarded-Proto https'
for gone in X-Forwarded-Port Forwarded X-Real-Ip; do
    assert_file_has "the public site deletes ${gone}" "$OPEN" "header_up -${gone}"
done
assert_file_has "the actuator matcher ignores case and catches semicolons" "$OPEN" '@actuator path_regexp (?i)(;|^/actuator(/|$))'
awk '/handle @actuator \{/{f=1;next} f&&/^\t\}/{exit} f' "$OPEN" > "$TMP/actuator.handle"
assert_file_has "the actuator is 404" "$TMP/actuator.handle" 'respond "Not found" 404'
has_not "the actuator is never proxied" "$TMP/actuator.handle" 'reverse_proxy'
assert_file_has "the public site answers robots.txt itself" "$OPEN" 'handle /robots.txt {'
assert_file_has "and disallows everything" "$OPEN" 'Disallow: /'
assert_eq "one reverse_proxy, to the app" "1" "$(grep -c 'reverse_proxy 127.0.0.1:8090' "$OPEN")"
assert_file_has "streaming is not buffered on the public site" "$OPEN" 'flush_interval -1'
has_not "no compression on the public site" "$OPEN" '^\s*encode\b'
assert_file_has "noindex" "$PUBLIC" '>X-Robots-Tag noindex'
assert_file_has "the app's HSTS is removed" "$PUBLIC" '-Strict-Transport-Security'
has_not "no HSTS is added anywhere (it would bind the whole host name, every port)" "$CODE" 'max-age=|includeSubDomains|preload|[>+?]Strict-Transport-Security|^\s*Strict-Transport-Security'
assert_file_has "request bodies are capped on the public site" "$OPEN" 'max_size 64KB'
assert_eq "one body cap in the whole file" "1" "$(grep -c 'request_body' "$CODE")"
for field in Authorization Proxy-Authorization Cookie X-CineFilm-Trusted X-Cinefilm-Trusted; do
    assert_file_has "the public log deletes ${field}" "$PUBLIC" "request>headers>${field} delete"
done
assert_file_has "the public log deletes Set-Cookie" "$PUBLIC" 'resp_headers>Set-Cookie delete'
# The public name: passed to the proxy, optional (no ':?' guard, so compose and the deploy start as before without it).
assert_file_has "the proxy gets the public name, optional" "$PROXY" 'CINEFILM_PUBLIC_HOST: "${CINEFILM_PUBLIC_HOST:-}"'
has_not "compose never sets the site open or shut itself" "$COMPOSE" 'CINEFILM_PUBLIC_SITE'
assert_file_has "the example leaves the public name blank" "$REPO/deploy/.env.example" 'CINEFILM_PUBLIC_HOST='
has_not "the example names no host" "$REPO/deploy/.env.example" '^CINEFILM_PUBLIC_HOST=.'

# Compose passes the secret by name, guarded, to the proxy and the app (not the whole .env to the proxy).
assert_file_has "the proxy's secret is guarded" "$PROXY" 'CINEFILM_INGRESS_SECRET: "${CINEFILM_INGRESS_SECRET:?'
assert_file_has "the app's secret is guarded" "$APP" 'CINEFILM_INGRESS_SECRET: "${CINEFILM_INGRESS_SECRET:?'
assert_file_has "the app runs the prod profile that refuses to start without it" "$APP" 'SPRING_PROFILES_ACTIVE: prod'
has_not "no 8443 fallback is left in the compose file" "$COMPOSE" 'serve --https=8443'

# Pins: exact versions, no floating tags.
assert_file_has "Caddy version is pinned" "$DOCKERFILE" "ARG CADDY_VERSION=2."
assert_file_has "the Cloudflare module is pinned" "$DOCKERFILE" "ARG CLOUDFLARE_DNS_VERSION=v"
has_not "no floating Caddy tag" "$DOCKERFILE" '^FROM .*(:latest|:2( |$)|:builder)'

# Compose: the proxy service.
assert_file_has "the proxy service exists" "$PROXY" "image: \"ghcr.io/gregochr/cinefilm-caddy:"
assert_file_has "host networking (binds the tailnet IPs, reaches loopback:8090)" "$PROXY" "network_mode: host"
assert_file_has "restarts until the tailnet interface is up" "$PROXY" "restart: unless-stopped"
assert_file_has "the token is guarded" "$PROXY" 'CLOUDFLARE_API_TOKEN: "${CLOUDFLARE_API_TOKEN:?'
assert_file_has "the IPv4 is guarded" "$PROXY" 'CINEFILM_TAILNET_IPV4: "${CINEFILM_TAILNET_IPV4:?'
assert_file_has "the IPv6 is guarded" "$PROXY" 'CINEFILM_TAILNET_IPV6: "${CINEFILM_TAILNET_IPV6:?'
assert_file_has "the domain has a default" "$PROXY" 'CINEFILM_DOMAIN: ${CINEFILM_DOMAIN:-cinefilm.chrisjgregory.dev}'
assert_file_has "certificates persist" "$PROXY" "/caddy/data:/data"
has_not "the proxy does not get the whole .env (database password, tokens)" "$PROXY" 'env_file'
has_not "no ports mapping (host networking cannot publish ports)" "$PROXY" '^\s*ports:'
has_not "the proxy does not mount the films" "$PROXY" '/media|workhorse'

# The image's entrypoint: refuses a malformed token without ever printing it, starts caddy only for a good one.
assert_file_has "the image runs the entrypoint" "$DOCKERFILE" 'ENTRYPOINT ["/entrypoint.sh"]'
ENTRY="$REPO/deploy/caddy/entrypoint.sh"
sed -E 's/^[[:space:]]*#.*$//' "$ENTRY" > "$TMP/entrypoint.code"
has_not "the entrypoint never traces or echoes the token, the secret or the name" "$TMP/entrypoint.code" 'set -[a-z]*x|(echo|printf)[^|;&]*\$[{(]?(token|CLOUDFLARE_API_TOKEN|secret|CINEFILM_INGRESS_SECRET|public_host|CINEFILM_PUBLIC_HOST)'
mkdir -p "$TMP/bin"
printf '#!/bin/sh\necho "caddy-started $* site=$CINEFILM_PUBLIC_SITE"\n' > "$TMP/bin/caddy"
chmod +x "$TMP/bin/caddy"

GOOD40="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmn"
GOODSECRET="TestOnlyIngressSecretNotARealOne0123456789"
# entry_run TOKEN [SECRET]: runs the entrypoint with the stub caddy; output in $OUT, exit code in $RC. The secret is a
# good one unless given (and unset when the second argument is the word UNSET).
entry_run() {
    if [ "${2-$GOODSECRET}" = UNSET ]; then
        OUT="$(env -u CINEFILM_INGRESS_SECRET PATH="$TMP/bin:$PATH" CLOUDFLARE_API_TOKEN="$1" sh "$ENTRY" 2>&1)"
    else
        OUT="$(env PATH="$TMP/bin:$PATH" CLOUDFLARE_API_TOKEN="$1" CINEFILM_INGRESS_SECRET="${2-$GOODSECRET}" sh "$ENTRY" 2>&1)"
    fi
    RC=$?
}
entry_refuses() { # DESCRIPTION TOKEN
    entry_run "$2"
    if [ "$RC" -ne 0 ]; then ok "entrypoint refuses: $1"; else bad "entrypoint accepted: $1"; fi
    assert_not_contains "entrypoint prints no token text: $1" "$OUT" "ABCDEFGH"
    assert_not_contains "entrypoint starts no caddy: $1" "$OUT" "caddy-started"
    assert_contains "entrypoint says it is malformed: $1" "$OUT" "CLOUDFLARE_API_TOKEN is malformed"
}
entry_refuses "trailing space" "${GOOD40} "
entry_refuses "trailing newline" "${GOOD40}"$'\n'
entry_refuses "embedded newline" "${GOOD40:0:20}"$'\n'"${GOOD40:20}"
entry_refuses "double quotes" "\"${GOOD40}\""
entry_refuses "single quotes" "'${GOOD40}'"
entry_refuses "braces" "{${GOOD40}}"
entry_refuses "short (39)" "${GOOD40:0:39}"
entry_refuses "too long (201)" "${GOOD40}$(printf 'x%.0s' $(seq 1 161))"
entry_refuses "empty" ""
entry_run "$GOOD40"
assert_eq "a 40-character token starts caddy" "0" "$RC"
assert_contains "caddy runs the baked Caddyfile" "$OUT" "caddy-started run --config /etc/caddy/Caddyfile --adapter caddyfile"
entry_run "cfut_${GOOD40}_-"
assert_eq "a longer URL-safe token (with _ and -) starts caddy" "0" "$RC"
entry_run "${GOOD40}$(printf 'x%.0s' $(seq 1 160))"
assert_eq "a 200-character token starts caddy" "0" "$RC"

# The ingress secret: Caddy substitutes {$VAR} before parsing, so a stray character is Caddyfile syntax. 32 to 200 of [A-Za-z0-9].
secret_refuses() { # DESCRIPTION SECRET|UNSET
    entry_run "$GOOD40" "$2"
    if [ "$RC" -ne 0 ]; then ok "entrypoint refuses a secret that is $1"; else bad "entrypoint accepted a secret that is $1"; fi
    assert_not_contains "entrypoint prints no secret text ($1)" "$OUT" "TestOnlyIngress"
    assert_not_contains "entrypoint starts no caddy ($1)" "$OUT" "caddy-started"
    assert_contains "entrypoint says the secret is malformed ($1)" "$OUT" "CINEFILM_INGRESS_SECRET is malformed"
}
secret_refuses "missing" UNSET
secret_refuses "empty" ""
secret_refuses "short (31)" "${GOODSECRET:0:31}"
secret_refuses "short (1)" "a"
secret_refuses "too long (201)" "${GOODSECRET}$(printf 'x%.0s' $(seq 1 161))"
secret_refuses "trailing space" "${GOODSECRET} "
secret_refuses "trailing newline" "${GOODSECRET}"$'\n'
secret_refuses "an embedded newline" "${GOODSECRET:0:20}"$'\n'"${GOODSECRET:20}"
secret_refuses "an embedded space" "${GOODSECRET:0:20} ${GOODSECRET:20}"
secret_refuses "double-quoted" "\"${GOODSECRET}\""
secret_refuses "single-quoted" "'${GOODSECRET}'"
secret_refuses "braced (Caddyfile syntax)" "{${GOODSECRET}}"
secret_refuses "carrying a dash" "${GOODSECRET:0:20}-${GOODSECRET:21}"
secret_refuses "carrying an underscore" "${GOODSECRET:0:20}_${GOODSECRET:21}"
secret_refuses "carrying a hash (a Caddyfile comment)" "${GOODSECRET:0:20}#${GOODSECRET:21}"
entry_run "$GOOD40" "${GOODSECRET:0:32}"
assert_eq "a 32-character secret starts caddy" "0" "$RC"
assert_contains "caddy runs the baked Caddyfile with a good secret" "$OUT" "caddy-started run --config /etc/caddy/Caddyfile --adapter caddyfile"
entry_run "$GOOD40" "${GOODSECRET}$(printf 'x%.0s' $(seq 1 158))"
assert_eq "a 200-character secret starts caddy" "0" "$RC"
entry_run "$GOOD40" "$GOODSECRET"
assert_eq "a good token and a good secret start caddy" "0" "$RC"
assert_not_contains "a successful start prints no secret" "$OUT" "TestOnlyIngress"
# The token is still checked first and named alone: a bad token with a good secret says nothing about the secret.
entry_run "${GOOD40} " "$GOODSECRET"
assert_contains "a bad token is still refused as before" "$OUT" "CLOUDFLARE_API_TOKEN is malformed"
assert_not_contains "and the secret is not mentioned" "$OUT" "CINEFILM_INGRESS_SECRET"

# The public name: optional; the entrypoint alone decides whether the site is open.
# public_run NAME|UNSET: the entrypoint with a good token and secret, and an outside attempt to force the site open.
public_run() {
    if [ "$1" = UNSET ]; then
        OUT="$(env -u CINEFILM_PUBLIC_HOST PATH="$TMP/bin:$PATH" CINEFILM_PUBLIC_SITE=open CLOUDFLARE_API_TOKEN="$GOOD40" CINEFILM_INGRESS_SECRET="$GOODSECRET" sh "$ENTRY" 2>&1)"
    else
        OUT="$(env PATH="$TMP/bin:$PATH" CINEFILM_PUBLIC_SITE=open CINEFILM_PUBLIC_HOST="$1" CLOUDFLARE_API_TOKEN="$GOOD40" CINEFILM_INGRESS_SECRET="$GOODSECRET" sh "$ENTRY" 2>&1)"
    fi
    RC=$?
}
public_run UNSET
assert_eq "no public name: caddy starts" "0" "$RC"
assert_contains "no public name: the site is shut, whatever the environment said" "$OUT" "site=shut"
public_run ""
assert_contains "a blank public name: shut" "$OUT" "site=shut"
public_run "cinefilm-host.example-net.ts.net"
assert_contains "a good public name: open" "$OUT" "site=open"
for bad_name in "Host.example-net.ts.net" "host.example-net.ts.net:10000" "https://host.ts.net" "host.ts.net " "host.ts.net"$'\n' \
    "host.ts.net"$'\r' '"host.ts.net"' "{host}.ts.net" "host.ts.net {" "a b.ts.net" "films.example.test" "ts.net" ".ts.net" \
    "-host.ts.net" "host..ts.net" "host-.ts.net" "host.-x.ts.net" "host.ts.net." "$(printf 'a%.0s' $(seq 1 247)).ts.net"; do
    public_run "$bad_name"
    label="$(printf '%q' "$bad_name" | cut -c1-40)"
    if [ "$RC" -ne 0 ]; then ok "entrypoint refuses the public name ${label}"; else bad "entrypoint accepted the public name ${label}"; fi
    assert_not_contains "no caddy for ${label}" "$OUT" "caddy-started"
    assert_contains "says which key for ${label}" "$OUT" "CINEFILM_PUBLIC_HOST is malformed"
done

finish_tests
