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
# STUB_BAD_HOLDER: hold_run_lock asks date for the start time just before it writes "holder"; a directory there makes
# that write fail.
cat > "$BIN/date" <<'STUB'
#!/bin/bash
if [ "${STUB_BAD_HOLDER:-}" = 1 ]; then
    rm -f "$STUB_HOME_MAC/run.lock/holder"
    mkdir -p "$STUB_HOME_MAC/run.lock/holder"
fi
exec /bin/date "$@"
STUB
# STUB_CP_FAIL=NAME: a copy of NAME stops half way.
cat > "$BIN/cp" <<'STUB'
#!/bin/bash
if [ -n "${STUB_CP_FAIL:-}" ] && [ "$(basename "$1")" = "$STUB_CP_FAIL" ]; then
    echo half > "$2"
    exit 1
fi
exec /bin/cp "$@"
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
    *" --part check "*) [ -n "${STUB_REAL_CHECK:-}" ] && exec python3 -B "$@" ;;
    *" scan "*)
        cp "$STUB_HOME_MAC/run.lock/holder" "$STUB_LOG/holder.seen" 2> /dev/null
        [ "${STUB_SCAN_FAIL:-}" = 1 ] && exit 3
        echo "SCANNED" ;;
    *" report "*) echo "REPORT PRINTED"; exit "${STUB_REPORT_RC:-0}" ;;
    *" smoke --part a "*) [ "${STUB_SMOKE_FAIL:-}" = a ] && { echo "A smoke: FAILED: ImportError: boom" >&2; exit 1; }; echo "A smoke: OK (en, 3.1 s)" ;;
    *" smoke --part b "*) [ "${STUB_SMOKE_FAIL:-}" = b ] && { echo "B smoke: FAILED: RuntimeError: bang" >&2; exit 1; }; echo "B smoke: OK (en, 9.2 s)" ;;
    *" confirm --part b "*) [ "${STUB_CONFIRM_FAIL:-}" = b ] && case "$*" in *"sidecar 144"*) exit 3 ;; esac; echo "B DONE" ;;
    *" confirm --part a "*) [ "${STUB_CONFIRM_FAIL:-}" = a ] && case "$*" in *"sidecar 144"*) exit 3 ;; esac; echo "A DONE" ;;
    *" confirm --part merge "*) echo "MERGED"; exit "${STUB_MERGE_RC:-0}" ;;
    *" lines --part b "*) [ "${STUB_LINES_FAIL:-}" = b ] && case "$*" in *"sidecar 144"*) exit 3 ;; esac; echo "B DONE" ;;
    *" lines --part a "*) echo "A DONE" ;;
    *" lines --part merge "*) echo "LINES MERGED"; exit "${STUB_MERGE_RC:-0}" ;;
    *"forced_lines.py summary "*) echo "LINES SUMMARY" ;;
    *"forced_score.py score "*) echo "SCORED"; exit "${STUB_SCORE_RC:-0}" ;;
esac
exit 0
STUB
chmod +x "$BIN"/* "$SRC"/*

run() {
    PATH="$BIN:$PATH" STUB_LOG="$LOG" STUB_SRC="$SRC" STUB_HOME_MAC="$W" HOME="$FAKEHOME" "$BASH_BIN" "$REPO/scripts/forcedcheck/run-mac.sh" "$@" 2>&1
}
go() { run "$1" --home "$HOMEDIR" --export "$EXPORT" --media-root "$MEDIA" "${@:2}"; }
count() { if [ -f "$1" ]; then grep -c -- "$2" "$1"; else echo 0; fi; }
fresh() { rm -rf "$VOL" "$LOG" "$FAKEHOME"; mkdir -p "$LOG" "$FAKEHOME" "$VOL"; echo film > "$MEDIA/Shrek.mkv"; }

echo "== arguments"
fresh
assert_contains "no arguments: the usage is printed" "$(run)" "usage: run-mac.sh setup | kcheck | scan --film-id N | confirm [--film-id N] | lines [--film-id N] | summary | score [--film-id N]"
assert_eq "no arguments is refused" 1 "$(run > /dev/null; echo $?)"
assert_contains "an unknown subcommand is refused" "$(run nonsense)" "usage:"
assert_contains "scan needs a film id" "$(go scan)" "usage:"
assert_contains "the film id must be a number" "$(go scan --film-id x)" "usage:"
assert_contains "kcheck takes no film id" "$(go kcheck --film-id 1)" "usage:"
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
assert_file_has "A's venv is installed from its own lock, by hash, wheels only" "$LOG/pip.calls" "install --require-hashes --no-deps --only-binary=:all: -r $W/code/bench-mac-a-requirements.lock"
assert_file_exists "A's venv is its own directory" "$W/venv-a/.installed"
assert_file_exists "its lock is staged" "$W/code/bench-mac-a-requirements.lock"
assert_file_has "A's model is fetched at its pinned revision" "$LOG/curl.calls" "speechbrain/lang-id-voxlingua107-ecapa/resolve/0253049ae131d6a4be1c4f0d8b0ff483a0f8c8e9/classifier.ckpt"
assert_file_exists "A's model lands under --home" "$W/models/voxlingua107/classifier.ckpt"
assert_file_exists "the checker is staged" "$W/code/forced_check.py"
assert_file_exists "its helpers are staged" "$W/code/line_check.py"
assert_file_exists "the stream chooser is staged" "$W/code/speech_map.py"
assert_file_exists "the bench's helpers are staged" "$W/code/bench.py"
assert_file_lacks "no film was scanned or confirmed (only the two smoke checks ran)" "$LOG/python.calls" " scan "
assert_file_lacks "nor confirmed" "$LOG/python.calls" " confirm "
assert_file_missing "nothing was written to the home directory" "$FAKEHOME/forced-check"
go setup > /dev/null
assert_eq "a second setup installs nothing again (the two venvs, once each)" 2 "$(count "$LOG/pip.calls" "install")"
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

fresh
go kcheck > /dev/null
assert_file_missing "kcheck does not install A's venv" "$W/venv-a"
assert_file_lacks "or fetch A's model" "$LOG/curl.calls" "voxlingua107"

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

echo "== confirm"
steps() { grep -o "confirm --part [a-z]*" "$LOG/python.calls" 2>/dev/null | grep -v check | sed 's/confirm --part //' | tr '\n' ' ' | sed 's/ $//'; }
fresh
out="$(go confirm --film-id 2)"
assert_contains "a film with no scan result is refused, naming the scan to run" "$out" "no scan result for film 2 in $W/out: run 'scan --film-id 2' first"
assert_eq "and exits 1" 1 "$(go confirm --film-id 2 > /dev/null; echo $?)"
assert_file_missing "before any venv or model" "$LOG/pip.calls"
assert_file_missing "or download" "$LOG/curl.calls"
fresh
mkdir -p "$W/out"
echo '{}' > "$W/out/film-2.json"
out="$(go confirm --film-id 2)"
assert_eq "B, then A, then the merge" "b a merge" "$(steps)"
assert_contains "the merge prints last" "$out" "MERGED"
assert_file_has "B runs in the faster-whisper venv, with the model and the media" "$LOG/nice.calls" "-n 19 $W/venv/bin/python -B $W/code/forced_check.py confirm --part b --export $EXPORT --media-root $MEDIA --model-dir $W/models/large-v3 --out-dir $W/out --pause-file $W/out/.pause --film-id 2"
assert_file_has "A runs in its own venv, with its own model and no media" "$LOG/nice.calls" "-n 19 $W/venv-a/bin/python -B $W/code/forced_check.py confirm --part a --export $EXPORT --lid-dir $W/models/voxlingua107 --out-dir $W/out --pause-file $W/out/.pause --film-id 2"
assert_file_has "the merge runs in the faster-whisper venv" "$LOG/nice.calls" "-n 19 $W/venv/bin/python -B $W/code/forced_check.py confirm --part merge --export $EXPORT --out-dir $W/out --film-id 2"
assert_eq "the film is resolved once, first" 1 "$(count "$LOG/python.calls" " resolve ")"
assert_eq "nothing is rescanned" 0 "$(count "$LOG/python.calls" " scan ")"
assert_eq "the venvs are installed once each" 2 "$(count "$LOG/pip.calls" "install")"
go confirm --film-id 2 > /dev/null
assert_eq "a second confirm installs nothing again" 2 "$(count "$LOG/pip.calls" "install")"
assert_eq "and fetches A's model once" 1 "$(count "$LOG/curl.calls" "voxlingua107-ecapa/resolve/0253049ae131d6a4be1c4f0d8b0ff483a0f8c8e9/classifier.ckpt")"
fresh
out="$(go confirm)"
assert_eq "without a film id: Shrek then Marigold, each B then A then merge" "b a merge b a merge" "$(steps)"
assert_file_has "Shrek by his sidecar" "$LOG/python.calls" "--pause-file $W/out/.pause --sidecar 144"
assert_file_has "Marigold by hers" "$LOG/python.calls" "--pause-file $W/out/.pause --sidecar 199"
assert_eq "both films are resolved first" "resolve resolve" "$(sed -n 's/.*forced_check.py \(resolve\) .*/\1/p' "$LOG/python.calls" | tr '\n' ' ' | sed 's/ $//')"
fresh
out="$(STUB_DF_KB=5000000 go confirm)"
assert_contains "under 10 G free it refuses, as the scan does" "$out" "only 4 G free on the volume of $HOMEDIR (5000000 KB); the checker needs 10 G"
assert_file_missing "and installs nothing" "$LOG/pip.calls"
fresh
STUB_DF_KB=10485760 go confirm > /dev/null
assert_file_exists "exactly 10 G free is enough, and A's venv is made" "$W/venv-a/.installed"
fresh
out="$(STUB_CONFIRM_FAIL=b go confirm)"
assert_contains "a failed B on Shrek names its log" "$out" "shrek: B FAILED; see $W/out/confirm-shrek.log"
assert_eq "A and the merge did not run for Shrek, but Marigold was confirmed" "b b a merge" "$(steps)"
assert_eq "and the run exits 1 at the end" 1 "$(STUB_CONFIRM_FAIL=b go confirm > /dev/null; echo $?)"
assert_not_contains "it did not die: no stop message" "$out" "nothing was started"
fresh
out="$(STUB_CONFIRM_FAIL=a go confirm)"
assert_contains "a failed A on Shrek names its log" "$out" "shrek: A FAILED; see $W/out/confirm-shrek.log"
assert_eq "Shrek had no merge, but Marigold was confirmed in full" "b a b a merge" "$(steps)"
assert_eq "and the run exits 1 at the end" 1 "$(STUB_CONFIRM_FAIL=a go confirm > /dev/null; echo $?)"
fresh
out="$(STUB_MERGE_RC=1 go confirm)"
assert_eq "a merge that found failed clips does not stop the other film" "b a merge b a merge" "$(steps)"
assert_eq "but the run exits 1" 1 "$(STUB_MERGE_RC=1 go confirm > /dev/null; echo $?)"
assert_eq "a clean run exits 0" 0 "$(go confirm > /dev/null; echo $?)"
fresh
mkdir -p "$W/out"
echo '{}' > "$W/out/film-2.json"
assert_contains "the confirm step needs the export too" "$(go confirm --film-id 2 --export "$TMP/empty")" "must hold export.sh's films.jsonl and sidecars.jsonl"
assert_contains "the film must be the exported file" "$(echo filmx > "$MEDIA/Marigold.mkv"; go confirm --film-id 2; echo film > "$MEDIA/Marigold.mkv")" "is 6 bytes, the server has 5"
assert_eq "no model ran for it" 0 "$(steps | wc -w | tr -d ' ')"

echo "== lines"
lsteps() { grep -o "lines --part [a-z]*" "$LOG/python.calls" 2>/dev/null | grep -v check | sed 's/lines --part //' | tr '\n' ' ' | sed 's/ $//'; }
fresh
assert_contains "a film with no scan result is refused" "$(go lines --film-id 2)" "no scan result for film 2 in $W/out: run 'scan --film-id 2' first"
assert_file_missing "before any venv" "$LOG/pip.calls"
mkdir -p "$W/out"
echo '{}' > "$W/out/film-2.json"
out="$(go lines --film-id 2)"
assert_eq "B, then A, then the merge" "b a merge" "$(lsteps)"
assert_contains "the merge prints last" "$out" "LINES MERGED"
assert_eq "the check, both smokes, then the work" "lines:check smoke:a smoke:b lines:b" \
    "$(grep -o "[a-z]* --part [a-z]*" "$LOG/python.calls" | head -4 | sed 's/ --part /:/' | tr '\n' ' ' | sed 's/ $//')"
assert_file_has "lines is checked by its own module" "$LOG/python.calls" "forced_lines.py lines --part check --export $EXPORT --out-dir $W/out --film-id 2"
assert_file_has "B runs in the faster-whisper venv with the model and media" "$LOG/nice.calls" "-n 19 $W/venv/bin/python -B $W/code/forced_lines.py lines --part b --export $EXPORT --media-root $MEDIA --model-dir $W/models/large-v3 --out-dir $W/out --pause-file $W/out/.pause --film-id 2"
assert_file_has "A runs in its own venv" "$LOG/nice.calls" "-n 19 $W/venv-a/bin/python -B $W/code/forced_lines.py lines --part a --export $EXPORT --lid-dir $W/models/voxlingua107 --out-dir $W/out --pause-file $W/out/.pause --film-id 2"
assert_file_has "the merge runs in the faster-whisper venv" "$LOG/nice.calls" "-n 19 $W/venv/bin/python -B $W/code/forced_lines.py lines --part merge --export $EXPORT --out-dir $W/out --film-id 2"
assert_file_exists "the log is the film's" "$W/out/lines-film-2.log"
assert_file_exists "the module is staged" "$W/code/forced_lines.py"
assert_eq "nothing is rescanned or confirmed" 0 "$(($(count "$LOG/python.calls" " scan ") + $(count "$LOG/python.calls" " confirm ")))"
assert_file_missing "the lock is released" "$W/run.lock"
assert_eq "a clean run exits 0" 0 "$(go lines --film-id 2 > /dev/null; echo $?)"
fresh
go lines > /dev/null
assert_eq "without a film id: both films, each B, A, merge" "b a merge b a merge" "$(lsteps)"
assert_file_has "Shrek by sidecar 144" "$LOG/python.calls" "--pause-file $W/out/.pause --sidecar 144"
assert_file_has "Marigold by sidecar 199" "$LOG/python.calls" "--pause-file $W/out/.pause --sidecar 199"
fresh
out="$(STUB_LINES_FAIL=b go lines)"
assert_contains "a failed B on one film names its log" "$out" "shrek: B FAILED; see $W/out/lines-shrek.log"
assert_eq "the other film still runs" "b b a merge" "$(lsteps)"
assert_eq "and the run exits 1" 1 "$(STUB_LINES_FAIL=b go lines > /dev/null; echo $?)"
assert_eq "a merge with failed clips exits 1 too" 1 "$(STUB_MERGE_RC=1 go lines > /dev/null; echo $?)"
fresh
go setup > /dev/null
out="$(go summary)"
assert_contains "summary prints the scan report" "$out" "REPORT PRINTED"
assert_contains "and the lines results" "$out" "LINES SUMMARY"
assert_eq "a failing gate still makes summary exit 1" 1 "$(STUB_REPORT_RC=1 go summary > /dev/null; echo $?)"

echo "== both films are checked before the first starts"
cp "$EXPORT/sidecars.jsonl" "$TMP/sidecars.saved"
mkdir -p "$EXPORT/cues"
cat > "$EXPORT/sidecars.jsonl" <<'EOF'
{"sidecar_id": 144, "media_file_id": 1, "offset_ms": 0, "origin": "FILE"}
{"sidecar_id": 199, "media_file_id": 2, "offset_ms": 0, "origin": "FILE"}
EOF
# inputs: a home with both films scanned and both candidates' cues readable.
inputs() {
    fresh
    mkdir -p "$W/out"
    for f in 1 2; do echo '{"incomplete": false}' > "$W/out/film-$f.json"; done
    for s in 144 199; do printf '1\n00:00:01,000 --> 00:00:02,000\nx\n' > "$EXPORT/cues/$s.srt"; done
}
inputs
STUB_REAL_CHECK=1 go lines > /dev/null
assert_eq "good inputs: both films run" "b a merge b a merge" "$(lsteps)"
for fault in scan cues utf8; do
    inputs
    case "$fault" in
        scan) echo '{"incomplete": true}' > "$W/out/film-2.json"; want="the scan of film 2 is incomplete" ;;
        cues) rm "$EXPORT/cues/199.srt"; want="sidecar 199: cannot read its cues" ;;
        utf8) printf '\377\n' > "$EXPORT/cues/199.srt"; want="sidecar 199: cannot read its cues (UnicodeDecodeError)" ;;
    esac
    out="$(STUB_REAL_CHECK=1 go lines)"
    assert_contains "a $fault fault in Marigold's inputs is named" "$out" "$want"
    assert_contains "$fault: and nothing was started" "$out" "stopping: the inputs of that film cannot be used"
    assert_eq "$fault: Shrek did not start" "" "$(lsteps)"
    assert_file_lacks "$fault: no model was fetched" "$LOG/curl.calls" "faster-whisper-large-v3"
    assert_eq "$fault: and no model loaded" "" "$(grep -o "smoke --part" "$LOG/python.calls")"
done
inputs
rm "$W/out/film-2.json"
out="$(STUB_REAL_CHECK=1 go confirm)"
assert_contains "confirm: Marigold without a scan is refused" "$out" "no scan result for film 2"
assert_eq "confirm: before Shrek starts" "" "$(steps)"
cp "$TMP/sidecars.saved" "$EXPORT/sidecars.jsonl"
rm -rf "$EXPORT/cues"

echo "== the smoke check of A and B"
smokes() { grep -o "smoke --part [a-z]*" "$LOG/python.calls" 2>/dev/null | sed 's/smoke --part //' | tr '\n' ' ' | sed 's/ $//'; }
fresh
out="$(go setup)"
assert_eq "setup runs A's smoke, then B's" "a b" "$(smokes)"
assert_contains "and prints A's line" "$out" "A smoke: OK (en, 3.1 s)"
assert_contains "and B's" "$out" "B smoke: OK (en, 9.2 s)"
assert_file_has "A's smoke runs in A's venv with its model" "$LOG/nice.calls" "-n 19 $W/venv-a/bin/python -B $W/code/forced_check.py smoke --part a --lid-dir $W/models/voxlingua107"
assert_file_has "B's smoke runs in the faster-whisper venv with its model" "$LOG/nice.calls" "-n 19 $W/venv/bin/python -B $W/code/forced_check.py smoke --part b --model-dir $W/models/large-v3"
fresh
out="$(STUB_SMOKE_FAIL=a go setup)"
assert_contains "a failing A smoke prints the error itself" "$out" "A smoke: FAILED: ImportError: boom"
assert_contains "and dies saying nothing was started" "$out" "A cannot run in $W/venv-a (the error is above); nothing was started"
assert_eq "B's smoke did not run" "a" "$(smokes)"
assert_eq "and setup exits 1" 1 "$(STUB_SMOKE_FAIL=a go setup > /dev/null; echo $?)"
assert_not_contains "no ready line" "$out" "ready:"
fresh
out="$(STUB_SMOKE_FAIL=b go setup)"
assert_contains "a failing B smoke prints the error itself" "$out" "B smoke: FAILED: RuntimeError: bang"
assert_contains "and dies saying nothing was started" "$out" "B cannot run in $W/venv (the error is above); nothing was started"
fresh
mkdir -p "$W/out"
echo '{}' > "$W/out/film-2.json"
out="$(STUB_SMOKE_FAIL=a go confirm --film-id 2)"
assert_contains "confirm dies on a failed smoke before any work" "$out" "A cannot run in $W/venv-a"
assert_eq "no clip was decoded, no model run on a film" "" "$(steps)"
assert_file_missing "and no film's run log was started" "$W/out/confirm-film-2.log"
fresh
mkdir -p "$W/out"
echo '{}' > "$W/out/film-2.json"
go confirm --film-id 2 > /dev/null
assert_eq "a good confirm runs both smokes before the film's work" "a b" "$(smokes)"
assert_eq "and the work follows" "b a merge" "$(steps)"
assert_eq "the inputs are checked, then both smokes, then the work" "confirm:check smoke:a smoke:b confirm:b" \
    "$(grep -o "[a-z]* --part [a-z]*" "$LOG/python.calls" | head -4 | sed 's/ --part /:/' | tr '\n' ' ' | sed 's/ $//')"
go confirm --film-id 2 > /dev/null
assert_eq "every confirm smokes again (a venv can break after setup)" "a b a b" "$(smokes)"
fresh
go kcheck > /dev/null
assert_eq "kcheck does not smoke (it needs neither A nor a new check of B)" "" "$(smokes)"
fresh
go scan --film-id 1 > /dev/null
assert_eq "nor does scan" "" "$(smokes)"

echo "== the run lock: one run per home"
LOCK="$W/run.lock"
# hold PID: the lock as a run with that PID left it.
hold() { mkdir -p "$LOCK" "$W/out"; printf '%s\n2026-01-02 03:04:05\n' "$1" > "$LOCK/holder"; }
fresh
out="$(go scan --film-id 1)"
assert_contains "a free lock: the run goes ahead" "$out" "REPORT PRINTED"
assert_eq "while it works the lock holds a PID" 1 "$(sed -n 1p "$LOG/holder.seen" | grep -c '^[0-9][0-9]*$')"
assert_eq "and the start time" 1 "$(sed -n 2p "$LOG/holder.seen" | grep -c '^[0-9]*-[0-9]*-[0-9]* [0-9]*:[0-9]*:[0-9]*$')"
assert_file_missing "released when the run ends" "$LOCK"

/bin/sleep 600 &
LIVE=$!
for cmd in setup kcheck "scan --film-id 1" confirm lines; do
    fresh
    hold "$LIVE"
    echo '{}' > "$W/out/film-1.json"
    : > "$W/out/.pause"
    read -r -a args <<< "$cmd"
    out="$(go "${args[@]}")"
    rc=$?
    assert_eq "$cmd with the lock held by a live PID is refused" 1 "$rc"
    assert_contains "$cmd names the holder's PID and start" "$out" "another run holds this home: PID $LIVE, started 2026-01-02 03:04:05"
    assert_file_missing "$cmd fetches nothing" "$LOG/curl.calls"
    assert_file_missing "$cmd stages no code under the holder" "$W/code/forced_check.py"
    assert_eq "$cmd leaves the holder's lock" "$LIVE" "$(sed -n 1p "$LOCK/holder")"
    assert_file_exists "$cmd leaves the holder's pause file" "$W/out/.pause"
done
code_sums() { (cd "$W/code" && cksum ./*); }
fresh
go setup > /dev/null
echo "# the running run's version" >> "$W/code/forced_check.py"
before="$(code_sums)"
hold "$LIVE"
out="$(go summary)"
assert_contains "summary runs beside a held lock" "$out" "REPORT PRINTED"
assert_eq "and leaves it" "$LIVE" "$(sed -n 1p "$LOCK/holder")"
assert_eq "and leaves the staged code byte for byte" "$before" "$(code_sums)"
# score, beside the same held lock.
out="$(go score)"
assert_eq "score runs beside a held lock" 0 "$?"
assert_contains "and scores" "$out" "SCORED"
assert_eq "leaving the lock" "$LIVE" "$(sed -n 1p "$LOCK/holder")"
assert_eq "and the staged code byte for byte" "$before" "$(code_sums)"
rm "$W/code/forced_score.py"
: > "$LOG/python.calls"
out="$(go score)"
rc=$?
assert_eq "a run that staged no scoring step: score is refused" 1 "$rc"
assert_contains "saying why" "$out" "the run that holds this home staged code with no scoring step: run score again when it has finished"
assert_file_missing "without staging it under that run" "$W/code/forced_score.py"
assert_file_lacks "and without running anything" "$LOG/python.calls" "forced_score.py"
kill "$LIVE"
wait "$LIVE" 2> /dev/null

"$BASH_BIN" -c 'exit 0' &
DEAD=$!
wait "$DEAD"
hold "$DEAD"
go summary > /dev/null
assert_eq "with no run going summary stages the code afresh" 0 "$(grep -c "running run's version" "$W/code/forced_check.py")"
assert_eq "and leaves no .tmp file" 0 "$(find "$W/code" -name '*.tmp' | wc -l | tr -d ' ')"
echo "# the earlier copy" >> "$W/code/forced_check.py"
before="$(code_sums)"
out="$(STUB_CP_FAIL=forced_check.py go setup)"
assert_contains "a copy that fails stops the run" "$out" "cannot copy forced_check.py"
assert_eq "with the earlier copy whole and no .tmp file" "$before" "$(code_sums)"

fresh
out="$(STUB_BAD_HOLDER=1 go setup)"
assert_contains "a holder that cannot be written stops the run" "$out" "cannot write $LOCK/holder"
assert_file_missing "and the lock it had just made is removed" "$LOCK"
fresh
hold "$DEAD"
out="$(STUB_BAD_HOLDER=1 go setup)"
assert_contains "the same while taking over" "$out" "cannot write $LOCK/holder"
assert_file_missing "removes the lock" "$LOCK"
assert_file_missing "and the takeover guard" "$LOCK.takeover"
fresh
hold "$DEAD"
out="$(go scan --film-id 1)"
assert_contains "a stale lock is taken over with a note" "$out" "taking over the lock of PID $DEAD, which is no longer running"
assert_contains "and the run goes ahead" "$out" "REPORT PRINTED"
assert_eq "under its own PID" 0 "$(grep -c "^$DEAD\$" "$LOG/holder.seen")"
assert_file_missing "and releases it" "$LOCK"
assert_file_missing "with nothing of the takeover left" "$LOCK.takeover"
fresh
hold "$DEAD"
mkdir "$LOCK.takeover"
assert_contains "a stale lock another run is taking over is left to it" "$(go setup)" "another run is taking over $LOCK"
assert_eq "untouched" "$DEAD" "$(sed -n 1p "$LOCK/holder")"
fresh
mkdir -p "$LOCK"
assert_contains "a lock with no PID is not stolen" "$(go setup)" "$LOCK names no PID"
assert_eq "and stays" yes "$([ -d "$LOCK" ] && echo yes)"

fresh
out="$(STUB_SCAN_FAIL=1 go kcheck)"
assert_contains "a failed scan" "$out" "shrek: FAILED with exit 3"
assert_file_missing "releases the lock" "$LOCK"
fresh
STUB_SMOKE_FAIL=a go setup > /dev/null
assert_file_missing "a failed smoke check releases it" "$LOCK"
fresh
STUB_SHA=bad go setup > /dev/null
assert_file_missing "a failed download check releases it" "$LOCK"
fresh
go kcheck > /dev/null # the sections below want a home that has been set up and run

echo "== summary"
before="$(count "$LOG/python.calls" " scan ")"
out="$(STUB_DF_KB=1 go summary)"
assert_contains "summary prints the report" "$out" "REPORT PRINTED"
assert_eq "summary runs no scan" "$before" "$(count "$LOG/python.calls" " scan ")"
fresh
assert_contains "summary with no results says so" "$(go summary)" "no results yet"

echo "== score"
fresh
assert_contains "score before anything was set up says so" "$(go score)" "no results yet in $W"
assert_file_missing "and installs nothing" "$LOG/pip.calls"
go setup > /dev/null
rm "$W/code/forced_score.py"
: > "$LOG/python.calls"
: > "$LOG/curl.calls"
out="$(STUB_DF_KB=1 go score)"
assert_contains "score prints what the module prints" "$out" "SCORED"
assert_file_exists "staging the module when no run is going" "$W/code/forced_score.py"
assert_file_has "in the main venv, niced, over every film" "$LOG/nice.calls" "-n 19 $W/venv/bin/python -B $W/code/forced_score.py score --out-dir $W/out"
assert_file_lacks "with no film id" "$LOG/python.calls" "--film-id"
assert_eq "no model, smoke or other step" 1 "$(count "$LOG/python.calls" "python ")"
assert_eq "and no download" "" "$(cat "$LOG/curl.calls")"
assert_file_missing "it takes no lock" "$W/run.lock"
go score --film-id 2 > /dev/null
assert_file_has "one film when asked" "$LOG/python.calls" "forced_score.py score --out-dir $W/out --film-id 2"
assert_eq "a failed score exits 1" 1 "$(STUB_SCORE_RC=1 go score > /dev/null; echo $?)"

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

echo "== the documented scp line names every file the script stages or sources"
DOC="$REPO/docs/engineering/dev-and-testing.md"
# kit_files SCRIPT DOC_PATTERN: what SCRIPT stages (every stage_files call) and sources from beside it, plus itself, one per line.
kit_files() {
    { grep -E '^\s*(stage_files |stage_code\(\) \{ stage_files )' "$REPO/scripts/forcedcheck/$1" | sed -e 's/.*stage_files //' -e 's/;* *}.*//' | tr ' ' '\n'
      echo "$1"; echo mac-lib.sh; echo bench-models.sh; } | grep -v '^$' | sort -u
}
doc_files() { grep -E "^scp scripts/forcedcheck/$1 " "$DOC" | head -1 | tr ' ' '\n' | grep -E '^scripts/' | sed 's#.*/##' | sort -u; }
for script in run-mac.sh bench-mac.sh; do
    doc="$(doc_files "$script")"
    assert_eq "$script: the docs have its scp line" 1 "$(grep -c -E "^scp scripts/forcedcheck/$script " "$DOC")"
    missing="$(kit_files "$script" | while read -r f; do echo "$doc" | grep -qx -- "$f" || echo "$f"; done | tr '\n' ' ')"
    assert_eq "$script: every file it stages or sources is in the docs' scp line" "" "$missing"
done
assert_contains "the confirm step's lock is among run-mac.sh's staged files" "$(kit_files run-mac.sh)" "bench-mac-a-requirements.lock"
assert_contains "and the docs' line names it" "$(doc_files run-mac.sh)" "bench-mac-a-requirements.lock"
assert_contains "the scoring step is among run-mac.sh's staged files" "$(kit_files run-mac.sh)" "forced_score.py"

echo "== bash 3.2"
for f in run-mac.sh mac-lib.sh export.sh; do
    assert_eq "$f has no bash 4 feature" 0 "$(grep -c -E 'mapfile|readarray|declare -A|\$\{[A-Za-z_]+(,,|\^\^)\}|&>>|\|&' "$REPO/scripts/forcedcheck/$f")"
    assert_eq "$f parses" 0 "$("$BASH_BIN" -n "$REPO/scripts/forcedcheck/$f" > /dev/null 2>&1; echo $?)"
done

finish_tests
