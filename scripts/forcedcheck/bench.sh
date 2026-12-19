#!/bin/bash
# The forced-check cost bench's driver (owner-run, on the server): docs/engineering/dev-and-testing.md "The forced-check
# bench" and docs/engineering/forced-baseline-plan.md (Proof step 0). Read-only: it changes nothing in the library or the
# database, and never runs anything inside the live cinefilm container.
#
#   bench.sh            every step (a step whose result file exists is skipped; delete it to run the step again)
#   bench.sh summary    the projection again, from the saved JSON
#
# Everything it reads or writes is in ~/forced-check/ (models/ deps/ in/ out/ code/): the files hold film paths and
# subtitle text. The python runs in `docker run --rm` of the deployed app image (its speech-map venv), capped at 4 GB
# and BENCH_CPUS cores (default 2), with no network, the library mounted read-only, at nice 19.

set -uo pipefail

FC="${FORCEDCHECK_HOME:-$HOME/forced-check}"
HERE="$(cd "$(dirname "$0")" && pwd)"
CONTAINER="${CINEFILM_CONTAINER:-cinefilm}"
DB_CONTAINER="${CINEFILM_DB_CONTAINER:-cinefilm-db}"
BENCH_CPUS="${BENCH_CPUS:-2}"
MEDIA_DIR="${BENCH_MEDIA_DIR:-/mnt/workhorse-films}"
VERSION_FILE="${CINEFILM_VERSION_FILE:-$HOME/cinefilm/.deployed-version}"
PY=/app/speechmap/venv/bin/python
MIN_FREE_KB=$((11 * 1024 * 1024))
RUN_NAME=forced-check-bench
LOCK_SUM=""
WATCH=0

die() { echo "forced-check bench: $*" >&2; exit 1; }

psql_ro() { docker exec -i "$DB_CONTAINER" psql -U cinefilm -d cinefilm -v ON_ERROR_STOP=1 -q "$@"; }

ffmpeg_running() { docker top "$CONTAINER" 2>/dev/null | grep -qiE 'ffmpeg|ffprobe'; }

wait_idle() {
    while ffmpeg_running; do
        echo "an ffmpeg is running in $CONTAINER; waiting 30 s" >&2
        sleep 30
    done
}

cleanup() {
    [[ "$WATCH" -gt 0 ]] && kill "$WATCH" 2>/dev/null
    rm -f "$FC/out/.pause"
    docker kill "$RUN_NAME" >/dev/null 2>&1
}
stop() { cleanup; exit 130; }
trap stop INT TERM

# While an ffmpeg runs in the app container, the python (which cannot see it) waits at its next clip or batch.
start_watcher() {
    (
        while :; do
            if ffmpeg_running; then touch "$FC/out/.pause"; else rm -f "$FC/out/.pause"; fi
            sleep 10
        done
    ) &
    WATCH=$!
}

check_disk() {
    local kb
    kb="$(df -Pk / | awk 'NR == 2 {print $4}')"
    [[ "$kb" =~ ^[0-9]+$ ]] || die "cannot read the free space of / from df"
    if [[ "$kb" -lt "$MIN_FREE_KB" ]]; then
        die "only $((kb / 1024 / 1024)) G free on / ($kb KB); the bench needs 11 G. Free space first (operations.md)"
    fi
    echo "free on /: $((kb / 1024 / 1024)) G" >&2
}

# fetch_repo REPO REVISION DEST, with "file sha256" lines on stdin: each file at the pinned revision, SHA-256 checked.
fetch_repo() {
    local repo="$1" rev="$2" dest="$3" name sum
    mkdir -p "$dest"
    while read -r name sum; do
        if [[ -f "$dest/$name" ]] && echo "$sum  $dest/$name" | sha256sum -c - >/dev/null 2>&1; then continue; fi
        echo "fetching $repo/$name" >&2
        curl --proto '=https' --proto-redir '=https' --tlsv1.2 -fsSL --retry 3 -o "$dest/$name" \
            "https://huggingface.co/$repo/resolve/$rev/$name" || die "download of $repo/$name failed"
        if ! echo "$sum  $dest/$name" | sha256sum -c - >&2; then
            rm -f "$dest/$name"
            die "SHA-256 MISMATCH for $repo/$name: refusing to continue"
        fi
    done
}

fetch_lid() {
    fetch_repo speechbrain/lang-id-voxlingua107-ecapa 0253049ae131d6a4be1c4f0d8b0ff483a0f8c8e9 "$FC/models/voxlingua107" <<EOF
classifier.ckpt a50d9024ff58d317031c9787d4c6c614d454a87a8ef32f9d36338cd3ff57adbc
embedding_model.ckpt ab750d5c06d713477045fa798fab5d33e959dbc0dfe4de510a9a47844c79a19a
hyperparams.yaml 88fec9791a8416a152fb10834327e18d38e5bf7a351e9b714e08cdc4af05de6f
label_encoder.txt 9f566d83c4f19168be4a0bf86c0c7dac7d3264a95105bcbf33a7c32b83ccc17f
normalizer.ckpt c369e01dfa2e0d84c6b116f33c7b94f1fe28c061642086538e93cde3d97c26ef
EOF
}

fetch_large_v3() {
    fetch_repo Systran/faster-whisper-large-v3 edaa852ec7e145841d8ffdb056a99866b5f0a478 "$FC/models/large-v3" <<EOF
config.json a9306624f5ec14270a014b647e5c316b6e03a662c369758d1b90697a7b0655b9
preprocessor_config.json 7ccc62c6f2765af1f3b46c00c9b5894426835a05021c8b9c01eecb6dfb542711
tokenizer.json 6d8cbd7cd0d8d5815e478dac67b85a26bbe77c1f5e0c6d76d1ce2abc0e5f21ca
vocabulary.json c69260f2ab26d659b7c398f9a2b2b48ed0df16c3b47d7326782fd9cba71690c1
model.bin 69f74147e3334731bc3a76048724833325d2ec74642fb52620eda87352e3d4f1
EOF
}

# mobiuslabsgmbh/faster-whisper-large-v3-turbo, the repo faster-whisper itself names for "turbo"; Hugging Face has
# renamed its owner to dropbox-dash, which is the name that resolves without a redirect.
fetch_turbo() {
    fetch_repo dropbox-dash/faster-whisper-large-v3-turbo 0a363e9161cbc7ed1431c9597a8ceaf0c4f78fcf "$FC/models/turbo" <<EOF
config.json b0253ea6c0d3bea6b1e19e91a02acfd3b53f4467362efcb5a3e6b16c9b3a9b7e
preprocessor_config.json 7ccc62c6f2765af1f3b46c00c9b5894426835a05021c8b9c01eecb6dfb542711
tokenizer.json 297b13372ac43916285644fb9687add3cc62ee2a1adb60da3dc25cc94c1871fd
vocabulary.json c69260f2ab26d659b7c398f9a2b2b48ed0df16c3b47d7326782fd9cba71690c1
model.bin e76620f83d5f5b69efd3d87e3dc180c1bd21df9fbebacfd4335e5e1efcc018da
EOF
}

# The database export (read-only): Shrek's file, the forced files' cues, the candidates per film, the film count.
export_inputs() {
    local path
    path="$(psql_ro -At -c "SELECT m.path FROM subtitle_sidecar s JOIN media_file m ON m.id = s.media_file_id WHERE s.id = 144" < /dev/null)" \
        || die "the export of Shrek's path failed"
    [[ -n "$path" ]] || die "sidecar 144 (Shrek) is not in the database"
    echo "/media/${path#/}" > "$FC/in/shrek.path"
    psql_ro -At -c "SELECT json_build_object('offset_ms', s.offset_ms, 'cues_text', s.cues_text) FROM subtitle_sidecar s JOIN media_file m ON m.id = s.media_file_id WHERE s.kind = 'FORCED' AND s.presence = 'PRESENT' AND s.cues_text IS NOT NULL AND m.kind = 'ORIGINAL' AND m.presence = 'PRESENT' AND (SELECT count(*) FROM media_file o WHERE o.edition_id = m.edition_id AND o.kind = 'ORIGINAL') = 1 ORDER BY s.id" \
        < /dev/null > "$FC/in/forced.jsonl" || die "the export of the forced files failed"
    psql_ro -At -c "SELECT n FROM (SELECT CASE WHEN btrim(os_candidates) LIKE '[%' THEN jsonb_array_length(os_candidates::jsonb) END AS n FROM film WHERE os_candidates IS NOT NULL) t WHERE n > 0" \
        < /dev/null > "$FC/in/os.txt" || die "the export of the candidate counts failed"
    psql_ro -At -c "SELECT count(*) FROM film" < /dev/null > "$FC/in/films.txt" || die "the film count failed"
    echo "exported: $(wc -l < "$FC/in/forced.jsonl" | tr -d ' ') forced files, $(wc -l < "$FC/in/os.txt" | tr -d ' ') films with candidates, $(tr -d ' \n' < "$FC/in/films.txt") films" >&2
}

# The scripts every time (they may have changed).
stage_code() {
    local f
    mkdir -p "$FC/code"
    for f in bench.py bench-requirements.lock; do
        [[ -f "$HERE/$f" ]] || die "$f must sit beside bench.sh ($HERE)"
        cp "$HERE/$f" "$FC/code/$f" || die "cannot copy $f"
    done
    # line_check.py sits beside bench.sh on the server (scp'd there) and in ../linecheck in a checkout.
    for f in "$HERE/line_check.py" "$HERE/../linecheck/line_check.py"; do
        if [[ -f "$f" ]]; then cp "$f" "$FC/code/line_check.py" || die "cannot copy line_check.py"; break; fi
    done
    [[ -f "$FC/code/line_check.py" ]] || die "line_check.py must sit beside bench.sh ($HERE)"
    LOCK_SUM="$(sha256sum "$FC/code/bench-requirements.lock" | cut -d' ' -f1)"
}

# image_run NETWORK_OPTION...: docker run of the deployed image's venv python, as the host user so ~/forced-check stays ours.
image_base() {
    docker run --rm --init --name "$RUN_NAME" --user "$(id -u):$(id -g)" -e HOME=/tmp -e PYTHONDONTWRITEBYTECODE=1 \
        -v "$FC:/work" --memory 4g --memory-swap 4g --cpus "$BENCH_CPUS" "$@"
}

# bench_py ARGS...: bench.py with no network, the library read-only at /media, at nice 19.
bench_py() {
    image_base --network none -e PYTHONPATH=/work/deps:/work/code:/app/speechmap -e HF_HUB_OFFLINE=1 \
        --mount "type=bind,source=$MEDIA_DIR,target=/media,readonly,bind-propagation=rslave" \
        --entrypoint nice "$IMAGE" -n 19 "$PY" -B /work/code/bench.py "$@"
}

# The extra dependencies, once per lock file: --require-hashes, wheels only, into ~/forced-check/deps.
install_deps() {
    if [[ -f "$FC/deps/.installed" ]] && [[ "$(cat "$FC/deps/.installed")" = "$LOCK_SUM" ]]; then return 0; fi
    echo "installing SpeechBrain and CPU PyTorch into $FC/deps (about 1 GB, once)" >&2
    rm -rf "${FC:?}/deps"
    mkdir -p "$FC/deps"
    image_base --entrypoint "$PY" "$IMAGE" -m pip install --no-cache-dir --require-hashes --no-deps --only-binary=:all: \
        --target /work/deps --extra-index-url https://download.pytorch.org/whl/cpu -r /work/code/bench-requirements.lock \
        || die "the dependency install failed"
    echo "$LOCK_SUM" > "$FC/deps/.installed"
}

# whisper_step NAME: fetch the model, run step B, delete the model (the two models are never on disk together).
whisper_step() {
    local name="$1" rc
    if [[ -f "$FC/out/whisper-$name.json" ]]; then echo "$name: done already" >&2; return 0; fi
    wait_idle
    case "$name" in
        large-v3) fetch_large_v3 ;;
        turbo) fetch_turbo ;;
    esac
    echo "$name: step B" >&2
    rm -f "$FC/out/whisper-$name.failed"
    bench_py whisper --media "$MEDIA_PATH" --map /work/out/map.json --model "$name" --model-dir "/work/models/$name" \
        --out "/work/out/whisper-$name.json" --threads "$BENCH_CPUS" < /dev/null 2>&1 | tee "$FC/out/whisper-$name.log" >&2
    rc=${PIPESTATUS[0]}
    if [[ "$rc" -ne 0 ]]; then
        echo "$name: FAILED with exit $rc (137 means the 4 GB cap killed it); see $FC/out/whisper-$name.log" >&2
        echo "exit $rc" > "$FC/out/whisper-$name.failed"
    fi
    rm -rf "${FC:?}/models/$name"
    return 0
}

report() {
    bench_py report --in-dir /work/in --out-dir /work/out < /dev/null || die "the report failed"
    echo "full detail: $FC/out/bench.json" >&2
}

main() {
    case "${1:-}" in
        summary|"" ) ;;
        *) die "usage: bench.sh | bench.sh summary" ;;
    esac
    [[ $# -le 1 ]] || die "usage: bench.sh | bench.sh summary"
    [[ "$BENCH_CPUS" =~ ^[1-9][0-9]*$ ]] || die "BENCH_CPUS must be a whole number of cores, not '$BENCH_CPUS'"
    if [[ "${1:-}" != summary ]]; then check_disk; fi
    command -v docker >/dev/null || die "docker not found"
    [[ -s "$VERSION_FILE" ]] || die "no deployed version in $VERSION_FILE"
    IMAGE="${BENCH_IMAGE:-ghcr.io/gregochr/cinefilm:$(tr -d '[:space:]' < "$VERSION_FILE")}"
    mkdir -p "$FC/in" "$FC/out" "$FC/models" "$FC/code"
    trap cleanup EXIT
    if [[ "${1:-}" = summary ]]; then
        [[ -f "$FC/out/map.json" ]] || die "no results yet ($FC/out/map.json)"
        stage_code
        report
        return
    fi
    echo "image: $IMAGE, $BENCH_CPUS cores" >&2
    wait_idle
    stage_code
    export_inputs
    MEDIA_PATH="$(cat "$FC/in/shrek.path")"
    install_deps
    start_watcher
    if [[ -f "$FC/out/map.json" ]]; then
        echo "step A: done already" >&2
    else
        wait_idle
        fetch_lid
        echo "step A: Shrek's whole soundtrack" >&2
        bench_py map --media "$MEDIA_PATH" --lid-dir /work/models/voxlingua107 --out /work/out/map.json \
            --threads "$BENCH_CPUS" < /dev/null 2>&1 | tee "$FC/out/map.log" >&2
        [[ "${PIPESTATUS[0]}" -eq 0 ]] || die "step A failed; see $FC/out/map.log"
    fi
    whisper_step large-v3
    whisper_step turbo
    report
}

main "$@"
