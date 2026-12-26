#!/bin/bash
# Tests for scripts/lib/release-lib.sh: version parsing and the rollback decision. Pure, no docker.

set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=/dev/null
. "${HERE}/helpers.sh"
# shellcheck source=/dev/null
. "${HERE}/../lib/release-lib.sh"

for v in v0.1.0 v1.2.3 v10.20.30; do
    if is_valid_version "$v"; then ok "valid: $v"; else bad "valid: $v"; fi
done
for v in "" 0.1.0 v1 v1.2 v1.2.3.4 v01.2.3 v1.2.3-rc1 "v1.2.3 " vx.y.z; do
    if is_valid_version "$v"; then bad "invalid accepted: '$v'"; else ok "invalid rejected: '$v'"; fi
done

assert_eq "patch bump" "v1.2.4" "$(next_version v1.2.3 patch)"
assert_eq "minor bump resets patch" "v1.3.0" "$(next_version v1.2.3 minor)"
assert_eq "major bump resets the rest" "v2.0.0" "$(next_version v1.2.3 major)"
assert_eq "no previous tag starts at v0.0.1" "v0.0.1" "$(next_version "" patch)"
assert_eq "no previous tag, minor" "v0.1.0" "$(next_version "" minor)"
assert_eq "two-digit parts" "v1.10.0" "$(next_version v1.9.9 minor)"
if next_version v1.2.3 bogus >/dev/null; then bad "unknown kind accepted"; else ok "unknown kind rejected"; fi
if next_version garbage patch >/dev/null; then bad "garbage version accepted"; else ok "garbage version rejected"; fi

if version_gt v0.1.1 v0.1.0; then ok "patch is newer"; else bad "patch is newer"; fi
if version_gt v0.10.0 v0.9.0; then ok "0.10 is newer than 0.9 (numeric, not lexical)"; else bad "0.10 vs 0.9"; fi
if version_gt v0.1.0 v0.1.0; then bad "equal is not newer"; else ok "equal is not newer"; fi
if version_gt v0.1.0 v0.2.0; then bad "older is not newer"; else ok "older is not newer"; fi

assert_eq "pass: no action" "none" "$(rollback_decision 0 true)"
assert_eq "pass with enforce off: no action" "none" "$(rollback_decision 0 "")"
assert_eq "broken + enforce true: roll back" "rollback" "$(rollback_decision 1 true)"
assert_eq "broken + enforce unset: report only" "report-only" "$(rollback_decision 1 "")"
assert_eq "broken + enforce false: report only" "report-only" "$(rollback_decision 1 false)"
assert_eq "broken + enforce 'TRUE' is not true" "report-only" "$(rollback_decision 1 TRUE)"
assert_eq "inconclusive never rolls back" "report-only" "$(rollback_decision 3 true)"
assert_eq "misconfigured never rolls back" "report-only" "$(rollback_decision 4 true)"
assert_eq "unknown exit never rolls back" "report-only" "$(rollback_decision 137 true)"


# ingress_secret_is_wellformed: 32 to 200 letters and digits, nothing else.
SEC32="abcdefghijklmnopqrstuvwxyz012345"
for v in "$SEC32" "${SEC32}6" "$(printf 'A%.0s' $(seq 1 200))"; do
    if ingress_secret_is_wellformed "$v"; then ok "ingress secret accepted (${#v} characters)"; else bad "ingress secret rejected (${#v} characters)"; fi
done
for v in "" "${SEC32:0:31}" "$(printf 'A%.0s' $(seq 1 201))" "${SEC32} " "${SEC32}"$'\n' "${SEC32:0:10}-${SEC32:11}" "${SEC32:0:10}_${SEC32:11}" \
    "\"${SEC32}\"" "{${SEC32}}" "${SEC32:0:10} ${SEC32:11}" "${SEC32:0:10}#${SEC32:11}"; do
    if ingress_secret_is_wellformed "$v"; then bad "ingress secret accepted: length ${#v}"; else ok "ingress secret rejected: length ${#v}"; fi
done

# version_needs_public_site_shut: v0.15.12 and older, and anything that is not a version.
# shellcheck disable=SC2154
assert_eq "the last release without the ingress filter" "v0.15.12" "$LAST_VERSION_WITHOUT_INGRESS"
for v in v0.1.0 v0.9.99 v0.15.11 v0.15.12 "" garbage v0.16 "v0.16.0 " v1.0.0-rc1; do
    if version_needs_public_site_shut "$v"; then ok "public site must be shut for '$v'"; else bad "public site must be shut for '$v'"; fi
done
for v in v0.15.13 v0.16.0 v0.100.0 v1.0.0; do
    if version_needs_public_site_shut "$v"; then bad "public site left alone for $v"; else ok "public site left alone for $v"; fi
done

finish_tests
