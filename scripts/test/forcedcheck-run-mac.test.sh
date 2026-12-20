#!/bin/bash
# Tests for scripts/forcedcheck/run-mac.sh (the forced-check proof kit on workhorse) against stubs on PATH: no network, no
# model. The stub venv python runs forced_check.py's real `resolve` (the path mapping and the size check) on the real
# python3 and notes and fakes `scan` and `report`; the rest (curl, tar, pip, shasum, df, pgrep) is stubbed as in
# forcedcheck-bench-mac.test.sh. Runs under TEST_BASH (default bash; set it to /bin/bash on a Mac to try bash 3.2).

set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "${HERE}/../.." && pwd)"
# shellcheck source=/dev/null
. "${HERE}/helpers.sh"

TMP="$(cd -P "$(mktemp -d)" && pwd -P)"
trap 'rm -rf "$TMP"' EXIT
BIN="$TMP/bin"
SRC="$TMP/stubsrc"
VOL="$TMP/volume"
LOG="$TMP/log"
MEDIA="$TMP/Media Library/Movies"
EXPORT="$TMP/export"
FAKEHOME="$TMP/fakehome"
BASH_BIN="${TEST_BASH:-bash}"
mkdir -p "$BIN" "$SRC" "$LOG" "$MEDIA" "$EXPORT" "$FAKEHOME"
echo film > "$MEDIA/Shrek.mkv"
echo film > "$MEDIA/Marigold.mkv"
cat > "$EXPORT/films.jsonl" <<'EOF'
{"media_file_id": 1, "server_path": "/media/Shrek.mkv", "size_bytes": 5, "duration_ms": 1000}
{"media_file_id": 2, "server_path": "/media/Marigold.mkv", "size_bytes": 5, "duration_ms": 1000}
EOF
cat > "$EXPORT/sidecars.jsonl" <<'EOF'
{"sidecar_id": 144, "media_file_id": 1, "offset_ms": 0}
{"sidecar_id": 199, "media_file_id": 2, "offset_ms": 0}
EOF
echo '[{"start_ms": 1, "end_ms": 2}]' > "$EXPORT/kcheck-144.json"
HOMEDIR="$VOL/forced-check"
W="$HOMEDIR/mac"

cat > "$BIN/shasum" <<'STUB'
#!/bin/bash
if [ "$3" = "-c" ]; then [ "${STUB_SHA:-good}" = good ]; exit $?; fi
echo "deadbeef  $3"
STUB
cat > "$BIN/df" <<'STUB'
#!/bin/bash
echo "$*" >> "$STUB_LOG/df.calls"
echo "Filesystem 1024-blocks Used Available Capacity Mounted on"
echo "/dev/disk9 100000000 1000 ${STUB_DF_KB:-20000000} 10% /Volumes/x"
STUB
cat > "$BIN/sleep" <<'STUB'
#!/bin/bash
[ "$1" = 30 ] && rm -f "$STUB_LOG/ffmpeg.on"
exec /bin/sleep 0.05
STUB
cat > "$BIN/pgrep" <<'STUB'
#!/bin/bash
[ -f "$STUB_LOG/ffmpeg.on" ] && { echo 4242; exit 0; }
exit 1
STUB
cat > "$BIN/nice" <<'STUB'
#!/bin/bash
echo "$*" >> "$STUB_LOG/nice.calls"
[ "$1" = "-n" ] && [ "$2" = 19 ] && shift 2
exec "$@"
STUB
cat > "$BIN/curl" <<'STUB'
#!/bin/bash
echo "$*" >> "$STUB_LOG/curl.calls"
out=""
prev=""
for a in "$@"; do [ "$prev" = "-o" ] && out="$a"; prev="$a"; done
echo placeholder > "$out"
STUB
cat > "$BIN/tar" <<'STUB'
#!/bin/bash
dir=""
prev=""
for a in "$@"; do [ "$prev" = "-C" ] && dir="$a"; prev="$a"; done
mkdir -p "$dir/bin"
cp "$STUB_SRC/python3" "$dir/bin/python3"
chmod +x "$dir/bin/python3"
STUB
cat > "$SRC/python3" <<'STUB'
#!/bin/bash
echo "python3 $*" >> "$STUB_LOG/python3.calls"
if [ "$1" = "-m" ] && [ "$2" = "venv" ]; then
    mkdir -p "$3/bin"
    cp "$STUB_SRC/pip" "$3/bin/pip"
    cp "$STUB_SRC/venvpython" "$3/bin/python"
    chmod +x "$3/bin/pip" "$3/bin/python"
fi
STUB
cat > "$SRC/pip" <<'STUB'
#!/bin/bash
echo "pip $* | PIP_CACHE_DIR=$PIP_CACHE_DIR TMPDIR=$TMPDIR" >> "$STUB_LOG/pip.calls"
exit 0
STUB
cat > "$SRC/venvpython" <<'STUB'
#!/bin/bash
echo "python $*" >> "$STUB_LOG/python.calls"
case "$*" in
    *" resolve "*) exec python3 -B "$@" ;;
    *" scan "*)
        [ "${STUB_SCAN_FAIL:-}" = 1 ] && exit 3
        echo "SCANNED" ;;
    *" report "*) echo "REPORT PRINTED"; exit "${STUB_REPORT_RC:-0}" ;;
esac
exit 0
STUB
chmod +x "$BIN"/* "$SRC"/*

run() {
    PATH="$BIN:$PATH" STUB_LOG="$LOG" STUB_SRC="$SRC" HOME="$FAKEHOME" "$BASH_BIN" "$REPO/scripts/forcedcheck/run-mac.sh" "$@" 2>&1
}
go() { run "$1" --home "$HOMEDIR" --export "$EXPORT" --media-root "$MEDIA" "${@:2}"; }
count() { if [ -f "$1" ]; then grep -c -- "$2" "$1"; else echo 0; fi; }
fresh() { rm -rf "$VOL" "$LOG" "$FAKEHOME"; mkdir -p "$LOG" "$FAKEHOME" "$VOL"; echo film > "$MEDIA/Shrek.mkv"; }

echo "== arguments"
fresh
assert_contains "no arguments: the usage is printed" "$(run)" "usage: run-mac.sh setup | kcheck | scan --film-id N | summary"
assert_eq "no arguments is refused" 1 "$(run > /dev/null; echo $?)"
assert_contains "an unknown subcommand is refused" "$(run nonsense)" "usage:"
assert_contains "scan needs a film id" "$(go scan)" "usage:"
assert_contains "the film id must be a number" "$(go scan --film-id x)" "usage:"
assert_contains "only scan takes a film id" "$(go kcheck --film-id 1)" "usage:"
assert_contains "an unknown flag is refused" "$(go kcheck --nonsense)" "usage:"
assert_contains "a flag without its value is refused" "$(run kcheck --home)" "usage:"
mkdir -p "$TMP/empty"
assert_contains "an export without its files is refused" "$(go kcheck --export "$TMP/empty")" "must hold export.sh's films.jsonl and sidecars.jsonl"
assert_file_missing "nothing was created" "$HOMEDIR"
assert_contains "kcheck needs Shrek's stretches" "$(rm "$EXPORT/kcheck-144.json"; go kcheck; echo '[]' > "$EXPORT/kcheck-144.json")" "make the export with 'export.sh kcheck'"

echo "== disk"
fresh
out="$(STUB_DF_KB=5000000 go setup)"
assert_contains "under 10 G free: refuses, saying what it found and where" "$out" "only 4 G free on the volume of $HOMEDIR (5000000 KB); the checker needs 10 G"
assert_file_has "the volume checked is the one of --home" "$LOG/df.calls" "-Pk $HOMEDIR"
assert_file_missing "nothing was fetched" "$LOG/curl.calls"
fresh
STUB_DF_KB=10485760 go setup > /dev/null
assert_file_exists "exactly 10 G free is enough" "$W/venv/.installed"

echo "== setup"
fresh
out="$(go setup)"
assert_contains "it says it is ready" "$out" "ready: $W"
assert_file_has "the pinned Python is fetched" "$LOG/curl.calls" "python-build-standalone/releases/download/20261215/cpython-3.12.16%2B20261215-x86_64-apple-darwin-install_only.tar.gz"
assert_file_has "the lock is installed by hash, wheels only" "$LOG/pip.calls" "install --require-hashes --no-deps --only-binary=:all: -r $W/code/bench-mac-requirements.lock"
assert_file_has "pip's cache and temp directory are under --home" "$LOG/pip.calls" "PIP_CACHE_DIR=$W/pipcache TMPDIR=$W/tmp"
assert_file_has "the large-v3 revision is pinned" "$LOG/curl.calls" "Systran/faster-whisper-large-v3/resolve/edaa852ec7e145841d8ffdb056a99866b5f0a478/model.bin"
assert_file_has "T's model is fetched by its pinned URL" "$LOG/curl.calls" "https://dl.fbaipublicfiles.com/fasttext/supervised-models/lid.176.ftz"
assert_file_exists "T's model lands under --home" "$W/models/lid176/lid.176.ftz"
assert_file_lacks "turbo is not fetched" "$LOG/curl.calls" "turbo"
assert_file_exists "the checker is staged" "$W/code/forced_check.py"
assert_file_exists "its helpers are staged" "$W/code/line_check.py"
assert_file_exists "the stream chooser is staged" "$W/code/speech_map.py"
assert_file_exists "the bench's helpers are staged" "$W/code/bench.py"
assert_file_missing "no model ran" "$LOG/python.calls"
assert_file_missing "nothing was written to the home directory" "$FAKEHOME/forced-check"
go setup > /dev/null
assert_eq "a second setup installs nothing again" 1 "$(count "$LOG/pip.calls" "install")"
assert_eq "and does not fetch T's model again" 1 "$(count "$LOG/curl.calls" "lid.176.ftz")"
fresh
assert_contains "a hash that does not match stops the run" "$(STUB_SHA=bad go setup)" "SHA-256 MISMATCH"

echo "== kcheck"
fresh
out="$(go kcheck)"
calls="$LOG/python.calls"
assert_eq "both films are resolved first, then scanned, then reported" "resolve resolve scan scan report" \
    "$(sed -n 's/.*forced_check.py \([a-z]*\) .*/\1/p' "$calls" | tr '\n' ' ' | sed 's/ $//')"
assert_file_has "Shrek by his sidecar, with the stretches" "$calls" "scan --export $EXPORT --media-root $MEDIA --model-dir $W/models/large-v3 --lid-model $W/models/lid176/lid.176.ftz --out-dir $W/out --pause-file $W/out/.pause --sidecar 144 --stretches $EXPORT/kcheck-144.json"
assert_file_has "Marigold by her sidecar, with her cue lines" "$calls" "--pause-file $W/out/.pause --sidecar 199 --cue-lines"
assert_file_has "the gates are required" "$calls" "report --export $EXPORT --out-dir $W/out --require-gates"
assert_file_has "niced" "$LOG/nice.calls" "-n 19 $W/venv/bin/python -B $W/code/forced_check.py scan"
assert_contains "the report is printed last" "$out" "REPORT PRINTED"
assert_eq "a passing report exits 0" 0 "$(go kcheck > /dev/null; echo $?)"
assert_eq "a failing gate exits 1" 1 "$(STUB_REPORT_RC=1 go kcheck > /dev/null; echo $?)"
assert_contains "a failed scan stops the run and names its log" "$(STUB_SCAN_FAIL=1 go kcheck)" "shrek: FAILED with exit 3; see $W/out/scan-shrek.log"
fresh
STUB_SCAN_FAIL=1 go kcheck > /dev/null
assert_eq "no second scan after the failure" 1 "$(count "$LOG/python.calls" " scan ")"

echo "== the film must be the exported file"
fresh
echo filmx > "$MEDIA/Shrek.mkv"
out="$(go kcheck)"
assert_contains "a size mismatch stops, with both sizes" "$out" "is 6 bytes, the server has 5"
assert_contains "and says it stopped" "$out" "stopping: that film cannot be used"
assert_eq "nothing was scanned" 0 "$(count "$LOG/python.calls" " scan ")"
fresh
mv "$MEDIA/Marigold.mkv" "$MEDIA/Other.mkv"
out="$(go kcheck)"
assert_contains "a missing file stops and does not guess" "$out" "not guessing another file"
assert_eq "nothing was scanned either" 0 "$(count "$LOG/python.calls" " scan ")"
mv "$MEDIA/Other.mkv" "$MEDIA/Marigold.mkv"

echo "== scan"
fresh
out="$(go scan --film-id 2)"
assert_eq "one scan" 1 "$(count "$LOG/python.calls" " scan ")"
assert_file_has "it is the film asked for" "$LOG/python.calls" "--pause-file $W/out/.pause --film-id 2"
assert_file_lacks "no K-check extras" "$LOG/python.calls" "--cue-lines"
assert_contains "the report is printed" "$out" "REPORT PRINTED"
assert_file_lacks "the gates are not required for one film" "$LOG/python.calls" "--require-gates"
assert_contains "a film that is not in the export is refused" "$(go scan --film-id 9)" "film 9 is not in the export"

echo "== summary"
before="$(count "$LOG/python.calls" " scan ")"
out="$(STUB_DF_KB=1 go summary)"
assert_contains "summary prints the report" "$out" "REPORT PRINTED"
assert_eq "summary runs no scan" "$before" "$(count "$LOG/python.calls" " scan ")"
fresh
assert_contains "summary with no results says so" "$(go summary)" "no results yet"

echo "== where the files go"
fresh
PATH="$BIN:$PATH" STUB_LOG="$LOG" STUB_SRC="$SRC" HOME="$FAKEHOME" "$BASH_BIN" "$REPO/scripts/forcedcheck/run-mac.sh" setup > /dev/null 2>&1
assert_file_exists "the default home is ~/forced-check" "$FAKEHOME/forced-check/mac/venv/.installed"
fresh
PATH="$BIN:$PATH" STUB_LOG="$LOG" STUB_SRC="$SRC" HOME="$FAKEHOME" FORCED_CHECK_HOME="$VOL/viaenv" "$BASH_BIN" "$REPO/scripts/forcedcheck/run-mac.sh" setup --home "$VOL/viaflag" > /dev/null 2>&1
assert_file_exists "--home wins over FORCED_CHECK_HOME" "$VOL/viaflag/mac/venv/.installed"
assert_file_missing "FORCED_CHECK_HOME is then not used" "$VOL/viaenv"

echo "== a viewing"
fresh
touch "$LOG/ffmpeg.on"
out="$(go scan --film-id 1)"
assert_contains "it waits while an ffmpeg runs" "$out" "an ffmpeg is running; waiting 30 s"
assert_eq "and then scans" 1 "$(count "$LOG/python.calls" " scan ")"

echo "== mac-lib.sh beside the script"
fresh
mkdir -p "$TMP/lonely"
cp "$REPO/scripts/forcedcheck/run-mac.sh" "$TMP/lonely/"
out="$(PATH="$BIN:$PATH" HOME="$FAKEHOME" "$BASH_BIN" "$TMP/lonely/run-mac.sh" setup --home "$HOMEDIR" 2>&1)"
assert_contains "without mac-lib.sh it says where it must sit" "$out" "run-mac.sh: mac-lib.sh must sit beside it ($TMP/lonely)"
assert_eq "and exits 1" 1 "$(PATH="$BIN:$PATH" HOME="$FAKEHOME" "$BASH_BIN" "$TMP/lonely/run-mac.sh" setup --home "$HOMEDIR" > /dev/null 2>&1; echo $?)"
assert_file_missing "nothing was created" "$HOMEDIR"

echo "== bash 3.2"
for f in run-mac.sh mac-lib.sh export.sh; do
    assert_eq "$f has no bash 4 feature" 0 "$(grep -c -E 'mapfile|readarray|declare -A|\$\{[A-Za-z_]+(,,|\^\^)\}|&>>|\|&' "$REPO/scripts/forcedcheck/$f")"
    assert_eq "$f parses" 0 "$("$BASH_BIN" -n "$REPO/scripts/forcedcheck/$f" > /dev/null 2>&1; echo $?)"
done

finish_tests
