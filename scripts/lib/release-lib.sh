#!/bin/bash
# Pure helpers shared by release.sh, deploy.sh and auto-rollback.sh (and unit-tested by scripts/test/release-lib.test.sh).
# Sourced, never run. No side effects, no docker, no network.

# is_valid_version VERSION: vMAJOR.MINOR.PATCH, nothing else.
is_valid_version() {
    [[ "${1:-}" =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]
}

# next_version CURRENT KIND: prints the next version. KIND is major, minor or patch. No CURRENT (empty) means v0.0.0.
next_version() {
    local current="${1:-}" kind="${2:-patch}"
    [[ -n "$current" ]] || current="v0.0.0"
    is_valid_version "$current" || return 1
    local nums="${current#v}"
    local major="${nums%%.*}"
    local rest="${nums#*.}"
    local minor="${rest%%.*}"
    local patch="${rest#*.}"
    case "$kind" in
        major) echo "v$((major + 1)).0.0" ;;
        minor) echo "v${major}.$((minor + 1)).0" ;;
        patch) echo "v${major}.${minor}.$((patch + 1))" ;;
        *) return 1 ;;
    esac
}

# version_gt A B: true when version A is strictly newer than B.
version_gt() {
    local a="${1#v}" b="${2#v}"
    [[ "$a" != "$b" ]] && [[ "$(printf '%s\n%s\n' "$a" "$b" | sort -V | tail -n 1)" = "$a" ]]
}

# The newest release whose app has no IngressFilter: behind the proxy's public site (127.0.0.1:8750, published by
# Tailscale Funnel) it would take the owner's password from the internet, with no wait after wrong ones.
export LAST_VERSION_WITHOUT_INGRESS=v0.15.12

# version_needs_public_site_shut VERSION: true when the app of VERSION must never stand behind a proxy that has the
# public site, i.e. VERSION is not strictly newer than LAST_VERSION_WITHOUT_INGRESS, or is not a version at all.
version_needs_public_site_shut() {
    is_valid_version "${1:-}" || return 0
    ! version_gt "$1" "$LAST_VERSION_WITHOUT_INGRESS"
}

# token_is_wellformed VALUE: 0 when it is 40 to 200 characters of A-Z a-z 0-9 _ - only (no whitespace, newline, quotes or
# braces). Same rule as deploy/caddy/entrypoint.sh. Never prints the value.
token_is_wellformed() {
    local t="${1:-}"
    case "$t" in
        *[!A-Za-z0-9_-]*) return 1 ;;
    esac
    [[ "${#t}" -ge 40 ]] && [[ "${#t}" -le 200 ]]
}

# ingress_secret_is_wellformed VALUE: 0 when it is 32 to 200 characters of A-Z a-z 0-9 only. Same rule as the proxy's
# entrypoint (32+; Caddy substitutes {$VAR} before parsing the Caddyfile, so a stray character would be Caddyfile syntax)
# and the app's prod start-up check (32+). Never prints the value.
ingress_secret_is_wellformed() {
    local s="${1:-}"
    case "$s" in
        *[!A-Za-z0-9]*) return 1 ;;
    esac
    [[ "${#s}" -ge 32 ]] && [[ "${#s}" -le 200 ]]
}

# public_host_is_wellformed VALUE: 0 when it is a lower-case ....ts.net host name (letters, digits, hyphens, dots; 253 at
# most). Same rule as the proxy's entrypoint, which puts it into the Caddyfile. A blank value is not "well-formed": the
# caller skips the check when the name is not set.
public_host_is_wellformed() {
    local LC_ALL=C h="${1:-}"
    case "$h" in
        *[!a-z0-9.-]* | .* | -* | *..* | *.-* | *-.*) return 1 ;;
        *.ts.net) [[ "${#h}" -le 253 ]] ;;
        *) return 1 ;;
    esac
}

# rollback_decision SMOKE_EXIT ENFORCE: prints "rollback", "report-only" or "none".
# Exit-code contract of the smoke and deploy checks: 0 passed, 1 the release is broken, 3 inconclusive or
# infrastructure, 4 the smoke is misconfigured. ONLY 1 can roll back, and only when ENFORCE is exactly "true".
rollback_decision() {
    local rc="${1:-}" enforce="${2:-}"
    if [[ "$rc" = "0" ]]; then
        echo none
    elif [[ "$rc" = "1" ]] && [[ "$enforce" = "true" ]]; then
        echo rollback
    else
        echo report-only
    fi
}

# The data root; deploy/docker-compose.yml uses the same variable and default (scripts/test/deploy.test.sh checks).
export CINEFILM_DATA_DIR_DEFAULT=/home/gregochr/cinefilm-data

# ---- Host helpers (call docker; exercised by scripts/test/deploy.test.sh against a stub docker) ----

# pgdata_has_database DIR: true when DIR holds a Postgres data directory (PG_VERSION). The directory is mode 700 and
# owned by the container's postgres user, hence the throwaway container.
pgdata_has_database() {
    docker run --rm -v "$1:/d:ro" alpine test -f /d/PG_VERSION >/dev/null 2>&1
}

# dc ARGS...: docker compose against the deployed stack in $DEPLOY_HOME. CINEFILM_VERSION must be exported.
dc() {
    : "${DEPLOY_HOME:?DEPLOY_HOME must be set}"
    docker compose --project-directory "$DEPLOY_HOME" -f "$DEPLOY_HOME/docker-compose.yml" \
        --env-file "$DEPLOY_HOME/.env" "$@"
}

# proxy_state: prints cinefilm-proxy's status (running, restarting, exited, ...), "gone" when there is no such
# container, or "unknown" when docker cannot say.
proxy_state() {
    local status names
    if status="$(docker inspect --format '{{.State.Status}}' cinefilm-proxy 2>/dev/null)"; then
        echo "${status:-unknown}"
    elif names="$(docker ps -a --filter name=cinefilm-proxy --format '{{.Names}}' 2>/dev/null)" \
        && ! grep -qx cinefilm-proxy <<<"$names"; then
        echo gone
    else
        echo unknown
    fi
}

# wait_healthy CONTAINER TIMEOUT_SECONDS: 0 when Docker reports healthy, 1 when unhealthy or timed out.
wait_healthy() {
    local container="$1" timeout="${2:-180}" waited=0 status
    while [[ "$waited" -lt "$timeout" ]]; do
        status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$container" 2>/dev/null || echo missing)"
        case "$status" in
            healthy) return 0 ;;
            unhealthy) echo "${container} is unhealthy" >&2; return 1 ;;
        esac
        sleep 5
        waited=$((waited + 5))
    done
    echo "${container} did not become healthy within ${timeout}s" >&2
    return 1
}
