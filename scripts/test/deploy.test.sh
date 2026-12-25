#!/bin/bash
# Orchestration tests for deploy.sh / pre-release-backup.sh / auto-rollback.sh against a recording stub `docker`.
#
# The stub logs every call to $STUB/calls.log and behaves from flag files in $STUB:
#   db_running       cinefilm-db is up (docker ps lists it)       has_pgdata  the data dir holds PG_VERSION
#   fail_dump        pg_dump (docker exec) fails                  fail_pull   compose pull fails
#   fail_up          compose up -d (the release) fails            fail_dbstart compose up of cinefilm-db fails
#   proxy_image / proxy_status  the cinefilm-proxy container (no proxy_image file: no such container)
#   fail_proxy_up    recreating the proxy alone fails            proxy_keeps_image  it "succeeds" on the old image
#   fail_stop        compose stop fails                          stop_leaves        status the stop leaves behind
#   fail_full_up     only the bare compose `up -d` fails        fail_image_inspect  only the proxy's image inspect fails
#   proxy_health     the proxy's health status (healthy when the file is absent)
#   fail_proxy_inspect  docker inspect of the proxy fails        fail_ps_all        docker ps -a fails
#   unhealthy_versions / smoke_bad_versions   versions (one per line) whose container is unhealthy / fails the smoke
# `mountpoint` and `ls /mnt/...` are stubs that only log, so the tests can prove the media mount is only ever probed.

set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
# shellcheck source=/dev/null
. "${HERE}/helpers.sh"

ROOT="$(mktemp -d)"
trap 'rm -rf "$ROOT"' EXIT

# new_world: a fresh stub dir, deploy home with .env, data and backup dirs. Sets STUB, DH, DATA, BK.
new_world() {
    STUB="$(mktemp -d "$ROOT/w.XXXXXX")"
    DH="$STUB/home"; DATA="$STUB/data"; BK="$STUB/backups"
    mkdir -p "$STUB/bin" "$DH" "$DATA"
    printf 'CLOUDFLARE_API_TOKEN=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\nCINEFILM_TAILNET_IPV4=100.1.1.1\nCINEFILM_TAILNET_IPV6=fd7a::1\nCINEFILM_INGRESS_SECRET=TestOnlyIngressSecretNotARealOne0123456789\n' > "$DH/.env"
    : > "$STUB/calls.log"
    echo "v0.1.0" > "$STUB/healthy_dummy"
    cat > "$STUB/bin/docker" <<'EOS'
#!/bin/bash
echo "docker $* [V=${CINEFILM_VERSION:-}]" >> "$STUB/calls.log"
case "$1" in
    ps)
        if [ "${2:-}" = -a ]; then
            [ -f "$STUB/fail_ps_all" ] && exit 1
            [ -f "$STUB/proxy_image" ] && echo cinefilm-proxy
            exit 0
        fi
        [ -f "$STUB/db_running" ] && echo cinefilm-db; exit 0 ;;
    run) [ -f "$STUB/has_pgdata" ]; exit $? ;;
    exec) [ -f "$STUB/fail_dump" ] && exit 1; echo DUMPDATA; exit 0 ;;
    inspect)
        if [ "${*: -1}" = cinefilm-db ]; then echo healthy; exit 0; fi
        if [ "${*: -1}" = cinefilm-proxy ]; then
            [ -f "$STUB/fail_proxy_inspect" ] && exit 1
            [ -f "$STUB/proxy_image" ] || exit 1
            case "$*" in *Config.Image*) [ -f "$STUB/fail_image_inspect" ] && exit 1 ;; esac
            case "$*" in
                *Config.Image*) cat "$STUB/proxy_image" ;;
                *State.Status*) cat "$STUB/proxy_status" ;;
                *State.Health*) cat "$STUB/proxy_health" 2>/dev/null || echo healthy ;;
            esac
            exit 0
        fi
        if grep -qx "$(cat "$STUB/running_version" 2>/dev/null)" "$STUB/unhealthy_versions" 2>/dev/null; then echo unhealthy; else echo healthy; fi
        exit 0 ;;
    compose)
        case " $* " in
            *" pull "*) [ -f "$STUB/fail_pull" ] && exit 1; exit 0 ;;
            *" stop cinefilm-proxy "*)
                [ -f "$STUB/proxy_image" ] && { cat "$STUB/stop_leaves" 2>/dev/null || echo exited; } > "$STUB/proxy_status"
                [ -f "$STUB/fail_stop" ] && exit 1; exit 0 ;;
            *" up "*cinefilm-proxy*)
                [ -f "$STUB/fail_proxy_up" ] && exit 1
                [ -f "$STUB/proxy_keeps_image" ] || echo "ghcr.io/gregochr/cinefilm-caddy:$CINEFILM_VERSION" > "$STUB/proxy_image"
                echo running > "$STUB/proxy_status"; exit 0 ;;
            *" up "*cinefilm-db*) [ -f "$STUB/fail_dbstart" ] && exit 1; touch "$STUB/db_running"; exit 0 ;;
            *" up "*) case " $* " in *" up -d ") [ -f "$STUB/fail_full_up" ] && exit 1 ;; esac
                      [ -f "$STUB/fail_up" ] && [ "${CINEFILM_VERSION}" = "$(cat "$STUB/fail_up")" ] && exit 1
                      case " $* " in *" up -d ") echo "ghcr.io/gregochr/cinefilm-caddy:$CINEFILM_VERSION" > "$STUB/proxy_image"
                                                   echo running > "$STUB/proxy_status" ;; esac
                      echo "$CINEFILM_VERSION" > "$STUB/running_version"; touch "$STUB/db_running"; exit 0 ;;
            *) echo "stub docker: unknown compose verb: $*" >&2; exit 97 ;;
        esac ;;
esac
exit 0
EOS
    # shellcheck disable=SC2016
    printf '#!/bin/bash\necho "mountpoint $*" >> "$STUB/calls.log"\nexit 0\n' > "$STUB/bin/mountpoint"
    # shellcheck disable=SC2016
    printf '#!/bin/bash\ncase "${*: -1}" in /mnt/*) echo "ls $*" >> "$STUB/calls.log"; exit 0 ;; esac\nexec /bin/ls "$@"\n' > "$STUB/bin/ls"
    printf '#!/bin/bash\nexit 0\n' > "$STUB/bin/sleep"
    cat > "$STUB/smoke.sh" <<'EOS'
#!/bin/bash
echo "smoke [expect=${EXPECT_COMMIT:-}] [proxy=${SMOKE_PROXY_URL:-}] [ingress=${CINEFILM_INGRESS_SECRET:+set}]" >> "$STUB/calls.log"
grep -qx "$(cat "$STUB/running_version" 2>/dev/null)" "$STUB/smoke_bad_versions" 2>/dev/null && exit 1
exit 0
EOS
    chmod +x "$STUB"/bin/* "$STUB/smoke.sh"
}

# deployed VERSION: pretend VERSION is what runs now (existing deployment with data and a running database).
deployed() {
    echo "$1" > "$DH/.deployed-version"; echo "$1" > "$STUB/running_version"
    echo "ghcr.io/gregochr/cinefilm-caddy:$1" > "$STUB/proxy_image"; echo running > "$STUB/proxy_status"
    touch "$STUB/has_pgdata" "$STUB/db_running"
}

# run_deploy VERSION [ENV=VALUE ...]: runs deploy.sh; output in $OUT, exit code in $RC.
run_deploy() {
    local v="$1"; shift
    OUT="$(env STUB="$STUB" PATH="$STUB/bin:$PATH" DEPLOY_HOME="$DH" CINEFILM_DATA_DIR="$DATA" BACKUP_DIR="$BK" \
        SMOKE_SCRIPT="$STUB/smoke.sh" "$@" bash "$REPO/scripts/deploy.sh" "$v" 2>&1)"
    RC=$?
}

# run_rollback PREVIOUS FAILED: FAILED runs now, PREVIOUS is the recorded rollback target.
run_rollback() {
    deployed "$2"; echo "$1" > "$DH/.previous-version"
    OUT="$(env STUB="$STUB" PATH="$STUB/bin:$PATH" DEPLOY_HOME="$DH" CINEFILM_DATA_DIR="$DATA" \
        SMOKE_SCRIPT="$STUB/smoke.sh" bash "$REPO/scripts/auto-rollback.sh" "$2" 2>&1)"
    RC=$?
}
# line_of PATTERN: line number of the first log line matching, or 0
line_of() { grep -n -m1 -- "$1" "$STUB/calls.log" | cut -d: -f1 | grep . || echo 0; }

# --- normal upgrade: dump, then pull, then up; versions recorded -------------------------------------------------------
new_world; deployed v0.1.0
run_deploy v0.2.0 SMOKE_ENFORCE=true EXPECT_COMMIT=abc123
assert_eq "upgrade succeeds" "0" "$RC"
d="$(line_of 'docker exec cinefilm-db')"; p="$(line_of 'compose.* pull')"; u="$(line_of 'compose.* up -d \[')"
if [ "$d" -gt 0 ] && [ "$d" -lt "$p" ] && [ "$p" -lt "$u" ]; then ok "the dump runs before pull, and pull before up"; else bad "order dump=$d pull=$p up=$u"; fi
assert_file_has "up used the new version" "$STUB/calls.log" "up -d [V=v0.2.0]"
assert_eq ".deployed-version is the new one" "v0.2.0" "$(cat "$DH/.deployed-version")"
assert_eq ".previous-version is the old one" "v0.1.0" "$(cat "$DH/.previous-version")"
if ls "$BK"/pre-release/v0.2.0-*.dump >/dev/null 2>&1; then ok "a dump file was written"; else bad "no dump file"; fi
assert_file_has "the smoke was told the expected commit" "$STUB/calls.log" "smoke [expect=abc123]"
assert_file_has "the smoke was given the ingress secret (to send on /actuator/info)" "$STUB/calls.log" "[ingress=set]"
assert_not_contains "the ingress secret is never printed by the deploy" "$OUT" "TestOnlyIngress"
assert_file_lacks "the ingress secret is never in the docker calls" "$STUB/calls.log" "TestOnlyIngress"
for d in postgres logs cache artwork; do
    if [ -d "$DATA/$d" ]; then ok "deploy creates the $d data directory (artwork holds the imported Plex posters)"; else bad "no $DATA/$d"; fi
done

assert_file_has "both images are pulled" "$STUB/calls.log" "pull cinefilm cinefilm-proxy"
assert_file_has "the smoke probes the default domain through the proxy" "$STUB/calls.log" "[proxy=https://cinefilm.chrisjgregory.dev]"

new_world; deployed v0.1.0; echo 'CINEFILM_DOMAIN="films.example.test"' >> "$DH/.env"
run_deploy v0.2.0
assert_file_has "CINEFILM_DOMAIN from .env selects the proxy smoke URL" "$STUB/calls.log" "[proxy=https://films.example.test]"

new_world; deployed v0.1.0; grep -v '^CLOUDFLARE_API_TOKEN=' "$DH/.env" > "$DH/.env.new"; mv "$DH/.env.new" "$DH/.env"
run_deploy v0.2.0 SMOKE_ENFORCE=true
assert_eq "missing CLOUDFLARE_API_TOKEN: exit 4, loud" "4" "$RC"
assert_contains "names the missing key" "$OUT" "CLOUDFLARE_API_TOKEN is not set"
assert_file_lacks "missing token: nothing pulled" "$STUB/calls.log" " pull"
assert_file_lacks "missing token: no dump taken" "$STUB/calls.log" "docker exec"

new_world; deployed v0.1.0; grep -v '^CINEFILM_INGRESS_SECRET=' "$DH/.env" > "$DH/.env.new"; mv "$DH/.env.new" "$DH/.env"
run_deploy v0.2.0 SMOKE_ENFORCE=true
assert_eq "missing CINEFILM_INGRESS_SECRET: exit 4, loud" "4" "$RC"
assert_contains "names the missing secret" "$OUT" "CINEFILM_INGRESS_SECRET is not set"
assert_file_lacks "missing secret: nothing pulled" "$STUB/calls.log" " pull"
assert_file_lacks "missing secret: no dump taken" "$STUB/calls.log" "docker exec"

# --- a malformed ingress secret is refused the same way, and never printed ---------------------------------------------
GOODSEC="TestOnlyIngressSecretNotARealOne0123456789"
for label_and_secret in "trailing space|${GOODSEC} " "trailing CR|${GOODSEC}"$'\r' "double quotes|\"${GOODSEC}\"" "single quotes|'${GOODSEC}'" \
    "braces|{${GOODSEC}}" "inner space|${GOODSEC:0:20} ${GOODSEC:20}" "dash|${GOODSEC:0:20}-${GOODSEC:21}" "short|${GOODSEC:0:31}" \
    "too long|${GOODSEC}$(printf 'x%.0s' $(seq 1 170))" "empty value|"; do
    label="${label_and_secret%%|*}"; sec="${label_and_secret#*|}"
    new_world; deployed v0.1.0
    grep -v '^CINEFILM_INGRESS_SECRET=' "$DH/.env" > "$DH/.env.new"; printf 'CINEFILM_INGRESS_SECRET=%s\n' "$sec" >> "$DH/.env.new"; mv "$DH/.env.new" "$DH/.env"
    run_deploy v0.2.0 SMOKE_ENFORCE=true
    assert_eq "malformed ingress secret (${label}): exit 4" "4" "$RC"
    assert_contains "malformed ingress secret (${label}): says malformed" "$OUT" "CINEFILM_INGRESS_SECRET"
    if [ -n "$sec" ]; then assert_not_contains "malformed ingress secret (${label}): the value is not in the output" "$OUT" "${GOODSEC:0:12}"; fi
    assert_file_lacks "malformed ingress secret (${label}): nothing pulled" "$STUB/calls.log" " pull"
    assert_file_lacks "malformed ingress secret (${label}): no dump taken" "$STUB/calls.log" "docker exec"
done

new_world; deployed v0.1.0
grep -v '^CINEFILM_INGRESS_SECRET=' "$DH/.env" > "$DH/.env.new"; printf 'CINEFILM_INGRESS_SECRET=%s\n' "${GOODSEC:0:32}" >> "$DH/.env.new"; mv "$DH/.env.new" "$DH/.env"
run_deploy v0.2.0
assert_eq "a 32-character ingress secret deploys" "0" "$RC"

# --- the public name is optional, and checked when set --------------------------------------------------------------------
for line in "" "CINEFILM_PUBLIC_HOST=" "CINEFILM_PUBLIC_HOST=cinefilm-host.example-net.ts.net"; do
    new_world; deployed v0.1.0
    [ -z "$line" ] || printf '%s\n' "$line" >> "$DH/.env"
    run_deploy v0.2.0
    assert_eq "public name line '${line}': deploys" "0" "$RC"
done
for name in "Host.example-net.ts.net" "host.ts.net:10000" "https://host.ts.net" "host.ts.net " "host.ts.net"$'\r' '"host.ts.net"' \
    "'host.ts.net'" "{host}.ts.net" "films.example.test" "host..ts.net" "-host.ts.net" "$(printf 'a%.0s' $(seq 1 247)).ts.net"; do
    new_world; deployed v0.1.0
    printf 'CINEFILM_PUBLIC_HOST=%s\n' "$name" >> "$DH/.env"
    run_deploy v0.2.0 SMOKE_ENFORCE=true
    label="$(printf '%q' "$name" | cut -c1-40)"
    assert_eq "malformed public name ${label}: exit 4" "4" "$RC"
    assert_contains "malformed public name ${label}: says which key" "$OUT" "CINEFILM_PUBLIC_HOST"
    assert_file_lacks "malformed public name ${label}: nothing pulled" "$STUB/calls.log" " pull"
    assert_file_lacks "malformed public name ${label}: no dump taken" "$STUB/calls.log" "docker exec"
done

# --- a malformed token is refused before anything changes, and never printed -------------------------------------------
GOOD40="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmn"
for label_and_token in "trailing space|${GOOD40} " "trailing CR|${GOOD40}"$'\r' "double quotes|\"${GOOD40}\"" "single quotes|'${GOOD40}'" \
    "braces|{${GOOD40}}" "inner space|${GOOD40:0:20} ${GOOD40:20}" "short|${GOOD40:0:39}" "too long|${GOOD40}$(printf 'x%.0s' $(seq 1 170))" "empty value|"; do
    label="${label_and_token%%|*}"; tok="${label_and_token#*|}"
    new_world; deployed v0.1.0
    grep -v '^CLOUDFLARE_API_TOKEN=' "$DH/.env" > "$DH/.env.new"; printf 'CLOUDFLARE_API_TOKEN=%s\n' "$tok" >> "$DH/.env.new"; mv "$DH/.env.new" "$DH/.env"
    run_deploy v0.2.0 SMOKE_ENFORCE=true
    assert_eq "malformed token (${label}): exit 4" "4" "$RC"
    assert_contains "malformed token (${label}): says malformed" "$OUT" "CLOUDFLARE_API_TOKEN"
    if [ -n "$tok" ]; then assert_not_contains "malformed token (${label}): the value is not in the output" "$OUT" "${GOOD40:0:12}"; fi
    assert_file_lacks "malformed token (${label}): nothing pulled" "$STUB/calls.log" " pull"
    assert_file_lacks "malformed token (${label}): no dump taken" "$STUB/calls.log" "docker exec"
done

new_world; deployed v0.1.0
grep -v '^CLOUDFLARE_API_TOKEN=' "$DH/.env" > "$DH/.env.new"; printf 'CLOUDFLARE_API_TOKEN=%s\n' "cfut_${GOOD40}_-" >> "$DH/.env.new"; mv "$DH/.env.new" "$DH/.env"
run_deploy v0.2.0
assert_eq "a well-formed token with _ and - (and a newer prefix): deploys" "0" "$RC"
assert_not_contains "the token never appears in the deploy output" "$OUT" "${GOOD40:0:12}"

# --- a failed dump stops the deploy before anything is pulled or started ---------------------------------------------
new_world; deployed v0.1.0; touch "$STUB/fail_dump"
run_deploy v0.2.0 SMOKE_ENFORCE=true
assert_eq "failed dump: deploy fails" "1" "$RC"
assert_file_lacks "failed dump: nothing pulled" "$STUB/calls.log" " pull"
assert_file_lacks "failed dump: nothing started" "$STUB/calls.log" " up -d"
assert_eq "failed dump: .deployed-version untouched" "v0.1.0" "$(cat "$DH/.deployed-version")"

# --- the new release is unhealthy -----------------------------------------------------------------------------------
new_world; deployed v0.1.0; echo v0.2.0 > "$STUB/unhealthy_versions"
run_deploy v0.2.0 SMOKE_ENFORCE=true
assert_eq "unhealthy + enforced: rolled back (exit 1)" "1" "$RC"
assert_file_has "rollback recreated the container on the version in .previous-version" "$STUB/calls.log" "up -d --no-deps --force-recreate cinefilm [V=v0.1.0]"
assert_eq "rollback leaves the previous version recorded as running" "v0.1.0" "$(cat "$DH/.deployed-version")"
assert_file_lacks "rollback never restores the database" "$STUB/calls.log" "pg_restore"

new_world; deployed v0.1.0; echo v0.2.0 > "$STUB/unhealthy_versions"
run_deploy v0.2.0
assert_eq "unhealthy + report-only: exit 1" "1" "$RC"
assert_file_lacks "report-only: no rollback" "$STUB/calls.log" "--force-recreate"
assert_contains "report-only says so" "$OUT" "report-only"
assert_eq "report-only: the failed version stays recorded" "v0.2.0" "$(cat "$DH/.deployed-version")"

# --- the smoke fails on a healthy container ---------------------------------------------------------------------------
new_world; deployed v0.1.0; echo v0.2.0 > "$STUB/smoke_bad_versions"
run_deploy v0.2.0 SMOKE_ENFORCE=true
assert_eq "smoke fails + enforced: rolled back" "1" "$RC"
assert_file_has "smoke rollback targets the previous version" "$STUB/calls.log" "--force-recreate cinefilm [V=v0.1.0]"
if [ "$(grep -c '^smoke' "$STUB/calls.log")" = "2" ]; then ok "the rolled-back build is smoked too"; else bad "expected 2 smoke runs"; fi
assert_file_has "the rollback smoke does not demand the failed release's commit" "$STUB/calls.log" "smoke [expect=]"

new_world; deployed v0.1.0; echo v0.2.0 > "$STUB/smoke_bad_versions"
run_deploy v0.2.0 SMOKE_ENFORCE=false
assert_eq "smoke fails + not enforced: exit 1, no rollback" "1" "$RC"
assert_file_lacks "not enforced: no rollback" "$STUB/calls.log" "--force-recreate"

# --- compose up itself fails ------------------------------------------------------------------------------------------
new_world; deployed v0.1.0; echo v0.2.0 > "$STUB/fail_up"
run_deploy v0.2.0 SMOKE_ENFORCE=true
assert_eq "up fails + enforced: rolled back" "1" "$RC"
assert_file_has "up failure rolls back to the previous version" "$STUB/calls.log" "--force-recreate cinefilm [V=v0.1.0]"

new_world; deployed v0.1.0; echo v0.2.0 > "$STUB/fail_up"
run_deploy v0.2.0
assert_eq "up fails + report-only: exit 1" "1" "$RC"
assert_file_lacks "up fails, report-only: no rollback" "$STUB/calls.log" "--force-recreate"

# --- the app always starts before the full up, so a new proxy never fronts an old app --------------------------------
# changing_calls: every docker call of the whole run that is not in the read-only list below (so an unknown one shows
# up), in order, without compose's fixed options.
# shellcheck disable=SC2016  # $POSTGRES_USER is literal text in the log
changing_calls() {
    grep '^docker ' "$STUB/calls.log" \
        | grep -v -e '^docker inspect ' -e '^docker ps ' -e '^docker logs ' \
            -e '^docker exec cinefilm-db sh -c pg_dump -U "\$POSTGRES_USER" -d cinefilm -Fc \[V=' \
            -e "^docker run --rm -v ${DATA}/postgres:/d:ro alpine test -f /d/PG_VERSION \\[V=" \
        | sed -e "s|^docker compose --project-directory $DH -f $DH/docker-compose.yml --env-file $DH/.env |compose |"
}
PULL='compose pull cinefilm cinefilm-proxy [V=v0.16.0]'
APP_UP_CALL='compose up -d cinefilm [V=v0.16.0]'
FULL_UP_CALL='compose up -d [V=v0.16.0]'
# scenario NAME: the world before deploying v0.16.0.
scenario() {
    new_world
    case "$1" in
        "from v0.15.12") deployed v0.15.12 ;;
        "from v0.15.13") deployed v0.15.13 ;;
        "missing file") deployed v0.15.12; rm "$DH/.deployed-version" ;;
        "file names a newer release") deployed v0.15.12; echo v0.15.13 > "$DH/.deployed-version" ;;
        "first deploy") ;;
    esac
}
for sc in "from v0.15.12" "from v0.15.13" "missing file" "file names a newer release" "first deploy"; do
    scenario "$sc"
    run_deploy v0.16.0 SMOKE_ENFORCE=true
    assert_eq "${sc}: deploys" "0" "$RC"
    assert_eq "${sc}: pull, then the app, then the full up, and nothing else changes anything" \
        "$PULL"$'\n'"$APP_UP_CALL"$'\n'"$FULL_UP_CALL" "$(changing_calls)"

    scenario "$sc"; echo v0.16.0 > "$STUB/fail_up"
    before="$(cat "$STUB/proxy_image" 2>/dev/null || echo none)"
    status_before="$(cat "$STUB/proxy_status" 2>/dev/null || echo none)"
    run_deploy v0.16.0
    assert_eq "${sc}, app start fails, report-only: exit 1" "1" "$RC"
    assert_contains "${sc}, app start fails: reported as a failed up" "$OUT" "docker compose up failed"
    assert_eq "${sc}, app start fails: pull, then the app start, and nothing else changes anything" \
        "$PULL"$'\n'"$APP_UP_CALL" "$(changing_calls)"
    assert_eq "${sc}, app start fails: the proxy image is unchanged" "$before" "$(cat "$STUB/proxy_image" 2>/dev/null || echo none)"
    assert_eq "${sc}, app start fails: the proxy status is unchanged" "$status_before" "$(cat "$STUB/proxy_status" 2>/dev/null || echo none)"
done

new_world; deployed v0.15.12; echo v0.16.0 > "$STUB/fail_up"
run_deploy v0.16.0 SMOKE_ENFORCE=true
assert_eq "app start fails from v0.15.12, enforced: rolled back" "1" "$RC"
assert_file_lacks "and still no full up" "$STUB/calls.log" "up -d [V="

# --- the app starts but the full up fails: still a failed up ----------------------------------------------------------
for enforce in false true; do
    new_world; deployed v0.15.12; touch "$STUB/fail_full_up"
    run_deploy v0.16.0 SMOKE_ENFORCE="$enforce"
    label="full up fails, enforce ${enforce}"
    assert_eq "${label}: exit 1" "1" "$RC"
    assert_file_has "${label}: the app had been started" "$STUB/calls.log" "up -d cinefilm [V=v0.16.0]"
    assert_file_has "${label}: the full up was tried" "$STUB/calls.log" "up -d [V=v0.16.0]"
    assert_contains "${label}: reported" "$OUT" "docker compose up failed"
    assert_eq "${label}: .deployed-version unchanged" "v0.15.12" "$(cat "$DH/.deployed-version")"
    if [ "$enforce" = true ]; then
        assert_file_has "${label}: rolled back" "$STUB/calls.log" "--force-recreate cinefilm [V=v0.15.12]"
    else
        assert_file_lacks "${label}: no rollback" "$STUB/calls.log" "--force-recreate"
    fi
done

# --- deploy.sh refuses to go back past the ingress filter -------------------------------------------------------------
new_world; deployed v0.16.0; echo v0.15.13 > "$DH/.previous-version"; echo sentinel > "$DH/docker-compose.yml"
run_deploy v0.15.12 SMOKE_ENFORCE=true
assert_eq "v0.16.0 -> v0.15.12 is refused (4)" "4" "$RC"
assert_contains "refusal names the target" "$OUT" "v0.15.12 cannot guard"
assert_contains "refusal names what is running" "$OUT" "v0.16.0 is running"
assert_contains "refusal points to the rollback script" "$OUT" "scripts/auto-rollback.sh"
assert_file_lacks "refusal: no docker call, so no dump or pull" "$STUB/calls.log" "docker "
assert_file_missing "refusal: no backup directory" "$BK"
assert_eq "refusal: .deployed-version untouched" "v0.16.0" "$(cat "$DH/.deployed-version")"
assert_eq "refusal: .previous-version untouched" "v0.15.13" "$(cat "$DH/.previous-version")"
assert_eq "refusal: docker-compose.yml untouched" "sentinel" "$(cat "$DH/docker-compose.yml")"

new_world; deployed v0.15.11
run_deploy v0.15.12
assert_eq "v0.15.11 -> v0.15.12 (both old) still deploys" "0" "$RC"
new_world
run_deploy v0.15.12
assert_eq "a first deploy of an old release still works" "0" "$RC"

# proxy_on TAG: the cinefilm-proxy container is on that image tag.
proxy_on() { echo "ghcr.io/gregochr/cinefilm-caddy:$1" > "$STUB/proxy_image"; }
# assert_refused LABEL WHY: exit 4 for the reason given, and nothing changed.
assert_refused() {
    assert_eq "$1: refused (4)" "4" "$RC"
    assert_contains "$1: says why" "$OUT" "$2"
    assert_contains "$1: points to the rollback script" "$OUT" "scripts/auto-rollback.sh"
    assert_file_lacks "$1: no dump" "$STUB/calls.log" "docker exec"
    assert_file_lacks "$1: nothing pulled or started" "$STUB/calls.log" "compose"
    assert_file_missing "$1: no compose file written" "$DH/docker-compose.yml"
}

# a half-finished v0.15.12 -> v0.16.0: the file is behind what runs
new_world; deployed v0.15.12; proxy_on v0.16.0; run_deploy v0.15.12
assert_refused "half-finished deploy" "cinefilm-proxy container is on v0.16.0"
assert_eq "half-finished deploy: .deployed-version untouched" "v0.15.12" "$(cat "$DH/.deployed-version")"
new_world; deployed v0.15.12; echo "v0.16.0 " > "$DH/.deployed-version"; rm "$STUB/proxy_image"; run_deploy v0.15.12
assert_refused "malformed .deployed-version" "does not hold a version"
new_world; deployed v0.16.0; rm "$DH/.deployed-version"; run_deploy v0.15.12
assert_refused "missing .deployed-version, newer proxy" "cinefilm-proxy container is on v0.16.0"
new_world; deployed v0.16.0; rm "$STUB/proxy_image"; run_deploy v0.15.12
assert_refused "newer .deployed-version, no proxy container" "v0.16.0 is running"
assert_not_contains "a newer record is a known reason: no docker hint" "$OUT" "Check docker first"
new_world; deployed v0.15.12; proxy_on latest; run_deploy v0.15.12
assert_refused "proxy tag that is not a version" "tag is not a version"
assert_not_contains "a bad tag is a known reason: no docker hint" "$OUT" "Check docker first"
new_world; deployed v0.15.13; run_deploy v0.15.12
assert_refused "v0.15.13 -> v0.15.12" "v0.15.13 is running"
new_world; deployed v0.15.12; proxy_on v0.15.13; run_deploy v0.15.12
assert_refused "proxy on v0.15.13" "cinefilm-proxy container is on v0.15.13"

new_world; deployed v0.15.12; rm "$DH/.deployed-version"; run_deploy v0.15.12
assert_eq "missing .deployed-version, old proxy: deploys" "0" "$RC"
new_world; deployed v0.15.12; rm "$STUB/proxy_image"; run_deploy v0.15.11
assert_eq "old release recorded, no proxy container: deploys" "0" "$RC"
new_world; deployed v0.15.12; rm "$STUB/proxy_image"; touch "$STUB/fail_proxy_inspect"; run_deploy v0.15.11
assert_eq "proxy inspect fails and there is no such container (gone): deploys" "0" "$RC"
new_world; deployed v0.15.12; touch "$STUB/fail_proxy_inspect"; run_deploy v0.15.11
assert_refused "proxy inspect fails but the container exists (unknown)" "docker cannot say"
assert_contains "unknown: says to check docker first" "$OUT" "Check docker first"
new_world; deployed v0.15.12; touch "$STUB/fail_image_inspect"; run_deploy v0.15.11
assert_refused "state readable but the image inspect fails" "docker cannot say"
assert_contains "image inspect fails: says to check docker first" "$OUT" "Check docker first"
new_world; deployed v0.15.12; touch "$STUB/fail_proxy_inspect" "$STUB/fail_ps_all"; run_deploy v0.15.11
assert_refused "docker down for inspect and ps" "docker cannot say"

new_world; deployed v0.16.0; run_deploy v0.15.13
assert_eq "an ordinary downgrade between newer releases still deploys" "0" "$RC"
assert_file_has "downgrade: the full up" "$STUB/calls.log" "up -d [V=v0.15.13]"
assert_file_lacks "a newer target: the proxy image is never asked for" "$STUB/calls.log" "Config.Image"

# --- rolling back to a release without the ingress filter closes the public site first ---------------------------------
PROXY_UP='--force-recreate cinefilm-proxy '
APP_UP='--force-recreate cinefilm \['
FUNNEL='sudo tailscale funnel --https=10000 off'
OLD_IMAGE='ghcr.io/gregochr/cinefilm-caddy:v0.15.12'

new_world; run_rollback v0.15.12 v0.16.0
assert_eq "rollback to v0.15.12: rolled back" "1" "$RC"
assert_file_has "the proxy is recreated on the target" "$STUB/calls.log" "--no-deps --force-recreate cinefilm-proxy [V=v0.15.12]"
assert_eq "the proxy runs the target's image" "$OLD_IMAGE" "$(cat "$STUB/proxy_image")"
x="$(line_of "$PROXY_UP")"; c="$(line_of 'inspect --format {{.Config.Image}} cinefilm-proxy')"; a="$(line_of "$APP_UP")"
if [ "$x" -gt 0 ] && [ "$x" -lt "$c" ] && [ "$c" -lt "$a" ]; then ok "proxy recreated, then confirmed, then the app"; else bad "order proxy=$x inspect=$c app=$a"; fi
assert_file_lacks "a confirmed proxy is not stopped" "$STUB/calls.log" "stop cinefilm-proxy"
assert_contains "says to turn Funnel off" "$OUT" "$FUNNEL"
assert_contains "says when the public site opens again" "$OUT" "next deploy of a newer release"
assert_not_contains "no claim that the tailnet site is down" "$OUT" "tailnet site is DOWN"
assert_not_contains "the rollback never prints the ingress secret" "$OUT" "TestOnlyIngress"

# the fallback: each way of not confirming the target's image stops the proxy, then the app is rolled back
for flag in fail_proxy_up proxy_keeps_image; do
    new_world; touch "$STUB/$flag"; run_rollback v0.15.12 v0.16.0
    assert_eq "${flag}: rolled back with the proxy stopped" "1" "$RC"
    s="$(line_of 'stop cinefilm-proxy')"; a="$(line_of "$APP_UP")"
    if [ "$s" -gt 0 ] && [ "$s" -lt "$a" ]; then ok "${flag}: proxy stopped before the app"; else bad "${flag}: order stop=$s app=$a"; fi
    assert_eq "${flag}: the proxy is not running" "exited" "$(cat "$STUB/proxy_status")"
    assert_contains "${flag}: says the tailnet site is down" "$OUT" "tailnet site is DOWN"
    assert_contains "${flag}: says to turn Funnel off" "$OUT" "$FUNNEL"
done

new_world; touch "$STUB/fail_proxy_up" "$STUB/fail_stop"
deployed v0.16.0; rm "$STUB/proxy_image"; echo v0.15.12 > "$DH/.previous-version"
OUT="$(env STUB="$STUB" PATH="$STUB/bin:$PATH" DEPLOY_HOME="$DH" CINEFILM_DATA_DIR="$DATA" \
    SMOKE_SCRIPT="$STUB/smoke.sh" bash "$REPO/scripts/auto-rollback.sh" v0.16.0 2>&1)"; RC=$?
assert_eq "no proxy container at all counts as not running" "1" "$RC"
assert_file_has "and the app is rolled back" "$STUB/calls.log" "--force-recreate cinefilm [V=v0.15.12]"

# refusal: nothing can be confirmed, so the app is left as it is. Flags per case; stop_leaves is the status after a stop.
for case_ in "stop fails|fail_proxy_up fail_stop|" "stop fails though it exited|fail_proxy_up fail_stop|exited" \
    "still running|fail_proxy_up|running" "restarting|fail_proxy_up|restarting" "inspect fails|fail_proxy_inspect|" \
    "inspect and ps fail|fail_proxy_inspect fail_ps_all|"; do
    IFS='|' read -r label flags leaves <<<"$case_"
    new_world
    for flag in $flags; do touch "$STUB/$flag"; done
    # "stop fails" alone: the container stays as it was.
    if [ "$label" = "stop fails" ]; then echo running > "$STUB/stop_leaves"; fi
    [ -z "$leaves" ] || echo "$leaves" > "$STUB/stop_leaves"
    run_rollback v0.15.12 v0.16.0
    assert_eq "${label}: manual action (2)" "2" "$RC"
    assert_file_lacks "${label}: the app is not recreated" "$STUB/calls.log" "--force-recreate cinefilm ["
    assert_eq "${label}: .deployed-version untouched" "v0.16.0" "$(cat "$DH/.deployed-version")"
    assert_contains "${label}: says the app was not changed" "$OUT" "app was NOT changed"
    assert_contains "${label}: says to turn Funnel off" "$OUT" "$FUNNEL"
done

# and through deploy.sh the refusal is exit 2
new_world; deployed v0.15.12; echo v0.16.0 > "$STUB/unhealthy_versions"; touch "$STUB/fail_proxy_up" "$STUB/fail_stop"
echo running > "$STUB/stop_leaves"
run_deploy v0.16.0 SMOKE_ENFORCE=true
assert_eq "deploy passes the refusal on as exit 2" "2" "$RC"

# a recreated proxy that does not stay healthy is warned about; the exit code is unchanged
WARN='the tailnet site is probably DOWN'
new_world; run_rollback v0.15.12 v0.16.0
assert_not_contains "healthy proxy: no warning" "$OUT" "$WARN"
h="$(line_of 'inspect --format {{if .State.Health}}.* cinefilm-proxy')"; s="$(line_of '^smoke')"
if [ "$s" -gt 0 ] && [ "$h" -gt "$s" ]; then ok "the proxy is looked at after the app is verified"; else bad "order smoke=$s health=$h"; fi
for health in unhealthy starting; do
    new_world; echo "$health" > "$STUB/proxy_health"; run_rollback v0.15.12 v0.16.0
    assert_eq "proxy ${health}: still exit 1" "1" "$RC"
    assert_contains "proxy ${health}: warned" "$OUT" "WARNING: cinefilm-proxy is not healthy: $WARN"
    assert_contains "proxy ${health}: says where to look" "$OUT" "docker logs cinefilm-proxy"
done
new_world; echo unhealthy > "$STUB/proxy_health"; touch "$STUB/fail_proxy_up"; run_rollback v0.15.12 v0.16.0
assert_eq "proxy stopped on purpose: exit 1" "1" "$RC"
assert_not_contains "proxy stopped on purpose: no health warning" "$OUT" "$WARN"
assert_file_lacks "proxy stopped on purpose: no health check" "$STUB/calls.log" ".State.Health}}{{.State.Health.Status}}{{else}}none{{end}} cinefilm-proxy"
new_world; echo unhealthy > "$STUB/proxy_health"; run_rollback v0.15.13 v0.16.0
assert_not_contains "newer target: no proxy warning" "$OUT" "$WARN"

# a newer target: the proxy is not touched
new_world; run_rollback v0.15.13 v0.16.0
assert_eq "rollback to v0.15.13: rolled back" "1" "$RC"
assert_file_has "v0.15.13: the app is recreated" "$STUB/calls.log" "--force-recreate cinefilm [V=v0.15.13]"
assert_file_lacks "v0.15.13: the proxy is never named" "$STUB/calls.log" "cinefilm-proxy"
assert_not_contains "v0.15.13: nothing about Funnel" "$OUT" "funnel"

# --- a pull failure is infrastructure (3), never a rollback --------------------------------------------------------------
new_world; deployed v0.1.0; touch "$STUB/fail_pull"
run_deploy v0.2.0 SMOKE_ENFORCE=true
assert_eq "pull fails: exit 3" "3" "$RC"
assert_file_lacks "pull fails: nothing started or rolled back" "$STUB/calls.log" " up -d"

# --- first deployment: nothing to dump, no rollback target ---------------------------------------------------------------
new_world
run_deploy v0.1.0 SMOKE_ENFORCE=true
assert_eq "first deploy succeeds" "0" "$RC"
assert_file_lacks "first deploy: no dump taken" "$STUB/calls.log" "docker exec"
assert_file_has "first deploy: started" "$STUB/calls.log" "up -d [V=v0.1.0]"
assert_file_missing "first deploy: no .previous-version" "$DH/.previous-version"

new_world; echo v0.1.0 > "$STUB/unhealthy_versions"
run_deploy v0.1.0 SMOKE_ENFORCE=true
assert_eq "first deploy broken + enforced: no previous version, manual action (2)" "2" "$RC"

# --- existing deployment, database container stopped: start it and dump, or abort ------------------------------------------
new_world; deployed v0.1.0; rm "$STUB/db_running"
run_deploy v0.2.0
assert_eq "db stopped on an existing deployment: still deploys" "0" "$RC"
s="$(line_of 'up -d --no-deps cinefilm-db')"; d="$(line_of 'docker exec cinefilm-db')"; p="$(line_of 'compose.* pull')"
if [ "$s" -gt 0 ] && [ "$s" -lt "$d" ] && [ "$d" -lt "$p" ]; then ok "db started, then dumped, then pulled"; else bad "order start=$s dump=$d pull=$p"; fi

new_world; deployed v0.1.0; rm "$STUB/db_running"; touch "$STUB/fail_dbstart"
run_deploy v0.2.0
assert_eq "db cannot be started on an existing deployment: abort" "1" "$RC"
assert_file_lacks "no dump, no pull when the db cannot start" "$STUB/calls.log" " pull"

new_world; touch "$STUB/has_pgdata"   # no version files, but a database is on disk (an earlier first deploy half done)
run_deploy v0.1.0
assert_file_has "a database on disk counts as existing: db started to dump" "$STUB/calls.log" "up -d --no-deps cinefilm-db"
assert_file_has "and dumped" "$STUB/calls.log" "docker exec cinefilm-db"

new_world; echo v0.1.0 > "$DH/.deployed-version"   # deployed before, but the data directory is empty
run_deploy v0.2.0
assert_eq "previous deploy but no PG_VERSION: refuse (EMPTY database guard)" "1" "$RC"
assert_file_lacks "guard: nothing pulled" "$STUB/calls.log" " pull"

# --- the media mount is only ever probed read-only --------------------------------------------------------------------------
new_world; deployed v0.1.0
run_deploy v0.2.0 SMOKE_ENFORCE=true
bad_lines="$(grep 'workhorse-films' "$STUB/calls.log" | grep -vE '^(mountpoint|ls) ' || true)"
assert_eq "only mountpoint and ls ever mention /mnt/workhorse-films" "" "$bad_lines"
assert_file_has "mountpoint was probed" "$STUB/calls.log" "mountpoint -q /mnt/workhorse-films"
writes="$(grep -nE '(touch|rm|mkdir|cp|mv|tee|dd|chmod|chown|>>?) *[^ ]*/mnt/workhorse-films' "$REPO"/scripts/*.sh "$REPO"/scripts/lib/*.sh || true)"
assert_eq "no script writes under /mnt/workhorse-films" "" "$writes"

# --- the script and the compose file agree on the data directory ------------------------------------------------------------
compose_default="$(grep -oE '\$\{CINEFILM_DATA_DIR:-[^}]*\}' "$REPO/deploy/docker-compose.yml" | sort -u)"
assert_eq "compose has exactly one default for the data directory" "1" "$(printf '%s\n' "$compose_default" | grep -c .)"
# shellcheck source=/dev/null
. "$REPO/scripts/lib/release-lib.sh"
# shellcheck disable=SC2154
assert_eq "compose default equals the scripts' default" "\${CINEFILM_DATA_DIR:-${CINEFILM_DATA_DIR_DEFAULT}}" "$compose_default"
hardcoded="$(grep -n '/home/gregochr/cinefilm-data' "$REPO/deploy/docker-compose.yml" | grep -v 'CINEFILM_DATA_DIR:-' || true)"
assert_eq "compose has no hard-coded data path outside the default" "" "$hardcoded"
new_world; deployed v0.1.0
run_deploy v0.2.0
assert_file_has "deploy checked the PG_VERSION guard under the same data directory it was given" "$STUB/calls.log" "-v ${DATA}/postgres:/d:ro"

finish_tests
