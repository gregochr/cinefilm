#!/bin/bash
# Tests scripts/train-feed-logger.py against scripts/test/train-feed-stand-in.py: a feed and a small site on
# loopback ports. Nothing here touches www.ombord.info or the real default site; every run names its own --base.

set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=/dev/null
. "${HERE}/helpers.sh"
LOGGER="${HERE}/../train-feed-logger.py"
STAND_IN="${HERE}/train-feed-stand-in.py"

export PYTHONDONTWRITEBYTECODE=1
TMP="$(mktemp -d)"
PIDS=()
cleanup() {
    if [ "${#PIDS[@]}" -gt 0 ]; then
        kill "${PIDS[@]}" 2>/dev/null
        wait "${PIDS[@]}" 2>/dev/null
    fi
    rm -rf "$TMP"
}
trap cleanup EXIT
trap 'exit 1' INT TERM HUP

# serve NAME [stand-in options]: starts a stand-in on a free loopback port and sets PORT.
serve() {
    local name="$1"
    shift
    local file="$TMP/$name.port" tries=0
    python3 "$STAND_IN" "$file" "$@" &
    PIDS+=("$!")
    while [ ! -s "$file" ] && [ "$tries" -lt 100 ]; do
        sleep 0.1
        tries=$((tries + 1))
    done
    PORT=$(<"$file")
}

# fresh_home: a new empty HOME for one run (the log's place is fixed under HOME, so this is how a run gets its own).
# Sets RUN_HOME and LOGDIR, where the logger will put its log.
fresh_home() {
    RUN_HOME=$(mktemp -d "$TMP/home.XXXXXX")
    LOGDIR="$RUN_HOME/train-feed-logger/logs"
}

# run_logger ARGS: runs the logger with no terminal. Sets OUT, RC, LOG (its log file), LOGDIR and RUN_HOME.
# The default now samples the speed from the real site, reading the real traffic counter: so these runs say
# --no-speed unless the case names --speed-site, and never read the counter (no real network in the tests).
speed_default() {
    local arg
    SPEED_ARGS=(--no-speed --no-traffic-read)
    for arg in "$@"; do
        case "$arg" in --speed-site | --no-speed) SPEED_ARGS=(--no-traffic-read); return ;; esac
    done
}

run_logger() {
    fresh_home
    speed_default "$@"
    OUT=$(HOME="$RUN_HOME" "$LOGGER" --no-wifi --no-laptop --no-awake "${SPEED_ARGS[@]}" "$@" </dev/null 2>&1)
    RC=$?
    LOG=""
    for LOG in "$LOGDIR"/*.jsonl; do break; done
}

# start_bg NAME ARGS: like run_logger, but in the background so a long run overlaps the other cases.
# Read it with collect NAME.
start_bg() {
    local name="$1"
    shift
    mkdir -p "$TMP/$name.home"
    speed_default "$@"
    (
        HOME="$TMP/$name.home" "$LOGGER" --no-wifi --no-laptop --no-awake "${SPEED_ARGS[@]}" "$@" </dev/null >"$TMP/$name.out" 2>&1
        echo $? >"$TMP/$name.rc"
    ) &
    PIDS+=("$!")
}

# collect NAME: waits for a start_bg run (at most a minute) and sets OUT, RC, LOG and LOGDIR as run_logger does.
collect() {
    local name="$1" tries=0
    while [ ! -f "$TMP/$name.rc" ] && [ "$tries" -lt 600 ]; do
        sleep 0.1
        tries=$((tries + 1))
    done
    OUT=$(<"$TMP/$name.out")
    RC=$(cat "$TMP/$name.rc" 2>/dev/null || echo "never finished")
    LOGDIR="$TMP/$name.home/train-feed-logger/logs"
    for LOG in "$LOGDIR"/*.jsonl; do break; done
}

# jv FILE EXPRESSION: the JSON of a Python expression over L, the log's lines as a list of dicts.
jv() {
    python3 -B -c '
import json, sys
L = [json.loads(x) for x in open(sys.argv[1]) if x.strip()]
try:
    print(json.dumps(eval(sys.argv[2])))
except Exception as error:
    print("ERROR %r" % (error,))
' "$1" "$2"
}

# count_lines TEXT NEEDLE: how many lines of TEXT contain NEEDLE
count_lines() {
    printf '%s\n' "$1" | grep -cF -- "$2"
}

# count_files DIRECTORY: how many entries it holds
count_files() {
    local n=0 f
    for f in "$1"/*; do
        if [ -e "$f" ]; then n=$((n + 1)); fi
    done
    echo "$n"
}

# mode_of PATH: its permission bits in octal, e.g. 700
mode_of() {
    python3 -B -c 'import os, sys; print(format(os.stat(sys.argv[1]).st_mode & 0o777, "o"))' "$1"
}

ALL_PARTS='["position", "connectivity", "users", "user", "system"]'
SCRIPT_BYTES=262144
INDEX_TEXT="parts: position connectivity users user system"

echo "starting the stand-ins and the long runs"
serve ok
P=$PORT
if [ -n "$P" ]; then ok "the stand-in started"; else bad "the stand-in did not start"; fi
BASE="http://127.0.0.1:$P/api/jsonp/"
FREE=$(python3 -B -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')

# Seven rounds, a full check every third round, two addresses; the first has a part that answers 404 and
# the internet check goes to a port with nothing listening.
serve lra --missing user --request-log "$TMP/lra.log"
LRA="http://127.0.0.1:$PORT/api/jsonp/"
serve lrb --request-log "$TMP/lrb.log"
LRB="http://127.0.0.1:$PORT/api/jsonp/"
start_bg longrun --base "$LRA" --base "$LRB" --probe "http://127.0.0.1:$FREE/generate_204" \
    --interval 1 --rounds 7 --retry-every 3 --timeout 3

# Three rounds; the first address stops answering after its first position request.
serve dying --die-after 1
FIRST="http://127.0.0.1:$PORT/api/jsonp/"
serve second
SECOND="http://127.0.0.1:$PORT/api/jsonp/"
start_bg failover --base "$FIRST" --base "$SECOND" --probe off --interval 1 --rounds 3 --timeout 3

echo "ordinary feed, two rounds"
run_logger --base "$BASE" --probe "http://127.0.0.1:$P/generate_204" --interval 1 --rounds 2 --timeout 3
assert_eq "exits 0" 0 "$RC"
assert_eq "both lines say the feed is answering" 2 "$(count_lines "$OUT" "feed answering (http)")"
assert_eq "log is start, two rounds, stop" '["start", "round", "round", "stop"]' \
    "$(jv "$LOG" '[x.get("event", "round") for x in L]')"
assert_eq "round 1 holds all five parts" "$ALL_PARTS" \
    "$(jv "$LOG" 'sorted(L[1]["feed"], key=["position", "connectivity", "users", "user", "system"].index)')"
assert_eq "the position answer was read with the name given" true "$(jv "$LOG" 'L[1]["first"]["position"]["named"]')"
assert_eq "records the address that answered" '"127.0.0.1"' "$(jv "$LOG" 'L[1]["ip"]')"
assert_eq "an ms figure for each part" true \
    "$(jv "$LOG" 'sorted(L[1]["ms"]) == sorted(L[1]["feed"]) and all(isinstance(v, int) for v in L[1]["ms"].values())')"
assert_eq "a numeric probe ms" true "$(jv "$LOG" 'isinstance(L[1]["probe"]["ms"], int)')"
assert_eq "the users answer is kept whole" '{"version": "1.6", "total": "93", "online": "38"}' \
    "$(jv "$LOG" 'L[1]["feed"]["users"]')"
assert_eq "the feed's index is recorded in round 1" "\"$INDEX_TEXT\"" "$(jv "$LOG" 'L[1]["index"]')"
assert_eq "and only then" false "$(jv "$LOG" '"index" in L[2]')"
assert_eq "round 1 asked the one address" "[\"$BASE\"]" "$(jv "$LOG" 'L[1]["asked"]')"
assert_eq "and round 2 too: the log says what was asked every round" "[\"$BASE\"]" "$(jv "$LOG" 'L[2]["asked"]')"
assert_eq "round 2 says how the address stands" "{\"$BASE\": \"ok\"}" "$(jv "$LOG" 'L[2]["bases"]')"
assert_eq "no speed sample with --no-speed" false "$(jv "$LOG" '"speed" in L[1]')"
assert_eq "start record: version 3" 3 "$(jv "$LOG" 'L[0]["version"]')"
assert_eq "start record: no speed site" null "$(jv "$LOG" 'L[0]["speed_site"]')"
assert_eq "start record: the speed mode is off" '"off"' "$(jv "$LOG" 'L[0]["speed_mode"]')"
assert_eq "start record: nobody said the class (no terminal)" '[null, null]' \
    "$(jv "$LOG" '[L[0]["travel_class"], L[0]["travel_class_from"]]')"
assert_eq "start record: --no-laptop leaves the device out, and the round has no laptop" '[false, false]' \
    "$(jv "$LOG" '["device" in L[0], "laptop" in L[1]]')"
assert_eq "start record: the timeout" 3.0 "$(jv "$LOG" 'L[0]["timeout"]')"
REAL_CURL=$(/usr/bin/curl --version | head -n 1 | cut -d ' ' -f 2 | grep -o '^[0-9.]*')  # not a suffix such as -DEV
assert_eq "start record: the curl version, as this machine's curl reports it" "\"$REAL_CURL\"" "$(jv "$LOG" 'L[0]["curl"]')"
assert_contains "the line shows users" "$OUT" "38 of 93 online"
assert_contains "the line shows each link" "$OUT" "links: lte -62, disconnected 0, lte -35"
assert_contains "the line shows the internet check" "$OUT" "internet "
assert_not_contains "a 204 needs no note" "$OUT" "(answered"
assert_not_contains "no speed in the line" "$OUT" "speed"

echo "the class travelled"
run_logger --base "$BASE" --probe off --rounds 1 --class first
assert_eq "--class first: exits 0" 0 "$RC"
assert_eq "--class first: the start line says first, from the option" '["first", "option"]' \
    "$(jv "$LOG" '[L[0]["travel_class"], L[0]["travel_class_from"]]')"
run_logger --base "$BASE" --probe off --rounds 1 --class standard
assert_eq "--class standard: the start line says standard, from the option" '["standard", "option"]' \
    "$(jv "$LOG" '[L[0]["travel_class"], L[0]["travel_class_from"]]')"
fresh_home
OUT=$(HOME="$RUN_HOME" "$LOGGER" --no-wifi --no-laptop --no-awake --base "$BASE" --probe off --rounds 1 \
    --class business </dev/null 2>&1)
assert_eq "--class business is refused" 2 "$?"
assert_contains "and named" "$OUT" "--class"
assert_eq "nothing was created for it" 0 "$(count_files "$RUN_HOME")"
assert_file_lacks "the logger never uses a shell" "$LOGGER" "shell=True"

echo "an internet check that answers 200, as a sign-in page does"
run_logger --base "$BASE" --probe "http://127.0.0.1:$P/generate_200" --rounds 1
assert_eq "exits 0" 0 "$RC"
assert_contains "the line says what answered" "$OUT" " ms (answered 200)"
assert_eq "the record keeps the code" 200 "$(jv "$LOG" 'L[1]["probe"]["code"]')"
assert_eq "a small body leaves no mark" false "$(jv "$LOG" '"body" in L[1]["probe"]')"

echo "an internet check whose answer is big"
for path in generate_big generate_big_nolength; do
    run_logger --base "$BASE" --probe "http://127.0.0.1:$P/$path" --rounds 1
    assert_eq "$path: exits 0" 0 "$RC"
    assert_eq "$path: the status was received and the body not read" '["body", "code", "ms"]' \
        "$(jv "$LOG" 'sorted(L[1]["probe"])')"
    assert_eq "$path: code 200, not read" '[200, "not read"]' \
        "$(jv "$LOG" '[L[1]["probe"]["code"], L[1]["probe"]["body"]]')"
    assert_eq "$path: a numeric ms" true "$(jv "$LOG" 'isinstance(L[1]["probe"]["ms"], int)')"
    assert_contains "$path: the line says what answered" "$OUT" " ms (answered 200)"
done
run_logger --base "$BASE" --probe "http://127.0.0.1:$P/generate_404_big" --rounds 1
assert_eq "a 404 with a big body is a failure, not a working check" '{"ms": null, "why": "answered 404"}' \
    "$(jv "$LOG" 'L[1]["probe"]')"
assert_contains "and the line says so" "$OUT" "internet answered 404"
run_logger --base "$BASE" --probe "file:///etc/hostname" --rounds 1
assert_eq "a probe address that is not http or https is not asked" \
    '{"ms": null, "why": "only http and https are asked"}' "$(jv "$LOG" 'L[1]["probe"]')"

echo "default log directory, and who may read the log"
HOME_DIR="$TMP/home"
mkdir -p "$HOME_DIR"
OUT=$(umask 022; HOME="$HOME_DIR" "$LOGGER" --no-wifi --no-laptop --no-awake --base "$BASE" --probe off --rounds 1 </dev/null 2>&1)
assert_eq "exits 0" 0 "$?"
FOUND=0
HOME_LOG=""
for f in "$HOME_DIR"/train-feed-logger/logs/train-feed-*.jsonl; do
    if [ -f "$f" ]; then
        FOUND=$((FOUND + 1))
        HOME_LOG="$f"
    fi
done
assert_eq "one log under HOME/train-feed-logger/logs" 1 "$FOUND"
assert_contains "the banner names that directory" "$OUT" "$HOME_DIR/train-feed-logger/logs/train-feed-"
assert_file_missing "no logs directory beside the script" "$HERE/../logs"
assert_file_missing "no logs directory beside the test" "$HERE/logs"
assert_eq "the folder it made is for the owner alone" 700 "$(mode_of "$HOME_DIR/train-feed-logger/logs")"
assert_eq "the log is for the owner alone" 600 "$(mode_of "$HOME_LOG")"
fresh_home
mkdir -p "$LOGDIR"
chmod 755 "$LOGDIR"
HOME="$RUN_HOME" "$LOGGER" --no-wifi --no-laptop --no-awake --base "$BASE" --probe off --rounds 1 >/dev/null 2>&1 </dev/null
assert_eq "an existing folder keeps its mode" 755 "$(mode_of "$LOGDIR")"
assert_eq "and the log went into it" 1 "$(count_files "$LOGDIR")"

echo "the log's place cannot be chosen, and a run from the repository stays out of it"
fresh_home
OUT=$(HOME="$RUN_HOME" "$LOGGER" --no-wifi --no-laptop --no-awake --log-dir "$TMP/elsewhere" --base "$BASE" --probe off \
    --rounds 1 </dev/null 2>&1)
assert_eq "--log-dir is refused" 2 "$?"
assert_contains "and named" "$OUT" "--log-dir"
assert_file_missing "nothing was made where it pointed" "$TMP/elsewhere"
assert_eq "nor under HOME" 0 "$(count_files "$RUN_HOME")"
REPO="$(cd "$HERE/../.." && pwd)"
if git -C "$REPO" rev-parse --git-dir >/dev/null 2>&1; then
    # --ignored, because .gitignore hides train-feed-*.jsonl: a log written into the checkout would not show otherwise.
    BEFORE=$(git -C "$REPO" status --porcelain --ignored)
    fresh_home
    OUT=$(cd "$REPO" && HOME="$RUN_HOME" "$LOGGER" --no-wifi --no-laptop --no-awake --base "$BASE" --probe off --rounds 1 \
        </dev/null 2>&1)
    assert_eq "a run started inside the repository exits 0" 0 "$?"
    assert_eq "its log is under HOME" 1 "$(count_files "$LOGDIR")"
    assert_eq "and the repository's status is unchanged" "$BEFORE" "$(git -C "$REPO" status --porcelain --ignored)"
    assert_file_missing "no logs folder in the repository root" "$REPO/train-feed-logger"
else
    echo "  SKIP the repository case: this is not a checkout"
fi

echo "an answer without the function's name"
run_logger --base "http://127.0.0.1:$P/anon/api/jsonp/" --probe off --rounds 1
assert_eq "exits 0" 0 "$RC"
assert_contains "still answering" "$OUT" "feed answering (http)"
assert_eq "the name was not honoured" false "$(jv "$LOG" 'L[1]["first"]["position"]["named"]')"
assert_eq "the data was still read" true "$(jv "$LOG" '"latitude" in L[1]["feed"]["position"]')"

echo "a sign-in page where the feed should be"
run_logger --base "http://127.0.0.1:$P/html/api/jsonp/" --probe off --rounds 1
assert_eq "exits 0" 0 "$RC"
assert_contains "says why" "$OUT" "feed not answering (http: answered, but not with data)"
assert_eq "no feed in the round" false "$(jv "$LOG" '"feed" in L[1]')"
assert_eq "keeps what the address said" '"<html><body>Sign in to the train Wi-Fi</body></html>"' \
    "$(jv "$LOG" 'L[1]["bases_text"]["http://127.0.0.1:'"$P"'/html/api/jsonp/"]')"
assert_eq "no probe when it is off" false "$(jv "$LOG" '"probe" in L[1]')"

echo "a position that answers 404"
serve m404 --missing position
run_logger --base "http://127.0.0.1:$PORT/api/jsonp/" --probe off --rounds 1
assert_eq "exits 0" 0 "$RC"
assert_contains "says why" "$OUT" "feed not answering (http: answered 404)"

echo "another part that answers a web page"
serve htmlpart --html-part user
run_logger --base "http://127.0.0.1:$PORT/api/jsonp/" --probe off --rounds 1
assert_eq "exits 0" 0 "$RC"
assert_eq "the part is in errs, with what it said" \
    '{"user": "answered, but not with data", "user_text": "<html><body>Sign in to the train Wi-Fi</body></html>"}' \
    "$(jv "$LOG" 'L[1]["errs"]')"
assert_eq "the other parts were read" '["position", "connectivity", "users", "system"]' "$(jv "$LOG" 'list(L[1]["feed"])')"

echo "an answer too big to read"
run_logger --base "http://127.0.0.1:$P/big/api/jsonp/" --probe off --rounds 1 --timeout 5
assert_eq "a body of 49,900 bytes, just under the 50,000 limit, is read as data" true \
    "$(jv "$LOG" 'len(L[1]["feed"]["position"]["pad"]) > 49500')"
assert_contains "and the feed answers" "$OUT" "feed answering (http)"
run_logger --base "http://127.0.0.1:$P/huge/api/jsonp/" --probe off --rounds 1 --timeout 5
assert_contains "over the limit, with a Content-Length" "$OUT" "feed not answering (http: answer too large)"
run_logger --base "http://127.0.0.1:$P/chunked/api/jsonp/" --probe off --rounds 1 --timeout 5
assert_contains "over the limit, without a Content-Length" "$OUT" "feed not answering (http: answer too large)"

echo "an index too big to read"
run_logger --base "http://127.0.0.1:$P/bigindex/api/jsonp/" --probe off --rounds 1 --timeout 5
assert_contains "the parts answered" "$OUT" "feed answering (http)"
assert_eq "the index is refused, and says why" '"answer too large"' "$(jv "$LOG" 'L[1]["index"]')"

echo "a site page too big to read"
serve bigpage --site bigpage --request-log "$TMP/bigpage.log"
SITE_B="http://127.0.0.1:$PORT"
run_logger --base "http://127.0.0.1:$PORT/api/jsonp/" --probe off --speed-site "$SITE_B" --rounds 1 --timeout 5
assert_eq "the sample says why, and nothing else" '{"why": "answer too large"}' "$(jv "$LOG" 'L[1]["speed"]')"
assert_eq "the page was asked for" 1 "$(grep -cx 'GET /' "$TMP/bigpage.log")"
assert_file_lacks "no download was attempted" "$TMP/bigpage.log" "/assets/"

echo "a slow feed with a short --timeout"
run_logger --base "http://127.0.0.1:$P/slow/api/jsonp/" --probe off --rounds 1 --timeout 1
assert_eq "exits 0" 0 "$RC"
assert_contains "timed out" "$OUT" "feed not answering (http: timed out)"
assert_eq "recorded against the address" '"timed out"' \
    "$(jv "$LOG" 'L[1]["bases"]["http://127.0.0.1:'"$P"'/slow/api/jsonp/"]')"

echo "nothing listening"
run_logger --base "http://127.0.0.1:$FREE/api/jsonp/" --probe off --rounds 1
assert_eq "exits 0" 0 "$RC"
assert_contains "could not connect" "$OUT" "feed not answering (http: could not connect)"

echo "limits on the options"
# refuse OPTION VALUE: exits 2, names the option, and writes no log.
refuse() {
    fresh_home
    OUT=$(HOME="$RUN_HOME" "$LOGGER" --no-wifi --no-laptop --no-awake --base "$BASE" --probe off --rounds 1 "$1" "$2" \
        </dev/null 2>&1)
    RC=$?
    assert_eq "$1 $2 is refused" 2 "$RC"
    assert_contains "$1 $2: the message names the option" "$OUT" "$1 must"
    assert_eq "$1 $2: nothing was created, no log folder either" 0 "$(count_files "$RUN_HOME")"
}
refuse --timeout 0
refuse --timeout -1
refuse --speed-timeout 0
refuse --interval 0.99
refuse --rounds -1
refuse --retry-every 0
run_logger --base "http://127.0.0.1:$FREE/api/jsonp/" --probe off --rounds 1 --timeout 0.001 --speed-timeout 0.001
assert_eq "the smallest timeouts are accepted" 0 "$RC"
assert_eq "and the round was still logged" 1 "$(jv "$LOG" 'len([x for x in L if x.get("round")])')"

echo "an untrusted certificate"
if command -v openssl >/dev/null 2>&1 \
    && openssl req -x509 -newkey rsa:2048 -nodes -keyout "$TMP/key.pem" -out "$TMP/cert.pem" -days 1 \
        -subj "/CN=127.0.0.1" >/dev/null 2>&1; then
    serve tls --cert "$TMP/cert.pem" --key "$TMP/key.pem" --request-log "$TMP/tls.log" \
        --connection-log "$TMP/tls.conn"
    run_logger --base "https://127.0.0.1:$PORT/api/jsonp/" --probe off --interval 1 --rounds 3 --retry-every 2 \
        --timeout 5
    assert_eq "exits 0" 0 "$RC"
    assert_contains "answering, with the certificate named" "$OUT" "feed answering (https, certificate not trusted)"
    assert_eq "tls untrusted in all three rounds, the full check in round 3 included" \
        '["untrusted", "untrusted", "untrusted"]' "$(jv "$LOG" '[x["tls"] for x in L[1:4]]')"
    assert_eq "the data was read" true "$(jv "$LOG" '"latitude" in L[1]["feed"]["position"]')"
    # Connections, counted at the stand-in (a refused handshake never reaches a request, so GET lines miss it).
    # With --retry-every 2 the full checks are rounds 1 and 3, each asking position without -k first:
    #   round 1: position refused (1), then read with -k (1); the four other parts follow the mark (4);
    #            the index, once (1)                                                                   = 7
    #   round 2: not a full check: position and the four other parts, all with -k                       = 5
    #   round 3: a full check: position refused again (1), read with -k (1), the four parts (4);
    #            no index, it was read in round 1                                                       = 6
    # 18 in all. If a full check asked a marked address with -k, the mark would be dropped on that read, round 3
    # would lose its tls and count 9 (position, then each part refused and read again).
    assert_eq "connections: 7, 5 and 6" 18 "$(grep -c '' "$TMP/tls.conn")"
    assert_eq "and all but the two refused ones (rounds 1 and 3) reached a request" 16 "$(grep -c '^GET' "$TMP/tls.log")"
else
    echo "  SKIP the certificate case: openssl is missing or could not make a certificate"
fi

echo "failover to the second address"
collect failover
assert_eq "exits 0" 0 "$RC"
assert_eq "every round has a feed" 3 "$(count_lines "$OUT" "feed answering (http)")"
assert_eq "the base moves from the first to the second" "[\"$FIRST\", \"$SECOND\", \"$SECOND\"]" \
    "$(jv "$LOG" '[x["base"] for x in L if x.get("round")]')"
assert_eq "every round says what it asked" "[[\"$FIRST\", \"$SECOND\"], [\"$FIRST\", \"$SECOND\"], [\"$SECOND\"]]" \
    "$(jv "$LOG" '[x["asked"] for x in L if x.get("round")]')"
assert_eq "round 2 says why the first address failed" "{\"$FIRST\": \"empty answer\", \"$SECOND\": \"ok\"}" \
    "$(jv "$LOG" 'L[2]["bases"]')"
assert_eq "round 1 had both answering" "{\"$FIRST\": \"ok\", \"$SECOND\": \"ok\"}" "$(jv "$LOG" 'L[1]["bases"]')"

echo "full checks every third round, and parts that keep failing"
collect longrun
assert_eq "exits 0" 0 "$RC"
assert_eq "seven rounds, each with every part that answers" true \
    "$(jv "$LOG" 'len(L) == 9 and all(sorted(x["feed"]) == ["connectivity", "position", "system", "users"] for x in L[1:8])')"
assert_eq "the 404 is in errs in rounds 1 to 4 and 7" '[1, 2, 3, 4, 7]' \
    "$(jv "$LOG" '[x["round"] for x in L[1:8] if x.get("errs", {}).get("user") == "answered 404"]')"
assert_eq "it is skipped in rounds 5 and 6" '[5, 6]' "$(jv "$LOG" '[x["round"] for x in L[1:8] if "skipped" in x]')"
assert_eq "and the skipped list names it" true "$(jv "$LOG" 'all(x["skipped"] == ["user"] for x in L[5:7])')"
assert_eq "the stand-in was asked for it five times, not seven" 5 "$(grep -c 'GET /api/jsonp/user/' "$TMP/lra.log")"
assert_eq "both addresses asked in rounds 1, 4 and 7 only" '[2, 1, 1, 2, 1, 1, 2]' \
    "$(jv "$LOG" '[len(x["asked"]) for x in L[1:8]]')"
assert_eq "the second address was asked for position three times" 3 "$(grep -c 'GET /api/jsonp/position/' "$TMP/lrb.log")"
assert_eq "and for nothing else" 3 "$(grep -c '' "$TMP/lrb.log")"
assert_eq "a failing internet check is recorded" '{"ms": null, "why": "could not connect"}' "$(jv "$LOG" 'L[1]["probe"]')"
assert_contains "and the line says why" "$OUT" "internet could not connect"
run_logger --base "$BASE" --base "http://127.0.0.1:$P/anon/api/jsonp/" --probe off --interval 1 --rounds 2 --retry-every 1
assert_eq "--retry-every 1 makes every round a full check" true "$(jv "$LOG" 'all(len(x["asked"]) == 2 for x in L[1:3])')"

# stop_with SIGNAL [logger options]: runs the logger until its first round, sends the signal and waits at most
# STOP_WITHIN seconds (5) for it to end (then kills it, which fails the case). Sets RC, OUT and LOG.
STOP_WITHIN=5
stop_with() {
    local sig="$1" pid watchdog tries=0
    shift
    fresh_home
    HOME="$RUN_HOME" "$LOGGER" --no-wifi --no-laptop --no-awake --base "$BASE" --probe off --interval 1 "$@" \
        </dev/null >"$TMP/stop.out" 2>&1 &
    pid=$!
    while ! grep -qs '"round":1' "$LOGDIR"/*.jsonl && [ "$tries" -lt 100 ]; do
        sleep 0.1
        tries=$((tries + 1))
    done
    kill "-$sig" "$pid"
    (
        sleep "$STOP_WITHIN"
        kill -9 "$pid"
    ) >/dev/null 2>&1 &
    watchdog=$!
    wait "$pid"
    RC=$?
    kill "$watchdog" 2>/dev/null
    wait "$watchdog" 2>/dev/null
    OUT=$(<"$TMP/stop.out")
    for LOG in "$LOGDIR"/*.jsonl; do break; done
}

echo "stopping"
for sig in INT HUP TERM; do
    if [ "$sig" = INT ]; then
        stop_with "$sig" --rounds 0
    else
        stop_with "$sig"
    fi
    assert_eq "SIG$sig: exits 0, and not by being killed after 5 s" 0 "$RC"
    assert_eq "SIG$sig: the last line is the stop event" '"stop"' "$(jv "$LOG" 'L[-1]["event"]')"
    assert_eq "SIG$sig: it counted the round" true "$(jv "$LOG" 'L[-1]["rounds"] >= 1')"
    assert_contains "SIG$sig: says it stopped" "$OUT" "Stopped after"
done

echo "stopping in the middle of a long wait"
STOP_WITHIN=3
stop_with TERM --interval 30
STOP_WITHIN=5
assert_eq "it ends within 3 s of the signal, not after the 30 s interval" 0 "$RC"
assert_eq "and writes the stop line" '"stop"' "$(jv "$LOG" 'L[-1]["event"]')"

echo "the window going away"
fresh_home
HOME="$RUN_HOME" "$LOGGER" --no-wifi --no-laptop --no-awake --base "$BASE" --probe off --interval 1 --rounds 3 \
    </dev/null 2>"$TMP/pipe.err" | head -n 1 >/dev/null
assert_eq "it still exits 0" 0 "${PIPESTATUS[0]}"
for LOG in "$LOGDIR"/*.jsonl; do break; done
assert_eq "the log holds start, three rounds and stop" '["start", "round", "round", "round", "stop"]' \
    "$(jv "$LOG" '[x.get("event", "round") for x in L]')"
assert_eq "nothing was written to stderr" "" "$(<"$TMP/pipe.err")"

echo "a machine without system_profiler or caffeinate"
if [ "$(uname)" = Linux ]; then
    fresh_home
    OUT=$(HOME="$RUN_HOME" "$LOGGER" --base "$BASE" --probe off --rounds 1 </dev/null 2>&1)
    RC=$?
    for LOG in "$LOGDIR"/*.jsonl; do break; done
    assert_eq "exits 0" 0 "$RC"
    assert_eq "no wifi reading" false "$(jv "$LOG" '"wifi" in L[1]')"
    assert_eq "no device, and no laptop in the round: the tools are not there" '[null, false]' \
        "$(jv "$LOG" '[L[0]["device"], "laptop" in L[1]]')"
    assert_eq "the feed was read" true "$(jv "$LOG" '"feed" in L[1]')"
else
    echo "  SKIP the no-Wi-Fi-tools case: on a Mac it would read this machine's real Wi-Fi"
fi

echo "terminal safety"
serve esc --escape
run_logger --base "http://127.0.0.1:$PORT/api/jsonp/" --probe off --rounds 1
assert_eq "exits 0" 0 "$RC"
assert_not_contains "no ESC byte is printed" "$OUT" $'\033'
assert_contains "a question mark takes its place" "$OUT" "at ?[31m52.1, "
assert_eq "the log keeps the raw value" '"\u001b[31m52.1"' "$(jv "$LOG" 'L[1]["feed"]["position"]["latitude"]')"

echo "no GPS fix"
for CASE in "str:-1:-1:--lat -1 --lng -1" "num:-1:-1:--lat -1 --lng -1 --numbers" "lat only:-1:5:--lat -1 --lng 5" \
    "lat only num:-1:5:--lat -1.0 --lng 5 --numbers"; do
    IFS=: read -r NAME _ _ ARGS <<<"$CASE"
    # shellcheck disable=SC2086
    serve "nofix${NAME// /}" $ARGS
    run_logger --base "http://127.0.0.1:$PORT/api/jsonp/" --probe off --rounds 1
    assert_eq "$NAME: exits 0" 0 "$RC"
    assert_contains "$NAME: says no GPS fix" "$OUT" "no GPS fix"
    assert_not_contains "$NAME: no position printed" "$OUT" "at -1"
    case "$NAME" in
        str) WANT='"-1"' ;;
        num) WANT='-1' ;;
        "lat only num") WANT='-1.0' ;;
        *) WANT= ;;
    esac
    if [ -n "$WANT" ]; then
        assert_eq "$NAME: the log keeps the feed's -1 as received" "$WANT" "$(jv "$LOG" 'L[1]["feed"]["position"]["latitude"]')"
    fi
done
serve nofixreal --lat 10.5 --lng 20.25
run_logger --base "http://127.0.0.1:$PORT/api/jsonp/" --probe off --rounds 1
assert_contains "a real position still prints" "$OUT" "at 10.5, 20.25"
serve nofixlng --lat 10.5 --lng -1
run_logger --base "http://127.0.0.1:$PORT/api/jsonp/" --probe off --rounds 1
assert_contains "a longitude of -1 with a real latitude prints the position" "$OUT" "at 10.5, -1"
assert_not_contains "and is not a lost fix" "$OUT" "no GPS fix"
HUGE=$(python3 -c 'print("9" * 400)')
serve nofixhuge --lat "$HUGE" --lng 5 --numbers
run_logger --base "http://127.0.0.1:$PORT/api/jsonp/" --probe off --rounds 1
assert_eq "a huge integer latitude: exits 0" 0 "$RC"
assert_not_contains "a huge integer latitude: not a lost fix" "$OUT" "no GPS fix"
assert_contains "a huge integer latitude: the round prints its status, truncated" "$OUT" "at 99999999"

echo "speed sample"
SITE="http://127.0.0.1:$P"
run_logger --base "$BASE" --probe "$SITE/generate_204" --speed-site "$SITE" --interval 1 --rounds 2
assert_eq "exits 0" 0 "$RC"
assert_eq "downloaded exactly 256 KB" "$SCRIPT_BYTES" "$(jv "$LOG" 'L[1]["speed"]["bytes"]')"
assert_eq "a first-byte figure" true \
    "$(jv "$LOG" 'isinstance(L[1]["speed"]["first_byte_ms"], int) and isinstance(L[1]["speed"]["ms"], int)')"
assert_eq "a speed in kbit/s" true "$(jv "$LOG" '0 < L[1]["speed"]["kbps"] <= 41943')"
assert_eq "no why when it worked" false "$(jv "$LOG" '"why" in L[1]["speed"]')"
assert_eq "names the script, in the first round" "\"$SITE/assets/index-test.js\"" "$(jv "$LOG" 'L[1]["speed_from"]')"
assert_eq "not repeated in the second" false "$(jv "$LOG" '"speed_from" in L[2]')"
assert_eq "sampled again in the second" "$SCRIPT_BYTES" "$(jv "$LOG" 'L[2]["speed"]["bytes"]')"
assert_eq "start record names the site" "\"$SITE\"" "$(jv "$LOG" 'L[0]["speed_site"]')"
LINE=$(printf '%s\n' "$OUT" | grep -F "feed answering" | head -1)
MBIT=$(jv "$LOG" '"%.1f" % (L[1]["speed"]["kbps"] / 1000)' | tr -d '"')
assert_contains "the line shows the speed" "$LINE" "speed $MBIT Mbit/s"
assert_contains "the banner says what is downloaded" "$OUT" "256 KB of a script from $SITE"

echo "speed sample that stalls"
serve trickle --site trickle
SITE_T="http://127.0.0.1:$PORT"
run_logger --base "http://127.0.0.1:$PORT/api/jsonp/" --probe off --speed-site "$SITE_T" --speed-timeout 1 --rounds 1
assert_eq "exits 0" 0 "$RC"
assert_eq "why: timed out" '"timed out"' "$(jv "$LOG" 'L[1]["speed"]["why"]')"
assert_eq "some bytes arrived, not all" true "$(jv "$LOG" '0 < L[1]["speed"]["bytes"] < 262144')"
assert_contains "the line says why" "$OUT" "speed: timed out"

echo "a site with no script"
serve noscript --site noscript --request-log "$TMP/noscript.log"
SITE_N="http://127.0.0.1:$PORT"
run_logger --base "http://127.0.0.1:$PORT/api/jsonp/" --probe off --speed-site "$SITE_N" --interval 1 --rounds 2
assert_eq "exits 0" 0 "$RC"
assert_eq "the round records why" '{"why": "page names no script"}' "$(jv "$LOG" 'L[1]["speed"]')"
assert_eq "no speed_from" false "$(jv "$LOG" '"speed_from" in L[1]')"
assert_contains "the line says why" "$OUT" "speed: page names no script"
assert_eq "tried the page again in round 2" 2 "$(grep -cx 'GET /' "$TMP/noscript.log")"
assert_file_lacks "no download was attempted" "$TMP/noscript.log" "/assets/"

echo "a script that has gone since the page was read"
serve gone --site brokenscript --request-log "$TMP/gone.log"
SITE_G="http://127.0.0.1:$PORT"
run_logger --base "http://127.0.0.1:$PORT/api/jsonp/" --probe off --speed-site "$SITE_G" --interval 1 --rounds 2 --retry-every 1
assert_eq "exits 0, with the smallest --retry-every" 0 "$RC"
assert_eq "round 1: the script answered 404" '"answered 404"' "$(jv "$LOG" 'L[1]["speed"]["why"]')"
assert_eq "round 2: the same" '"answered 404"' "$(jv "$LOG" 'L[2]["speed"]["why"]')"
assert_eq "the page was read again in round 2" 2 "$(grep -cx 'GET /' "$TMP/gone.log")"
assert_eq "and the script asked for both times" 2 "$(grep -c 'GET /assets/index-gone.js' "$TMP/gone.log")"
assert_contains "the line says why" "$OUT" "speed: answered 404"

echo "a content type that is very long"
run_logger --base "http://127.0.0.1:$P/longtype/api/jsonp/" --probe off --rounds 1
assert_eq "the log keeps exactly 200 characters of it" 200 "$(jv "$LOG" 'len(L[1]["first"]["position"]["type"])')"
assert_eq "and they are the start of it" true \
    "$(jv "$LOG" 'L[1]["first"]["position"]["type"].startswith("application/javascript; x=aaa")')"

echo "a script that answers 404 with a big body"
serve goneb --site gone-big --request-log "$TMP/goneb.log"
SITE_GB="http://127.0.0.1:$PORT"
run_logger --base "http://127.0.0.1:$PORT/api/jsonp/" --probe off --speed-site "$SITE_GB" --interval 1 --rounds 2
assert_eq "it is a 404, not a site that ignores ranges, in both rounds" '["answered 404", "answered 404"]' \
    "$(jv "$LOG" '[L[1]["speed"]["why"], L[2]["speed"]["why"]]')"
assert_eq "the page was read again in round 2: the stale address was forgotten" 2 "$(grep -cx 'GET /' "$TMP/goneb.log")"

echo "a script that answers 404 and then stalls"
serve gonest --site gone-stall --request-log "$TMP/gonest.log"
SITE_GS="http://127.0.0.1:$PORT"
run_logger --base "http://127.0.0.1:$PORT/api/jsonp/" --probe off --speed-site "$SITE_GS" --speed-timeout 1 \
    --interval 1 --rounds 2
assert_eq "the status decides, not the timeout, in both rounds" '["answered 404", "answered 404"]' \
    "$(jv "$LOG" '[L[1]["speed"]["why"], L[2]["speed"]["why"]]')"
assert_eq "the page was read again in round 2: the stale address was forgotten" 2 "$(grep -cx 'GET /' "$TMP/gonest.log")"

echo "a site that ignores the range"
serve ignores --site ignoresrange --request-log "$TMP/ignores.log"
SITE_I="http://127.0.0.1:$PORT"
run_logger --base "http://127.0.0.1:$PORT/api/jsonp/" --probe off --speed-site "$SITE_I" --interval 1 --rounds 2
assert_eq "exits 0" 0 "$RC"
assert_eq "round 1: the site ignores ranges" '"the site ignores ranges"' "$(jv "$LOG" 'L[1]["speed"]["why"]')"
assert_eq "no more than 256 KB were fetched" true \
    "$(jv "$LOG" 'L[1]["speed"]["bytes"] <= 262144 and L[2]["speed"]["bytes"] <= 262144')"
assert_contains "the line says so" "$OUT" "speed: the site ignores ranges"
assert_eq "the page was read once: the script's address was kept" 1 "$(grep -cx 'GET /' "$TMP/ignores.log")"
assert_eq "and the script asked for in both rounds" 2 "$(grep -c 'GET /assets/index-test.js' "$TMP/ignores.log")"
serve ignoresnl --site ignoresrange-nolength
run_logger --base "http://127.0.0.1:$PORT/api/jsonp/" --probe off --speed-site "http://127.0.0.1:$PORT" --rounds 1
assert_eq "without a Content-Length: the same" '"the site ignores ranges"' "$(jv "$LOG" 'L[1]["speed"]["why"]')"
assert_eq "and no more than 256 KB were fetched" true "$(jv "$LOG" 'L[1]["speed"]["bytes"] <= 262144')"

echo "a page that names a script on another origin"
serve other --request-log "$TMP/other.log"
OTHER_PORT=$PORT
serve elsewhere --site otherorigin --other-port "$OTHER_PORT"
run_logger --base "http://127.0.0.1:$PORT/api/jsonp/" --probe off --speed-site "http://127.0.0.1:$PORT" --rounds 1
assert_eq "the sample says why" '{"why": "page names no script on its own site"}' "$(jv "$LOG" 'L[1]["speed"]')"
assert_file_missing "nothing was fetched from the other origin" "$TMP/other.log"

echo "--no-speed never samples; old --film and --no-film are accepted and ignored"
serve film --request-log "$TMP/film.log"
SITE_F="http://127.0.0.1:$PORT"
run_logger --base "http://127.0.0.1:$PORT/api/jsonp/" --probe off --no-speed --speed-site "$SITE_F" --rounds 2
assert_eq "--no-speed: exits 0" 0 "$RC"
assert_eq "--no-speed: no sample in either round" '[false, false]' "$(jv "$LOG" '["speed" in L[1], "speed" in L[2]]')"
assert_eq "--no-speed: no site and the mode off" '[null, "off"]' "$(jv "$LOG" '[L[0]["speed_site"], L[0]["speed_mode"]]')"
assert_eq "--no-speed: the page was never asked for" 0 "$(grep -cx 'GET /' "$TMP/film.log")"
assert_file_lacks "--no-speed: nothing downloaded" "$TMP/film.log" "/assets/"
for old in --film --no-film; do
    run_logger --base "http://127.0.0.1:$PORT/api/jsonp/" --probe off "$old" --speed-site "$SITE_F" --rounds 1
    assert_eq "$old: exits 0" 0 "$RC"
    assert_contains "$old: says it is ignored" "$OUT" "$old is ignored: the speed sample now adapts to the film; --no-speed turns it off"
    assert_eq "$old: sampled from the given site" "$SCRIPT_BYTES" "$(jv "$LOG" 'L[1]["speed"]["bytes"]')"
    assert_eq "$old: the site and the adaptive mode are recorded" "[\"$SITE_F\", \"adaptive\"]" \
        "$(jv "$LOG" '[L[0]["speed_site"], L[0]["speed_mode"]]')"
    assert_eq "$old: the version stays 3 (the import reads only 2 and 3)" 3 "$(jv "$LOG" 'L[0]["version"]')"
    assert_eq "$old: the unread counter is a quiet round" '[null, null]' "$(jv "$LOG" '[L[1]["link_busy"], L[1]["rx_bytes"]]')"
done

echo "pure functions"
# Stand-ins for curl, each a two-line script that prints one version line.
for stub in "8.3.0:curl 8.3.0 (x86_64-pc-linux-gnu) libcurl/8.3.0" "8.4.0:curl 8.4.0 (x) libcurl/8.4.0" \
    "8.10.1:curl 8.10.1 (x) libcurl/8.10.1" "7.88.1:curl 7.88.1 (x) libcurl/7.88.1" "text:hello, this is not curl"; do
    printf '#!/bin/sh\necho "%s"\n' "${stub#*:}" > "$TMP/curl-${stub%%:*}"
    chmod +x "$TMP/curl-${stub%%:*}"
done
RESULTS=$(python3 -B - "$LOGGER" "$TMP" "$FREE" "$P" 2>&1 <<'PY'
import contextlib, importlib.util, io, json, os, shutil, signal, sys, tempfile, time, types

spec = importlib.util.spec_from_file_location("train_feed_logger", sys.argv[1])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


def check(name, expected, actual):
    if expected == actual:
        print("PASS " + name)
    else:
        print("FAIL %s (expected %r, got %r)" % (name, expected, actual))


for name, text, expected in [
    ("plain JSON", '{"a": 1}', {"a": 1}),
    ("named callback", 'cb({"a": 1});', {"a": 1}),
    ("parenthesised", '({ "a":1 });', {"a": 1}),
    ("an array", "[1, 2]", [1, 2]),
    ("a web page", "<html>sign in</html>", None),
    ("empty", "", None),
    ("nothing", None, None),
    ("a bare number is not feed data", "cb(5);", None),
    ("nesting too deep for the parser", "cb(" + "[" * 5000 + "]" * 5000 + ");", None),
]:
    check("parse_feed: " + name, expected, m.parse_feed(text))


def lists(levels):
    return "[" * levels + "]" * levels


def alternating(levels):
    value = None
    for level in range(levels, 0, -1):
        value = [value] if level % 2 else {"a": value}
    return json.dumps(value)


wide = json.dumps([{"a": i} for i in range(10000)])
check("parse_feed: the depth limit is 32", 32, m.MAX_DEPTH)
check("parse_feed: 32 levels of lists are data", json.loads(lists(32)), m.parse_feed(lists(32)))
check("parse_feed: 33 levels of lists are not", None, m.parse_feed(lists(33)))
check("parse_feed: 32 levels of dicts and lists are data", json.loads(alternating(32)), m.parse_feed(alternating(32)))
check("parse_feed: 33 are not", None, m.parse_feed(alternating(33)))
check("parse_feed: 5,000 levels are not (by the interpreter or by the depth check)", None, m.parse_feed(lists(5000)))
check("parse_feed: 100,000 levels are not", None, m.parse_feed(lists(100000)))
check("parse_feed: a wide, shallow answer is data", json.loads(wide), m.parse_feed(wide))

check("printable: an escape sequence", "?[31mred", m.printable("\x1b[31mred"))
check("printable: a non-ASCII character", "caf?", m.printable("café"))
check("printable: a tab and DEL", "a?b?", m.printable("a\tb\x7f"))
check("printable: space and tilde stay", " ~", m.printable(" ~"))
check("printable: capped at 40", "a" * 40, m.printable("a" * 50))
check("printable: a number", "52.1", m.printable(52.1))
check("printable: the cap counts before replacing", "?" * 40, m.printable("\x1b" * 50))
check("printable: a longer limit", "a" * 200, m.printable("a" * 300, 200))
check("printable: a longer limit still replaces", "?" * 200, m.printable("\x1b" * 300, 200))

check("kbps: an ordinary transfer", 10486, m.kbps(262144, 1.0, 1.2))
check("kbps: a phase of exactly 0.05 s", 41943, m.kbps(262144, 1.0, 1.05))
check("kbps: the same phase from 0.1 and 0.15", 41943, m.kbps(262144, 0.1, 0.15))
check("kbps: just under 0.05 s", None, m.kbps(262144, 1.0, 1.049999))
check("kbps: zero bytes", None, m.kbps(0, 1.0, 2.0))
check("kbps: one second for 1000 bytes", 8, m.kbps(1000, 0.0, 1.0))

SITE = "https://cinefilm.chrisjgregory.dev"
check("the default site", SITE, m.SPEED_SITE)


Q = "Standard or first class? [S/f] "


def read(stdin_text, ready):
    calls = []
    stdin = io.StringIO(stdin_text)

    def fake_select(r, w, x, timeout):
        calls.append((r, w, x, timeout))
        return (r if ready else []), [], []

    printed = io.StringIO()
    with contextlib.redirect_stdout(printed):
        answer = m.read_answer(Q, 7, stdin, fake_select)
    return answer, printed.getvalue(), calls, stdin


answer, printed, calls, stdin = read("n\n", True)
check("read_answer: a ready line is returned", "n\n", answer)
check("read_answer: it prints the question and nothing more", Q, printed)
check("read_answer: it waited on stdin for the given time", [([stdin], [], [], 7)], calls)
answer, printed, _, _ = read("n\n", False)
check("read_answer: nobody answers", None, answer)
check("read_answer: it says so", Q + "\nNo answer: the class is not recorded.\n", printed)
answer, printed, _, _ = read("", True)
check("read_answer: end of input", None, answer)
check("read_answer: end of input says so too", Q + "\nNo answer: the class is not recorded.\n", printed)


def with_subprocess(run):
    real = m.subprocess
    m.subprocess = types.SimpleNamespace(run=run, PIPE=-1, DEVNULL=-3)
    try:
        return m.wifi_link()
    finally:
        m.subprocess = real


def profiler(report):
    return lambda *args, **kwargs: types.SimpleNamespace(stdout=report if isinstance(report, bytes) else json.dumps(report).encode())


def missing(*args, **kwargs):
    raise FileNotFoundError("system_profiler")


current = {"_name": "TrainWiFi", "spairport_signal_noise": "-60 dBm / -90 dBm", "spairport_network_rate": 144,
           "spairport_network_mcs": 7, "spairport_network_phymode": "802.11n", "spairport_network_channel": "6 (2GHz)"}
report = {"SPAirPortDataType": [{"spairport_airport_interfaces": [
    {"_name": "awdl0"}, {"_name": "en0", "spairport_current_network_information": current}]}]}
check("wifi_link: the interface with a network", {
    "name": "TrainWiFi", "signal_noise": "-60 dBm / -90 dBm", "rate": 144, "mcs": 7, "phy": "802.11n",
    "channel": "6 (2GHz)"}, with_subprocess(profiler(report)))
check("wifi_link: no interface has a network", None, with_subprocess(profiler(
    {"SPAirPortDataType": [{"spairport_airport_interfaces": [{"_name": "awdl0"}]}]})))
check("wifi_link: malformed output", None, with_subprocess(profiler(b"not json")))
check("wifi_link: the command is missing", None, with_subprocess(missing))


def line(**record):
    return m.status_line(dict(t=0, **record), {}).split("  |  ")[1:]  # without the time


base = {"feed": {}, "base": "http://x/"}
answering = "feed answering (http)"
check("status_line: too fast to measure", [answering, "speed too fast to measure"], line(
    speed={"bytes": 262144, "ms": 900, "first_byte_ms": 100, "kbps": None}, **base))
check("status_line: nothing received", [answering, "speed: nothing received"], line(
    speed={"bytes": 0, "ms": None, "first_byte_ms": None, "kbps": None}, **base))
check("status_line: a why", [answering, "speed: timed out"], line(
    speed={"bytes": 10, "ms": 1000, "first_byte_ms": 5, "kbps": 3, "why": "timed out"}, **base))
check("status_line: an exact figure", [answering, "speed 2.4 Mbit/s"], line(
    speed={"bytes": 262144, "ms": 900, "first_byte_ms": 100, "kbps": 2400}, **base))
check("status_line: one decimal", [answering, "speed 12.3 Mbit/s"], line(
    speed={"bytes": 262144, "ms": 900, "first_byte_ms": 100, "kbps": 12345}, **base))
check("status_line: links skip what is not a link", [answering, "links: lte -60"], line(
    feed={"connectivity": {"links": ["x", 5, None, {"technology": "lte", "rssi": "-60"}]}}, base="http://x/"))
check("status_line: no link at all leaves the part out", [answering], line(
    feed={"connectivity": {"links": ["x", 5]}}, base="http://x/"))
check("status_line: an internet check that answered 200", [answering, "internet 35 ms (answered 200)"], line(
    probe={"ms": 35, "code": 200}, **base))
check("status_line: and one that answered 204", [answering, "internet 35 ms"], line(
    probe={"ms": 35, "code": 204}, **base))
check("status_line: and one that failed", [answering, "internet could not connect"], line(
    probe={"ms": None, "why": "could not connect"}, **base))


GOOD = {"ok": True, "ms": 1, "code": 200, "ip": "10.0.0.1", "type": "application/javascript",
        "body": 'cb({"a": 1});', "headers": ""}


def with_fetch(fake, play):
    real = m.fetch
    m.fetch = fake
    try:
        return play()
    finally:
        m.fetch = real


calls = []


def refusing(url, timeout, insecure=False, max_size=None):
    calls.append((url, insecure))
    if not insecure:
        return {"ok": False, "why": "certificate not trusted", "ms": 1, "curl": 60}
    return dict(GOOD)  # a copy: ask_part adds keys to what it gets


def two_rounds():
    logger = m.Logger(["https://x.test/api/jsonp/"], None, False)
    first = logger.round(1)
    after_first = len(calls)
    second = logger.round(2)
    return first, second, after_first


first, second, after_first = with_fetch(refusing, two_rounds)
check("untrusted: tls in the first round", "untrusted", first["tls"])
check("untrusted: tls in the second round", "untrusted", second["tls"])
check("untrusted: only one request was refused in the first round", 1, sum(1 for _, i in calls[:after_first] if not i))
check("untrusted: none in the second", 0, sum(1 for _, i in calls[after_first:] if not i))
check("untrusted: the second round asked every part once", 5, len(calls) - after_first)
check("untrusted: every part was still read", sorted(m.PARTS), sorted(second["feed"]))

accepting = {"now": False}
trust_calls = []
firsts = []


def clearing(url, timeout, insecure=False, max_size=None):
    trust_calls.append((url, insecure))
    if not insecure and not accepting["now"]:
        return {"ok": False, "why": "certificate not trusted", "ms": 1, "curl": 60}
    return dict(GOOD)  # a copy: ask_part adds keys to what it gets


def trust_journey():
    logger = m.Logger(["https://x.test/api/jsonp/"], None, False, retry_every=3)
    rounds, sizes = {}, []
    for n in range(1, 6):
        accepting["now"] = n >= 4  # refused in rounds 1 to 3, accepted from round 4 (a full check)
        before = len(trust_calls)
        rounds[n] = logger.round(n)
        firsts.append(trust_calls[before][1])  # the position request goes first: the parts wait for it
        refused = sum(1 for _, insecure in trust_calls[before:] if not insecure and not accepting["now"])
        sizes.append((len(trust_calls) - before, refused))
    return rounds, sizes


rounds, sizes = with_fetch(clearing, trust_journey)
check("trust: untrusted in rounds 1 to 3, absent from round 4", ["untrusted"] * 3 + [None] * 2,
      [rounds[n].get("tls") for n in range(1, 6)])
check("trust: rounds 2 and 3 make no refused request", [0, 0], [sizes[1][1], sizes[2][1]])
check("trust: round 4 makes one request per part, none refused", (5, 0), sizes[3])
check("trust: round 5 is not a full check and stays unmarked", (5, 0), sizes[4])
check("trust: position is read with -k in rounds 2 and 3 (marked, not full checks)", [True, True], firsts[1:3])
check("trust: a full check asks the marked address without -k", False, firsts[3])


def timing_out_at_full_check(url, timeout, insecure=False, max_size=None):
    trust_calls.append((url, insecure))
    if not insecure and phase["now"] == "timeout":
        return {"ok": False, "why": "timed out", "ms": 1, "curl": 28}
    if not insecure:
        return {"ok": False, "why": "certificate not trusted", "ms": 1, "curl": 60}
    return dict(GOOD)


phase = {"now": "refuse"}


def no_answer_journey():
    logger = m.Logger(["https://x.test/api/jsonp/"], None, False, retry_every=2)
    out = {}
    for n, now in ((1, "refuse"), (2, "refuse"), (3, "timeout"), (4, "refuse")):
        phase["now"] = now
        before = len(trust_calls)
        out[n] = logger.round(n)
        out[n, "first"] = trust_calls[before][1]
        out[n, "marked"] = "https://x.test/api/jsonp/" in logger.untrusted
    return out


seen = with_fetch(timing_out_at_full_check, no_answer_journey)
check("no answer: round 3 is a full check whose position request timed out, so it has no feed",
      False, "feed" in seen[3])
check("no answer: the address is still marked afterwards", True, seen[3, "marked"])
# With one address and no feed in round 3 nothing is in use, so round 4 is a full check too (although
# (4 - 1) % 2 is not 0): it asks position without -k first, and the mark survives that refusal.
check("no answer: so round 4 asks position without -k, and is marked again", (False, True, "untrusted"),
      (seen[4, "first"], seen[4, "marked"], seen[4].get("tls")))

clock = {"now": 0.0}


def reading(answers):
    given = []

    def reader(question, timeout):
        given.append(timeout)
        clock["now"] += answers[len(given) - 1][0]
        return answers[len(given) - 1][1]

    return reader, given


reader, given = reading([(45, "x"), (10, "x"), (20, "x")])
ask = m.limited_asker(60, lambda: clock["now"], reader)
check("limited_asker: three askings share one allowance", [60, 15, 5], (ask("q"), ask("q"), ask("q"), given)[3])
clock["now"] = 0.0
reader, given = reading([(45, "x"), (30, "x"), (0, None)])
ask = m.limited_asker(60, lambda: clock["now"], reader)
check("limited_asker: with nothing left the reader gets 0", [60, 15, 0], (ask("q"), ask("q"), ask("q"), given)[3])
clock["now"] = 0.0
reader, given = reading([(1, "n")])
check("limited_asker: a prompt answer is passed on", ("n", [60]),
      (m.limited_asker(60, lambda: clock["now"], reader)("q"), given))

check("failed_line: an escape sequence is made printable", "round failed: ?[31mboom",
      m.failed_line("\x1b[31mboom"))
check("failed_line: the text is cut at 200 characters", "round failed: " + "x" * 200, m.failed_line("x" * 300))

def curl_at(path):
    real = m.CURL
    m.CURL = path
    try:
        version = m.curl_version()
        return version, m.curl_problem(version)
    finally:
        m.CURL = real


stubs = sys.argv[2]
for name, version, refused in [("8.3.0", (8, 3, 0), True), ("8.4.0", (8, 4, 0), False),
                               ("8.10.1", (8, 10, 1), False), ("7.88.1", (7, 88, 1), True)]:
    found, problem = curl_at(stubs + "/curl-" + name)
    check("curl %s: the version is read as numbers" % name, version, found)
    check("curl %s: %s" % (name, "refused, naming the version" if refused else "accepted"),
          True if refused else None, (name in problem) if refused else problem)
found, problem = curl_at(stubs + "/curl-text")
check("curl: a first line that is not a curl version is refused", (None, True), (found, "could not be read" in problem))
found, problem = curl_at(stubs + "/curl-missing")
check("curl: a path that does not exist is refused", (None, True), (found, "could not be read" in problem))
check("curl: two parts are enough (8.4 is 8.4.0)", None, m.curl_problem((8, 4)))
check("curl: the real one on this machine is new enough", None, m.curl_problem(m.curl_version()))


def main_with(curl_path):
    """Runs main() with a stand-in curl and an empty HOME: what it exits with, what it said, what it created.
    The only feed address is a loopback port with nothing listening: no real address is ever asked."""
    home = tempfile.mkdtemp(dir=stubs)  # under the test's own temporary directory, removed with it
    saved = (m.CURL, sys.argv, os.environ.get("HOME"))
    m.CURL = curl_path
    sys.argv = ["train-feed-logger.py", "--no-wifi", "--no-laptop", "--no-awake", "--probe", "off", "--rounds", "1",
                "--base", "http://127.0.0.1:%s/api/jsonp/" % sys.argv[3]]
    os.environ["HOME"] = home
    said = io.StringIO()
    try:
        with contextlib.redirect_stderr(said):
            code = m.main()
    except SystemExit as stopped:
        code = stopped.code
    finally:
        m.CURL, sys.argv = saved[0], saved[1]
        if saved[2] is None:
            os.environ.pop("HOME", None)
        else:
            os.environ["HOME"] = saved[2]
    made = os.listdir(home)
    shutil.rmtree(home)
    return code, said.getvalue(), made


code, said, made = main_with(stubs + "/curl-8.3.0")
check("main: an old curl stops the start with exit 2", 2, code)
check("main: and says what is needed and what was found", True, "needs curl 8.4.0" in said and "8.3.0" in said)
check("main: and creates nothing", [], made)
code, said, made = main_with(stubs + "/curl-missing")
check("main: an unreadable curl stops the start with exit 2 too", (2, [], True), (code, made, "could not be read" in said))

for name, first, second, expected in [
    ("another port", "http://h.test/a", "http://h.test:8080/a", False),
    ("another scheme", "https://h.test/a", "http://h.test/a", False),
    ("the default http port", "http://h.test/a", "http://h.test:80/b", True),
    ("the default https port", "https://h.test/a", "https://h.test:443/b", True),
    ("the host's case", "http://H.Test/a", "http://h.test/b", True),
    ("a port that is not one", "http://h.test:99999/a", "http://h.test/b", False),
]:
    check("same_origin: " + name, expected, m.same_origin(first, second))


def script_found(page):
    return with_fetch(lambda url, timeout, insecure=False, max_size=None: dict(GOOD, body=page),
                      lambda: m.find_script("https://site.test", 5))


check("find_script: a relative src is on the site", ("https://site.test/assets/a.js", None),
      script_found('<script src="/assets/a.js"></script>'))
check("find_script: an absolute src on the site", ("https://site.test/assets/a.js", None),
      script_found('<script src="https://site.test/assets/a.js"></script>'))
check("find_script: a protocol-relative src elsewhere is skipped", (None, "page names no script on its own site"),
      script_found('<script src="//evil.test/assets/a.js"></script>'))
check("find_script: the first one on the site is taken after one elsewhere", ("https://site.test/assets/b.js", None),
      script_found('<script src="https://evil.test/assets/a.js"></script><script src="/assets/b.js"></script>'))
check("find_script: no script at all", (None, "page names no script"), script_found("<html></html>"))
check("find_script: a src urljoin cannot join is skipped, the next good one is taken",
      ("https://site.test/assets/b.js", None),
      script_found('<script src="http://[/assets/a.js"></script><script src="/assets/b.js"></script>'))
check("find_script: a src with a NUL is skipped, the next good one is taken", ("https://site.test/assets/b.js", None),
      script_found('<script src="/assets/a\x00.js"></script><script src="/assets/b.js"></script>'))
check("find_script: a src with a non-ASCII character is skipped", ("https://site.test/assets/b.js", None),
      script_found('<script src="/assets/\u00e9.js"></script><script src="/assets/b.js"></script>'))
check("find_script: with only broken ones the reason is the usual one", (None, "page names no script"),
      script_found('<script src="http://[/assets/a.js"></script><script src="/assets/a\x00.js"></script>'))


def round_with_failing_sample(logger):
    def explode(record):
        raise ValueError("embedded null byte")

    logger.take_speed_sample = explode
    return with_fetch(lambda url, timeout, insecure=False, max_size=None: dict(GOOD), lambda: logger.round(1))


sample_logger = m.Logger(["http://a.test/api/jsonp/"], None, False, speed_site="http://site.test", quiet_always=True)
sample_logger.script_url = "http://site.test/assets/a.js"  # as if found in an earlier round
sample_logger.speed_from_logged = True
record = round_with_failing_sample(sample_logger)
check("a speed sample that raises leaves the round its feed", sorted(m.PARTS), sorted(record.get("feed", {})))
check("and records what and why", {"why": "failed (ValueError: embedded null byte)"}, record.get("speed"))
check("and forgets the script's address", (None, False), (sample_logger.script_url, sample_logger.speed_from_logged))
del sample_logger.take_speed_sample  # the real one again
asked_pages = []


def reading_pages(url, timeout, insecure=False, max_size=None):
    asked_pages.append(url)
    return dict(GOOD, body='<script src="/assets/a.js"></script>')


real_sample = m.sample_speed
m.sample_speed = lambda url, timeout: {"bytes": 1, "ms": 1, "first_byte_ms": 1, "kbps": None}
try:
    with_fetch(reading_pages, lambda: sample_logger.round(2))
finally:
    m.sample_speed = real_sample
check("the next round reads the page again", True, "http://site.test" in asked_pages)

for what, call in (("fetch", lambda: m.fetch("http://x.test/a\x00b", 3)), ("timed_curl", lambda: m.timed_curl("http://x.test/a\x00b", 3))):
    got = call()
    check(what + ": a NUL in the address is a why, not an exception", True, "could not run curl" in got["why"])


def stubbed_curl(name, version_line_and_exit, call):
    path = stubs + "/" + name
    with open(path, "w") as out:
        out.write("#!/bin/sh\n" + version_line_and_exit + "\n")
    os.chmod(path, 0o755)
    real = m.CURL
    m.CURL = path
    try:
        return call()
    finally:
        m.CURL = real


check("probe: a status that was received decides first, whatever curl exits with", {"ms": None, "why": "answered 404"},
      stubbed_curl("curl-404-timeout", "printf '404 10 0.1 10.0'; exit 28", lambda: m.probe("http://x.test/")))
check("sample_speed: the same", "answered 404", stubbed_curl(
    "curl-404-dropped", "printf '404 10 0.1 10.0'; exit 56", lambda: m.sample_speed("http://x.test/a.js", 3))["why"])
check("sample_speed: no status at all falls through to curl's reason", "timed out", stubbed_curl(
    "curl-0-timeout", "printf '000 0 0 0'; exit 28", lambda: m.sample_speed("http://x.test/a.js", 3))["why"])

a_down = {"now": False}


def two_addresses(url, timeout, insecure=False, max_size=None):
    host = url.split("/")[2]
    part = url.split("?")[0].rstrip("/").split("/")[-1]
    if host == "a.test" and part == "user":
        return {"ok": False, "why": "answered 404", "ms": 1, "code": 404}
    if host == "a.test" and part == "position" and a_down["now"]:
        return {"ok": False, "why": "empty answer", "ms": 1, "curl": 52}
    return dict(GOOD)  # a copy: ask_part adds keys to what it gets


def journey():
    logger = m.Logger(["http://a.test/api/jsonp/", "http://b.test/api/jsonp/"], None, False)
    rounds = {}
    for n in range(1, 6):
        a_down["now"] = n == 5
        rounds[n] = logger.round(n)
    return rounds


rounds = with_fetch(two_addresses, journey)
check("failure counts: a part that keeps failing is skipped on the address in use", ["user"], rounds[4]["skipped"])
check("failure counts: they start again on another address", [None, "b.test"], [
    rounds[5].get("skipped"), rounds[5]["base"].split("/")[2]])
check("failure counts: so the part is asked there", True, "user" in rounds[5]["feed"])

# ---- the laptop's kind and state, and the class travelled (version 3) ----
FEED_PORT = sys.argv[4]
BATT_AC = "Now drawing from 'AC Power'\n -InternalBattery-0 (id=1234567)\t100%; charged; 0:00 remaining present: true\n"
BATT_ON = "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1234567)\t64%; discharging; 3:10 remaining present: true\n"
BATT_CHARGING = "Now drawing from 'AC Power'\n -InternalBattery-0 (id=1234567)\t47%; charging; 1:05 remaining present: true\n"
check("parse_batt: on AC, charged", ("ac", 100, "charged"), m.parse_batt(BATT_AC))
check("parse_batt: on the battery, discharging", ("battery", 64, "discharging"), m.parse_batt(BATT_ON))
check("parse_batt: on AC, charging", ("ac", 47, "charging"), m.parse_batt(BATT_CHARGING))
check("parse_batt: the battery's id is nowhere in the answer", False, "1234567" in repr(m.parse_batt(BATT_ON)))
check("parse_batt: a desktop has no second line", ("ac", None, None), m.parse_batt("Now drawing from 'AC Power'\n"))
check("parse_batt: an empty answer", (None, None, None), m.parse_batt(""))
check("parse_batt: nothing at all", (None, None, None), m.parse_batt(None))
check("parse_batt: a power source it does not know", (None, 64, "discharging"),
      m.parse_batt(BATT_ON.replace("Battery Power", "UPS Power")))
check("parse_batt: a percentage out of range", ("ac", None, "charged"), m.parse_batt(BATT_AC.replace("100%", "150%")))
check("parse_batt: a word where the number belongs", ("ac", None, "charged"), m.parse_batt(BATT_AC.replace("100%", "full%")))
check("parse_batt: no estimate gives no charge word", ("battery", 64, None),
      m.parse_batt(BATT_ON.replace("discharging; 3:10 remaining", "(no estimate)")))
check("parse_batt: a charge word longer than 20 letters", ("battery", 64, None),
      m.parse_batt(BATT_ON.replace("discharging", "d" * 21)))
check("parse_batt: another short word is kept", ("battery", 64, "finishing"),
      m.parse_batt(BATT_ON.replace("discharging", "finishing")))
check("parse_batt: a very long first line", (None, None, None), m.parse_batt("x" * 30000 + "\n" + "y" * 30000))
check("parse_batt: a very long second line", ("ac", None, None), m.parse_batt("Now drawing from 'AC Power'\n" + "y" * 30000))
check("parse_batt: bytes that are not UTF-8", (None, None, None),
      m.parse_batt(b"Now drawing from '\xff\xfe'\n \xff\xfe\n".decode("utf-8", "replace")))

PM_G = "Active Profiles:\nBattery Power -1*\nCurrently in use:\n standby 1\n lowpowermode         %s\n womp 0\n"
check("parse_low_power: 0", 0, m.parse_low_power(PM_G % "0"))
check("parse_low_power: 1", 1, m.parse_low_power(PM_G % "1"))
check("parse_low_power: no such line", None, m.parse_low_power(PM_G.replace("lowpowermode", "other")))
check("parse_low_power: a value that is not 0 or 1", None, m.parse_low_power(PM_G % "2"))
check("parse_low_power: a word where the number belongs", None, m.parse_low_power(PM_G % "yes"))
check("parse_low_power: an empty answer", None, m.parse_low_power(""))
check("parse_low_power: a very long line", None, m.parse_low_power(" lowpowermode " + "1" * 30000))
THERM = ("Note: No thermal warning level has been recorded\n2026-01-01 00:00:00 +0000 CPU Power notify\n"
         "\tCPU_Scheduler_Limit \t= 100\n\tCPU_Available_CPUs \t= 4\n\tCPU_Speed_Limit \t= %s\n")
check("parse_cpu_limit: 75", 75, m.parse_cpu_limit(THERM % "75"))
check("parse_cpu_limit: 100", 100, m.parse_cpu_limit(THERM % "100"))
check("parse_cpu_limit: 0", 0, m.parse_cpu_limit(THERM % "0"))
check("parse_cpu_limit: out of range", None, m.parse_cpu_limit(THERM % "101"))
check("parse_cpu_limit: a word where the number belongs", None, m.parse_cpu_limit(THERM % "fast"))
check("parse_cpu_limit: no such line, as on a Mac with an Apple chip", None,
      m.parse_cpu_limit(THERM.replace("CPU_Speed_Limit", "Other_Limit") % "75"))
check("parse_cpu_limit: an empty answer", None, m.parse_cpu_limit(""))
check("parse_cpu_limit: a very long line", None, m.parse_cpu_limit("CPU_Speed_Limit = " + "1" * 30000))
check("parse_load: the first of three", 1.5, m.parse_load("{ 1.50 1.60 1.70 }\n"))
check("parse_load: whole numbers", 3.0, m.parse_load("{ 3 2 1 }"))
check("parse_load: an empty answer", None, m.parse_load(""))
check("parse_load: a word where a number belongs", None, m.parse_load("{ busy 1.0 1.0 }"))
check("parse_load: only two numbers", None, m.parse_load("{ 1.0 2.0 }"))
check("parse_load: a number out of range", None, m.parse_load("{ 99999999 1.0 1.0 }"))
check("parse_load: a very long line", None, m.parse_load("{ " + "1" * 30000 + " 1 1 }"))
SWAP = "total = 2048.00M  used = %s  free = 1535.50M  (encrypted)\n"
check("parse_swap: the used figure", 512.5, m.parse_swap(SWAP % "512.50M"))
check("parse_swap: none used", 0.0, m.parse_swap(SWAP % "0.00M"))
check("parse_swap: a figure in another unit is not guessed", None, m.parse_swap(SWAP % "1.50G"))
check("parse_swap: a word where the number belongs", None, m.parse_swap(SWAP % "lots M"))
check("parse_swap: no used figure", None, m.parse_swap("total = 2048.00M\n"))
check("parse_swap: an empty answer", None, m.parse_swap(""))
check("parse_swap: a very long line", None, m.parse_swap("used = " + "1" * 30000 + "M"))

DEVICE = "Mac99,9\nAcme Chip 9000 @ 3.00GHz\n6\n12\n34359738368\n"
DEVICE_PARSED = {"model": "Mac99,9", "cpu": "Acme Chip 9000 @ 3.00GHz", "cores": 6, "threads": 12,
                 "memory_bytes": 34359738368}
check("parse_device: five lines", DEVICE_PARSED, m.parse_device(DEVICE))
check("parse_device: no final line end", DEVICE_PARSED, m.parse_device(DEVICE.rstrip("\n")))
check("parse_device: an empty answer", None, m.parse_device(""))
check("parse_device: nothing at all", None, m.parse_device(None))
check("parse_device: four lines are not guessed at", None, m.parse_device("Mac99,9\n6\n12\n34359738368\n"))
check("parse_device: six lines are not guessed at", None, m.parse_device(DEVICE + "extra\n"))
check("parse_device: zero cores", dict(DEVICE_PARSED, cores=None), m.parse_device(DEVICE.replace("\n6\n", "\n0\n")))
check("parse_device: a negative number", dict(DEVICE_PARSED, threads=None), m.parse_device(DEVICE.replace("\n12\n", "\n-12\n")))
check("parse_device: a number that is not whole", dict(DEVICE_PARSED, cores=None), m.parse_device(DEVICE.replace("\n6\n", "\n6.5\n")))
check("parse_device: a word where a number belongs", dict(DEVICE_PARSED, threads=None),
      m.parse_device(DEVICE.replace("\n12\n", "\nmany\n")))
check("parse_device: a memory figure of twenty digits", dict(DEVICE_PARSED, memory_bytes=None),
      m.parse_device(DEVICE.replace("34359738368", "1" * 20)))
check("parse_device: a text of exactly 100 characters is kept", dict(DEVICE_PARSED, cpu="c" * 100),
      m.parse_device(DEVICE.replace(DEVICE_PARSED["cpu"], "c" * 100)))
check("parse_device: a text of 101 is not", dict(DEVICE_PARSED, cpu=None),
      m.parse_device(DEVICE.replace(DEVICE_PARSED["cpu"], "c" * 101)))
check("parse_device: a very long line", dict(DEVICE_PARSED, model=None),
      m.parse_device(DEVICE.replace("Mac99,9", "m" * 30000)))
check("parse_device: a text that is not ASCII", dict(DEVICE_PARSED, model=None), m.parse_device(DEVICE.replace("Mac99,9", "Café")))
check("parse_device: bytes that are not UTF-8", dict(DEVICE_PARSED, model=None),
      m.parse_device(DEVICE.replace("Mac99,9", b"\xff\xfe".decode("utf-8", "replace"))))
check("parse_device: nothing usable", None, m.parse_device("\n\n\n\n\n"))

GOOD_WIFI = '{"on":true,"rssi":-61,"noise":-90,"rate":433,"phy":5,"channel":44,"band":2,"width":3}'
WIFI_PARSED = {"wifi_rssi": -61, "wifi_noise": -90, "wifi_rate": 433, "wifi_phy": 5, "wifi_band": 2, "wifi_width": 3,
               "wifi_channel": 44}
NO_WIFI = {key: None for key in m.WIFI_KEYS}


def wifi_with(**changes):
    data = json.loads(GOOD_WIFI)
    for key, value in changes.items():
        if isinstance(value, str) and value == "MISSING":
            del data[key]
        else:
            data[key] = value
    return json.dumps(data)


def wifi_expect(**changes):
    return dict(WIFI_PARSED, **changes)


check("parse_wifi_light: a line of the real shape", WIFI_PARSED, m.parse_wifi_light(GOOD_WIFI + "\n"))
check("parse_wifi_light: the seven keys", sorted(m.WIFI_KEYS), sorted(WIFI_PARSED))
for name, text in [("null", "null"), ("an empty answer", ""), ("nothing", None), ("text that is not JSON", "no wifi here"),
                   ("a JSON list", "[1, 2]"), ("a bare number", "5"), ("on false", wifi_with(on=False)),
                   ("on as text", wifi_with(on="true")), ("on missing", wifi_with(on="MISSING")),
                   ("bytes that are not UTF-8", b"\xff\xfe".decode("utf-8", "replace")),
                   ("a very long number", '{"on":true,"rssi":' + "1" * 30000 + "}"),
                   ("nesting too deep", "[" * 5000 + "]" * 5000)]:
    check("parse_wifi_light: " + name + " gives seven nulls", NO_WIFI, m.parse_wifi_light(text))
for name, changes, expected in [
    ("a signal of 0", dict(rssi=0), dict(wifi_rssi=None)),
    ("a signal of -120", dict(rssi=-120), dict(wifi_rssi=-120)),
    ("a signal below -120", dict(rssi=-121), dict(wifi_rssi=None)),
    ("a signal that is not whole", dict(rssi=-60.5), dict(wifi_rssi=None)),
    ("a signal as text", dict(rssi="-61"), dict(wifi_rssi=None)),
    ("a signal as a boolean", dict(rssi=True), dict(wifi_rssi=None)),
    ("a noise of 0", dict(noise=0), dict(wifi_noise=None)),
    ("a noise out of range", dict(noise=-200), dict(wifi_noise=None)),
    ("a noise as a boolean", dict(noise=False), dict(wifi_noise=None)),
    ("a rate of 0", dict(rate=0), dict(wifi_rate=None)),
    ("a negative rate", dict(rate=-5), dict(wifi_rate=None)),
    ("a rate of 100000", dict(rate=100000), dict(wifi_rate=100000)),
    ("a rate above 100000", dict(rate=100001), dict(wifi_rate=None)),
    ("a rate rounded to one decimal", dict(rate=433.26), dict(wifi_rate=433.3)),
    ("a rate that rounds to nothing", dict(rate=0.04), dict(wifi_rate=None)),
    ("a rate as text", dict(rate="433"), dict(wifi_rate=None)),
    ("a rate as a boolean", dict(rate=True), dict(wifi_rate=None)),
    ("a standard of 0", dict(phy=0), dict(wifi_phy=None)),
    ("a standard of 21", dict(phy=21), dict(wifi_phy=None)),
    ("a standard of 20", dict(phy=20), dict(wifi_phy=20)),
    ("a band as text", dict(band="2"), dict(wifi_band=None)),
    ("a band as a boolean", dict(band=True), dict(wifi_band=None)),
    ("a width of 0", dict(width=0), dict(wifi_width=None)),
    ("a channel of 0", dict(channel=0), dict(wifi_channel=None)),
    ("a channel of 233", dict(channel=233), dict(wifi_channel=233)),
    ("a channel of 234", dict(channel=234), dict(wifi_channel=None)),
    ("a channel as text", dict(channel="44"), dict(wifi_channel=None)),
    ("a channel that is null", dict(channel=None), dict(wifi_channel=None)),
    ("a key missing", dict(noise="MISSING"), dict(wifi_noise=None)),
    ("channel, band and width missing", dict(channel="MISSING", band="MISSING", width="MISSING"),
     dict(wifi_channel=None, wifi_band=None, wifi_width=None)),
]:
    check("parse_wifi_light: " + name, wifi_expect(**expected), m.parse_wifi_light(wifi_with(**changes)))
check("parse_wifi_light: NaN is not a number", wifi_expect(wifi_rssi=None),
      m.parse_wifi_light(GOOD_WIFI.replace("-61", "NaN")))
check("parse_wifi_light: infinity is not a number", wifi_expect(wifi_rate=None),
      m.parse_wifi_light(GOOD_WIFI.replace("433", "Infinity")))
script = m.WIFI_SCRIPT.lower()
check("the fixed script asks for no name, address, country or scan", [], [
    word for word in ("ssid", "hardwareaddress", "countrycode", "scan") if word in script])
check("the fixed script keeps its Number() calls", 7, m.WIFI_SCRIPT.count("Number("))
check("the tools are each an absolute path", ("/usr/sbin/sysctl", "/usr/bin/pmset", "/usr/bin/osascript"),
      (m.SYSCTL, m.PMSET, m.OSASCRIPT))
check("the limits are 2 seconds and 20,000 bytes, and six calls fit in a round's 14 seconds", (2, 20000, True),
      (m.TOOL_TIMEOUT_S, m.TOOL_MAX_BYTES, 6 * m.TOOL_TIMEOUT_S < 14))


def tool(name, body):
    path = stubs + "/" + name
    with open(path, "w") as out:
        out.write("#!/bin/sh\n" + body + "\n")
    os.chmod(path, 0o755)
    return path


check("run_tool: what a tool prints", "hello\n", m.run_tool([tool("tool-ok", "echo hello")]))
check("run_tool: a tool that is missing", None, m.run_tool([stubs + "/tool-not-there"]))
check("run_tool: a tool that exits non-zero, whatever it printed", None, m.run_tool([tool("tool-fails", "echo hello; exit 1")]))
check("run_tool: exactly the limit is kept", 20000, len(m.run_tool([tool("tool-limit", "exec head -c 20000 /dev/zero")]) or ""))
check("run_tool: one byte over the limit", None, m.run_tool([tool("tool-over", "exec head -c 20001 /dev/zero")]))
began = time.monotonic()
check("run_tool: a tool that never stops printing", None, m.run_tool([tool("tool-endless", "exec yes")]))
check("run_tool: and is stopped at once", True, time.monotonic() - began < 2)
real_timeout = m.TOOL_TIMEOUT_S
m.TOOL_TIMEOUT_S = 0.5
began = time.monotonic()
try:
    slow = m.run_tool([tool("tool-slow", "exec sleep 30")])
    stalled = m.run_tool([tool("tool-stalled", "echo started; exec sleep 30")])
finally:
    m.TOOL_TIMEOUT_S = real_timeout
check("run_tool: a tool that takes longer than its time", (None, None), (slow, stalled))
check("run_tool: each was stopped after its time, not waited for", True, time.monotonic() - began < 3)
check("run_tool: bytes that are not UTF-8 come back replaced", "��x\n",
      m.run_tool([tool("tool-bytes", "printf '\\377\\376x\\n'")]))
check("run_tool: it is no shell: a metacharacter in the path is only a path", None, m.run_tool([stubs + "/a;echo hi"]))

TOOLS = tempfile.mkdtemp(dir=stubs)
for name, text in [("batt", BATT_ON), ("therm", THERM % "75"), ("g", PM_G % "1"), ("device", DEVICE),
                   ("load", "{ 1.50 1.60 1.70 }\n"), ("swap", SWAP % "512.50M"), ("wifi", GOOD_WIFI + "\n")]:
    with open(TOOLS + "/" + name, "w") as out:
        out.write(text)
PMSET_BODY = ('case "$*" in\n "-g batt") cat %s/batt;;\n "-g therm") cat %s/therm;;\n "-g") cat %s/g;;\n *) exit 3;;\nesac'
              % (TOOLS, TOOLS, TOOLS))
SYSCTL_BODY = ('case "$*" in\n "-n vm.loadavg") cat %s/load;;\n "-n vm.swapusage") cat %s/swap;;\n'
               ' "-n hw.model machdep.cpu.brand_string hw.physicalcpu hw.logicalcpu hw.memsize") cat %s/device;;\n'
               ' *) exit 3;;\nesac' % (TOOLS, TOOLS, TOOLS))
OSASCRIPT_BODY = 'printf "%%s\\n" "$@" > %s/osascript-called\ncat %s/wifi' % (TOOLS, TOOLS)
GOOD_TOOLS = {"PMSET": tool("stand-in-pmset", PMSET_BODY), "SYSCTL": tool("stand-in-sysctl", SYSCTL_BODY),
              "OSASCRIPT": tool("stand-in-osascript", OSASCRIPT_BODY)}
LAPTOP = dict(power="battery", battery=64, charge="discharging", low_power=1, cpu_limit=75, load=1.5, swap_mb=512.5,
              **WIFI_PARSED)


def with_tools(overrides, call):
    saved = {key: getattr(m, key) for key in overrides}
    for key, value in overrides.items():
        setattr(m, key, value)
    try:
        return call()
    finally:
        for key, value in saved.items():
            setattr(m, key, value)


def called():
    return os.path.exists(TOOLS + "/osascript-called")


check("read_laptop: every field, from stand-in tools", LAPTOP, with_tools(GOOD_TOOLS, m.read_laptop))
with open(TOOLS + "/osascript-called") as marked:
    check("read_laptop: the fixed script went to osascript as one argument", "-l\nJavaScript\n-e\n" + m.WIFI_SCRIPT + "\n",
          marked.read())
os.remove(TOOLS + "/osascript-called")
check("read_laptop: with no Wi-Fi the seven fields are null", dict(LAPTOP, **NO_WIFI),
      with_tools(GOOD_TOOLS, lambda: m.read_laptop(False)))
check("read_laptop: and osascript was not called", False, called())
check("read_device: five lines from a stand-in", DEVICE_PARSED, with_tools(GOOD_TOOLS, m.read_device))
missing_all = {"PMSET": stubs + "/nope-1", "SYSCTL": stubs + "/nope-2", "OSASCRIPT": stubs + "/nope-3"}
check("read_laptop: no tool at all (not a Mac) is None", None, with_tools(missing_all, m.read_laptop))
check("read_device: no tool at all is None", None, with_tools(missing_all, m.read_device))
for broken, what, nulls in [
    ("PMSET", "pmset", ["power", "battery", "charge", "low_power", "cpu_limit"]),
    ("SYSCTL", "sysctl", ["load", "swap_mb"]),
    ("OSASCRIPT", "osascript", m.WIFI_KEYS),
]:
    for how, body in [("is missing", None), ("exits non-zero", "echo garbage; exit 1"), ("says something unexpected", "echo what"),
                      ("prints more than the limit", "exec head -c 30000 /dev/zero")]:
        path = stubs + "/nope-4" if body is None else tool("broken-" + what, body)
        got = with_tools(dict(GOOD_TOOLS, **{broken: path}), m.read_laptop)
        check("read_laptop: %s %s: only its fields are null" % (what, how), dict(LAPTOP, **{k: None for k in nulls}), got)
m.TOOL_TIMEOUT_S = 0.5
began = time.monotonic()
try:
    got = with_tools(dict(GOOD_TOOLS, SYSCTL=tool("slow-sysctl", "exec sleep 30")), m.read_laptop)
finally:
    m.TOOL_TIMEOUT_S = real_timeout
check("read_laptop: a sysctl that takes too long: its fields are null, the others there", dict(LAPTOP, load=None, swap_mb=None), got)
check("read_laptop: it took two waits of the time, not more", True, time.monotonic() - began < 3)


def with_reader(reader):
    logger = m.Logger(["http://a.test/api/jsonp/"], None, False, laptop=reader)
    return with_fetch(lambda url, timeout, insecure=False, max_size=None: dict(GOOD), lambda: logger.round(1))


def exploding():
    raise ValueError("boom")


record = with_reader(exploding)
check("a laptop reader that fails does not lose the round's feed", (sorted(m.PARTS), False),
      (sorted(record.get("feed", {})), "laptop" in record))
record = with_reader(lambda: {"power": "ac"})
check("a laptop reader's answer is the round's laptop", ({"power": "ac"}, sorted(m.PARTS)),
      (record.get("laptop"), sorted(record["feed"])))
check("a reader with nothing to say leaves the key out", False, "laptop" in with_reader(lambda: None))
real_wait = m.SIDE_WAIT_S
m.SIDE_WAIT_S = 0.2
began = time.monotonic()
try:
    record = with_reader(lambda: time.sleep(2) or {"power": "ac"})
finally:
    m.SIDE_WAIT_S = real_wait
check("a late laptop reader neither holds the round up nor leaves a laptop key, and the feed is kept",
      (True, sorted(m.PARTS), False), (time.monotonic() - began < 1.5, sorted(record.get("feed", {})), "laptop" in record))
check("no reader, no key", False, "laptop" in with_fetch(
    lambda url, timeout, insecure=False, max_size=None: dict(GOOD),
    lambda: m.Logger(["http://a.test/api/jsonp/"], None, False).round(1)))

for name, answer, expected in [
    ("f", "f\n", "first"), ("F", "F\n", "first"), ("first", "first\n", "first"), ("First with spaces", "  First \n", "first"),
    ("s", "s\n", "standard"), ("standard", "standard\n", "standard"), ("an empty answer (Return)", "\n", "standard"),
    ("something else", "x\n", "standard"), ("an empty text", "", "standard"),
]:
    asked = []
    got = m.wants_class(None, True, lambda question, answer=answer, **more: asked.append((question, more)) or answer)
    check("wants_class: " + name, (expected, "answer", [(m.CLASS_QUESTION, {"unanswered": m.NO_CLASS_NOTE})]),
          (got[0], got[1], asked))
check("wants_class: the question", "Standard or first class? [S/f] ", m.CLASS_QUESTION)
check("wants_class: no answer in time is nobody saying", (None, None), m.wants_class(None, True, lambda question, **more: None))


def must_not_ask(question, **more):
    raise AssertionError("asked")


check("wants_class: no terminal is nobody saying, and nothing is asked", (None, None), m.wants_class(None, False, must_not_ask))
for option in ("standard", "first"):
    check("wants_class: --class " + option + " asks nothing", (option, "option"), m.wants_class(option, True, must_not_ask))
    check("wants_class: --class " + option + " beats no terminal", (option, "option"), m.wants_class(option, False, must_not_ask))


def read_note(note):
    printed = io.StringIO()
    with contextlib.redirect_stdout(printed):
        answer = m.read_answer(m.CLASS_QUESTION, 1, io.StringIO("f\n"), lambda r, w, x, t: ([], [], []), **note)
    return answer, printed.getvalue()


check("read_answer: the class question's own note", (None, m.CLASS_QUESTION + "\nNo answer: the class is not recorded.\n"),
      read_note(dict(unanswered=m.NO_CLASS_NOTE)))
check("read_answer: the class note is the default", (None, m.CLASS_QUESTION + "\nNo answer: the class is not recorded.\n"),
      read_note({}))


def both(option, answers):
    """Asks the way main() does: the class question, with the one allowance."""
    clock["now"] = 0.0
    given, asked = [], []

    def reader(question, timeout, **more):
        given.append(timeout)
        asked.append(question)
        spent, text = answers[len(given) - 1]
        clock["now"] += spent
        return text

    ask = m.limited_asker(60, lambda: clock["now"], reader)
    return m.wants_class(option, True, ask), given, asked


picked, given, asked = both(None, [(30, "f")])
check("the class is asked with the whole allowance", (("first", "answer"), [60], [m.CLASS_QUESTION]), (picked, given, asked))
picked, given, asked = both("first", [])
check("with --class nothing is asked", (("first", "option"), []), (picked, given))


ROUTE_TEXT = """   route to: default
destination: default
       mask: default
    gateway: 192.168.1.1
  interface: en0
      flags: <UP,GATEWAY,DONE,STATIC,PRIVATE>
"""
NETSTAT_TEXT = """Name       Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll
lo0       16384 <Link#1>                            5000     0       6000     5000     0       6000     0
awdl0     1500  <Link#12>   2e:11:22:33:44:55        100     0        777       90     0        666     0
en0       1500  <Link#14>   a4:83:e7:00:00:01    1234567     0  987654321   234567     0  123456789     0
en0       1500  fe80::%en0/64 fe80::1c2b:3d4e:5f60:7182%en0 1234000 - 111111111 234000 - 99999999 -
en0       1500  192.168.1     192.168.1.20       1234500     -  555555555   234500     -  123456000     -
utun3     1380  <Link#20>                            100     0       5555       90     0       4444     0
"""
check("default interface: read from the route", "en0", m.parse_default_interface(ROUTE_TEXT))
check("default interface: no route is None", None, m.parse_default_interface("route: not in table\n"))
check("default interface: unreadable is None", None, m.parse_default_interface(None))
check("default interface: an odd name is refused", None, m.parse_default_interface("  interface: en0;rm\n"))
check("received bytes: the Link row, not the IPv4 or IPv6 address rows, and after other interfaces", 987654321,
      m.parse_received_bytes(NETSTAT_TEXT, "en0"))
check("received bytes: a Link row without an address", 5555, m.parse_received_bytes(NETSTAT_TEXT, "utun3"))
check("received bytes: an interface that is not there", None, m.parse_received_bytes(NETSTAT_TEXT, "en9"))
check("received bytes: address rows alone are not the Link row", None,
      m.parse_received_bytes("en0 1500 192.168.1 192.168.1.20 1 - 555 1 - 2 -\n", "en0"))
check("received bytes: no text", None, m.parse_received_bytes(None, "en0"))
check("received bytes: no interface", None, m.parse_received_bytes(NETSTAT_TEXT, None))
check("received bytes: a non-number column", None, m.parse_received_bytes("en0 1 <Link#1> 3 4 5 x 7 8 9 10\n", "en0"))


CAPS = []  # the output cap each faked run_tool call was given


def with_tools(texts, play):
    """Runs play with run_tool giving the text for route and for netstat; returns what it gave and the commands."""
    commands = []

    def fake(command, max_bytes=None):
        commands.append(command)
        CAPS.append(max_bytes)
        return texts.get(command[0])

    real = m.run_tool
    m.run_tool = fake
    try:
        return play(), commands
    finally:
        m.run_tool = real


got, commands = with_tools({m.ROUTE: ROUTE_TEXT, m.NETSTAT: NETSTAT_TEXT}, m.read_received_bytes)
check("read_received_bytes: the interface and its Link row bytes", ("en0", 987654321), got)
check("read_received_bytes: route, then netstat for that interface",
      [[m.ROUTE, "-n", "get", "default"], [m.NETSTAT, "-ibn", "-I", "en0"]], commands)
check("read_received_bytes: no route", (None, None), with_tools({m.NETSTAT: NETSTAT_TEXT}, m.read_received_bytes)[0])
check("read_received_bytes: no netstat keeps the interface", ("en0", None),
      with_tools({m.ROUTE: ROUTE_TEXT}, m.read_received_bytes)[0])


def adaptive(readings, own=0, seconds=30, settled=False):
    """Runs rounds against a fake counter and clock: each reading is (interface, bytes received so far). Returns, for
    each round, (sampled, link_busy, rx_bytes); a sample receives `own` bytes. The start counts as busy for STICKY_S:
    `settled` lets that pass after the first round."""
    clock = {"now": 0.0}
    feed = iter(readings)
    logger = m.Logger(["http://a.test/api/jsonp/"], None, False, speed_site="http://site.test",
                      read_rx=lambda: next(feed), clock=lambda: clock["now"])
    results = []
    for _ in readings:
        record = {}
        due = logger.speed_due(record)
        if due:
            logger.own_bytes += own  # what take_speed_sample adds from the sample it took
        results.append((due, record.get("link_busy"), record.get("rx_bytes")))
        clock["now"] += seconds + (m.STICKY_S if settled and not results[1:] else 0)
    return results


def en0(*counts):
    return [("en0", c) for c in counts]


check("adaptive: the first round only sets the baseline", [(False, None, None)], adaptive(en0(1000)))
check("adaptive: quiet rounds sample every round after it", [(False, None, None), (True, False, 0), (True, False, 100)],
      adaptive(en0(0, 0, 100), settled=True))
check("adaptive: from the start the link counts as busy: sparse for 600 s even when quiet",
      [i in (4, 8, 12, 16, 20, 21, 22) for i in range(23)], [r[0] for r in adaptive(en0(*([0] * 23)))])
# Rounds are 30 s apart; `settled` puts round 2 at 630 s, past the start's 600 s of sparse sampling.
busy = adaptive(en0(0, 0, 5000000, 10000000, 15000000, 20000000, 25000000), settled=True)
check("adaptive: busy samples once 120 s after the last sample, not before", [False, True, False, False, False, True, False],
      [r[0] for r in busy])
check("adaptive: the busy sample says so and how much", (True, True, 5000000), busy[5])
# A busy round mid-run (round 3, at 660 s), then quiet: sparse until 600 s after it (1260 s, round 23), then every round.
sticky = adaptive(en0(0, 0, 5000000, *([5000000] * 22)), settled=True)
check("adaptive: after a busy round a quiet one stays sparse for 600 s, then every round",
      [i in (1, 5, 9, 13, 17, 21) or i >= 22 for i in range(25)], [r[0] for r in sticky])
check("adaptive: a quiet round 300 s after a busy one is still sparse", False, sticky[12][0])
check("adaptive: every round resumes exactly 600 s after the busy one (30 s after a sample)", (True, True),
      (sticky[22][0], sticky[23][0]))
check("adaptive: a sparse sample on a quiet round says it was quiet", (True, False, 0), sticky[5])
check("adaptive: an unreadable counter is sparse, not every round",
      [i in (4, 8) for i in range(9)], [r[0] for r in adaptive([(None, None)] * 9)])
check("adaptive: an interface with no bytes is sparse too",
      [i in (4, 8) for i in range(9)], [r[0] for r in adaptive([("en0", None)] * 9)])
check("adaptive: one failed read costs one round, the next has a delta over both",
      [(False, None, None), (True, False, 100), (False, None, None), (True, False, 100)],
      adaptive([("en0", 0), ("en0", 100), (None, None), ("en0", 200)], settled=True))
check("adaptive: another interface is a new baseline, with no decision",
      [(False, None, None), (True, False, 10), (False, None, None), (True, False, 1)],
      adaptive([("en0", 0), ("en0", 10), ("en1", 999999999), ("en1", 1000000000)], settled=True))
check("adaptive: a counter that went down is a new baseline too",
      [(False, None, None), (False, None, None), (True, False, 50)], adaptive(en0(9000000, 100, 150), settled=True))
check("adaptive: our own sample's bytes are not busy", [(False, None, None), (True, False, 1000), (True, False, 5000)],
      adaptive(en0(0, 1000, 1000 + 262144 + 5000), own=262144, settled=True))
check("adaptive: the player's bytes on top of ours still count (busy: no sample within 120 s)",
      [(False, None, None), (True, False, 1000), (False, None, None)],
      adaptive(en0(0, 1000, 1000 + 262144 + 200000), own=262144, settled=True))
check("adaptive: our samples' bytes are kept across an unreadable round",
      [(False, None, None), (True, False, 1000), (False, None, None), (True, False, 3000)],
      adaptive([("en0", 0), ("en0", 1000), (None, None), ("en0", 1000 + 262144 + 3000)], own=262144, settled=True))
check("adaptive: exactly the busy line is still quiet", (True, False, m.BUSY_BYTES), adaptive(en0(0, 0, m.BUSY_BYTES), settled=True)[2])
check("adaptive: one byte over is busy, so no sample within 120 s", False, adaptive(en0(0, 0, m.BUSY_BYTES + 1), settled=True)[2][0])


def raising_counter():
    raise OSError("gone")


logger = m.Logger(["http://a.test/api/jsonp/"], None, False, speed_site="http://site.test", read_rx=raising_counter)
check("adaptive: a counter that raises is an unreadable one (sparse)", (False, None), (logger.speed_due({}), logger.rx_before))


def never_read():
    raise AssertionError("the counter was read")


logger = m.Logger(["http://a.test/api/jsonp/"], None, False, speed_site="http://site.test", read_rx=never_read,
                  quiet_always=True)
record = {}
check("quiet_always: sampled every round, nothing read, nothing noted but nulls",
      (True, True, {"link_busy": None, "rx_bytes": None, "traffic_from": None}), (logger.speed_due(record), logger.speed_due({}), record))

# The real path: Logger.round with a fake counter, the page's script found, and a sample that receives 256 KB.
GOOD_SAMPLE = {"bytes": 262144, "ms": 100, "first_byte_ms": 10, "kbps": 20000}
counter = iter([("en0", 0), ("en0", 1000), ("en0", 1000 + 262144 + 5000)])
tick = {"now": 0.0}
round_logger = m.Logger(["http://a.test/api/jsonp/"], None, False, speed_site="http://site.test",
                        read_rx=lambda: next(counter), clock=lambda: tick["now"])
round_logger.script_url = "http://site.test/assets/a.js"
round_logger.speed_from_logged = True
real_sample = m.sample_speed
m.sample_speed = lambda url, timeout: dict(GOOD_SAMPLE)
rounds = []
try:
    for n in (1, 2, 3):
        rounds.append(with_fetch(lambda url, timeout, insecure=False, max_size=None: dict(GOOD),
                                 lambda n=n: round_logger.round(n)))
        tick["now"] += 30 + (m.STICKY_S if n == 1 else 0)
finally:
    m.sample_speed = real_sample
check("Logger.round: round 1 only reads the counter", False, "speed" in rounds[0])
check("Logger.round: round 2 samples on a quiet link", (GOOD_SAMPLE, False, 1000),
      (rounds[1].get("speed"), rounds[1].get("link_busy"), rounds[1].get("rx_bytes")))
check("Logger.round: round 3's rx_bytes is the counter's delta less the sample's bytes", (GOOD_SAMPLE, False, 5000),
      (rounds[2].get("speed"), rounds[2].get("link_busy"), rounds[2].get("rx_bytes")))
check("Logger.round: the sample's bytes are noted from the sample", GOOD_SAMPLE["bytes"], round_logger.own_bytes)


def run_main(extra, overrides=None):
    """Runs main() against the stand-in feed and the given stand-in tools, with an empty HOME. Returns the log's
    records and its raw text. The real Wi-Fi profiler is never called."""
    home = tempfile.mkdtemp(dir=stubs)
    overrides = dict({"wifi_link": lambda: None}, **(overrides or {}))
    saved_module = {key: getattr(m, key) for key in overrides}
    saved = (sys.argv, os.environ.get("HOME"), {n: signal.getsignal(getattr(signal, n)) for n in ("SIGINT", "SIGTERM", "SIGHUP")})
    sys.argv = ["train-feed-logger.py", "--no-awake", "--probe", "off", "--rounds", "1", "--timeout", "3"] + ([] if "--speed-site" in extra else ["--no-speed"]) + [
                "--base", "http://127.0.0.1:%s/api/jsonp/" % FEED_PORT] + extra
    os.environ["HOME"] = home
    for key, value in overrides.items():
        setattr(m, key, value)
    try:
        with contextlib.redirect_stdout(io.StringIO()):
            m.main()
    finally:
        for key, value in saved_module.items():
            setattr(m, key, value)
        sys.argv = saved[0]
        os.environ["HOME"] = saved[1] if saved[1] is not None else ""
        for n, handler in saved[2].items():
            signal.signal(getattr(signal, n), handler)
    folder = home + "/train-feed-logger/logs"
    with open(folder + "/" + os.listdir(folder)[0]) as log:
        raw = log.read()
    shutil.rmtree(home)
    return [json.loads(x) for x in raw.splitlines()], raw


records, raw = run_main([], GOOD_TOOLS)
check("a whole run: version 3 in the start line", 3, records[0]["version"])
check("a whole run: the start line has the device", DEVICE_PARSED, records[0]["device"])
check("a whole run: the round has the laptop, the Wi-Fi fields too", LAPTOP, records[1]["laptop"])
check("a whole run: and the feed", True, "position" in records[1]["feed"])
check("a whole run: the battery's id is nowhere in the log", (False, False, False),
      ("1234567" in raw, "InternalBattery" in raw, "Battery Power" in raw))
check("a whole run: no terminal, so the class is not said", (None, None),
      (records[0]["travel_class"], records[0]["travel_class_from"]))
os.remove(TOOLS + "/osascript-called")
records, raw = run_main(["--no-wifi"], GOOD_TOOLS)
check("a run with --no-wifi: the laptop has the other fields and seven nulls", dict(LAPTOP, **NO_WIFI), records[1]["laptop"])
check("a run with --no-wifi: osascript was not called", False, called())
records, raw = run_main(["--no-laptop"], GOOD_TOOLS)
check("a run with --no-laptop: no device in the start line, no laptop in the round", (False, False),
      ("device" in records[0], "laptop" in records[1]))
check("a run with --no-laptop: osascript was not called", False, called())
records, raw = run_main([], missing_all)
check("a run with no tools: the device is null, the round has no laptop and still its feed", (None, False, True),
      (records[0]["device"], "laptop" in records[1], "position" in records[1]["feed"]))
for option in ("standard", "first"):
    records, raw = run_main(["--class", option], GOOD_TOOLS)
    check("a run with --class %s: both keys in the start line" % option, (option, "option"),
          (records[0]["travel_class"], records[0]["travel_class_from"]))


def counter_tools(readings, boom=False):
    feed = iter(readings)

    def read():
        if boom:
            raise AssertionError("the counter was read")
        return next(feed)

    return dict(GOOD_TOOLS, read_received_bytes=read, STICKY_S=0,  # the start's 600 s of sparse sampling, not waited for
                find_script=lambda url, timeout: ("http://s.test/a.js", None),
                sample_speed=lambda url, timeout: {"bytes": 262144, "ms": 1, "first_byte_ms": 1, "kbps": 9})


speed_args = ["--speed-site", "http://s.test", "--rounds", "3", "--interval", "1"]
records, raw = run_main(speed_args, counter_tools([("en0", 0), ("en0", 100), ("en0", 100 + 262144 + 7)]))
check("a run with a counter: adaptive in the start line, no sample in round 1, quiet samples after",
      ("adaptive", "http://s.test", [False, True, True], [None, False, False], [None, 100, 7]),
      (records[0]["speed_mode"], records[0]["speed_site"], ["speed" in r for r in records[1:4]],
       [r.get("link_busy") for r in records[1:4]], [r.get("rx_bytes") for r in records[1:4]]))
records, raw = run_main(speed_args + ["--no-traffic-read"], counter_tools([], boom=True))
check("a run with --no-traffic-read: the counter is never read and every round is sampled", [True, True, True],
      ["speed" in r for r in records[1:4]])
records, raw = run_main(["--no-speed", "--speed-site", "http://s.test"], counter_tools([], boom=True))
check("a run with --no-speed: mode off, no site, no sample, the counter never read",
      ("off", None, False), (records[0]["speed_mode"], records[0]["speed_site"], "speed" in records[1]))

# The traffic with the speed site's server: nettop's rows, read per connection (documentation addresses only).
SITE4, SITE6 = "198.51.100.7", "2001:db8::7"
SITE_ADDRESSES = {SITE4, SITE6}
C4 = "tcp4 192.0.2.10:51578<->198.51.100.7:443"
C4B = "tcp4 192.0.2.10:51600<->198.51.100.7:443"
C6 = "tcp6 2001:db8:1::10.49153<->2001:db8::7.443"
Q4 = "udp4 192.0.2.10:55000<->198.51.100.7:443"
Q6 = "udp6 2001:db8:1::10.55001<->2001:db8::7.443"
NETTOP_TEXT = ",bytes_in,\n" + "\n".join([
    "Google Chrome H.812,3000000,", C4 + ",1000000,", C6 + ",2000000,",
    "tcp4 192.0.2.10:51999<->198.51.100.99:443,777,",
    "tcp6 fe80::1%en0.60775<->fe80::2%en0.62078,2407,",
    "tcp4 *:7000<->*:*,,",
    "curl.321,500,", "tcp4 192.0.2.10:52000<->198.51.100.7:443,500,",
    "tcp6 2001:db8:1::10.49200<->::ffff:198.51.100.7.443,300,",
    "tcp6 2001:db8:1::10.49201<->2001:db8:0:0:0:0:0:7.443,200,",
    "tcp6 2001:db8:1::10.49202<->2001:db8::9.443,900,", ""])
check("site connections: only the site's connections, v4 and v6, with their bytes (mapped and long forms match)",
      {C4: 1000000, C6: 2000000, "tcp4 192.0.2.10:52000<->198.51.100.7:443": 500,
       "tcp6 2001:db8:1::10.49200<->::ffff:198.51.100.7.443": 300,
       "tcp6 2001:db8:1::10.49201<->2001:db8:0:0:0:0:0:7.443": 200},
      m.parse_site_connections(NETTOP_TEXT, SITE_ADDRESSES))
check("site connections: a text that is not nettop's", None, m.parse_site_connections("garbage\n" + C4 + ",5,", SITE_ADDRESSES))
check("site connections: no text", None, m.parse_site_connections(None, SITE_ADDRESSES))
check("site connections: no addresses", None, m.parse_site_connections(NETTOP_TEXT, set()))
check("site connections: nothing to the site is an empty reading, not an unreadable one", {},
      m.parse_site_connections(",bytes_in,\nsafari.9,5,\n", SITE_ADDRESSES))
check("remote address: an IPv6 zone is dropped", "fe80::2", m.remote_address("tcp6 fe80::1%en0.60775<->fe80::2%en0.62078"))
check("remote address: not a connection", None, m.remote_address("Google Chrome H.812"))
check("remote address: a name instead of an address", None, m.remote_address("tcp4 192.0.2.10:1<->example.test:443"))


def site_reader(texts, resolves, times=None):
    """A SiteTraffic over fake lookups (each call takes the next answer) and fake nettop text."""
    asked, commands = [], []
    clock = {"now": 0.0}

    def resolve(host):
        asked.append(host)
        return resolves[min(len(asked), len(resolves)) - 1]

    reader = m.SiteTraffic("site.test", resolve, lambda: clock["now"])
    return reader, asked, commands, clock


reader, asked, commands, clock = site_reader(None, [{SITE4, SITE6}, set()])
got, commands = with_tools({m.NETTOP: NETTOP_TEXT}, reader.read)
check("SiteTraffic: reads nettop for tcp and udp bytes_in, by its absolute path, with its own output cap",
      ([m.NETTOP, "-L", "1", "-x", "-n", "-J", "bytes_in"], 5, ["site.test"], m.NETTOP_MAX_BYTES),
      (commands[0], len(got), asked, CAPS[-1]))
with_tools({m.NETTOP: NETTOP_TEXT}, reader.read)
check("SiteTraffic: the host is not looked up again within 300 s", ["site.test"], asked)
clock["now"] = m.RESOLVE_EVERY_S
got, _ = with_tools({m.NETTOP: NETTOP_TEXT}, reader.read)
check("SiteTraffic: a lookup that fails later keeps the addresses already known", (2, 5), (len(asked), len(got)))
reader, asked, commands, clock = site_reader(None, [set()])
check("SiteTraffic: a lookup that fails with no address known is unreadable", None,
      with_tools({m.NETTOP: NETTOP_TEXT}, reader.read)[0])
reader, asked, commands, clock = site_reader(None, [{SITE4}])
check("SiteTraffic: nettop missing is unreadable", None, with_tools({}, reader.read)[0])
check("SiteTraffic: nettop output that is not nettop's is unreadable", None,
      with_tools({m.NETTOP: "usage: nettop\n"}, reader.read)[0])


def by_site(sites, rx=None, own=0, seconds=30, settled=True, unattr=False):
    """Like adaptive, with a fake reading of the site's connections ({name: bytes} or None) and of the interface
    counter: each round is (sampled, link_busy, rx_bytes, traffic_from)."""
    clock = {"now": 0.0}
    site_feed, rx_feed = iter(sites), iter(rx or [("en0", 0)] * len(sites))
    logger = m.Logger(["http://a.test/api/jsonp/"], None, False, speed_site="http://site.test",
                      read_rx=lambda: next(rx_feed), clock=lambda: clock["now"], read_site=lambda: next(site_feed))
    results = []
    for _ in sites:
        record = {}
        due = logger.speed_due(record)
        results.append((due, record.get("link_busy"), record.get("rx_bytes"), record.get("traffic_from"))
                       + ((record.get("rx_unattributed"),) if unattr else ()))
        clock["now"] += seconds + (m.STICKY_S if settled and not results[1:] else 0)
    return results


check("by site: the first round only sets the baseline", [(False, None, None, None)], by_site([{C4: 5}]))
check("by site: the film's bytes over the threshold are busy, from the site",
      [(False, None, None, None), (True, True, 5000000, "site")], by_site([{C4: 0}, {C4: 5000000}]))
check("by site: heavy traffic on the interface that is not the site's is quiet",
      [(False, None, None, None), (True, False, 0, "site"), (True, False, 0, "site")],
      by_site([{C4: 0}, {C4: 0}, {C4: 0}], rx=[("en0", 0), ("en0", 90000000), ("en0", 190000000)]))
check("by site: the bytes of a connection are summed over both address families",
      (True, True, 150000), by_site([{C4: 0, C6: 0}, {C4: 75000, C6: 75000}])[1][:3])
check("by site: exactly the threshold is quiet, one byte over is busy", (False, True),
      (by_site([{C4: 0}, {C4: m.BUSY_BYTES}])[1][1], by_site([{C4: 0}, {C4: m.BUSY_BYTES + 1}])[1][1]))
check("by site: a connection that closed between rounds adds nothing, and a new one counts all it has received",
      [(False, None, None, None), (True, False, 0, "site"), (True, True, 200000, "site")],
      by_site([{C4: 9000000}, {}, {C4B: 200000}], seconds=130))
check("by site: a connection that went back in bytes (the name was reused) counts as new",
      (True, True, 150000), by_site([{C4: 9000000}, {C4: 150000}])[1][:3])
check("by site: sticky as before, quiet for 600 s after a busy round keeps it sparse",
      [False, True, False, False, False, True, False, False],
      [r[0] for r in by_site([{C4: 0}, {C4: 0}, {C4: 5000000}, {C4: 5000000}, {C4: 5000000}, {C4: 5000000},
                              {C4: 5000000}, {C4: 5000000}])])
check("by site: unreadable falls back to the interface, and says so",
      [(False, None, None, None), (True, False, 100, "interface"), (True, True, 5000000, "interface")],
      by_site([None, None, None], rx=[("en0", 0), ("en0", 100), ("en0", 5000100)], seconds=130))
check("by site: neither readable is sparse, with no source", [False, True, False, False, False],
      [r[0] for r in by_site([None] * 5, rx=[(None, None)] * 5)])
check("by site: neither readable says nothing about the traffic", (None, None, None),
      by_site([None] * 5, rx=[(None, None)] * 5)[1][1:])
check("by site: after a failure the site's first good reading is only a baseline, whatever grew meanwhile",
      [(False, None, None, None), (True, False, 0, "site"), (True, False, 0, "interface"), (False, None, None, None),
       (True, True, 200000, "site")],
      by_site([{C4: 0}, {C4: 0}, None, {C4: 5000000}, {C4: 5200000}], rx=[("en0", 0)] * 5, seconds=130))
check("by site: a reading with only a UDP (QUIC) connection to the site is busy, from the site",
      [(False, None, None, None), (True, True, 5000000, "site")],
      by_site([{Q4: 0}, {Q4: 5000000}], seconds=130))
check("by site: the same film over QUIC and TCP at once adds up", (True, True, 150000),
      by_site([{C4: 0, Q6: 0}, {C4: 75000, Q6: 75000}])[1][:3])


def raising_site():
    raise OSError("gone")


logger = m.Logger(["http://a.test/api/jsonp/"], None, False, speed_site="http://site.test",
                  read_rx=lambda: ("en0", 0), read_site=raising_site)
check("by site: a reader that raises is an unreadable one", (False, None), logger.site_delta())

# Our own sample's connection to the site is part of the baseline: read again after the sample.
AFTER = {C4: 4000000, C4B: 270000}
readings = iter([{C4: 4000000}, {C4: 4000000}, AFTER, AFTER, AFTER])
tick = {"now": 0.0}
own_logger = m.Logger(["http://a.test/api/jsonp/"], None, False, speed_site="http://site.test",
                      read_rx=lambda: ("en0", 0), clock=lambda: tick["now"], read_site=lambda: next(readings))
own_logger.script_url = "http://site.test/assets/a.js"
own_logger.speed_from_logged = True
m.sample_speed = lambda url, timeout: dict(GOOD_SAMPLE)
own_rounds = []
try:
    for n in (1, 2, 3):
        own_rounds.append(with_fetch(lambda url, timeout, insecure=False, max_size=None: dict(GOOD),
                                     lambda n=n: own_logger.round(n)))
        tick["now"] += 30 + (m.STICKY_S if n == 1 else 0)
finally:
    m.sample_speed = real_sample
check("by site: round 2 reads the film's connection as quiet and samples, from the site",
      (GOOD_SAMPLE, False, 0, "site"),
      (own_rounds[1].get("speed"), own_rounds[1].get("link_busy"), own_rounds[1].get("rx_bytes"),
       own_rounds[1].get("traffic_from")))
check("by site: the sample's own connection is in the baseline, so it is not counted next round",
      (GOOD_SAMPLE, False, 0, "site"),
      (own_rounds[2].get("speed"), own_rounds[2].get("link_busy"), own_rounds[2].get("rx_bytes"),
       own_rounds[2].get("traffic_from")))
W4, W6 = "udp4 *:55300<->*:*", "udp6 *.55301<->*.*"
QUIC_TEXT = ",bytes_in,\n" + "\n".join([
    "Google Chrome H.812,10000,", Q4 + ",4000,", Q6 + ",6000,", W4 + ",70000,", W4 + ",30000,", W6 + ",20000,",
    "udp4 *:5353<->*:*,99999,", "tcp4 *:7000<->*:*,5,", "udp4 192.0.2.10:55002<->198.51.100.99:443,77,",
    "mDNSResponder.55,500000,", "udp4 *:5353<->*:*,400000,", W4 + ",300000,",
    "netbiosd.77,5,", "udp6 *.137<->*.*,300000,",
    "Chromium.9,10,", W4 + ",11,", "Google Chrome for Testing.8,9,", W6 + ",12,",
    "Safari.5,9,", W4 + ",12,", ""])
check("site connections: UDP rows to the site count, and Chrome's UDP sockets with no remote (QUIC may be on them), "
      "each identical row told apart; mDNS, other processes' sockets, port 5353, connected UDP to other hosts and TCP "
      "with no remote do not",
      {Q4: 4000, Q6: 6000, W4 + " @Google Chrome H.812#0": 70000, W4 + " @Google Chrome H.812#1": 30000,
       W6 + " @Google Chrome H.812#0": 20000, W4 + " @Chromium.9#0": 11,
       W6 + " @Google Chrome for Testing.8#0": 12},
      m.parse_site_connections(QUIC_TEXT, SITE_ADDRESSES))
SECOND = ",bytes_in,\nGoogle Chrome H.812,1,\n" + W4 + ",70000,\nGoogle Chrome H.813,1,\n" + W4 + ",70000,\n"
check("site connections: the same row in two Chrome processes is two sockets", 2,
      len(m.parse_site_connections(SECOND, SITE_ADDRESSES)))
check("by site: a growing mDNS row is quiet, and so is a Safari or netbiosd one",
      [(False, None, None, None, None), (True, False, 0, "site", 0)],
      by_site([m.parse_site_connections(",bytes_in,\nmDNSResponder.55,1,\nudp4 *:5353<->*:*,0,\n", SITE_ADDRESSES),
               m.parse_site_connections(",bytes_in,\nmDNSResponder.55,1,\nudp4 *:5353<->*:*,9000000,\n", SITE_ADDRESSES)],
              seconds=130, unattr=True))
CH = ",bytes_in,\nGoogle Chrome H.812,1,\n"
check("by site: a Chrome helper's row with no remote growing by megabytes is busy, all of it unattributed",
      [(False, None, None, None, None), (True, True, 5000000, "site", 5000000)],
      by_site([m.parse_site_connections(CH + W4 + ",0,\n", SITE_ADDRESSES),
               m.parse_site_connections(CH + W4 + ",5000000,\n", SITE_ADDRESSES)], seconds=130, unattr=True))
G0, G1 = W4 + " @Google Chrome H.812#0", W4 + " @Google Chrome H.812#1"
H0 = W6 + " @Google Chrome H.812#0"
check("by site: a group that shrinks (the closed socket had more bytes) adds 0, and the survivor counts from the next round",
      [(False, None, None, None, None), (True, False, 0, "site", 0), (True, True, 250000, "site", 250000)],
      by_site([{G0: 9000000, G1: 200000}, {G0: 350000}, {G0: 600000}], seconds=130, unattr=True))
check("by site: a group that grows by one socket adds 0 that round, while another group's growth still counts",
      [(False, None, None, None, None), (True, True, 200000, "site", 200000)],
      by_site([{G0: 5000000, H0: 0}, {G0: 5000000, G1: 3000000, H0: 200000}], seconds=130, unattr=True))
check("by site: a group of the same size counts its growth", (True, 5000000, "site"),
      by_site([{G0: 100, G1: 100}, {G0: 2500100, G1: 2500100}], seconds=130, unattr=True)[1][1:4])
two = ",bytes_in,\nGoogle Chrome H.812,1,\n%s,%d,\nGoogle Chrome H.813,1,\n%s,%d,\n"
check("by site: the same row in two processes, the larger one closing, is not a reset: the round stays quiet",
      [(False, None, None, None, None), (True, False, 0, "site", 0)],
      by_site([m.parse_site_connections(two % (W4, 9000000, W4, 4000000), SITE_ADDRESSES),
               m.parse_site_connections(",bytes_in,\nGoogle Chrome H.813,1,\n" + W4 + ",4000000,\n", SITE_ADDRESSES)],
              seconds=130, unattr=True))
U4, U6, U4B = "udp4 *:55010<->*:*", "udp6 *.55011<->*.*", "udp4 *:55012<->*:*"
O4 = "tcp4 192.0.2.10:56000<->203.0.113.9:443"
check("by site: heavy UDP with no remote address is busy, and the field says how much of it",
      [(False, None, None, None, None), (True, True, 5000000, "site", 5000000)],
      by_site([{U4: 0}, {U4: 5000000}], seconds=130, unattr=True))
check("by site: unattributed bytes are counted with the site's, and told apart from them",
      (True, 5150000, 5000000),
      (lambda r: (r[1], r[2], r[4]))(by_site([{C4: 0, U6: 0}, {C4: 150000, U6: 5000000}], unattr=True)[1]))
check("by site: a heavy TCP connection to another host is not in the reading, so the round is quiet",
      [(False, None, None, None, None), (True, False, 0, "site", 0)],
      by_site([m.parse_site_connections(",bytes_in,\nx.1,0,\n" + O4 + ",0,\n", SITE_ADDRESSES),
               m.parse_site_connections(",bytes_in,\nx.1,0,\n" + O4 + ",90000000,\n", SITE_ADDRESSES)],
              seconds=130, unattr=True))
check("by site: an unattributed socket that is new counts all it received, and one that went back counts as new",
      [(False, None, None, None, None), (True, True, 200000, "site", 200000), (True, True, 140000, "site", 140000)],
      by_site([{U4: 9000000}, {U4B: 200000}, {U4B: 140000}], seconds=130, unattr=True))
check("by site: with no unattributed socket the field is zero", (True, False, 0, "site", 0),
      by_site([{C4: 0}, {C4: 0}], seconds=130, unattr=True)[1])


def sampled_rounds(readings, ticks):
    """Runs Logger.round once for each tick against faked site readings (an Exception in the list is raised) and a
    faked 256 KB sample; returns the records and the logger. The sample re-reads the connections when it was taken."""
    feed = iter(readings)

    def read_site():
        value = next(feed)
        if isinstance(value, Exception):
            raise value
        return value

    tock = {"now": 0.0}
    logger = m.Logger(["http://a.test/api/jsonp/"], None, False, speed_site="http://site.test",
                      read_rx=lambda: ("en0", 0), clock=lambda: tock["now"], read_site=read_site)
    logger.script_url = "http://site.test/assets/a.js"
    logger.speed_from_logged = True
    m.sample_speed = lambda url, timeout: dict(GOOD_SAMPLE)
    records = []
    try:
        for n, gap in enumerate(ticks, 1):
            tock["now"] += gap
            records.append(with_fetch(lambda url, timeout, insecure=False, max_size=None: dict(GOOD),
                                      lambda n=n: logger.round(n)))
    finally:
        m.sample_speed = real_sample
    return records, logger


# A group that shrinks during the sample takes the new values, so the survivor's growth counts right next round.
records, logger = sampled_rounds([{G0: 100, G1: 200000}, {G0: 100, G1: 200000}, {G0: 350000}, {G0: 600000},
                                  {G0: 600000}], [0, m.STICKY_S + 30, 130])
check("by site: a group that shrinks during a sample counts only the survivor's growth next round",
      (True, 250000, "site", 250000),
      (records[2].get("link_busy"), records[2].get("rx_bytes"), records[2].get("traffic_from"),
       records[2].get("rx_unattributed")))
# Film bytes that arrive while the sample runs still count: only the connections new after it join the baseline.
records, logger = sampled_rounds([{C4: 100}, {C4: 100}, {C4: 600000, C4B: 270000}, {C4: 600000, C4B: 270000},
                                  {C4: 600000, C4B: 270000}], [0, m.STICKY_S + 30, 130])
check("by site: the film's bytes during the sample count next round, our own connection does not",
      (True, 599900, "site"),
      (records[2].get("link_busy"), records[2].get("rx_bytes"), records[2].get("traffic_from")))
check("by site: after a sample a known connection keeps its earlier value and a new one joins",
      {C4: 600000, C4B: 270000}, logger.site_before)
records, logger = sampled_rounds([{C4: 100}, {C4: 100}, OSError("gone")], [0, m.STICKY_S + 30])
check("by site: a re-read after the sample that raises leaves the baseline as it was",
      ({C4: 100}, GOOD_SAMPLE), (logger.site_before, records[1].get("speed")))
records, logger = sampled_rounds([{C4: 100}, {C4: 100}, None], [0, m.STICKY_S + 30])
check("by site: a re-read after the sample that is unreadable leaves the baseline as it was",
      ({C4: 100}, GOOD_SAMPLE), (logger.site_before, records[1].get("speed")))
logger = m.Logger(["http://a.test/api/jsonp/"], None, False, read_site=lambda: None)
logger.site_before = {C4: 3}
check("by site: a read that fails drops the baseline", ((False, None), None), (logger.site_delta(), logger.site_before))

# resolve_host itself, with socket.getaddrinfo replaced.
real_lookup, real_wait = m.socket.getaddrinfo, m.RESOLVE_WAIT_S


def lookup_with(fake):
    m.socket.getaddrinfo = fake
    m.RESOLVE_WAIT_S = 0.05
    try:
        return m.resolve_host("site.test")
    finally:
        m.socket.getaddrinfo, m.RESOLVE_WAIT_S = real_lookup, real_wait


def zoned(host, port, proto=0):
    return [(30, 1, 6, "", ("2001:db8::7%en0", port, 0, 0)), (2, 1, 6, "", ("198.51.100.7", port))]


def slow(host, port, proto=0):
    time.sleep(0.5)
    return zoned(host, port)


def broken(host, port, proto=0):
    raise OSError("no name")


check("resolve_host: v4 and v6 addresses, the zone of a v6 one dropped", {"2001:db8::7", "198.51.100.7"}, lookup_with(zoned))
check("resolve_host: a lookup that is too slow gives nothing", set(), lookup_with(slow))
check("resolve_host: a lookup that fails gives nothing", set(), lookup_with(broken))

# A lookup that fails is not repeated every round: SiteTraffic waits RESOLVE_RETRY_S, then asks again.
reader, asked, commands, clock = site_reader(None, [set(), set(), {SITE4}])
for now in (0, 30, m.RESOLVE_RETRY_S, m.RESOLVE_RETRY_S + 30, 2 * m.RESOLVE_RETRY_S + 1):
    clock["now"] = now
    with_tools({m.NETTOP: NETTOP_TEXT}, reader.read)
check("SiteTraffic: a failed lookup is retried after RESOLVE_RETRY_S, not every round, and a good one after 300 s",
      3, len(asked))
clock["now"] = 2 * m.RESOLVE_RETRY_S + m.RESOLVE_EVERY_S - 1
with_tools({m.NETTOP: NETTOP_TEXT}, reader.read)
check("SiteTraffic: after a good lookup the next one waits RESOLVE_EVERY_S", 3, len(asked))

# nettop's own output is far over the other tools' 20 KB and still reads.
filler = "\n".join("tcp4 192.0.2.10:%d<->203.0.113.5:443,1," % (1000 + i) for i in range(1500))
with open(TOOLS + "/nettop-long", "w") as out:
    out.write(",bytes_in,\nbig.1," + "1,\n" + filler + "\n" + C4 + ",4096,\n")
long_stub = tool("stand-in-nettop-long", "cat %s/nettop-long" % TOOLS)
reader, asked, commands, clock = site_reader(None, [{SITE4}])
real_nettop = m.NETTOP
m.NETTOP = long_stub
try:
    long_got = reader.read()
finally:
    m.NETTOP = real_nettop
check("SiteTraffic: an output over 20 KB reads as the site's connections", ({C4: 4096}, True),
      (long_got, os.path.getsize(TOOLS + "/nettop-long") > m.TOOL_MAX_BYTES))
SITE_TEXT = NETTOP_TEXT
with open(TOOLS + "/nettop-text", "w") as out:
    out.write(SITE_TEXT)
nettop_stub = tool("stand-in-nettop", "cat %s/nettop-text" % TOOLS)
heavy = counter_tools([("en0", 0), ("en0", 90000000), ("en0", 190000000)])
records, raw = run_main(speed_args, dict(heavy, NETTOP=nettop_stub, resolve_host=lambda host: {SITE4}))
check("a whole run: the site's traffic is read, not the interface's: quiet, from the site",
      ([False, True, True], [None, False, False], [None, 0, 0], [None, "site", "site"]),
      (["speed" in r for r in records[1:4]], [r.get("link_busy") for r in records[1:4]],
       [r.get("rx_bytes") for r in records[1:4]], [r.get("traffic_from") for r in records[1:4]]))
heavy = counter_tools([("en0", 0), ("en0", 100), ("en0", 100 + 262144 + 7)])
records, raw = run_main(speed_args, dict(heavy, NETTOP=nettop_stub, resolve_host=lambda host: set()))
check("a whole run: no address for the site falls back to the interface, and the log says so",
      ([False, True, True], [None, 100, 7], [None, "interface", "interface"]),
      (["speed" in r for r in records[1:4]], [r.get("rx_bytes") for r in records[1:4]],
       [r.get("traffic_from") for r in records[1:4]]))
records, raw = run_main(speed_args + ["--no-traffic-read"], dict(counter_tools([], boom=True), NETTOP=nettop_stub))
check("a whole run with --no-traffic-read: no source is named", [None, None, None],
      [r.get("traffic_from", "absent") for r in records[1:4]])
PY
)
assert_eq "the pure functions ran without an error" 0 "$(count_lines "$RESULTS" "Traceback")"
PURE=0
while IFS= read -r line; do
    case "$line" in
        "PASS "*) ok "${line#PASS }"; PURE=$((PURE + 1)) ;;
        "FAIL "*) bad "${line#FAIL }"; PURE=$((PURE + 1)) ;;
    esac
done <<< "$RESULTS"
assert_eq "all 401 pure checks reported" 401 "$PURE"

echo "compiles"
PYTHONPYCACHEPREFIX="$TMP/pyc" python3 -m py_compile "$LOGGER" "$STAND_IN"
assert_eq "the logger and the stand-in compile" 0 "$?"
assert_file_missing "no __pycache__ beside the script" "$HERE/../__pycache__"
assert_file_missing "no __pycache__ beside the tests" "$HERE/__pycache__"

finish_tests
