"""The forced-check kit's text match, K1c (docs/engineering/forced-baseline-plan.md, "The checker" step 5, "Text match first"), and what the
overnight queue (run-mac.sh queue) asks before each step. It asks whether a file's English turns up in the film's own transcript, all moved
by about the same amount: such a file subtitles English speech or song. No model, audio or network: the scan's words and the export's cues.

    forced_text.py text --export D --out-dir O --film-id N      writes O/film-<id>.text.json; exit 0 with a candidate left
                                                                to hear, 3 with none (all refused, or none exists)
    forced_text.py summary --out-dir O                          the printed lines again, from the saved JSON
    forced_text.py films --export D                             the export's film ids, in file order
    forced_text.py current --step scan|confirm|lines --export D --out-dir O --film-id N
                                                                exit 0 current, 4 current with some failed clips, 3 not

Only the words of unflagged segments count: Whisper can render foreign speech as English. A usable cue is eligible by K0's rule with at
least `min_content_words` distinct words outside its stop words. It is found at a time t when the transcript from t (a word of the cue's) to
t plus the cue's duration plus `slack_ms` holds enough of them. The shift is the distance (t - cue start) that the most cues agree on. The
printed lines hold no path, title or subtitle text.
"""
import argparse
import bisect
import itertools
import math
import os
import re
import statistics
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.append(HERE)

import forced_check as fc  # noqa: E402
import forced_lines as fl  # noqa: E402
import forced_score as fs  # noqa: E402

lc = fc.lc
BARS = {
    "min_content_words": 3,       # distinct words outside the stop words: of a usable cue, and the least a find may hold
    "slack_ms": 2000,             # the stretch a cue is looked for in is at most this much longer than the cue
    "match_share": 0.75,          # of a cue's content words, rounded up
    "shift_tolerance_ms": 3000,   # cues this far either side of one distance are at the same shift
    "min_lines": 10,              # found cues at one shift, at least
    "min_share": 0.5,             # and at least this share of the usable cues that fall on transcribed speech
}
MAX_FAILED_SHARE = 0.05  # of a confirm or lines result's clips: with more failed it is not kept
TEXT_NAME = re.compile(r"film-([0-9]+)\.text\.json")


def transcript(scan):
    """[(start_ms, end_ms, word)] of the unflagged segments, normalised as the cues are, in time order."""
    out = []
    for segment in scan["segments"]:
        if segment["flags"]:
            continue
        for raw, start, end, _ in segment["words"]:
            out.extend((start, end, word) for word in lc.normalise(raw))
    return sorted(out)


def usable_cues(cues, bars):
    """(how many cues are eligible by K0's rule, [(cue, its content words)] of the usable ones)."""
    eligible, usable = 0, []
    for cue in cues:
        words = lc.normalise(cue["text"])
        if not lc.is_eligible(words, cue["start_ms"], cue["end_ms"]):
            continue
        eligible += 1
        want = set(words) - lc.STOP_WORDS
        if len(want) >= bars["min_content_words"]:
            usable.append((cue, want))
    return eligible, usable


def finds(cue, want, index, bars):
    """[(t, stretch end, words held)] where the cue is found: from each time one of its words starts, the words that end
    within the cue's duration plus the slack. Of finds whose stretches overlap only the best stays: most words, then the
    shortest stretch, then the earliest."""
    need = max(bars["min_content_words"], math.ceil(round(bars["match_share"] * len(want), 9)))
    limit = cue["end_ms"] - cue["start_ms"] + bars["slack_ms"]
    hits = sorted((start, end, word) for word in want for start, end in index.get(word, ()))
    found = []
    for i, (t, _, _) in enumerate(hits):
        if i and hits[i - 1][0] == t:
            continue
        seen, last = set(), t
        for j in range(i, len(hits)):
            start, end, word = hits[j]
            if start > t + limit:
                break
            if end <= t + limit and word not in seen:
                seen.add(word)
                last = max(last, end)
        if len(seen) >= need:
            found.append((t, last, len(seen)))
    kept = []
    for t, end, n in sorted(found, key=lambda x: (-x[2], x[1] - x[0], x[0])):
        if not any(t < other_end and other_t < end for other_t, other_end, _ in kept):
            kept.append((t, end, n))
    return sorted(kept)


def best_cluster(points, tolerance):
    """{cue: distance} at the distance d that has the most cues within `tolerance` either side of it (each cue once; ties go to
    the smallest |d|, then the negative one). points is [(distance, cue)]. Any d is searched: the winner is 0 or an end of
    the range of d that one point allows."""
    points = sorted(points)
    centres = sorted({0} | {d + side for d, _ in points for side in (-tolerance, tolerance)})
    inside, low, high, best = {}, 0, 0, None
    for centre in centres:
        while high < len(points) and points[high][0] <= centre + tolerance:
            inside[points[high][1]] = inside.get(points[high][1], 0) + 1
            high += 1
        while low < high and points[low][0] < centre - tolerance:
            cue = points[low][1]
            inside[cue] -= 1
            if not inside[cue]:
                del inside[cue]
            low += 1
        key = (-len(inside), abs(centre), centre)
        if best is None or key < best:
            best = key
    window = [(d, cue) for d, cue in points if abs(d - best[2]) <= tolerance]
    if not window:
        return {}
    middle = statistics.median(d for d, _ in window)
    chosen = {}
    for d, cue in sorted(window, key=lambda x: (abs(x[0] - middle), abs(x[0]), x[0])):
        chosen.setdefault(cue, d)
    return chosen


def match_cues(cues, words, bars=BARS):
    """One candidate's figures against the transcript `words`: eligible, usable, found, on_speech, shift_ms, english and the
    found cues' times."""
    eligible, usable = usable_cues(cues, bars)
    index = {}
    for start, end, word in words:
        index.setdefault(word, []).append((start, end))
    points, times = [], {}
    for i, (cue, want) in enumerate(usable):
        for t, _, _ in finds(cue, want, index, bars):
            points.append((t - cue["start_ms"], i))
            times[(t - cue["start_ms"], i)] = t
    cluster = best_cluster(points, bars["shift_tolerance_ms"])
    shift = round(statistics.median(cluster.values())) if cluster else None
    on_speech = set(cluster)
    if shift is not None:
        starts = [w[0] for w in words]
        latest = list(itertools.accumulate((max(end, start + 1) for start, end, _ in words), max))
        for i, (cue, _) in enumerate(usable):
            before = bisect.bisect_left(starts, cue["end_ms"] + shift)  # the words that start before the moved cue ends
            if before and latest[before - 1] > cue["start_ms"] + shift:
                on_speech.add(i)
    found = len(cluster)
    return {"eligible": eligible, "usable": len(usable), "found": found, "on_speech": len(on_speech), "shift_ms": shift,
            "english": found >= bars["min_lines"] and found >= bars["min_share"] * len(on_speech),
            "cues": [{"start_ms": usable[i][0]["start_ms"], "time_ms": times[(d, i)], "distance_ms": d} for i, d in sorted(cluster.items())]}


def match(scan, candidates, bars=BARS):
    """Each of forced_lines.load_candidates' candidates against the scan's transcript."""
    words = transcript(scan)
    return [dict({"sidecar_id": c["sidecar_id"], "origin": c["origin"]}, **match_cues(c["cues"], words, bars)) for c in candidates]


def result_lines(r):
    """What the owner pastes back: no path, title or subtitle text."""
    head = "film %d text" % r["film"]["media_file_id"]
    out = []
    for c in r["candidates"]:
        share = "%.0f%%" % (100 * c["found"] / c["on_speech"]) if c["on_speech"] else "none"
        shift = "none" if c["shift_ms"] is None else "%+.1f s" % (c["shift_ms"] / 1000)
        out.append("%s candidate %s (%s): %d eligible, %d usable, %d found of %d on speech (%s), shift %s: %s" % (
            head, c["sidecar_id"], c["origin"], c["eligible"], c["usable"], c["found"], c["on_speech"], share, shift,
            "refused, the film's English" if c["english"] else "not refused"))
    if not r["candidates"]:
        out.append("%s: no candidate subtitle in the export" % head)
    elif all(c["english"] for c in r["candidates"]):
        out.append("%s: every candidate is the film's English: nothing left to hear" % head)
    return out


def film_row(export, fid):
    return fc.numbered(fc.pick(fc.read_jsonl(os.path.join(export, "films.jsonl")), "media_file_id", fid, "film"))


def cmd_text(a):
    fid = film_row(a.export, a.film_id)["media_file_id"]
    sidecars = fc.read_jsonl(os.path.join(a.export, "sidecars.jsonl"))
    records = []
    if any(r.get("media_file_id") == fid for r in sidecars):  # none is normal: an English-only film
        candidates = fl.load_candidates(a.export, fid)
        records = match(fc.complete_scan(a.out_dir, fid, "the text match"), candidates)
    result = {"schema": 1, "film": {"media_file_id": fid}, "bars": BARS, "candidates": records}
    os.makedirs(a.out_dir, exist_ok=True)
    fc.write_json(os.path.join(a.out_dir, "film-%d.text.json" % fid), result)
    for line in result_lines(result):
        print(line)
    return 0 if any(not c["english"] for c in records) else 3


def cmd_summary(a):
    names = os.listdir(a.out_dir) if os.path.isdir(a.out_dir) else []
    for name in sorted(n for n in names if TEXT_NAME.fullmatch(n)):
        for line in result_lines(fc.read_json(os.path.join(a.out_dir, name), "text result")):
            print(line)
    return 0


def film_ids(export):
    """The export's films in file order. A row without a numeric id, or a repeated one, refuses the export."""
    try:
        rows = fc.read_jsonl(os.path.join(export, "films.jsonl"))
    except (OSError, ValueError):
        raise fc.KitError("cannot read the export's films.jsonl")
    ids = [r.get("media_file_id") if isinstance(r, dict) else None for r in rows]
    if not ids:
        raise fc.KitError("the export has no films")
    if any(type(i) is not int or i < 0 for i in ids):
        raise fc.KitError("the export has a media_file_id that is not a number")
    if len(set(ids)) != len(ids):
        raise fc.KitError("the export names a film twice")
    return ids


def cmd_films(a):
    print("\n".join(str(i) for i in film_ids(a.export)))
    return 0


def cue_keys(cues):
    return [(c["start_ms"], c["end_ms"], c["text"]) for c in cues]


def clip_failures(step, result):
    """(clips that failed in A or B, clips tried) of a confirm or lines result, each clip once. A confirm clip too short to
    hear is none; a lines clip is one joined span, however many lines share it."""
    if step == "confirm":
        clips = [(r["id"], r) for r in result["records"] if not r.get("too_short")]
    else:
        clips = [(str(x["joined_ms"]), x) for c in result["candidates"] for x in c["lines"] if x.get("joined_ms")]
    failed = {key for key, x in clips if x.get("error") or "error" in (x.get("a") or {})}
    return len(failed), len({key for key, _ in clips})


def current_state(step, export, out_dir, fid):
    """0 when the step's saved result can be kept, 4 when it can but some of its clips failed, 3 when it cannot. The scan: complete, and of the exported file. Confirm and lines: not
    older than that scan, and covering what would be run now (the flagged segments; every candidate the text match does not
    refuse, with its cues as served now), with no more than MAX_FAILED_SHARE of their clips failed."""
    row = film_row(export, fid)
    try:
        scan = fc.complete_scan(out_dir, fid, "the queue")
        if scan["film"].get("size_bytes") != row.get("size_bytes"):
            return 3
        if step == "scan":
            return 0
        path = os.path.join(out_dir, "film-%d.%s.json" % (fid, step))
        if not fs.not_older_than_scan(path, out_dir, fid):
            return 3
        result = fc.read_json(path, step)
        failed, clips = clip_failures(step, result)
        kept = 3 if failed > MAX_FAILED_SHARE * clips else 4 if failed else 0
        if step == "confirm":
            return kept if fs.confirm_covers(scan, result) else 3
        have = {c["sidecar_id"]: cue_keys(c["lines"]) for c in result["candidates"]}
        candidates = fl.load_candidates(export, fid)
        refused = {r["sidecar_id"] for r in match(scan, candidates) if r["english"]}
        covered = all(have.get(c["sidecar_id"]) == cue_keys(c["cues"]) for c in candidates if c["sidecar_id"] not in refused)
        return kept if covered else 3
    except (fc.KitError, OSError, KeyError, TypeError, AttributeError):
        return 3


def cmd_current(a):
    return current_state(a.step, a.export, a.out_dir, a.film_id)


def parser():
    ap = argparse.ArgumentParser(description="The forced-check kit's text match and queue questions (K1c).")
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("text", "current"):
        p = sub.add_parser(name)
        p.add_argument("--export", required=True)
        p.add_argument("--out-dir", required=True)
        p.add_argument("--film-id", type=int, required=True)
    sub.choices["current"].add_argument("--step", choices=("scan", "confirm", "lines"), required=True)
    sub.add_parser("summary").add_argument("--out-dir", required=True)
    sub.add_parser("films").add_argument("--export", required=True)
    return ap


def main(argv=None):
    a = parser().parse_args(argv)
    try:
        return {"text": cmd_text, "summary": cmd_summary, "films": cmd_films, "current": cmd_current}[a.cmd](a)
    except fc.KitError as e:
        print("forced-check: %s" % e, file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
