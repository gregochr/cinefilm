#!/bin/bash
# The forced-check proof kit on workhorse (owner-run, native macOS 15 on Intel, no Docker): docs/engineering/dev-and-testing.md
# "The forced-check kit (K1a)" and docs/engineering/forced-baseline-plan.md (Proof, the kit and steps 1-2). Read-only: it
# changes nothing in the library or the database. Written for macOS's own /bin/bash 3.2. It never prompts, so it can run
# under nohup over ssh. The setup it shares with bench-mac.sh is in mac-lib.sh.
#
#   run-mac.sh setup [--home D]                       the pinned Python, venv and models, once; nothing is run
#   run-mac.sh kcheck [--home D] [--export D] [--media-root D]    the scan and B's clip pass on Shrek and Marigold, then the gates
#   run-mac.sh scan --film-id N [--home D] [--export D] [--media-root D]    one film
#   run-mac.sh summary [--home D] [--export D]        the cost lines and the gates again, from the saved JSON
#
# --home (or FORCED_CHECK_HOME) is where everything is written, default ~/forced-check, and needs 10 G free on its volume.
# --export is the directory export.sh made on the server and scp'd here (default <home>/export). --media-root is where
# the server's /media/ is on this Mac (default "/Volumes/Media Library/Movies"): a film is used only if it exists there
# with the exported size, never another file. Results: <home>/mac/out/film-<media file id>.json (film paths and subtitle
# text: keep it private); logs beside them. Everything runs at nice 19 and waits between batches while an ffmpeg runs.

set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
FC="${FORCED_CHECK_HOME:-$HOME/forced-check}"
EXPORT=""
MEDIA_ROOT="/Volumes/Media Library/Movies"
CMD=""
FILM_ID=""
W=""
# shellcheck disable=SC2034  # these three are read by mac-lib.sh
MAC_NAME="forced-check (mac)"
# shellcheck disable=SC2034
MAC_ROLE=checker
# shellcheck disable=SC2034
LOCK_NAME=bench-mac-requirements.lock

# shellcheck source=/dev/null
. "$HERE/mac-lib.sh" || { echo "run-mac.sh: mac-lib.sh must sit beside it ($HERE)" >&2; exit 1; }

usage() { die "usage: run-mac.sh setup | kcheck | scan --film-id N | summary  [--home <dir>] [--export <dir>] [--media-root <dir>]"; }

trap stop INT TERM

fc_py() {
    PYTHONDONTWRITEBYTECODE=1 HF_HUB_OFFLINE=1 PYTHONPATH="$W/code" nice -n 19 "$W/venv/bin/python" -B "$W/code/forced_check.py" "$@"
}

# resolve_args ID_ARGS...: the film's path mapped and its size checked (or the reason it is refused), before any model.
resolve_film() {
    fc_py resolve --export "$EXPORT" --media-root "$MEDIA_ROOT" "$@" < /dev/null > /dev/null \
        || die "stopping: that film cannot be used (see above)"
}

# scan_film LABEL ID_ARGS...: one film's scan and clip pass; its log is out/scan-LABEL.log.
scan_film() {
    local label="$1" rc
    shift
    wait_idle
    echo "scanning $label" >&2
    fc_py scan --export "$EXPORT" --media-root "$MEDIA_ROOT" --model-dir "$W/models/large-v3" \
        --lid-model "$W/models/lid176/lid.176.ftz" --out-dir "$W/out" --pause-file "$W/out/.pause" "$@" \
        < /dev/null 2>&1 | tee "$W/out/scan-$label.log" >&2
    rc=${PIPESTATUS[0]}
    [[ "$rc" -eq 0 ]] || die "$label: FAILED with exit $rc; see $W/out/scan-$label.log"
}

report() { fc_py report --export "$EXPORT" --out-dir "$W/out" "$@" < /dev/null; }

# Python, venv and models, once; the code every time (it may have changed).
prepare() {
    check_disk
    setup_dirs out
    trap cleanup EXIT
    stage_files forced_check.py bench.py bench-mac-requirements.lock line_check.py speech_map.py
    install_python
    install_venv
    fetch_large_v3
    fetch_text_lid
}

need_export() {
    [[ -f "$EXPORT/films.jsonl" && -f "$EXPORT/sidecars.jsonl" ]] \
        || die "$EXPORT must hold export.sh's films.jsonl and sidecars.jsonl (copy the export directory here with the scp line it printed)"
}

kcheck() {
    [[ -f "$EXPORT/kcheck-144.json" ]] || die "$EXPORT has no kcheck-144.json: make the export with 'export.sh kcheck'"
    resolve_film --sidecar 144
    resolve_film --sidecar 199
    start_watcher
    scan_film shrek --sidecar 144 --stretches "$EXPORT/kcheck-144.json"
    scan_film marigold --sidecar 199 --cue-lines
    report --require-gates
}

parse_args() {
    CMD="${1:-}"
    case "$CMD" in
        setup | kcheck | scan | summary) shift ;;
        *) usage ;;
    esac
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --home) [[ $# -ge 2 ]] || usage; FC="$2"; shift 2 ;;
            --export) [[ $# -ge 2 ]] || usage; EXPORT="$2"; shift 2 ;;
            --media-root) [[ $# -ge 2 ]] || usage; MEDIA_ROOT="$2"; shift 2 ;;
            --film-id) [[ $# -ge 2 && "$2" =~ ^[0-9]+$ ]] || usage; FILM_ID="$2"; shift 2 ;;
            *) usage ;;
        esac
    done
    [[ -n "$FC" ]] || usage
    [[ "$CMD" = scan ]] && { [[ -n "$FILM_ID" ]] || usage; }
    [[ "$CMD" = scan || -z "$FILM_ID" ]] || usage
    [[ -n "$EXPORT" ]] || EXPORT="$FC/export"
}

main() {
    parse_args "$@"
    case "$CMD" in
        summary)
            setup_dirs out
            [[ -x "$W/venv/bin/python" ]] || die "no results yet in $W"
            stage_files forced_check.py bench.py line_check.py speech_map.py
            report
            ;;
        setup) prepare; echo "ready: $W (python, venv, large-v3, lid.176.ftz)" >&2 ;;
        kcheck) need_export; prepare; kcheck ;;
        scan)
            need_export
            prepare
            resolve_film --film-id "$FILM_ID"
            start_watcher
            scan_film "film-$FILM_ID" --film-id "$FILM_ID"
            report
            ;;
    esac
}

main "$@"
