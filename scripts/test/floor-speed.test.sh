#!/bin/bash
# Tests for scripts/floor-speed/run.sh, the floor-speed kit's run script (docs/engineering/floor-rung-plan.md section 3,
# step 3), against stubs on PATH: no Docker, no ffmpeg, no real clock.
#
# The stub `docker` is a small fake of the container. `docker exec ... mkdir/rm` act on a temporary host cache folder
# (the real script reaches the same folder through the volume), the launch writes the pid file and "runs" until it is
# killed, and `docker top` lists the run's ffmpeg while it is alive. The stub clock is virtual: it moves 0.5 s on every
# call and, on the same call, makes whatever the run's schedule (sched/<run>) says is due: a segment file appears, the
# ffmpeg ends, a foreign ffprobe starts. So every time run.sh writes is exact, and the end-to-end test can ask
# read.mjs for the real speeds. After the ffmpeg has ended the clock stands still, so the exit time is exact too.
# Schedule lines: `<ticks after launch> seg <rung> <n>`, `<ticks> end`, `<ticks> foreign`.
#
# run.sh runs under /bin/bash (3.2 on the Mac) unless RUN_BASH says otherwise.

set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "${HERE}/../.." && pwd)"
# shellcheck source=/dev/null
. "${HERE}/helpers.sh"

RUN_SH="${REPO}/scripts/floor-speed/run.sh"
READ_MJS="${REPO}/scripts/floor-speed/read.mjs"
PRINTER_JAVA="${REPO}/backend/src/test/java/gregochr/cinefilm/transcode/speedkit/FloorSpeedPlans.java"
RUN_BASH="${RUN_BASH:-/bin/bash}"
SCRIPT_BUDGET_S=60

TMP="$(mktemp -d)"
BIN="${TMP}/bin"
mkdir -p "$BIN"
BG_PIDS=""
cleanup() {
    local pid
    for pid in $BG_PIDS; do
        kill "$pid" 2>/dev/null
    done
    rm -rf "$TMP"
}
trap cleanup EXIT
trap 'exit 1' INT TERM HUP

# ---- The stubs ------------------------------------------------------------------------------------------------------

cat >"${BIN}/clock" <<'STUB'
#!/bin/bash
S="$FS_STUB"
tick=$(cat "$S/tick")
if [ ! -e "$S/ended" ]; then
    tick=$((tick + 1))
    echo "$tick" >"$S/tick"
    if [ -s "$S/active" ]; then
        run=$(cat "$S/active")
        base=$(cat "$S/base")
        applied=$(cat "$S/applied")
        while :; do
            line=$(sed -n "$((applied + 1))p" "$FS_SCHED/$run" 2>/dev/null)
            [ -n "$line" ] || break
            # shellcheck disable=SC2086
            set -- $line
            [ "$tick" -ge $((base + $1)) ] || break
            case "$2" in
                seg) : >"$FS_DATA/cache/floor-speed/$run/$3/seg-$4.ts" ;;
                end)
                    rm -f "$S/alive"
                    : >"$S/ended"
                    ;;
                lowdisk) echo 1000000 >"$S/free" ;;
                foreign) echo "9999 1001 1 0 10:00 ? 00:00:01 ffprobe -i /media/other.mkv" >>"$S/foreign" ;;
            esac
            applied=$((applied + 1))
            echo "$applied" >"$S/applied"
        done
    fi
fi
awk -v t="$tick" 'BEGIN { printf "%.2f\n", 1000 + t * 0.5 }'
STUB

cat >"${BIN}/df" <<'STUB'
#!/bin/bash
echo "Filesystem 1024-blocks Used Available Capacity Mounted on"
free="${FS_STUB_FREE_KB:-500000000}"
[ -s "$FS_STUB/free" ] && free=$(cat "$FS_STUB/free")
echo "/dev/stub 1000000000 1 ${free} 1% /"
STUB

cat >"${BIN}/docker" <<'STUB'
#!/bin/bash
S="$FS_STUB"
hostpath() { printf '%s' "$FS_DATA/cache/${1#/app/cache/}"; }
log() {
    local first="$1" a
    shift
    printf '%s' "$first"
    for a in "$@"; do printf '|%s' "$a"; done
    echo
}
if [ "$1" = top ]; then
    log "$@" >>"$S/calls.log"
    echo "UID PID PPID C STIME TTY TIME CMD"
    echo "1 1001 0 0 10:00 ? 00:09:00 java -jar /app/app.jar"
    [ -e "$S/alive" ] && cat "$S/alive"
    [ -e "$S/foreign" ] && cat "$S/foreign"
    [ -e "$S/killed" ] && echo $(($(cat "$S/linger") + 1)) >"$S/linger"
    exit 0
fi
log "$@" >>"$S/calls.log"
[ "$1" = exec ] || exit 0
shift
if [ "$1" = -e ]; then
    # The launch: -e VAR cinefilm sh -c SCRIPT sh PIDFILE PROGRAM ARGS...
    shift 7
    pidpath="$1"
    shift
    run=$(basename "$(dirname "$pidpath")")
    rm -f "$S/ended" "$S/killed" "$S/killed9"
    echo 0 >"$S/linger"
    echo "$run" >"$S/active"
    cp "$S/tick" "$S/base"
    echo 0 >"$S/applied"
    echo "4242 1001 4200 0 10:00 ? 00:00:01 nice -n 10 $*" >"$S/alive"
    if [ -n "${FS_STUB_PID_GATE:-}" ]; then
        gate=0
        while [ ! -e "$S/pid-go" ] && [ "$gate" -lt 500 ]; do
            sleep 0.01
            gate=$((gate + 1))
        done
    fi
    echo 4242 >"$(hostpath "$pidpath")"
    loops=0
    status=0
    while [ ! -e "$S/ended" ] && [ "$loops" -lt 2000 ]; do
        [ -e "$S/release" ] && break
        if { [ -e "$S/killed9" ] && [ -z "${FS_STUB_IGNORE_9:-}" ]; } || { [ -e "$S/killed" ] && [ -z "${FS_STUB_IGNORE_TERM:-}" ] &&
            [ "$(cat "$S/linger")" -ge "${FS_STUB_LINGER:-0}" ]; }; then
            rm -f "$S/alive"
            : >"$S/ended"
            status=137
        fi
        sleep 0.01
        loops=$((loops + 1))
    done
    exit "$status"
fi
shift # the container
case "$1" in
    mkdir)
        shift 2
        [ -n "${FS_STUB_MKDIR_NOOP:-}" ] || for p in "$@"; do mkdir -p "$(hostpath "$p")"; done
        ;;
    rm)
        flag="$2"
        shift 2
        if [ "$flag" = -f ]; then
            run=$(printf '%s' "$1" | cut -d/ -f5)
            n=$(($(cat "$S/snapn" 2>/dev/null || echo 0) + 1))
            echo "$n" >"$S/snapn"
            cp "$FS_TIMES/$run/segments" "$S/snap.$n" 2>/dev/null
        fi
        for p in "$@"; do rm "$flag" "$(hostpath "$p")" 2>/dev/null; done
        ;;
    sh)
        # sh -c SCRIPT sh PID: the in-container kill
        case "$3" in
            'kill -9'*) : >"$S/killed9" ;;
            *)
                if [ -n "${FS_STUB_KILL_GATE:-}" ]; then
                    gate=0
                    while [ ! -e "$S/kill-go" ] && [ "$gate" -lt 500 ]; do
                        sleep 0.01
                        gate=$((gate + 1))
                    done
                fi
                : >"$S/killed"
                ;;
        esac
        ;;
esac
exit 0
STUB
chmod +x "${BIN}/clock" "${BIN}/df" "${BIN}/docker"

# ---- The world of one scenario ---------------------------------------------------------------------------------------

# new_world: a fresh stub state, host cache folder and kit folder; the environment run.sh sees.
new_world() {
    W="${TMP}/world-$1"
    rm -rf "$W"
    mkdir -p "$W/data/cache/floor-speed" "$W/stub" "$W/sched" "$W/kit"
    echo 0 >"$W/stub/tick"
    : >"$W/stub/calls.log"
    : >"$W/stub/active"
    KIT="${W}/kit"
    export FS_STUB="${W}/stub" FS_DATA="${W}/data" FS_SCHED="${W}/sched" FS_TIMES="${KIT}/times"
    export FLOOR_SPEED_DATA="${W}/data" FLOOR_SPEED_CLOCK="${BIN}/clock" FLOOR_SPEED_POLL=0.02
    export FLOOR_SPEED_TAINT_POLLS=1 FLOOR_SPEED_STOP_SLEEP=0.02 FLOOR_SPEED_STOP_TICKS=500
    unset FS_STUB_FREE_KB FS_STUB_IGNORE_TERM FS_STUB_IGNORE_9 FS_STUB_LINGER FS_STUB_MKDIR_NOOP FS_STUB_PID_GATE FS_STUB_KILL_GATE
    PATH="${BIN}:${ORIGINAL_PATH}"
    export PATH
}
ORIGINAL_PATH="$PATH"

# add_run NAME KIND FLOOR START RUNGS...: one run of the kit (what the printer writes: runs.txt, args/NAME.args
# NUL-separated with the program first, args/NAME.info). The command has an argument with spaces and a comma.
add_run() {
    local name="$1" kind="$2" floor="$3" start="$4" rung
    local command=(ffmpeg -i "/media/a b, c.mkv")
    shift 4
    mkdir -p "${KIT}/args"
    echo "$name" >>"${KIT}/runs.txt"
    printf 'kind=%s\nfloor=%s\nrungs=%s\nstartNumber=%s\n' "$kind" "$floor" "$*" "$start" >"${KIT}/args/${name}.info"
    for rung in "$@"; do
        command+=(-map "[v0]" "/app/cache/floor-speed/${name}/${rung}/seg-%d.ts")
    done
    printf '%s\0' "${command[@]}" >"${KIT}/args/${name}.args"
    : >"${KIT}/plans.json"
}

# schedule NAME LINE...
schedule() {
    local name="$1"
    shift
    printf '%s\n' "$@" >"${FS_SCHED}/${name}"
}

# go [ARGS...]: run.sh on the kit's plans.json (and the run names given), its output in $OUT, its status in $RC.
go() {
    OUT="${W}/out.txt"
    run_budgeted "$OUT" "$RUN_BASH" "$RUN_SH" "${KIT}/plans.json" "$@"
    RC=$?
}

run_budgeted() {
    local out="$1" pid ticks=0
    shift
    "$@" >"$out" 2>&1 &
    pid=$!
    while kill -0 "$pid" 2>/dev/null; do
        if [ "$ticks" -ge $((SCRIPT_BUDGET_S * 10)) ]; then
            kill "$pid" 2>/dev/null
            wait "$pid" 2>/dev/null
            return 124
        fi
        sleep 0.1
        ticks=$((ticks + 1))
    done
    wait "$pid"
}

CALLS() { echo "${FS_STUB}/calls.log"; }

# events: the docker calls that matter, in order, as letters: M mkdir, L launch, D rm -f (a segment step), R rm -rf,
# K kill, 9 kill -9.
events() {
    awk -F'|' '
        $1 == "exec" && $2 == "-e" { out = out "L " }
        $1 == "exec" && $3 == "mkdir" { out = out "M " }
        $1 == "exec" && $3 == "rm" && $4 == "-f" { out = out "D " }
        $1 == "exec" && $3 == "rm" && $4 == "-rf" { out = out "R " }
        $1 == "exec" && $3 == "sh" && $5 ~ /^kill -9/ { out = out "9 " }
        $1 == "exec" && $3 == "sh" && $5 ~ /^kill "/ { out = out "K " }
        END { sub(/ $/, "", out); print out }
    ' "$(CALLS)"
}

# tops_between FROM TO: the number of docker top calls between the first log line holding the text FROM and the next
# holding TO (fixed strings), or -1.
tops_between() {
    awk -v from="$1" -v to="$2" '
        !started && index($0, from) { started = 1; next }
        started && index($0, to) { print n + 0; done = 1; exit }
        started && /^top/ { n++ }
        END { if (!done) print -1 }
    ' "$(CALLS)"
}

wait_for_line() {
    local pattern="$1" tries=0
    while ! grep -q -- "$pattern" "$(CALLS)" 2>/dev/null; do
        sleep 0.05
        tries=$((tries + 1))
        if [ "$tries" -gt 400 ]; then
            return 1
        fi
    done
}

# ---- Source agreement ------------------------------------------------------------------------------------------------

# The printer writes the .info files this script reads: the keys must be the same ones.
for key in 'kind=' 'floor=' 'rungs=' 'startNumber='; do
    assert_file_has "the printer writes ${key} (run.sh reads it)" "$PRINTER_JAVA" "$key"
    assert_file_has "run.sh reads ${key}" "$RUN_SH" "${key}*)"
done
assert_file_has "run.sh launches with the plan's in-container pid script" "$RUN_SH" "echo \$\$ > \"\$1\"; shift; exec nice -n 10 \"\$@\""
assert_file_lacks "run.sh does not use mapfile (bash 3.2)" "$RUN_SH" "mapfile"
assert_file_lacks "run.sh does not use readarray (bash 3.2)" "$RUN_SH" "readarray"

# ---- Arguments and the clock -----------------------------------------------------------------------------------------

new_world args
run_budgeted "${W}/out.txt" "$RUN_BASH" "$RUN_SH"
assert_eq "no argument is refused with 2" 2 "$?"
run_budgeted "${W}/out.txt" "$RUN_BASH" "$RUN_SH" "${W}/missing.json"
RC=$?
assert_eq "a missing plans.json is refused with 2" 2 "$RC"
add_run F1-c-whole whole 352p 0 720p 352p
go ../x
assert_eq "a run name that is not a plain name is refused with 2" 2 "$RC"
assert_eq "no docker call was made for a bad name" "" "$(grep '^exec' "$(CALLS)")"

new_world clock
add_run F1-c-whole whole 352p 0 720p 352p
FLOOR_SPEED_CLOCK="echo 1700000000" go
assert_eq "a clock with no fraction (BSD date) is refused with 2" 2 "$RC"
assert_contains "the refusal names the clock" "$(cat "$OUT")" "seconds with a fraction"

# ---- The refusals before a run ---------------------------------------------------------------------------------------

new_world busy
add_run F1-c-whole whole 352p 0 720p 352p
echo "9999 1001 1 0 10:00 ? 00:00:01 ffprobe -i /media/other.mkv" >"${FS_STUB}/foreign"
go
assert_eq "a busy container (an ffprobe in docker top) is refused with 4" 4 "$RC"
assert_eq "a busy container: nothing was made or launched" "" "$(events)"
assert_file_missing "a busy container: no times were written" "${KIT}/times/F1-c-whole/launch"

new_world busy-ffmpeg
add_run F1-c-whole whole 352p 0 720p 352p
echo "9999 1001 1 0 10:00 ? 00:00:01 nice -n 10 ffmpeg -i /media/other.mkv out.mp4" >"${FS_STUB}/foreign"
go
assert_eq "a busy container (an ffmpeg in docker top) is refused with 4" 4 "$RC"

new_world space
add_run F1-c-whole whole 352p 0 720p 352p
FS_STUB_FREE_KB=10485759 go
assert_eq "10 GB less a kilobyte free is refused with 5" 5 "$RC"
assert_eq "no space: nothing was made or launched" "" "$(events)"

new_world leftover
add_run F1-c-whole whole 352p 0 720p 352p
mkdir -p "${W}/data/cache/floor-speed/F1-c-whole"
go
assert_eq "a leftover run folder is refused with 1" 1 "$RC"
assert_eq "a leftover run folder: nothing was made or launched" "" "$(events)"

# ---- Seek runs: stop, wait, remove; the -9 after the timeout ---------------------------------------------------------

new_world seek-stop
add_run F1-c-seek50 seek 352p 2 720p 352p
schedule F1-c-seek50 "1 seg 720p 2" "1 seg 352p 2" "2 seg 720p 3" "4 seg 352p 3"
FS_STUB_LINGER=3 go
assert_eq "a seek run: mkdir, launch, kill, rm -rf, in that order" "M L K R" "$(events)"
assert_eq "a seek run ends well" 0 "$RC"
# shellcheck disable=SC2016 # the text searched for holds a literal $1
assert_eq "the wait polls docker top at least three times between the kill and the rm -rf" "ok" \
    "$([ "$(tops_between 'kill "$1"' 'rm|-rf')" -ge 3 ] && echo ok || echo bad)"
assert_file_has "the launch uses the container's pid script at nice 10 with the i965 driver" "$(CALLS)" \
    "exec|-e|LIBVA_DRIVER_NAME=i965|cinefilm|sh|-c|echo \$\$ > \"\$1\"; shift; exec nice -n 10 \"\$@\"|sh|/app/cache/floor-speed/F1-c-seek50/pid|ffmpeg|-i|/media/a b, c.mkv|"
assert_file_has "the in-container kill is given the pid of the pid file" "$(CALLS)" "exec|cinefilm|sh|-c|kill \"\$1\"|sh|4242"
assert_file_has "the run's folders are made in the container, every rung" "$(CALLS)" \
    "exec|cinefilm|mkdir|-p|/app/cache/floor-speed/F1-c-seek50/720p|/app/cache/floor-speed/F1-c-seek50/352p"
assert_file_has "the run folder is removed in the container" "$(CALLS)" "exec|cinefilm|rm|-rf|/app/cache/floor-speed/F1-c-seek50"
assert_file_missing "the run folder is gone from the host" "${W}/data/cache/floor-speed/F1-c-seek50"
assert_eq "a seek run records every rung's segments" "720p 2 0.50
352p 2 0.50
720p 3 1.00
352p 3 2.00" "$(awk -v l="$(cat "${KIT}/times/F1-c-seek50/launch")" '{ printf "%s %s %.2f\n", $1, $2, $3 - l }' "${KIT}/times/F1-c-seek50/segments")"
assert_eq "the stopped seek run stays one run: the launch is before the exit" "ok" \
    "$(awk -v l="$(cat "${KIT}/times/F1-c-seek50/launch")" -v e="$(cut -d" " -f1 "${KIT}/times/F1-c-seek50/exit")" 'BEGIN { print (e > l) ? "ok" : "bad" }')"

new_world seek-nine
add_run F1-c-seek50 seek 352p 2 720p 352p
schedule F1-c-seek50 "1 seg 720p 2" "1 seg 352p 2" "2 seg 720p 3" "3 seg 352p 3"
FS_STUB_IGNORE_TERM=1 FLOOR_SPEED_STOP_TICKS=4 go
assert_eq "a run that ignores the kill gets kill -9 after the timeout, then the rm -rf" "M L K 9 R" "$(events)"
# shellcheck disable=SC2016 # the text searched for holds a literal $1
assert_eq "the timeout is waited out before the kill -9" "ok" \
    "$([ "$(tops_between 'kill "$1"' 'kill -9')" -ge 4 ] && echo ok || echo bad)"
assert_eq "after the kill -9 the run still ends well" 0 "$RC"

new_world unkillable
add_run F1-today-seek50 seek 240p 2 720p 240p
add_run F1-c-seek50 seek 352p 2 720p 352p
schedule F1-today-seek50 "1 seg 720p 2" "1 seg 240p 2" "2 seg 720p 3" "3 seg 240p 3"
FS_STUB_IGNORE_TERM=1 FS_STUB_IGNORE_9=1 FLOOR_SPEED_STOP_TICKS=3 go
: >"${FS_STUB}/release"
assert_eq "an ffmpeg that ignores kill and kill -9 stops the script with 1" 1 "$RC"
assert_eq "the unkillable run's folder is left and no further run starts" "M L K 9" "$(events)"
assert_file_missing "the run after an unkillable one never started" "${KIT}/times/F1-c-seek50/launch"
assert_contains "the script says to stop it in the container" "$(cat "$OUT")" "would not stop"
sleep 0.2

new_world no-folders
add_run F1-c-whole whole 352p 0 720p 352p
FS_STUB_MKDIR_NOOP=1 go
assert_eq "folders that are not there on the host stop the script with 1" 1 "$RC"
assert_eq "no launch when the host cannot see the run's folders" "M R" "$(events)"

new_world low-disk
add_run F1-c-whole whole 352p 0 720p 352p
schedule F1-c-whole "1 seg 352p 0" "2 lowdisk"
go
assert_eq "free space under 5 GB during a run stops the script with 5" 5 "$RC"
assert_eq "the run is killed and its folder removed (segment steps aside)" "M L K R" "$(events | sed 's/D //g')"
assert_file_exists "the stopped run is marked tainted, which read.mjs gives no verdict" "${KIT}/times/F1-c-whole/tainted"

# ---- A foreign ffmpeg: tainted, ignored by the wait, and the next run refused ------------------------------------------

new_world taint
add_run F1-today-seek50 seek 240p 2 720p 240p
add_run F1-c-seek50 seek 352p 2 720p 352p
schedule F1-today-seek50 "1 seg 720p 2" "1 seg 240p 2" "2 seg 720p 3" "2 foreign" "5 seg 240p 3"
schedule F1-c-seek50 "1 seg 720p 2" "1 seg 352p 2" "2 seg 720p 3" "3 seg 352p 3"
FS_STUB_LINGER=2 go
assert_file_exists "a foreign ffprobe during a run writes the tainted flag" "${KIT}/times/F1-today-seek50/tainted"
assert_eq "the wait after the kill ignores the foreign ffprobe: the run folder is removed" "M L K R" "$(events)"
assert_eq "the run after a tainted one is refused (the container is busy) with 4" 4 "$RC"
assert_file_missing "the refused run has no times" "${KIT}/times/F1-c-seek50/launch"

new_world taint-whole
add_run F1-c-whole whole 352p 0 720p 352p
schedule F1-c-whole "1 seg 352p 0" "2 foreign" "3 seg 352p 1" "4 end"
go
assert_file_exists "a foreign ffprobe during a whole-film run writes the tainted flag" "${KIT}/times/F1-c-whole/tainted"
assert_contains "the run is reported as tainted" "$(cat "$OUT")" "TAINTED"

new_world clean
add_run F1-c-whole whole 352p 0 720p 352p
schedule F1-c-whole "1 seg 352p 0" "2 seg 352p 1" "3 end"
go
assert_file_missing "a clean run has no tainted flag" "${KIT}/times/F1-c-whole/tainted"

# ---- Signals: kill the run, remove its folder, start nothing more ------------------------------------------------------

# signal_case SIG LABEL EARLY: a run with two runs in runs.txt, the signal sent once the launch has logged its call and
# written its pid (EARLY empty), or as soon as the ffmpeg is listed but the pid file is not there yet (EARLY set).
signal_case() {
    local sig="$1" label="$2" early="$3" pid tries ticks rc
    new_world "signal-${label// /-}"
    add_run F1-today-whole whole 240p 0 720p 240p
    add_run F1-c-whole whole 352p 0 720p 352p
    schedule F1-today-whole "1 seg 240p 0" "2 seg 240p 1" "3 seg 240p 2" "4 seg 240p 3" "5 seg 240p 4" "6 seg 240p 5"
    if [ -n "$early" ]; then
        export FS_STUB_PID_GATE=1
    fi
    set -m
    "$RUN_BASH" "$RUN_SH" "${KIT}/plans.json" >"${W}/out.txt" 2>&1 &
    pid=$!
    set +m
    BG_PIDS="${BG_PIDS} ${pid}"
    if wait_for_line '^exec|-e|'; then
        tries=0
        if [ -n "$early" ]; then
            while [ ! -e "${FS_STUB}/alive" ] && [ "$tries" -lt 200 ]; do
                sleep 0.01
                tries=$((tries + 1))
            done
            assert_file_missing "${label}: the signal comes before the pid file exists" "${W}/data/cache/floor-speed/F1-today-whole/pid"
        else
            while [ ! -s "${W}/data/cache/floor-speed/F1-today-whole/pid" ] && [ "$tries" -lt 200 ]; do
                sleep 0.05
                tries=$((tries + 1))
            done
            wait_for_line '^exec|cinefilm|rm|-f|'
        fi
        kill "-${sig}" "$pid"
        if [ -n "$early" ]; then
            : >"${FS_STUB}/pid-go"
        fi
    fi
    ticks=0
    while kill -0 "$pid" 2>/dev/null && [ "$ticks" -lt 400 ]; do
        sleep 0.05
        ticks=$((ticks + 1))
    done
    wait "$pid" 2>/dev/null
    rc=$?
    if [ "$ticks" -ge 400 ]; then
        kill -9 "$pid" 2>/dev/null
        bad "${label}: run.sh ended (it did not)"
    else
        ok "${label}: run.sh ended"
    fi
    assert_eq "${label}: exits 1" 1 "$rc"
    if [ "$rc" -ne 1 ] || [ "$(events | sed 's/D //g')" != "M L K R" ]; then
        sed 's/^/    out: /' "${W}/out.txt"
        sed '/^top/d; s/^/    call: /' "$(CALLS)" | head -20
    fi
    assert_eq "${label}: the run's pid was killed in the container and its folder removed, nothing started after" "M L K R" "$(events | sed 's/D //g')"
    assert_file_missing "${label}: the run folder is gone from the host" "${W}/data/cache/floor-speed/F1-today-whole"
    assert_file_missing "${label}: the second run never started" "${KIT}/times/F1-c-whole/launch"
    unset FS_STUB_PID_GATE
}

for sig in INT TERM HUP; do
    for n in 1 2 3 4 5 6 7 8 9 10; do
        signal_case "$sig" "$sig $n" ""
    done
done
for n in 1 2 3 4 5; do
    signal_case INT "INT before the pid file exists $n" 1
done

# stop_signal_case N: a seek run whose ffmpeg lingers after the kill, so the end-of-run stop is still in its wait when INT
# arrives (sent once the call log shows the kill). The stop must be done again by the handler: killed, folder removed, exit 1.
stop_signal_case() {
    local pid ticks rc
    new_world "stop-signal-$1"
    add_run F1-c-seek50 seek 352p 2 720p 352p
    add_run F1-today-seek50 seek 240p 2 720p 240p
    schedule F1-c-seek50 "1 seg 720p 2" "1 seg 352p 2" "2 seg 720p 3" "2 seg 352p 3"
    schedule F1-today-seek50 "1 seg 720p 2" "1 seg 240p 2" "2 seg 720p 3" "2 seg 240p 3"
    export FS_STUB_LINGER=15 FS_STUB_KILL_GATE=1
    set -m
    "$RUN_BASH" "$RUN_SH" "${KIT}/plans.json" >"${W}/out.txt" 2>&1 &
    pid=$!
    set +m
    BG_PIDS="${BG_PIDS} ${pid}"
    if wait_for_line '^exec|cinefilm|sh|-c|kill "'; then
        # The first kill blocks in the stub (FS_STUB_KILL_GATE) while the one INT is sent; when the kill returns, bash runs the
        # trap, so the single INT is handled inside the first stop.
        kill -INT "$pid"
        : >"${FS_STUB}/kill-go"
    fi
    ticks=0
    while kill -0 "$pid" 2>/dev/null && [ "$ticks" -lt 400 ]; do
        sleep 0.05
        ticks=$((ticks + 1))
    done
    if [ "$ticks" -ge 400 ]; then
        kill -9 "$pid" 2>/dev/null
        bad "stop signal $1: run.sh ended (it did not)"
    else
        ok "stop signal $1: run.sh ended"
    fi
    wait "$pid" 2>/dev/null
    rc=$?
    unset FS_STUB_LINGER FS_STUB_KILL_GATE
    if [ "$rc" -ne 1 ] || [ "$(events)" != "M L K K R" ]; then
        sed 's/^/    out: /' "${W}/out.txt"
        sed '/^top/d; s/^/    call: /' "$(CALLS)" | head -20
    fi
    assert_eq "stop signal $1: exits 1" 1 "$rc"
    assert_eq "stop signal $1: the stop is done again by the handler: kill, kill, rm -rf, nothing after" "M L K K R" "$(events)"
    assert_file_missing "stop signal $1: the run folder is gone from the host" "${W}/data/cache/floor-speed/F1-c-seek50"
    assert_file_missing "stop signal $1: the second run never started" "${KIT}/times/F1-today-seek50/launch"
}

for n in 1 2 3 4 5; do
    stop_signal_case "$n"
done

# ---- A handler that runs in a forked child does nothing ---------------------------------------------------------------------

# Bash 3.2 can run a trap in a command substitution or pipeline child that was forked as the signal landed; $$ is the main
# shell's there too. The real functions are cut out of run.sh and called in a child and in the main shell of a small harness.
HARNESS="${TMP}/harness.sh"
{
    cat <<'HEAD'
STOPS="$1"; CURRENT=run-x; LAUNCHER=""
stop_run() { echo "$1" >>"$STOPS"; CURRENT=""; }
HEAD
    for fn in is_main cleanup on_signal; do
        sed -n "/^${fn}() {/,/^}/p" "$RUN_SH"
    done
    cat <<'TAIL'
MAIN_PID=$(exec sh -c 'echo $PPID')
if [ "$2" = child ]; then ( on_signal; echo "child went on" ); ( cleanup ); else on_signal; fi
TAIL
} >"$HARNESS"
rm -f "${TMP}/stops-child" "${TMP}/stops-main"
CHILD_OUT="$("$RUN_BASH" "$HARNESS" "${TMP}/stops-child" child)"
assert_eq "a handler and a cleanup in a forked child stop nothing and the child goes on" "child went on" "$CHILD_OUT"
assert_file_missing "no stop was recorded by the child" "${TMP}/stops-child"
"$RUN_BASH" "$HARNESS" "${TMP}/stops-main" main
assert_eq "the handler in the main shell exits 1" 1 "$?"
assert_eq "the handler in the main shell stops the run once" "run-x" "$(cat "${TMP}/stops-main")"

# ---- End to end: run.sh's own times/, read by read.mjs ------------------------------------------------------------------

new_world e2e
# The film: four 10 s segments. Whole-film runs write the floor's segments only; seek runs, every rung's.
add_run F1-today-whole whole 240p 0 original 720p 240p
add_run F1-c-whole whole 352p 0 original 720p 352p
add_run F1-today-seek50 seek 240p 2 original 720p 240p
add_run F1-c-seek50 seek 352p 2 original 720p 352p
schedule F1-today-whole "1 seg 240p 0" "3 seg 240p 1" "5 seg 240p 2" "9 seg 240p 3" "11 end"
schedule F1-c-whole "1 seg 352p 0" "4 seg 352p 1" "8 seg 352p 2" "14 seg 352p 3" "16 end"
schedule F1-today-seek50 "1 seg original 2" "1 seg 720p 2" "1 seg 240p 2" "2 seg original 3" "2 seg 720p 3" "3 seg 240p 3"
schedule F1-c-seek50 "1 seg original 2" "1 seg 720p 2" "1 seg 352p 2" "2 seg original 3" "2 seg 720p 3" "4 seg 352p 3"
cat >"${KIT}/plans.json" <<'JSON'
{
  "films": { "F1": { "durationMs": 40000, "cuts": [0, 10000, 20000, 30000], "hardwareDecode": true } },
  "runs": [
    { "run": "F1-today-whole", "film": "F1", "variant": "today", "kind": "whole", "seekPercent": null, "gate": true,
      "floorRung": "240p", "rungs": ["original", "720p", "240p"], "startSegment": 0 },
    { "run": "F1-c-whole", "film": "F1", "variant": "c", "kind": "whole", "seekPercent": null, "gate": true,
      "floorRung": "352p", "rungs": ["original", "720p", "352p"], "startSegment": 0 },
    { "run": "F1-today-seek50", "film": "F1", "variant": "today", "kind": "seek", "seekPercent": 50, "gate": true,
      "floorRung": "240p", "rungs": ["original", "720p", "240p"], "startSegment": 2 },
    { "run": "F1-c-seek50", "film": "F1", "variant": "c", "kind": "seek", "seekPercent": 50, "gate": true,
      "floorRung": "352p", "rungs": ["original", "720p", "352p"], "startSegment": 2 }
  ]
}
JSON
go
assert_eq "the four runs end well" 0 "$RC"
assert_eq "per run: mkdir, launch, a delete per segment step (whole films), kill (seek runs), rm -rf" \
    "M L D D D R M L D D D R M L K R M L K R" "$(events)"
FIRST_DELETE="$(grep -m1 '^exec|cinefilm|rm|-f|' "$(CALLS)")"
assert_eq "a delete step removes the segment in every rung, the copy rung included, in one docker exec" \
    "exec|cinefilm|rm|-f|/app/cache/floor-speed/F1-today-whole/original/seg-0.ts|/app/cache/floor-speed/F1-today-whole/720p/seg-0.ts|/app/cache/floor-speed/F1-today-whole/240p/seg-0.ts" \
    "$FIRST_DELETE"
assert_contains "the first delete came after the floor's segment 1 was written down" "$(cat "${FS_STUB}/snap.1")" "240p 1 "
assert_contains "the second delete came after segment 2 was written down" "$(cat "${FS_STUB}/snap.2")" "240p 2 "
assert_contains "the third delete came after segment 3 was written down" "$(cat "${FS_STUB}/snap.3")" "240p 3 "
assert_eq "the last segment is not deleted one by one (the rm -rf takes it)" "6" "$(grep -c '^exec|cinefilm|rm|-f|' "$(CALLS)")"
assert_eq "every run folder is gone from the host at the end" "" "$(ls "${W}/data/cache/floor-speed")"
assert_eq "the exit file holds the exit status of the ffmpeg launch after the time" "0" "$(cut -d' ' -f2 "${KIT}/times/F1-c-whole/exit")"

TIMES="${KIT}/times/F1-c-whole"
LAUNCH_C="$(cat "${TIMES}/launch")"
assert_eq "whole-film times: the floor's segments only, with the clock's fractions" \
    "352p 0 $(awk -v l="$LAUNCH_C" 'BEGIN { printf "%.2f", l + 0.5 }')
352p 1 $(awk -v l="$LAUNCH_C" 'BEGIN { printf "%.2f", l + 2.0 }')
352p 2 $(awk -v l="$LAUNCH_C" 'BEGIN { printf "%.2f", l + 4.0 }')
352p 3 $(awk -v l="$LAUNCH_C" 'BEGIN { printf "%.2f", l + 7.0 }')" "$(cat "${TIMES}/segments")"
assert_eq "whole-film times: the exit is where the clock stood when the ffmpeg ended" \
    "$(awk -v l="$LAUNCH_C" 'BEGIN { printf "%.2f", l + 8.0 }')" "$(cut -d' ' -f1 "${TIMES}/exit")"
assert_file_missing "a clean run has no tainted flag in the end-to-end run" "${TIMES}/tainted"

READ_OUT="${W}/read.txt"
if command -v node >/dev/null 2>&1; then
    node "$READ_MJS" "${KIT}/plans.json" "${KIT}/times" >"$READ_OUT" 2>&1
    READ_RC=$?
    assert_eq "read.mjs reads run.sh's times and the gate passes (exit 0)" 0 "$READ_RC"
    assert_contains "today's whole-film mean: 40 s of film in 5.5 s" "$(grep 'F1-today-whole' "$READ_OUT")" "7.27x"
    assert_contains "C's whole-film mean: 40 s of film in 8 s" "$(grep 'F1-c-whole' "$READ_OUT")" "5.00x"
    assert_contains "today's first segment after the seek: 1.5 s" "$(grep 'F1-today-seek50' "$READ_OUT")" "1.50 s"
    assert_contains "C's first segment after the seek: 2.0 s" "$(grep 'F1-c-seek50' "$READ_OUT")" "2.00 s"
    assert_contains "the verdict" "$(cat "$READ_OUT")" "Verdict: PASS"
else
    bad "node is installed (the end-to-end test needs it to run read.mjs)"
fi

finish_tests
