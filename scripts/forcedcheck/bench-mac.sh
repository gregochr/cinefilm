#!/bin/bash
# The forced-check cost bench on workhorse (owner-run, native macOS 15 on Intel, no Docker): docs/engineering/dev-and-testing.md
# "The macOS bench on workhorse" and docs/engineering/forced-baseline-plan.md (Proof step 0, "Bench result (server, 2026-12-19)").
# Read-only: it changes nothing in the library or the database. Written for macOS's own /bin/bash 3.2 (no associative
# arrays, no mapfile, no ${x,,}).
#
#   bench-mac.sh --film <path> --server-out <dir> [--home <dir>]   every step (a result file that exists is skipped)
#   bench-mac.sh summary [--home <dir>]                            the report again, from the saved JSON
#
# --film: Shrek's file on workhorse's own disk. --server-out: a copy of the server's ~/forced-check/out/ (map.json and
# bench.json: the map and the cue and candidate counts). --home (or FORCED_CHECK_HOME) is where everything is written,
# default ~/forced-check; it needs 10 G free on its volume. Under <home>/mac: python/ venv/ models/ in/ out/ code/ and
# pip's cache and temp directory. The files hold film paths and subtitle text, so keep them private.
#
# It runs bench.py's whisper step (the clips are the server's: same map, same seed) for large-v3 and turbo, one model on
# disk at a time, at 2 and then 4 threads, at nice 19, and waits between clips while an ffmpeg runs on this Mac.
# It never prompts, so it can run under nohup over ssh.

set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
FC="${FORCED_CHECK_HOME:-$HOME/forced-check}"
MIN_FREE_KB=$((10 * 1024 * 1024))
THREADS_LIST="2 4"
# python-build-standalone, release 20261215: CPython 3.12.16, x86_64 macOS, install_only.
PBS_NAME="cpython-3.12.16+20261215-x86_64-apple-darwin-install_only.tar.gz"
PBS_URL="https://github.com/astral-sh/python-build-standalone/releases/download/20261215/cpython-3.12.16%2B20261215-x86_64-apple-darwin-install_only.tar.gz"
PBS_SHA256="b97d29d167d50b9e266b853edfcf8a2ff7923fb063cdf72c7e8f62e4ea9fc2f6"
WATCH=0
FILM=""
SERVER_OUT=""
CMD=run

die() { echo "forced-check bench (mac): $*" >&2; exit 1; }

usage() { die "usage: bench-mac.sh --film <path> --server-out <dir> [--home <dir>] | bench-mac.sh summary [--home <dir>]"; }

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
    [[ "$WATCH" -gt 0 ]] && kill "$WATCH" 2> /dev/null
    [[ -n "${W:-}" ]] && rm -f "$W/out/.pause"
}
stop() { cleanup; exit 130; }
trap stop INT TERM

# While an ffmpeg runs, the python waits at its next clip.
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
        die "only $((kb / 1024 / 1024)) G free on the volume of $FC ($kb KB); the bench needs 10 G. Use --home on a bigger disk"
    fi
    echo "free on the volume of $FC: $((kb / 1024 / 1024)) G" >&2
}

setup_dirs() {
    mkdir -p "$FC/mac" || die "cannot create $FC/mac"
    W="$(cd -P "$FC/mac" && pwd -P)"
    mkdir -p "$W/dl" "$W/in" "$W/out" "$W/models" "$W/code" "$W/server" "$W/tmp" "$W/pipcache"
    # pip's cache and temp files stay under --home, never the internal disk.
    # shellcheck disable=SC2034  # read by bench-models.sh
    FORCED_CHECK_MODELS_DIR="$W/models"
    export PIP_CACHE_DIR="$W/pipcache" TMPDIR="$W/tmp" PIP_NO_INPUT=1
}

# The scripts every time (they may have changed): beside bench-mac.sh, or in a checkout.
stage_code() {
    local f d
    for f in bench.py bench-mac-requirements.lock line_check.py speech_map.py; do
        for d in "$HERE" "$HERE/../linecheck" "$HERE/../speechmap"; do
            if [[ -f "$d/$f" ]]; then cp "$d/$f" "$W/code/$f" || die "cannot copy $f"; break; fi
        done
        [[ -f "$W/code/$f" ]] || die "$f must sit beside bench-mac.sh ($HERE)"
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

# The venv, once per lock file: --require-hashes, wheels only.
install_venv() {
    local sum
    sum="$(shasum -a 256 "$W/code/bench-mac-requirements.lock" | cut -d' ' -f1)"
    if [[ -f "$W/venv/.installed" ]] && [[ "$(cat "$W/venv/.installed")" = "$sum" ]]; then return 0; fi
    echo "installing faster-whisper and its dependencies into $W/venv (once)" >&2
    rm -rf "${W:?}/venv"
    "$W/python/bin/python3" -m venv "$W/venv" || die "cannot make the venv"
    "$W/venv/bin/pip" install --require-hashes --no-deps --only-binary=:all: -r "$W/code/bench-mac-requirements.lock" \
        || die "the dependency install failed"
    echo "$sum" > "$W/venv/.installed"
}

bench_py() {
    BENCH_MEDIA_ROOT="$MEDIA_ROOT" BENCH_WORK_ROOT="$W/" BENCH_PAUSE_FILE="$W/out/.pause" PYTHONDONTWRITEBYTECODE=1 \
        HF_HUB_OFFLINE=1 PYTHONPATH="$W/code" nice -n 19 "$W/venv/bin/python" -B "$W/code/bench.py" "$@"
}

# whisper_run NAME THREADS: bench.py's whisper step at that thread count; its failure is recorded, not fatal.
whisper_run() {
    local name="$1" threads="$2" stem rc
    stem="$W/out/whisper-$name-t$threads"
    if [[ -f "$stem.json" ]]; then echo "$name at $threads threads: done already" >&2; return 0; fi
    wait_idle
    echo "$name at $threads threads" >&2
    rm -f "$stem.failed"
    bench_py whisper --media "$FILM" --map "$W/server/map.json" --model "$name" --model-dir "$W/models/$name" \
        --out "$stem.json" --threads "$threads" < /dev/null 2>&1 | tee "$stem.log" >&2
    rc=${PIPESTATUS[0]}
    if [[ "$rc" -ne 0 ]]; then
        echo "$name at $threads threads: FAILED with exit $rc; see $stem.log" >&2
        echo "exit $rc" > "$stem.failed"
    fi
    return 0
}

# whisper_model NAME: fetch the model, run it at every thread count, delete it (the models are never on disk together).
whisper_model() {
    local name="$1" t todo=0
    for t in $THREADS_LIST; do [[ -f "$W/out/whisper-$name-t$t.json" ]] || todo=1; done
    if [[ "$todo" -eq 0 ]]; then echo "$name: done already" >&2; return 0; fi
    wait_idle
    case "$name" in
        large-v3) fetch_large_v3 ;;
        turbo) fetch_turbo ;;
    esac
    for t in $THREADS_LIST; do whisper_run "$name" "$t"; done
    rm -rf "${W:?}/models/$name"
}

report() {
    bench_py mac-report --server-out "$W/server" --out-dir "$W/out" < /dev/null || die "the report failed"
    echo "full detail: $W/out/bench-mac.json" >&2
}

parse_args() {
    if [[ "${1:-}" = summary ]]; then CMD=summary; shift; fi
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --film) [[ $# -ge 2 ]] || usage; FILM="$2"; shift 2 ;;
            --server-out) [[ $# -ge 2 ]] || usage; SERVER_OUT="$2"; shift 2 ;;
            --home) [[ $# -ge 2 ]] || usage; FC="$2"; shift 2 ;;
            *) usage ;;
        esac
    done
    [[ -n "$FC" ]] || usage
    if [[ "$CMD" = run ]]; then
        [[ -n "$FILM" && -n "$SERVER_OUT" ]] || usage
    elif [[ -n "$FILM" || -n "$SERVER_OUT" ]]; then
        usage
    fi
}

main() {
    parse_args "$@"
    if [[ "$CMD" = run ]]; then
        [[ -f "$FILM" ]] || die "the film is not a file: $FILM"
        [[ -f "$SERVER_OUT/map.json" && -f "$SERVER_OUT/bench.json" ]] \
            || die "$SERVER_OUT must hold the server's map.json and bench.json (a copy of its ~/forced-check/out/)"
        check_disk
    fi
    setup_dirs
    trap cleanup EXIT
    stage_code
    if [[ "$CMD" = summary ]]; then
        [[ -x "$W/venv/bin/python" && -f "$W/server/map.json" ]] || die "no results yet in $W"
        MEDIA_ROOT="$W/"
        report
        return
    fi
    FILM="$(cd -P "$(dirname "$FILM")" && pwd -P)/$(basename "$FILM")"
    MEDIA_ROOT="$(dirname "$FILM")/"
    cp "$SERVER_OUT/map.json" "$SERVER_OUT/bench.json" "$W/server/" || die "cannot copy the server's results"
    install_python
    install_venv
    start_watcher
    local m
    for m in large-v3 turbo; do whisper_model "$m"; done
    report
}

main "$@"
