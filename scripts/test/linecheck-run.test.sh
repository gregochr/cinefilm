#!/bin/bash
# Tests for scripts/linecheck/run.sh (the line-check kit's driver) against stubs on PATH: no Docker, no network, no
# real model. The stub `docker` answers the export, the copies and the line check (a fixed JSON line), and runs the
# verdict snippets through the real python3.

set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "${HERE}/../.." && pwd)"
# shellcheck source=/dev/null
. "${HERE}/helpers.sh"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
BIN="$TMP/bin"
LCH="$TMP/home"
LOG="$TMP/log"
mkdir -p "$BIN" "$LCH/models/small" "$LOG"
for f in model.bin config.json tokenizer.json vocabulary.txt; do echo x > "$LCH/models/small/$f"; done

cat > "$BIN/sha256sum" <<'STUB'
#!/bin/bash
exit 0
STUB
cat > "$BIN/sleep" <<'STUB'
#!/bin/bash
exit 0
STUB
cat > "$BIN/docker" <<'STUB'
#!/bin/bash
L="$STUB_LOG"
echo "$*" >> "$L/docker.calls"
case "$1" in
    top) echo "PID USER COMMAND"; exit 0 ;;
    cp) exit 0 ;;
esac
shift
[ "$1" = "-i" ] && shift
target="$1"
shift
if [ "$target" = "cinefilm-db" ]; then
    stdin="$(cat)"
    printf '%s\n' "$stdin" >> "$L/psql.stdin"
    case "$*" in
        *cues_text*) printf '1\n00:00:01,000 --> 00:00:03,000\nHello there friend\n' ;;
        *) case "$stdin" in
               *json_agg*) echo '[{"start_ms": 1000, "end_ms": 3000}]' ;;
               *) printf '199\t0\tFilms/Marigold/m.mkv\n144\t0\tFilms/Shrek/s.mkv\n7\t0\tFilms/Seven/s.mkv\n' ;;
           esac ;;
    esac
    exit 0
fi
case "$1" in
    test|mkdir) exit 0 ;;
    stat) echo 483546902; exit 0 ;;
    nice)
        echo "$*" >> "$L/nice.calls"
        id=""
        prev=""
        for a in "$@"; do [ "$prev" = "--id" ] && id="$a"; prev="$a"; done
        case "$*" in
            *--kcheck-stretches*) echo '{"stretches": [{"start_ms": 1000, "end_ms": 3000, "lang": "en", "p": 0.97}]}' ;;
            *) python3 -B -c '
import json, sys
id = sys.argv[1]
non = id == "199"
lines = [{"eligible": True, "lang": "hi" if non else "en"} for _ in range(13)]
print(json.dumps({"id": id, "eligible": 13, "heard": 0 if non else 13, "score": 0.0 if non else 1.0, "refused": not non,
                  "errors": 0, "cpu_seconds": 1.0, "wall_seconds": 2.0, "lines": lines}))' "$id" ;;
        esac
        exit 0 ;;
    */python) shift; exec python3 "$@" ;;
esac
exit 0
STUB
chmod +x "$BIN/sha256sum" "$BIN/sleep" "$BIN/docker"

run() { PATH="$BIN:$PATH" STUB_LOG="$LOG" LINECHECK_HOME="$LCH" bash "$REPO/scripts/linecheck/run.sh" "$@" 2>&1; }
count() { if [ -f "$1" ]; then wc -l < "$1" | tr -d ' '; else echo 0; fi; }

echo "== run.sh"

run 199 7 > /dev/null
assert_eq "two ids give two result lines" 2 "$(count "$LCH/out/results.jsonl")"
assert_file_has "a result carries its tainted flag" "$LCH/out/results.jsonl" '"tainted": false}'
assert_eq "the check ran twice" 2 "$(count "$LOG/nice.calls")"

out="$(run 199 7)"
assert_contains "a done id is skipped" "$out" "199: done already"
assert_eq "resume starts no new check" 2 "$(count "$LOG/nice.calls")"
assert_eq "resume adds no result" 2 "$(count "$LCH/out/results.jsonl")"

assert_file_has "the export asks for OPENSUBTITLES downloads" "$LOG/psql.stdin" "s.origin = 'OPENSUBTITLES'"
assert_file_has "single-file rule counts every ORIGINAL part" "$LOG/psql.stdin" "o.kind = 'ORIGINAL') = 1"
assert_file_lacks "the single-file count ignores presence" "$LOG/psql.stdin" "o.presence"

out="$(run kcheck)"
assert_contains "K-check (a) reads the stub stretch" "$out" "K-check (a): 1 of 1"
assert_contains "K-check (b) reads 13 non-English lines" "$out" "13 eligible lines (need 13), 13 detected as not en = 100%"
assert_file_exists "K-check (b) has its own file" "$LCH/out/kcheck-b.json"
assert_eq "K-check (b) wrote nothing to results.jsonl" 2 "$(count "$LCH/out/results.jsonl")"
before="$(count "$LOG/nice.calls")"
run kcheck > /dev/null
assert_eq "a second K-check runs both checks again" $((before + 2)) "$(count "$LOG/nice.calls")"

assert_contains "summary lists the files" "$(run summary)" "199	13	0	0.000	False	0	False	2"

finish_tests
