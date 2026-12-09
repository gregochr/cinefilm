#!/bin/bash
# The floor-speed kit's run script (docs/engineering/floor-rung-plan.md section 3, step 3; the manual is "The
# floor-speed kit" in docs/engineering/dev-and-testing.md). Run it on the server host, as the owner, in the directory
# that holds the printer's output:
#
#   bash run.sh plans.json            every run named in runs.txt, in order
#   bash run.sh plans.json RUN...     only these runs, in this order
#
# It reads runs.txt and args/<run>.args and .info beside plans.json (the printer's files; it parses no JSON) and writes
# times/<run>/ beside them, in the format scripts/floor-speed/read.mjs reads: launch, exit, segments, and tainted.
# `exit` holds `<time> <exit status of the ffmpeg launch>`. It also keeps ffmpeg's own messages in
# times/<run>/ffmpeg.log, which read.mjs ignores. Copy times/ to the Mac afterwards.
#
# The cache folder on the host belongs to uid 1001, as does the container, so this script creates and removes files
# only inside the container (docker exec cinefilm mkdir / rm) and reads the cache through its host side. Each run's
# ffmpeg is the container's own, at nice 10 like a live encode. A whole-film run is polled on its floor rung, and each
# segment is deleted, in every rung, once the next has appeared, so a film never sits on the disk. A seek run is polled
# on every rung and stopped once each has its second segment.
#
# Nothing else may encode while it runs: it refuses to start a run while docker top shows any ffmpeg or ffprobe in the
# container, or while the data disk has under 10 GB free, and a foreign ffmpeg or ffprobe that appears during a run
# marks that run tainted. The bash is 3.2 and the tools BSD-safe, so its tests run on the Mac.
#
# Environment (for the tests; the defaults are the server's): FLOOR_SPEED_DATA (~/cinefilm-data), FLOOR_SPEED_CLOCK
# (date +%s.%N: seconds with a fraction), FLOOR_SPEED_POLL (0.25 s between polls), FLOOR_SPEED_TAINT_POLLS (a docker
# top every 12 polls), FLOOR_SPEED_STOP_TICKS and FLOOR_SPEED_STOP_SLEEP (50 waits of 0.2 s, the 10 s timeout).
#
# Exit status: 0 every run done; 1 a signal, or a run that cannot be started or stopped (an ffmpeg that will not die
# stops the script); 2 a bad argument or kit file;
# 4 the container is busy; 5 not enough free space (before a run, or under 5 GB during one).

set -u

# The loop itself runs at nice 10, so its polling stays out of the encoder's way.
if [ -z "${FLOOR_SPEED_NICED:-}" ]; then
    FLOOR_SPEED_NICED=1
    export FLOOR_SPEED_NICED
    exec nice -n 10 "$BASH" "$0" "$@"
fi

CONTAINER=cinefilm
DATA="${FLOOR_SPEED_DATA:-${HOME}/cinefilm-data}"
HOST_ROOT="${DATA}/cache/floor-speed"
BOX_ROOT=/app/cache/floor-speed
POLL="${FLOOR_SPEED_POLL:-0.25}"
TAINT_POLLS="${FLOOR_SPEED_TAINT_POLLS:-12}"
STOP_TICKS="${FLOOR_SPEED_STOP_TICKS:-50}"
STOP_SLEEP="${FLOOR_SPEED_STOP_SLEEP:-0.2}"
PID_TICKS=100
MIN_FREE_KB=10485760
LOW_FREE_KB=5242880   # during a run: under 5 GB free stops it
NAME_PATTERN='^[A-Za-z0-9_-][A-Za-z0-9_-]*$'
PROCESS_PATTERN='(^|[[:space:]/])(ffmpeg|ffprobe)([[:space:]]|$)'

CURRENT=""      # the run that is started and not yet cleaned up
LAUNCHER=""     # the pid of the shell that runs the current run's docker exec
TDIR=""         # times/<current run>
KIND=""
FLOOR=""
START=0
RUNG_LIST=()
POLLED=()       # the rungs polled for segments, and for each the number of the segment to look for next
NEXT=()
DELETED=0

say() { printf '%s\n' "$*"; }
warn() { printf 'floor-speed: %s\n' "$*" >&2; }

# The clock: seconds with a fraction, one number. The word splitting of the command is the point.
now() {
    # shellcheck disable=SC2086
    ${FLOOR_SPEED_CLOCK:-date +%s.%N}
}

box() { docker exec "$CONTAINER" "$@"; }

# Every ffmpeg or ffprobe line of docker top (host pids, the whole command line).
processes() { docker top "$CONTAINER" 2>/dev/null | grep -E "$PROCESS_PATTERN"; }

# own_alive RUN: this run's ffmpeg is there. Only its command names its output folder, so that is how it is told apart.
own_alive() { processes | grep -qF "floor-speed/$1/"; }

# foreign_present RUN: an ffmpeg or ffprobe that is not this run's.
foreign_present() { processes | grep -vF "floor-speed/$1/" | grep -q .; }

# wait_gone RUN: waits up to the timeout for this run's own ffmpeg to be gone; foreign ones are ignored.
wait_gone() {
    local ticks=0
    while own_alive "$1"; do
        ticks=$((ticks + 1))
        if [ "$ticks" -gt "$STOP_TICKS" ]; then
            return 1
        fi
        sleep "$STOP_SLEEP"
    done
    return 0
}

# stop_run RUN: ends the run's ffmpeg and removes its folder, in this order: kill (in the container: docker exec does not
# pass signals on, and the image may have no procps), wait for the ffmpeg to be gone, kill -9 and wait again if it is
# not after the timeout, and only then rm -rf. A folder whose ffmpeg is still there is left, and the run is reported.
stop_run() {
    local run="$1" pidfile="${HOST_ROOT}/$1/pid" pid="" stopped=1
    if [ -n "$LAUNCHER" ] && [ ! -e "${TDIR}/exit" ]; then
        # A launch that has not written its pid yet must still be found: wait for the pid file, or for the launch to end.
        local waited=0
        while [ ! -s "$pidfile" ] && [ ! -e "${TDIR}/exit" ] && [ "$waited" -lt "$PID_TICKS" ]; do
            sleep "$POLL"
            waited=$((waited + 1))
        done
    fi
    if [ -n "$LAUNCHER" ] && [ ! -e "${TDIR}/exit" ] || own_alive "$run"; then
        if [ -s "$pidfile" ]; then
            pid=$(cat "$pidfile")
        fi
        case "$pid" in
            '' | *[!0-9]*)
                pid=""
                ;;
        esac
        if [ -n "$pid" ]; then
            # shellcheck disable=SC2016 # the $1 is for the container's sh
            box sh -c 'kill "$1"' sh "$pid" >/dev/null 2>&1
        fi
        if ! wait_gone "$run"; then
            if [ -n "$pid" ]; then
                # shellcheck disable=SC2016 # the $1 is for the container's sh
                box sh -c 'kill -9 "$1"' sh "$pid" >/dev/null 2>&1
            fi
            wait_gone "$run" || stopped=0
        fi
    fi
    if [ "$stopped" -eq 1 ]; then
        box rm -rf "${BOX_ROOT}/${run}" >/dev/null 2>&1
        case "$LAUNCHER" in
            '' | *[!0-9]*) ;;
            *) wait "$LAUNCHER" 2>/dev/null ;;
        esac
    else
        warn "the ffmpeg of ${run} would not stop: its folder ${BOX_ROOT}/${run} is left in place (kill it by hand)"
    fi
    CURRENT=""
    LAUNCHER=""
    [ "$stopped" -eq 1 ]
}

# The run that is going is stopped on EXIT (a normal end, or a die). A signal (Ctrl-C, or the HUP of a dropped SSH
# session) stops it in its own handler and then exits 1, so the stop does not depend on the EXIT trap after a trap's
# `exit` (on CI's bash 5.2 it once did not run for HUP; cause unproven). A signal during any stop (the end of a seek run, a
# low-disk stop, a die) runs the stop again, which is idempotent: kill, wait, rm -rf. Further signals are ignored while it
# runs. No further run starts: the handler never returns to the loop. A signal that lands while bash forks a subshell of the
# loop can run the handler in that child too (bash 3.2): $$ is the main shell's in every subshell, so the handler and
# cleanup ask is_main (the parent of a fresh sh is the shell running this code) and do nothing in a child.
# is_main: this code runs in the main shell, not in a subshell it forked (a command substitution or a pipeline).
is_main() {
    [ "$(exec sh -c 'echo $PPID')" = "$MAIN_PID" ]
}
cleanup() {
    is_main || return 0
    if [ -n "$CURRENT" ]; then
        stop_run "$CURRENT"
    fi
}
on_signal() {
    is_main || return 0
    trap '' INT TERM HUP
    trap - EXIT
    cleanup
    exit 1
}
MAIN_PID=$(exec sh -c 'echo $PPID')
trap cleanup EXIT
trap on_signal INT TERM HUP

die() {
    warn "$2"
    exit "$1"
}

# free_kb: free kilobytes on the data disk (empty when df cannot say).
free_kb() { df -Pk "$DATA" 2>/dev/null | awk 'NR == 2 { print $4 }'; }

# check_before_run: the two refusals, before every run.
check_before_run() {
    local free
    if ! docker top "$CONTAINER" >/dev/null 2>&1; then
        die 1 "docker top ${CONTAINER} fails: is the container running, and is this user in the docker group?"
    fi
    if processes | grep -q .; then
        die 4 "the container is busy: docker top shows an ffmpeg or ffprobe (a credits or keyframe job?). Wait and run again."
    fi
    free=$(free_kb)
    case "$free" in
        '' | *[!0-9]*)
            die 1 "cannot read the free space of ${DATA}"
            ;;
    esac
    if [ "$free" -lt "$MIN_FREE_KB" ]; then
        die 5 "under 10 GB is free on ${DATA} (${free} KB): the disk Postgres is on must not fill"
    fi
}

# read_info FILE: KIND, FLOOR, RUNG_LIST and START from a run's .info file.
read_info() {
    local line rungs=""
    KIND=""
    FLOOR=""
    START=""
    while IFS= read -r line; do
        case "$line" in
            kind=*) KIND="${line#kind=}" ;;
            floor=*) FLOOR="${line#floor=}" ;;
            rungs=*) rungs="${line#rungs=}" ;;
            startNumber=*) START="${line#startNumber=}" ;;
        esac
    done <"$1"
    case "$KIND" in
        whole | seek) ;;
        *) return 1 ;;
    esac
    case "$START" in
        '' | *[!0-9]*) return 1 ;;
    esac
    read -r -a RUNG_LIST <<<"$rungs"
    [ "${#RUNG_LIST[@]}" -gt 0 ] || return 1
    local rung found=0
    for rung in "${RUNG_LIST[@]}"; do
        if ! [[ "$rung" =~ $NAME_PATTERN ]]; then
            return 1
        fi
        if [ "$rung" = "$FLOOR" ]; then
            found=1
        fi
    done
    [ "$found" -eq 1 ]
}

# scan TIME: records every new segment of the polled rungs as seen at TIME.
scan() {
    local i=0 rung
    while [ "$i" -lt "${#POLLED[@]}" ]; do
        rung="${POLLED[$i]}"
        while [ -e "${HOST_ROOT}/${CURRENT}/${rung}/seg-${NEXT[$i]}.ts" ]; do
            printf '%s %s %s\n' "$rung" "${NEXT[$i]}" "$1" >>"${TDIR}/segments"
            NEXT[i]=$((NEXT[i] + 1))
        done
        i=$((i + 1))
    done
}

# prune: whole-film runs only. Every segment of the floor whose next has appeared (its time is already written) is
# deleted, in every rung, with one docker exec for the step.
prune() {
    local upto=$((NEXT[0] - 2)) n rung
    local paths=()
    if [ "$upto" -lt "$DELETED" ]; then
        return 0
    fi
    n="$DELETED"
    while [ "$n" -le "$upto" ]; do
        for rung in "${RUNG_LIST[@]}"; do
            paths+=("${BOX_ROOT}/${CURRENT}/${rung}/seg-${n}.ts")
        done
        n=$((n + 1))
    done
    box rm -f "${paths[@]}" >/dev/null 2>&1
    DELETED=$((upto + 1))
}

# seek_complete: every rung has its second segment.
seek_complete() {
    local i=0
    while [ "$i" -lt "${#POLLED[@]}" ]; do
        if [ "${NEXT[$i]}" -lt $((START + 2)) ]; then
            return 1
        fi
        i=$((i + 1))
    done
    return 0
}

# run_one RUN KITDIR TIMES
run_one() {
    local run="$1" kit="$2" times="$3" lowdisk=0 free args=() arg rung rungpaths=() tick=0 t dead complete=0 waited=0 rc
    if ! [[ "$run" =~ $NAME_PATTERN ]]; then
        die 2 "bad run name: ${run}"
    fi
    if [ ! -f "${kit}/args/${run}.args" ] || [ ! -f "${kit}/args/${run}.info" ]; then
        die 2 "no args/${run}.args and .info beside plans.json (run the printer again)"
    fi
    if ! read_info "${kit}/args/${run}.info"; then
        die 2 "args/${run}.info is not kind=whole|seek, floor=, rungs= and startNumber= (the floor among the rungs)"
    fi
    while IFS= read -r -d '' arg; do
        args+=("$arg")
    done <"${kit}/args/${run}.args"
    if [ "${#args[@]}" -eq 0 ]; then
        die 2 "args/${run}.args is empty"
    fi
    if [ -e "${HOST_ROOT}/${run}" ]; then
        die 1 "${HOST_ROOT}/${run} is left over from an earlier run: remove it first (docker exec ${CONTAINER} rm -rf ${BOX_ROOT}/${run})"
    fi
    check_before_run

    TDIR="${times}/${run}"
    rm -rf "$TDIR"
    mkdir -p "$TDIR"
    : >"${TDIR}/segments"
    CURRENT="$run"
    for rung in "${RUNG_LIST[@]}"; do
        rungpaths+=("${BOX_ROOT}/${run}/${rung}")
    done
    if ! box mkdir -p "${rungpaths[@]}" >/dev/null 2>&1; then
        die 1 "cannot make the run's folders inside the container"
    fi
    if [ ! -d "${HOST_ROOT}/${run}/${FLOOR}" ]; then
        die 1 "the run's folders are not there on the host (${HOST_ROOT}/${run}/${FLOOR}): is the cache volume where this script looks?"
    fi

    if [ "$KIND" = whole ]; then
        POLLED=("$FLOOR")
    else
        POLLED=("${RUNG_LIST[@]}")
    fi
    NEXT=()
    for rung in "${POLLED[@]}"; do
        NEXT+=("$START")
    done
    DELETED="$START"

    say "${run}: launch"
    now >"${TDIR}/launch"
    # Defensive, and not tested (the window around the fork cannot be hit deterministically): the marker covers a signal
    # before or just after the fork, before $! is known; stop_run then waits the full PID_TICKS for the pid file.
    LAUNCHER=starting
    (
        trap - EXIT INT TERM HUP
        docker exec -e LIBVA_DRIVER_NAME=i965 "$CONTAINER" sh -c 'echo $$ > "$1"; shift; exec nice -n 10 "$@"' \
            sh "${BOX_ROOT}/${run}/pid" "${args[@]}" >/dev/null 2>"${TDIR}/ffmpeg.log"
        rc=$?
        echo "$(now) ${rc}" >"${TDIR}/exit.tmp"
        mv "${TDIR}/exit.tmp" "${TDIR}/exit"
    ) &
    LAUNCHER=$!

    # The pid file says the command has started (or the launcher has ended: it failed).
    while [ ! -s "${HOST_ROOT}/${run}/pid" ] && [ ! -e "${TDIR}/exit" ] && [ "$waited" -lt "$PID_TICKS" ]; do
        sleep "$POLL"
        waited=$((waited + 1))
    done

    while :; do
        dead=0
        if [ -e "${TDIR}/exit" ]; then
            dead=1
            t=$(cut -d" " -f1 "${TDIR}/exit")
        else
            t=$(now)
        fi
        scan "$t"
        if [ "$KIND" = whole ]; then
            prune
        elif seek_complete; then
            complete=1
        fi
        if [ "$dead" -eq 1 ] || [ "$complete" -eq 1 ]; then
            break
        fi
        if [ $((tick % TAINT_POLLS)) -eq 0 ]; then
            if foreign_present "$run"; then
                : >"${TDIR}/tainted"
            fi
            free=$(free_kb)
            case "$free" in
                '' | *[!0-9]*) ;;
                *)
                    if [ "$free" -lt "$LOW_FREE_KB" ]; then
                        # Not a measurement any more: read.mjs gives a tainted run no verdict.
                        : >"${TDIR}/tainted"
                        lowdisk=1
                        break
                    fi
                    ;;
            esac
        fi
        tick=$((tick + 1))
        sleep "$POLL"
    done

    if foreign_present "$run"; then
        : >"${TDIR}/tainted"
    fi
    if ! stop_run "$run"; then
        if [ "$lowdisk" -eq 1 ]; then
            die 1 "the run's ffmpeg would not stop (and under 5 GB is free on ${DATA}); stop it in the container before running again"
        fi
        die 1 "the run's ffmpeg would not stop; stop it in the container before running again"
    fi
    if [ "$lowdisk" -eq 1 ]; then
        die 5 "under 5 GB free on ${DATA} during ${run}: the run was stopped and is marked tainted (free some space, then run it again by name)"
    fi
    if [ -e "${TDIR}/tainted" ]; then
        say "${run}: done, TAINTED (another ffmpeg or ffprobe ran)"
    elif [ "$KIND" = whole ] && [ "$(cut -d" " -f2 "${TDIR}/exit" 2>/dev/null)" != 0 ]; then
        say "${run}: ffmpeg ended with status $(cut -d" " -f2 "${TDIR}/exit" 2>/dev/null) (see ${TDIR}/ffmpeg.log)"
    else
        say "${run}: done"
    fi
}

main() {
    local plans kit times run runs=() first
    if [ "$#" -lt 1 ]; then
        die 2 "usage: run.sh plans.json [run ...]"
    fi
    plans="$1"
    shift
    if [ ! -f "$plans" ]; then
        die 2 "no such file: ${plans}"
    fi
    kit=$(cd "$(dirname "$plans")" && pwd)
    times="${kit}/times"
    if [ "$#" -gt 0 ]; then
        runs=("$@")
    else
        if [ ! -f "${kit}/runs.txt" ]; then
            die 2 "no runs.txt beside plans.json (run the printer again)"
        fi
        while IFS= read -r run; do
            if [ -n "$run" ]; then
                runs+=("$run")
            fi
        done <"${kit}/runs.txt"
    fi
    if [ "${#runs[@]}" -eq 0 ]; then
        die 2 "no runs to do"
    fi
    first=$(now)
    case "$first" in
        '' | *[!0-9.]* | *.) die 2 "the clock must print seconds with a fraction (GNU date: date +%s.%N); got '${first}'" ;;
    esac
    case "$first" in
        *.*) ;;
        *) die 2 "the clock must print seconds with a fraction (GNU date: date +%s.%N); got '${first}'" ;;
    esac
    mkdir -p "$times"
    for run in "${runs[@]}"; do
        run_one "$run" "$kit" "$times"
    done
    say "all runs done: copy ${times} to the Mac"
}

main "$@"
