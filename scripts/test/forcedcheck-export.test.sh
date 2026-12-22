#!/bin/bash
# Tests for scripts/forcedcheck/export.sh (the forced-check export, run on the server) against a stub `docker` on PATH:
# no Docker, no database. The stub answers each query by its text and logs every call, so the tests can show that only
# SELECTs are sent.

set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "${HERE}/../.." && pwd)"
# shellcheck source=/dev/null
. "${HERE}/helpers.sh"

TMP="$(cd -P "$(mktemp -d)" && pwd -P)"
trap 'rm -rf "$TMP"' EXIT
BIN="$TMP/bin"
LOG="$TMP/log"
WORK="$TMP/work"
mkdir -p "$BIN" "$LOG" "$WORK"

cat > "$BIN/docker" <<'STUB'
#!/bin/bash
all="$*"
echo "$all" >> "$STUB_LOG/docker.calls"
stdin=""
[ "$2" = "-i" ] && stdin="$(cat)"
echo "$stdin" >> "$STUB_LOG/docker.stdin"
case "$*" in
    *"'media_file_id', m.id"*) [ -n "${STUB_EMPTY:-}" ] || { echo '{"media_file_id": 1, "server_path": "/media/Shrek.mkv"}'; echo '{"media_file_id": 2, "server_path": "/media/Marigold.mkv"}'; } ;;
    *"'sidecar_id', s.id"*) echo '{"sidecar_id": 144, "media_file_id": 1, "offset_ms": 0, "cue_count": 3}'; echo '{"sidecar_id": 199, "media_file_id": 2, "offset_ms": 250, "cue_count": 4}' ;;
    *"cues_text FROM subtitle_sidecar WHERE id = "*) printf '1\n00:00:01,000 --> 00:00:03,000\nCues of %s\n' "${all##*id = }" ;;
    *) case "$stdin" in *json_agg*) echo "${STUB_STRETCHES-[{\"start_ms\": 1000, \"end_ms\": 3000}]}" ;; esac ;;
esac
STUB
chmod +x "$BIN/docker"

run() { (cd "$WORK" && PATH="$BIN:$PATH" STUB_LOG="$LOG" bash "$REPO/scripts/forcedcheck/export.sh" "$@" 2>&1); }
fresh() { rm -rf "$LOG" "$WORK"; mkdir -p "$LOG" "$WORK"; }

echo "== arguments"
fresh
assert_contains "no arguments: the usage is printed" "$(run)" "usage: export.sh kcheck | export.sh"
assert_eq "no arguments is refused" 1 "$(run > /dev/null; echo $?)"
assert_contains "an id must be a number" "$(run --sidecar "1;DROP TABLE x")" "not an id"
assert_contains "an edition id must be a number" "$(run --edition abc)" "not an id"
assert_contains "kcheck takes no ids" "$(run kcheck --sidecar 5)" "usage:"
assert_contains "an unknown flag is refused" "$(run --nonsense)" "usage:"
assert_contains "a flag without its value is refused" "$(run --sidecar)" "usage:"
assert_file_missing "nothing was queried" "$LOG/docker.calls"
assert_file_missing "nothing was written" "$WORK/export"

echo "== kcheck"
fresh
out="$(run kcheck)"
assert_file_has "the database container's psql is used" "$LOG/docker.calls" "exec -i cinefilm-db psql -U cinefilm -d cinefilm -v ON_ERROR_STOP=1 -q"
assert_file_has "the films are Shrek's and Marigold's sidecars'" "$LOG/docker.calls" "WHERE id IN (144,199))"
assert_eq "one film line per film" 2 "$(wc -l < "$WORK/export/films.jsonl" | tr -d ' ')"
assert_file_has "the film's path is as the server sees it" "$WORK/export/films.jsonl" '"server_path": "/media/Shrek.mkv"'
assert_file_has "size, duration and streams are asked for" "$LOG/docker.calls" "'size_bytes', m.size_bytes, 'duration_ms', m.duration_ms"
assert_file_has "the audio streams are asked for" "$LOG/docker.calls" "FROM audio_stream a WHERE a.media_file_id = m.id"
assert_file_has "each sidecar's origin, kind, presence, whole_edition and whether the owner chose or verified it are asked for" "$LOG/docker.calls" "'origin', s.origin, 'kind', s.kind, 'presence', s.presence, 'whole_edition', s.whole_edition, 'owner_chosen', s.owner_chosen_at IS NOT NULL, 'owner_verified', s.owner_verified_at IS NOT NULL) FROM subtitle_sidecar s"
assert_file_has "the sidecar offsets are exported" "$WORK/export/sidecars.jsonl" '"offset_ms": 250'
assert_file_has "Shrek's cues, as served" "$WORK/export/cues/144.srt" "Cues of 144"
assert_file_has "Marigold's cues, as served" "$WORK/export/cues/199.srt" "Cues of 199"
assert_file_has "K0's stretch query is sent" "$LOG/docker.stdin" "md5(x->>'start_ms') LIMIT 10"
assert_file_has "its stretches are saved" "$WORK/export/kcheck-144.json" '"start_ms": 1000'
assert_eq "only SELECTs are sent: no write statement in any query" 0 "$(grep -c -i -E '\b(insert|update|delete|drop|alter|truncate|create)\b' "$LOG/docker.calls" "$LOG/docker.stdin" | awk -F: '{s += $NF} END {print s + 0}')"
assert_contains "the scp line copies the directory to workhorse's home" "$out" "scp -3 -r <dockermacmini>:\"$WORK/export\" <workhorse>:\"/Volumes/MediaBackup/forced-check/\""
assert_eq "the scp line is the only thing on stdout" 1 "$(cd "$WORK" && PATH="$BIN:$PATH" STUB_LOG="$LOG" bash "$REPO/scripts/forcedcheck/export.sh" kcheck 2> /dev/null | wc -l | tr -d ' ')"

echo "== no stretches for Shrek"
fresh
assert_contains "an empty stretch list stops the export" "$(STUB_STRETCHES='' run kcheck)" "no stretches for sidecar 144"

echo "== sidecars and editions"
fresh
out="$(FORCED_CHECK_WORKHORSE_HOME=/Volumes/Big/fc run --sidecar 7 --edition 3 --edition 4 --out "$WORK/mine")"
assert_file_has "a sidecar names its file" "$LOG/docker.calls" "WHERE id IN (7))"
assert_file_has "an edition names its present ORIGINAL files" "$LOG/docker.calls" "m.edition_id IN (3,4) AND m.kind = 'ORIGINAL' AND m.presence = 'PRESENT'"
assert_file_has "an edition's FORCED sidecars are exported too" "$LOG/docker.calls" "s.kind = 'FORCED' AND s.presence = 'PRESENT'"
assert_file_exists "--out names the directory" "$WORK/mine/films.jsonl"
assert_file_missing "no stretches without kcheck" "$WORK/mine/kcheck-144.json"
assert_contains "the destination can be changed" "$out" "<workhorse>:\"/Volumes/Big/fc/\""

echo "== nothing found"
fresh
assert_contains "no file for the ids is an error" "$(STUB_EMPTY=1 run --edition 99)" "no media file found for the ids given"
assert_eq "and it exits 1" 1 "$(STUB_EMPTY=1 run --edition 99 > /dev/null; echo $?)"

finish_tests
