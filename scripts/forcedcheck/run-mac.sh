#!/bin/bash
# The forced-check proof kit on workhorse (owner-run, native macOS 15 on Intel, no Docker): docs/engineering/dev-and-testing.md
# "The forced-check kit (K1a)" and docs/engineering/forced-baseline-plan.md (Proof, the kit and steps 1-2). Read-only: it
# changes nothing in the library or the database. Written for macOS's own /bin/bash 3.2. It never prompts, so it can run
# under nohup over ssh. The setup it shares with bench-mac.sh is in mac-lib.sh.
#
#   run-mac.sh setup [--home D]                       the pinned Python, venv and models, once; nothing is run
#   run-mac.sh kcheck [--home D] [--export D] [--media-root D]    the scan and B's clip pass on Shrek and Marigold, then the gates
#   run-mac.sh scan --film-id N [--home D] [--export D] [--media-root D]    one film
#   run-mac.sh confirm [--film-id N] [--home D] [--export D] [--media-root D]    A and B on the flagged clips of films already
#                                                     scanned (Shrek and Marigold without --film-id); never rescans
#   run-mac.sh lines [--film-id N] [--home D] [--export D] [--media-root D]    A and B on every eligible line of every stored
#                                                     candidate of films already scanned (the same two without --film-id)
#   run-mac.sh queue [--home D] [--export D] [--media-root D]    every film of the export: scan (no clip pass), confirm,
#                                                     text match, lines; skips what is current, goes on past a failed film
#   run-mac.sh summary [--home D] [--export D]        the cost lines and the gates again, from the saved JSON
#   run-mac.sh score [--film-id N] [--home D]         runs, line verdicts and candidate scores from the saved JSON, no model
#                                                     (every confirmed film without --film-id)
#
# --home (or FORCED_CHECK_HOME) is where everything is written, default ~/forced-check, and needs 10 G free on its volume.
# --export is the directory export.sh made on the server and scp'd here (default <home>/export). --media-root is where
# the server's /media/ is on this Mac (default "/Volumes/Media Library/Movies"): a film is used only if it exists there
# with the exported size, never another file. Results: <home>/mac/out/film-<media file id>.json (film paths and subtitle
# text: keep it private; film-<id>.confirm.json is the confirm step's, film-<id>.lines.json the lines step's,
# film-<id>.score.json score's, film-<id>.text.json the text match's); logs beside them. A (SpeechBrain on PyTorch) has a
# venv of its own, <home>/mac/venv-a, from bench-mac-a-requirements.lock: numpy differs from the faster-whisper venv's. Everything runs at nice 19 and waits between
# batches while an ffmpeg runs. setup, kcheck, scan, confirm, lines and queue take <home>/mac/run.lock, so a second run on the same home
# refuses; summary and score take no lock and, while a run holds it, use the code that run staged.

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

usage() { die "usage: run-mac.sh setup | kcheck | scan --film-id N | confirm [--film-id N] | lines [--film-id N] | queue | summary | score [--film-id N]  [--home <dir>] [--export <dir>] [--media-root <dir>]"; }

trap stop INT TERM HUP # under nohup HUP stays ignored

# py_in VENV SCRIPT ARGS...: a staged python script, niced, in <home>/mac/VENV.
py_in() {
    local venv="$1" script="$2"
    shift 2
    PYTHONDONTWRITEBYTECODE=1 HF_HUB_OFFLINE=1 PYTHONPATH="$W/code" nice -n 19 "$W/$venv/bin/python" -B "$W/code/$script" "$@"
}

fc_py() { py_in venv forced_check.py "$@"; }

# try_resolve ID_ARGS...: the film's path mapped and its size checked (or the reason it is refused), before any model.
try_resolve() { fc_py resolve --export "$EXPORT" --media-root "$MEDIA_ROOT" "$@" < /dev/null > /dev/null; }

resolve_film() { try_resolve "$@" || die "stopping: that film cannot be used (see above)"; }

# try_scan LABEL ID_ARGS...: one film's scan (and clip pass, unless --no-clips); its log is out/scan-LABEL.log.
try_scan() {
    local label="$1" rc
    shift
    wait_idle
    echo "scanning $label" >&2
    fc_py scan --export "$EXPORT" --media-root "$MEDIA_ROOT" --model-dir "$W/models/large-v3" \
        --lid-model "$W/models/lid176/lid.176.ftz" --out-dir "$W/out" --pause-file "$W/out/.pause" "$@" \
        < /dev/null 2>&1 | tee "$W/out/scan-$label.log" >&2
    rc=${PIPESTATUS[0]}
    [[ "$rc" -eq 0 ]] || { echo "$MAC_NAME: $label: FAILED with exit $rc; see $W/out/scan-$label.log" >&2; return 1; }
}

scan_film() { try_scan "$@" || exit 1; }

# A's python: its own venv, so numpy 1 and torch 2.2.2 never meet the faster-whisper venv's numpy 2.
fc_py_a() { py_in venv-a forced_check.py "$@"; }

# parts_film STEP SCRIPT LABEL ID_ARGS...: STEP (confirm or lines) on one film: B (decodes the clips), then A on the same
# clips, then the merge, which prints. Returns 1 when a step fails (never dies), so the other film still runs and
# two_parts() exits 1 at the end.
parts_film() {
    local step="$1" script="$2" label="$3" log
    shift 3
    log="$W/out/$step-$label.log"
    wait_idle
    echo "running $step on $label" >&2
    py_in venv "$script" "$step" --part b --export "$EXPORT" --media-root "$MEDIA_ROOT" --model-dir "$W/models/large-v3" \
        --out-dir "$W/out" --pause-file "$W/out/.pause" "$@" < /dev/null 2>&1 | tee "$log" >&2
    [[ "${PIPESTATUS[0]}" -eq 0 ]] || { echo "$MAC_NAME: $label: B FAILED; see $log" >&2; return 1; }
    py_in venv-a "$script" "$step" --part a --export "$EXPORT" --lid-dir "$W/models/voxlingua107" --out-dir "$W/out" \
        --pause-file "$W/out/.pause" "$@" < /dev/null 2>&1 | tee -a "$log" >&2
    [[ "${PIPESTATUS[0]}" -eq 0 ]] || { echo "$MAC_NAME: $label: A FAILED; see $log" >&2; return 1; }
    py_in venv "$script" "$step" --part merge --export "$EXPORT" --out-dir "$W/out" "$@" < /dev/null
}

text_py() { py_in venv forced_text.py "$@" < /dev/null; }

step_current() { text_py current --step "$1" --export "$EXPORT" --out-dir "$W/out" --film-id "$2"; }

# queue_parts AT STEP SCRIPT ID [ARG...]: confirm or lines on one film, unless its result is current (0, or 4: some clips
# failed, setting the caller's "some"). A step that failed yet wrote a current result is noted and the film goes on.
queue_parts() {
    local at="$1" step="$2" script="$3" id="$4" rc=0 state=0
    shift 4
    step_current "$step" "$id" || state=$?
    if [[ "$state" -eq 0 || "$state" -eq 4 ]]; then
        echo "$at: $step already done, skipped" >&2
    else
        echo "$at: $step" >&2
        rm -f "$W/out/film-$id.$step.json" "$W/out/film-$id.score.json" # a failed step must leave no old result or score
        parts_film "$step" "$script" "film-$id" --film-id "$id" "$@" || rc=1
        state=0
        step_current "$step" "$id" || state=$?
        [[ "$state" -eq 0 || "$state" -eq 4 ]] || return 1
        [[ "$rc" -eq 0 ]] || echo "$at: $step reported a failure but wrote its result (failed clips, see its log); going on" >&2
    fi
    [[ "$state" -eq 0 ]] || some=1
}

# queue_film AT ID: one film's four steps; returns 1 at the first that fails, 5 when done with some failed clips.
queue_film() {
    local at="$1" id="$2" rc=0 some=0
    try_resolve --film-id "$id" || return 1
    if step_current scan "$id"; then
        echo "$at: scan already done, skipped" >&2
    else
        echo "$at: scan" >&2
        try_scan "film-$id" --film-id "$id" --no-clips || return 1
        step_current scan "$id" || return 1
    fi
    queue_parts "$at" confirm forced_check.py "$id" || return 1
    echo "$at: text" >&2
    text_py text --export "$EXPORT" --out-dir "$W/out" --film-id "$id" || rc=$?
    case "$rc" in
        0) queue_parts "$at" lines forced_lines.py "$id" --skip-text-english || return 1 ;;
        3) echo "$at: no candidate left to hear, no lines step" >&2 ;;
        *) return 1 ;;
    esac
    [[ "$some" -eq 0 ]] || return 5
}

# Every film of the export. Each runs as a job of its own process group (set -m), and the script waits for it, so that a
# signal to this PID is handled at once and ends the film's processes too.
queue() {
    local list id rc n=0 done_n=0 failed_n=0 failed="" partly="" ids=()
    list="$(text_py films --export "$EXPORT")" || die "queue: the export cannot be used (see above); nothing was started"
    while read -r id; do ids+=("$id"); done <<< "$list"
    start_watcher
    for id in "${ids[@]}"; do
        n=$((n + 1))
        (check_disk) || die "queue: stopped before film $n of ${#ids[@]} ($id): not enough free disk (above); $done_n done, $failed_n failed. Free some and run queue again"
        set -m
        (set +m; queue_film "queue: film $n of ${#ids[@]} ($id)" "$id") &
        STEP_GROUP=$!
        set +m
        rc=0
        wait "$STEP_GROUP" || rc=$?
        if [[ "$rc" -eq 0 || "$rc" -eq 5 ]]; then
            done_n=$((done_n + 1))
            [[ "$rc" -eq 0 ]] || partly="$partly${partly:+, }$id"
        else
            failed_n=$((failed_n + 1))
            failed="$failed${failed:+, }$id"
            echo "queue: film $n of ${#ids[@]} ($id): FAILED (see above); going on" >&2
        fi
        STEP_GROUP=""
    done
    [[ -z "$partly" ]] || echo "queue: films with some failed clips: $partly"
    echo "queue: ${#ids[@]} films: $done_n done, $failed_n failed${failed:+ ($failed)}"
    [[ "$failed_n" -eq 0 ]]
}

report() { fc_py report --export "$EXPORT" --out-dir "$W/out" "$@" < /dev/null; }

# One run at a time on a home: two share the venvs, the downloads, the code and the results. The lock is the directory
# <home>/mac/run.lock (mkdir is atomic; macOS has no flock), its file "holder" the PID, then the start time.
# shellcheck disable=SC2034  # RUN_LOCK and RUN_TAKEOVER are read by cleanup in mac-lib.sh
take_run_lock() {
    local lock="$W/run.lock" pid=""
    if mkdir "$lock" 2> /dev/null; then
        RUN_LOCK="$lock"
        hold_run_lock "$lock"
        return
    fi
    [[ -d "$lock" ]] || die "cannot create $lock"
    pid="$(head -n 1 "$lock/holder" 2> /dev/null)"
    [[ "$pid" =~ ^[0-9]+$ ]] \
        || die "$lock names no PID: if no other run-mac.sh is running on this home, remove that directory. Nothing was started"
    kill -0 "$pid" 2> /dev/null \
        && die "another run holds this home: PID $pid, started $(sed -n 2p "$lock/holder"). Wait for it, or stop it with 'kill $pid'; if PID $pid is not run-mac.sh, remove $lock. Nothing was started"
    # A second directory, so that of two runs that both find the lock stale only one takes it over.
    mkdir "$lock.takeover" 2> /dev/null \
        || die "another run is taking over $lock (if none is running, remove $lock.takeover). Nothing was started"
    RUN_TAKEOVER="$lock.takeover"
    if [[ "$(head -n 1 "$lock/holder" 2> /dev/null)" != "$pid" ]]; then
        die "another run has just taken $lock. Nothing was started"
    fi
    echo "$MAC_NAME: taking over the lock of PID $pid, which is no longer running" >&2
    RUN_LOCK="$lock"
    hold_run_lock "$lock"
    rmdir "$lock.takeover"
    RUN_TAKEOVER=""
}

# run_is_going: a live PID holds this home's lock.
run_is_going() {
    local pid
    pid="$(head -n 1 "$W/run.lock/holder" 2> /dev/null)"
    [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2> /dev/null
}

hold_run_lock() { printf '%s\n%s\n' "$$" "$(date '+%Y-%m-%d %H:%M:%S')" > "$1/holder" || die "cannot write $1/holder"; }

# Python, venv and models, once; the code every time (it may have changed). "prepare confirm" adds A's venv and model.
prepare() {
    check_disk
    setup_dirs out
    trap cleanup EXIT # before the lock, so that a failure while taking it releases it
    take_run_lock
    stage_files forced_check.py forced_lines.py forced_score.py forced_text.py bench.py bench-mac-requirements.lock bench-mac-a-requirements.lock line_check.py speech_map.py
    install_python
    install_venv
    [[ "$CMD" = confirm || "$CMD" = lines ]] && check_step # before the downloads and before any model loads
    fetch_large_v3
    fetch_text_lid
    if [[ "${1:-}" = confirm ]]; then
        install_venv "$W/venv-a" bench-mac-a-requirements.lock "SpeechBrain and PyTorch (A)"
        fetch_lid
        smoke
    fi
}

# smoke: A and B each load and run on 2 s of synthetic audio (a minute in all), so a runtime that cannot work stops the run
# now, with its error, and not after hours of the scan.
smoke() {
    local out
    out="$(fc_py_a smoke --part a --lid-dir "$W/models/voxlingua107" < /dev/null 2>&1)" \
        || { echo "$out" >&2; die "A cannot run in $W/venv-a (the error is above); nothing was started"; }
    echo "$out" >&2
    out="$(fc_py smoke --part b --model-dir "$W/models/large-v3" < /dev/null 2>&1)" \
        || { echo "$out" >&2; die "B cannot run in $W/venv (the error is above); nothing was started"; }
    echo "$out" >&2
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

# The merge's exit code is the film's: 1 when a clip failed in A or B (the result is kept). One film's failure does not stop the other.
# check_films STEP SCRIPT ID_FLAG ID...: every film's media, then its inputs (--part check: the scan, and for lines the
# candidates), so that a fault in the second film's stops the run before the first film's hours of work.
check_films() {
    local step="$1" script="$2" flag="$3" id
    shift 3
    for id in "$@"; do resolve_film "$flag" "$id"; done
    for id in "$@"; do
        py_in venv "$script" "$step" --part check --export "$EXPORT" --out-dir "$W/out" "$flag" "$id" < /dev/null \
            || die "stopping: the inputs of that film cannot be used (see above); nothing was started"
    done
}

check_step() {
    local script=forced_check.py
    [[ "$CMD" = lines ]] && script=forced_lines.py
    if [[ -n "$FILM_ID" ]]; then check_films "$CMD" "$script" --film-id "$FILM_ID"; else check_films "$CMD" "$script" --sidecar 144 199; fi
}

# two_parts STEP SCRIPT: the film asked for, else Shrek and Marigold, all already checked.
two_parts() {
    local rc=0
    if [[ -n "$FILM_ID" ]]; then
        start_watcher
        parts_film "$1" "$2" "film-$FILM_ID" --film-id "$FILM_ID" || rc=1
        return "$rc"
    fi
    start_watcher
    parts_film "$1" "$2" shrek --sidecar 144 || rc=1
    parts_film "$1" "$2" marigold --sidecar 199 || rc=1
    return "$rc"
}

parse_args() {
    CMD="${1:-}"
    case "$CMD" in
        setup | kcheck | scan | confirm | lines | queue | summary | score) shift ;;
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
    [[ "$CMD" = scan || "$CMD" = confirm || "$CMD" = lines || "$CMD" = score || -z "$FILM_ID" ]] || usage
    [[ -n "$EXPORT" ]] || EXPORT="$FC/export"
}

main() {
    parse_args "$@"
    case "$CMD" in
        summary)
            setup_dirs out
            [[ -x "$W/venv/bin/python" ]] || die "no results yet in $W"
            # A run that is going has staged its own code, and its next step must find that code unchanged.
            run_is_going || stage_files forced_check.py forced_lines.py forced_score.py forced_text.py bench.py line_check.py speech_map.py
            local rc=0
            report || rc=$?
            # A run that is going may have staged code from before the lines step.
            if [[ -f "$W/code/forced_lines.py" ]]; then
                py_in venv forced_lines.py summary --out-dir "$W/out" < /dev/null || rc=1
            fi
            if [[ -f "$W/code/forced_text.py" ]]; then
                text_py summary --out-dir "$W/out" || rc=1
            fi
            return "$rc"
            ;;
        score)
            setup_dirs out
            [[ -x "$W/venv/bin/python" ]] || die "no results yet in $W"
            # As summary: no lock, and never new code under a run that is going.
            run_is_going || stage_files forced_check.py forced_lines.py forced_score.py forced_text.py bench.py line_check.py speech_map.py
            [[ -f "$W/code/forced_score.py" ]] \
                || die "the run that holds this home staged code with no scoring step: run score again when it has finished"
            local args=(score --out-dir "$W/out")
            [[ -z "$FILM_ID" ]] || args+=(--film-id "$FILM_ID")
            py_in venv forced_score.py "${args[@]}" < /dev/null
            ;;
        setup) prepare confirm; echo "ready: $W (python, venv, venv-a, large-v3, lid.176.ftz, voxlingua107)" >&2 ;;
        confirm | lines)
            need_export
            setup_dirs out
            if [[ -n "$FILM_ID" && ! -f "$W/out/film-$FILM_ID.json" ]]; then
                die "no scan result for film $FILM_ID in $W/out: run 'scan --film-id $FILM_ID' first"
            fi
            prepare confirm # the lines step needs what confirm does: both venvs, both models and the smoke check
            if [[ "$CMD" = lines ]]; then two_parts lines forced_lines.py; else two_parts confirm forced_check.py; fi
            exit $?
            ;;
        kcheck) need_export; prepare; kcheck ;;
        queue)
            need_export
            setup_dirs out
            prepare confirm # both venvs, both models and the smoke check, once for every film
            queue
            exit $?
            ;;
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
