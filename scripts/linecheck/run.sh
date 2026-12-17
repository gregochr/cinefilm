#!/bin/bash
# The line-check kit's driver (owner-run, on the server): docs/engineering/dev-and-testing.md "The line-check kit" and
# docs/engineering/forced-line-check-plan.md. Read-only: it changes nothing in the library or the database.
#
#   run.sh kcheck        K-check (a) on Shrek's ten speech-map stretches, (b) on sidecar 199
#   run.sh ID...         only the named sidecar ids (a done id is skipped)
#   run.sh all           every present FORCED OPENSUBTITLES download of a single-file edition
#   run.sh summary       id, eligible, heard, score, refused (and tainted) per file done
#
# Everything it reads or writes is in ~/line-check/ (in/ models/ out/): the files hold film paths and subtitle text.

set -uo pipefail

LC="${LINECHECK_HOME:-$HOME/line-check}"
HERE="$(cd "$(dirname "$0")" && pwd)"
CONTAINER="${CINEFILM_CONTAINER:-cinefilm}"
DB_CONTAINER="${CINEFILM_DB_CONTAINER:-cinefilm-db}"
WORK=/app/cache/line-check
PY=/app/speechmap/venv/bin/python
REV=536b0662742c02347bc0e980a01041f333bce120
MODEL_BYTES=483546902
RESULTS="$LC/out/results.jsonl"
CHILD=0

die() { echo "line-check: $*" >&2; exit 1; }

psql_ro() { docker exec -i "$DB_CONTAINER" psql -U cinefilm -d cinefilm -v ON_ERROR_STOP=1 -q "$@"; }

ffmpeg_running() { docker top "$CONTAINER" 2>/dev/null | grep -qiE 'ffmpeg|ffprobe'; }

wait_idle() {
    while ffmpeg_running; do
        echo "an ffmpeg is running in $CONTAINER; waiting 30 s" >&2
        sleep 30
    done
}

stop_child() {
    # The python runs in the container: ending the docker client alone leaves it running. The bracket keeps the
    # pattern from matching this shell's own command line.
    [[ "$CHILD" -gt 0 ]] && kill "$CHILD" 2>/dev/null
    docker exec "$CONTAINER" sh -c 'for p in /proc/[0-9]*; do grep -qa "line_chec[k].py" "$p/cmdline" 2>/dev/null && kill "${p#/proc/}"; done' 2>/dev/null
    exit 130
}
trap stop_child INT TERM

fetch_model() {
    local dest="$LC/models/small" name sum
    mkdir -p "$dest" "$LC/in/srt" "$LC/out/log"
    while read -r name sum; do
        if [[ -f "$dest/$name" ]] && echo "$sum  $dest/$name" | sha256sum -c - >/dev/null 2>&1; then continue; fi
        echo "fetching small/$name" >&2
        curl --proto '=https' --proto-redir '=https' --tlsv1.2 -fsSL --retry 3 -o "$dest/$name" \
            "https://huggingface.co/Systran/faster-whisper-small/resolve/$REV/$name" || die "download of $name failed"
        echo "$sum  $dest/$name" | sha256sum -c - || die "SHA-256 MISMATCH for small/$name: refusing to continue"
    done <<EOF
model.bin 3e305921506d8872816023e4c273e75d2419fb89b24da97b4fe7bce14170d671
config.json b55496ac7940a7ae47d2c01eab40edfd8701feec1229d9cce3b40014383fb828
tokenizer.json fb7b63191e9bb045082c79fd742a3106a12c99513ab30df4a0d47fa6cb6fd0ab
vocabulary.txt 34ce3fe1c5041027b3f8d42912270993f986dbc4bb34cf27f951e34a1e453913
EOF
}

# The scripts every time (they may have changed); the model once.
stage_container() {
    local size
    [[ -f "$HERE/line_check.py" ]] || die "line_check.py must sit beside run.sh ($HERE)"
    docker exec "$CONTAINER" test -f /app/speechmap/speech_map.py || die "no /app/speechmap/speech_map.py in $CONTAINER (line_check.py imports choose_stream from it)"
    docker exec "$CONTAINER" mkdir -p "$WORK/models" "$WORK/srt" || die "cannot make $WORK in $CONTAINER"
    docker cp "$HERE/line_check.py" "$CONTAINER:$WORK/line_check.py" || die "cannot copy line_check.py"
    size="$(docker exec "$CONTAINER" stat -c %s "$WORK/models/small/model.bin" 2>/dev/null)"
    if [[ "$size" != "$MODEL_BYTES" ]]; then
        docker cp "$LC/models/small" "$CONTAINER:$WORK/models/" || die "cannot copy the model"
    fi
}

# list.tsv: id, offset_ms, path (relative to the library root, which the container sees as /media).
export_list() {
    psql_ro <<'SQL' > "$LC/in/list.tsv" || die "the export failed"
\copy (SELECT s.id, s.offset_ms, m.path FROM subtitle_sidecar s JOIN media_file m ON m.id = s.media_file_id WHERE s.kind = 'FORCED' AND s.origin = 'OPENSUBTITLES' AND s.presence = 'PRESENT' AND m.kind = 'ORIGINAL' AND m.presence = 'PRESENT' AND (SELECT count(*) FROM media_file o WHERE o.edition_id = m.edition_id AND o.kind = 'ORIGINAL') = 1 ORDER BY s.id) TO STDOUT
SQL
    wc -l "$LC/in/list.tsv" >&2
}

# lookup ID: sets OFFSET and MEDIA (the container's path) from list.tsv.
lookup() {
    local id off path
    OFFSET="" MEDIA=""
    while IFS=$'\t' read -r id off path; do
        if [[ "$id" = "$1" ]]; then OFFSET="$off"; MEDIA="/media/${path#/}"; return 0; fi
    done < "$LC/in/list.tsv"
    return 1
}

# run_py OUTFILE ARGS...: the python in the container at nice 19, one ffmpeg check per 15 s while it runs.
# TAINTED is "true" when a foreign ffmpeg appeared during the run. Returns the python's exit code.
run_py() {
    local out="$1" rc
    shift
    wait_idle
    TAINTED=false
    docker exec "$CONTAINER" nice -n 19 "$PY" -B "$WORK/line_check.py" "$@" < /dev/null > "$out" 2> "$out.err" &
    CHILD=$!
    while kill -0 "$CHILD" 2>/dev/null; do
        sleep 15
        if ffmpeg_running; then TAINTED=true; fi
    done
    wait "$CHILD"
    rc=$?
    CHILD=0
    return "$rc"
}

done_already() { [[ -f "$RESULTS" ]] && grep -q "^{\"id\": \"$1\"," "$RESULTS"; }

# check_id ID OUTFILE: the line check of one sidecar into OUTFILE (always run; no resume logic). Sets TAINTED.
check_id() {
    local id="$1"
    [[ "$id" =~ ^[0-9]+$ ]] || die "not a sidecar id: $id"
    lookup "$id" || { echo "$id: not in the export (not a present forced download of a single-file edition)" >&2; return 2; }
    psql_ro -At -c "SELECT cues_text FROM subtitle_sidecar WHERE id = $id" < /dev/null > "$LC/in/srt/$id.srt" || die "export of $id failed"
    docker cp "$LC/in/srt/$id.srt" "$CONTAINER:$WORK/srt/$id.srt" || die "cannot copy the cues of $id"
    echo "$id: running ($MEDIA)" >&2
    if ! run_py "$2" --media "$MEDIA" --model-dir "$WORK/models/small" \
        --srt "$WORK/srt/$id.srt" --offset-ms "$OFFSET" --id "$id"; then
        echo "$id: FAILED, see $2.err" >&2
        return 1
    fi
}

run_one() {
    local id="$1" line rc
    if done_already "$id"; then echo "$id: done already" >&2; return 0; fi
    check_id "$id" "$LC/out/log/$id.json"
    rc=$?
    [[ "$rc" -eq 2 ]] && { echo "$id: skipped" >&2; return 0; }
    [[ "$rc" -eq 0 ]] || return 1
    line="$(cat "$LC/out/log/$id.json")"
    printf '%s, "tainted": %s}\n' "${line%\}}" "$TAINTED" >> "$RESULTS"
    echo "$id: done (tainted: $TAINTED)" >&2
}

pyin() { docker exec -i "$CONTAINER" "$PY" -B -c "$1"; }

summary() {
    [[ -f "$RESULTS" ]] || die "no results yet"
    pyin '
import json, sys
print("id\teligible\theard\tscore\trefused\terrors\ttainted\twall_s")
for l in sys.stdin:
    r = json.loads(l)
    print("%s\t%d\t%d\t%.3f\t%s\t%d\t%s\t%.0f" % (r["id"], r["eligible"], r["heard"], r["score"], r["refused"], r.get("errors", 0), r["tainted"], r["wall_seconds"]))
' < "$RESULTS"
}

kcheck() {
    local media
    export_list
    lookup 144 || die "sidecar 144 (Shrek) is not in the export"
    media="$MEDIA"
    # Ten 2-4 s stretches of its speech map with p_en >= 0.9, spread by a hash of the start.
    psql_ro -At <<'SQL' > "$LC/in/kcheck-144.json" || die "the stretch export failed"
SELECT json_agg(json_build_object('start_ms', s, 'end_ms', e)) FROM (SELECT (x->>'start_ms')::bigint AS s, (x->>'end_ms')::bigint AS e FROM speech_map sm, jsonb_array_elements(sm.stretches::jsonb) x WHERE sm.model = 'tiny' AND sm.media_file_id = (SELECT media_file_id FROM subtitle_sidecar WHERE id = 144) AND (x->>'p_en')::float >= 0.9 AND (x->>'end_ms')::bigint - (x->>'start_ms')::bigint BETWEEN 2000 AND 4000 ORDER BY md5(x->>'start_ms') LIMIT 10) t;
SQL
    docker cp "$LC/in/kcheck-144.json" "$CONTAINER:$WORK/kcheck-144.json" || die "cannot copy the stretches"
    echo "K-check (a): Shrek's stretches" >&2
    run_py "$LC/out/kcheck-a.json" --media "$media" --model-dir "$WORK/models/small" \
        --kcheck-stretches "$WORK/kcheck-144.json" || die "K-check (a) failed, see $LC/out/kcheck-a.json.err"
    pyin '
import json, sys
s = json.load(sys.stdin)["stretches"]
ok = sum(1 for x in s if x["lang"] == "en" and x["p"] >= 0.8)
for x in s:
    print(x["start_ms"], x["end_ms"], x["lang"], round(x["p"], 3))
print("K-check (a): %d of %d detected as en with p >= 0.8 (need 9 of 10): %s" % (ok, len(s), "PASS" if len(s) == 10 and ok >= 9 else "FAIL"))
' < "$LC/out/kcheck-a.json"
    echo "K-check (b): sidecar 199 (its own file, never results.jsonl)" >&2
    check_id 199 "$LC/out/kcheck-b.json" || die "K-check (b) failed"
    pyin '
import json, sys
r = json.loads(sys.stdin.readline())
lines = [x for x in r["lines"] if x["eligible"]]
non = sum(1 for x in lines if x["lang"] != "en")
share = non / len(lines) if lines else 0
print("K-check (b): %d eligible lines (need 13), %d detected as not en = %.0f%% (need 80%%), %d errors: %s" % (len(lines), non, share * 100, r.get("errors", 0), "PASS" if len(lines) == 13 and share >= 0.8 and not r.get("errors") else "FAIL"))
' < "$LC/out/kcheck-b.json"
}

main() {
    case "${1:-}" in
        summary) summary; return ;;
        "") die "usage: run.sh kcheck | ID... | all | summary" ;;
    esac
    command -v docker >/dev/null || die "docker not found"
    ffmpeg_running && die "an ffmpeg is running in $CONTAINER; start when it has finished"
    mkdir -p "$LC/in/srt" "$LC/out/log"
    fetch_model
    stage_container
    case "$1" in
        kcheck) kcheck ;;
        all)
            export_list
            mapfile -t ids < <(cut -f1 "$LC/in/list.tsv")
            for id in "${ids[@]}"; do run_one "$id"; done
            ;;
        *)
            export_list
            for id in "$@"; do run_one "$id"; done
            ;;
    esac
}

main "$@"
