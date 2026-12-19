#!/bin/bash
# The forced-check cost bench on workhorse (owner-run, native macOS 15 on Intel, no Docker): docs/engineering/dev-and-testing.md
# "The macOS bench on workhorse" and docs/engineering/forced-baseline-plan.md (Proof step 0, "Bench result (server, 2026-12-19)").
# Read-only: it changes nothing in the library or the database. Written for macOS's own /bin/bash 3.2 (no associative
# arrays, no mapfile, no ${x,,}). The setup it shares with run-mac.sh is in mac-lib.sh.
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
THREADS_LIST="2 4"
FILM=""
SERVER_OUT=""
CMD=run
W=""
# shellcheck disable=SC2034  # these three are read by mac-lib.sh
MAC_NAME="forced-check bench (mac)"
# shellcheck disable=SC2034
MAC_ROLE=bench
# shellcheck disable=SC2034
LOCK_NAME=bench-mac-requirements.lock

# shellcheck source=/dev/null
. "$HERE/mac-lib.sh" || { echo "bench-mac.sh: mac-lib.sh must sit beside it ($HERE)" >&2; exit 1; }

usage() { die "usage: bench-mac.sh --film <path> --server-out <dir> [--home <dir>] | bench-mac.sh summary [--home <dir>]"; }

trap stop INT TERM

# The scripts every time (they may have changed): beside bench-mac.sh, or in a checkout.
stage_code() { stage_files bench.py bench-mac-requirements.lock line_check.py speech_map.py; }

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
    setup_dirs in out server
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
