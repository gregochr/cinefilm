#!/bin/bash
# Tests for scripts/forcedcheck/bench.sh (the forced-check bench's driver) against stubs on PATH: no Docker, no network,
# no real model. The stub `docker` answers the export, notes every `docker run`, and stands in for the python steps by
# writing their result files; the stub `curl` writes a placeholder; `sha256sum` and `df` are told what to say.

set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "${HERE}/../.." && pwd)"
# shellcheck source=/dev/null
. "${HERE}/helpers.sh"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
BIN="$TMP/bin"
FCH="$TMP/home"
LOG="$TMP/log"
MEDIA="$TMP/media"
mkdir -p "$BIN" "$LOG" "$MEDIA"
echo "v1.2.3" > "$TMP/version"

cat > "$BIN/sha256sum" <<'STUB'
#!/bin/bash
if [ "$1" = "-c" ]; then [ "${STUB_SHA:-good}" = good ]; exit $?; fi
echo "deadbeef  $1"
STUB
cat > "$BIN/df" <<'STUB'
#!/bin/bash
echo "Filesystem 1024-blocks Used Available Capacity Mounted on"
echo "/dev/sda1 100000000 1000 ${STUB_DF_KB:-20000000} 10% /"
STUB
cat > "$BIN/sleep" <<'STUB'
#!/bin/bash
[ "$1" = 30 ] && rm -f "$STUB_LOG/ffmpeg.on"
exec /bin/sleep 0.05
STUB
cat > "$BIN/curl" <<'STUB'
#!/bin/bash
echo "$*" >> "$STUB_LOG/curl.calls"
out=""
prev=""
for a in "$@"; do [ "$prev" = "-o" ] && out="$a"; prev="$a"; done
echo placeholder > "$out"
STUB
cat > "$BIN/docker" <<'STUB'
#!/bin/bash
L="$STUB_LOG"
case "$1" in
    top)
        echo "PID USER COMMAND"
        [ -f "$L/ffmpeg.on" ] && echo "1 root ffmpeg -i x"
        exit 0 ;;
    kill) exit 0 ;;
    exec)
        echo "$*" >> "$L/docker.calls"
        case "$*" in
            *"s.id = 144"*) echo "Films/Shrek/s.mkv" ;;
            *json_build_object*) printf '%s\n' '{"offset_ms": 0, "cues_text": "1\n00:00:01,000 --> 00:00:03,000\nHello there friend"}' ;;
            *jsonb_array_length*) printf '2\n3\n' ;;
            *"count(*) FROM film"*) echo 1100 ;;
        esac
        exit 0 ;;
    run)
        echo "$*" >> "$L/docker.calls"
        case "$*" in
            *"bench.py map"*) echo '{"windows": []}' > "$STUB_FC/out/map.json" ;;
            *"bench.py whisper"*)
                model=""
                prev=""
                for a in "$@"; do [ "$prev" = "--model" ] && model="$a"; prev="$a"; done
                ls "$STUB_FC/models" > "$L/models-at-$model"
                [ "${STUB_FAIL_MODEL:-}" = "$model" ] && exit 137
                echo '{"mean_cpu_per_pass": 5}' > "$STUB_FC/out/whisper-$model.json" ;;
            *"bench.py report"*) echo "REPORT PRINTED" ;;
        esac
        exit 0 ;;
esac
exit 0
STUB
chmod +x "$BIN/sha256sum" "$BIN/df" "$BIN/sleep" "$BIN/curl" "$BIN/docker"

run() {
    PATH="$BIN:$PATH" STUB_LOG="$LOG" STUB_FC="$FCH" FORCEDCHECK_HOME="$FCH" CINEFILM_VERSION_FILE="$TMP/version" \
        BENCH_MEDIA_DIR="$MEDIA" bash "$REPO/scripts/forcedcheck/bench.sh" "$@" 2>&1
}
count() { if [ -f "$1" ]; then grep -c -- "$2" "$1"; else echo 0; fi; }
fresh() { rm -rf "$FCH" "$LOG"; mkdir -p "$LOG"; }

echo "== arguments"
fresh
out="$(run nonsense)"
assert_eq "an unknown command is refused" 1 "$(run nonsense > /dev/null; echo $?)"
assert_contains "the usage is printed" "$out" "usage: bench.sh"
out="$(BENCH_CPUS=0 run)"
assert_contains "a core count must be a positive whole number" "$out" "BENCH_CPUS must be a whole number"
out="$(run summary extra)"
assert_contains "extra arguments are refused" "$out" "usage: bench.sh"

echo "== disk"
fresh
out="$(STUB_DF_KB=5000000 run)"
assert_contains "under 11 G free: refuses, saying what it found" "$out" "only 4 G free on / (5000000 KB); the bench needs 11 G"
assert_file_missing "nothing was run" "$LOG/docker.calls"
assert_file_missing "nothing was created" "$FCH/in/shrek.path"
STUB_DF_KB=11534336 run > /dev/null
assert_file_exists "exactly 11 G free is enough" "$FCH/out/map.json"

echo "== a full run"
fresh
out="$(BENCH_CPUS=3 run)"
calls="$LOG/docker.calls"
assert_contains "the free space is printed" "$out" "free on /: 19 G"
assert_eq "Shrek's container path" "/media/Films/Shrek/s.mkv" "$(cat "$FCH/in/shrek.path")"
assert_file_has "the export takes Shrek by sidecar id" "$calls" "s.id = 144"
assert_file_has "the forced export is any present forced sidecar" "$calls" "s.kind = 'FORCED' AND s.presence = 'PRESENT'"
assert_file_has "the forced export is of single-file editions" "$calls" "o.kind = 'ORIGINAL') = 1"
assert_file_lacks "the forced export is of any origin" "$calls" "s.origin"
assert_file_has "the candidate counts are of non-empty arrays" "$calls" "WHERE n > 0"
assert_file_has "the film count is exported" "$calls" "SELECT count(*) FROM film"
assert_eq "the candidate counts are saved" "2 3" "$(tr '\n' ' ' < "$FCH/in/os.txt" | sed 's/ $//')"
assert_file_lacks "nothing is run inside the live container" "$calls" "exec cinefilm "
assert_file_lacks "nothing is written to the database" "$calls" "INSERT"
assert_file_has "the deployed image is used" "$calls" "ghcr.io/gregochr/cinefilm:v1.2.3"
assert_file_has "the memory cap" "$calls" "--memory 4g"
assert_file_has "no swap beyond the cap" "$calls" "--memory-swap 4g"
assert_file_has "the core cap" "$calls" "--cpus 3"
assert_file_has "the core count reaches the python" "$calls" "--threads 3"
assert_file_has "the library is mounted read-only at /media" "$calls" "source=$MEDIA,target=/media,readonly"
assert_file_has "no network for the bench" "$calls" "--network none"
assert_file_has "niced inside the container" "$calls" "--entrypoint nice"
assert_file_has "the work directory is mounted" "$calls" "-v $FCH:/work"
assert_file_has "the extra dependencies are installed by hash" "$calls" "--require-hashes --no-deps --only-binary=:all: --target /work/deps"
assert_eq "the dependencies install once" 1 "$(count "$calls" "pip install")"
assert_file_has "the large-v3 revision is pinned" "$LOG/curl.calls" "Systran/faster-whisper-large-v3/resolve/edaa852ec7e145841d8ffdb056a99866b5f0a478/model.bin"
assert_file_has "the turbo revision is pinned" "$LOG/curl.calls" "faster-whisper-large-v3-turbo/resolve/0a363e9161cbc7ed1431c9597a8ceaf0c4f78fcf/model.bin"
assert_file_has "the language model revision is pinned" "$LOG/curl.calls" "lang-id-voxlingua107-ecapa/resolve/0253049ae131d6a4be1c4f0d8b0ff483a0f8c8e9/classifier.ckpt"
assert_file_has "large-v3 alone is on disk for its step" "$LOG/models-at-large-v3" "large-v3"
assert_file_lacks "turbo is not fetched before large-v3 is deleted" "$LOG/models-at-large-v3" "turbo"
assert_file_has "turbo alone is on disk for its step" "$LOG/models-at-turbo" "turbo"
assert_file_lacks "large-v3 is deleted before turbo is fetched" "$LOG/models-at-turbo" "large-v3"
assert_file_missing "large-v3 is deleted afterwards" "$FCH/models/large-v3"
assert_file_missing "turbo is deleted afterwards" "$FCH/models/turbo"
assert_file_exists "the language model stays" "$FCH/models/voxlingua107/classifier.ckpt"
assert_contains "the report is printed last" "$out" "REPORT PRINTED"
assert_file_exists "the code is staged for the container" "$FCH/code/bench.py"
assert_file_exists "the checker's helpers are staged" "$FCH/code/line_check.py"

echo "== a stray models directory in the environment"
fresh
MODELS_DIR="$TMP/stray" FORCED_CHECK_MODELS_DIR="$TMP/stray2" run > /dev/null
assert_file_exists "the server's models stay in \$FC/models" "$FCH/models/voxlingua107/classifier.ckpt"
assert_file_missing "neither stray directory is used" "$TMP/stray"
assert_file_missing "nor the bench-mac one" "$TMP/stray2"
fresh
run > /dev/null

echo "== resume"
before="$(count "$calls" "bench.py whisper")"
out="$(run)"
assert_contains "step A is not run again" "$out" "step A: done already"
assert_contains "large-v3 is not run again" "$out" "large-v3: done already"
assert_eq "no whisper step ran again" "$before" "$(count "$calls" "bench.py whisper")"
assert_eq "the dependencies are not installed again" 1 "$(count "$calls" "pip install")"

echo "== summary"
reports="$(count "$calls" "bench.py report")"
runs="$(count "$calls" "run --rm")"
out="$(STUB_DF_KB=1 run summary)"
assert_contains "summary prints the report" "$out" "REPORT PRINTED"
assert_eq "summary runs the report once" $((reports + 1)) "$(count "$calls" "bench.py report")"
assert_eq "summary starts nothing else" $((runs + 1)) "$(count "$calls" "run --rm")"

echo "== a model that fails"
fresh
out="$(STUB_FAIL_MODEL=turbo run)"
assert_contains "the failure is named" "$out" "turbo: FAILED with exit 137"
assert_eq "its failure is recorded" "exit 137" "$(cat "$FCH/out/whisper-turbo.failed")"
assert_file_exists "the other model's result stays" "$FCH/out/whisper-large-v3.json"
assert_file_missing "the failed model is still deleted" "$FCH/models/turbo"
assert_contains "the report still runs" "$out" "REPORT PRINTED"

echo "== a model whose hash does not match"
fresh
out="$(STUB_SHA=bad run)"
assert_contains "a mismatch stops the run" "$out" "SHA-256 MISMATCH for speechbrain/lang-id-voxlingua107-ecapa/classifier.ckpt"
assert_file_missing "the bad file is removed" "$FCH/models/voxlingua107/classifier.ckpt"
assert_file_missing "no step ran" "$FCH/out/map.json"

echo "== a viewing"
fresh
touch "$LOG/ffmpeg.on"
out="$(run)"
assert_contains "it waits while an ffmpeg runs" "$out" "an ffmpeg is running in cinefilm; waiting 30 s"
assert_file_exists "and then runs" "$FCH/out/map.json"

finish_tests
