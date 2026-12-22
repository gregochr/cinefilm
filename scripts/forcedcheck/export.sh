#!/bin/bash
# The forced-check kit's export (owner-run, on dockermacmini): docs/engineering/dev-and-testing.md "The forced-check kit
# (K1a)" and docs/engineering/forced-baseline-plan.md (Proof, the kit). Read-only: it only runs SELECTs in the database
# container and writes files under ./export/; it changes nothing in the library or the database, and holds no credentials.
#
#   export.sh kcheck                         Shrek (sidecar 144) and Marigold (sidecar 199) and Shrek's ten K-check stretches
#   export.sh [--sidecar ID]... [--edition ID]... [--out DIR]
#
# <out>/films.jsonl: per media file, one JSON line (media_file_id, edition_id, server_path as the server sees it,
#   size_bytes, duration_ms, files_in_edition, audio_streams); there is no stored "chosen" audio stream, so run-mac.sh
#   chooses it as the speech map does. A sidecar names its media file; an edition names its present ORIGINAL files.
# <out>/sidecars.jsonl and <out>/cues/<id>.srt: each named sidecar's served cues (cues_text), offset_ms, origin, kind, presence,
#   whole_edition, owner_chosen (whether the owner picked it in Admin) and owner_verified (said it looks right).
# <out>/kcheck-144.json: Shrek's ten 2-4 s stretches of its speech map with p_en >= 0.9 (K0's query), with kcheck.
# Then it prints the one scp -3 line that copies the directory to workhorse. The files hold film paths and subtitle text.

set -uo pipefail

DB_CONTAINER="${CINEFILM_DB_CONTAINER:-cinefilm-db}"
WORKHORSE_HOME="${FORCED_CHECK_WORKHORSE_HOME:-/Volumes/MediaBackup/forced-check}"
OUT="./export"
SIDECARS=""
EDITIONS=""
KCHECK=0

die() { echo "forced-check export: $*" >&2; exit 1; }

usage() { die "usage: export.sh kcheck | export.sh [--sidecar ID]... [--edition ID]... [--out DIR]"; }

psql_ro() { docker exec -i "$DB_CONTAINER" psql -U cinefilm -d cinefilm -v ON_ERROR_STOP=1 -q "$@"; }

# add_id LIST ID: the list with the id appended; the id must be a number.
add_id() {
    [[ "$2" =~ ^[0-9]+$ ]] || die "not an id: $2"
    echo "${1:+$1,}$2"
}

parse_args() {
    if [[ "${1:-}" = kcheck ]]; then KCHECK=1; shift; fi
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --sidecar) [[ $# -ge 2 ]] || usage; SIDECARS="$(add_id "$SIDECARS" "$2")" || exit 1; shift 2 ;;
            --edition) [[ $# -ge 2 ]] || usage; EDITIONS="$(add_id "$EDITIONS" "$2")" || exit 1; shift 2 ;;
            --out) [[ $# -ge 2 && -n "$2" ]] || usage; OUT="$2"; shift 2 ;;
            *) usage ;;
        esac
    done
    if [[ "$KCHECK" -eq 1 ]]; then
        [[ -z "$SIDECARS$EDITIONS" ]] || usage
        SIDECARS="144,199"
    fi
    [[ -n "$SIDECARS$EDITIONS" ]] || usage
}

# The media files named by a sidecar id or by an edition (its present ORIGINAL files).
films_where() {
    local w=""
    [[ -n "$SIDECARS" ]] && w="m.id IN (SELECT media_file_id FROM subtitle_sidecar WHERE id IN ($SIDECARS))"
    [[ -n "$EDITIONS" ]] && w="${w:+$w OR }(m.edition_id IN ($EDITIONS) AND m.kind = 'ORIGINAL' AND m.presence = 'PRESENT')"
    echo "$w"
}

# The sidecars named, and the FORCED ones present beside the named editions' files.
sidecars_where() {
    local w=""
    [[ -n "$SIDECARS" ]] && w="s.id IN ($SIDECARS)"
    [[ -n "$EDITIONS" ]] && w="${w:+$w OR }(s.kind = 'FORCED' AND s.presence = 'PRESENT' AND s.media_file_id IN (SELECT id FROM media_file WHERE edition_id IN ($EDITIONS)))"
    echo "$w"
}

export_films() {
    psql_ro -At -c "SELECT json_build_object('media_file_id', m.id, 'edition_id', m.edition_id, 'server_path', '/media/' || ltrim(m.path, '/'), 'size_bytes', m.size_bytes, 'duration_ms', m.duration_ms, 'files_in_edition', (SELECT count(*) FROM media_file o WHERE o.edition_id = m.edition_id AND o.kind = 'ORIGINAL'), 'audio_streams', (SELECT coalesce(json_agg(json_build_object('idx', a.idx, 'language', a.language, 'title', a.title, 'is_default', a.is_default) ORDER BY a.idx), '[]'::json) FROM audio_stream a WHERE a.media_file_id = m.id)) FROM media_file m WHERE $(films_where) ORDER BY m.id" \
        < /dev/null > "$OUT/films.jsonl" || die "the films export failed"
    [[ -s "$OUT/films.jsonl" ]] || die "no media file found for the ids given"
}

export_sidecars() {
    local id ids
    psql_ro -At -c "SELECT json_build_object('sidecar_id', s.id, 'media_file_id', s.media_file_id, 'offset_ms', s.offset_ms, 'cue_count', s.cue_count, 'origin', s.origin, 'kind', s.kind, 'presence', s.presence, 'whole_edition', s.whole_edition, 'owner_chosen', s.owner_chosen_at IS NOT NULL, 'owner_verified', s.owner_verified_at IS NOT NULL) FROM subtitle_sidecar s WHERE $(sidecars_where) ORDER BY s.id" \
        < /dev/null > "$OUT/sidecars.jsonl" || die "the sidecars export failed"
    ids="$(sed -n 's/.*"sidecar_id" *: *\([0-9][0-9]*\).*/\1/p' "$OUT/sidecars.jsonl")"
    for id in $ids; do
        psql_ro -At -c "SELECT cues_text FROM subtitle_sidecar WHERE id = $id" < /dev/null > "$OUT/cues/$id.srt" \
            || die "the cues of sidecar $id failed"
    done
}

# Ten 2-4 s stretches of Shrek's speech map with p_en >= 0.9, spread by a hash of the start (K0's query, unchanged).
export_kcheck_stretches() {
    psql_ro -At <<'SQL' > "$OUT/kcheck-144.json" || die "the stretch export failed"
SELECT json_agg(json_build_object('start_ms', s, 'end_ms', e)) FROM (SELECT (x->>'start_ms')::bigint AS s, (x->>'end_ms')::bigint AS e FROM speech_map sm, jsonb_array_elements(sm.stretches::jsonb) x WHERE sm.model = 'tiny' AND sm.media_file_id = (SELECT media_file_id FROM subtitle_sidecar WHERE id = 144) AND (x->>'p_en')::float >= 0.9 AND (x->>'end_ms')::bigint - (x->>'start_ms')::bigint BETWEEN 2000 AND 4000 ORDER BY md5(x->>'start_ms') LIMIT 10) t;
SQL
    [[ "$(cat "$OUT/kcheck-144.json")" = \[* ]] || die "no stretches for sidecar 144"
}

main() {
    parse_args "$@"
    command -v docker > /dev/null || die "docker not found"
    mkdir -p "$OUT/cues" || die "cannot create $OUT"
    export_films
    export_sidecars
    [[ "$KCHECK" -eq 1 ]] && export_kcheck_stretches
    echo "exported $(wc -l < "$OUT/films.jsonl" | tr -d ' ') film(s) and $(wc -l < "$OUT/sidecars.jsonl" | tr -d ' ') sidecar(s) to $OUT" >&2
    echo "copy it to workhorse (from the machine you ssh from):" >&2
    echo "scp -3 -r <dockermacmini>:\"$(cd "$OUT" && pwd -P)\" <workhorse>:\"$WORKHORSE_HOME/\""
}

main "$@"
