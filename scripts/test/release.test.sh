#!/bin/bash
# Tests for scripts/release.sh against throwaway git repos: a bare "origin", a working clone, and a stub `gh`.
# Every rejected release must leave NO tag locally and NO tag on origin.

set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
# shellcheck source=/dev/null
. "${HERE}/helpers.sh"

ROOT="$(mktemp -d)"
trap 'rm -rf "$ROOT"' EXIT
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.com GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.com
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null

# new_world: origin.git (bare), work (clone on main with one commit pushed), bin/ with stub gh and sleep.
new_world() {
    W="$(mktemp -d "$ROOT/w.XXXXXX")"
    git init -q --bare -b main "$W/origin.git"
    git clone -q "$W/origin.git" "$W/work" 2>/dev/null
    (cd "$W/work" && git checkout -q -b main 2>/dev/null; echo a > a; git add a; git commit -q -m one; git push -q origin main)
    mkdir -p "$W/bin"
    printf '#!/bin/bash\nexit 0\n' > "$W/bin/sleep"
    # gh: `run list` prints a run id. `run watch` exits with the next line of $W/gh_watch_rcs (consumed one per call), else
    # $W/gh_watch_rc (default 0), and logs each call to $W/watch_calls. `run view` prints $W/gh_view (the state the real
    # command's --jq would print) and exits per $W/gh_view_rc (default 0).
    cat > "$W/bin/gh" <<'EOS'
#!/bin/bash
W="$(dirname "$0")/.."
case "$2" in
    list) echo 4242 ;;
    watch)
        echo watch >> "$W/watch_calls"
        if [ -s "$W/gh_watch_rcs" ]; then
            rc="$(head -n 1 "$W/gh_watch_rcs")"
            tail -n +2 "$W/gh_watch_rcs" > "$W/gh_watch_rcs.tmp"; mv "$W/gh_watch_rcs.tmp" "$W/gh_watch_rcs"
            exit "$rc"
        fi
        exit "$(cat "$W/gh_watch_rc" 2>/dev/null || echo 0)" ;;
    view)
        # Like real gh: JSON from the fixture ("<status> <conclusion>"), then the script's own --jq applied with jq.
        # Any other --json fields exit 2, so a changed query in release.sh cannot pass unnoticed.
        [ "$(cat "$W/gh_view_rc" 2>/dev/null || echo 0)" = 0 ] || exit "$(cat "$W/gh_view_rc")"
        fields=""; expr=""
        while [ $# -gt 0 ]; do
            case "$1" in --json) fields="$2" ;; --jq) expr="$2" ;; esac
            shift
        done
        [ "$fields" = "status,conclusion" ] && [ -n "$expr" ] || { echo "stub gh: unexpected run view query" >&2; exit 2; }
        read -r status conclusion < "$W/gh_view"
        jq -n --arg s "$status" --arg c "${conclusion:-}" '{status: $s, conclusion: $c}' | jq -r "$expr" ;;
esac
EOS
    chmod +x "$W/bin/sleep" "$W/bin/gh"
}

release() { # VERSION: runs release.sh in the work clone; OUT, RC
    OUT="$(cd "$W/work" && PATH="$W/bin:$PATH" bash "$REPO/scripts/release.sh" "$@" 2>&1)"
    RC=$?
}
local_tags() { git -C "$W/work" tag --list | tr '\n' ' '; }
remote_tags() { git -C "$W/origin.git" tag --list | tr '\n' ' '; }

assert_rejected() { # DESCRIPTION: non-zero exit and no tag anywhere
    if [ "$RC" -ne 0 ]; then ok "$1: rejected"; else bad "$1: expected a non-zero exit"; fi
    assert_eq "$1: no local tag" "" "$(local_tags)"
    assert_eq "$1: no tag on origin" "" "$(remote_tags)"
}

new_world; echo dirty > "$W/work/a"
release v0.1.0
assert_rejected "dirty tree"
assert_contains "dirty tree says why" "$OUT" "not clean"

new_world; echo untracked > "$W/work/new-file"
release v0.1.0
assert_rejected "untracked file"

new_world; git -C "$W/work" checkout -q -b feature
release v0.1.0
assert_rejected "not on main"
assert_contains "not on main says why" "$OUT" "must be on main"

new_world; (cd "$W/work" && echo b > b && git add b && git commit -q -m local-only)
release v0.1.0
assert_rejected "main ahead of origin"
assert_contains "main ahead of origin says why" "$OUT" "local main differs from origin/main"

# behind only: fast-forwarded, then released at the new head
new_world
git clone -q "$W/origin.git" "$W/other" 2>/dev/null
(cd "$W/other" && echo c > c && git add c && git commit -q -m remote-only && git push -q origin main)
release v0.1.0
assert_eq "main behind origin: exit 0" "0" "$RC"
assert_contains "main behind origin: says it fast-forwards" "$OUT" "fast-forwarding"
assert_eq "main behind origin: work HEAD is origin's main" "$(git -C "$W/origin.git" rev-parse main)" "$(git -C "$W/work" rev-parse HEAD)"
assert_eq "main behind origin: tag on origin" "v0.1.0 " "$(remote_tags)"
assert_eq "main behind origin: tag points at the remote-only commit" "$(git -C "$W/other" rev-parse HEAD)" "$(git -C "$W/origin.git" rev-parse 'v0.1.0^{commit}')"

# diverged: a local commit and a different remote one
new_world
git clone -q "$W/origin.git" "$W/other" 2>/dev/null
(cd "$W/other" && echo c > c && git add c && git commit -q -m remote-only && git push -q origin main)
(cd "$W/work" && echo b > b && git add b && git commit -q -m local-only)
before_head="$(git -C "$W/work" rev-parse HEAD)"
release v0.1.0
assert_rejected "main diverged from origin"
assert_contains "main diverged says why" "$OUT" "local main differs from origin/main"
assert_eq "main diverged: local HEAD unchanged" "$before_head" "$(git -C "$W/work" rev-parse HEAD)"

# behind and dirty: rejected before any fast-forward
new_world
git clone -q "$W/origin.git" "$W/other" 2>/dev/null
(cd "$W/other" && echo c > c && git add c && git commit -q -m remote-only && git push -q origin main)
echo dirty > "$W/work/a"
before_head="$(git -C "$W/work" rev-parse HEAD)"
release v0.1.0
assert_rejected "behind with a dirty tree"
assert_contains "behind with a dirty tree says why" "$OUT" "not clean"
assert_eq "behind with a dirty tree: HEAD not moved" "$before_head" "$(git -C "$W/work" rev-parse HEAD)"

for v in 1.0.0 v1.0 v1.0.0-rc1 vx "v1.0.0 "; do
    new_world
    release "$v"
    assert_rejected "invalid version '$v'"
done

new_world; git -C "$W/work" tag -a v0.1.0 -m old; git -C "$W/work" push -q origin v0.1.0
before_local="$(local_tags)"; before_remote="$(remote_tags)"
release v0.1.0
if [ "$RC" -ne 0 ]; then ok "existing tag: rejected"; else bad "existing tag: expected non-zero"; fi
assert_eq "existing tag: local tags unchanged" "$before_local" "$(local_tags)"
assert_eq "existing tag: origin tags unchanged" "$before_remote" "$(remote_tags)"

new_world; git -C "$W/work" tag -a v0.2.0 -m old; git -C "$W/work" push -q origin v0.2.0
release v0.1.0
if [ "$RC" -ne 0 ]; then ok "older than the latest tag: rejected"; else bad "older version: expected non-zero"; fi
assert_eq "older version: no extra tag on origin" "v0.2.0 " "$(remote_tags)"

# --- a valid release: exactly one annotated tag, created and pushed --------------------------------------------------------
new_world
release v0.1.0
assert_eq "valid release: exit 0" "0" "$RC"
assert_eq "valid release: exactly one local tag" "v0.1.0 " "$(local_tags)"
assert_eq "valid release: exactly one tag on origin" "v0.1.0 " "$(remote_tags)"
assert_eq "the tag is annotated" "tag" "$(git -C "$W/work" cat-file -t refs/tags/v0.1.0)"
assert_eq "the tag points at main's head" "$(git -C "$W/work" rev-parse main)" "$(git -C "$W/origin.git" rev-parse 'v0.1.0^{commit}')"
assert_contains "it reports the deploy" "$OUT" "Deployed v0.1.0"

new_world; git -C "$W/work" tag -a v0.1.0 -m old; git -C "$W/work" push -q origin v0.1.0
release v0.1.1
assert_eq "a newer version after an existing tag: exit 0" "0" "$RC"
assert_eq "origin has both tags" "v0.1.0 v0.1.1 " "$(remote_tags)"

# --- regression: no tag and a long history (>20 commits) must not die of SIGPIPE under pipefail -----------------------------
new_world
(cd "$W/work" && for i in $(seq 1 25); do echo "$i" > "f$i"; git add "f$i"; git commit -q -m "commit $i"; done && git push -q origin main)
release v0.1.0
assert_eq "long history, no tag: exit 0" "0" "$RC"
assert_contains "long history, no tag: prints the commit list" "$OUT" "commit 25"
assert_contains "long history, no tag: reaches the tagging step" "$OUT" "Tagging v0.1.0"
assert_eq "long history, no tag: tag pushed" "v0.1.0 " "$(remote_tags)"

# --- failures after tagging ----------------------------------------------------------------------------------------------------
new_world
printf '#!/bin/sh\nexit 1\n' > "$W/origin.git/hooks/pre-receive"; chmod +x "$W/origin.git/hooks/pre-receive"
git -C "$W/work" config receive.denyCurrentBranch ignore
release v0.1.0
if [ "$RC" -ne 0 ]; then ok "failed push: non-zero exit"; else bad "failed push: expected non-zero"; fi
assert_eq "failed push: nothing on origin" "" "$(remote_tags)"
assert_eq "failed push: the local tag is removed again" "" "$(local_tags)"

new_world; echo 1 > "$W/gh_watch_rc"; echo "completed failure" > "$W/gh_view"
release v0.1.0
if [ "$RC" -ne 0 ]; then ok "failed deploy: non-zero exit"; else bad "failed deploy: expected non-zero"; fi
assert_contains "failed deploy says the deploy failed" "$OUT" "the deploy for v0.1.0 failed"
assert_not_contains "failed deploy does not claim success" "$OUT" "Deployed"
assert_eq "failed deploy: the tag was pushed before the watch failed" "v0.1.0 " "$(remote_tags)"

# a run that ended any other way is not called failed, and the conclusion is named
new_world; echo 1 > "$W/gh_watch_rc"; echo "completed cancelled" > "$W/gh_view"
release v0.1.0
if [ "$RC" -ne 0 ]; then ok "cancelled deploy: non-zero exit"; else bad "cancelled deploy: expected non-zero"; fi
assert_not_contains "cancelled deploy: no success claimed" "$OUT" "Deployed"
assert_not_contains "cancelled deploy: not called failed" "$OUT" "failed"
assert_contains "cancelled deploy: names the conclusion" "$OUT" "cancelled"

new_world; echo 1 > "$W/gh_watch_rc"; echo "completed timed_out" > "$W/gh_view"
release v0.1.0
if [ "$RC" -ne 0 ]; then ok "timed-out deploy: non-zero exit"; else bad "timed-out deploy: expected non-zero"; fi
assert_contains "timed-out deploy says the deploy failed" "$OUT" "the deploy for v0.1.0 failed"

# the watch breaks (GitHub API 500) but the run succeeded: the owner is told it deployed
new_world; echo 1 > "$W/gh_watch_rc"; echo "completed success" > "$W/gh_view"
release v0.1.0
assert_eq "watch error, run succeeded: exit 0" "0" "$RC"
assert_contains "watch error, run succeeded: says deployed" "$OUT" "Deployed v0.1.0."
assert_not_contains "watch error, run succeeded: no failure claimed" "$OUT" "failed"

# the watch breaks once while the run is going, then works on the retry
new_world; printf '1\n0\n' > "$W/gh_watch_rcs"; echo "in_progress " > "$W/gh_view"
release v0.1.0
assert_eq "watch error once, run in progress: exit 0 after the retry" "0" "$RC"
assert_contains "watch error once, run in progress: says deployed" "$OUT" "Deployed v0.1.0."
assert_not_contains "watch error once, run in progress: no failure claimed" "$OUT" "failed"
assert_eq "watch error once, run in progress: watched twice" "2" "$(wc -l < "$W/watch_calls" | tr -d ' ')"

# the watch keeps breaking and the run never settles: no claim of failure, a hint to look
new_world; echo 1 > "$W/gh_watch_rc"; echo "in_progress " > "$W/gh_view"
release v0.1.0
if [ "$RC" -ne 0 ]; then ok "watch never settles: non-zero exit"; else bad "watch never settles: expected non-zero"; fi
assert_not_contains "watch never settles: no failure claimed" "$OUT" "failed"
assert_not_contains "watch never settles: no success claimed" "$OUT" "Deployed"
assert_contains "watch never settles: points at gh run view" "$OUT" "gh run view 4242"
assert_eq "watch never settles: three attempts, no more" "3" "$(wc -l < "$W/watch_calls" | tr -d ' ')"

# gh run view errors too (API error again): treated as not finished, same bound
new_world; echo 1 > "$W/gh_watch_rc"; echo 1 > "$W/gh_view_rc"
release v0.1.0
if [ "$RC" -ne 0 ]; then ok "watch and view error: non-zero exit"; else bad "watch and view error: expected non-zero"; fi
assert_not_contains "watch and view error: no failure claimed" "$OUT" "failed"
assert_contains "watch and view error: points at gh run view" "$OUT" "gh run view 4242"
assert_eq "watch and view error: three attempts" "3" "$(wc -l < "$W/watch_calls" | tr -d ' ')"

finish_tests
