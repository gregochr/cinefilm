#!/bin/bash
# IMAGE-ONLY rollback to the previous release tag, after deploy.sh found the new release broken.
#
# Usage: scripts/auto-rollback.sh FAILED_VERSION       (also usable by hand: scripts/auto-rollback.sh vX.Y.Z)
# Reads ~/cinefilm/.previous-version (written by deploy.sh), recreates the `cinefilm` container on that tag,
# waits for health and re-runs the smoke. It NEVER touches the database: the failed release may have applied
# migrations (expand-then-contract keeps the previous image compatible). Restoring data from
# ~/cinefilm-backups/pre-release/ is a human decision (operations.md).
# For a target at or below LAST_VERSION_WITHOUT_INGRESS (release-lib.sh) it FIRST closes the public site:
# `cinefilm-proxy` is recreated on the target's image (which has no public site), or failing that stopped; if neither
# can be confirmed the app is left as it is. A recreated proxy that is not healthy afterwards is only warned about.
# For newer targets the proxy is not touched.
#
# Exit: 1 rolled back and verified (a rolled-back release is still a failed release), 2 manual action needed.

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=/dev/null
. "${SCRIPT_DIR}/lib/release-lib.sh"

FAILED="${1:-unknown}"
export DEPLOY_HOME="${DEPLOY_HOME:-$HOME/cinefilm}"
export CINEFILM_DATA_DIR="${CINEFILM_DATA_DIR:-$CINEFILM_DATA_DIR_DEFAULT}"

PREVIOUS="$(cat "${DEPLOY_HOME}/.previous-version" 2>/dev/null || true)"
if ! is_valid_version "$PREVIOUS"; then
    echo "ROLLBACK: no previous version recorded in ${DEPLOY_HOME}/.previous-version (first release?). Manual action needed." >&2
    exit 2
fi
if [[ "$PREVIOUS" = "$FAILED" ]]; then
    echo "ROLLBACK: the previous version is the failed one (${FAILED}). Manual action needed." >&2
    exit 2
fi

FUNNEL_OFF="sudo tailscale funnel --https=10000 off"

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

# Set when this run recreated the proxy (and left it running), so it is looked at again once the app is verified.
PROXY_RECREATED=false

# shut_public_site: 0 only when it is certain that the running proxy, if any, has no public site. Needs CINEFILM_VERSION
# to be the target. Older images have no listener on 8750, so the target's own image is the shut state.
shut_public_site() {
    local want="ghcr.io/gregochr/cinefilm-caddy:${PREVIOUS}" image stopped=true state
    echo "ROLLBACK: ${PREVIOUS} cannot guard the public site: closing it before the app is changed."
    if dc up -d --no-deps --force-recreate cinefilm-proxy \
        && image="$(docker inspect --format '{{.Config.Image}}' cinefilm-proxy 2>/dev/null)" \
        && [[ "$image" = "$want" ]]; then
        echo "ROLLBACK: cinefilm-proxy now runs ${PREVIOUS}, which has no public site."
        PROXY_RECREATED=true
        return 0
    fi
    echo "ROLLBACK: could not confirm cinefilm-proxy on ${PREVIOUS}: stopping it." >&2
    dc stop cinefilm-proxy || stopped=false
    state="$(proxy_state)"
    # A stop that failed is not trusted even if the container has exited: restart: unless-stopped would bring it back.
    case "${state}:${stopped}" in
        gone:* | exited:true | created:true | dead:true)
            echo "ROLLBACK: cinefilm-proxy is not running. The public site is closed and the tailnet site is DOWN too." >&2
            return 0
            ;;
    esac
    echo "ROLLBACK: cinefilm-proxy may still be running (state: ${state})." >&2
    return 1
}

echo "ROLLBACK: ${FAILED} -> ${PREVIOUS} (image only)"
export CINEFILM_VERSION="$PREVIOUS"
if version_needs_public_site_shut "$PREVIOUS"; then
    if ! shut_public_site; then
        echo "ROLLBACK: the public site could not be confirmed closed, so the app was NOT changed (${PREVIOUS} is not started)." >&2
        echo "ROLLBACK: turn Funnel off NOW: ${FUNNEL_OFF}. Manual action needed." >&2
        exit 2
    fi
    echo "ROLLBACK: turn Funnel off: ${FUNNEL_OFF}. The public site opens again at the next deploy of a newer release."
fi
if ! dc up -d --no-deps --force-recreate cinefilm; then
    echo "ROLLBACK: could not start ${PREVIOUS}. Manual action needed." >&2
    exit 2
fi
echo "$PREVIOUS" > "${DEPLOY_HOME}/.deployed-version"

if wait_healthy cinefilm 180 && EXPECT_COMMIT="" SMOKE_PROXY_URL="" bash "${SMOKE_SCRIPT:-${SCRIPT_DIR}/post-deploy-smoke.sh}"; then
    # The smoke does not go through the proxy, so a restart loop would otherwise pass unseen. A warning only.
    if [[ "$PROXY_RECREATED" = true ]] && ! wait_healthy cinefilm-proxy 60; then
        echo "WARNING: cinefilm-proxy is not healthy: the tailnet site is probably DOWN. See: docker logs cinefilm-proxy" >&2
    fi
    echo "ROLLBACK: ${PREVIOUS} is running and verified. ${FAILED} remains a FAILED release."
    exit 1
fi
echo "ROLLBACK: ${PREVIOUS} did not come up healthy either. Manual action needed." >&2
exit 2
