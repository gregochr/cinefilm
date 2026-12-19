#!/bin/bash
# Tests for scripts/forcedcheck/bench-mac.sh (the forced-check bench on workhorse) against stubs on PATH: no network, no
# real Python, no model. The stub `curl` writes a placeholder, `tar` "unpacks" a stub Python whose `-m venv` makes a stub
# venv (pip and python, which note their arguments and environment and write the result files), `shasum`, `df` and
# `pgrep` are told what to say.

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
FILMDIR="$TMP/films"
SERVER="$TMP/server-out"
FAKEHOME="$TMP/fakehome"
mkdir -p "$BIN" "$SRC" "$LOG" "$FILMDIR" "$SERVER" "$FAKEHOME"
echo film > "$FILMDIR/Shrek.mkv"
echo '{}' > "$SERVER/map.json"
echo '{}' > "$SERVER/bench.json"
HOMEDIR="$VOL/forced-check"
W="$HOMEDIR/mac"

cat > "$BIN/shasum" <<'STUB'
#!/bin/bash
echo "shasum $*" >> "$STUB_LOG/shasum.calls"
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
echo "$*" >> "$STUB_LOG/pgrep.calls"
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
# "Unpacks" the standalone Python: python/bin/python3 is the stub below.
cat > "$BIN/tar" <<'STUB'
#!/bin/bash
echo "$*" >> "$STUB_LOG/tar.calls"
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
[ "${STUB_PIP_FAIL:-}" = 1 ] && exit 1
exit 0
STUB
cat > "$SRC/venvpython" <<'STUB'
#!/bin/bash
echo "python $* | MEDIA=$BENCH_MEDIA_ROOT WORK=$BENCH_WORK_ROOT PAUSE=$BENCH_PAUSE_FILE" >> "$STUB_LOG/python.calls"
case "$*" in
    *" whisper "*)
        out="" model="" mdir="" threads=""
        prev=""
        for a in "$@"; do
            case "$prev" in --out) out="$a" ;; --model) model="$a" ;; --model-dir) mdir="$a" ;; --threads) threads="$a" ;; esac
            prev="$a"
        done
        ls "$(dirname "$mdir")" > "$STUB_LOG/models-at-$model-t$threads"
        [ "${STUB_FAIL_MODEL:-}" = "$model" ] && exit 137
        echo '{"mean_cpu_per_pass": 5}' > "$out" ;;
    *" mac-report "*) echo "REPORT PRINTED" ;;
esac
exit 0
STUB
chmod +x "$BIN"/* "$SRC"/*

run() {
    PATH="$BIN:$PATH" STUB_LOG="$LOG" STUB_SRC="$SRC" HOME="$FAKEHOME" bash "$REPO/scripts/forcedcheck/bench-mac.sh" "$@" 2>&1
}
go() { run --film "$FILMDIR/Shrek.mkv" --server-out "$SERVER" --home "$HOMEDIR" "$@"; }
count() { if [ -f "$1" ]; then grep -c -- "$2" "$1"; else echo 0; fi; }
fresh() { rm -rf "$VOL" "$LOG" "$FAKEHOME"; mkdir -p "$LOG" "$FAKEHOME" "$VOL"; }

echo "== arguments"
fresh
out="$(run)"
assert_contains "no arguments: the usage is printed" "$out" "usage: bench-mac.sh --film <path> --server-out <dir>"
assert_eq "no arguments is refused" 1 "$(run > /dev/null; echo $?)"
assert_contains "the server's copy is required" "$(run --film "$FILMDIR/Shrek.mkv" --home "$HOMEDIR")" "usage:"
assert_contains "the film is required" "$(run --server-out "$SERVER" --home "$HOMEDIR")" "usage:"
assert_contains "an unknown flag is refused" "$(go --nonsense)" "usage:"
assert_contains "a flag without its value is refused" "$(run --home)" "usage:"
assert_contains "summary takes no film" "$(run summary --film x)" "usage:"
assert_contains "a film that is not a file is refused" "$(run --film "$FILMDIR/none.mkv" --server-out "$SERVER" --home "$HOMEDIR")" "the film is not a file"
mkdir -p "$TMP/empty"
assert_contains "a server copy without its results is refused" "$(run --film "$FILMDIR/Shrek.mkv" --server-out "$TMP/empty" --home "$HOMEDIR")" "must hold the server's map.json and bench.json"
assert_file_missing "nothing was created" "$HOMEDIR"

echo "== disk"
fresh
out="$(STUB_DF_KB=5000000 go)"
assert_contains "under 10 G free: refuses, saying what it found and where" "$out" "only 4 G free on the volume of $HOMEDIR (5000000 KB); the bench needs 10 G"
assert_file_has "the volume checked is the one of --home" "$LOG/df.calls" "-Pk $HOMEDIR"
assert_file_missing "nothing was fetched" "$LOG/curl.calls"
assert_file_missing "nothing was installed" "$W/python"
fresh
STUB_DF_KB=10485760 go > /dev/null
assert_file_exists "exactly 10 G free is enough" "$W/out/whisper-turbo-t4.json"

echo "== a full run"
fresh
out="$(go)"
assert_contains "the free space is printed" "$out" "free on the volume of $HOMEDIR: 19 G"
assert_file_has "the pinned Python is fetched" "$LOG/curl.calls" "python-build-standalone/releases/download/20261215/cpython-3.12.16%2B20261215-x86_64-apple-darwin-install_only.tar.gz"
assert_file_has "its SHA-256 is checked" "$LOG/shasum.calls" "-a 256 -c -"
assert_eq "the Python is unpacked once" 1 "$(count "$LOG/tar.calls" "xzf")"
assert_file_has "the Python is unpacked beside its target, under --home" "$LOG/tar.calls" "-C $W/python.tmp --strip-components 1"
assert_file_missing "nothing is left half-unpacked" "$W/python.tmp"
assert_file_has "the venv is made under --home" "$LOG/python3.calls" "-m venv $W/venv"
assert_file_has "the lock is installed by hash, wheels only" "$LOG/pip.calls" "install --require-hashes --no-deps --only-binary=:all: -r $W/code/bench-mac-requirements.lock"
assert_file_has "pip's cache is under --home" "$LOG/pip.calls" "PIP_CACHE_DIR=$W/pipcache"
assert_file_has "pip's temp directory is under --home" "$LOG/pip.calls" "TMPDIR=$W/tmp"
assert_eq "the dependencies install once" 1 "$(count "$LOG/pip.calls" "install")"
assert_file_missing "nothing was written to the home directory" "$FAKEHOME/forced-check"
assert_file_has "the large-v3 revision is pinned" "$LOG/curl.calls" "Systran/faster-whisper-large-v3/resolve/edaa852ec7e145841d8ffdb056a99866b5f0a478/model.bin"
assert_file_has "the turbo revision is pinned" "$LOG/curl.calls" "faster-whisper-large-v3-turbo/resolve/0a363e9161cbc7ed1431c9597a8ceaf0c4f78fcf/model.bin"
assert_file_lacks "the language model is not fetched" "$LOG/curl.calls" "voxlingua107"
calls="$LOG/python.calls"
assert_eq "bench.py's whisper step runs for two models at two thread counts" 4 "$(count "$calls" " whisper ")"
assert_file_has "large-v3 at 2 threads" "$calls" "--model large-v3 --model-dir $W/models/large-v3 --out $W/out/whisper-large-v3-t2.json --threads 2"
assert_file_has "large-v3 at 4 threads" "$calls" "--model large-v3 --model-dir $W/models/large-v3 --out $W/out/whisper-large-v3-t4.json --threads 4"
assert_file_has "turbo at 2 threads" "$calls" "--model turbo --model-dir $W/models/turbo --out $W/out/whisper-turbo-t2.json --threads 2"
assert_file_has "turbo at 4 threads" "$calls" "--model turbo --model-dir $W/models/turbo --out $W/out/whisper-turbo-t4.json --threads 4"
assert_file_has "the clips are the server's: its map is used" "$calls" "--map $W/server/map.json"
assert_file_has "the film is read in place" "$calls" "--media $FILMDIR/Shrek.mkv"
assert_file_has "its directory is the media root" "$calls" "MEDIA=$FILMDIR/ "
assert_file_has "the work root is under --home" "$calls" "WORK=$W/ "
assert_file_has "the pause file is under --home" "$calls" "PAUSE=$W/out/.pause"
assert_file_has "niced" "$LOG/nice.calls" "-n 19 $W/venv/bin/python"
assert_file_has "large-v3 alone is on disk for its steps" "$LOG/models-at-large-v3-t4" "large-v3"
assert_file_lacks "turbo is not fetched before large-v3 is deleted" "$LOG/models-at-large-v3-t4" "turbo"
assert_file_has "turbo alone is on disk for its steps" "$LOG/models-at-turbo-t2" "turbo"
assert_file_lacks "large-v3 is deleted before turbo is fetched" "$LOG/models-at-turbo-t2" "large-v3"
assert_file_missing "large-v3 is deleted afterwards" "$W/models/large-v3"
assert_file_missing "turbo is deleted afterwards" "$W/models/turbo"
assert_file_exists "the server's map is copied" "$W/server/map.json"
assert_file_exists "the server's cue numbers are copied" "$W/server/bench.json"
assert_file_exists "the code is staged" "$W/code/bench.py"
assert_file_exists "the checker's helpers are staged" "$W/code/line_check.py"
assert_file_exists "the stream chooser is staged" "$W/code/speech_map.py"
assert_contains "the report is printed last" "$out" "REPORT PRINTED"
assert_file_has "the report reads the server's copy and writes to out" "$calls" "mac-report --server-out $W/server --out-dir $W/out"

echo "== resume"
before="$(count "$calls" " whisper ")"
out="$(go)"
assert_contains "large-v3 is not run again" "$out" "large-v3: done already"
assert_contains "turbo is not run again" "$out" "turbo: done already"
assert_eq "no whisper step ran again" "$before" "$(count "$calls" " whisper ")"
assert_eq "the dependencies are not installed again" 1 "$(count "$LOG/pip.calls" "install")"
assert_eq "the Python is not fetched again" 1 "$(count "$LOG/tar.calls" "xzf")"

echo "== summary"
reports="$(count "$calls" "mac-report")"
out="$(STUB_DF_KB=1 run summary --home "$HOMEDIR")"
assert_contains "summary prints the report" "$out" "REPORT PRINTED"
assert_eq "summary runs the report once" $((reports + 1)) "$(count "$calls" "mac-report")"
assert_eq "summary runs no model" "$before" "$(count "$calls" " whisper ")"
fresh
assert_contains "summary with no results says so" "$(run summary --home "$HOMEDIR")" "no results yet"

echo "== where the files go"
fresh
FORCED_CHECK_HOME="$VOL/viaenv" go --home "$VOL/viaflag" > /dev/null
assert_file_exists "--home wins over FORCED_CHECK_HOME" "$VOL/viaflag/mac/out/whisper-turbo-t4.json"
assert_file_missing "FORCED_CHECK_HOME is then not used" "$VOL/viaenv"
fresh
PATH="$BIN:$PATH" STUB_LOG="$LOG" STUB_SRC="$SRC" HOME="$FAKEHOME" FORCED_CHECK_HOME="$VOL/viaenv" bash "$REPO/scripts/forcedcheck/bench-mac.sh" --film "$FILMDIR/Shrek.mkv" --server-out "$SERVER" > /dev/null 2>&1
assert_file_exists "FORCED_CHECK_HOME is used when there is no flag" "$VOL/viaenv/mac/out/whisper-turbo-t4.json"
fresh
run --film "$FILMDIR/Shrek.mkv" --server-out "$SERVER" > /dev/null
assert_file_exists "the default is ~/forced-check" "$FAKEHOME/forced-check/mac/out/whisper-turbo-t4.json"

echo "== a model that fails"
fresh
out="$(STUB_FAIL_MODEL=turbo go)"
assert_contains "the failure is named" "$out" "turbo at 2 threads: FAILED with exit 137"
assert_eq "its failure is recorded" "exit 137" "$(cat "$W/out/whisper-turbo-t2.failed")"
assert_file_exists "the other model's result stays" "$W/out/whisper-large-v3-t4.json"
assert_file_missing "the failed model is still deleted" "$W/models/turbo"
assert_contains "the report still runs" "$out" "REPORT PRINTED"

echo "== a download whose hash does not match"
fresh
out="$(STUB_SHA=bad go)"
assert_contains "a mismatch stops the run" "$out" "SHA-256 MISMATCH for cpython-3.12.16+20261215-x86_64-apple-darwin-install_only.tar.gz"
assert_file_missing "nothing was unpacked" "$LOG/tar.calls"

echo "== an interrupted unpack"
fresh
mkdir -p "$W/python/bin" "$W/python.tmp"
echo half > "$W/python/bin/python3"
chmod +x "$W/python/bin/python3"
go > /dev/null
assert_eq "an interpreter left with a .tmp beside it is unpacked again" 1 "$(count "$LOG/tar.calls" "xzf")"
assert_file_missing "the stale .tmp is gone" "$W/python.tmp"
assert_file_has "the interpreter is the fresh one" "$W/python/bin/python3" "python3.calls"

echo "== a dependency install that fails"
fresh
out="$(STUB_PIP_FAIL=1 go)"
assert_contains "it stops" "$out" "the dependency install failed"
assert_file_lacks "no model was fetched" "$LOG/curl.calls" "huggingface"
assert_eq "no whisper step ran" 0 "$(count "$LOG/python.calls" " whisper ")"

echo "== a viewing"
fresh
touch "$LOG/ffmpeg.on"
out="$(go)"
assert_contains "it waits while an ffmpeg runs" "$out" "an ffmpeg is running; waiting 30 s"
assert_file_has "it looks for the exact name, pids only" "$LOG/pgrep.calls" "-x ffmpeg"
assert_file_exists "and then runs" "$W/out/whisper-turbo-t4.json"

echo "== mac-lib.sh beside the script"
fresh
mkdir -p "$TMP/lonely"
cp "$REPO/scripts/forcedcheck/bench-mac.sh" "$TMP/lonely/"
out="$(PATH="$BIN:$PATH" STUB_LOG="$LOG" HOME="$FAKEHOME" bash "$TMP/lonely/bench-mac.sh" summary --home "$HOMEDIR" 2>&1)"
assert_contains "without mac-lib.sh it says where it must sit" "$out" "bench-mac.sh: mac-lib.sh must sit beside it ($TMP/lonely)"
assert_eq "and exits 1" 1 "$(PATH="$BIN:$PATH" HOME="$FAKEHOME" bash "$TMP/lonely/bench-mac.sh" summary --home "$HOMEDIR" > /dev/null 2>&1; echo $?)"
assert_file_missing "nothing was created" "$HOMEDIR"

echo "== fetch_text_lid (the checker's text language model)"
LID="$VOL/models/lid176/lid.176.ftz"
fetch_lid() {
    PATH="$BIN:$PATH" STUB_LOG="$LOG" STUB_SHA="${1:-good}" bash -c 'die() { echo "$*" >&2; exit 1; }
sha256_ok() { echo "$2  $1" | shasum -a 256 -c -; }
FC="$1"; . "$2/scripts/forcedcheck/bench-models.sh"; fetch_text_lid' _ "$VOL" "$REPO" 2>&1
}
fresh
fetch_lid > /dev/null
assert_file_has "a fresh fetch uses the pinned URL, https only" "$LOG/curl.calls" "--proto =https --proto-redir =https --tlsv1.2 -fsSL --retry 3 -o $LID https://dl.fbaipublicfiles.com/fasttext/supervised-models/lid.176.ftz"
assert_file_exists "the file is kept when its hash matches" "$LID"
fetch_lid > /dev/null
assert_eq "a cached file with the right hash is not fetched again" 1 "$(count "$LOG/curl.calls" "lid.176.ftz")"
fresh
out="$(fetch_lid bad)"
assert_contains "a hash mismatch dies" "$out" "SHA-256 MISMATCH for lid.176.ftz: refusing to continue"
assert_file_missing "and deletes the file" "$LID"

finish_tests
