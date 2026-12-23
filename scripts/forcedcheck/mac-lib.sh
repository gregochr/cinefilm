#!/bin/bash
# shellcheck disable=SC2154  # HERE, FC, MAC_NAME, MAC_ROLE and LOCK_NAME are set by the sourcing script
# The setup that bench-mac.sh and run-mac.sh share on workhorse (macOS 15 on Intel, native, no Docker), sourced by both
# (written for macOS's own /bin/bash 3.2): the disk check on the --home volume, the directories under <home>/mac, the
# pinned python-build-standalone CPython, the hash-locked venv, the ffmpeg wait, and the pinned models (bench-models.sh).
# The sourcing script sets before it calls anything: HERE, FC (the home), MAC_NAME (the prefix of its messages),
# MAC_ROLE (what "needs 10 G": "bench", "checker") and LOCK_NAME (the lock file staged in <home>/mac/code).

MIN_FREE_KB=$((10 * 1024 * 1024))
# python-build-standalone, release 20261215: CPython 3.12.16, x86_64 macOS, install_only.
PBS_NAME="cpython-3.12.16+20261215-x86_64-apple-darwin-install_only.tar.gz"
PBS_URL="https://github.com/astral-sh/python-build-standalone/releases/download/20261215/cpython-3.12.16%2B20261215-x86_64-apple-darwin-install_only.tar.gz"
PBS_SHA256="b97d29d167d50b9e266b853edfcf8a2ff7923fb063cdf72c7e8f62e4ea9fc2f6"
WATCH=0
# run-mac.sh's lock directory while this process holds it, and its takeover guard while it has one; cleanup removes both.
RUN_LOCK=""
RUN_TAKEOVER=""
# The process group of run-mac.sh queue's current film, so that stop ends it too.
STEP_GROUP=""

die() { echo "$MAC_NAME: $*" >&2; exit 1; }

sha256_ok() { echo "$2  $1" | shasum -a 256 -c -; }

# shellcheck source=/dev/null
. "$HERE/bench-models.sh"

ffmpeg_running() { pgrep -x ffmpeg > /dev/null 2>&1; }

wait_idle() {
    while ffmpeg_running; do
        echo "an ffmpeg is running; waiting 30 s" >&2
        sleep 30
    done
}

cleanup() {
    # .pause is the watcher's: a run refused at the lock has none and must leave the holder's file alone.
    if [[ "$WATCH" -gt 0 ]]; then
        kill "$WATCH" 2> /dev/null
        rm -f "$W/out/.pause"
    fi
    # Emptied once removed: a signal runs cleanup twice, and the second must not remove a later run's lock.
    [[ -n "$RUN_LOCK" ]] && rm -rf "$RUN_LOCK"
    RUN_LOCK=""
    [[ -n "$RUN_TAKEOVER" ]] && rmdir "$RUN_TAKEOVER" 2> /dev/null
    RUN_TAKEOVER=""
}
# A step run in the foreground ends before its signal is handled; the queue's film is a group of its own, which is ended
# here, and gone before the lock is released.
end_step() {
    local tries=0
    [[ -n "$STEP_GROUP" ]] || return 0
    kill -TERM -- "-$STEP_GROUP" 2> /dev/null
    while kill -0 -- "-$STEP_GROUP" 2> /dev/null; do
        wait "$STEP_GROUP" 2> /dev/null
        tries=$((tries + 1))
        [[ "$tries" -lt 20 ]] || { kill -KILL -- "-$STEP_GROUP" 2> /dev/null; break; }
        sleep 1
    done
    STEP_GROUP=""
}
stop() { end_step; cleanup; exit 130; }

# While an ffmpeg runs, the python waits at its next clip or batch.
start_watcher() {
    (
        while :; do
            if ffmpeg_running; then touch "$W/out/.pause"; else rm -f "$W/out/.pause"; fi
            sleep 10
        done
    ) &
    WATCH=$!
}

# The free space of the volume that holds --home, not of the home volume.
check_disk() {
    local kb
    mkdir -p "$FC" || die "cannot create $FC"
    kb="$(df -Pk "$FC" | awk 'NR == 2 {print $4}')"
    [[ "$kb" =~ ^[0-9]+$ ]] || die "cannot read the free space of $FC from df"
    if [[ "$kb" -lt "$MIN_FREE_KB" ]]; then
        die "only $((kb / 1024 / 1024)) G free on the volume of $FC ($kb KB); the $MAC_ROLE needs 10 G. Use --home on a bigger disk"
    fi
    echo "free on the volume of $FC: $((kb / 1024 / 1024)) G" >&2
}

# setup_dirs [EXTRA...]: <home>/mac and its common directories, plus the named extras.
setup_dirs() {
    local d
    mkdir -p "$FC/mac" || die "cannot create $FC/mac"
    W="$(cd -P "$FC/mac" && pwd -P)"
    for d in dl models code tmp pipcache "$@"; do mkdir -p "$W/$d"; done
    # pip's cache and temp files stay under --home, never the internal disk.
    # shellcheck disable=SC2034  # read by bench-models.sh
    FORCED_CHECK_MODELS_DIR="$W/models"
    export PIP_CACHE_DIR="$W/pipcache" TMPDIR="$W/tmp" PIP_NO_INPUT=1
}

# stage_files FILE...: each copied to <home>/mac/code every time (it may have changed), from beside the sourcing script
# or from a checkout's scripts/linecheck, scripts/speechmap or scripts/forcedcheck. Copied aside and renamed into place, so
# a python starting meanwhile never reads half a file.
stage_files() {
    local f d tmp
    for f in "$@"; do
        for d in "$HERE" "$HERE/../linecheck" "$HERE/../speechmap" "$HERE/../forcedcheck"; do
            if [[ -f "$d/$f" ]]; then
                tmp="$W/code/$f.$$.tmp"
                if ! cp "$d/$f" "$tmp" || ! mv -f "$tmp" "$W/code/$f"; then
                    rm -f "$tmp"
                    die "cannot copy $f"
                fi
                break
            fi
        done
        [[ -f "$W/code/$f" ]] || die "$f must sit beside $(basename "$0") ($HERE)"
    done
}

install_python() {
    [[ -x "$W/python/bin/python3" && ! -e "$W/python.tmp" ]] && return 0
    echo "fetching $PBS_NAME" >&2
    curl --proto '=https' --proto-redir '=https' --tlsv1.2 -fsSL --retry 3 -o "$W/dl/python.tar.gz" "$PBS_URL" \
        || die "download of $PBS_NAME failed"
    if ! sha256_ok "$W/dl/python.tar.gz" "$PBS_SHA256" >&2; then
        rm -f "$W/dl/python.tar.gz"
        die "SHA-256 MISMATCH for $PBS_NAME: refusing to continue"
    fi
    # Unpacked beside the target and moved into place, so an interrupted unpack is never taken for the interpreter.
    rm -rf "${W:?}/python" "${W:?}/python.tmp"
    mkdir -p "$W/python.tmp"
    tar xzf "$W/dl/python.tar.gz" -C "$W/python.tmp" --strip-components 1 || die "cannot unpack $PBS_NAME"
    mv "$W/python.tmp" "$W/python" || die "cannot move the unpacked Python into place"
    rm -f "$W/dl/python.tar.gz"
    [[ -x "$W/python/bin/python3" ]] || die "$PBS_NAME has no python/bin/python3"
}

# install_venv [DIR LOCK WHAT]: a venv at DIR from the staged lock file LOCK, once per lock file's content: --require-hashes,
# wheels only. The defaults are the sourcing script's own: $W/venv from LOCK_NAME.
install_venv() {
    local dir="${1:-$W/venv}" lock="${2:-$LOCK_NAME}" what="${3:-faster-whisper and its dependencies}" sum
    sum="$(shasum -a 256 "$W/code/$lock" | cut -d' ' -f1)"
    if [[ -f "$dir/.installed" ]] && [[ "$(cat "$dir/.installed")" = "$sum" ]]; then return 0; fi
    echo "installing $what into $dir (once)" >&2
    rm -rf "${dir:?}"
    "$W/python/bin/python3" -m venv "$dir" || die "cannot make the venv $dir"
    "$dir/bin/pip" install --require-hashes --no-deps --only-binary=:all: -r "$W/code/$lock" \
        || die "the dependency install failed ($dir)"
    echo "$sum" > "$dir/.installed"
}
